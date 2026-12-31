import Foundation

enum Paths {
    /// 源码里的 mac/ 目录（仅开发时有意义）
    #if PIGEON_PACKAGED
    /// 安装包里没有源码。指向应用内一个不存在的目录，也不把打包电脑的路径编进程序。
    static let packageDir: URL = (Bundle.main.resourceURL ?? Bundle.main.bundleURL).appendingPathComponent("no-source/mac", isDirectory: true)
    #else
    static let packageDir: URL = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent()  // Pigeon
        .deletingLastPathComponent()  // Sources
        .deletingLastPathComponent()  // mac
    #endif

    private static var env: [String: String] { ProcessInfo.processInfo.environment }

    /// 环境变量的值；空串当作没设
    static func envValue(_ name: String) -> String? {
        if let v = env[name], !v.isEmpty { return v }
        return nil
    }

    /// 用户主目录。优先用 HOME（方便用临时目录测试），没有时用系统记录的主目录。
    static let home: URL = {
        if let h = ProcessInfo.processInfo.environment["HOME"], !h.isEmpty {
            return URL(fileURLWithPath: h, isDirectory: true)
        }
        return FileManager.default.homeDirectoryForCurrentUser
    }()

    /// 本机服务端口：PIGEON_PORT，没设时 47321
    static let port: UInt16 = {
        if let text = envValue("PIGEON_PORT"), let p = UInt16(text), p > 0 { return p }
        return 47321
    }()

    /// 顺序：PIGEON_WEB_ROOT → .app 内 Resources/web → ../web（相对 mac/）→ 当前目录推断
    static func resolveWebRoot() -> URL {
        if let custom = envValue("PIGEON_WEB_ROOT") {
            return URL(fileURLWithPath: (custom as NSString).expandingTildeInPath).standardizedFileURL
        }
        if Bundle.main.bundleIdentifier != nil,
           let res = Bundle.main.resourceURL?.appendingPathComponent("web"), isDirectory(res) {
            return res.standardizedFileURL
        }
        let cwd = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
        let candidates = [
            packageDir.appendingPathComponent("../web"),
            cwd.appendingPathComponent("../web"),
            cwd.appendingPathComponent("web"),
        ].map { $0.standardizedFileURL }
        return candidates.first(where: isDirectory) ?? candidates[0]
    }

    static let settingsFile: URL = home.appendingPathComponent("Library/Application Support/Pigeon/settings.json")

    // MARK: 数据目录与临时目录校验（与 plugin/scripts/lib/common.mjs 共用 tests/fixtures/storage-path-cases.json）

    static let dataMarkerFile = ".pigeon-data"
    static let movedMarkerFile = ".pigeon-moved"
    static let movingMarkerFile = ".pigeon-moving.json"
    static let dshPatchFile = "dsh-mcp.patch.yml"
    static let forwardStubTag = "# pigeon-forward-stub"

    /// 入口脚本的名字（旧位置迁走后各留一个同名的转发脚本）
    static let entryScripts = ["pigeon-mcp", "codex-hook.sh"]
    /// 搬家清单：数据目录里属于 Pigeon 的那几样（和 plugin/scripts/lib/common.mjs 的 PIGEON_ENTRIES 一致）
    static let dataEntryNames: Set<String> = [
        "journal.json", "lofts.json", "dispatch.json", "mcp-seen.json", "reads.jsonl",
        "bodies", "answers", "trails", "runs", "outputs", "changes", "tmp", "models",
    ]

    /// 以前的默认目录 ~/.pigeon（0.5.x 及更早）
    static var legacyDefaultDir: URL {
        URL(fileURLWithPath: normalizePath(home.appendingPathComponent(".pigeon").path), isDirectory: true)
    }

    static var defaultDataDir: URL {
        defaultDataDir(home: home)
    }

    static func defaultDataDir(home targetHome: URL, xdgConfigHome: String? = nil) -> URL {
        let normTarget = normalizePath(targetHome.path)
        let normHome = normalizePath(Paths.home.path)
        let rawXdg = xdgConfigHome ?? (normTarget == normHome ? envValue("XDG_CONFIG_HOME") : nil)
        if let raw = rawXdg?.trimmingCharacters(in: .whitespacesAndNewlines),
           !raw.isEmpty, raw.hasPrefix("/") {
            return URL(fileURLWithPath: normalizePath((raw as NSString).appendingPathComponent("pigeon")), isDirectory: true)
        }
        return URL(fileURLWithPath: normalizePath(targetHome.appendingPathComponent(".config/pigeon").path), isDirectory: true)
    }

    static var displayDefaultDir: String {
        let dir = normalizePath(defaultDataDir.path)
        let h = normalizePath(home.path)
        if dir == h { return "~" }
        if dir.hasPrefix(h + "/") { return "~" + dir.dropFirst(h.count) }
        return dir
    }

    static func isForwardingStub(_ url: URL) -> Bool {
        guard isRegularFile(url.path),
              let attrs = try? FileManager.default.attributesOfItem(atPath: url.path),
              let size = (attrs[.size] as? NSNumber)?.int64Value, size <= 1024,
              let text = try? String(contentsOf: url, encoding: .utf8) else { return false }
        return text.contains(forwardStubTag)
    }

    // MARK: 默认目录用哪个：新的 ~/.config/pigeon，还是没迁走的旧 ~/.pigeon
    // 和 plugin/scripts/lib/common.mjs 的 legacyDirState / defaultDirOccupied / usesLegacyDefault 是同一套规则，改一边要改另一边。
    // 不记在进程里，每次看磁盘：应用开着的时候命令行把目录迁走了，应用下一次读写自己就跟过去。

    /// 旧默认目录 ~/.pigeon 现在的样子
    struct LegacyDirState {
        var exists = false
        /// 入口脚本还是真的（不是转发脚本）
        var hasRealScripts = false
        /// 已经换成转发脚本
        var hasStubs = false
        /// 留过跳转标记（数据已经搬去别处）
        var moved = false
        /// 还在里面的数据（搬家清单里的那几样）
        var dataNames: [String] = []
        var hasData: Bool { !dataNames.isEmpty }
        /// 还有没迁走的东西：入口脚本是真的，或者有数据而且没留过跳转标记
        var pending: Bool { hasRealScripts || (hasData && !moved) }
    }

    static func legacyDirState(_ dir: URL? = nil) -> LegacyDirState {
        let legacy = dir ?? legacyDefaultDir
        var out = LegacyDirState()
        guard isDirectory(legacy), let names = try? FileManager.default.contentsOfDirectory(atPath: legacy.path) else { return out }
        out.exists = true
        for name in names {
            if entryScripts.contains(name) {
                if isForwardingStub(legacy.appendingPathComponent(name)) { out.hasStubs = true } else { out.hasRealScripts = true }
            } else if name == "running" || dataEntryNames.contains(name)
                        || name.range(of: #"^(journal|lofts)\.json\.bad-"#, options: .regularExpression) != nil {
                out.dataNames.append(name)
            }
        }
        out.moved = readMovedMarker(legacy) != nil
        return out
    }

    /// 新默认目录里已经有东西了：数据，或者不是 Pigeon 的文件。只有入口脚本、标记文件、锁这些不算
    static func defaultDirOccupied(_ dir: URL? = nil) -> Bool {
        let target = dir ?? defaultDataDir
        guard let names = try? FileManager.default.contentsOfDirectory(atPath: target.path) else { return false }
        return names.contains { $0 != dataMarkerFile && !isIgnorableDataDirEntry($0, isDefault: true) }
    }

    /// 旧目录还有没迁走的东西、新目录又是空的：这会儿照旧用 ~/.pigeon（自动迁移没轮到或者没迁成）。设了 PIGEON_HOME 时不相干
    static var usesLegacyDefault: Bool {
        guard envValue("PIGEON_HOME") == nil else { return false }
        let legacy = legacyDefaultDir, target = defaultDataDir
        guard normalizePath(legacy.path).lowercased() != normalizePath(target.path).lowercased() else { return false }
        return legacyDirState(legacy).pending && !defaultDirOccupied(target)
    }

    /// 现在用着的默认目录
    static var activeDefaultDir: URL { usesLegacyDefault ? legacyDefaultDir : defaultDataDir }

    static let forbiddenHomeDirs: Set<String> = [
        "desktop", "documents", "downloads", "pictures", "movies", "music", "library", "applications", "public", "sites",
    ]
    static let forbiddenHomeTrees: [String] = [
        ".codex", ".claude", ".cursor", ".gemini", "library/application support/pigeon",
    ]
    static let forbiddenExactPaths: Set<String> = [
        "/", "/users", "/applications", "/library", "/system", "/volumes", "/private", "/etc", "/usr", "/bin", "/sbin",
        "/var", "/opt", "/tmp", "/private/tmp", "/private/var", "/private/etc",
    ]
    static let forbiddenPrefixes = ["/system/", "/bin/", "/sbin/", "/usr/"]

    struct StorageDirCheck: Sendable, Equatable {
        var ok: Bool
        var empty = false
        var resolved = ""
        var code = ""
        var error = ""
    }

    enum DataDirError: LocalizedError {
        case volumeUnmounted(volume: String, dir: String)
        case storageMoving(pid: Int32)
        case storageRecovering
        case storageRecoveryFailed(reason: String)

        var errorDescription: String? {
            switch self {
            case let .volumeUnmounted(volume, dir):
                return "数据目录在磁盘「\(volume)」上（\(dir)），这个盘现在没接着。请接上「\(volume)」后再试，或运行 pigeon data use-default 改回默认目录 \(Paths.displayDefaultDir)（只改设置，原来的数据仍留在「\(volume)」上）。"
            case let .storageMoving(pid):
                return "数据目录正在搬家中（PID \(pid)），请稍后再试。"
            case .storageRecovering:
                return "上次数据目录搬家未完成，正在自动恢复，恢复完成前暂不写入，请稍后再试。"
            case let .storageRecoveryFailed(reason):
                let detail = reason.isEmpty ? "请检查新旧目录" : reason
                return "上次数据目录搬家未完成且无法自动恢复（\(detail)）。请在接入页重试或放弃上次搬家，或运行 pigeon data move --abandon（不会删除数据文件）。"
            }
        }
    }

    /// 与 Node `String.prototype.trim()` 完全一致的空白字符集合（含 U+FEFF，不含 U+0085）
    private static func isJSWhitespace(_ scalar: Unicode.Scalar) -> Bool {
        switch scalar.value {
        case 0x0009...0x000D, 0x0020, 0x00A0, 0x1680, 0x2000...0x200A,
             0x2028, 0x2029, 0x202F, 0x205F, 0x3000, 0xFEFF:
            return true
        default:
            return false
        }
    }

    static func trimJSWhitespace(_ raw: String) -> String {
        let scalars = raw.unicodeScalars
        var start = scalars.startIndex
        var end = scalars.endIndex
        while start < end, isJSWhitespace(scalars[start]) { start = scalars.index(after: start) }
        while end > start {
            let prev = scalars.index(before: end)
            if isJSWhitespace(scalars[prev]) { end = prev } else { break }
        }
        return String(scalars[start..<end])
    }

    /// 与 Node `os.hostname()` 同源（POSIX gethostname）
    static func localHostname() -> String {
        var buf = [CChar](repeating: 0, count: 256)
        if Darwin.gethostname(&buf, buf.count) == 0 {
            buf[buf.count - 1] = 0
            let len = strnlen(buf, buf.count)
            let bytes = buf.prefix(len).map { UInt8(bitPattern: $0) }
            let s = String(decoding: bytes, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
            if !s.isEmpty { return s }
        }
        return ProcessInfo.processInfo.hostName.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    static func isSameHost(_ host: String) -> Bool {
        let h = host.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if h.isEmpty { return true }
        return h == localHostname().lowercased()
    }

    /// 本次开机时间戳（毫秒）
    static func bootTimeMs() -> Double {
        var mib: [Int32] = [CTL_KERN, KERN_BOOTTIME]
        var tv = timeval()
        var size = MemoryLayout<timeval>.stride
        if Darwin.sysctl(&mib, u_int(mib.count), &tv, &size, nil, 0) == 0 {
            return Double(tv.tv_sec) * 1000.0 + Double(tv.tv_usec) / 1000.0
        }
        return Date().timeIntervalSince1970 * 1000.0 - ProcessInfo.processInfo.systemUptime * 1000.0
    }

    /// 进程启动时间戳（毫秒）
    static func procStartTimeMs(_ pid: Int32) -> Double? {
        guard pid > 1 else { return nil }
        var mib: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, pid]
        var info = kinfo_proc()
        var size = MemoryLayout<kinfo_proc>.stride
        guard Darwin.sysctl(&mib, u_int(mib.count), &info, &size, nil, 0) == 0, size > 0 else { return nil }
        let tv = info.kp_proc.p_starttime
        guard tv.tv_sec > 0 else { return nil }
        return Double(tv.tv_sec) * 1000.0 + Double(tv.tv_usec) / 1000.0
    }

    /// 判进程是否存在：PID <= 1 一律判死；kill(pid, 0) 返回 EPERM（如沙箱拒绝发信号）时按进程存在处理，再交由启动时间比对排除复用的 PID。
    static func pidAlive(_ pid: Int32, signalCheck: (Int32) -> (Int32, Int32) = { (Darwin.kill($0, 0), errno) }) -> Bool {
        guard pid > 1 else { return false }
        let (rc, err) = signalCheck(pid)
        if rc == 0 { return true }
        return err != ESRCH
    }

    static func ownPidAlive(_ pid: Int32) -> Bool {
        pidAlive(pid)
    }

    static func isIgnorableDataDirEntry(_ name: String, isDefault: Bool) -> Bool {
        if name == ".DS_Store" || name == movedMarkerFile { return true }
        if name.range(of: #"^(journal\.json|lofts\.json|mcp-seen\.json|running)\.lock(\.|$)"#, options: .regularExpression) != nil { return true }
        if name.range(of: #"^(journal\.json|lofts\.json|mcp-seen\.json)\.\d+(\.\d+)?\.tmp$"#, options: .regularExpression) != nil { return true }
        if name.range(of: #"^\.(pigeon-data|pigeon-moved)\.\d+\.\d+\.tmp$"#, options: .regularExpression) != nil { return true }
        if isDefault {
            if entryScripts.contains(name) || name == "pigeon-remote" || name == "pigeon-remote.cmd"
                || name == dshPatchFile || name == movingMarkerFile { return true }
            if name.hasPrefix(".pigeon-moving.json.") { return true }
            if name.range(of: #"^\.pigeon-moving-[a-z0-9]+\.log$"#, options: .regularExpression) != nil { return true }
        }
        return false
    }

    /// 规整绝对路径（折叠重复斜杠、解析 . 与 ..、去掉尾斜杠），保证与 Node `path.resolve` 结果完全一致（不因路径是否存在而剥掉 `/private`）。
    static func normalizePath(_ p: String) -> String {
        var stack: [Substring] = []
        for part in p.split(separator: "/", omittingEmptySubsequences: true) {
            if part == "." { continue }
            if part == ".." {
                if !stack.isEmpty { stack.removeLast() }
            } else {
                stack.append(part)
            }
        }
        return "/" + stack.joined(separator: "/")
    }

    private static func darwinRealpath(_ p: String) -> (path: String?, err: Int32) {
        if let r = Darwin.realpath(p, nil) {
            defer { free(r) }
            return (String(cString: r), 0)
        }
        return (nil, errno)
    }

    /// 把路径里已经存在的前缀解析成真实路径（跟着符号链接走），不存在的后半段原样接回。
    static func resolveRealPrefix(_ p: String) -> (ok: Bool, path: String, error: String) {
        var head = normalizePath(p)
        var tail: [String] = []
        while true {
            let res = darwinRealpath(head)
            if let real = res.path {
                let joined = tail.reduce(real) { ($0 as NSString).appendingPathComponent($1) }
                return (true, normalizePath(joined), "")
            }
            if res.err == ELOOP {
                return (false, p, "目录路径存在符号链接循环：\(p)")
            }
            if res.err != ENOENT && res.err != ENOTDIR {
                let joined = tail.reduce(head) { ($0 as NSString).appendingPathComponent($1) }
                return (true, normalizePath(joined), "")
            }
            if head == "/" {
                let joined = tail.reduce(head) { ($0 as NSString).appendingPathComponent($1) }
                return (true, normalizePath(joined), "")
            }
            let url = URL(fileURLWithPath: head)
            tail.insert(url.lastPathComponent, at: 0)
            head = normalizePath(url.deletingLastPathComponent().path)
        }
    }

    static func volumeOfPath(_ resolved: String) -> (volume: String, mountPath: String)? {
        let lower = resolved.lowercased()
        guard lower.hasPrefix("/volumes/") else { return nil }
        let rest = resolved.dropFirst("/Volumes/".count)
        let vol = String(rest.prefix { $0 != "/" })
        guard !vol.isEmpty else { return nil }
        return (vol, "/Volumes/\(vol)")
    }

    /// 路径位于 /Volumes/<盘名>/… 且该盘未挂载时返回盘名；否则返回 nil。
    static func unmountedVolume(ofPath resolved: String) -> String? {
        guard let vol = volumeOfPath(resolved) else { return nil }
        var lst = stat()
        if Darwin.lstat(vol.mountPath, &lst) != 0 {
            return vol.volume
        }
        if (lst.st_mode & S_IFMT) == S_IFLNK {
            return FileManager.default.fileExists(atPath: vol.mountPath) ? nil : vol.volume
        }
        var rootSt = stat()
        if Darwin.lstat("/Volumes", &rootSt) == 0, lst.st_dev == rootSt.st_dev {
            return vol.volume
        }
        return nil
    }

    static func unmountedVolume(of url: URL) -> String? {
        unmountedVolume(ofPath: normalizePath(url.path))
    }

    private static func isRegularFile(_ path: String) -> Bool {
        var st = stat()
        guard Darwin.lstat(path, &st) == 0 else { return false }
        return (st.st_mode & S_IFMT) == S_IFREG
    }

    static func hasDataMarker(_ dir: URL) -> Bool {
        isRegularFile(dir.appendingPathComponent(dataMarkerFile).path)
    }

    static func writeDataMarker(_ dir: URL) {
        guard !hasDataMarker(dir) else { return }
        let fm = FileManager.default
        try? fm.createDirectory(at: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let marker = dir.appendingPathComponent(dataMarkerFile)
        let payload = "{\"version\":1,\"created\":\(Int64(Date().timeIntervalSince1970 * 1000))}\n"
        try? Data(payload.utf8).write(to: marker, options: .atomic)
        try? fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: marker.path)
    }

    static func isLegacyDefaultDataDir(_ resolved: String, home: URL = Paths.home) -> Bool {
        let lower = resolved.lowercased()
        let def = normalizePath(defaultDataDir(home: home).path).lowercased()
        let leg = normalizePath(home.appendingPathComponent(".pigeon").path).lowercased()
        guard lower == def || lower == leg else { return false }
        for name in ["journal.json", "dispatch.json"] {
            if isRegularFile((resolved as NSString).appendingPathComponent(name)) { return true }
        }
        return false
    }

    static func readMovedMarker(_ dir: URL) -> String? {
        let f = dir.appendingPathComponent(movedMarkerFile)
        guard isRegularFile(f.path),
              let data = try? Data(contentsOf: f),
              let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let to = (obj["to"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
              !to.isEmpty else { return nil }
        return normalizePath(to)
    }

    static func followMovedDir(_ dir: URL, home: URL = Paths.home, maxHops: Int = 5) -> URL {
        var cur = normalizePath(dir.path)
        var visited: Set<String> = [cur.lowercased()]
        for _ in 0..<maxHops {
            guard let next = readMovedMarker(URL(fileURLWithPath: cur, isDirectory: true)) else { break }
            if visited.contains(next.lowercased()) { break }
            let check = validateStorageDir(next, home: home, checkContents: false)
            guard check.ok, !check.resolved.isEmpty else { break }
            visited.insert(check.resolved.lowercased())
            cur = check.resolved
        }
        return URL(fileURLWithPath: cur, isDirectory: true)
    }

    static func removeMovedMarker(_ dir: URL) {
        try? FileManager.default.removeItem(at: dir.appendingPathComponent(movedMarkerFile))
    }

    static func clearMovedMarkerForConfiguredDir(_ rawDataDir: String, home: URL = Paths.home) {
        let s = trimJSWhitespace(rawDataDir)
        let target: URL
        if s.isEmpty {
            target = normalizePath(home.path) == normalizePath(Paths.home.path) ? activeDefaultDir : defaultDataDir(home: home)
        } else {
            let check = validateStorageDir(s, home: home, checkContents: false)
            guard check.ok, !check.resolved.isEmpty else { return }
            target = URL(fileURLWithPath: check.resolved, isDirectory: true)
        }
        if unmountedVolume(of: target) == nil {
            removeMovedMarker(target)
        }
    }

    static var movingMarkerURL: URL { entryDir.appendingPathComponent(movingMarkerFile) }

    private static func readMovingMarker(at f: URL) -> [String: Any]? {
        guard isRegularFile(f.path) else { return nil }
        let mtime = ((try? FileManager.default.attributesOfItem(atPath: f.path))?[.modificationDate] as? Date) ?? .distantPast
        guard let data = try? Data(contentsOf: f),
              var obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
            let alive = Date().timeIntervalSince(mtime) < 5
            return ["corrupt": true, "alive": alive]
        }
        let pid = (obj["pid"] as? NSNumber)?.int32Value ?? 0
        let host = obj["host"] as? String ?? ""
        let sameHost = isSameHost(host)
        var alive = false
        if (obj["stopped"] as? Bool) == true {
            alive = false
        } else if sameHost {
            let startedAt = (obj["startedAt"] as? NSNumber)?.doubleValue ?? 0
            let updatedAt = (obj["updatedAt"] as? NSNumber)?.doubleValue ?? 0
            let boot = bootTimeMs()
            let beforeBoot = (startedAt > 0 && startedAt < boot - 2000) || (startedAt == 0 && updatedAt > 0 && updatedAt < boot - 2000)
            if !beforeBoot && pidAlive(pid) {
                if let actualStart = procStartTimeMs(pid) {
                    let recordedStart = (obj["pidStartAt"] as? NSNumber)?.doubleValue ?? 0
                    if recordedStart > 0 && abs(actualStart - recordedStart) > 5000 {
                        alive = false
                    } else if startedAt > 0 && actualStart > startedAt + 5000 {
                        alive = false
                    } else {
                        alive = true
                    }
                } else {
                    alive = true
                }
            }
        } else {
            let updatedMs = (obj["updatedAt"] as? NSNumber)?.doubleValue ?? (mtime.timeIntervalSince1970 * 1000)
            alive = (Date().timeIntervalSince1970 * 1000 - updatedMs) < 300_000
        }
        obj["alive"] = alive
        return obj
    }

    /// 读取全局搬家标记（入口目录里的 `.pigeon-moving.json`），附带 `alive`（进程是否仍在运行）。
    /// 默认目录从 ~/.pigeon 迁到 ~/.config/pigeon 时标记放在旧目录里，所以新旧两个默认目录都看一眼。
    static func activeStorageMove() -> [String: Any]? {
        let primary = movingMarkerURL
        if let first = readMovingMarker(at: primary) { return first }
        if envValue("PIGEON_HOME") == nil {
            for dir in [defaultDataDir, legacyDefaultDir] {
                let alt = dir.appendingPathComponent(movingMarkerFile)
                if normalizePath(alt.path).lowercased() != normalizePath(primary.path).lowercased(),
                   let found = readMovingMarker(at: alt) {
                    return found
                }
            }
        }
        return nil
    }

    static func isStorageMoving() -> Bool {
        (activeStorageMove()?["alive"] as? Bool) == true
    }

    static func hasInterruptedStorageMove() -> Bool {
        guard let m = activeStorageMove() else { return false }
        return (m["alive"] as? Bool) != true
    }

    private static let recoveryLock = NSLock()
    nonisolated(unsafe) static var onInterruptedMove: (@Sendable () -> Void)?
    nonisolated(unsafe) private static var bgRecovering = false
    nonisolated(unsafe) private static var bgRecoveryFailCount = 0
    nonisolated(unsafe) private static var bgNextRecoveryAttempt = Date.distantPast
    nonisolated(unsafe) private static var bgLastMarkerToken = ""
    nonisolated(unsafe) private static var failedRecoveryToken = ""
    nonisolated(unsafe) private static var failedRecoveryReason: String? = nil

    static func setRecoveryFailure(token: String, reason: String) {
        recoveryLock.lock()
        failedRecoveryToken = token
        failedRecoveryReason = reason
        recoveryLock.unlock()
    }

    static func clearRecoveryFailure() {
        recoveryLock.lock()
        failedRecoveryToken = ""
        failedRecoveryReason = nil
        bgRecoveryFailCount = 0
        bgNextRecoveryAttempt = Date.distantPast
        bgLastMarkerToken = ""
        recoveryLock.unlock()
    }

    static func recoveryFailureReason(forToken token: String) -> String? {
        recoveryLock.lock()
        defer { recoveryLock.unlock() }
        guard let reason = failedRecoveryReason else { return nil }
        if !token.isEmpty && !failedRecoveryToken.isEmpty && failedRecoveryToken != token { return nil }
        return reason
    }

    /// 发现死进程搬家标记时触发一次恢复（应用开着时走 Hub 回调，无 Hub 时后台起一次 `pigeon data storage --json`，失败后退避 30–60 秒）
    static func triggerInterruptedMoveRecovery() {
        if let cb = onInterruptedMove {
            cb()
            return
        }
        let token = (activeStorageMove()?["token"] as? String) ?? ""
        recoveryLock.lock()
        if !token.isEmpty && token != bgLastMarkerToken {
            bgLastMarkerToken = token
            bgRecoveryFailCount = 0
            bgNextRecoveryAttempt = Date.distantPast
            failedRecoveryToken = ""
            failedRecoveryReason = nil
        }
        let shouldRun = !bgRecovering && Date() >= bgNextRecoveryAttempt
        if shouldRun {
            bgRecovering = true
        }
        recoveryLock.unlock()
        guard shouldRun else { return }
        DispatchQueue.global(qos: .userInitiated).async {
            var reason: String? = nil
            var stillInterrupted = false
            defer {
                recoveryLock.lock()
                bgRecovering = false
                if stillInterrupted {
                    bgRecoveryFailCount += 1
                    let delay: TimeInterval = bgRecoveryFailCount == 1 ? 30 : 60
                    bgNextRecoveryAttempt = Date().addingTimeInterval(delay)
                    failedRecoveryToken = token
                    failedRecoveryReason = reason ?? "无法自动恢复"
                } else {
                    bgRecoveryFailCount = 0
                    bgNextRecoveryAttempt = Date.distantPast
                    failedRecoveryToken = ""
                    failedRecoveryReason = nil
                }
                recoveryLock.unlock()
            }
            guard let node = Detector.which("node"),
                  let scripts = PluginScripts.locate() else {
                stillInterrupted = hasInterruptedStorageMove()
                return
            }
            var env = ProcessInfo.processInfo.environment
            env["HOME"] = Paths.home.path
            if let envHome = Paths.envValue("PIGEON_HOME") { env["PIGEON_HOME"] = envHome }
            let r = Runner.run(executable: node, arguments: [scripts.appendingPathComponent("pigeon.mjs").path, "data", "storage", "--json"],
                               stdin: nil, environment: env, cwd: Paths.home, timeout: 60)
            stillInterrupted = hasInterruptedStorageMove()
            if stillInterrupted,
               let obj = (try? JSONSerialization.jsonObject(with: r.stdout)) as? [String: Any],
               let im = obj["interruptedMove"] as? [String: Any],
               let why = im["reason"] as? String, !why.isEmpty {
                reason = why
            }
        }
    }

    /// 写数据目录前统一检查搬家标记：正在搬抛出 storageMoving；死标记触发恢复，若恢复已失败过则抛 storageRecoveryFailed 而非一直报“正在自动恢复”。
    static func checkStorageMoveForWrite() throws {
        guard let m = activeStorageMove() else { return }
        if (m["alive"] as? Bool) == true {
            let pid = (m["pid"] as? NSNumber)?.int32Value ?? 0
            throw DataDirError.storageMoving(pid: pid)
        }
        let token = (m["token"] as? String) ?? ""
        triggerInterruptedMoveRecovery()
        if let reason = recoveryFailureReason(forToken: token) {
            throw DataDirError.storageRecoveryFailed(reason: reason)
        }
        throw DataDirError.storageRecovering
    }

    /// 写数据目录前统一调用：检查搬家标记（活着拒绝，已死触发恢复且恢复完成前拒绝写入）与外接盘挂载，建好后补 .pigeon-data 标记。
    @discardableResult
    static func ensureDataDir(_ dir: URL = Paths.dataDir) throws -> URL {
        try checkStorageMoveForWrite()
        let normDir = normalizePath(dir.path)
        let normConfigured = normalizePath(Paths.dataDir.path)
        let target = normDir.lowercased() == normConfigured.lowercased()
            ? URL(fileURLWithPath: normDir, isDirectory: true)
            : followMovedDir(dir)
        if let vol = unmountedVolume(of: target) {
            throw DataDirError.volumeUnmounted(volume: vol, dir: target.path)
        }
        let fm = FileManager.default
        let existed = fm.fileExists(atPath: target.path)
        if !existed {
            try fm.createDirectory(at: target, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
            writeDataMarker(target)
            return target
        }
        if !hasDataMarker(target) {
            let normTarget = normalizePath(target.path)
            let normLower = normTarget.lowercased()
            let isDefault = normLower == normalizePath(defaultDataDir.path).lowercased()
                || normLower == normalizePath(activeDefaultDir.path).lowercased()
            let empty = ((try? fm.contentsOfDirectory(atPath: target.path)) ?? []).filter { !isIgnorableDataDirEntry($0, isDefault: isDefault) }.isEmpty
            if empty || isDefault || isLegacyDefaultDataDir(normTarget) {
                writeDataMarker(target)
            }
        }
        return target
    }

    private static func checkStoragePathRules(_ resolved: String, home resolvedHome: String, raw: String) -> StorageDirCheck? {
        let lower = resolved.lowercased()
        let homeLower = resolvedHome.lowercased()

        if forbiddenExactPaths.contains(lower) || forbiddenPrefixes.contains(where: { lower.hasPrefix($0) }) {
            return StorageDirCheck(ok: false, code: "forbidden", error: "不能把系统目录本身（\(resolved)）当成数据目录，请指定专门的子目录。")
        }
        if lower.hasPrefix("/volumes/") {
            let rest = lower.dropFirst("/volumes/".count)
            if !rest.isEmpty && !rest.contains("/") {
                return StorageDirCheck(ok: false, code: "forbidden", error: "不能直接把磁盘根目录（\(resolved)）当成数据目录，请在其下建专门的子目录。")
            }
        }
        if lower == homeLower || homeLower.hasPrefix(lower + "/") {
            return StorageDirCheck(ok: false, code: "forbidden", error: "不能把用户主目录（HOME）或其上级目录当成数据目录。")
        }
        if lower.hasPrefix(homeLower + "/") {
            let rel = String(lower.dropFirst(homeLower.count + 1))
            if !rel.contains("/"), forbiddenHomeDirs.contains(rel) {
                return StorageDirCheck(ok: false, code: "forbidden", error: "不能直接把 \(raw) 本身当成数据目录，请在其下建专门的子目录。")
            }
            for tree in forbiddenHomeTrees {
                if rel == tree || rel.hasPrefix(tree + "/") {
                    return StorageDirCheck(ok: false, code: "forbidden", error: "不能把 \(resolved) 当成数据目录（位于受保护的应用配置目录内）。")
                }
            }
        }
        return nil
    }

    /// 校验数据目录 / 临时目录路径。规则与 Node 端 `validateStorageDir` 完全一致。
    static func validateStorageDir(_ raw: String, home: URL = Paths.home, checkContents: Bool = false, kind: String = "dataDir") -> StorageDirCheck {
        let s = trimJSWhitespace(raw)
        if s.isEmpty { return StorageDirCheck(ok: true, empty: true) }
        if s.contains("\0") || s.contains("\n") || s.contains("\r") {
            return StorageDirCheck(ok: false, code: "invalid", error: "目录路径不能包含控制字符或换行。")
        }
        if s == "~" {
            return StorageDirCheck(ok: false, code: "forbidden", error: "不能把用户主目录（~）本身当成数据目录。")
        }
        if s.hasPrefix("~") && !s.hasPrefix("~/") {
            return StorageDirCheck(ok: false, code: "not_absolute", error: "目录必须写绝对路径（以 / 开头）或以 ~/ 开头，不支持 ~user/ 写法。")
        }
        if !s.hasPrefix("/") && !s.hasPrefix("~/") {
            return StorageDirCheck(ok: false, code: "not_absolute", error: "目录必须写绝对路径（以 / 开头）或以 ~/ 开头，不能用相对路径。")
        }
        let resolvedHome = normalizePath(home.path)
        let expanded = s.hasPrefix("~/") ? (resolvedHome as NSString).appendingPathComponent(String(s.dropFirst(2))) : s
        let resolved = normalizePath(expanded)

        if let err = checkStoragePathRules(resolved, home: resolvedHome, raw: s) { return err }

        let realTarget = resolveRealPrefix(resolved)
        if !realTarget.ok {
            return StorageDirCheck(ok: false, code: "invalid", error: realTarget.error)
        }
        let realHomeRes = resolveRealPrefix(resolvedHome)
        let realHome = realHomeRes.ok ? realHomeRes.path : resolvedHome
        if let err = checkStoragePathRules(realTarget.path, home: realHome, raw: s) { return err }

        if checkContents {
            if let vol = unmountedVolume(ofPath: resolved) ?? unmountedVolume(ofPath: realTarget.path) {
                return StorageDirCheck(ok: false, code: "volume_unmounted", error: DataDirError.volumeUnmounted(volume: vol, dir: resolved).localizedDescription)
            }
            let fm = FileManager.default
            var st = stat()
            if stat(resolved, &st) != 0 {
                if errno == ENOENT {
                    return StorageDirCheck(ok: true, empty: false, resolved: resolved)
                }
                let msg = String(cString: strerror(errno))
                return StorageDirCheck(ok: false, code: "io", error: "读不了这个目录：\(msg)")
            }
            if (st.st_mode & S_IFMT) != S_IFDIR {
                return StorageDirCheck(ok: false, code: "not_directory", error: "这个路径已存在且不是文件夹：\(resolved)")
            }
            guard let all = try? fm.contentsOfDirectory(atPath: resolved) else {
                return StorageDirCheck(ok: false, code: "io", error: "读不了目录里的内容：\(resolved)")
            }
            let names = all.filter { $0 != ".DS_Store" }
            if !names.isEmpty {
                if kind == "tmpDir" {
                    if !names.allSatisfy({ $0 == "agy-resume.command" }) {
                        return StorageDirCheck(ok: false, code: "not_empty", error: "临时目录里已有其他文件（\(resolved)），请换一个空目录或新目录。")
                    }
                } else {
                    let isDefault = resolved.lowercased() == normalizePath(defaultDataDir(home: home).path).lowercased()
                    let remaining = names.filter { !isIgnorableDataDirEntry($0, isDefault: isDefault) }
                    if !remaining.isEmpty {
                        let url = URL(fileURLWithPath: resolved, isDirectory: true)
                        if !hasDataMarker(url) {
                            // 默认目录（新的 ~/.config/pigeon，或者以前的 ~/.pigeon）没有标记时凭 journal.json / dispatch.json 认一次，补上标记
                            if isLegacyDefaultDataDir(resolved, home: home) {
                                writeDataMarker(url)
                            } else if isDefault && readMovedMarker(url) != nil {
                                // 默认目录之前搬走留了跳转标记，搬回默认目录时允许
                            } else {
                                return StorageDirCheck(ok: false, code: "not_empty", error: "目标目录不为空且缺少 Pigeon 标记文件（\(dataMarkerFile)）：\(resolved)，请选一个空目录或新目录。")
                            }
                        }
                    }
                }
            }
        }
        return StorageDirCheck(ok: true, empty: false, resolved: resolved)
    }

    /// 与 Node 的 path.resolve 一致，只整理路径成分。standardizedFileURL 会把 /private/tmp 改成 /tmp，
    /// 导致写进 MCP 配置的命令与本机入口不一致。不要为了匹配命令而信任任意符号链接。
    static func explicitHome(_ value: String) -> URL {
        let path = URL(fileURLWithPath: (value as NSString).expandingTildeInPath, isDirectory: true).path
        return URL(fileURLWithPath: normalizePath(path), isDirectory: true)
    }

    /// 入口脚本目录（pigeon-mcp、codex-hook.sh、dsh-mcp.patch.yml）与全局搬家标记固定留在默认入口目录（~/.config/pigeon 或 $XDG_CONFIG_HOME/pigeon；设了 PIGEON_HOME 时走 PIGEON_HOME），不随 storage.dataDir 搬走。
    static var entryDir: URL {
        if let custom = envValue("PIGEON_HOME") { return explicitHome(custom) }
        return activeDefaultDir
    }

    /// 按设置解析数据目录（不跟 `.pigeon-moved` 跳转，设置明确指向哪个目录就用哪个目录）
    static func resolveConfiguredDataDir(settings: [String: Any], home: URL = Paths.home) -> URL {
        let defURL = normalizePath(home.path) == normalizePath(Paths.home.path) ? activeDefaultDir : defaultDataDir(home: home)
        var base = URL(fileURLWithPath: normalizePath(defURL.path), isDirectory: true)
        if let storage = settings["storage"] as? [String: Any],
           let raw = storage["dataDir"] as? String {
            let check = validateStorageDir(raw, home: home)
            if check.ok && !check.resolved.isEmpty {
                base = URL(fileURLWithPath: check.resolved, isDirectory: true)
            }
        }
        return base
    }

    /// 默认 ~/.config/pigeon（设了 XDG_CONFIG_HOME 用 $XDG_CONFIG_HOME/pigeon）：任务记录、设备和对话的缓存、run 记录。优先 PIGEON_HOME 环境变量，其次经过校验的 storage.dataDir，最后默认目录。
    /// 若配置在未挂载的外接盘，原样返回该路径（不悄悄退回默认目录，避免数据分裂）。
    static var dataDir: URL {
        if let custom = envValue("PIGEON_HOME") { return explicitHome(custom) }
        return resolveConfiguredDataDir(settings: Settings.object(), home: home)
    }
    /// 临时文件目录：设置里经过校验的 storage.tmpDir，没设时在数据目录下的 tmp/
    static var tmpDir: URL {
        if let storage = Settings.object()["storage"] as? [String: Any],
           let raw = storage["tmpDir"] as? String {
            let check = validateStorageDir(raw, kind: "tmpDir")
            if check.ok && !check.resolved.isEmpty {
                return URL(fileURLWithPath: check.resolved, isDirectory: true).standardizedFileURL
            }
        }
        return dataDir.appendingPathComponent("tmp", isDirectory: true)
    }
    static var journalFile: URL { dataDir.appendingPathComponent("journal.json") }
    static var loftsFile: URL { dataDir.appendingPathComponent("lofts.json") }
    static var runsDir: URL { dataDir.appendingPathComponent("runs", isDirectory: true) }
    static var runningDir: URL { dataDir.appendingPathComponent("running", isDirectory: true) }
    /// 插件上次读到的 Antigravity 模型列表（pigeon models 写的）
    static var antigravityModelsFile: URL { dataDir.appendingPathComponent("models/antigravity.json") }

    static var codexHome: URL {
        if let custom = envValue("CODEX_HOME") {
            return URL(fileURLWithPath: (custom as NSString).expandingTildeInPath)
        }
        return home.appendingPathComponent(".codex")
    }

    static var codexModelsCache: URL { codexHome.appendingPathComponent("models_cache.json") }

    static func devIconURL() -> URL? {
        let url = packageDir.appendingPathComponent("Resources/AppIcon.icns")
        return FileManager.default.fileExists(atPath: url.path) ? url : nil
    }

    static func isDirectory(_ url: URL) -> Bool {
        var isDir: ObjCBool = false
        return FileManager.default.fileExists(atPath: url.path, isDirectory: &isDir) && isDir.boolValue
    }
}

extension Paths {
    /// 分派建议：网页推来的规则文字、额度、在线的设备，插件每一轮读它写进提示
    static var dispatchFile: URL { dataDir.appendingPathComponent("dispatch.json") }
}
