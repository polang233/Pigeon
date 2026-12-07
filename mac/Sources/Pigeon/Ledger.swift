import CryptoKit
import Foundation

/// 台账：应用自己改别的应用的文件时（现在只有 Codex 的 hooks.json）也记一笔，和插件的 plugin/scripts/lib/ledger.mjs 同一个格式：
/// `~/.pigeon/changes/<id>.json` 一笔，`<id>.before`、`<id>.after` 是改之前、改之后的原文。
/// 一笔一个文件，所以应用和命令行同时写不会互相盖掉。列出来、看对比、还原都在插件里做（`pigeon changes …`）。
enum Ledger {
    static var dir: URL { Paths.dataDir.appendingPathComponent("changes", isDirectory: true) }

    static func sha(_ d: Data?) -> String {
        guard let d else { return "" }
        return SHA256.hash(data: d).map { String(format: "%02x", $0) }.joined()
    }

    static func newID(_ now: Date = Date()) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyyMMdd-HHmmss"
        let r = (0..<3).map { _ in String(format: "%02x", UInt8.random(in: 0...255)) }.joined()
        return "\(f.string(from: now))-\(r)"
    }

    /// 改 file 并记一笔。先确认数据目录可用且台账目录可写，再调 write 改目标文件；内容没变就不记
    /// meta：agent、place、why、op、effect（add / remove）、kind（hooks）、value
    static func tracked(_ file: URL, meta: [String: Any], write: () -> Void) throws {
        let fm = FileManager.default
        let dataRoot = try Paths.ensureDataDir()
        let targetDir = dataRoot.appendingPathComponent("changes", isDirectory: true)
        try fm.createDirectory(at: targetDir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        // 先确认台账目录真的可写，写不进去就不动别人的配置文件
        let probe = targetDir.appendingPathComponent(".ledger-probe-\(getpid())-\(UUID().uuidString).tmp")
        try Data().write(to: probe, options: .atomic)
        try? fm.removeItem(at: probe)

        let real = file.resolvingSymlinksInPath()
        let before = try? Data(contentsOf: real)
        let mode = (try? fm.attributesOfItem(atPath: real.path))?[.posixPermissions] as? NSNumber
        write()
        let after = try? Data(contentsOf: real)
        if before == after { return }
        let id = newID()
        func put(_ d: Data?, _ ext: String) {
            guard let d else { return }
            let u = targetDir.appendingPathComponent("\(id).\(ext)")
            try? d.write(to: u, options: .atomic)
            try? fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: u.path)
        }
        put(before, "before")
        put(after, "after")
        let home = Paths.home.path
        let shown = file.path.hasPrefix(home + "/") ? "~" + file.path.dropFirst(home.count) : file.path
        var entry: [String: Any] = [
            "v": 1, "id": id, "at": Int(Date().timeIntervalSince1970 * 1000), "file": shown, "real": real.path, "by": "app",
            "before": ["exists": before != nil, "sha": sha(before), "size": before?.count ?? 0, "mode": mode ?? NSNull()] as [String: Any],
            "after": ["exists": after != nil, "sha": sha(after), "size": after?.count ?? 0] as [String: Any],
        ]
        for (k, v) in meta { entry[k] = v }
        if let data = try? JSONSerialization.data(withJSONObject: entry, options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]) {
            put(data, "json")
        }
    }
}
