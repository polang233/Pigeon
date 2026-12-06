import Foundation
import PigeonNotch

/// 接入 agent 和“Pigeon 改过的文件”：都交给插件的 `pigeon agents …`、`pigeon changes …`
/// （plugin/scripts/lib/connect.mjs、ledger.mjs，描述在 catalog.mjs），只有一份实现，命令行和应用看到的一样。
/// 应用只管三件事：添加前先写好入口脚本（指向“应用程序”里那份 mcp.mjs，见 MCPInstall）、调命令把结果原样回给网页、
/// 改完广播一声 `agents`，网页重读。接口见 docs/CONTRACT.md「接入 agent」「Pigeon 改过的文件」。
extension Hub {
    static let agentsTimeout: TimeInterval = 60

    /// 跑 `pigeon <args> --json`，回它打印的 JSON。退出码 0 → 200，64（用法不对）→ 400，别的非 0 → 409（照样把 JSON 回去，里面有 error）
    func performPigeonJSON(_ args: [String], timeout: TimeInterval = Hub.agentsTimeout, broadcastAfter: Bool = false,
                           completion: @escaping @Sendable (Int, Data) -> Void) {
        guard let node = Detector.which("node") else {
            return completion(500, Self.jsonData(["ok": false, "error": tr("agentsApi.noNode")]))
        }
        guard let scripts = pluginScriptsOverride ?? PluginScripts.locate() else {
            return completion(500, Self.jsonData(["ok": false, "error": tr("send.err.noScriptsBundled")]))
        }
        var env = childEnvironment(nodePath: node)
        env["PIGEON_CHANGE_BY"] = "app"
        let full = [scripts.appendingPathComponent("pigeon.mjs").path] + args + ["--json"]
        let q = queue
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            let r = Runner.run(executable: node, arguments: full, stdin: nil, environment: env, cwd: Paths.home, timeout: timeout)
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
            if status == 200, args.first == "agents", args.dropFirst().first == "list" { AgentNames.learn(from: body) }
            q.async {
                completion(status, body)
                if broadcastAfter, status == 200 { self?.broadcast(Self.envelope(type: "agents", key: "agents", json: Data("{}".utf8))) }
            }
        }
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

    private static func strings(_ v: Any?) -> [String] {
        (v as? [Any] ?? []).compactMap { $0 as? String }.filter { !$0.isEmpty && !$0.hasPrefix("-") && !$0.contains(",") }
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

    /// POST /api/agents/plan、/add、/remove、/test：请求体 { agent, places?, name?, send?, read? }
    func handleAgentsPost(_ verb: String, _ req: HTTPRequest, conn: HTTPConnection, keepAlive: Bool) {
        let obj = (try? JSONSerialization.jsonObject(with: req.body)) as? [String: Any] ?? [:]
        guard let agent = Self.agentArg(obj["agent"]) else {
            return respondStatus(conn, 400, Self.jsonData(["ok": false, "error": "要写 agent（比如 codex、cursor、other）"]), keepAlive: keepAlive)
        }
        var args = ["agents", verb, agent]
        let places = Self.strings(obj["places"])
        if !places.isEmpty { args += ["--places", places.joined(separator: ",")] }
        if let name = obj["name"] as? String {
            let clean = String(name.trimmingCharacters(in: .whitespacesAndNewlines).prefix(40))
            if !clean.isEmpty, !clean.hasPrefix("-") { args += ["--name", clean] }
        }
        for k in ["send", "read"] {
            if let v = obj[k] as? String, ["ask", "yes", "no", "off", "masked"].contains(v) { args += ["--\(k)", v] }
        }
        let respond: @Sendable (Int, Data) -> Void = { [weak self] status, body in self?.respondStatus(conn, status, body, keepAlive: keepAlive) }
        if verb == "add", agent != "other", !agent.hasPrefix("x-") {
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

    /// POST /api/storage/move：一步换数据目录并搬数据。来源固定是现在的数据目录，请求体只接受 { to }（空串表示搬回默认 ~/.pigeon）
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
        let args = to.isEmpty ? ["data", "move", "--default"] : ["data", "move", "--to=\(to)"]
        performPigeonJSON(args) { [weak self] status, body in
            self?.respondStatus(conn, status, body, keepAlive: keepAlive)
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
        lock.lock(); defer { lock.unlock() }
        return names[id]
    }
}
