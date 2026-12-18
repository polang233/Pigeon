import Foundation

/// 只读插件原子替换的 journal.json。共享目录里的其他机器也会把自己的 loft 写成 local。
struct AntigravityUsage {
    struct Receipt {
        let band: String
        let ended: Date
        let total: Int
    }

    private struct Revision: Equatable {
        let file: URL
        let inode: UInt64
        let size: Int
        let modified: Date
    }
    private var last: Revision?

    mutating func scan(_ file: URL, now reference: Date? = nil) -> [Receipt] {
        let limit = 16 * 1024 * 1024
        guard let attrs = try? FileManager.default.attributesOfItem(atPath: file.path),
              attrs[.type] as? FileAttributeType == .typeRegular,
              let inode = attrs[.systemFileNumber] as? UInt64, let modified = attrs[.modificationDate] as? Date,
              let size = attrs[.size] as? Int, size > 0, size <= limit else { return [] }
        let revision = Revision(file: file, inode: inode, size: size, modified: modified)
        guard revision != last, let handle = try? FileHandle(forReadingFrom: file) else { return [] }
        defer { try? handle.close() }
        guard let data = try? handle.read(upToCount: size + 1), data.count == size else { return [] }
        last = revision
        guard data.range(of: Data(#""agyTotalTokens""#.utf8)) != nil else { return [] }
        // 取完快照再看时间，避免并发写入的回执被当成未来记录并缓存到下一次改写。
        let now = reference ?? Date()
        let calendar = Calendar.current
        guard let start = calendar.date(byAdding: .day, value: -6, to: calendar.startOfDay(for: now)),
              let journal = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              Self.integer(journal["version"]) == 1, let notes = journal["notes"] as? [Any] else { return [] }
        let host = Paths.localHostname()
        return notes.compactMap { row in
            guard let note = row as? [String: Any], let track = note["track"] as? [String: Any],
                  let total = Self.integer(track["agyTotalTokens"]), total > 0, total <= UInt32.max,
                  track["method"] as? String == "agycli", !host.isEmpty, track["machine"] as? String == host,
                  let band = note["band"] as? String, Hub.isBand(band),
                  let kind = note["kind"] as? String, kind == "new" || kind == "send",
                  note["via"] as? String == "queue", note["state"] as? String == "home",
                  (note["from"] as? [String: Any])?["loft"] as? String == "local",
                  let to = note["to"] as? [String: Any], to["loft"] as? String == "local",
                  to["agent"] as? String == "antigravity",
                  let created = Self.integer(note["created"]), let ended = Self.integer(note["ended"]),
                  created > 0, created <= ended else { return nil }
            // 后续验收或取回会改 updated，永远按原始结束时间归日。
            let date = Date(timeIntervalSince1970: Double(ended) / 1000)
            guard date >= start, date <= now else { return nil }
            return Receipt(band: band, ended: date, total: total)
        }
    }

    private static func integer(_ value: Any?) -> Int? {
        guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() else { return nil }
        return number as? Int
    }
}
