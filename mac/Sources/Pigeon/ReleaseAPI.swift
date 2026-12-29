import Foundation

extension Hub {
    static func releaseNoteIDs(_ snapshot: Watch.Snapshot, now: Date) -> [String] {
        snapshot.notes.filter { now.timeIntervalSince($0.updated) < Watch.noteStaleAfter }.map(\.band)
    }

    /// 很久没进度的消息在界面上不算在路上，但看护进程还活着就是还在跑，更新要等它。
    static func releaseWatchedIDs(_ notes: [[String: Any]],
                                  alive: (Int32) -> Bool = { Paths.pidAlive($0) },
                                  processStart: (Int32) -> Double? = Paths.procStartTimeMs) -> [String] {
        notes.compactMap { note in
            guard let band = note["band"] as? String, let state = note["state"] as? String, Watch.inFlightStates.contains(state),
                  let pid = ((note["track"] as? [String: Any])?["watcher"] as? NSNumber)?.int32Value, pid > 1, alive(pid) else { return nil }
            // 编号被别的进程捡走：看护进程不会比任务最后一次更新还晚启动
            if let start = processStart(pid), let updated = (note["updated"] as? NSNumber)?.doubleValue, start > updated + 5000 { return nil }
            return band
        }
    }

    /// 有些旧占位没有 started，用占位时间戳（包括排队格式）或文件修改时间辨别 PID 复用。
    static func releaseRunActive(_ pid: Int32, slot: URL, meta: [String: Any],
                                 alive: (Int32) -> Bool = { Paths.pidAlive($0) },
                                 processStart: (Int32) -> Double? = Paths.procStartTimeMs) -> Bool {
        if let status = meta["status"] as? String, status != "running" { return false }
        guard alive(pid) else { return false }
        guard let start = processStart(pid) else { return true }
        let raw = readRegular(slot.path, limit: 256).map { String(decoding: $0, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines) } ?? ""
        let slotTime = raw.hasPrefix("waiting:") ? Double(raw.dropFirst("waiting:".count)) : Double(raw)
        let recorded = [(meta["started"] as? NSNumber)?.doubleValue, slotTime].compactMap { $0 }
            .filter { $0.isFinite && $0 > 0 }.min()
        let mtime = (try? slot.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate
        guard let recorded = recorded ?? mtime.map({ $0.timeIntervalSince1970 * 1000 }) else { return true }
        return start <= recorded + 5000
    }

    static func emptyReleaseRequest(_ req: HTTPRequest) -> Bool {
        req.target == req.path && req.body.count <= 64
            && req.header("content-type")?.split(separator: ";").first?.trimmingCharacters(in: .whitespaces).lowercased() == "application/json"
            && (try? JSONSerialization.jsonObject(with: req.body) as? [String: Any])?.isEmpty == true
    }

    /// 安装、取消、消费启动提示和插件升级都沿用原生网页的同源与内存令牌。
    func handleReleaseUpdate(_ req: HTTPRequest, conn: HTTPConnection, keepAlive: Bool) {
        let invalid = Self.jsonData(["ok": false, "code": "invalid"])
        guard canManageSnooze(req) else { return respondStatus(conn, 403, invalid, keepAlive: false) }
        guard Self.emptyReleaseRequest(req) else { return respondStatus(conn, 400, invalid, keepAlive: keepAlive) }
        guard let updater = releaseUpdater else { return respondStatus(conn, 501, invalid, keepAlive: keepAlive) }

        switch req.path {
        case "/api/version/plugin/update":
            guard !pluginUpdating, !themeSwitching else {
                return respondStatus(conn, 409, Self.jsonData(["ok": false, "code": "busy"]), keepAlive: keepAlive)
            }
            guard ClaudePluginUpdate.needsUpdate(version: versionInfo(installedPlugins: ClaudePluginUpdate.installedJSON())) else {
                return respondStatus(conn, 409, Self.jsonData(["ok": false, "code": "plugin"]), keepAlive: keepAlive)
            }
            pluginUpdating = true
            Task {
                let ok = ClaudePluginUpdate.run()
                queue.async { [self] in
                    pluginUpdating = false
                    respondStatus(conn, ok ? 200 : 503, Self.jsonData(["ok": ok, "code": ok ? "" : "plugin"]), keepAlive: keepAlive)
                }
            }
        default:
            Task {
                let state: ReleaseUpdate.State
                var installed: String?
                switch req.path {
                case "/api/version/update/start": state = await updater.start()
                case "/api/version/update/cancel": state = await updater.cancelWait()
                default:
                    installed = await updater.takeNotice()
                    state = await updater.status()
                }
                let body = Self.jsonData(["ok": true,
                                          "update": (try? JSONSerialization.jsonObject(with: JSONEncoder().encode(state))) ?? [:],
                                          "installedVersion": installed ?? ""])
                queue.async { [self] in respondStatus(conn, 200, body, keepAlive: keepAlive) }
            }
        }
    }
}

enum ClaudePluginUpdate {
    static let id = "pigeon@pigeon"
    private static var file: URL { DataReset.claudeDir.appendingPathComponent("plugins/installed_plugins.json") }

    static func installedJSON() -> String {
        (try? String(contentsOf: file, encoding: .utf8)) ?? ""
    }

    /// 只更新标准用户范围内的 Pigeon。旧格式的记录沿用用户安装的解释。
    static func userVersion(_ json: String) -> String? {
        guard let data = json.data(using: .utf8),
              let root = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return nil }
        let plugins = root["plugins"] as? [String: Any] ?? root
        let raw = plugins[id]
        let entries = raw as? [[String: Any]] ?? (raw as? [String: Any]).map { [$0] } ?? []
        guard let entry = entries.first(where: { $0["scope"] == nil || $0["scope"] as? String == "user" }) else { return nil }
        return entry["version"] as? String ?? (entry["installPath"] as? String).map { URL(fileURLWithPath: $0).lastPathComponent }
    }

    static func needsUpdate(version: [String: Any]) -> Bool {
        ReleaseCheck.isNewer(version["plugin"] as? String ?? "", than: version["claudeUserPlugin"] as? String ?? "")
    }

    static func run() -> Bool {
        guard let executable = DataReset.claudeCLI(), let before = userVersion(installedJSON()) else { return false }
        var env = ProcessInfo.processInfo.environment
        env["CLAUDE_CONFIG_DIR"] = DataReset.claudeDir.path
        // 本机 claude plugin update --help 确认了参数写法。保留 Claude 的额外确认，不传 --yes。
        let result = Runner.run(executable: executable, arguments: ["plugin", "update", id, "--scope", "user"],
                                stdin: nil, environment: env, cwd: Paths.home, timeout: 60)
        guard result.status == 0, let after = userVersion(installedJSON()) else { return false }
        return ReleaseCheck.isNewer(after, than: before)
    }
}
