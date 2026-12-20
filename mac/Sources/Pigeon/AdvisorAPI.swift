import Darwin
import Foundation
import PigeonNotch

enum AdvisorAPI {
    static let path = "/api/assistant/advice"
    static let maxBody = 4096
    static let slot = DispatchSemaphore(value: 1)

    enum Failure: String, Error, Decodable {
        case disabled, secret, unavailable, busy, invalid, failed, timeout

        var status: Int {
            switch self {
            case .disabled: 403
            case .secret, .invalid: 400
            case .unavailable: 503
            case .busy: 409
            case .failed: 502
            case .timeout: 504
            }
        }

        var body: Data {
            let key = "assistant.advice.error"
            let fallback: String
            switch L10n.language {
            case "zh-Hans": fallback = "暂时无法提供建议。"
            case "zh-Hant": fallback = "暫時無法提供建議。"
            default: fallback = "Advice is temporarily unavailable."
            }
            let error = tr(key)
            return Hub.jsonData(["ok": false, "error": error == key ? fallback : error, "code": rawValue])
        }
    }

    /// Origin 必须和 Host 一致。三个环回地址各有独立的源。
    static func rejection(_ req: HTTPRequest, port: UInt16) -> Int? {
        guard let host = req.header("host")?.lowercased(), let origin = req.header("origin")?.lowercased(),
              origin == "http://" + host, Hub.allowedOrigins(port: port).contains(origin) else { return 403 }
        guard req.method == "POST" else { return 405 }
        guard req.body.count <= maxBody else { return 413 }
        let type = req.header("content-type")?.lowercased().split(separator: ";", omittingEmptySubsequences: false)
            .map { $0.trimmingCharacters(in: .whitespaces) }
        guard req.target == path, !req.body.isEmpty, req.header("content-encoding") == nil,
              type == ["application/json"] || type == ["application/json", "charset=utf-8"] else { return 400 }
        return nil
    }

    private struct Reply: Decodable {
        var ok: Bool
        var agent: String?
        var text: String?
        var intent: String?
        var code: Failure?
    }

    private struct Selection: Decodable {
        let agent: String
    }

    static func response(_ data: Data, for agent: String) -> (Int, Data) {
        if let reply = try? JSONDecoder().decode(Reply.self, from: data) {
            if !reply.ok, let failure = reply.code { return (failure.status, failure.body) }
            // 不能用另一个顾问的回复兜底。Codex 在具备无工具模式前只接受失败结果。
            if reply.ok, reply.agent == agent, ["claude", "minimax", "magpie"].contains(agent),
               let text = reply.text, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
               text.utf8.count <= 1600, let intent = reply.intent,
               ["diagnose", "image", "connect", "verify", "help"].contains(intent) {
                return (200, Hub.jsonData(["ok": true, "agent": agent, "text": text, "intent": intent]))
            }
        }
        return (Failure.failed.status, Failure.failed.body)
    }

    static func run(_ body: Data, scripts: URL?, port: UInt16, home: URL = Paths.home,
                    binDirs: String? = Paths.envValue("PIGEON_HEADLESS") == "1" ? Paths.envValue("PIGEON_BIN_DIRS") : nil) -> (Int, Data) {
        guard let selection = try? JSONDecoder().decode(Selection.self, from: body),
              ["claude", "minimax", "codex", "magpie"].contains(selection.agent) else {
            return (Failure.invalid.status, Failure.invalid.body)
        }
        guard let launch = ClaudeLoginCommand.launchPaths(home: home, path: Paths.envValue("PATH") ?? ""),
              let script = scripts?.appendingPathComponent("lib/advisor.mjs"),
              FileManager.default.isReadableFile(atPath: script.path) else {
            return (Failure.unavailable.status, Failure.unavailable.body)
        }
        let node = launch.node.path
        let tmp = Paths.envValue("TMPDIR").flatMap { $0.hasPrefix("/") ? $0 : nil }
            ?? FileManager.default.temporaryDirectory.path
        // 登录探测的短期缓存也只保留到本次请求结束，包括超时和脚本异常退出。
        let scratch = URL(fileURLWithPath: tmp).appendingPathComponent("pigeon-advisor-\(UUID().uuidString)")
        do {
            try FileManager.default.createDirectory(at: scratch, withIntermediateDirectories: false,
                                                    attributes: [.posixPermissions: 0o700])
        } catch { return (Failure.unavailable.status, Failure.unavailable.body) }
        defer { try? FileManager.default.removeItem(at: scratch) }
        var env = ["HOME": home.path, "TMPDIR": scratch.path, "PIGEON_PORT": String(port),
                   "PATH": (node as NSString).deletingLastPathComponent + ":/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"]
        env["PIGEON_BIN_DIRS"] = binDirs
        if selection.agent == "magpie" {
            // 只传应用实际连接的网关端口，网页传来的端口只用于核对预览。
            let endpoint = Magpie.port(env: ProcessInfo.processInfo.environment, home: home)
            guard Int(port) != endpoint else { return (Failure.unavailable.status, Failure.unavailable.body) }
            env["PIGEON_ADVISOR_MAGPIE_PORT"] = String(endpoint)
        }
        let result = execute(body, node: node, script: script, cwd: scratch, env: env)
        switch result {
        case .success(let data): return response(data, for: selection.agent)
        case .failure(let failure): return (failure.status, failure.body)
        }
    }

    private static func execute(_ body: Data, node: String, script: URL, cwd: URL,
                                env: [String: String]) -> Result<Data, Failure> {
        let process = Process(), input = Pipe(), output = Pipe()
        let writer = input.fileHandleForWriting
        // 仅这个管道忽略 SIGPIPE。子进程提前退出时写入会报错。
        guard fcntl(writer.fileDescriptor, F_SETNOSIGPIPE, 1) != -1,
              fcntl(writer.fileDescriptor, F_SETFL, O_NONBLOCK) != -1 else { return .failure(.failed) }
        process.executableURL = URL(fileURLWithPath: node)
        process.arguments = [script.path, "--pigeon-mac-advice"]
        process.environment = env
        process.currentDirectoryURL = cwd
        process.standardInput = input
        process.standardOutput = output
        process.standardError = FileHandle.nullDevice
        let done = DispatchSemaphore(value: 0)
        process.terminationHandler = { _ in done.signal() }
        let deadline = DispatchTime.now() + 75.5
        do { try process.run() } catch { return .failure(.unavailable) }
        defer {
            try? writer.close()
            try? output.fileHandleForReading.close()
            // 先用 EOF 和 SIGTERM 让 Node 收掉 CLI 进程组。
            if process.isRunning {
                process.terminate()
                if done.wait(timeout: .now() + 1.5) == .timedOut, process.isRunning {
                    kill(process.processIdentifier, SIGKILL)
                    _ = done.wait(timeout: .now() + 0.5)
                }
            }
        }

        var length = UInt32(body.count).bigEndian
        var frame = Data(bytes: &length, count: MemoryLayout<UInt32>.size)
        frame.append(body)
        do { try writer.write(contentsOf: frame) } catch { return .failure(.failed) }

        var fd = pollfd(fd: output.fileHandleForReading.fileDescriptor, events: Int16(POLLIN), revents: 0)
        var bytes = [UInt8](repeating: 0, count: 4096)
        var data = Data()
        while true {
            let now = DispatchTime.now()
            guard now < deadline else { return .failure(.timeout) }
            let ms = (deadline.uptimeNanoseconds - now.uptimeNanoseconds) / 1_000_000
            let ready = poll(&fd, 1, Int32(clamping: ms + 1))
            if ready < 0 && errno == EINTR { continue }
            guard ready > 0 else { return .failure(ready == 0 ? .timeout : .failed) }
            let count = Darwin.read(fd.fd, &bytes, bytes.count)
            if count < 0 && errno == EINTR { continue }
            guard count >= 0, data.count + count <= 8192 else { return .failure(.failed) }
            if count == 0 { break }
            data.append(contentsOf: bytes.prefix(count))
        }
        guard done.wait(timeout: deadline) == .success else { return .failure(.timeout) }
        guard process.terminationReason == .exit, process.terminationStatus == 0 else { return .failure(.failed) }
        return .success(data)
    }
}

extension Hub {
    func handleAdvice(_ req: HTTPRequest, conn: HTTPConnection, keepAlive: Bool) {
        if let status = AdvisorAPI.rejection(req, port: port) {
            return respondStatus(conn, status, AdvisorAPI.Failure.invalid.body, keepAlive: keepAlive)
        }
        let slot = AdvisorAPI.slot
        guard slot.wait(timeout: .now()) == .success else {
            return respondStatus(conn, AdvisorAPI.Failure.busy.status, AdvisorAPI.Failure.busy.body, keepAlive: keepAlive)
        }
        let scripts = pluginScriptsOverride ?? PluginScripts.locate()
        DispatchQueue.global(qos: .userInitiated).async { [self] in
            let (status, data) = AdvisorAPI.run(req.body, scripts: scripts, port: port)
            queue.async { [self] in
                slot.signal()
                respondStatus(conn, status, data, keepAlive: keepAlive)
            }
        }
    }
}
