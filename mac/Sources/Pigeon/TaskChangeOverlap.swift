import Foundation

extension Hub {
    // changes.concurrent 由插件在同一 Git 工作树上登记。不要用频道、cwd 或回信时间猜并发关系。
    // 在响应副本上补交集，另一件任务即使已排到最近列表之外，也能核对它保留下来的记录。
    static func attachChangeOverlaps(to rows: inout [[String: Any]], notes: [[String: Any]]? = nil,
                                     runs: [[String: Any]]? = nil) {
        typealias Row = [String: Any]
        func sampled(_ row: Row) -> Row? {
            guard row["verification"] == nil, let c = row["changes"] as? Row,
                  let state = c["state"] as? String, state == "ok" || state == "partial" else { return nil }
            return c
        }
        // Swift 字符串相等会合并规范等价的 Unicode 写法，Git 路径按原始字节比较。
        func path(_ file: Row) -> Data? {
            guard let kind = file["kind"] as? String, ["added", "modified", "deleted"].contains(kind),
                  let name = file["path"] as? String, !name.isEmpty else { return nil }
            return Data(name.utf8)
        }
        func index(_ history: [Row], by key: String) -> [String: Row] {
            var entries: [String: Row] = [:]
            for row in history {
                if let id = row[key] as? String { entries[id] = row }
            }
            return entries
        }

        // 两个接口各自复用已经读到的完整记录。只有确有跨类型并发才补读另一侧。
        func loadNotes() -> [Row] {
            if let notes { return notes }
            // runs 回读不应因另一侧的异常记录（如管道或过大文件）阻塞。
            guard let data = readRegular(Paths.journalFile.path, limit: 16 * 1024 * 1024),
                  let journal = try? JSONSerialization.jsonObject(with: data) as? Row else { return [] }
            return journal["notes"] as? [Row] ?? []
        }
        var journal: [String: Row]?, metas: [String: Row]?
        var cache: [String: Set<Data>] = [:]
        var readsLeft = 100
        func peer(_ id: String) -> Row? {
            if isBand(id) {
                if journal == nil { journal = index(loadNotes(), by: "band") }
                return journal?[id]
            }
            guard isRunID(id) else { return nil }
            if let runs {
                if metas == nil { metas = index(runs, by: "id") }
                return metas?[id]
            }
            guard readsLeft > 0 else { return nil }
            readsLeft -= 1
            let dir = Paths.runsDir
            guard let attrs = try? FileManager.default.attributesOfItem(atPath: dir.path),
                  attrs[.type] as? FileAttributeType == .typeDirectory,
                  let data = readRegular(dir.appendingPathComponent("\(id).meta.json").path, limit: runTextMax),
                  let row = try? JSONSerialization.jsonObject(with: data) as? Row,
                  (row["id"] as? String ?? row["task_id"] as? String) == id else { return nil }
            return row
        }
        for i in rows.indices {
            guard let id = rows[i]["band"] as? String ?? rows[i]["id"] as? String,
                  isBand(id) || isRunID(id), var changes = sampled(rows[i]),
                  var files = changes["files"] as? [Row], !files.isEmpty,
                  let concurrent = changes["concurrent"] as? [String], !concurrent.isEmpty else { continue }
            var seen = Set<String>()
            let ids = concurrent.filter { $0 != id && seen.insert($0).inserted }
            for other in ids where cache[other] == nil {
                let list = peer(other).flatMap(sampled)?["files"] as? [Row] ?? []
                cache[other] = Set(list.compactMap(path))
            }
            for j in files.indices {
                guard let name = path(files[j]) else { continue }
                let matches = ids.filter { cache[$0]?.contains(name) == true }
                files[j]["overlap"] = matches.isEmpty ? nil : matches
            }
            changes["files"] = files
            rows[i]["changes"] = changes
        }
    }
}
