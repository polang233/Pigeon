import Foundation
import PigeonNotch

/// 应用启动时把旧默认目录 ~/.pigeon 迁到 ~/.config/pigeon（或 $XDG_CONFIG_HOME/pigeon）。
///
/// 迁移本身只有一份实现，在插件里：`pigeon data migrate-default`（plugin/scripts/lib/storage.mjs 的 autoMigrateDefaultDir，
/// 和换数据目录共用标记、日志、锁、回滚和被打断后的恢复，改别的应用的配置走台账）。应用这边只负责在启动时叫它一声，
/// 把它说的那句话原样写到标准错误里。
///
/// 迁没迁成，应用都不用记：`Paths.activeDefaultDir` 每次看磁盘决定用哪个目录（没迁成就照旧用 ~/.pigeon，
/// 以后哪条 pigeon 命令把它迁走了，应用下一次读写自己就跟过去）。
enum StorageMigration {
    private static func say(_ message: String) {
        guard !message.isEmpty else { return }
        FileHandle.standardError.write(Data((message + "\n").utf8))
    }

    /// 要不要起 node：旧目录里还有没迁走的东西，或者上次迁到一半留下了标记。别的情况（新用户、迁完了、设了 PIGEON_HOME）什么都不做
    static func needsRun() -> Bool {
        guard Paths.envValue("PIGEON_HOME") == nil else { return false }
        let legacy = Paths.legacyDefaultDir
        guard Paths.normalizePath(legacy.path).lowercased() != Paths.normalizePath(Paths.defaultDataDir.path).lowercased() else { return false }
        if Paths.legacyDirState(legacy).pending { return true }
        return FileManager.default.fileExists(atPath: legacy.appendingPathComponent(Paths.movingMarkerFile).path)
    }

    /// 返回这次的结果（"migrated"、"deferred"、"both_exist"、"skipped"；没起成是 "unavailable"），给测试看
    @discardableResult
    static func runOnLaunchIfNeeded(scriptsDir: URL? = nil) -> String {
        guard needsRun() else { return "skipped" }
        let names: [String: Any] = ["oldDir": tildePath(Paths.legacyDefaultDir.path), "newDir": tildePath(Paths.defaultDataDir.path)]
        guard let node = Detector.which("node"), let scripts = scriptsDir ?? PluginScripts.locate() else {
            say(tr("storage.migrate.noNode", names))
            return "unavailable"
        }
        var env = ProcessInfo.processInfo.environment
        env["HOME"] = Paths.home.path
        env["PIGEON_CHANGE_BY"] = "app"
        let r = Runner.run(executable: node,
                           arguments: [scripts.appendingPathComponent("pigeon.mjs").path, "data", "migrate-default", "--json"],
                           stdin: nil, environment: env, cwd: Paths.home, timeout: 120)
        guard r.status == 0, let obj = (try? JSONSerialization.jsonObject(with: r.stdout)) as? [String: Any] else {
            var info = names
            info["error"] = r.timedOut ? tr("storage.migrate.timedOut") : String(r.stderrText.trimmingCharacters(in: .whitespacesAndNewlines).suffix(300))
            say(tr("storage.migrate.failed", info))
            return "unavailable"
        }
        say(obj["message"] as? String ?? "")
        return obj["status"] as? String ?? "skipped"
    }

    private static func tildePath(_ path: String) -> String {
        let home = Paths.normalizePath(Paths.home.path)
        if path == home { return "~" }
        return path.hasPrefix(home + "/") ? "~" + path.dropFirst(home.count) : path
    }
}
