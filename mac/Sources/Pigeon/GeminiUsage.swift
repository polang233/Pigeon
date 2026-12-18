import Foundation

/// Gemini CLI 的 chatRecordingService：旧版重写 messages 快照，新版追加消息，
/// 补 token、更新工具状态或从 JSON 迁移到 JSONL 时会再次写入同一个消息 id。
struct GeminiUsage: Codable {
    private struct Cursor: Codable {
        let modified: Date
        let size: Int
        var offset: Int
        var more = false
        var skippingLine = false
    }

    private var files: [String: Cursor] = [:]
    private var seen: [String: Date] = [:]
    private var latestModelAt: Date?
    private var windowStart: Date?

    struct Batch {
        var entries: [(Date, Usage.Tally)] = []
        var model: String?
    }

    private struct Message: Decodable {
        let id, type, timestamp: String
        let model: String?
        let tokens: Tokens

        struct Tokens: Decodable {
            let input, output, cached: UInt32
            let thoughts, tool: UInt32?
        }
    }

    private struct Snapshot: Decodable {
        // 用户消息、缺 token 和格式不符的单条记录都不影响其他消息。
        struct Row: Decodable {
            let message: Message?
            init(from decoder: Decoder) { message = try? Message(from: decoder) }
        }
        let messages: [Row]
    }

    private mutating func accept(_ message: Message, since start: Date, now: Date, batch: inout Batch) {
        guard message.type == "gemini", !message.id.isEmpty, message.id.utf8.count <= 128,
              seen[message.id] == nil else { return }
        let t = message.tokens
        guard t.cached <= t.input,
              let date = (try? Date(message.timestamp, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true)))
                ?? (try? Date(message.timestamp, strategy: .iso8601)),
              date >= start, date <= now else { return }

        // prompt 已含缓存；工具结果是额外输入，思考是额外输出。total 不再另加。
        let tally = Usage.Tally(input: Int(t.input - t.cached) + Int(t.tool ?? 0),
                                output: Int(t.output) + Int(t.thoughts ?? 0),
                                cacheRead: Int(t.cached), messages: 1)
        guard tally.input + tally.output + tally.cacheRead > 0 else { return }
        seen[message.id] = date
        batch.entries.append((date, tally))
        if date >= (latestModelAt ?? .distantPast), let model = message.model,
           !model.isEmpty, model.utf8.count <= 256 {
            latestModelAt = date
            batch.model = model
        }
    }

    private static func directory(_ url: URL) -> Bool {
        (try? FileManager.default.attributesOfItem(atPath: url.path)[.type] as? FileAttributeType) == .typeDirectory
    }

    static func roots(in home: URL) -> [URL] {
        // 普通安装和 macOS sandbox-exec 的运行时目录。逐级排除符号链接。
        let cache = home.appendingPathComponent(".cache")
        return [home, cache].compactMap { base in
            let gemini = base.appendingPathComponent(".gemini")
            let tmp = gemini.appendingPathComponent("tmp")
            guard (base == home || directory(base)), directory(gemini), directory(tmp) else { return nil }
            return tmp
        }
    }

    private struct Session {
        let url: URL
        let key: String
        let modified: Date
        let size: Int
    }

    private func pendingSessions(in roots: [URL], since start: Date) -> [Session] {
        let fm = FileManager.default
        var result: [Session] = []
        for root in roots {
            let projects = (try? fm.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)) ?? []
            for project in projects where Self.directory(project) {
                let chats = project.appendingPathComponent("chats")
                guard Self.directory(chats),
                      let urls = try? fm.contentsOfDirectory(at: chats, includingPropertiesForKeys: nil) else { continue }
                for url in urls where url.lastPathComponent.hasPrefix("session-") {
                    guard url.pathExtension == "jsonl" || url.pathExtension == "json",
                          let attrs = try? fm.attributesOfItem(atPath: url.path),
                          attrs[.type] as? FileAttributeType == .typeRegular,
                          let modified = attrs[.modificationDate] as? Date, modified >= start,
                          let size = attrs[.size] as? Int, size > 0,
                          let device = attrs[.systemNumber] as? NSNumber,
                          let inode = attrs[.systemFileNumber] as? NSNumber else { continue }
                    // 原子替换会换 inode；游标不需要保存项目名和路径。
                    let key = "\(device):\(inode)"
                    if let old = files[key], old.modified == modified, old.size == size, !old.more { continue }
                    result.append(Session(url: url, key: key, modified: modified, size: size))
                }
            }
        }
        return result.sorted { $0.modified > $1.modified }
    }

    /// 和摘要使用相同的本地七天窗口。每轮优先读最近的文件，最多 64 个、共 16 MiB。
    /// 返回 nil 表示无须写回游标。回退或删除对话不会退回已消耗的 token。
    mutating func scan(roots: [URL], now: Date) -> Batch? {
        let calendar = Calendar.current
        guard let start = calendar.date(byAdding: .day, value: -6, to: calendar.startOfDay(for: now)) else { return nil }
        var changed = false
        if windowStart != start {
            let count = files.count + seen.count
            files = files.filter { $0.value.modified >= start }
            seen = seen.filter { $0.value >= start }
            changed = count != files.count + seen.count
            windowStart = start
        }

        var batch = Batch()
        let limit = 16 * 1024 * 1024
        var budget = limit, remaining = 64
        let decoder = JSONDecoder()
        for session in pendingSessions(in: roots, since: start) {
            guard budget > 0, remaining > 0 else { break }
            let lines = session.url.pathExtension == "jsonl"
            var cursor = Cursor(modified: session.modified, size: session.size, offset: 0)
            if lines, let old = files[session.key],
               session.size > old.size || (session.size == old.size && session.modified == old.modified) {
                cursor.offset = old.offset
                cursor.skippingLine = old.skippingLine
            }
            let count = min(limit, session.size - cursor.offset)
            guard lines || session.size <= limit else { continue }
            guard count <= budget else { continue }
            remaining -= 1
            guard let file = try? FileHandle(forReadingFrom: session.url) else { continue }
            defer { try? file.close() }
            guard (try? file.seek(toOffset: UInt64(cursor.offset))) != nil,
                  let data = try? file.read(upToCount: count), data.count == count else { continue }
            budget -= count
            if lines {
                cursor.more = cursor.offset + count < session.size
                // 保留未写完的行。单行超过整轮预算时跳过它，避免一直卡在原地。
                var index = data.startIndex
                while let end = data[index...].firstIndex(of: 0x0A) {
                    if index < end, !cursor.skippingLine,
                       let message = try? decoder.decode(Message.self, from: data[index..<end]) {
                        accept(message, since: start, now: now, batch: &batch)
                    }
                    cursor.skippingLine = false
                    index = end + 1
                }
                if index == 0 && count == limit {
                    cursor.skippingLine = true
                    index = count
                }
                cursor.offset += index
            } else {
                if let snapshot = try? decoder.decode(Snapshot.self, from: data) {
                    for row in snapshot.messages {
                        if let message = row.message { accept(message, since: start, now: now, batch: &batch) }
                    }
                }
                cursor.offset = count
            }
            files[session.key] = cursor
            changed = true
        }
        return changed ? batch : nil
    }
}
