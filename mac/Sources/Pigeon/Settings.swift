import Foundation

/// 设置文件读写和 Codex 模型列表。设置按收到的原文保存，只要求顶层是 JSON 对象。
///
/// 读过的设置留在内存里：文件的修改时间、大小、inode 都没变就不再读盘、不再解析。
/// 主线程（菜单、刘海）和服务的队列都会读，所以用一把锁护着，不绑在哪个队列上。
enum Settings {
    enum SaveError: Error { case notObject, io(Error) }

    /// 文件的“指纹”：别处（命令行、手改）写了文件，这几样至少变一样
    private struct Stamp: Equatable {
        var modified: Date?
        var size: Int
        var inode: Int
    }

    private struct Cache {
        var stamp: Stamp?
        var data: Data
        var object: [String: Any]
        /// 文件在、有内容，但不是 JSON 对象（手改坏了、写到一半）。下次存之前先把它另存一份
        var broken = false
    }

    // 条件写入需要把比较与保存放在同一个临界区，current 和 save 也会获取这把锁。
    private static let lock = NSRecursiveLock()
    nonisolated(unsafe) private static var cache: Cache?

    private static func stamp() -> Stamp? {
        guard let a = try? FileManager.default.attributesOfItem(atPath: Paths.settingsFile.path) else { return nil }
        return Stamp(modified: a[.modificationDate] as? Date, size: (a[.size] as? NSNumber)?.intValue ?? -1,
                     inode: (a[.systemFileNumber] as? NSNumber)?.intValue ?? -1)
    }

    /// 读盘（或拿内存里的）。文件不存在或坏了时是 `{}`
    private static func current() -> Cache {
        lock.lock()
        defer { lock.unlock() }
        let now = stamp()
        if let c = cache, c.stamp == now { return c }
        var c = Cache(stamp: now, data: Data("{}".utf8), object: [:])
        if now != nil, let data = try? Data(contentsOf: Paths.settingsFile) {
            if let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
                c.data = data
                c.object = obj
            } else if !String(decoding: data, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                c.broken = true
            }
        }
        cache = c
        return c
    }

    static func load() -> Data { current().data }

    /// 仅写入用户刚预览的状态。配置在预览之后被改过或无法解析时，调用方必须重新预览。
    static func save(_ body: Data, ifUnchanged original: Data) throws(SaveError) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        let value = current()
        guard !value.broken, value.data == original else { return false }
        try save(body)
        return true
    }

    static func save(_ body: Data) throws(SaveError) {
        guard let obj = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any] else { throw .notObject }
        let url = Paths.settingsFile
        if current().broken { backupBroken(url) }
        do {
            try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            lock.lock()
            defer { lock.unlock() }
            try body.write(to: url, options: .atomic)
            // 刚写的就是最新的，不用再读一次
            cache = Cache(stamp: stamp(), data: body, object: obj)
        } catch {
            throw .io(error)
        }
    }

    /// 坏了的设置文件在被新内容盖掉之前另存成 settings.json.bad-<时间>，原来写的东西还能找回来
    static func backupBroken(_ url: URL) {
        let f = DateFormatter()
        f.dateFormat = "yyyyMMdd-HHmmss"
        f.locale = Locale(identifier: "en_US_POSIX")
        let bak = url.deletingLastPathComponent().appendingPathComponent(url.lastPathComponent + ".bad-" + f.string(from: Date()))
        if (try? FileManager.default.copyItem(at: url, to: bak)) != nil {
            FileHandle.standardError.write(Data("设置文件不是有效的 JSON，改写前另存为 \(bak.lastPathComponent)\n".utf8))
        }
    }

    /// 读成字典；文件不存在或坏了时是空字典
    static func object() -> [String: Any] { current().object }

    /// 改一处字段再存回去，其余字段（包括不认识的）原样保留。返回存下的内容。
    @discardableResult
    static func update(_ change: (inout [String: Any]) -> Void) throws(SaveError) -> Data {
        lock.lock()
        defer { lock.unlock() }
        var root = object()
        change(&root)
        let data: Data
        do {
            data = try JSONSerialization.data(withJSONObject: root, options: [.sortedKeys, .withoutEscapingSlashes])
        } catch {
            throw .io(error)
        }
        try save(data)
        return data
    }

    /// 把 patch 合并进 base：对象逐层合并，值为 null 删掉这一项，其余（含数组）整个换
    static func merge(_ base: inout [String: Any], patch: [String: Any]) {
        for (key, value) in patch {
            if value is NSNull {
                base[key] = nil
            } else if let sub = value as? [String: Any] {
                var inner = base[key] as? [String: Any] ?? [:]
                merge(&inner, patch: sub)
                base[key] = inner
            } else {
                base[key] = value
            }
        }
    }

    /// 用刘海还是菜单栏图标（`perch.notch`）。没写过时沿用以前的 `perch.enabled`，都没有就是开
    static func notchEnabled() -> Bool {
        let perch = object()["perch"] as? [String: Any]
        return (perch?["notch"] as? Bool) ?? (perch?["enabled"] as? Bool) ?? true
    }

    /// 刘海长什么样：灯效 `perch.light`（bars、aurora、pixel、off）、什么时候亮 `perch.lightWhen`（always、active）、
    /// 两侧 `perch.ears`（full、urgent、off）、外形 `perch.shape`（auto、notch、island）。没写过或写错的用默认
    /// 展开宽度 `perch.expandedWidth`（compact、standard）
    typealias NotchLook = (light: String, lightWhen: String, ears: String, shape: String, expandedWidth: String)

    static func notchLook() -> NotchLook {
        let perch = object()["perch"] as? [String: Any] ?? [:]
        func text(_ k: String) -> String { perch[k] as? String ?? "" }
        return (text("light"), text("lightWhen"), text("ears"), text("shape"), text("expandedWidth"))
    }

    static func notchBars() -> Any? {
        (object()["perch"] as? [String: Any])?["bars"]
    }

    /// 全局快捷键开关（`perch.hotkey`）。没写过时默认开启
    static func hotkeyEnabled() -> Bool {
        let perch = object()["perch"] as? [String: Any]
        return (perch?["hotkey"] as? Bool) ?? true
    }

    /// 全局快捷键组合（`perch.hotkeySpec`）。默认 `opt+space`
    static func hotkeySpec() -> HotKeySpec {
        let raw = (object()["perch"] as? [String: Any])?["hotkeySpec"] as? String ?? ""
        return HotKeySpec.parse(raw) ?? .defaultSpec
    }

    struct CodexModel: Encodable {
        var slug: String
        var name: String
        var efforts: [String]
    }

    /// 读 ~/.codex/models_cache.json（`{"models":[{slug, display_name, supported_reasoning_levels:[{effort}]}]}`），保持原顺序。
    static func codexModels() -> [CodexModel] {
        guard let data = try? Data(contentsOf: Paths.codexModelsCache),
              let root = try? JSONSerialization.jsonObject(with: data) else { return [] }
        let list = (root as? [String: Any])?["models"] as? [Any] ?? root as? [Any] ?? []
        return list.compactMap { item in
            guard let m = item as? [String: Any], let slug = m["slug"] as? String, !slug.isEmpty,
                  (m["visibility"] as? String) != "hide" else { return nil }
            let name = (m["display_name"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? slug
            let levels = m["supported_reasoning_levels"] as? [Any] ?? []
            let efforts = levels.compactMap { ($0 as? [String: Any])?["effort"] as? String ?? $0 as? String }
            return CodexModel(slug: slug, name: name, efforts: efforts)
        }
    }
}
