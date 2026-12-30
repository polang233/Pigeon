import Foundation
import PigeonNotch

/// 新界面要的接口：对话状态、等你处理的一队、暂停、分派建议、magpie、刘海。
extension Hub {
    // MARK: 对话

    func composeLofts(now: Date = Date()) -> Data {
        let file = try? Data(contentsOf: Paths.loftsFile)
        return Self.singleLine(LoftsComposer.compose(file: file, tracker: sessions, now: now))
    }

    private func loftsFileMTime() -> Date? {
        (try? FileManager.default.attributesOfItem(atPath: Paths.loftsFile.path))?[.modificationDate] as? Date
    }

    /// 每 2 秒一次
    func loftsTickFired() {
        if Paths.hasInterruptedStorageMove() {
            recoverInterruptedMoveIfNeeded()
        }
        // 插件添加、移除接收方时直接改设置文件，安装检测结果可能完全没变。
        // 临时停用到点了没有人来通知，也在这里发现。
        let settings = Settings.object()
        if let roster = dispatchInput.roster,
           roster != Dispatch.Roster(settings) || dispatchInput.snoozed != Snooze.active(settings) {
            syncDispatchFileIfNeeded()
            onSettings?(Settings.load())
        } else if dispatchInput.alive?.contains("claude@local") == true, !dispatchInput.claude.canSuggest {
            syncDispatchFileIfNeeded()
        }
        let now = Date()
        var changed = false
        let m = loftsFileMTime()
        if m != loftsMTime { loftsMTime = m; changed = true }
        if sessions.hasTransition(from: lastLoftsTick, to: now) { changed = true }
        lastLoftsTick = now
        if sessions.prune(now: now) { changed = true }
        if changed { scheduleLoftsPush() }
    }

    /// 变了就推，合并成最多每 500 毫秒一次；内容没变不推。
    func scheduleLoftsPush() {
        guard !loftsPending else { return }
        loftsPending = true
        let wait = max(0, 0.5 - Date().timeIntervalSince(lastLoftsPush))
        queue.asyncAfter(deadline: .now() + wait) { [weak self] in
            guard let self else { return }
            self.loftsPending = false
            let body = self.composeLofts()
            guard body != self.lastLoftsJSON else { return }
            self.lastLoftsJSON = body
            self.lastLoftsPush = Date()
            self.broadcast(Self.envelope(type: "lofts", key: "lofts", json: body))
            self.onLofts?(body)
        }
    }

    // MARK: 等你处理的一队

    func queueChanged() {
        broadcast(Self.envelope(type: "queue", key: "items", json: asks.itemsArray()))
        onQueue?(asks.snapshot())
    }

    func handleAsk(_ req: HTTPRequest, conn: HTTPConnection, keepAlive: Bool) {
        guard let body = (try? JSONSerialization.jsonObject(with: req.body)) as? [String: Any] else {
            return respondStatus(conn, 400, Self.jsonData(["error": "请求体必须是 JSON 对象"]), keepAlive: keepAlive)
        }
        let post = Settings.object()["post"] as? [String: Any]
        let def = (post?["crossTimeoutSec"] as? NSNumber)?.intValue ?? 90
        switch asks.ask(body, conn: conn, keepAlive: keepAlive, defaultTimeoutSec: def > 0 ? def : 90) {
        case .invalid:
            return respondStatus(conn, 400, Self.jsonData(["error": "kind 只能是 cross、relay、split、edit"]), keepAlive: keepAlive)
        case .conflict:
            // 插件收到非 200 会另弹系统确认框。冲突的请求明确拦下，保留原请求。
            return respondStatus(conn, 200, Self.jsonData(["action": "block"]), keepAlive: keepAlive)
        case .waiting: break
        }
        // 成功时连接一直挂着，等 resolve 回话
        if let sendID = body["send_id"] as? String, !sendID.isEmpty {
            sendAsked(sendID: sendID, band: body["band"] as? String ?? "")
        }
    }

    func handleResolve(id: String, _ req: HTTPRequest, conn: HTTPConnection, keepAlive: Bool) {
        let action = ((try? JSONSerialization.jsonObject(with: req.body)) as? [String: Any])?["action"] as? String ?? ""
        guard AskQueue.actions.contains(action) else {
            return respondStatus(conn, 400, Self.jsonData(["error": "action 只能是 release、release_masked、block"]), keepAlive: keepAlive)
        }
        if asks.resolve(id: id, action: action) {
            respondStatus(conn, 200, Self.jsonData(["ok": true, "action": action]), keepAlive: keepAlive)
        } else if asks.isCut(id: id) {
            respondStatus(conn, 409, Self.jsonData(["error": tr("queue.err.tooLong")]), keepAlive: keepAlive)
        } else {
            respondStatus(conn, 404, Self.jsonData(["error": tr("queue.err.gone")]), keepAlive: keepAlive)
        }
    }

    func currentQueue(_ completion: @escaping @Sendable (Data) -> Void) {
        queue.async { [weak self] in
            guard let self else { return }
            completion(self.asks.snapshot())
        }
    }

    func currentLofts(_ completion: @escaping @Sendable (Data) -> Void) {
        queue.async { [weak self] in
            guard let self else { return }
            completion(self.composeLofts())
        }
    }

    /// “以后直接转”：仅在成功处理当前转派后改设置。默认放行沿用回车的打码规则。
    func autoRelay(id: String) {
        queue.async { [weak self] in
            guard let self, let item = self.asks.items.first(where: { $0.id == id && $0.kind == "relay" }) else { return }
            let mode = (Settings.object()["secrets"] as? [String: Any])?["mode"] as? String
            let mask = mode != "off" && (!item.secrets.isEmpty || !Secrets.find(in: item.text).isEmpty)
            guard self.asks.resolve(id: id, action: mask ? "release_masked" : "release") else { return }
            self.updateSettings { root in
                var post = root["post"] as? [String: Any] ?? [:]
                post["askRelay"] = false
                root["post"] = post
            }
        }
    }

    /// action：`release`、`release_masked`、`block`
    func resolveQueue(id: String, action: String) {
        guard AskQueue.actions.contains(action) else { return }
        queue.async { [weak self] in
            self?.asks.resolve(id: id, action: action)
        }
    }

    // MARK: 暂停

    /// 改 `paused`，保留其余设置，返回存下的设置原文；失败返回 nil。在 queue 上调用。
    @discardableResult
    func applyPause(loft: String?, on: Bool) -> Data? {
        do {
            let body = try Settings.update { root in
                var paused = root["paused"] as? [String: Any] ?? [:]
                var lofts = paused["lofts"] as? [String: Any] ?? [:]
                if let loft, !loft.isEmpty {
                    lofts[loft] = on ? true : nil
                } else {
                    paused["all"] = on
                }
                paused["lofts"] = lofts
                if paused["all"] == nil { paused["all"] = false }
                root["paused"] = paused
            }
            settingsChanged(body)
            return body
        } catch {
            FileHandle.standardError.write(Data("保存暂停状态失败：\(error)\n".utf8))
            return nil
        }
    }

    /// 从应用里（菜单、刘海）改一处设置：其余字段原样保留，存好后广播给页面。
    func updateSettings(_ change: @escaping @Sendable (inout [String: Any]) -> Void) {
        queue.async { [weak self] in
            guard let self else { return }
            do {
                self.settingsChanged(try Settings.update(change))
            } catch {
                FileHandle.standardError.write(Data("保存设置失败：\(error)\n".utf8))
            }
        }
    }

    /// `loft` 为 nil 表示全部
    func setPaused(loft: String?, on: Bool) {
        queue.async { [weak self] in self?.applyPause(loft: loft, on: on) }
    }

    func handlePause(_ req: HTTPRequest, conn: HTTPConnection, keepAlive: Bool) {
        guard let obj = (try? JSONSerialization.jsonObject(with: req.body)) as? [String: Any], let on = obj["on"] as? Bool else {
            return respondStatus(conn, 400, Self.jsonData(["error": "需要 {\"on\": true 或 false}"]), keepAlive: keepAlive)
        }
        guard let saved = applyPause(loft: obj["loft"] as? String, on: on) else {
            return respondStatus(conn, 500, Self.jsonData(["error": "保存设置失败"]), keepAlive: keepAlive)
        }
        let paused = ((try? JSONSerialization.jsonObject(with: saved)) as? [String: Any])?["paused"] ?? [String: Any]()
        respondStatus(conn, 200, Self.jsonData(["ok": true, "paused": paused]), keepAlive: keepAlive)
    }

    // MARK: 对外的发送、打开、建议

    func send(_ body: Data, completion: @escaping @Sendable (Data) -> Void) {
        queue.async { [weak self] in self?.performSend(body) { _, data in completion(data) } }
    }

    func open(_ body: Data, completion: @escaping @Sendable (Data) -> Void) {
        queue.async { [weak self] in self?.performOpen(body) { _, data in completion(data) } }
    }

    func suggest(_ body: Data, completion: @escaping @Sendable (Data) -> Void) {
        queue.async { [weak self] in
            guard let self else { return }
            self.performSuggest(body) { _, result in completion(result) }
        }
    }

    // MARK: 分派建议

    func performSuggest(_ body: Data, completion: @escaping @Sendable (Int, Data) -> Void) {
        guard let obj = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any] else {
            return completion(400, Self.jsonData(["error": "请求体必须是 JSON 对象"]))
        }
        let settings = Settings.object()
        let ctx = Dispatch.context(settings: settings, input: dispatchInput)
        let text = obj["text"] as? String ?? "", to = obj["to"] as? String, from = obj["from"] as? String
        let s = Dispatch.suggest(text: text, to: to, from: from, ctx)
        let base = Self.jsonData(s.json)
        guard to?.isEmpty != false, s.rule.isEmpty, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              !ctx.rules.contains(where: { $0.on && Dispatch.matches(text, $0) }),
              (settings["dispatch"] as? [String: Any])?["smart"] as? Bool != false,
              let node = Detector.which("node"), let scripts = pluginScriptsOverride ?? PluginScripts.locate() else {
            return completion(200, base)
        }
        let sender = from.flatMap { $0.isEmpty ? nil : $0 } ?? (ctx.leads.count == 1 ? ctx.leads.first ?? "" : "")
        let input = Self.jsonData(["text": text, "from": String(sender.prefix(256))])
        let args = [scripts.appendingPathComponent("lib/smart-dispatch.mjs").path]
        let env = childEnvironment(nodePath: node), q = queue
        DispatchQueue.global(qos: .utility).async {
            let result = Runner.run(executable: node, arguments: args, stdin: input, environment: env, cwd: Paths.home, timeout: 3)
            q.async {
                guard result.status == 0, !result.timedOut, let bytes = Self.lastJSONObject(result.stdout),
                      let object = (try? JSONSerialization.jsonObject(with: bytes)) as? [String: Any],
                      let rank = object["smart"] as? [String: Any],
                      (Settings.object()["dispatch"] as? [String: Any])?["smart"] as? Bool != false,
                      var reply = (try? JSONSerialization.jsonObject(with: base)) as? [String: Any] else {
                    return completion(200, base)
                }
                reply["smart"] = rank
                completion(200, Self.jsonData(reply))
            }
        }
    }

    func handleDispatchPut(_ req: HTTPRequest, conn: HTTPConnection, keepAlive: Bool) {
        guard let obj = (try? JSONSerialization.jsonObject(with: req.body)) as? [String: Any], let input = Dispatch.Input(obj) else {
            return respondStatus(conn, 400, Self.jsonData(["error": "请求体必须是 JSON 对象"]), keepAlive: keepAlive)
        }
        let settings = Settings.object()
        let roster = Dispatch.Roster(settings)
        var checked = input
        checked.roster = roster
        checked.snoozed = Snooze.active(settings)
        checked.claude = dispatchInput.claude
        if !roster.canReceive("claude") { checked.claude = ClaudeReceiver() }
        checked.alive = input.alive?.filter { key in
            guard let (agent, loft) = Dispatch.splitKey(key), roster.canReceive(agent, loft: loft) else { return false }
            if agent == "claude" { return checked.claude.canSuggest }
            if agent == "minimax" { return lastAgents?.minimax.installed == true }
            // 网页可能刚重读过 /api/agents，本机 30 秒一次的安装检测还没更新。
            if let acp = ACPAgent(rawValue: agent) { return acp.available() }
            return true
        }
        // 网页可能还拿着移除前的名单，提示正文里的旧规则也要一起去掉。
        let leads = Set(Dispatch.leadKeys(settings: settings))
        if checked.alive != input.alive || !leads.isSuperset(of: input.texts.keys)
            || (settings["leads"] == nil && settings["lead"] == nil && !input.text.isEmpty)
            || checked.needsClaudeRebuild(settings: settings) {
            checked.rebuildPrompts(settings: settings)
        }
        let data = dispatchData(checked, settings: settings)
        do {
            let dir = try Paths.ensureDataDir()
            try data.write(to: dir.appendingPathComponent("dispatch.json"), options: .atomic)
        } catch let e as Paths.DataDirError {
            let status: Int
            let code: String
            switch e {
            case .storageMoving, .storageRecovering: status = 409; code = "storage_moving"
            case .storageRecoveryFailed: status = 409; code = "move_interrupted"
            case .volumeUnmounted: status = 503; code = "volume_unmounted"
            }
            return respondStatus(conn, status, Self.jsonData(["ok": false, "code": code, "error": e.localizedDescription]), keepAlive: keepAlive)
        } catch {
            return respondStatus(conn, 500, Self.jsonData(["error": "写 dispatch.json 失败：\(error.localizedDescription)"]), keepAlive: keepAlive)
        }
        // 网页可能赶在下一次轮询前推送新名单，不能因此漏掉刘海的刷新。
        if dispatchInput.roster != roster || dispatchInput.snoozed != checked.snoozed { onSettings?(Settings.load()) }
        dispatchInput = checked
        respondStatus(conn, 200, data, keepAlive: keepAlive)
    }

    private func dispatchData(_ input: Dispatch.Input, settings curSettings: [String: Any]) -> Data {
        let leadsJSON = Dispatch.leadsJSON(settings: curSettings)
        var out: [String: Any] = ["text": input.text, "quota": input.quota,
                                  "updated": Int64(Date().timeIntervalSince1970 * 1000),
                                  "leads": leadsJSON]
        if let first = leadsJSON.first, let agent = first["agent"] {
            var compat: [String: Any] = ["kind": "agent", "agent": agent, "loft": first["loft"] ?? "local"]
            if let place = first["place"], !place.isEmpty { compat["place"] = place }
            out["lead"] = compat
        } else if curSettings["leads"] != nil || curSettings["lead"] != nil {
            out["lead"] = ["kind": "you"]
        }
        if !input.texts.isEmpty { out["texts"] = input.texts }
        if let low = input.low { out["low"] = low }
        if let alive = input.alive { out["alive"] = alive.sorted() }
        return Self.jsonData(out)
    }

    // MARK: 本机额度

    /// 只合并同时发来的点击。进程和解析在后台跑，等候列表和连接只在 Hub 的队列上碰。
    func handleAntigravityUsage(_ req: HTTPRequest, conn: HTTPConnection, keepAlive: Bool) {
        guard let host = req.header("host")?.lowercased(),
              req.header("origin")?.lowercased() == "http://" + host else {
            return respondStatus(conn, 403, AntigravityQuota.Failure.invalid.body, keepAlive: keepAlive)
        }
        guard req.target == req.path, req.body.isEmpty ||
            (req.body.count <= 256 && (try? JSONSerialization.jsonObject(with: req.body) as? [String: Any])?.isEmpty == true) else {
            return respondStatus(conn, 400, AntigravityQuota.Failure.invalid.body, keepAlive: keepAlive)
        }
        antigravityUsageWaiters.append { [weak self, weak conn] body in
            guard let conn else { return }
            self?.respondStatus(conn, 200, body, keepAlive: keepAlive)
        }
        guard antigravityUsageWaiters.count == 1 else { return }
        let run = antigravityUsageRun, queue = self.queue
        DispatchQueue.global(qos: .utility).async { [weak self] in
            let body = AntigravityQuota.response(run())
            queue.async { [weak self] in
                guard let self else { return }
                let waiters = self.antigravityUsageWaiters
                self.antigravityUsageWaiters.removeAll()
                for reply in waiters { reply(body) }
            }
        }
    }

    func handleMagpie(_ route: Magpie.Route, conn: HTTPConnection, keepAlive: Bool) {
        guard Magpie.enabled(in: Settings.object()) else {
            return respondStatus(conn, 403, Self.jsonData(["code": "disabled", "error": tr("magpie.disabled")]), keepAlive: keepAlive)
        }
        let fetch = magpieFetch
        let queue = self.queue
        Task { [weak self] in
            let status: Int
            let body: Data
            do {
                // 端口取自本次实际使用的本机连接，不接受模型服务返回的地址或密钥。
                let number = Magpie.port(env: ProcessInfo.processInfo.environment, home: Paths.home)
                let raw: Data
                if let fetch { raw = try await fetch(route.upstream) }
                else { raw = try await Magpie.fetch(route, port: number) }
                let json = try JSONSerialization.jsonObject(with: raw)
                var safe = Magpie.slim(route, json) as? [String: Any] ?? [:]
                if route == .models { safe["localPort"] = number }
                body = Self.jsonData(safe)
                status = 200
            } catch {
                body = Self.jsonData(["error": tr("magpie.unreachable")])
                status = 502
            }
            queue.async { [weak self] in self?.respondStatus(conn, status, body, keepAlive: keepAlive) }
        }
    }

    // MARK: 刘海

    static let notchStates: Set<String> = ["idle", "overview", "queue", "reply", "compose"]

    func handleNotch(_ req: HTTPRequest, conn: HTTPConnection, keepAlive: Bool) {
        guard let obj = (try? JSONSerialization.jsonObject(with: req.body)) as? [String: Any],
              let state = obj["state"] as? String, Self.notchStates.contains(state) else {
            return respondStatus(conn, 400, Self.jsonData(["error": "state 只能是 idle、overview、queue、reply、compose"]), keepAlive: keepAlive)
        }
        let clean: [String: Any] = ["state": state, "target": obj["target"] as? String ?? "", "session": obj["session"] as? String ?? "",
                                    "band": obj["band"] as? String ?? "", "demo": obj["demo"] as? Bool ?? false]
        respondStatus(conn, 200, Self.jsonData(["ok": true]), keepAlive: keepAlive)
        onNotch?(Self.jsonData(clean))
    }

    // MARK: 新装检查与自动维护 dispatch.json

    /// 返回新装检查清单需要的状态（Node 版本、Claude 插件、Codex 登录和 hook、插件市场路径、本机对话数）。
    /// node、codex 由调用方在 hub 队列外读好（`Detector.nodeInfo`、`CodexLogin.check` 会起子进程）
    func setupStatus(node: (ok: Bool, path: String, version: String, zstd: Bool),
                     codex login: CodexLogin.Status = CodexLogin.Status(found: false, bin: "", loggedIn: nil, via: "")) -> Data {
        let claudeDir = DataReset.claudeDir
        let installedPlugins = (try? String(contentsOf: claudeDir.appendingPathComponent("plugins/installed_plugins.json"), encoding: .utf8)) ?? ""
        let claudeSettings = (try? String(contentsOf: claudeDir.appendingPathComponent("settings.json"), encoding: .utf8)) ?? ""
        let claudeLocal = (try? String(contentsOf: claudeDir.appendingPathComponent("settings.local.json"), encoding: .utf8)) ?? ""
        let pluginInstalled = installedPlugins.contains("\"pigeon@") || installedPlugins.contains("\"pigeon\"")
            || claudeSettings.contains("forward.sh") || claudeLocal.contains("forward.sh")

        let codex = CodexHooks.status(lastEventAt: lastCodexHookAt)

        var marketplacePath = ""
        // 从 dmg 里直接打开、或没拖进“应用程序”被系统挪到临时位置（AppTranslocation）时，这个路径推出 dmg 或重启就没了，
        // 装进 Claude Code 的插件会跟着失效。这时不给路径，标出 marketplaceTransient，页面提示先把应用拖进“应用程序”
        var marketplaceTransient = false
        if Bundle.main.bundleIdentifier != nil,
           let res = Bundle.main.resourceURL,
           FileManager.default.fileExists(atPath: res.appendingPathComponent(".claude-plugin/marketplace.json").path) {
            if MCPInstall.isTransient(res) { marketplaceTransient = true } else { marketplacePath = res.path }
        } else {
            let repoRoot = Paths.packageDir.appendingPathComponent("..").standardizedFileURL
            if FileManager.default.fileExists(atPath: repoRoot.appendingPathComponent(".claude-plugin/marketplace.json").path) {
                marketplacePath = repoRoot.path
            }
        }
        let pigeonScript = (pluginScriptsOverride ?? PluginScripts.locate())?.appendingPathComponent("pigeon.mjs").path ?? ""

        var localSessions = 0
        if let loftsObj = (try? JSONSerialization.jsonObject(with: composeLofts())) as? [String: Any],
           let list = loftsObj["lofts"] as? [[String: Any]],
           let local = list.first(where: { ($0["id"] as? String) == "local" }),
           let sessions = local["sessions"] as? [[String: Any]] {
            localSessions = sessions.filter { ($0["relay"] as? Bool) != true }.count
        }

        let payload: [String: Any] = [
            "version": versionInfo(installedPlugins: installedPlugins),
            "capabilities": ["versionCheck": true, "versionInstall": releaseUpdater != nil,
                             "claudePluginUpdate": releaseUpdater != nil && DataReset.claudeCLI() != nil,
                             "claudeThemes": true],
            "node": ["ok": node.ok, "path": node.path, "version": node.version, "zstd": node.zstd,
                     "manager": Detector.nodeManager(path: node.path),
                     "hint": node.ok ? "" : tr("setup.node.hint")],
            "claudePlugin": ["installed": pluginInstalled, "hookReceived": lastHookAt != nil],
            "codex": login.json,
            "codexHooks": ["installed": codex.installed, "working": codex.working, "detail": codex.detail],
            "marketplacePath": marketplacePath,
            "marketplaceTransient": marketplaceTransient,
            "appPath": Bundle.main.bundleIdentifier != nil ? Bundle.main.bundlePath : "",
            "pigeonScript": pigeonScript,
            "localSessions": localSessions,
            // 全局快捷键注册上没有；registered 为假且 error 不是 0 时是被占了（-9878）或注册失败。别的应用普通方式占着时发现不了
            "hotkey": HotKeyState.snapshot,
        ]
        return Self.jsonData(payload)
    }

    /// 版本号：应用自己的、应用里带的插件的、Claude Code 里装着的 Pigeon 插件的。没打包（swift run、测试）时应用版本是空串
    /// 只有启用自动检查或点击关于页按钮才会访问 GitHub，版本信息本身仍然离线。
    func handleReleaseCheck(_ req: HTTPRequest, conn: HTTPConnection, keepAlive: Bool) {
        let invalid = Self.jsonData(["ok": false, "code": "invalid"])
        guard Self.fromPage(req, port: port) else {
            return respondStatus(conn, 403, invalid, keepAlive: false)
        }
        guard Self.emptyReleaseRequest(req) else {
            return respondStatus(conn, 400, invalid, keepAlive: keepAlive)
        }
        Task {
            var result = await ReleaseCheck.shared.check()
            if result["installable"] as? Bool == true, !ReleasePackage().location(Bundle.main.bundleURL.standardizedFileURL) {
                result["installable"] = false
                result["installBlock"] = "location"
            }
            let body = Self.jsonData(result)
            queue.async { [self] in respondStatus(conn, 200, body, keepAlive: keepAlive) }
        }
    }

    /// GET /api/version：只读两个小文件，打开设置时读一次，不用像 /api/setup 那样起 node
    func versionBody() -> Data {
        Self.jsonData(versionInfo(installedPlugins: ClaudePluginUpdate.installedJSON()))
    }

    func versionInfo(installedPlugins: String) -> [String: Any] {
        let info = Bundle.main.infoDictionary ?? [:]
        let scripts = pluginScriptsOverride ?? PluginScripts.locate()
        var bundled = ""
        if let dir = scripts?.deletingLastPathComponent().appendingPathComponent(".claude-plugin/plugin.json"),
           let data = try? Data(contentsOf: dir),
           let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
            bundled = obj["version"] as? String ?? ""
        }
        // installed_plugins.json：{ "plugins": { "pigeon@pigeon": [ { "version": "0.3.0", "installPath": ".../0.3.0" } ] } }。
        // 老的写法值是一个对象、键是 "pigeon"；没写 version 时用 installPath 的最后一段
        var installed = ""
        if let data = installedPlugins.data(using: .utf8),
           let root = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
            let plugins = root["plugins"] as? [String: Any] ?? root
            for (k, v) in plugins where k == "pigeon" || k.hasPrefix("pigeon@") {
                let entry = (v as? [[String: Any]])?.first ?? (v as? [String: Any]) ?? [:]
                let ver = entry["version"] as? String ?? ""
                let fromPath = (entry["installPath"] as? String).map { URL(fileURLWithPath: $0).lastPathComponent } ?? ""
                installed = !ver.isEmpty ? ver : fromPath.range(of: #"^\d+(\.\d+)+"#, options: .regularExpression) != nil ? fromPath : ""
                if !installed.isEmpty { break }
            }
        }
        return [
            "app": (info["PigeonVersion"] ?? info["CFBundleShortVersionString"]) as? String ?? "",
            "build": info["CFBundleVersion"] as? String ?? "",
            "plugin": bundled,
            "claudePlugin": installed,
            "claudeUserPlugin": ClaudePluginUpdate.userVersion(installedPlugins) ?? "",
        ]
    }

    /// 设置或本机 Agent 状态变化时同步更新数据目录的 `dispatch.json`，不依赖主窗口是否打开。
    func syncDispatchFileIfNeeded() {
        let settings = Settings.object()
        let d = settings["dispatch"] as? [String: Any] ?? [:]
        let rules = d["rules"] as? [[String: Any]] ?? []
        let seeded = (d["seeded"] as? NSNumber)?.intValue ?? 0
        let roster = Dispatch.Roster(settings)
        dispatchInput.roster = roster
        dispatchInput.snoozed = Snooze.active(settings)
        if !roster.canReceive("claude") { dispatchInput.claude = ClaudeReceiver() }
        let added = (settings["agents"] as? [String: [String: Any]] ?? [:]).values.contains { $0["added"] is [String: Any] }
        guard !rules.isEmpty || seeded != 0 || dispatchInput.alive != nil || (added && d["smart"] as? Bool != false) else { return }

        var alive = Set<String>()
        if dispatchInput.claude.canSuggest { alive.insert("claude@local") }
        if let a = lastAgents {
            if a.codex.installed { alive.insert("codex@local") }
            if a.deepseek.installed { alive.insert("deepseek@local") }
            if a.antigravity.installed { alive.insert("antigravity@local") }
            if a.minimax.installed { alive.insert("minimax@local") }
            for agent in a.acpAvailable { alive.insert("\(agent)@local") }
        } else {
            alive.insert("codex@local")
        }
        var loftNames: [String: String] = [:]
        if let data = try? Data(contentsOf: Paths.loftsFile),
           let root = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
           let lofts = root["lofts"] as? [[String: Any]] {
            for l in lofts {
                guard let id = l["id"] as? String, !id.isEmpty, id != "local", roster.allows("codex", loft: id) else { continue }
                if let name = l["name"] as? String, !name.isEmpty { loftNames[id] = name }
                alive.insert("codex@\(id)")
            }
        }

        dispatchInput.alive = alive.filter(roster.canReceiveKey)
        dispatchInput.rebuildPrompts(settings: settings, loftNames: loftNames)
        let data = dispatchData(dispatchInput, settings: settings)
        if let dir = try? Paths.ensureDataDir() {
            try? data.write(to: dir.appendingPathComponent("dispatch.json"), options: .atomic)
        }
    }
}
