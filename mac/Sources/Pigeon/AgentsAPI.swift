import Foundation
import PigeonNotch

/// 接入 agent 和“Pigeon 改过的文件”：都交给插件的 `pigeon agents …`、`pigeon changes …`
/// （plugin/scripts/lib/connect.mjs、ledger.mjs，描述在 catalog.mjs），只有一份实现，命令行和应用看到的一样。
/// 应用只管三件事：添加前先写好入口脚本（指向“应用程序”里那份 mcp.mjs，见 MCPInstall）、调命令把结果原样回给网页、
/// 改完广播一声 `agents`，网页重读。接口见 docs/CONTRACT.md「接入 agent」「Pigeon 改过的文件」。
extension Hub {
    static let agentsTimeout: TimeInterval = 60

    /// 冷启动时系统可能在加载 Node 和插件模块期间终止子进程。仅查询列表可重试一次，
    /// 两次共享原超时预算；已有业务回执、用户写入和真正投递都不重放。
    static func runAgentCommand(listing: Bool, timeout: TimeInterval,
                                run: (TimeInterval) -> Runner.Result) -> Runner.Result {
        guard listing, timeout > 0 else { return run(timeout) }
        let start = DispatchTime.now().uptimeNanoseconds
        let first = run(timeout * 2 / 3)
        guard (first.timedOut || first.status == SIGTERM), lastJSONObject(first.stdout) == nil else { return first }
        let remaining = timeout - Double(DispatchTime.now().uptimeNanoseconds - start) / 1_000_000_000
        return remaining > 0 ? run(remaining) : first
    }

    /// 跑插件命令并回传 JSON。退出码 0 → 200，64（用法不对）→ 400，别的非 0 → 409。
    func performPigeonJSON(_ args: [String], timeout: TimeInterval = Hub.agentsTimeout, broadcastAfter: Bool = false,
                           completion: @escaping @Sendable (Int, Data) -> Void) {
        let listing = args == ["agents", "list"]
        let testingClaude = args.starts(with: ["agents", "test", "claude", "--places"])
            && args.dropFirst(4).first?.split(separator: ",").contains("cli") == true
        let check = listing || testingClaude ? dispatchInput.claude.beginCheck() : nil
        guard let node = Detector.which("node") else {
            if check != nil { clearClaudeReceiver() }
            return completion(500, Self.jsonData(["ok": false, "error": tr("agentsApi.noNode")]))
        }
        guard let scripts = pluginScriptsOverride ?? PluginScripts.locate() else {
            if check != nil { clearClaudeReceiver() }
            return completion(500, Self.jsonData(["ok": false, "error": tr("send.err.noScriptsBundled")]))
        }
        let env = childEnvironment(nodePath: node).merging(["PIGEON_CHANGE_BY": "app"]) { _, value in value }
        let checkedAgent = args.starts(with: ["agents", "plan"]) ||
            (args.starts(with: ["agents", "add"]) && args.contains { $0.hasPrefix("--preview=") })
        let script = scripts.appendingPathComponent(checkedAgent ? "lib/agentscmd.mjs" : "pigeon.mjs").path
        let full = [script] + (checkedAgent ? Array(args.dropFirst()) : args) + ["--json"]
        let q = queue
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            let r = Self.runAgentCommand(listing: listing, timeout: timeout) { budget in
                Runner.run(executable: node, arguments: full, stdin: nil, environment: env, cwd: Paths.home, timeout: budget)
            }
            let out = Self.lastJSONObject(r.stdout)
            let status: Int
            let body: Data
            if let out {
                status = r.status == 0 ? 200 : r.status == 64 ? 400 : 409
                body = out
            } else {
                let said = r.stderrText.split(whereSeparator: \.isNewline).last.map { String($0.prefix(240)) } ?? ""
                status = 500
                body = Self.jsonData(["ok": false, "error": said.isEmpty ? tr("agentsApi.noResult", ["code": "\(r.status)"]) : said])
            }
            if status == 200, listing { AgentNames.learn(from: body) }
            q.async { [weak self] in
                if let self, let check {
                    let before = self.dispatchInput.claude.canSuggest
                    self.dispatchInput.claude.update(status == 200 && !r.timedOut ? body : Data(), started: check)
                    if before != self.dispatchInput.claude.canSuggest { self.syncDispatchFileIfNeeded() }
                }
                completion(status, body)
                if broadcastAfter, status == 200 { self?.broadcast(Self.envelope(type: "agents", key: "agents", json: Data("{}".utf8))) }
            }
        }
    }

    func clearClaudeReceiver() {
        let hadStatus = dispatchInput.claude.ready
        dispatchInput.claude = ClaudeReceiver()
        if hadStatus { syncDispatchFileIfNeeded() }
    }

    /// 输出里最后一个能读成 JSON 对象的：整段先试，不行再一行一行从后往前找
    static func lastJSONObject(_ data: Data) -> Data? {
        if (try? JSONSerialization.jsonObject(with: data)) is [String: Any] { return data }
        for line in String(decoding: data, as: UTF8.self).split(whereSeparator: \.isNewline).reversed() {
            let d = Data(line.utf8)
            if (try? JSONSerialization.jsonObject(with: d)) is [String: Any] { return d }
        }
        return nil
    }

    /// agent 的 id：catalog 里的（字母）、自己接的 x-名字、other。不收奇怪的字，免得拼进命令行参数
    static func agentArg(_ v: Any?) -> String? {
        guard let s = v as? String, !s.isEmpty, s.count <= 40,
              s.range(of: "^[a-z][a-z0-9-]*$", options: .regularExpression) != nil else { return nil }
        return s
    }
    static func changeArg(_ s: String) -> String? {
        s.range(of: "^[0-9]{8}-[0-9]{6}-[0-9a-f]{6}$", options: .regularExpression) != nil ? s : nil
    }

    /// POST /api/agents/plan、/add、/remove、/test：请求体 { agent, places?, name?, send?, read? }。`add` 还可带 `plan` 返回的 preview。
    func handleAgentsPost(_ verb: String, _ req: HTTPRequest, conn: HTTPConnection, keepAlive: Bool) {
        let obj = (try? JSONSerialization.jsonObject(with: req.body)) as? [String: Any] ?? [:]
        guard let agent = Self.agentArg(obj["agent"]) else {
            return respondStatus(conn, 400, Self.jsonData(["ok": false, "error": "要写 agent（比如 codex、cursor、other）"]), keepAlive: keepAlive)
        }
        var args = ["agents", verb, agent]
        // 不把写错的 places 静默丢掉：回退到默认位置可能意外改写 MCP 配置。
        guard let places = (obj["places"] ?? []) as? [String], places.allSatisfy({ Self.agentArg($0) != nil }),
              !places.contains("cli") || agent == "claude",
              !places.contains("grok-acp") || (agent == "cursor" && places == ["grok-acp"]) else {
            return respondStatus(conn, 400, Self.jsonData(["ok": false, "error": tr("agentsApi.badPlaces")]), keepAlive: keepAlive)
        }
        if !places.isEmpty { args += ["--places", places.joined(separator: ",")] }
        var invalidPreview = false
        if verb == "add", let raw = obj["preview"] {
            if let token = raw as? String, token.utf8.count == 64,
               token.range(of: "^[0-9a-f]{64}$", options: .regularExpression) != nil {
                args.append("--preview=" + token)
            } else {
                args.append("--preview=")
                invalidPreview = true
            }
        }
        if let name = obj["name"] as? String {
            let clean = String(name.trimmingCharacters(in: .whitespacesAndNewlines).prefix(40))
            if !clean.isEmpty, !clean.hasPrefix("-") { args += ["--name", clean] }
        }
        // 单独接收不动 MCP 的入口脚本和既有读写权限。
        let claudeManual = agent == "claude" && places.contains("cli") && !places.contains("desktop")
        for k in ["send", "read"] where !claudeManual {
            if let v = obj[k] as? String, ["ask", "yes", "no", "off", "masked"].contains(v) { args += ["--\(k)", v] }
        }
        let respond: @Sendable (Int, Data) -> Void = { [weak self] status, body in
            if agent == "claude", verb == "add" || verb == "remove" { self?.clearClaudeReceiver() }
            self?.respondStatus(conn, status, body, keepAlive: keepAlive)
        }
        // 只选 ACP 时不碰 MCP 入口。前三家未指定位置时仍默认添加 config，OpenCode 只接收。
        let acpOnly = ACPAgent.receiveOnly.contains(agent) || Set(places) == ["acp"] || places == ["grok-acp"]
        if verb == "add", !invalidPreview, !acpOnly, !claudeManual, agent != "minimax", agent != "other", !agent.hasPrefix("x-") {
            // 先写好入口脚本：指向这个应用（或“应用程序”里那份）的 mcp.mjs，不让命令行自己挑
            if let err = MCPInstall.prepareWrapper(scriptsDir: pluginScriptsOverride ?? PluginScripts.locate()) {
                return respondStatus(conn, 409, Self.jsonData(["ok": false, "error": err]), keepAlive: keepAlive)
            }
        }
        performPigeonJSON(args, broadcastAfter: verb == "add" || verb == "remove", completion: respond)
    }

    /// /api/changes/<id> 和 /api/changes/<id>/restore
    func handleChanges(_ method: String, _ path: String, _ req: HTTPRequest, conn: HTTPConnection, keepAlive: Bool) {
        let respond: @Sendable (Int, Data) -> Void = { [weak self] status, body in self?.respondStatus(conn, status, body, keepAlive: keepAlive) }
        if path == "/api/changes" {
            guard method == "GET" else { return methodNotAllowed(conn, keepAlive: keepAlive) }
            return performPigeonJSON(["changes", "list"], completion: respond)
        }
        var rest = String(path.dropFirst("/api/changes/".count))
        let restore = rest.hasSuffix("/restore")
        if restore { rest = String(rest.dropLast("/restore".count)) }
        guard let id = Self.changeArg(rest) else {
            return respondStatus(conn, 404, Self.jsonData(["ok": false, "error": tr("agentsApi.noChange")]), keepAlive: keepAlive)
        }
        switch (method, restore) {
        case ("GET", false):
            performPigeonJSON(["changes", "show", id], completion: respond)
        case ("POST", true):
            let obj = (try? JSONSerialization.jsonObject(with: req.body)) as? [String: Any] ?? [:]
            performPigeonJSON(["changes", "restore", id] + ((obj["force"] as? Bool) == true ? ["--force"] : []), broadcastAfter: true, completion: respond)
        default:
            methodNotAllowed(conn, keepAlive: keepAlive)
        }
    }

    /// 发现上次搬家进程中途退出留下死标记时触发一次 `pigeon data storage` 自动搬回并清锁；
    /// 恢复失败后退避 30 秒 → 60 秒再试，不每 2 秒起一次 node 进程，并记下失败原因让写入接口报清楚错。
    func recoverInterruptedMoveIfNeeded(force: Bool = false) {
        guard !storageRecovering, !storageMove.running,
              let marker = Paths.activeStorageMove(),
              (marker["alive"] as? Bool) != true else { return }
        let token = (marker["token"] as? String) ?? ""
        if !token.isEmpty && token != lastRecoveryMarkerToken {
            lastRecoveryMarkerToken = token
            recoveryFailCount = 0
            nextRecoveryAttempt = Date.distantPast
            Paths.clearRecoveryFailure()
        }
        if !force {
            guard Date() >= nextRecoveryAttempt else { return }
        }
        storageRecovering = true
        lastRecoveryAttempt = Date()
        performPigeonJSON(["data", "storage"], timeout: 0) { [weak self] _, body in
            guard let self else { return }
            self.storageRecovering = false
            if !Paths.hasInterruptedStorageMove() {
                self.recoveryFailCount = 0
                self.nextRecoveryAttempt = Date.distantPast
                self.lastRecoveryMarkerToken = ""
                Paths.clearRecoveryFailure()
                self.scheduleLoftsPush()
                self.syncDispatchFileIfNeeded()
            } else {
                var reason = ""
                if let obj = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any],
                   let im = obj["interruptedMove"] as? [String: Any],
                   let why = im["reason"] as? String {
                    reason = why
                }
                self.recoveryFailCount += 1
                let delay: TimeInterval = self.recoveryFailCount == 1 ? 30 : 60
                self.nextRecoveryAttempt = Date().addingTimeInterval(delay)
                Paths.setRecoveryFailure(token: token, reason: reason.isEmpty ? "无法自动恢复" : reason)
            }
        }
    }

    /// POST /api/storage/move：后台异步搬数据目录（不受 60 秒 agentsTimeout 限制）。
    /// 来源固定是现在的数据目录，请求体只接受 { to }（空串表示搬回默认目录）。
    /// 立刻返回 202 { ok: true, running: true, jobId }，网页轮询 GET /api/storage/move 看进度和结果。
    func handleStorageMove(_ req: HTTPRequest, conn: HTTPConnection, keepAlive: Bool) {
        let obj = (try? JSONSerialization.jsonObject(with: req.body)) as? [String: Any] ?? [:]
        if obj["from"] != nil {
            return respondStatus(conn, 400, Self.jsonData(["ok": false, "error": tr("agentsApi.storageMove.noFrom")]), keepAlive: keepAlive)
        }
        guard let rawTo = obj["to"] as? String else {
            return respondStatus(conn, 400, Self.jsonData(["ok": false, "error": tr("agentsApi.storageMove.needTo")]), keepAlive: keepAlive)
        }
        let to = rawTo.trimmingCharacters(in: .whitespacesAndNewlines)
        if to.hasPrefix("-") {
            return respondStatus(conn, 400, Self.jsonData(["ok": false, "error": tr("agentsApi.storageMove.needTo")]), keepAlive: keepAlive)
        }
        if storageMove.running || Paths.isStorageMoving() {
            return respondStatus(conn, 409, Self.jsonData(["ok": false, "code": "move_in_progress", "error": tr("agentsApi.storageMove.inProgress")]), keepAlive: keepAlive)
        }
        guard let node = Detector.which("node") else {
            return respondStatus(conn, 500, Self.jsonData(["ok": false, "error": tr("agentsApi.noNode")]), keepAlive: keepAlive)
        }
        guard let scripts = pluginScriptsOverride ?? PluginScripts.locate() else {
            return respondStatus(conn, 500, Self.jsonData(["ok": false, "error": tr("send.err.noScriptsBundled")]), keepAlive: keepAlive)
        }
        let jobId = UUID().uuidString.prefix(8).lowercased()
        let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
        storageMove = StorageMoveState(running: true, id: String(jobId), to: to, startedAt: nowMs, finishedAt: nil, status: 202, resultData: nil)
        let args = to.isEmpty ? ["data", "move", "--default"] : ["data", "move", "--to=\(to)"]
        var env = childEnvironment(nodePath: node)
        env["PIGEON_CHANGE_BY"] = "app"
        let full = [scripts.appendingPathComponent("pigeon.mjs").path] + args + ["--json"]
        let q = queue
        let frozenEnv = env
        respondStatus(conn, 202, Self.jsonData(["ok": true, "running": true, "jobId": String(jobId)]), keepAlive: keepAlive)

        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            // 搬数据目录可能跨磁盘、文件很多，不设 60 秒超时（timeout: 0 表示等到底）
            let r = Runner.run(executable: node, arguments: full, stdin: nil, environment: frozenEnv, cwd: Paths.home, timeout: 0)
            let out = Self.lastJSONObject(r.stdout)
            let status: Int
            let body: Data
            if let out {
                status = r.status == 0 ? 200 : r.status == 64 ? 400 : 409
                body = out
            } else {
                let said = r.stderrText.split(whereSeparator: \.isNewline).last.map { String($0.prefix(240)) } ?? ""
                status = 500
                body = Self.jsonData(["ok": false, "error": said.isEmpty ? tr("agentsApi.noResult", ["code": "\(r.status)"]) : said])
            }
            let endMs = Int64(Date().timeIntervalSince1970 * 1000)
            q.async { [weak self] in
                guard let self else { return }
                self.storageMove.running = false
                self.storageMove.finishedAt = endMs
                self.storageMove.status = status
                self.storageMove.resultData = body
                if status == 200 {
                    self.scheduleLoftsPush()
                    self.syncDispatchFileIfNeeded()
                }
            }
        }
    }

    /// GET /api/storage/move：查询当前搬家任务进度或最近一次结果（读 .pigeon-moving.json + 内存任务状态）
    func handleStorageMoveStatus(conn: HTTPConnection, keepAlive: Bool) {
        let marker = Paths.activeStorageMove()
        let markerAlive = (marker?["alive"] as? Bool) == true
        if !storageMove.running && marker != nil && !markerAlive {
            recoverInterruptedMoveIfNeeded()
        }
        if storageMove.running || markerAlive {
            var body: [String: Any] = [
                "ok": true,
                "running": true,
                "jobId": storageMove.id,
                "phase": marker?["phase"] as? String ?? "preparing",
                "done": (marker?["done"] as? NSNumber)?.intValue ?? 0,
                "total": (marker?["total"] as? NSNumber)?.intValue ?? 0,
                "startedAt": (marker?["startedAt"] as? NSNumber)?.int64Value ?? storageMove.startedAt,
            ]
            if let from = marker?["from"] as? String { body["from"] = from }
            if let to = marker?["to"] as? String { body["to"] = to }
            if !storageMove.running && markerAlive { body["external"] = true }
            return respondStatus(conn, 200, Self.jsonData(body), keepAlive: keepAlive)
        }
        if let resData = storageMove.resultData,
           let resObj = (try? JSONSerialization.jsonObject(with: resData)) as? [String: Any] {
            let body: [String: Any] = [
                "ok": true,
                "running": false,
                "jobId": storageMove.id,
                "status": storageMove.status,
                "finishedAt": storageMove.finishedAt ?? 0,
                "result": resObj,
            ]
            return respondStatus(conn, 200, Self.jsonData(body), keepAlive: keepAlive)
        }
        respondStatus(conn, 200, Self.jsonData(["ok": true, "running": false]), keepAlive: keepAlive)
    }

    /// POST /api/storage/reset-dir：只把设置里的 storage.dataDir 改回空串（默认目录），不搬数据。
    func handleStorageResetDir(conn: HTTPConnection, keepAlive: Bool) {
        if storageMove.running || Paths.isStorageMoving() {
            return respondStatus(conn, 409, Self.jsonData(["ok": false, "code": "move_in_progress", "error": tr("agentsApi.storageMove.inProgress")]), keepAlive: keepAlive)
        }
        performPigeonJSON(["data", "use-default"]) { [weak self] status, body in
            self?.respondStatus(conn, status, body, keepAlive: keepAlive)
        }
    }

    /// POST /api/storage/recover：用户手动点“再试一次”恢复上次中断的搬家（立即尝试，不受退避限制）。
    func handleStorageRecover(conn: HTTPConnection, keepAlive: Bool) {
        if storageMove.running || Paths.isStorageMoving() {
            return respondStatus(conn, 409, Self.jsonData(["ok": false, "code": "move_in_progress", "error": tr("agentsApi.storageMove.inProgress")]), keepAlive: keepAlive)
        }
        nextRecoveryAttempt = Date.distantPast
        let token = (Paths.activeStorageMove()?["token"] as? String) ?? ""
        performPigeonJSON(["data", "storage"], timeout: 0) { [weak self] status, body in
            guard let self else { return }
            guard status == 200, let snap = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any] else {
                return self.respondStatus(conn, status, body, keepAlive: keepAlive)
            }
            if let im = snap["interruptedMove"] as? [String: Any] {
                let reason = (im["reason"] as? String) ?? "无法自动恢复"
                self.recoveryFailCount = max(1, self.recoveryFailCount + 1)
                let delay: TimeInterval = self.recoveryFailCount == 1 ? 30 : 60
                self.nextRecoveryAttempt = Date().addingTimeInterval(delay)
                Paths.setRecoveryFailure(token: token, reason: reason)
                let out: [String: Any] = ["ok": true, "recovered": false, "error": reason, "storage": snap]
                self.respondStatus(conn, 200, Self.jsonData(out), keepAlive: keepAlive)
            } else {
                self.recoveryFailCount = 0
                self.nextRecoveryAttempt = Date.distantPast
                self.lastRecoveryMarkerToken = ""
                Paths.clearRecoveryFailure()
                self.scheduleLoftsPush()
                self.syncDispatchFileIfNeeded()
                let out: [String: Any] = ["ok": true, "recovered": true, "storage": snap]
                self.respondStatus(conn, 200, Self.jsonData(out), keepAlive: keepAlive)
            }
        }
    }

    /// POST /api/storage/abandon：放弃上次中断且未恢复的搬家（只清标记和日志、不删任何数据文件，列出各目录文件）。
    func handleStorageAbandon(conn: HTTPConnection, keepAlive: Bool) {
        if storageMove.running || Paths.isStorageMoving() {
            return respondStatus(conn, 409, Self.jsonData(["ok": false, "code": "move_in_progress", "error": tr("agentsApi.storageMove.inProgress")]), keepAlive: keepAlive)
        }
        performPigeonJSON(["data", "move", "--abandon"]) { [weak self] status, body in
            guard let self else { return }
            if status == 200 {
                self.recoveryFailCount = 0
                self.nextRecoveryAttempt = Date.distantPast
                self.lastRecoveryMarkerToken = ""
                Paths.clearRecoveryFailure()
                self.scheduleLoftsPush()
                self.syncDispatchFileIfNeeded()
            }
            self.respondStatus(conn, status, body, keepAlive: keepAlive)
        }
    }

    /// 旧接口 POST /api/mcp { client, enable }：改成添加、移除那一家（照样只加只删、记台账）
    func handleMCPCompat(_ req: HTTPRequest, conn: HTTPConnection, keepAlive: Bool) {
        let obj = (try? JSONSerialization.jsonObject(with: req.body)) as? [String: Any] ?? [:]
        let client = (obj["client"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard MCPInstall.Client(rawValue: client) != nil else {
            return respondStatus(conn, 400, Self.jsonData(["error": "client 只能是 codex、antigravity、cursor"]), keepAlive: keepAlive)
        }
        let enable = (obj["enable"] as? Bool) ?? true
        if enable, let err = MCPInstall.prepareWrapper(scriptsDir: pluginScriptsOverride ?? PluginScripts.locate()) {
            return respondStatus(conn, 400, Self.jsonData(["error": err]), keepAlive: keepAlive)
        }
        let scripts = pluginScriptsOverride ?? PluginScripts.locate()
        performPigeonJSON(["agents", enable ? "add" : "remove", client], broadcastAfter: true) { [weak self] status, body in
            guard let self else { return }
            if status != 200 {
                let err = ((try? JSONSerialization.jsonObject(with: body)) as? [String: Any])?["error"] as? String ?? tr("agentsApi.notChanged")
                return self.respondStatus(conn, 400, Self.jsonData(["error": err]), keepAlive: keepAlive)
            }
            let res = MCPInstall.body(scriptsDir: scripts)
            self.respondStatus(conn, 200, res, keepAlive: keepAlive)
            self.broadcast(Self.envelope(type: "mcp", key: "mcp", json: Self.singleLine(res)))
        }
    }
}

/// catalog.mjs 里后加的几家（Gemini CLI、Windsurf……）和自己接的客户端叫什么：读 `pigeon agents list` 时记下来，
/// 刘海、通知、派活建议里说名字时用。还没读过时就用它的 id
enum AgentNames {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var names: [String: String] = [:]

    static func learn(from body: Data) {
        guard let obj = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any] else { return }
        var m: [String: String] = [:]
        for key in ["agents", "custom"] {
            for a in obj[key] as? [[String: Any]] ?? [] {
                if let id = a["id"] as? String, let n = a["name"] as? String, !n.isEmpty { m[id] = n }
            }
        }
        lock.lock(); names.merge(m) { _, new in new }; lock.unlock()
    }

    static func name(_ id: String) -> String? {
        if id == "minimax" { return "MiniMax" }
        lock.lock(); defer { lock.unlock() }
        if let name = names[id] { return name }
        return ACPAgent(rawValue: id) == nil ? nil : AgentKind(rawValue: id)?.displayName
    }
}
