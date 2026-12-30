import Foundation
import PigeonNotch
import Network

/// 本机 HTTP 服务 + SSE 广播 + 检测状态。所有可变状态只在 `queue` 上访问。
final class Hub: @unchecked Sendable {
    static let port: UInt16 = Paths.port
    static let origin = "http://127.0.0.1:\(port)"
    static let allowedHosts: Set<String> = ["127.0.0.1:\(port)", "localhost:\(port)", "[::1]:\(port)"]

    let queue = DispatchQueue(label: "dev.polang.pigeon.server")
    let webRoot: URL
    let snoozeUIToken = UUID().uuidString
    /// 实际监听的端口。默认是 `Hub.port`，测试时可以换成别的。
    let port: UInt16

    private var listener: NWListener?
    private var connections: [ObjectIdentifier: HTTPConnection] = [:]
    private var sseClients: [ObjectIdentifier: HTTPConnection] = [:]
    var lastHookAt: Date?
    var lastAgents: Agents?
    private var timers: [DispatchSourceTimer] = []
    /// 收尸：正在跑就不再起；不是强制的话一分钟最多一次
    private var reaping = false
    private var reapAgain = false
    private var lastReap = Date.distantPast
    private var reportedFailure = false
    private var watch = Watch()
    private var notify = NotifyPrefs.load()
    private var watching = false
    private let usage = Usage(journal: { Paths.journalFile })
    private var lastUsage: Usage.Summary?
    private var usagePending = false
    var lastCodexHookAt: Date?
    /// 去哪找 codex 命令（检查清单查登录用）。测试里换成假的，不去跑本机真的 codex
    var codexBinFinder: @Sendable () -> String? = { CodexLogin.findBin() }

    // 新界面要的状态（都只在 queue 上访问）
    var sessions = SessionTracker()
    var lastLoftsJSON = Data()
    var loftsPending = false
    var lastLoftsPush = Date.distantPast
    var lastLoftsTick = Date()
    var loftsMTime: Date?
    lazy var asks: AskQueue = AskQueue(queue: queue)
    var dispatchInput = Dispatch.Input()
    /// 应用自己派出去、命令还没跑完的活：send_id → 回话的闭包。跨设备的那件一排进等你的一队就先回话。
    /// 重发用的原文由插件存在数据目录里（派活原文），应用不在内存里留
    var pendingSends: [String: @Sendable (Int, Data) -> Void] = [:]
    /// 从应用派的活：send_id → 频道所属的对话、用户点了“这次照派”。发送命令来取一次就删掉，见 takeSendGrant
    var pendingGrants: [String: SendGrant] = [:]
    var refreshWaiters: [@Sendable (Int, Data) -> Void] = []
    var localRefreshWaiters: [@Sendable (Int, Data) -> Void] = []
    var localRefreshing = false
    /// 后台搬数据目录任务状态（只在 queue 上访问）
    struct StorageMoveState {
        var running = false
        var id = ""
        var to = ""
        var startedAt: Int64 = 0
        var finishedAt: Int64? = nil
        var status = 200
        var resultData: Data? = nil
    }
    var storageMove = StorageMoveState()
    var storageRecovering = false
    var lastRecoveryAttempt = Date.distantPast
    var recoveryFailCount = 0
    var nextRecoveryAttempt = Date.distantPast
    var lastRecoveryMarkerToken = ""

    /// 安装器在主程序开始监听前注入。两个运行标记在 queue 上访问。
    var releaseUpdater: ReleaseUpdate?
    var updateRestarting = false
    var pluginUpdating = false
    var themeSwitching = false
    /// 上一次切换前的样子，给“撤回”用
    var themeUndo: ClaudeThemes.Before?
    var extensionChecking = false
    var extensionNextCheck: TimeInterval = 0

    // 测试里可以换掉的外部依赖
    var pluginScriptsOverride: URL?
    var claudeCLIFinder: @Sendable () -> String? = { DataReset.claudeCLI() }
    var extensionSource: () -> URL? = { ExtensionCatalog.source() }
    var extensionFetch: ExtensionCatalog.Fetch = ExtensionCatalog.download
    var opener: @Sendable ([String]) -> (Bool, String) = Hub.defaultOpener
    var magpieFetch: (@Sendable (String) async throws -> Data)?
    var antigravityUsageRun: AntigravityQuota.Run = { AntigravityQuota.run(executable: Hub.agyPath()) }
    var antigravityUsageWaiters: [@Sendable (Data) -> Void] = []
    /// 清理数据后退出（设置 → 数据）。测试里换成不退出的，免得把测试进程退掉
    var quitter: @Sendable ([URL]) -> Void = DataReset.quitAfterReset

    /// 任务和等待状态变了、或者需要发通知时调用（在 queue 上）。
    var onWatch: (@Sendable (Watch.Snapshot, Watch.Alert?) -> Void)?
    /// 设置被页面或菜单改过后调用（在 queue 上），参数是新的设置原文。
    var onSettings: (@Sendable (Data) -> Void)?
    /// 等你处理的一队变了（在 queue 上），参数是 `{"items":[…]}`。
    var onQueue: (@Sendable (Data) -> Void)?
    /// 对话列表或状态变了（在 queue 上，最多每 500 毫秒一次），参数和 `GET /api/lofts` 一样。
    var onLofts: (@Sendable (Data) -> Void)?
    /// 网页请求打开刘海（在 queue 上），参数是 `POST /api/notch` 的请求体。
    var onNotch: (@Sendable (Data) -> Void)?
    /// 检测到的 agent 变了（装没装、开没开）时调用（在 queue 上）。
    var onAgents: (@Sendable (Agents) -> Void)?

    private let encoder: JSONEncoder = {
        let e = JSONEncoder()
        e.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        return e
    }()

    init(webRoot: URL, port: UInt16 = Hub.port) {
        self.webRoot = webRoot
        self.port = port
        // 只读有活进程占位的任务，启动时不改写 meta，也不触发孤儿进程清理。
        let alive = Self.aliveRunTaskIDs(allowCleanup: false)
        watch.seed(journal: Self.readJournal(), liveRuns: alive.compactMap(Self.runMeta), pastRuns: Self.pastRuns(except: Set(alive)))
        usage.onNewReceipts = { [weak self] in
            self?.queue.async { [weak self] in self?.scheduleUsageBroadcast() }
        }
        asks.onChange = { [weak self] in self?.queueChanged() }
    }

    /// 停掉监听、定时器和所有连接（测试用，应用退出时不必调）。
    func stop() {
        queue.sync {
            Paths.onInterruptedMove = nil
            timers.forEach { $0.cancel() }
            timers = []
            listener?.cancel()
            listener = nil
            for c in connections.values { c.close() }
        }
    }

    /// 启动时的状态（含从任务记录接上的消息），给菜单栏和刘海画第一帧。
    func currentSnapshot(_ completion: @escaping @Sendable (Watch.Snapshot) -> Void) {
        queue.async { [weak self] in
            guard let self else { return }
            completion(self.watch.snapshot)
        }
    }

    func start(onReady: @escaping @Sendable () -> Void, onFailure: @escaping @Sendable (String) -> Void) {
        let params = NWParameters.tcp
        params.allowLocalEndpointReuse = false
        params.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: NWEndpoint.Port(rawValue: port)!)
        let listener: NWListener
        do {
            listener = try NWListener(using: params)
        } catch {
            onFailure(Self.describe(error, port: port))
            return
        }
        self.listener = listener
        listener.newConnectionHandler = { [weak self] nw in
            guard let self else { nw.cancel(); return }
            let conn = HTTPConnection(nw, hub: self)
            self.connections[conn.id] = conn
            conn.start()
        }
        listener.stateUpdateHandler = { [weak self] state in
            guard let self else { return }
            switch state {
            case .ready:
                let q = self.queue
                Paths.onInterruptedMove = { [weak self] in
                    q.async { [weak self] in self?.recoverInterruptedMoveIfNeeded() }
                }
                self.startTimers()
                self.runDetection(forceBroadcast: false)
                self.recoverInterruptedMoveIfNeeded()
                onReady()
            case let .failed(error), let .waiting(error):
                guard !self.reportedFailure else { return }
                self.reportedFailure = true
                self.listener?.cancel()
                onFailure(Self.describe(error, port: self.port))
            default:
                break
            }
        }
        listener.start(queue: queue)
    }

    private static func describe(_ error: Error, port: UInt16) -> String {
        if let nwError = error as? NWError, case let .posix(code) = nwError, code == .EADDRINUSE {
            return tr("app.portBusy", ["port": "\(port)"])
        }
        return tr("app.listenFailed", ["port": "\(port)", "error": error.localizedDescription])
    }

    private func startTimers() {
        let heartbeat = DispatchSource.makeTimerSource(queue: queue)
        heartbeat.schedule(deadline: .now() + 15, repeating: 15)
        heartbeat.setEventHandler { [weak self] in
            guard let self else { return }
            let ping = Data(": ping\n\n".utf8)
            for client in self.sseClients.values { client.write(ping) }
        }
        let detect = DispatchSource.makeTimerSource(queue: queue)
        detect.schedule(deadline: .now() + 30, repeating: 30)
        detect.setEventHandler { [weak self] in self?.runDetection(forceBroadcast: false) }
        let expire = DispatchSource.makeTimerSource(queue: queue)
        expire.schedule(deadline: .now() + 60, repeating: 60)
        expire.setEventHandler { [weak self] in
            guard let self else { return }
            self.reapIfNeeded()
            guard self.watch.expire() else { return }
            self.onWatch?(self.watch.snapshot, nil)
        }
        let save = DispatchSource.makeTimerSource(queue: usage.queue)
        save.schedule(deadline: .now() + 30, repeating: 30)
        save.setEventHandler { [weak self] in self?.usage.saveIfNeeded() }
        save.resume()
        heartbeat.resume()
        detect.resume()
        expire.resume()
        // 每 2 秒看一次：lofts.json 有没有被插件改过、有没有对话因为时间到了要变状态
        let loftsTick = DispatchSource.makeTimerSource(queue: queue)
        loftsTick.schedule(deadline: .now() + 2, repeating: 2)
        loftsTick.setEventHandler { [weak self] in self?.loftsTickFired() }
        loftsTick.resume()
        timers = [heartbeat, detect, expire, save, loftsTick]
    }

    func connectionClosed(_ conn: HTTPConnection) {
        connections[conn.id] = nil
        sseClients[conn.id] = nil
        // 等确认的连接断了（发送命令被 Ctrl-C、被杀）：过一会儿请插件把那条记成没发出，不然会一直停在“等你确认”
        if asks.connectionClosed(conn.id) {
            queue.asyncAfter(deadline: .now() + 2) { [weak self] in self?.reapIfNeeded(force: true) }
        }
    }

    /// 任务记录里有停着的消息时，请插件看看发送进程、看护进程还在不在，不在了就收掉。在 queue 上调用。
    func reapIfNeeded(force: Bool = false) {
        // 正在跑时来了强制的一次（等确认的连接刚断）：记下来，跑完再补一次，不能被吞掉
        if reaping { if force { reapAgain = true }; return }
        guard force || Date().timeIntervalSince(lastReap) > 55 else { return }
        let live: Set<String> = ["asking", "queued", "flying", "delivered"]
        guard Self.readJournal().contains(where: { live.contains($0["state"] as? String ?? "") }) else { return }
        reaping = true
        lastReap = Date()
        performReap { [weak self] in
            guard let self else { return }
            self.reaping = false
            if self.reapAgain { self.reapAgain = false; self.reapIfNeeded(force: true) }
        }
    }

    /// 在 Hub 队列上读；合并事件和活进程的任务编号，避免把同一件事数两遍。
    func releaseActivity(now: Date = Date()) -> Int {
        var ids = Self.aliveRunTaskIDs(allowCleanup: false) { Self.releaseRunActive($0, slot: $1, meta: $2) }
        // 本机 run 以占位文件和进程为准，结束事件丢了也无需等 Watch 过期。
        ids.formUnion(Self.releaseNoteIDs(watch.snapshot, now: now))
        ids.formUnion(Self.releaseWatchedIDs(Self.readJournal()))
        ids.formUnion(pendingSends.keys)
        ids.formUnion(asks.items.map { $0.band.isEmpty ? $0.id : $0.band })
        return ids.count + (storageMove.running ? 1 : 0) + (pluginUpdating ? 1 : 0) + (themeSwitching ? 1 : 0)
    }

    // MARK: 路由

    func handle(_ req: HTTPRequest, on conn: HTTPConnection, keepAlive: Bool) {
        let path = req.path
        if updateRestarting && req.method == "POST" && !path.hasPrefix("/api/version/") {
            return conn.respond(status: 503, keepAlive: false)
        }
        if path == AdvisorAPI.path {
            return handleAdvice(req, conn: conn, keepAlive: keepAlive)
        }
        func forbidden(_ reason: String) {
            if path == AntigravityQuota.path {
                return respondStatus(conn, 403, AntigravityQuota.Failure.invalid.body, keepAlive: false)
            }
            conn.respond(status: 403, body: Data(reason.utf8), contentType: "text/plain; charset=utf-8", keepAlive: false)
        }
        let hosts: Set<String> = ["127.0.0.1:\(port)", "localhost:\(port)", "[::1]:\(port)"]
        if let host = req.header("host"), !hosts.contains(host.lowercased()) {
            return forbidden("Forbidden host")
        }
        // 浏览器里别的网站的页面也能往 127.0.0.1 发请求（Host 是对的，上面那条拦不住），
        // 不拦的话它能读到等你确认的原文、替你点放行、替你派活、改设置。浏览器发这类请求会带 Origin：
        // 带了而且不是本页面自己的，一律拒绝。curl、插件、应用自己的窗口（同源的 GET）不带 Origin，不受影响。
        if let origin = req.header("origin"), !Self.allowedOrigins(port: port).contains(origin.lowercased()) {
            return forbidden("Forbidden origin")
        }
        switch (req.method, path) {
        case ("OPTIONS", _):
            // 同源的请求不需要预检；别的来源在上面已经拒了
            conn.respond(status: 204, keepAlive: keepAlive)
        case ("POST", "/ev"):
            handleHook(req, conn: conn, keepAlive: keepAlive)
        case ("POST", "/ev/codex"):
            let task = req.header("x-pigeon-task") ?? ""
            handleHook(req, conn: conn, keepAlive: keepAlive, codexTask: task)
        case ("GET", "/api/remote/ready"):
            performRemoteCommand("_remote-ready", input: nil) { [weak self] status, data in
                self?.respondStatus(conn, status, data, keepAlive: keepAlive)
            }
        case ("POST", "/api/remote/device"):
            performRemoteCommand("_device", input: req.body) { [weak self] status, data in
                self?.respondStatus(conn, status, data, keepAlive: keepAlive)
            }
        case ("POST", "/api/remote/run"):
            performRemoteCommand("_remote-run", input: req.body) { [weak self] status, data in
                self?.respondStatus(conn, status, data, keepAlive: keepAlive)
            }
        case (_, "/ev"):
            methodNotAllowed(conn, keepAlive: keepAlive)
        case ("GET", "/events"):
            startSSE(conn)
        case (_, "/events"):
            methodNotAllowed(conn, keepAlive: keepAlive)
        case ("GET", "/api/detect"), ("POST", "/api/detect"):
            runDetection(forceBroadcast: req.method == "POST") { [weak self] agents in
                guard let self else { return }
                conn.respond(status: 200, headers: Self.cors + [("Cache-Control", "no-store")],
                             body: (try? self.encoder.encode(agents)) ?? Data("{}".utf8),
                             contentType: "application/json; charset=utf-8", keepAlive: keepAlive)
            }
        case (_, "/api/detect"):
            methodNotAllowed(conn, keepAlive: keepAlive)
        case ("POST", ImageTrial.path):
            handleImageTrial(req, conn: conn, keepAlive: keepAlive)
        case ("POST", ImageRoute.path):
            handleImageRoute(req, conn: conn, keepAlive: keepAlive)
        case ("GET", "/api/settings"):
            respondJSON(conn, Settings.load(), keepAlive: keepAlive)
        case ("PUT", "/api/settings"):
            handleSaveSettings(req, conn: conn, keepAlive: keepAlive)
        case ("PATCH", "/api/settings"):
            handlePatchSettings(req, conn: conn, keepAlive: keepAlive)
        case (_, "/api/settings"):
            methodNotAllowed(conn, keepAlive: keepAlive)
        case ("GET", "/api/codex/models"):
            respondJSON(conn, (try? encoder.encode(Settings.codexModels())) ?? Data("[]".utf8), keepAlive: keepAlive)
        case (_, "/api/codex/models"):
            methodNotAllowed(conn, keepAlive: keepAlive)
        case ("GET", "/api/codex/hooks"):
            respondJSON(conn, (try? encoder.encode(CodexHooks.status(lastEventAt: lastCodexHookAt))) ?? Data("{}".utf8), keepAlive: keepAlive)
        case ("POST", "/api/codex/hooks"):
            handleCodexHooks(req, conn: conn, keepAlive: keepAlive)
        case (_, "/api/codex/hooks"):
            methodNotAllowed(conn, keepAlive: keepAlive)
        case ("GET", "/api/notes"):
            respondJSON(conn, Self.notesBody(), keepAlive: keepAlive)
        case (_, _) where path.hasPrefix("/api/tasks/") && path.hasSuffix("/review"):
            guard req.method == "POST" else { return methodNotAllowed(conn, keepAlive: keepAlive) }
            let id = String(path.dropFirst("/api/tasks/".count).dropLast("/review".count))
            reviewTask(id, request: req) { [weak self] status, body in
                self?.respondStatus(conn, status, body, keepAlive: keepAlive)
            }
        case ("POST", _) where path.hasPrefix("/api/notes/") && path.hasSuffix("/stop"):
            let band = String(path.dropFirst("/api/notes/".count).dropLast("/stop".count))
            guard Self.isBand(band) else { return respondStatus(conn, 400, Self.jsonData(["ok": false, "error": tr("send.err.badBand")]), keepAlive: keepAlive) }
            performStop(id: band) { [weak self] status, body in
                if status == 200 { self?.asks.block(band: band) }
                self?.respondStatus(conn, status, body, keepAlive: keepAlive)
            }
        case (_, _) where path.hasPrefix("/api/notes/") && path.hasSuffix("/stop"):
            methodNotAllowed(conn, keepAlive: keepAlive)
        case ("GET", _) where path.hasPrefix("/api/notes/"):
            performNoteFull(band: String(path.dropFirst("/api/notes/".count))) { [weak self] status, body in self?.respondStatus(conn, status, body, keepAlive: keepAlive) }
        case (_, "/api/notes"):
            methodNotAllowed(conn, keepAlive: keepAlive)
        case ("GET", _) where path.hasPrefix("/api/trail/"):
            performTrail(id: String(path.dropFirst("/api/trail/".count))) { [weak self] status, body in self?.respondStatus(conn, status, body, keepAlive: keepAlive) }
        case ("GET", "/api/runs"):
            respondJSON(conn, Self.runsBody(), keepAlive: keepAlive)
        case (_, "/api/runs"):
            methodNotAllowed(conn, keepAlive: keepAlive)
        case (_, _) where path.hasPrefix("/api/runs/"):
            handleRunOutputs(req, path: path, conn: conn, keepAlive: keepAlive)
        case ("GET", "/api/autostart"):
            respondJSON(conn, LoginItem.body(), keepAlive: keepAlive)
        case ("POST", "/api/autostart"):
            handleAutostart(req, conn: conn, keepAlive: keepAlive)
        case (_, "/api/autostart"):
            methodNotAllowed(conn, keepAlive: keepAlive)
        case ("GET", "/api/data"):
            handleDataList(conn: conn, keepAlive: keepAlive)
        case ("POST", "/api/data/reset"):
            handleDataReset(req, conn: conn, keepAlive: keepAlive)
        case (_, "/api/data"), (_, "/api/data/reset"):
            methodNotAllowed(conn, keepAlive: keepAlive)
        case ("GET", "/api/storage"):
            performPigeonJSON(["data", "storage"]) { [weak self] status, body in self?.respondStatus(conn, status, body, keepAlive: keepAlive) }
        case ("GET", "/api/storage/move"):
            handleStorageMoveStatus(conn: conn, keepAlive: keepAlive)
        case ("POST", "/api/storage/move"):
            handleStorageMove(req, conn: conn, keepAlive: keepAlive)
        case ("POST", "/api/storage/reset-dir"):
            handleStorageResetDir(conn: conn, keepAlive: keepAlive)
        case ("POST", "/api/storage/recover"):
            handleStorageRecover(conn: conn, keepAlive: keepAlive)
        case ("POST", "/api/storage/abandon"):
            handleStorageAbandon(conn: conn, keepAlive: keepAlive)
        case (_, "/api/storage"), (_, "/api/storage/move"), (_, "/api/storage/reset-dir"), (_, "/api/storage/recover"), (_, "/api/storage/abandon"):
            methodNotAllowed(conn, keepAlive: keepAlive)
        case ("GET", "/api/mcp"):
            respondJSON(conn, MCPInstall.body(scriptsDir: pluginScriptsOverride ?? PluginScripts.locate()), keepAlive: keepAlive)
        case ("POST", "/api/mcp"):
            handleMCPCompat(req, conn: conn, keepAlive: keepAlive)
        case (_, "/api/mcp"):
            methodNotAllowed(conn, keepAlive: keepAlive)
        case ("GET", "/api/lofts"):
            respondJSON(conn, composeLofts(), keepAlive: keepAlive)
        case (_, "/api/lofts"):
            methodNotAllowed(conn, keepAlive: keepAlive)
        case ("GET", "/api/agents/models"):
            performAgentModels { [weak self] status, body in self?.respondStatus(conn, status, body, keepAlive: keepAlive) }
        case (_, "/api/agents/models"):
            methodNotAllowed(conn, keepAlive: keepAlive)
        case ("GET", "/api/agents"):
            performPigeonJSON(["agents", "list"]) { [weak self] status, body in self?.respondStatus(conn, status, body, keepAlive: keepAlive) }
        case ("POST", "/api/agents/plan"), ("POST", "/api/agents/add"), ("POST", "/api/agents/remove"), ("POST", "/api/agents/test"):
            handleAgentsPost(String(path.dropFirst("/api/agents/".count)), req, conn: conn, keepAlive: keepAlive)
        case (_, "/api/agents"), (_, "/api/agents/plan"), (_, "/api/agents/add"), (_, "/api/agents/remove"), (_, "/api/agents/test"):
            methodNotAllowed(conn, keepAlive: keepAlive)
        case (_, _) where path == "/api/changes" || path.hasPrefix("/api/changes/"):
            handleChanges(req.method, path, req, conn: conn, keepAlive: keepAlive)
        case ("GET", "/api/relay"):
            performRelay(nil) { [weak self] status, body in self?.respondStatus(conn, status, body, keepAlive: keepAlive) }
        case ("POST", "/api/relay"):
            performRelay(req.body) { [weak self] status, body in self?.respondStatus(conn, status, body, keepAlive: keepAlive) }
        case (_, "/api/relay"):
            methodNotAllowed(conn, keepAlive: keepAlive)
        case ("POST", "/api/lofts/refresh"):
            performRefresh { [weak self] status, body in self?.respondStatus(conn, status, body, keepAlive: keepAlive) }
        case (_, "/api/lofts/refresh"):
            methodNotAllowed(conn, keepAlive: keepAlive)
        case ("POST", "/api/lofts/local"):
            performLocalLoftsRefresh { [weak self] status, body in self?.respondStatus(conn, status, body, keepAlive: keepAlive) }
        case (_, "/api/lofts/local"):
            methodNotAllowed(conn, keepAlive: keepAlive)
        case ("GET", "/api/setup"):
            // node -v、codex login status 是子进程，最多等几秒：放到后台跑，不卡住本机服务的队列，读完再回到队列上拼结果
            let nodePath = Detector.which("node"), codexBin = codexBinFinder(), q = queue
            DispatchQueue.global(qos: .userInitiated).async { [weak self] in
                let node = Detector.nodeInfo(at: nodePath)
                let codex = CodexLogin.check(bin: codexBin)
                q.async { [weak self] in
                    guard let self else { return }
                    self.respondJSON(conn, self.setupStatus(node: node, codex: codex), keepAlive: keepAlive)
                }
            }
        case ("POST", "/api/version/check"):
            handleReleaseCheck(req, conn: conn, keepAlive: keepAlive)
        case ("POST", "/api/version/update/start"), ("POST", "/api/version/update/status"),
             ("POST", "/api/version/update/cancel"), ("POST", "/api/version/plugin/update"):
            handleReleaseUpdate(req, conn: conn, keepAlive: keepAlive)
        case (_, "/api/version/update/start"), (_, "/api/version/update/status"),
             (_, "/api/version/update/cancel"), (_, "/api/version/plugin/update"):
            methodNotAllowed(conn, keepAlive: keepAlive)
        case (_, ClaudeThemes.path):
            handleThemes(req, conn: conn, keepAlive: keepAlive)
        case (_, _) where path == ExtensionCatalog.path || path.hasPrefix(ExtensionCatalog.path + "/"):
            handleExtensions(req, conn: conn, keepAlive: keepAlive)
        case ("GET", "/api/version"):
            respondJSON(conn, versionBody(), keepAlive: keepAlive)
        case ("GET", "/api/lang"):
            respondJSON(conn, Self.jsonData(Lang.body()), keepAlive: keepAlive)
        case (_, "/api/setup"):
            methodNotAllowed(conn, keepAlive: keepAlive)
        case ("GET", "/api/queue"):
            respondJSON(conn, asks.snapshot(), keepAlive: keepAlive)
        case (_, "/api/queue"):
            methodNotAllowed(conn, keepAlive: keepAlive)
        case ("POST", "/api/ask"):
            handleAsk(req, conn: conn, keepAlive: keepAlive)
        case (_, "/api/ask"):
            methodNotAllowed(conn, keepAlive: keepAlive)
        case ("POST", _) where path.hasPrefix("/api/queue/"):
            handleResolve(id: String(path.dropFirst("/api/queue/".count)), req, conn: conn, keepAlive: keepAlive)
        case ("POST", "/api/pause"):
            handlePause(req, conn: conn, keepAlive: keepAlive)
        case (_, "/api/pause"):
            methodNotAllowed(conn, keepAlive: keepAlive)
        case ("POST", "/api/send"):
            guard snoozeOKAllowed(req) else { return respondStatus(conn, 403, Self.jsonData(["ok": false, "error": tr("snooze.localOnly")]), keepAlive: keepAlive) }
            performSend(req.body) { [weak self] status, body in self?.respondStatus(conn, status, body, keepAlive: keepAlive) }
        case ("POST", "/api/send/origin"):
            let (status, body) = takeSendGrant(req.body)
            respondStatus(conn, status, body, keepAlive: keepAlive)
        case ("POST", "/api/open"):
            performOpen(req.body) { [weak self] status, body in self?.respondStatus(conn, status, body, keepAlive: keepAlive) }
        case (_, "/api/send"), (_, "/api/send/origin"), (_, "/api/open"):
            methodNotAllowed(conn, keepAlive: keepAlive)
        case ("PUT", "/api/dispatch"):
            handleDispatchPut(req, conn: conn, keepAlive: keepAlive)
        case ("POST", "/api/dispatch/suggest"):
            performSuggest(req.body) { [weak self] status, body in
                self?.respondStatus(conn, status, body, keepAlive: keepAlive)
            }
        case (_, "/api/dispatch"), (_, "/api/dispatch/suggest"):
            methodNotAllowed(conn, keepAlive: keepAlive)
        case ("POST", AntigravityQuota.path):
            handleAntigravityUsage(req, conn: conn, keepAlive: keepAlive)
        case (_, AntigravityQuota.path):
            respondStatus(conn, 405, AntigravityQuota.Failure.invalid.body, keepAlive: keepAlive)
        case ("GET", "/api/magpie/hello"):
            handleMagpie(.hello, conn: conn, keepAlive: keepAlive)
        case ("GET", "/api/magpie/quotas"):
            handleMagpie(.quotas, conn: conn, keepAlive: keepAlive)
        case ("GET", "/api/magpie/models"):
            handleMagpie(.models, conn: conn, keepAlive: keepAlive)
        case (_, "/api/magpie/hello"), (_, "/api/magpie/quotas"), (_, "/api/magpie/models"):
            methodNotAllowed(conn, keepAlive: keepAlive)
        case ("POST", "/api/notch"):
            handleNotch(req, conn: conn, keepAlive: keepAlive)
        case (_, "/api/notch"):
            methodNotAllowed(conn, keepAlive: keepAlive)
        case ("GET", "/api/usage"):
            usage.queue.async { [weak self] in
                guard let self else { return }
                let body = (try? self.encoder.encode(self.usage.summary())) ?? Data("{}".utf8)
                self.queue.async { self.respondJSON(conn, body, keepAlive: keepAlive) }
            }
        case (_, "/api/usage"):
            methodNotAllowed(conn, keepAlive: keepAlive)
        case ("GET", _), ("HEAD", _):
            if path.hasPrefix("/api/") {
                conn.respond(status: 404, headers: Self.cors, body: Data(#"{"error":"not found"}"#.utf8),
                             contentType: "application/json; charset=utf-8", keepAlive: keepAlive)
            } else {
                StaticFiles.serve(path: path, root: webRoot, head: req.method == "HEAD", conn: conn, keepAlive: keepAlive)
            }
        default:
            methodNotAllowed(conn, keepAlive: keepAlive)
        }
    }

    /// 以前给 file:// 打开的页面开过 `Access-Control-Allow-Origin: *`。现在页面只从本服务加载，不再给任何别的来源开。
    static let cors: [(String, String)] = []

    static func allowedOrigins(port: UInt16) -> Set<String> {
        ["http://127.0.0.1:\(port)", "http://localhost:\(port)", "http://[::1]:\(port)"]
    }

    func methodNotAllowed(_ conn: HTTPConnection, keepAlive: Bool, headOnly: Bool = false) {
        conn.respond(status: 405, headers: Self.cors, body: Data("Method Not Allowed".utf8),
                     contentType: "text/plain; charset=utf-8", keepAlive: keepAlive, headOnly: headOnly)
    }

    func respondStatus(_ conn: HTTPConnection, _ status: Int, _ body: Data, keepAlive: Bool, headOnly: Bool = false) {
        conn.respond(status: status, headers: Self.cors + [("Cache-Control", "no-store")], body: body,
                     contentType: "application/json; charset=utf-8", keepAlive: keepAlive, headOnly: headOnly)
    }

    static func jsonData(_ obj: Any) -> Data {
        (try? JSONSerialization.data(withJSONObject: obj, options: [.sortedKeys, .withoutEscapingSlashes])) ?? Data("{}".utf8)
    }

    private func respondJSON(_ conn: HTTPConnection, _ body: Data, keepAlive: Bool) {
        conn.respond(status: 200, headers: Self.cors + [("Cache-Control", "no-store")], body: body,
                     contentType: "application/json; charset=utf-8", keepAlive: keepAlive)
    }

    // MARK: 设置

    /// 保存设置前校验 storage.dataDir 和 storage.tmpDir（仅在变更时校验，不合格就拒绝并说明原因）
    private static func validateStorageSettings(current: [String: Any], next: [String: Any]) -> String? {
        let cs = current["storage"] as? [String: Any] ?? [:]
        let ns = next["storage"] as? [String: Any] ?? [:]
        for (key, kind) in [("dataDir", "dataDir"), ("tmpDir", "tmpDir")] {
            guard let nv = ns[key] as? String else { continue }
            let cv = cs[key] as? String ?? ""
            if nv != cv {
                let check = Paths.validateStorageDir(nv, checkContents: true, kind: kind)
                if !check.ok { return check.error }
            }
        }
        return nil
    }

    /// 搬家过程中拒绝除搬家提交本身（仅在 saving_settings 阶段且带匹配 X-Pigeon-Move-Token）以外的任何对 storage.dataDir 的改写；
    /// 只要请求带了 X-Pigeon-Move-Token 头，就必须存在活标记、令牌一致且阶段是 saving_settings，否则一律 409（挡住超时回滚后迟到的 PATCH）。
    private func checkDataDirMoveGuard(current: [String: Any], next: [String: Any], req: HTTPRequest) -> String? {
        let active = Paths.activeStorageMove()
        let activeAlive = (active?["alive"] as? Bool) == true
        if let given = req.header("x-pigeon-move-token") {
            let phase = active?["phase"] as? String ?? ""
            let expected = active?["token"] as? String ?? ""
            if activeAlive && phase == "saving_settings" && !expected.isEmpty && given == expected { return nil }
            return "搬家提交令牌已失效或阶段不匹配，已拒绝修改设置。"
        }
        let curVal = Paths.trimJSWhitespace((current["storage"] as? [String: Any])?["dataDir"] as? String ?? "")
        let nextVal = Paths.trimJSWhitespace((next["storage"] as? [String: Any])?["dataDir"] as? String ?? "")
        guard curVal != nextVal else { return nil }
        if storageMove.running || activeAlive {
            return "数据目录正在搬家中，不能同时修改 storage.dataDir。"
        }
        if active != nil {
            return "上次数据目录搬家未完成且尚未恢复，请先恢复或放弃上次搬家后再修改 storage.dataDir。"
        }
        return nil
    }

    private static func clearMovedMarkerIfDataDirChanged(current: [String: Any], next: [String: Any]) {
        let curVal = Paths.trimJSWhitespace((current["storage"] as? [String: Any])?["dataDir"] as? String ?? "")
        let nextVal = Paths.trimJSWhitespace((next["storage"] as? [String: Any])?["dataDir"] as? String ?? "")
        guard curVal != nextVal else { return }
        Paths.clearMovedMarkerForConfiguredDir(nextVal)
    }

    private func handleSaveSettings(_ req: HTTPRequest, conn: HTTPConnection, keepAlive: Bool) {
        let cur = Settings.object()
        let parsedNext = (try? JSONSerialization.jsonObject(with: req.body)) as? [String: Any]
        if let obj = parsedNext {
            if !NSDictionary(dictionary: ["snooze": cur["snooze"] ?? NSNull()])
                .isEqual(to: ["snooze": obj["snooze"] ?? NSNull()]), !canManageSnooze(req) {
                return respondStatus(conn, 403, Self.jsonData(["ok": false, "error": tr("snooze.localOnly")]), keepAlive: keepAlive)
            }
            if let err = checkDataDirMoveGuard(current: cur, next: obj, req: req) {
                return respondStatus(conn, 409, Self.jsonData(["ok": false, "code": "move_in_progress", "error": err]), keepAlive: keepAlive)
            }
            if let err = Self.validateStorageSettings(current: cur, next: obj) {
                return respondStatus(conn, 400, Self.jsonData(["ok": false, "error": err]), keepAlive: keepAlive)
            }
        }
        do {
            try Settings.save(req.body)
        } catch {
            let (status, message) = switch error {
            case .notObject: (400, "设置必须是一个 JSON 对象")
            case let .io(e): (500, "保存设置失败：\(e.localizedDescription)")
            }
            conn.respond(status: status, headers: Self.cors, body: Data(message.utf8),
                         contentType: "text/plain; charset=utf-8", keepAlive: keepAlive)
            return
        }
        if let obj = parsedNext {
            Self.clearMovedMarkerIfDataDirChanged(current: cur, next: obj)
        }
        respondJSON(conn, req.body, keepAlive: keepAlive)
        settingsChanged(req.body)
    }

    /// `PATCH /api/settings`：请求体是要改的那几处（对象逐层合并，值为 null 是删掉这一项，数组整个换），
    /// 在本服务的队列上读、合并、写，所以页面、菜单、刘海同时改不会互相盖掉。回保存后的完整设置。
    private func handlePatchSettings(_ req: HTTPRequest, conn: HTTPConnection, keepAlive: Bool) {
        guard let patch = (try? JSONSerialization.jsonObject(with: req.body)) as? [String: Any] else {
            conn.respond(status: 400, body: Data("设置必须是一个 JSON 对象".utf8), contentType: "text/plain; charset=utf-8", keepAlive: keepAlive)
            return
        }
        if patch["snooze"] != nil, !canManageSnooze(req) {
            return respondStatus(conn, 403, Self.jsonData(["ok": false, "error": tr("snooze.localOnly")]), keepAlive: keepAlive)
        }
        let cur = Settings.object()
        var preview = cur
        Settings.merge(&preview, patch: patch)
        if let err = checkDataDirMoveGuard(current: cur, next: preview, req: req) {
            return respondStatus(conn, 409, Self.jsonData(["ok": false, "code": "move_in_progress", "error": err]), keepAlive: keepAlive)
        }
        if let err = Self.validateStorageSettings(current: cur, next: preview) {
            return respondStatus(conn, 400, Self.jsonData(["ok": false, "error": err]), keepAlive: keepAlive)
        }
        do {
            let body = try Settings.update { Settings.merge(&$0, patch: patch) }
            Self.clearMovedMarkerIfDataDirChanged(current: cur, next: preview)
            respondJSON(conn, body, keepAlive: keepAlive)
            settingsChanged(body)
        } catch {
            conn.respond(status: 500, body: Data("保存设置失败".utf8), contentType: "text/plain; charset=utf-8", keepAlive: keepAlive)
        }
    }

    func settingsChanged(_ body: Data) {
        // 换了界面语言：检测结果里的说明是按语言写好的，重新检测一次
        if Lang.apply() { detectNow() }
        notify = NotifyPrefs.load()
        broadcast(Self.envelope(type: "settings", key: "settings", json: Self.singleLine(body)))
        syncDispatchFileIfNeeded()
        onSettings?(body)
    }

    // MARK: 任务记录和设备

    private static func readJSONObject(_ url: URL) -> [String: Any]? {
        guard let data = try? Data(contentsOf: url) else { return nil }
        return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    }

    static func readJournal() -> [[String: Any]] {
        (readJSONObject(Paths.journalFile)?["notes"] as? [[String: Any]] ?? []).map {
            TaskFailure.clean($0, state: $0["state"] as? String, defaultUnknown: true)
        }
    }

    /// `{ "notes": [...] }`：按 updated 从新到旧，最多 100 条。文件不存在或坏了时是空列表。
    /// 数据目录里留着派活原文（`bodies/<编号>.order.json`）的加 `retryable: true`：不管是应用、命令行还是别的 agent 派的，重启以后也算
    static func notesBody() -> Data {
        func updated(_ n: [String: Any]) -> Double { (n["updated"] as? NSNumber)?.doubleValue ?? 0 }
        let journal = readJournal()
        var notes = Array(journal.sorted { updated($0) > updated($1) }.prefix(100))
        let bodies = Paths.dataDir.appendingPathComponent("bodies")
        for i in notes.indices {
            notes[i]["review"] = taskReview(notes[i]["band"] as? String ?? "", in: bodies)
            if var track = notes[i]["track"] as? [String: Any] {
                let removedAcp = track.removeValue(forKey: "acpBinding") != nil
                let removedClaude = track.removeValue(forKey: "claudeSession") != nil
                if removedAcp || removedClaude { notes[i]["track"] = track }
            }
        }
        for i in notes.indices {
            if notes[i]["state"] as? String == "lost" { notes[i]["retryable"] = nil }
            else if hasOrder(notes[i]["band"] as? String ?? "") { notes[i]["retryable"] = true }
        }
        // 任务记录里不放正文；回信存在 answers/ 里，带上开头一小段，页面刷新、应用重启后频道卡片上照样看得到回信
        for i in notes.indices where notes[i]["state"] as? String == "home" && (notes[i]["answer_preview"] as? String ?? "").isEmpty {
            guard let band = notes[i]["band"] as? String, isBand(band),
                  let t = answerHead(Paths.dataDir.appendingPathComponent("answers/\(band).md")) else { continue }
            notes[i]["answer_preview"] = t
        }
        attachChangeOverlaps(to: &notes, notes: journal)
        let body: [String: Any] = ["notes": notes]
        return (try? JSONSerialization.data(withJSONObject: body, options: [.withoutEscapingSlashes])) ?? Data(#"{"notes":[]}"#.utf8)
    }

    /// 编号只能是 b- 加 10 位十六进制，拿来拼文件名不会跑出 answers/
    static func isBand(_ s: String) -> Bool {
        s.count == 12 && s.hasPrefix("b-") && s.dropFirst(2).unicodeScalars.allSatisfy { ("0"..."9").contains($0) || ("a"..."f").contains($0) }
    }
    /// 回信开头最多 160 个字符：只读文件前 2KB，没有这个文件、读不了、是空的都是 nil
    static func answerHead(_ url: URL, limit: Int = 160) -> String? {
        // 只读普通文件：符号链接、管道、设备都不碰（不跟出目录，也不会把 Hub 卡住）
        guard let a = try? FileManager.default.attributesOfItem(atPath: url.path), a[.type] as? FileAttributeType == .typeRegular else { return nil }
        guard let h = try? FileHandle(forReadingFrom: url) else { return nil }
        defer { try? h.close() }
        guard let d = try? h.read(upToCount: 2048), !d.isEmpty else { return nil }
        let s = String(decoding: d, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !s.isEmpty else { return nil }
        return String(String.UnicodeScalarView(s.unicodeScalars.prefix(limit)))
    }

    /// 旧记录没有主机名，沿用原来的占位判断。其他主机的 PID 和占位不能在本机处理。
    /// 近一天动过、已经不在跑的派活记录，只读。总览靠它在重启后仍看得出谁派给了谁
    static func pastRuns(except alive: Set<String>) -> [[String: Any]] {
        let dir = Paths.runsDir, since = Date().addingTimeInterval(-24 * 3600)
        guard Paths.unmountedVolume(of: dir) == nil,
              let files = try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: [.contentModificationDateKey]) else { return [] }
        return files.compactMap { url in
            guard url.lastPathComponent.hasSuffix(".meta.json"),
                  let at = try? url.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate, at > since,
                  let meta = readJSONObject(url), let id = meta["id"] as? String ?? meta["task_id"] as? String, !alive.contains(id) else { return nil }
            return meta
        }
    }

    private static func isLocalRun(_ meta: [String: Any]) -> Bool {
        guard let host = meta["host"] else { return true }
        guard let name = host as? String, !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return false }
        return Paths.isSameHost(name)
    }

    /// 扫描数据目录的 `running/` 得到当前确实还活着的 `pigeon run` task_id（顺手清掉已经退出的残留锁文件）。
    private static func aliveRunTaskIDs(allowCleanup: Bool = true,
                                        isActive: (Int32, URL, [String: Any]) -> Bool = { pid, _, _ in Paths.pidAlive(pid) }) -> Set<String> {
        let fm = FileManager.default
        let dir = Paths.runningDir
        guard let names = try? fm.contentsOfDirectory(atPath: dir.path) else { return [] }
        let runs = Paths.runsDir
        var alive: Set<String> = []
        for name in names {
            guard let dot = name.firstIndex(of: ".") else { continue }
            let pidStr = String(name[..<dot]), taskID = String(name[name.index(after: dot)...])
            guard let pid = Int32(pidStr), pid > 0, !taskID.isEmpty else { continue }
            guard let meta = readJSONObject(runs.appendingPathComponent("\(taskID).meta.json")), isLocalRun(meta) else { continue }
            let slot = dir.appendingPathComponent(name)
            if isActive(pid, slot, meta) {
                alive.insert(taskID)
            } else if allowCleanup {
                try? fm.removeItem(at: slot)
            }
        }
        return alive
    }

    /// 派活命令不在了，它起的 Codex 进程组是不是还可能活着。只查不发信号；编号已被别的进程复用的不算
    static func runGroupMayLive(_ meta: [String: Any], alive: (Int32) -> Bool = { Darwin.kill(-$0, 0) == 0 || errno == EPERM },
                                processStart: (Int32) -> Double? = Paths.procStartTimeMs) -> Bool {
        guard let n = (meta["pgid"] as? NSNumber)?.int64Value, let pgid = Int32(exactly: n), pgid > 1, alive(pgid) else { return false }
        guard let start = processStart(pgid),
              let at = ((meta["spawnedAt"] ?? meta["updated"]) as? NSNumber)?.doubleValue else { return true }
        return start <= at + 5000
    }

    /// `{ "runs": [...] }`：读数据目录的 `runs/*.meta.json`。本机已无占位的派活命令记为 `stopped`，进程组可能还在的记为 `unconfirmed`。
    /// 历史记录里的 pgid 可能已被复用，读记录时不向进程组发信号。
    /// 留着派活原文（`runs/<编号>.order.json`）的加 `retryable: true`。
    static func runsBody() -> Data {
        let fm = FileManager.default
        let dir = Paths.runsDir
        guard Paths.unmountedVolume(of: dir) == nil else {
            return Data(#"{"runs":[]}"#.utf8)
        }
        let moveMarker = Paths.activeStorageMove()
        let moving = moveMarker != nil
        if let moveMarker, (moveMarker["alive"] as? Bool) != true {
            Paths.triggerInterruptedMoveRecovery()
        }
        guard let files = try? fm.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil) else {
            return Data(#"{"runs":[]}"#.utf8)
        }
        let alive = aliveRunTaskIDs(allowCleanup: !moving)
        let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
        var runs: [[String: Any]] = []
        for url in files where url.lastPathComponent.hasSuffix(".meta.json") {
            guard var obj = readJSONObject(url),
                  let id = obj["id"] as? String ?? obj["task_id"] as? String, !id.isEmpty else { continue }
            obj["id"] = id
            if (obj["status"] as? String) == "running" && isLocalRun(obj) && !alive.contains(id) {
                let unsure = runGroupMayLive(obj)
                obj["status"] = unsure ? "unconfirmed" : "stopped"
                if (obj["ended"] as? NSNumber) == nil { obj["ended"] = nowMs }
                obj["updated"] = nowMs
                let curSummary = (obj["summary"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                if curSummary.isEmpty {
                    obj["summary"] = tr(unsure ? "run.unconfirmed" : "run.interrupted")
                }
                if !moving, let fixed = try? JSONSerialization.data(withJSONObject: obj, options: [.sortedKeys, .withoutEscapingSlashes]) {
                    try? fixed.write(to: url, options: .atomic)
                }
            }
            if hasOrder(id) { obj["retryable"] = true }
            runs.append(TaskFailure.clean(obj, state: obj["status"] as? String))
        }
        func sortTime(_ r: [String: Any]) -> Double {
            (r["updated"] as? NSNumber)?.doubleValue
                ?? (r["ended"] as? NSNumber)?.doubleValue
                ?? (r["started"] as? NSNumber)?.doubleValue
                ?? 0
        }
        runs.sort { sortTime($0) > sortTime($1) }
        // 验收只附在响应上，不能随孤儿任务的修复写回 meta。
        var recent = Array(runs.prefix(100))
        for i in recent.indices {
            recent[i]["review"] = taskReview(recent[i]["id"] as? String ?? "", in: dir)
        }
        attachChangeOverlaps(to: &recent, runs: runs)
        let out: [String: Any] = ["runs": recent]
        return (try? JSONSerialization.data(withJSONObject: out, options: [.withoutEscapingSlashes])) ?? Data(#"{"runs":[]}"#.utf8)
    }

    private func handleAutostart(_ req: HTTPRequest, conn: HTTPConnection, keepAlive: Bool) {
        let body = (try? JSONSerialization.jsonObject(with: req.body)) as? [String: Any]
        let enable = (body?["enable"] as? Bool) ?? true
        let res = LoginItem.setEnabled(enable)
        respondStatus(conn, res.status, res.body, keepAlive: keepAlive)
        if res.status == 200 {
            broadcast(Self.envelope(type: "autostart", key: "autostart", json: res.body))
        }
    }

    func broadcastAutostart(_ body: Data) {
        queue.async { [weak self] in
            self?.broadcast(Self.envelope(type: "autostart", key: "autostart", json: Self.singleLine(body)))
        }
    }

    static let defaultLofts = Data(#"{"version":1,"updated":0,"lofts":[{"id":"local","name":"这台 Mac","online":true,"sessions":[],"projects":[]}]}"#.utf8)

    /// lofts.json 原样返回；不存在或不是 JSON 对象时给只有本机的默认值。
    static func loftsBody() -> Data {
        guard let data = try? Data(contentsOf: Paths.loftsFile),
              (try? JSONSerialization.jsonObject(with: data)) is [String: Any] else { return defaultLofts }
        return singleLine(data)
    }

    // MARK: hook

    /// 网页只用得到这几种 hook（任务和消息的进度）；别的只在应用里用（对话状态、刘海、用量），不经 SSE 转给网页。
    /// Codex 自己的 hook 也不转：对话的状态由应用算好放进 lofts 里。
    static let forwardedHooks: Set<String> = ["PigeonNote", "PigeonRun"]

    static func forwardsHook(_ payload: [String: Any]) -> Bool {
        guard (payload["source"] as? String) != "codex" else { return false }
        return forwardedHooks.contains(payload["hook_event_name"] as? String ?? "")
    }

    /// 已经在服务自己的队列上（连接都跑在 queue 上）。请求体只解析一次。
    /// `codexTask` 不为 nil 表示这是 Codex 自己的 hook（/ev/codex）：给它加上 source 和包装层任务 id 再往下交。
    private func handleHook(_ req: HTTPRequest, conn: HTTPConnection, keepAlive: Bool, codexTask: String? = nil) {
        dispatchPrecondition(condition: .onQueue(queue))
        guard var payload = (try? JSONSerialization.jsonObject(with: req.body)) as? [String: Any] else {
            conn.respond(status: 400, headers: Self.cors, body: Data("body must be a JSON object".utf8),
                         contentType: "text/plain; charset=utf-8", keepAlive: keepAlive)
            return
        }
        conn.respond(status: 204, headers: Self.cors, keepAlive: keepAlive)
        if codexTask == nil, payload["hook_event_name"] as? String == "PigeonReview" {
            if let id = payload["id"] as? String { publishTaskReview(id) }
            return
        }
        if let codexTask {
            payload["source"] = "codex"
            payload["pigeon_task_id"] = codexTask
            lastCodexHookAt = Date()
        } else if !Self.forwardedHooks.contains(payload["hook_event_name"] as? String ?? ""),
                  payload["source"] as? String != "codex" {
            // 派活事件也走 /ev，不能据此认定 Claude 正在运行。
            lastHookAt = Date()
        }
        if Self.forwardsHook(payload) {
            let note = payload["hook_event_name"] as? String == "PigeonNote"
            if note || payload["failure"] != nil {
                payload = TaskFailure.clean(payload, state: payload[note ? "state" : "status"] as? String, defaultUnknown: note)
                if let state = payload["state"] as? String, state == "lost" { payload["retryable"] = nil }
            }
            broadcast(Self.envelope(type: "hook", key: "payload", json: Self.jsonData(payload)))
        }
        if sessions.ingest(payload) { scheduleLoftsPush() }
        let alert = watch.ingest(payload, notify: notify, watching: watching)
        onWatch?(watch.snapshot, alert)
        trackUsage(HookPayload(payload))
        if lastAgents?.claude.running != true {
            runDetection(forceBroadcast: false)
        }
    }

    /// 解析好的 hook 原文，交给用量的队列读。只读不改，所以可以跨队列
    struct HookPayload: @unchecked Sendable {
        let value: [String: Any]
        init(_ value: [String: Any]) { self.value = value }
    }

    /// JSON 字符串里的换行一定是转义过的，所以裸 CR/LF 只能是空白，换成空格不改变内容。
    static func singleLine(_ data: Data) -> Data {
        var out = data
        for i in out.indices where out[i] == 0x0A || out[i] == 0x0D { out[i] = 0x20 }
        return out
    }

    static func envelope(type: String, key: String, json: Data) -> Data {
        let ts = Int64(Date().timeIntervalSince1970 * 1000)
        var msg = Data("{\"type\":\"\(type)\",\"ts\":\(ts),\"\(key)\":".utf8)
        msg.append(json)
        msg.append(Data("}".utf8))
        return msg
    }

    // MARK: 用量

    /// 从 hook 原文里找对话记录文件，交给 Usage 在自己的队列上读；有变化时（最多每 2 秒一次）广播摘要。
    private func trackUsage(_ hook: HookPayload) {
        usage.queue.async { [weak self] in
            guard let self else { return }
            let p = hook.value
            let event = p["hook_event_name"] as? String ?? ""
            let fromCodex = (p["source"] as? String) == "codex"
            let force = event == "Stop" || event == "SubagentStop"
            var changed = false
            if event == "PigeonNote" {
                if p["state"] as? String == "home", (p["to"] as? [String: Any])?["agent"] as? String == "antigravity" {
                    self.usage.refreshAntigravity()
                }
            } else if event == "PigeonRun", p["phase"] as? String == "end" {
                // 包装层任务：优先读它的会话记录（和 Codex hook 读到的是同一份，不会重复计）；临时任务没有记录，用它报的总量
                if let thread = p["thread_id"] as? String, let path = Usage.codexRollout(thread: thread) {
                    changed = self.usage.scan(path: path, agent: "codex", kind: .codex, force: true)
                } else if let u = p["usage"] as? [String: Any] {
                    self.usage.add(agent: "codex", usage: u, model: p["model"] as? String)
                    changed = true
                }
            } else if let path = p["transcript_path"] as? String, !path.isEmpty {
                // 子代理的工具调用也带主对话的 transcript_path，算在 Claude 头上
                changed = self.usage.scan(path: path, agent: fromCodex ? "codex" : "claude", kind: fromCodex ? .codex : .claude, force: force)
            }
            if event == "SubagentStop", let path = p["agent_transcript_path"] as? String {
                changed = self.usage.scan(path: path, agent: "subagent", kind: .claude, force: true) || changed
            }
            if changed { self.queue.async { self.scheduleUsageBroadcast() } }
        }
    }

    private func scheduleUsageBroadcast() {
        guard !usagePending else { return }
        usagePending = true
        queue.asyncAfter(deadline: .now() + 2) { [weak self] in
            guard let self else { return }
            self.usagePending = false
            self.usage.queue.async {
                let summary = self.usage.summary()
                self.queue.async {
                    guard summary != self.lastUsage else { return }
                    self.lastUsage = summary
                    if let json = try? self.encoder.encode(summary) {
                        self.broadcast(Self.envelope(type: "usage", key: "usage", json: json))
                    }
                }
            }
        }
    }

    // MARK: Codex hook 安装

    private func handleCodexHooks(_ req: HTTPRequest, conn: HTTPConnection, keepAlive: Bool) {
        let enable = ((try? JSONSerialization.jsonObject(with: req.body)) as? [String: Any])?["enable"] as? Bool ?? true
        do {
            if enable { try CodexHooks.install() } else { try CodexHooks.uninstall() }
        } catch {
            let message = switch error { case let .io(m): m }
            conn.respond(status: 500, headers: Self.cors, body: Data(message.utf8),
                         contentType: "text/plain; charset=utf-8", keepAlive: keepAlive)
            return
        }
        respondJSON(conn, (try? encoder.encode(CodexHooks.status(lastEventAt: lastCodexHookAt))) ?? Data("{}".utf8), keepAlive: keepAlive)
    }

    // MARK: SSE

    private func startSSE(_ conn: HTTPConnection) {
        conn.upgradeToSSE()
        runDetection(forceBroadcast: false) { [weak self] agents in
            guard let self else { return }
            conn.write(self.frame(self.detectMessage(agents)))
            self.sseClients[conn.id] = conn
        }
    }

    private func frame(_ json: Data) -> Data {
        var d = Data("data: ".utf8)
        d.append(json)
        d.append(Data("\n\n".utf8))
        return d
    }

    func broadcast(_ json: Data) {
        guard !sseClients.isEmpty else { return }
        let data = frame(json)
        for client in sseClients.values { client.write(data) }
    }

    private func detectMessage(_ agents: Agents) -> Data {
        Self.envelope(type: "detect", key: "agents", json: (try? encoder.encode(agents)) ?? Data("{}".utf8))
    }

    // MARK: 检测

    /// 用户是否正看着 Pigeon 窗口；看着时不发通知。
    func setWatching(_ value: Bool) {
        queue.async { [weak self] in self?.watching = value }
    }

    /// 菜单「检测连接」调用：检测并广播，等同于 POST /api/detect。
    func detectNow() {
        queue.async { [weak self] in self?.runDetection(forceBroadcast: true) }
    }

    /// 在 queue 上调用；completion 也在 queue 上执行。
    private func runDetection(forceBroadcast: Bool, completion: (@Sendable (Agents) -> Void)? = nil) {
        Task { @MainActor [weak self] in
            let ids = Detector.runningBundleIDs()
            guard let hub = self else { return }
            hub.queue.async { [weak hub] in
                guard let self = hub else { return }
                let agents = Detector.detect(runningIDs: ids, lastHookAt: self.lastHookAt)
                let changed = agents != self.lastAgents
                self.lastAgents = agents
                if changed { self.syncDispatchFileIfNeeded() }
                if changed || forceBroadcast { self.broadcast(self.detectMessage(agents)) }
                if changed { self.onAgents?(agents) }
                completion?(agents)
            }
        }
    }
}
