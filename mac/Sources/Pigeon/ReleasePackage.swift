import Darwin
import Foundation

struct ReleasePackage: Sendable {
    static let bundleID = "dev.polang.pigeon"
    typealias Command = @Sendable (String, [String], TimeInterval) -> Runner.Result
    private let bundleIdentifier: String
    var command: Command

    init(bundleIdentifier: String = Self.bundleID, command: @escaping Command = Self.runCommand) {
        self.bundleIdentifier = bundleIdentifier
        self.command = command
    }

    private static func runCommand(_ tool: String, _ args: [String], _ timeout: TimeInterval) -> Runner.Result {
        Runner.run(executable: tool, arguments: args, stdin: nil,
                   environment: ProcessInfo.processInfo.environment, timeout: timeout)
    }

    func location(_ app: URL) -> Bool {
        let path = app.resolvingSymlinksInPath().path
        let parent = app.deletingLastPathComponent()
        var volume = statfs()
        let temporaryRoots = ["/tmp", "/private/tmp", "/var/tmp", "/private/var/tmp", "/var/folders", "/private/var/folders",
                              FileManager.default.temporaryDirectory.resolvingSymlinksInPath().path]
        guard app.path == path, app.pathExtension == "app", !path.contains("/AppTranslocation/"), !path.contains("/.pigeon-update-"),
              !temporaryRoots.contains(where: { path.hasPrefix($0 + "/") }),
              statfs(path, &volume) == 0, (volume.f_flags & UInt32(MNT_RDONLY)) == 0,
              access(parent.path, W_OK | X_OK) == 0 else { return false }
        let volumeRoot = withUnsafeBytes(of: volume.f_mntonname) {
            String(cString: $0.bindMemory(to: CChar.self).baseAddress!)
        }
        // 标准系统卷无需起 hdiutil；其他卷也可能是读写方式挂载的 DMG。
        if volumeRoot == "/" || volumeRoot == "/System/Volumes/Data" { return true }
        let devices = command("/usr/bin/hdiutil", ["info", "-plist"], 10)
        guard devices.status == 0, let list = Self.plist(devices.stdout)?["images"] as? [[String: Any]] else { return false }
        return !list.contains { image in
            (image["system-entities"] as? [[String: Any]])?.contains { $0["mount-point"] as? String == volumeRoot } == true
        }
    }

    func prepare(_ image: URL, transaction: ReleaseTransaction) throws {
        let fm = FileManager.default
        let mount = transaction.directory.appendingPathComponent("image", isDirectory: true)
        try fm.createDirectory(at: mount, withIntermediateDirectories: false)
        try quarantine(image)
        let args = ["attach", image.path, "-readonly", "-nobrowse", "-noautoopen", "-mountrandom", mount.path, "-plist"]
        let attached = command("/usr/bin/hdiutil", args, 60)
        let entities = Self.plist(attached.stdout)?["system-entities"] as? [[String: Any]] ?? []
        let points = entities.compactMap { $0["mount-point"] as? String }
        defer {
            for point in points where URL(fileURLWithPath: point).deletingLastPathComponent().path == mount.path {
                let args = ["detach", point, "-quiet"]
                if command("/usr/bin/hdiutil", args, 15).status != 0 {
                    _ = command("/usr/bin/hdiutil", args + ["-force"], 15)
                }
            }
        }
        guard attached.status == 0, points.count == 1, let point = points.first,
              URL(fileURLWithPath: point).deletingLastPathComponent().path == mount.path else { throw ReleaseUpdateError.image }
        let source = URL(fileURLWithPath: point).appendingPathComponent("Pigeon.app", isDirectory: true)
        let team = try signingTeam(transaction.app)
        try verify(source, transaction: transaction, team: team)
        guard command("/usr/bin/ditto", ["--qtn", source.path, transaction.staged.path], 120).status == 0 else {
            throw ReleaseUpdateError.copy
        }
        // 用系统的隔离检查。下载用流式写文件，若系统没有标记下载来源，就补上标记。
        // 保留源有的隔离属性，启动交给 Launch Services 和 Gatekeeper。
        try quarantine(transaction.staged)
        try verify(transaction.staged, transaction: transaction, team: team)
    }

    func verify(_ app: URL, transaction: ReleaseTransaction, team: String?) throws {
        guard installedVersion(app) == transaction.version,
              ReleaseCheck.isNewer(transaction.version, than: transaction.previous) else { throw ReleaseUpdateError.bundle }
        guard command("/usr/bin/codesign", ["--verify", "--deep", "--strict", app.path], 45).status == 0 else {
            throw ReleaseUpdateError.signature
        }
        let newTeam = try signingTeam(app)
        if let team, newTeam != team { throw ReleaseUpdateError.signature }
    }

    func installedVersion(_ app: URL) -> String? { Self.identity(app, bundleIdentifier: bundleIdentifier) }

    static func identity(_ app: URL, bundleIdentifier: String = Self.bundleID) -> String? {
        let info = app.appendingPathComponent("Contents/Info.plist")
        // 两级路径都要在实际包内，防止把链接当成应用或 Info.plist。
        guard app.resolvingSymlinksInPath().path == app.path, info.resolvingSymlinksInPath().path == info.path,
              let data = Hub.readRegular(info.path, limit: 256 * 1024), let plist = Self.plist(data),
              plist["CFBundleIdentifier"] as? String == bundleIdentifier,
              let version = (plist["PigeonVersion"] ?? plist["CFBundleShortVersionString"]) as? String,
              let short = plist["CFBundleShortVersionString"] as? String, short == version else { return nil }
        return version
    }

    private static func plist(_ data: Data) -> [String: Any]? {
        (try? PropertyListSerialization.propertyList(from: data, format: nil)) as? [String: Any]
    }

    func signingTeam(_ app: URL) throws -> String? {
        let result = command("/usr/bin/codesign", ["-d", "--verbose=4", app.path], 15)
        guard result.status == 0,
              let team = result.stderrText.split(separator: "\n").first(where: { $0.hasPrefix("TeamIdentifier=") })
                .map({ String($0.dropFirst("TeamIdentifier=".count)) }), !team.isEmpty else {
            throw ReleaseUpdateError.signature
        }
        return team == "not set" ? nil : team
    }

    /// 预检只查询 Gatekeeper；真正启动仍走系统的正常启动检查。
    func assess(_ app: URL) throws {
        let result = command("/usr/sbin/spctl", ["--assess", "--type", "execute", "--ignore-cache", "--no-cache", app.path], 20)
        if result.status == 3, !result.timedOut { throw ReleaseUpdateError.gatekeeper }
        guard result.status == 0, !result.timedOut else { throw ReleaseUpdateError.gatekeeperUnavailable }
    }

    private func quarantine(_ url: URL) throws {
        let timestamp = String(Int(Date().timeIntervalSince1970), radix: 16)
        let value = "0081;\(timestamp);Pigeon;"
        let status = value.withCString {
            setxattr(url.path, "com.apple.quarantine", $0, value.utf8.count, 0, XATTR_CREATE | XATTR_NOFOLLOW)
        }
        guard status == 0 || errno == EEXIST else { throw ReleaseUpdateError.copy }
    }
}

struct ReleaseTransaction: Codable, Sendable {
    let app: URL
    let directory: URL
    let previous: String
    let version: String
    var staged: URL { directory.appendingPathComponent("Pigeon.app", isDirectory: true) }
    var ready: URL { directory.appendingPathComponent("ready") }
    var ticket: URL { directory.appendingPathComponent("transaction.json") }

    static func create(app: URL, version: String, previous: String) throws -> Self {
        let dir = app.deletingLastPathComponent().appendingPathComponent(".pigeon-update-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        return Self(app: app, directory: dir, previous: previous, version: version)
    }

    /// 两份应用在同一卷上。原子交换保证目标路径始终有一份完整的应用。
    static func swap(_ first: URL, _ second: URL) throws {
        guard renameatx_np(AT_FDCWD, first.path, AT_FDCWD, second.path, UInt32(RENAME_SWAP)) == 0 else {
            throw ReleaseUpdateError.copy
        }
    }

    /// 返回时 staged 已经是备份。回滚失败时保留备份，供手动恢复。
    @MainActor func replace(swap: (URL, URL) throws -> Void = Self.swap, start: () async -> Bool,
                 restore: (ReleaseUpdateError) async -> Void) async -> ReleaseUpdateError? {
        do {
            try swap(app, staged)
        } catch {
            await restore(.copy)
            return .copy
        }
        if await start() { return nil }
        do {
            try swap(app, staged)
        } catch {
            return .restore
        }
        await restore(.rollback)
        return .rollback
    }
}
