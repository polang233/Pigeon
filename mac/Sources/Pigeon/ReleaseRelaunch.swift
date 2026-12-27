import AppKit

/// 只由已安装的旧程序启动。工作进程继续使用旧程序的代码，替换后也不会直接执行下载来的二进制。
@MainActor
enum ReleaseRelaunch {
    nonisolated static let worker = "--pigeon-update-worker"
    private nonisolated static let startKey = "PIGEON_UPDATE_START"
    private nonisolated static let resultKey = "PIGEON_UPDATE_RESULT"

    struct Timing: Sendable {
        var arm: Duration = .seconds(5)
        var oldExit: Duration = .seconds(30)
        var launch: Duration = .seconds(25)
        var ready: Duration = .seconds(95)
        var stable: Duration = .milliseconds(500)
        var terminate: Duration = .seconds(3)
        var poll: Duration = .milliseconds(200)
    }

    struct LaunchedApp {
        let pid: pid_t
        let isTerminated: () -> Bool
        let terminate: () -> Void
        let forceTerminate: () -> Void
    }

    typealias Launch = @MainActor (URL, [String: String]) async -> LaunchedApp?

    struct Receipt: Sendable {
        let version: String
        let error: ReleaseUpdateError?
    }

    struct Startup: Sendable {
        let receipt: Receipt
        let ready: URL?

        /// 由新版网页连上本机服务后确认启动。只写本次事务目录里的新文件。
        func acknowledge() -> Bool {
            guard let ready else { return true }
            do {
                try Data(String(getpid()).utf8).write(to: ready, options: .atomic)
                return true
            } catch {
                return false
            }
        }
    }

    nonisolated static var expectsUpdatedLaunch: Bool { Paths.envValue(startKey) != nil }

    nonisolated static func startup(bundleIdentifier: String = ReleasePackage.bundleID) -> Startup? {
        guard Bundle.main.bundleIdentifier == bundleIdentifier else { return nil }
        let current = ReleaseCheck.currentVersion
        if let path = Paths.envValue(startKey) {
            let ticket = URL(fileURLWithPath: path)
            guard let tx = read(ticket), tx.app.path == Bundle.main.bundleURL.resolvingSymlinksInPath().path,
                  tx.version == current else { return nil }
            return Startup(receipt: Receipt(version: current, error: nil), ready: tx.ready)
        }
        if let value = Paths.envValue(resultKey) {
            let fields = value.split(separator: ":")
            guard fields.count == 2, ReleaseCheck.isNewer(String(fields[0]), than: current),
                  let code = ReleaseUpdateError(rawValue: String(fields[1])) else { return nil }
            return Startup(receipt: Receipt(version: String(fields[0]), error: code), ready: nil)
        }
        return nil
    }

    private nonisolated static func read(_ ticket: URL) -> ReleaseTransaction? {
        guard let data = Hub.readRegular(ticket.path, limit: 16_384),
              let tx = try? JSONDecoder().decode(ReleaseTransaction.self, from: data),
              tx.directory.resolvingSymlinksInPath().path == tx.directory.path,
              tx.directory.deletingLastPathComponent().path == tx.app.deletingLastPathComponent().path,
              tx.directory.lastPathComponent.hasPrefix(".pigeon-update-"),
              UUID(uuidString: String(tx.directory.lastPathComponent.dropFirst(".pigeon-update-".count))) != nil,
              tx.ticket.path == ticket.path, ReleaseCheck.isNewer(tx.version, than: tx.previous),
              let attrs = try? FileManager.default.attributesOfItem(atPath: tx.directory.path),
              (attrs[.ownerAccountID] as? NSNumber)?.uint32Value == getuid(),
              (attrs[.posixPermissions] as? NSNumber)?.intValue == 0o700 else { return nil }
        return tx
    }

    private static func signal(_ name: String, tx: ReleaseTransaction, attempt: UUID) -> URL {
        tx.directory.appendingPathComponent("\(name)-\(attempt.uuidString)")
    }

    static func arm(_ tx: ReleaseTransaction, timing: Timing = Timing(), commit: (URL) throws -> Int) async throws -> Int {
        let attempt = UUID()
        let armed = signal("worker-ready", tx: tx, attempt: attempt)
        let permission = signal("replace-after-exit", tx: tx, attempt: attempt)
        let process = try spawn(tx, attempt: attempt)
        var authorized = false
        defer {
            if !authorized, process.isRunning { process.terminate() }
            try? FileManager.default.removeItem(at: armed)
        }
        let ready = await wait(timing.arm, poll: timing.poll, until: {
            !process.isRunning || FileManager.default.fileExists(atPath: armed.path)
        })
        guard ready, process.isRunning else { throw ReleaseUpdateError.restart }
        let count = try commit(permission)
        authorized = count == 0
        return count
    }

    private static func spawn(_ tx: ReleaseTransaction, attempt: UUID) throws -> Process {
        guard let executable = Bundle.main.executableURL else { throw ReleaseUpdateError.restart }
        try JSONEncoder().encode(tx).write(to: tx.ticket, options: .atomic)
        let process = Process()
        process.executableURL = executable
        process.arguments = [worker, String(getpid()), tx.ticket.path, attempt.uuidString]
        process.standardInput = FileHandle.nullDevice
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        try process.run()
        return process
    }

    static func runWorker(_ arguments: [String], bundleIdentifier: String = ReleasePackage.bundleID,
                          timing: Timing = Timing(), canReplace: ((URL) -> Bool)? = nil,
                          launch: Launch? = nil) -> Never {
        // NSRunningApplication 的状态要等主 run loop 跑过一轮才刷新。保留一个源，让无窗口的 worker 也能等到事件。
        var context = CFRunLoopSourceContext()
        context.perform = { _ in }
        let keepAlive = CFRunLoopSourceCreate(nil, 0, &context)
        CFRunLoopAddSource(CFRunLoopGetMain(), keepAlive, .commonModes)
        Task { @MainActor in
            await run(arguments, bundleIdentifier: bundleIdentifier, timing: timing, canReplace: canReplace,
                      launch: launch ?? { await open($0, environment: $1, timing: timing) })
            exit(0)
        }
        CFRunLoopRun()
        exit(1)
    }

    private static func run(_ arguments: [String], bundleIdentifier: String, timing: Timing,
                            canReplace: ((URL) -> Bool)?, launch: Launch) async {
        guard Bundle.main.bundleIdentifier == bundleIdentifier, arguments.count == 5, let parent = Int32(arguments[2]), parent > 1,
              let attempt = UUID(uuidString: arguments[4]), let tx = read(URL(fileURLWithPath: arguments[3])),
              Bundle.main.bundleURL.resolvingSymlinksInPath().path == tx.app.path,
              ReleaseCheck.currentVersion == tx.previous, getppid() == parent else { return }

        let armed = signal("worker-ready", tx: tx, attempt: attempt)
        let permission = signal("replace-after-exit", tx: tx, attempt: attempt)
        guard (try? Data().write(to: armed, options: .atomic)) != nil else { return }
        // 等旧应用再次确认任务清空、授权并退出。直接从菜单退出也不能授权替换。
        // 进程退出后 worker 会被重新托管，这个关系不会误认占用了同一个 PID 的新进程。
        let exited = await wait(timing.oldExit, poll: timing.poll, until: { getppid() != parent })
        guard FileManager.default.fileExists(atPath: permission.path) else { return }
        guard exited else {
            try? FileManager.default.removeItem(at: tx.directory)
            return
        }
        func restore(_ error: ReleaseUpdateError) async {
            _ = await launch(tx.app, [resultKey: "\(tx.version):\(error.rawValue)"])
        }
        let package = ReleasePackage(bundleIdentifier: bundleIdentifier)
        do {
            guard (canReplace ?? package.location)(tx.app), package.installedVersion(tx.app) == tx.previous else {
                throw ReleaseUpdateError.location
            }
            try package.verify(tx.staged, transaction: tx, team: package.signingTeam(tx.app))
        } catch {
            await restore(error as? ReleaseUpdateError ?? .bundle)
            try? FileManager.default.removeItem(at: tx.directory)
            return
        }

        let outcome = await tx.replace(start: {
            guard let app = await launch(tx.app, [startKey: tx.ticket.path]) else { return false }
            let ready = await wait(timing.ready, poll: timing.poll, until: {
                app.isTerminated() || (try? String(contentsOf: tx.ready, encoding: .utf8)) == String(app.pid)
            })
            if ready, !app.isTerminated() {
                try? await Task.sleep(for: timing.stable)
                if !app.isTerminated() { return true }
            }
            if !app.isTerminated() {
                app.terminate()
                if !(await wait(timing.terminate, poll: timing.poll, until: { app.isTerminated() })) {
                    app.forceTerminate()
                    _ = await wait(timing.terminate, poll: timing.poll, until: { app.isTerminated() })
                }
            }
            return false
        }, restore: restore)
        if outcome == .restore {
            // 如果卷在回滚时失去写权限，留住备份，仍尝试从备份打开旧应用。
            _ = await launch(tx.staged, [resultKey: "\(tx.version):restore"])
        } else {
            try? FileManager.default.removeItem(at: tx.directory)
        }
    }

    @MainActor private final class Opening {
        var app: NSRunningApplication?
        var done = false
    }

    private static func open(_ url: URL, environment: [String: String], timing: Timing) async -> LaunchedApp? {
        let config = NSWorkspace.OpenConfiguration()
        config.createsNewApplicationInstance = true
        config.promptsUserIfNeeded = false
        config.environment = ProcessInfo.processInfo.environment
            .filter { $0.key != startKey && $0.key != resultKey }
            .merging(environment) { _, new in new }
        let result = Opening()
        NSWorkspace.shared.openApplication(at: url, configuration: config) { app, _ in
            Task { @MainActor in
                result.app = app
                result.done = true
            }
        }
        _ = await wait(timing.launch, poll: timing.poll, until: { result.done })
        guard let app = result.app, app.bundleURL?.resolvingSymlinksInPath().path == url.path else { return nil }
        return LaunchedApp(pid: app.processIdentifier, isTerminated: { app.isTerminated },
                           terminate: { _ = app.terminate() }, forceTerminate: { _ = app.forceTerminate() })
    }

    private static func wait(_ timeout: Duration, poll: Duration, until condition: () -> Bool) async -> Bool {
        let deadline = ContinuousClock.now + timeout
        while !condition() {
            guard ContinuousClock.now < deadline else { return false }
            try? await Task.sleep(for: poll)
        }
        return true
    }
}
