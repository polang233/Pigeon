import Foundation

enum Paths {
    /// 源码里的 mac/ 目录（仅开发时有意义）
    static let packageDir: URL = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent()  // Pigeon
        .deletingLastPathComponent()  // Sources
        .deletingLastPathComponent()  // mac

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

    static let forbiddenHomeDirs: Set<String> = [
        "desktop", "documents", "downloads", "pictures", "movies", "music", "library", "applications", "public", "sites",
    ]
    static let forbiddenExactPaths: Set<String> = [
        "/", "/users", "/applications", "/library", "/system", "/volumes", "/private", "/etc", "/usr", "/bin", "/sbin",
        "/var", "/opt", "/tmp", "/private/tmp", "/private/var", "/private/etc",
    ]
    static let forbiddenPrefixes = ["/system/", "/bin/", "/sbin/", "/usr/"]
    static let pigeonMarkerFiles: Set<String> = [
        "journal.json", "lofts.json", "dispatch.json", "mcp-seen.json", "reads.jsonl", "pigeon-mcp", "codex-hook.sh",
    ]
    static let pigeonKnownEntries: Set<String> = pigeonMarkerFiles.union([
        "bodies", "answers", "trails", "runs", "running", "changes", "tmp", "models", "journal.json.lock",
    ])

    struct StorageDirCheck: Sendable, Equatable {
        var ok: Bool
        var empty = false
        var resolved = ""
        var code = ""
        var error = ""
    }

    /// 校验数据目录 / 临时目录路径。规则与 Node 端 `validateStorageDir` 完全一致。
    static func validateStorageDir(_ raw: String, home: URL = Paths.home, checkContents: Bool = false, kind: String = "dataDir") -> StorageDirCheck {
        let s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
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
        let resolvedHome = home.standardizedFileURL.path
        let expanded = s.hasPrefix("~/") ? (resolvedHome as NSString).appendingPathComponent(String(s.dropFirst(2))) : s
        let resolved = URL(fileURLWithPath: expanded).standardizedFileURL.path
        let lower = resolved.lowercased()
        let homeLower = resolvedHome.lowercased()

        if forbiddenExactPaths.contains(lower) || forbiddenPrefixes.contains(where: { lower.hasPrefix($0) }) {
            return StorageDirCheck(ok: false, code: "forbidden", error: "不能把系统目录本身（\(resolved)）当成数据目录，请指定专门的子目录。")
        }
        if lower == homeLower || homeLower.hasPrefix(lower + "/") {
            return StorageDirCheck(ok: false, code: "forbidden", error: "不能把用户主目录（HOME）或其上级目录当成数据目录。")
        }
        if lower.hasPrefix(homeLower + "/") {
            let rel = String(lower.dropFirst(homeLower.count + 1))
            if !rel.contains("/"), forbiddenHomeDirs.contains(rel) {
                return StorageDirCheck(ok: false, code: "forbidden", error: "不能直接把 \(s) 本身当成数据目录，请在其下建专门的子目录。")
            }
        }

        if checkContents {
            let fm = FileManager.default
            var isDir: ObjCBool = false
            if fm.fileExists(atPath: resolved, isDirectory: &isDir) {
                if !isDir.boolValue {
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
                        let hasMarker = names.contains { pigeonMarkerFiles.contains($0) }
                        let allOurs = names.allSatisfy { pigeonKnownEntries.contains($0) }
                        if !hasMarker && !allOurs {
                            return StorageDirCheck(ok: false, code: "not_empty", error: "目标目录不为空且里面没有 Pigeon 的文件（\(resolved)），请选一个空目录或新目录。")
                        }
                    }
                }
            }
        }
        return StorageDirCheck(ok: true, empty: false, resolved: resolved)
    }

    /// 入口脚本目录（pigeon-mcp、codex-hook.sh）固定留在 ~/.pigeon（测试里设了 PIGEON_HOME 时走 PIGEON_HOME），不随 storage.dataDir 搬走。
    static var entryDir: URL {
        if let custom = envValue("PIGEON_HOME") {
            return URL(fileURLWithPath: (custom as NSString).expandingTildeInPath, isDirectory: true).standardizedFileURL
        }
        return home.appendingPathComponent(".pigeon", isDirectory: true)
    }

    /// ~/.pigeon：任务记录、设备和对话的缓存、run 记录。优先 PIGEON_HOME 环境变量，其次经过校验的 storage.dataDir，默认 ~/.pigeon。
    static var dataDir: URL {
        if let custom = envValue("PIGEON_HOME") {
            return URL(fileURLWithPath: (custom as NSString).expandingTildeInPath, isDirectory: true).standardizedFileURL
        }
        if let storage = Settings.object()["storage"] as? [String: Any],
           let raw = storage["dataDir"] as? String {
            let check = validateStorageDir(raw)
            if check.ok && !check.resolved.isEmpty {
                return URL(fileURLWithPath: check.resolved, isDirectory: true).standardizedFileURL
            }
        }
        return home.appendingPathComponent(".pigeon", isDirectory: true)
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
