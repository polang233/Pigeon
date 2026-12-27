import Darwin
import Foundation
import PigeonNotch

/// 找 `pigeon.mjs` 所在的脚本目录。
enum PluginScripts {
    /// 顺序：PIGEON_PLUGIN_ROOT（下面的 scripts/）→ 应用包里的 Resources/plugin/scripts → 仓库里的 plugin/scripts
    static func locate(env: [String: String], resourceURL: URL?, packageDir: URL,
                       fileExists: (String) -> Bool = { FileManager.default.fileExists(atPath: $0) }) -> URL? {
        var candidates: [URL] = []
        if let root = env["PIGEON_PLUGIN_ROOT"], !root.isEmpty {
            let base = URL(fileURLWithPath: (root as NSString).expandingTildeInPath, isDirectory: true)
            candidates.append(base.appendingPathComponent("scripts", isDirectory: true))
            candidates.append(base)
        }
        if let resourceURL { candidates.append(resourceURL.appendingPathComponent("plugin/scripts", isDirectory: true)) }
        candidates.append(packageDir.appendingPathComponent("../plugin/scripts", isDirectory: true).standardizedFileURL)
        return candidates.first { fileExists($0.appendingPathComponent("pigeon.mjs").path) }
    }

    static func locate() -> URL? {
        locate(env: ProcessInfo.processInfo.environment,
               resourceURL: Bundle.main.bundleIdentifier != nil ? Bundle.main.resourceURL : nil,
               packageDir: Paths.packageDir)
    }
}

/// 跑一个子进程并等它结束。阻塞，只能在 hub.queue 以外的线程上调用。
enum Runner {
    struct Result: Sendable {
        var status: Int32
        var stdout: Data
        var stderr: Data
        var timedOut: Bool

        var stdoutText: String { String(decoding: stdout, as: UTF8.self) }
        var stderrText: String { String(decoding: stderr, as: UTF8.self) }
    }

    /// 每条管道只由一个读取者负责。短命令退出和读取回调若同时发生，旧实现偶尔会丢掉最后一行。
    /// 写入和读取都参与超时，孙进程继承管道时也不无限等待 EOF。
    static func run(executable: String, arguments: [String], stdin: Data?, environment: [String: String],
                    cwd: URL? = nil, timeout: TimeInterval) -> Result {
        let p = Process(), out = Pipe(), err = Pipe(), inp = Pipe()
        p.executableURL = URL(fileURLWithPath: executable)
        p.arguments = arguments
        p.environment = environment
        if let cwd { p.currentDirectoryURL = cwd }
        p.standardOutput = out
        p.standardError = err
        p.standardInput = inp
        let writer = inp.fileHandleForWriting
        let readers = [out.fileHandleForReading, err.fileHandleForReading]
        defer {
            try? writer.close()
            for reader in readers { try? reader.close() }
        }
        guard fcntl(writer.fileDescriptor, F_SETNOSIGPIPE, 1) != -1,
              (readers + [writer]).allSatisfy({ fcntl($0.fileDescriptor, F_SETFL, O_NONBLOCK) != -1 }) else {
            return Result(status: -1, stdout: Data(), stderr: Data(), timedOut: false)
        }
        let done = DispatchSemaphore(value: 0)
        p.terminationHandler = { _ in done.signal() }
        do { try p.run() } catch {
            return Result(status: -1, stdout: Data(), stderr: Data("无法启动 \(executable)：\(error.localizedDescription)".utf8), timedOut: false)
        }
        var fds = readers.map { pollfd(fd: $0.fileDescriptor, events: Int16(POLLIN), revents: 0) }
        fds.append(pollfd(fd: writer.fileDescriptor, events: Int16(POLLOUT), revents: 0))
        var result = [Data(),Data()]
        var buffer = [UInt8](repeating: 0, count: 32 * 1024)
        let input = stdin ?? Data()
        var offset = 0, timedOut = false, terminated = false, forced = false
        var until: DispatchTime = timeout > 0 ? .now() + timeout : .distantFuture
        func closeInput() {
            fds[2].fd = -1
            try? writer.close()
        }
        if input.isEmpty { closeInput() }
        while true {
            if !terminated && done.wait(timeout: .now()) == .success {
                terminated = true
                closeInput()
                // 子进程已退出，遗留的读端只需取走内核中尚未读取的字节。
                until = .now() + 0.15
            }
            if terminated && fds[0].fd < 0 && fds[1].fd < 0 { break }
            if DispatchTime.now() >= until {
                if terminated || forced { break }
                closeInput()
                if !timedOut {
                    timedOut = true
                    if p.isRunning { p.terminate() }
                    until = .now() + 3
                } else {
                    forced = true
                    if p.isRunning { kill(p.processIdentifier, SIGKILL) }
                    until = .now() + 2
                }
            }
            let count = fds.withUnsafeMutableBufferPointer { poll($0.baseAddress, nfds_t($0.count), 15) }
            if count < 0 && errno != EINTR {
                if p.isRunning { p.terminate() }
                return Result(status: -1, stdout: Data(), stderr: Data(), timedOut: timedOut)
            }
            if count <= 0 { continue }
            for i in 0..<2 where fds[i].fd >= 0 && fds[i].revents != 0 {
                let n = buffer.withUnsafeMutableBytes { Darwin.read(fds[i].fd, $0.baseAddress, $0.count) }
                if n > 0 { result[i].append(contentsOf: buffer.prefix(n)) }
                else if n == 0 || (errno != EINTR && errno != EAGAIN) { fds[i].fd = -1 }
            }
            if fds[2].fd >= 0 && fds[2].revents != 0 {
                let n = input.withUnsafeBytes {
                    Darwin.write(fds[2].fd, $0.baseAddress!.advanced(by: offset), min(32768, input.count - offset))
                }
                if n > 0 { offset += n }
                else if errno != EINTR && errno != EAGAIN { closeInput() }
                if offset == input.count { closeInput() }
            }
        }
        return Result(status: terminated ? p.terminationStatus : -1, stdout: result[0], stderr: result[1], timedOut: timedOut)
    }
}

/// 对话频道所属的对话。只用于把活归进同一个频道，不是发件身份，也不参与派活权限和续聊授权。
struct SendOrigin: Equatable, Sendable {
    let loft: String, agent: String, session: String, root: String

    private static let sessionID = try! NSRegularExpression(pattern: #"\A[A-Za-z0-9][A-Za-z0-9._:\-]{0,127}\z"#)
    private static func valid(_ id: String) -> Bool {
        sessionID.firstMatch(in: id, range: NSRange(id.startIndex..., in: id)) != nil
    }

    /// 只认请求体里单独的 `origin` 对象。多出来的字段、不认识的 agent、格式不对的编号都不收。
    init?(_ value: Any?) {
        guard let o = value as? [String: Any], Set(o.keys).isSubset(of: ["loft", "agent", "session", "root"]),
              let agent = o["agent"] as? String, Hub.receivers.contains(agent),
              let session = o["session"] as? String, Self.valid(session) else { return nil }
        let loft = o["loft"] ?? "local", root = o["root"] ?? session
        guard let loft = loft as? String, !loft.isEmpty, loft.utf16.count <= 200,
              loft.rangeOfCharacter(from: .controlCharacters) == nil,
              let root = root as? String, Self.valid(root) else { return nil }
        self.loft = loft; self.agent = agent; self.session = session; self.root = root
    }
    var json: [String: Any] { ["loft": loft, "agent": agent, "session": session, "root": root] }
}

/// 应用替这一次发送记下的：频道所属的对话、用户有没有点“这次照派”。发送命令凭一次性的发送号来取。
struct SendGrant: Sendable {
    var origin: SendOrigin?
    var snoozeAgent: String?
    var json: [String: Any] {
        var d: [String: Any] = [:]
        if let origin { d["origin"] = origin.json }
        if let snoozeAgent { d["snooze_agent"] = snoozeAgent }
        return d
    }
}

/// 应用自己派活：用自带的 `pigeon.mjs` 去发，发件人是你。
extension Hub {
    static let sendTimeout: TimeInterval = 300
    static let refreshTimeout: TimeInterval = 180
    /// 能收活的 agent（线上的名字）
    static let receivers: Set<String> = Set(["claude", "codex", "deepseek", "antigravity", "minimax"] + ACPAgent.allCases.map(\.rawValue))

    /// 子进程的端口和数据目录照本应用的，补上 GUI 应用缺的 PATH
    func childEnvironment(nodePath: String) -> [String: String] {
        var env = ProcessInfo.processInfo.environment
        env["CLAUDE_CODE_SESSION_ID"] = nil
        env["PIGEON_PORT"] = String(port)
        if let envHome = Paths.envValue("PIGEON_HOME") {
            env["PIGEON_HOME"] = envHome
        } else {
            env["PIGEON_HOME"] = nil
        }
        let nodeDir = (nodePath as NSString).deletingLastPathComponent
        let extra = [nodeDir, "/usr/local/bin", "/opt/homebrew/bin", "/usr/bin", "/bin",
                     Paths.home.appendingPathComponent(".local/bin").path,
                     Paths.home.appendingPathComponent(".npm-global/bin").path]
        var seen = Set<String>()
        env["PATH"] = ((env["PATH"] ?? "").split(separator: ":").map(String.init) + extra)
            .filter { !$0.isEmpty && seen.insert($0).inserted }.joined(separator: ":")
        return env
    }

    /// 应用派活、重发、查看全文时都用用户身份，不继承启动终端的对话、MCP 验证标记或上游任务。
    private func sendEnvironment(nodePath: String) -> [String: String] {
        var env = childEnvironment(nodePath: nodePath)
        for key in env.keys where key.hasPrefix("PIGEON_FROM_") { env[key] = nil }
        for key in ["CODEX_THREAD_ID", "CODEX_SESSION_ID", "PIGEON_WORKER_AGENT", "PIGEON_VIA_MCP", "PIGEON_CHECK_CLIENT", "PIGEON_SEND_ID",
                    "PIGEON_TASK_ID", "PIGEON_BAND", "PIGEON_CHAIN", "PIGEON_PARENT_ID",
                    "PIGEON_COUNT", "PIGEON_REPLY_TO", "PIGEON_RETRY_OF"] {
            env[key] = nil
        }
        env["PIGEON_FROM_AGENT"] = "you"
        return env
    }

    private func scriptsDir() -> URL? { pluginScriptsOverride ?? PluginScripts.locate() }

    private func bodyObject(_ body: Data) -> [String: Any]? {
        (try? JSONSerialization.jsonObject(with: body)) as? [String: Any]
    }

    private func fail(_ status: Int, _ message: String) -> (Int, Data) {
        (status, Self.jsonData(["ok": false, "error": message]))
    }

    private static func isSSHPeer(_ id: String) -> Bool {
        id.range(of: #"\Apc-[0-9a-f]{16}\z"#, options: .regularExpression) != nil
    }

    func performRemoteCommand(_ command: String, input: Data?,
                              completion: @escaping @Sendable (Int, Data) -> Void) {
        let inbound = command == "_remote-run"
        if inbound {
            guard let input, input.count <= 2 * 1024 * 1024, let req = bodyObject(input),
                  req["v"] as? Int == 1, let band = req["band"] as? String, Self.isBand(band),
                  let receiver = req["receiver"] as? String, Self.isSSHPeer(receiver) else {
                return completion(400, Self.jsonData(["ok": false]))
            }
        }
        guard let node = Detector.which("node"), let scripts = scriptsDir() else {
            return completion(503, Self.jsonData(["ok": false]))
        }
        let env = sendEnvironment(nodePath: node), queue = self.queue
        let args = [scripts.appendingPathComponent("pigeon.mjs").path, command, "--json"]
        DispatchQueue.global(qos: .userInitiated).async {
            let r = Runner.run(executable: node, arguments: args, stdin: input, environment: env,
                               cwd: Paths.home, timeout: inbound ? 86415 : 60)
            if !inbound {
                let (status, data) = Self.interpretRelay(r)
                queue.async { completion(status, data) }
            }
        }
        if inbound { completion(202, Self.jsonData(["ok": true])) }
    }

    /// 插件存下的派活原文（`pigeon resend` 用）：消息在 `bodies/<编号>.order.json`，run 在 `runs/<编号>.order.json`
    static func orderURL(_ id: String) -> URL? {
        let range = NSRange(id.startIndex..., in: id)
        if runIdPattern.firstMatch(in: id, range: range) != nil { return Paths.runsDir.appendingPathComponent("\(id).order.json") }
        if id.count == 12, id.hasPrefix("b-"), bandPattern.firstMatch(in: id, range: range) != nil {
            return Paths.dataDir.appendingPathComponent("bodies/\(id).order.json")
        }
        return nil
    }
    /// 有派活原文的才能重发：命令行派的、run 派的、应用重启以前派的都算
    static func hasOrder(_ id: String) -> Bool {
        guard let url = orderURL(id), let a = try? FileManager.default.attributesOfItem(atPath: url.path) else { return false }
        return a[.type] as? FileAttributeType == .typeRegular
    }

    /// 在 queue 上调用。`completion` 在 queue 上执行，参数是状态码和回应正文。
    func performSend(_ body: Data, completion: @escaping @Sendable (Int, Data) -> Void) {
        guard let req = bodyObject(body) else { return completion(400, fail(400, "请求体必须是 JSON 对象").1) }
        let retryOf = req["retry_of"] as? String ?? ""
        let snoozeOK = req["snoozeOk"] as? Bool == true
        if !retryOf.isEmpty {
            // 重发：原文从插件存下的派活原文里读（pigeon resend），界面不再传，应用也不在内存里留
            guard Self.orderURL(retryOf) != nil, !retryOf.hasPrefix("pg-") else { return completion(400, fail(400, tr("send.err.badBand")).1) }
            guard Self.hasOrder(retryOf) else { return completion(400, fail(400, tr("send.err.noOriginal")).1) }
            guard let node = Detector.which("node") else { return completion(500, fail(500, tr("send.err.noNodeSend")).1) }
            guard let scripts = scriptsDir() else { return completion(500, fail(500, tr("send.err.noScriptsBundled")).1) }
            let note = snoozeOK ? Self.readJournal().first { $0["band"] as? String == retryOf } : nil
            let agent = (note?["to"] as? [String: Any])?["agent"] as? String
            return launchSend(node: node, arguments: [scripts.appendingPathComponent("pigeon.mjs").path, "resend", retryOf, "--json"], stdin: nil, grant: SendGrant(snoozeAgent: agent), completion: completion)
        }
        let to = req["to"] as? [String: Any] ?? [:]
        let agent = to["agent"] as? String ?? ""
        let loftRaw = to["loft"] as? String ?? ""
        let loft = loftRaw.isEmpty ? "local" : loftRaw
        let session = to["session"] as? String ?? ""
        let text = req["text"] as? String ?? ""
        guard !agent.isEmpty else { return completion(400, fail(400, "没有写发给哪个 agent").1) }
        guard Self.receivers.contains(agent) else {
            return completion(501, fail(501, tr("compose.notConnected", ["name": Self.agentLabel(agent)])).1)
        }
        var origin: SendOrigin?
        if let given = req["origin"], !(given is NSNull) {
            guard let parsed = SendOrigin(given) else { return completion(400, fail(400, "频道的对话编号格式不对").1) }
            origin = parsed
        }
        if Self.isSSHPeer(loft) {
            guard session.isEmpty else { return completion(400, fail(400, tr("cli.remote.single")).1) }
            guard let node = Detector.which("node") else { return completion(500, fail(500, tr("send.err.noNodeSend")).1) }
            guard let scripts = scriptsDir() else { return completion(500, fail(500, tr("send.err.noScriptsBundled")).1) }
            return launchSend(node: node, arguments: [scripts.appendingPathComponent("pigeon.mjs").path, "_remote-send", "--json"],
                              stdin: body, grant: SendGrant(origin: origin, snoozeAgent: snoozeOK ? agent : nil), completion: completion)
        }
        guard agent == "codex" || loft == "local" else {
            return completion(400, fail(400, tr("send.err.localOnly", ["name": Self.agentLabel(agent)])).1)
        }
        // 会话编号确定续聊目标。新开跨设备对话必须先选项目，禁止按活动时间兜底。
        if loft != "local", session.isEmpty,
           (req["project"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return completion(400, fail(400, tr("send.err.chooseProject")).1)
        }
        if agent == "minimax", !session.isEmpty {
            return completion(400, fail(400, tr("agents.minimax.blurb")).1)
        }
        if agent == "claude" || ACPAgent(rawValue: agent) != nil {
            let receiver = (Settings.object()["agents"] as? [String: Any])?[agent] as? [String: Any]
            // Claude Code 带过目录、已交回的任务也能按编号续聊，插件会再核对目录和归属
            let resumable = agent == "claude" || agent == "opencode" && receiver?["resume"] as? Bool == true
            let continuation = resumable && loft == "local" && Self.isBand(session)
            let options = [continuation ? nil : to["session"], req["model"], req["effort"]]
            guard options.allSatisfy({ $0 == nil || $0 is NSNull || $0 as? String == "" }),
                  to["loft"] == nil || to["loft"] is NSNull || to["loft"] is String else {
                return completion(400, fail(400, tr(agent == "claude" ? "send.err.claudeSingleTurn" : "send.err.acpSingleTurn")).1)
            }
            guard Dispatch.Roster(Settings.object()).canReceive(agent, loft: loft) else {
                let name = Self.agentLabel(agent) + (agent == "claude" ? "" : " ACP")
                return completion(501, fail(501, tr("compose.notConnected", ["name": name])).1)
            }
            if agent == "claude", !dispatchInput.claude.ready {
                return completion(409, fail(409, tr("send.err.claudeNotReady")).1)
            }
            if let acp = ACPAgent(rawValue: agent), !acp.available() {
                return completion(409, fail(409, tr("detect.notFound", ["name": acp.executable])).1)
            }
        }
        guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return completion(400, fail(400, tr("send.err.empty")).1) }
        guard let node = Detector.which("node") else { return completion(500, fail(500, tr("send.err.noNodeSend")).1) }
        guard let scripts = scriptsDir() else { return completion(500, fail(500, tr("send.err.noScriptsBundled")).1) }

        var sandbox: String?
        if let given = req["sandbox"], !(given is NSNull) {
            guard agent == "claude", let value = given as? String, ["read-only", "workspace-write"].contains(value),
                  !session.isEmpty || !(req["cwd"] as? String ?? "").isEmpty else {
                return completion(400, fail(400, tr("send.err.claudeAccess")).1)
            }
            sandbox = value
        }

        var args = [scripts.appendingPathComponent("pigeon.mjs").path]
        if session.isEmpty {
            var title = (req["title"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            if title.isEmpty && loft == "local" { title = String((text.split(whereSeparator: \.isNewline).first ?? "").prefix(30)) }
            // 值一律写成 --名字=值：值以 - 开头时（标题取自消息第一行，可能是“--verbose 不管用”）不会被命令行当成另一个参数
            args += ["new", "--loft=\(loft)"]
            // 远端自动标题交给插件从完整正文生成，先检查敏感信息，后截断。
            if !title.isEmpty { args += ["--title=\(title)"] }
            if agent != "codex" { args += ["--agent=\(agent)"] }
            // Claude Code 不带目录时只收正文，空临时目录由插件创建。带目录默认只读，可改由用户在收件人旁边选。
            if agent != "claude", let p = req["project"] as? String, !p.isEmpty { args += ["--project=\(p)"] }
            if loft == "local", let cwd = req["cwd"] as? String, !cwd.isEmpty { args += ["--cwd=\(cwd)"] }
            if agent == "claude", let channel = req["channel"] as? String, !channel.isEmpty,
                      channel != ".", channel != "..", channel.utf16.count <= 255,
                      channel.rangeOfCharacter(from: CharacterSet(charactersIn: "/\\").union(.controlCharacters)) == nil {
                // 仅供 Pigeon 在发件人一侧归档，不能拿来设置收件人的运行目录。
                args += ["--channel=\(channel)"]
            }
            if let m = req["model"] as? String, !m.isEmpty { args += ["--model=\(m)"] }
            if let e = req["effort"] as? String, !e.isEmpty { args += ["--effort=\(e)"] }
        } else {
            // OpenCode 和 Claude Code 仅使用已交回的 Pigeon 编号。插件再次核对原项目、程序与会话归属。
            if agent == "opencode" || agent == "claude" {
                args += ["send", "--agent=\(agent)", "--to=\(session)"]
            } else {
                args += ["send", "--to=\(session)@\(loft)"]
            }
        }
        if let sandbox { args += ["--sandbox=\(sandbox)"] }
        if let reason = (req["why"] as? [String: Any])?["reason"] as? String, !reason.isEmpty { args += ["--reason=\(reason)"] }
        args += ["--stdin", "--json"]
        launchSend(node: node, arguments: args, stdin: Data(text.utf8), grant: SendGrant(origin: origin, snoozeAgent: snoozeOK ? agent : nil), completion: completion)
    }

    /// 跑发送的命令（send、new、resend）。原文由插件存到派活原文里，重发时从那里读，应用不再自己留
    private func launchSend(node: String, arguments: [String], stdin: Data?, grant: SendGrant, completion: @escaping @Sendable (Int, Data) -> Void) {
        // 子进程去问 /api/ask 时带回这个号，见 sendAsked
        let sendID = UUID().uuidString
        let env = sendEnvironment(nodePath: node).merging(["PIGEON_SEND_ID": sendID]) { _, new in new }
        pendingSends[sendID] = completion
        if grant.origin != nil || grant.snoozeAgent != nil { pendingGrants[sendID] = grant }
        let queue = self.queue
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            let r = Runner.run(executable: node, arguments: arguments, stdin: stdin, environment: env,
                               cwd: Paths.home, timeout: Self.sendTimeout)
            let (status, out) = Self.interpretSend(r)
            queue.async { [weak self] in
                guard let self else { return }
                self.pendingGrants[sendID] = nil
                // 两次刷新之间退出登录或移除了命令，插件的最终检查优先。
                if arguments.contains("--agent=claude"), let reply = self.bodyObject(out),
                   reply["reason"] as? String == "offline" {
                    self.clearClaudeReceiver()
                }
                // 已经在排进等你的一队时回过话了，就不再回第二次；结果看任务的状态
                if let pending = self.pendingSends.removeValue(forKey: sendID) { pending(status, out) }
            }
        }
    }

    /// `POST /api/send/origin`：发送命令凭一次性的发送号取频道所属的对话和“这次照派”。取过、过期、编造的号都回 404。
    /// 编号不走环境变量和命令行参数，别的命令行没有发送号，写不进来。在 queue 上调用。
    func takeSendGrant(_ body: Data) -> (Int, Data) {
        guard let id = bodyObject(body)?["send_id"] as? String, let grant = pendingGrants.removeValue(forKey: id) else {
            return (404, Self.jsonData(["ok": false]))
        }
        return (200, Self.jsonData(grant.json))
    }

    /// 应用自己派的活走到了“等你确认”：先回界面，不用等你点完。在 queue 上调用。
    func sendAsked(sendID: String, band: String) {
        guard let pending = pendingSends.removeValue(forKey: sendID) else { return }
        pending(200, Self.jsonData(["ok": true, "band": band, "state": "asking"]))
    }

    /// 命令行 `--json` 的最后一行 JSON → 回应。没有 JSON 时用退出码和错误输出说明。
    static func interpretSend(_ r: Runner.Result) -> (Int, Data) {
        if r.timedOut { return (200, jsonData(["ok": false, "uncertain": true, "error": tr("send.err.gaveUp")])) }
        let lines = r.stdoutText.split(whereSeparator: \.isNewline).reversed()
        for line in lines {
            guard let obj = (try? JSONSerialization.jsonObject(with: Data(line.utf8))) as? [String: Any] else { continue }
            var out: [String: Any] = [:]
            for k in ["band", "state", "reason", "error", "paused", "from", "to", "chain", "parent_id", "count", "reply_to", "retry_of", "failure"] {
                if let v = obj[k] { out[k] = v }
            }
            out["ok"] = (obj["ok"] as? Bool) ?? (r.status == 0)
            return (200, jsonData(out))
        }
        let err = r.stderrText.split(whereSeparator: \.isNewline).last.map { String($0.prefix(200)) } ?? ""
        return (200, jsonData(["ok": false, "uncertain": true, "error": err.isEmpty ? tr("send.err.exit", ["code": "\(r.status)"]) : err]))
    }

    static func agentLabel(_ agent: String) -> String {
        switch agent {
        case "claude": "Claude Code"
        case "cursor": "Cursor"
        case "deepseek": "DeepSeek Harness"
        case "antigravity": "Antigravity"
        case "codex": "Codex"
        default: AgentNames.name(agent) ?? agent
        }
    }

    // MARK: 跳回对话

    private static let safeID = try! NSRegularExpression(pattern: #"^[A-Za-z0-9_.:\-]+$"#)

    /// 按 loft/agent/session 算出 `open` 命令的参数。不支持的返回错误说明。
    static func openArguments(agent: String, session: String) -> (args: [String]?, error: String) {
        if !session.isEmpty, safeID.firstMatch(in: session, range: NSRange(session.startIndex..., in: session)) == nil {
            return (nil, "对话 id 里有不能用的字符")
        }
        switch agent {
        case "codex":
            return (session.isEmpty ? ["-b", Detector.codexBundleID] : ["codex://threads/\(session)"], "")
        case "claude": return (nil, tr("send.err.claudeNoJump"))
        case "cursor": return (["-b", Detector.cursorBundleID], "")
        case "deepseek": return (["-b", Detector.deepseekBundleID], "")
        case "antigravity": return (["-b", Detector.antigravityBundleID], "")
        default: return (nil, "不知道怎么打开 \(agent)")
        }
    }

    /// Antigravity 命令行 agy 的对话不显示在 Antigravity 应用里（官方还没打通，见 google-antigravity/antigravity-cli#1773），
    /// 所以在终端里用 `agy -r <id>` 接着打开：写一个 .command 小脚本，交给“终端”运行。cwd 是那个对话原来的目录（agy 的历史按目录分）
    static func agyTerminalScript(session: String, cwd: String, agy: String) -> String? {
        guard !session.isEmpty, safeID.firstMatch(in: session, range: NSRange(session.startIndex..., in: session)) != nil else { return nil }
        let q = { (s: String) in "'" + s.replacingOccurrences(of: "'", with: "'\\''") + "'" }
        let dir = cwd.isEmpty ? "" : "cd \(q(cwd)) 2>/dev/null || "
        return "#!/bin/zsh\n\(dir)cd ~\nexec \(q(agy)) -r \(session)\n"
    }
    static func agyPath() -> String? {
        let local = Paths.home.appendingPathComponent(".local/bin/agy").path
        return FileManager.default.isExecutableFile(atPath: local) ? local : Detector.which("agy")
    }

    func performOpen(_ body: Data, completion: @escaping @Sendable (Int, Data) -> Void) {
        guard let req = bodyObject(body) else { return completion(400, fail(400, "请求体必须是 JSON 对象").1) }
        var (args, error) = Self.openArguments(agent: req["agent"] as? String ?? "", session: req["session"] as? String ?? "")
        if req["agent"] as? String == "antigravity", req["via"] as? String == "cli" {
            guard let agy = Self.agyPath() else { return completion(400, fail(400, tr("send.err.noAgy")).1) }
            guard let script = Self.agyTerminalScript(session: req["session"] as? String ?? "", cwd: req["cwd"] as? String ?? "", agy: agy) else { return completion(400, fail(400, "对话 id 里有不能用的字符").1) }
            let dir = Paths.tmpDir, file = dir.appendingPathComponent("agy-resume.command")
            do {
                try Paths.checkStorageMoveForWrite()
            } catch let e as Paths.DataDirError {
                return completion(409, fail(409, e.localizedDescription).1)
            } catch {
                return completion(409, fail(409, error.localizedDescription).1)
            }
            if let vol = Paths.unmountedVolume(of: dir) {
                return completion(503, fail(503, Paths.DataDirError.volumeUnmounted(volume: vol, dir: dir.path).localizedDescription).1)
            }
            do {
                try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
                try script.write(to: file, atomically: true, encoding: .utf8)
                try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: file.path)
            } catch { return completion(500, fail(500, tr("send.err.script")).1) }
            args = ["-a", "Terminal", file.path]; error = ""
        }
        guard let args else { return completion(400, fail(400, error).1) }
        let opener = self.opener
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            let (ok, message) = opener(args)
            let out = ok ? Self.jsonData(["ok": true]) : Self.jsonData(["ok": false, "error": message])
            self?.queue.async { completion(200, out) }
        }
    }

    static let defaultOpener: @Sendable ([String]) -> (Bool, String) = { args in
        let r = Runner.run(executable: "/usr/bin/open", arguments: args, stdin: nil,
                           environment: ProcessInfo.processInfo.environment, timeout: 10)
        if r.status == 0 { return (true, "") }
        let line = r.stderrText.split(whereSeparator: \.isNewline).first.map { String($0.prefix(160)) } ?? ""
        return (false, line.isEmpty ? tr("send.err.open") : tr("send.err.openWhy", ["why": line]))
    }

    // MARK: 别家的模型列表

    /// GET /api/agents/models：`pigeon models --json`（现在只有 Antigravity：读它本机服务，没开时是上次存的）
    func performAgentModels(completion: @escaping @Sendable (Int, Data) -> Void) {
        guard let node = Detector.which("node") else { return completion(500, fail(500, tr("send.err.noNode")).1) }
        guard let scripts = scriptsDir() else { return completion(500, fail(500, tr("send.err.noScripts")).1) }
        let env = childEnvironment(nodePath: node), queue = self.queue
        let full = [scripts.appendingPathComponent("pigeon.mjs").path, "models", "--json"]
        DispatchQueue.global(qos: .userInitiated).async {
            let r = Runner.run(executable: node, arguments: full, stdin: nil, environment: env, cwd: Paths.home, timeout: 30)
            let (status, out) = Self.interpretRelay(r)
            queue.async { completion(status, out) }
        }
    }

    // MARK: 停下、重发（pigeon stop / pigeon resend）

    /// `POST /api/notes/<编号>/stop`、`POST /api/runs/<编号>/stop`：交给插件的 `pigeon stop <编号> --json`（它停整个进程组、记成已停止、
    /// 放掉并发位、上报）。退出码 0 回 200；没有这件 404；已经结束了、别的失败 409；编号不对 400
    func performStop(id: String, completion: @escaping @Sendable (Int, Data) -> Void) {
        guard Self.orderURL(id) != nil else { return completion(400, fail(400, tr("send.err.badBand")).1) }
        guard let node = Detector.which("node") else { return completion(500, fail(500, tr("send.err.noNode")).1) }
        guard let scripts = scriptsDir() else { return completion(500, fail(500, tr("send.err.noScripts")).1) }
        let env = childEnvironment(nodePath: node), queue = self.queue
        let full = [scripts.appendingPathComponent("pigeon.mjs").path, "stop", id, "--json"]
        DispatchQueue.global(qos: .userInitiated).async {
            let r = Runner.run(executable: node, arguments: full, stdin: nil, environment: env, cwd: Paths.home, timeout: 30)
            let (original, out) = Self.interpretRelay(r)
            let missing = original == 409 && (try? JSONSerialization.jsonObject(with: out) as? [String: Any])?["code"] as? String == "not_found"
            let status = missing ? 404 : original
            queue.async { completion(status, out) }
        }
    }

    /// `POST /api/runs/<编号>/resend`：照存下的派活原文在后台再派一次（`pigeon resend <编号> --background --json`），
    /// 马上回 `{ ok, id: 新编号, retry_of }`，活照常在后台做、照常上报。没有原文 400
    func performRunResend(id: String, snoozeOK: Bool = false, completion: @escaping @Sendable (Int, Data) -> Void) {
        guard Self.isRunID(id) else { return completion(400, fail(400, tr("send.err.badBand")).1) }
        guard Self.hasOrder(id) else { return completion(400, fail(400, tr("send.err.noOriginal")).1) }
        guard let node = Detector.which("node") else { return completion(500, fail(500, tr("send.err.noNode")).1) }
        guard let scripts = scriptsDir() else { return completion(500, fail(500, tr("send.err.noScripts")).1) }
        var env = sendEnvironment(nodePath: node)
        let queue = self.queue
        if snoozeOK {
            // 真正干活的是命令放到后台的那个进程，回来得比它晚，所以留一分钟等它来取
            let sendID = UUID().uuidString
            env["PIGEON_SEND_ID"] = sendID
            pendingGrants[sendID] = SendGrant(snoozeAgent: "codex")
            queue.asyncAfter(deadline: .now() + 60) { [weak self] in self?.pendingGrants[sendID] = nil }
        }
        let childEnv = env
        let full = [scripts.appendingPathComponent("pigeon.mjs").path, "resend", id, "--background", "--json"]
        DispatchQueue.global(qos: .userInitiated).async {
            let r = Runner.run(executable: node, arguments: full, stdin: nil, environment: childEnv, cwd: Paths.home, timeout: 30)
            let (status, out) = Self.interpretRelay(r)
            queue.async { completion(status, out) }
        }
    }

    // MARK: 一张纸条的全文

    static let bandPattern = try! NSRegularExpression(pattern: #"^[a-z]-[0-9a-f]{6,16}$"#)
    /// GET /api/notes/<编号>：`pigeon read <编号> --json --passive`，任务详情和频道查看原始正文和回信
    func performNoteFull(band: String, completion: @escaping @Sendable (Int, Data) -> Void) {
        guard Self.bandPattern.firstMatch(in: band, range: NSRange(band.startIndex..., in: band)) != nil else { return completion(400, fail(400, tr("send.err.badBand")).1) }
        guard let node = Detector.which("node") else { return completion(500, fail(500, tr("send.err.noNode")).1) }
        guard let scripts = scriptsDir() else { return completion(500, fail(500, tr("send.err.noScripts")).1) }
        // 页面查看全文不能算指挥取回了首单回信。
        let env = sendEnvironment(nodePath: node), queue = self.queue
        let full = [scripts.appendingPathComponent("pigeon.mjs").path, "read", band, "--json", "--passive"]
        DispatchQueue.global(qos: .userInitiated).async {
            let r = Runner.run(executable: node, arguments: full, stdin: nil, environment: env, cwd: Paths.home, timeout: 30)
            let (status, out) = Self.interpretRelay(r)
            queue.async { completion(status == 409 ? 404 : status, out) }
        }
    }

    /// 请插件把没人管了的消息收掉（`pigeon _reap`）：发送命令在确认前退出了的“等你确认”、
    /// 后台看护进程不在了的“进行中”。任务记录归插件写，应用只读，所以交给插件做。完成后在 queue 上回调。
    func performReap(completion: @escaping @Sendable () -> Void) {
        guard let node = Detector.which("node"), let scripts = scriptsDir() else { return completion() }
        let env = childEnvironment(nodePath: node), queue = self.queue
        let args = [scripts.appendingPathComponent("pigeon.mjs").path, "_reap"]
        DispatchQueue.global(qos: .utility).async {
            _ = Runner.run(executable: node, arguments: args, stdin: nil, environment: env, cwd: Paths.home, timeout: 30)
            queue.async { completion() }
        }
    }

    /// GET /api/trail/<编号或 run 的 id>：接活的 agent 一步步做了什么（`pigeon trail <id> --json`）
    static let runIdPattern = try! NSRegularExpression(pattern: #"^pg-[a-z0-9]{6,24}$"#)
    func performTrail(id: String, completion: @escaping @Sendable (Int, Data) -> Void) {
        let range = NSRange(id.startIndex..., in: id)
        guard Self.bandPattern.firstMatch(in: id, range: range) != nil || Self.runIdPattern.firstMatch(in: id, range: range) != nil
        else { return completion(400, fail(400, tr("send.err.badBand")).1) }
        guard let node = Detector.which("node") else { return completion(500, fail(500, tr("send.err.noNode")).1) }
        guard let scripts = scriptsDir() else { return completion(500, fail(500, tr("send.err.noScripts")).1) }
        let env = childEnvironment(nodePath: node), queue = self.queue
        let full = [scripts.appendingPathComponent("pigeon.mjs").path, "trail", id, "--json"]
        DispatchQueue.global(qos: .userInitiated).async {
            let r = Runner.run(executable: node, arguments: full, stdin: nil, environment: env, cwd: Paths.home, timeout: 20)
            let (status, out) = Self.interpretRelay(r)
            queue.async { completion(status == 409 ? 404 : status, out) }
        }
    }

    // MARK: 中继站

    static let relayTimeout: TimeInterval = 60
    static let relayActions: Set<String> = ["use", "archive", "unarchive", "delete"]

    /// POST /api/relay 的请求体 → `pigeon relay …` 的参数。use 不带 id 而带 host：那台不再单独用，跟着共用的
    static func relayArguments(_ req: [String: Any]) -> (args: [String]?, error: String) {
        let action = req["action"] as? String ?? ""
        guard relayActions.contains(action) else { return (nil, "action 只能是 use、archive、unarchive、delete") }
        let id = (req["id"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let host = (req["host"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if action == "use" {
            if id.isEmpty && host.isEmpty { return (nil, "要给对话 id") }
            return (["relay", "use", id.isEmpty ? "default" : id] + (host.isEmpty ? [] : ["--host", host]) + ["--json"], "")
        }
        guard !id.isEmpty else { return (nil, "要给对话 id") }
        return (["relay", action, id, "--json"], "")
    }

    /// 命令行最后一行是 JSON：退出码 0 原样回 200；用法错误 400；别的失败 409，正文里有 error
    static func interpretRelay(_ r: Runner.Result) -> (Int, Data) {
        if r.timedOut { return (504, jsonData(["ok": false, "uncertain": true, "error": tr("send.err.gaveUp")])) }
        let last = r.stdoutText.split(whereSeparator: \.isNewline).last.map(String.init) ?? ""
        if let d = last.data(using: .utf8), (try? JSONSerialization.jsonObject(with: d)) is [String: Any] {
            return (r.status == 0 ? 200 : r.status == 64 ? 400 : 409, d)
        }
        let said = r.stderrText.split(whereSeparator: \.isNewline).last.map { String($0.prefix(200)) } ?? ""
        return (500, jsonData(["ok": false, "error": said.isEmpty ? tr("send.err.relay", ["code": "\(r.status)"]) : said]))
    }

    /// GET（body 为 nil）：`pigeon relay list --json`；POST：换中继站、归档、恢复、删除用过的
    func performRelay(_ body: Data?, completion: @escaping @Sendable (Int, Data) -> Void) {
        var args = ["relay", "list", "--json"]
        if let body {
            guard let req = bodyObject(body) else { return completion(400, fail(400, "请求体必须是 JSON 对象").1) }
            let (a, error) = Self.relayArguments(req)
            guard let a else { return completion(400, fail(400, error).1) }
            args = a
        }
        guard let node = Detector.which("node") else { return completion(500, fail(500, tr("send.err.noNode")).1) }
        guard let scripts = scriptsDir() else { return completion(500, fail(500, tr("send.err.noScripts")).1) }
        let env = childEnvironment(nodePath: node), queue = self.queue, changes = body != nil
        let full = [scripts.appendingPathComponent("pigeon.mjs").path] + args
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            let r = Runner.run(executable: node, arguments: full, stdin: nil, environment: env,
                               cwd: Paths.home, timeout: Self.relayTimeout)
            let (status, out) = Self.interpretRelay(r)
            queue.async { [weak self] in
                completion(status, out)
                // 换了中继站，对话列表里哪条标成中继站跟着变
                if changes && status == 200 { self?.scheduleLoftsPush() }
            }
        }
    }

    // MARK: 重读远程

    /// `pigeon lofts --refresh`。同时来了几次就合并成一次。
    func performRefresh(completion: @escaping @Sendable (Int, Data) -> Void) {
        refreshWaiters.append(completion)
        guard refreshWaiters.count == 1 else { return }
        guard let node = Detector.which("node") else { return finishRefresh(500, fail(500, tr("send.err.noNode")).1) }
        guard let scripts = scriptsDir() else { return finishRefresh(500, fail(500, tr("send.err.noScripts")).1) }
        let args = [scripts.appendingPathComponent("pigeon.mjs").path, "lofts", "--refresh"]
        let env = childEnvironment(nodePath: node)
        let queue = self.queue
        DispatchQueue.global(qos: .utility).async { [weak self] in
            let r = Runner.run(executable: node, arguments: args, stdin: nil, environment: env,
                               cwd: Paths.home, timeout: Self.refreshTimeout)
            let out: Data
            if r.status == 0 && !r.timedOut {
                out = Self.jsonData(["ok": true])
            } else {
                // 命令行把原因写在错误输出或标准输出里（比如还没设中继站），哪边有就用哪边的最后一行
                let said = r.stderrText.split(whereSeparator: \.isNewline).last ?? r.stdoutText.split(whereSeparator: \.isNewline).last
                let err = r.timedOut ? tr("send.err.gaveUp") : (said.map { String($0.prefix(200)) } ?? tr("send.err.reread"))
                out = Self.jsonData(["ok": false, "error": err.isEmpty ? tr("send.err.reread") : err])
            }
            queue.async { [weak self] in
                self?.finishRefresh(200, out)
                self?.scheduleLoftsPush()
            }
        }
    }

    private func finishRefresh(_ status: Int, _ body: Data) {
        let waiters = refreshWaiters
        refreshWaiters = []
        for w in waiters { w(status, body) }
    }

    // MARK: 重读本机对话

    /// `pigeon lofts`（不带 `--refresh`，只扫本机，零 token 成本）。同时来了几次就合并成一次。
    func performLocalLoftsRefresh(completion: (@Sendable (Int, Data) -> Void)? = nil) {
        queue.async { [weak self] in
            guard let self else { completion?(500, Self.jsonData(["ok": false, "error": tr("app.quitting")])); return }
            if let completion { self.localRefreshWaiters.append(completion) }
            guard !self.localRefreshing else { return }
            self.localRefreshing = true
            guard let node = Detector.which("node") else {
                self.finishLocalRefresh(500, self.fail(500, tr("send.err.noNode")).1)
                return
            }
            guard let scripts = self.scriptsDir() else {
                self.finishLocalRefresh(500, self.fail(500, tr("send.err.noScripts")).1)
                return
            }
            let args = [scripts.appendingPathComponent("pigeon.mjs").path, "lofts"]
            let env = self.childEnvironment(nodePath: node)
            let queue = self.queue
            DispatchQueue.global(qos: .utility).async { [weak self] in
                let r = Runner.run(executable: node, arguments: args, stdin: nil, environment: env,
                                   cwd: Paths.home, timeout: 20)
                let out: Data
                if r.status == 0 && !r.timedOut {
                    out = Self.jsonData(["ok": true])
                } else {
                    let said = r.stderrText.split(whereSeparator: \.isNewline).last ?? r.stdoutText.split(whereSeparator: \.isNewline).last
                    let err = r.timedOut ? tr("send.err.scanTimeout") : (said.map { String($0.prefix(200)) } ?? tr("send.err.scan"))
                    out = Self.jsonData(["ok": false, "error": err.isEmpty ? tr("send.err.scan") : err])
                }
                queue.async { [weak self] in
                    self?.finishLocalRefresh(200, out)
                    self?.scheduleLoftsPush()
                }
            }
        }
    }

    private func finishLocalRefresh(_ status: Int, _ body: Data) {
        localRefreshing = false
        let waiters = localRefreshWaiters
        localRefreshWaiters = []
        for w in waiters { w(status, body) }
    }
}
