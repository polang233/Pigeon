import Foundation

actor ReleaseUpdate {
    struct State: Encodable, Equatable, Sendable {
        var phase = "idle"
        var version: String?
        var count: Int?
        var received: Int?
        var total: Int?
        var code: String?
    }

    struct Operations: Sendable {
        let candidate: @Sendable () async throws -> ReleaseCheck.Candidate
        let activity: @Sendable () -> Int
        let prepare: @Sendable (ReleaseCheck.Candidate, @escaping @Sendable (Int, Int?) async -> Void,
                                @escaping @Sendable () async -> Void) async throws -> ReleaseTransaction
        var assess: @Sendable (URL) async throws -> Void = { try ReleasePackage().assess($0) }
        // 最后在主线程、Hub 队列上确认还有几件活。零件时才把暂存包交给重启进程。
        let restart: @Sendable (ReleaseTransaction) async throws -> Int
        var pause: @Sendable () async throws -> Void = { try await Task.sleep(for: .milliseconds(500)) }
    }

    private let ops: Operations
    private var state = State()
    private var job: Task<Void, Never>?
    private var notice: ReleaseRelaunch.Startup?

    init(operations: Operations, startup: ReleaseRelaunch.Startup? = nil) {
        ops = operations
        if let startup, let error = startup.receipt.error {
            state = State(phase: "failed", version: startup.receipt.version, code: error.rawValue)
        } else {
            notice = startup
        }
    }

    /// 新版启动的回执还没写成时仍算在重启，页面会接着问，直到写成。
    func status() -> State {
        if let notice, state.phase == "idle" { return State(phase: "restarting", version: notice.receipt.version) }
        return state
    }

    func restartTimedOut() {
        if state.phase == "restarting" { state = State(phase: "failed", version: state.version, code: "restart") }
    }

    func takeNotice() -> String? {
        guard let notice, notice.acknowledge() else { return nil }
        self.notice = nil
        return notice.receipt.version
    }

    func start() -> State {
        guard job == nil, state.phase != "restarting" else { return state }
        state = State(phase: "starting", version: state.version)
        job = Task { await run() }
        return state
    }

    func cancelWait() -> State {
        guard state.phase == "waiting" else { return state }
        state.phase = "cancelling"
        job?.cancel()
        return state
    }

    private func run() async {
        var transaction: ReleaseTransaction?
        defer {
            if let transaction { try? FileManager.default.removeItem(at: transaction.directory) }
            job = nil
        }
        do {
            let target = try await ops.candidate()
            state.version = target.version
            var count = ops.activity()
            while count > 0 {
                try await waitForWork(count)
                count = ops.activity()
            }
            state = State(phase: "downloading", version: target.version, received: 0)
            let staged = try await ops.prepare(target, { [weak self] received, total in
                await self?.progress(received, total)
            }, { [weak self] in
                await self?.installing()
            })
            transaction = staged
            count = ops.activity()
            while true {
                while count > 0 {
                    try await waitForWork(count)
                    count = ops.activity()
                }
                installing()
                try await ops.assess(staged.staged)
                state = State(phase: "restarting", version: target.version)
                count = try await ops.restart(staged)
                if count == 0 {
                    transaction = nil
                    return
                }
            }
        } catch is CancellationError {
            state = State(phase: "available", version: state.version)
        } catch {
            state = State(phase: "failed", version: state.version, code: (error as? ReleaseUpdateError ?? .restart).rawValue)
        }
    }

    private func waitForWork(_ count: Int) async throws {
        state = State(phase: "waiting", version: state.version, count: count)
        try await ops.pause()
        try Task.checkCancellation()
    }

    private func progress(_ received: Int, _ total: Int?) {
        state.received = received
        state.total = total
    }

    private func installing() {
        state = State(phase: "installing", version: state.version)
    }

    static func prepare(app: URL, current: String, target: ReleaseCheck.Candidate,
                        progress: @escaping @Sendable (Int, Int?) async -> Void,
                        installing: @escaping @Sendable () async -> Void) async throws -> ReleaseTransaction {
        let package = ReleasePackage()
        guard package.location(app), ReleasePackage.identity(app) == current else { throw ReleaseUpdateError.location }
        let tx: ReleaseTransaction
        do {
            tx = try ReleaseTransaction.create(app: app, version: target.version, previous: current)
        } catch {
            throw ReleaseUpdateError.location
        }
        do {
            let image = tx.directory.appendingPathComponent("Pigeon.dmg")
            try await ReleaseDownload.fetch(target, to: image, progress: progress)
            await installing()
            try package.prepare(image, transaction: tx)
            try? FileManager.default.removeItem(at: image)
            return tx
        } catch {
            try? FileManager.default.removeItem(at: tx.directory)
            throw error as? ReleaseUpdateError ?? .copy
        }
    }
}
