import Foundation
import Testing
@testable import Pigeon

private func note(_ band: String = "b-1234567890", total: Any = 120, date: Date = Date()) -> [String: Any] {
    let ms = Int(date.timeIntervalSince1970 * 1000)
    return ["band": band, "state": "home", "via": "queue", "kind": "new",
            "created": ms - 1000, "ended": ms, "updated": Int(Date().timeIntervalSince1970 * 1000),
            "to": ["agent": "antigravity", "loft": "local"], "from": ["loft": "local"],
            "model": "claude-test", "track": ["machine": Paths.localHostname(), "method": "agycli",
                                              "agyTotalTokens": total, "diagnostic": "PRIVATE"]]
}

private func write(_ notes: [[String: Any]], to file: URL) throws {
    try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
    try jsonBytes(["version": 1, "notes": notes]).write(to: file, options: .atomic)
}

@Suite(.serialized)
struct AntigravityUsageTests {
    @Test func replayAndRestart() throws {
        let home = TestEnv.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: home) }
        let file = home.appendingPathComponent("usage.json"), journal = home.appendingPathComponent("journal.json")
        func open() -> Usage { Usage(file: file, home: home, journal: { journal }) }
        let yesterday = Calendar.current.date(byAdding: .day, value: -1, to: Date())!
        var prior = note("b-0000000001", total: 7, date: yesterday)
        prior["kind"] = "send"
        let current = note()
        try write([prior], to: journal)
        let onlyYesterday = try #require(open().summary().agents["antigravity"])
        #expect(onlyYesterday.today == nil && onlyYesterday.week.totalTokens == 7)
        try write([prior, current, current], to: journal)
        try Data(#"{"days":{},"models":{"codex":"gpt-test"},"files":{}}"#.utf8).write(to: file)
        let first = open()
        let calls = Box(0)
        first.onNewReceipts = { calls.mutate { $0 += 1 } }
        let summary = first.summary()
        #expect(summary.agents["antigravity"]?.today == Usage.Tally(messages: 1, totalTokens: 120))
        #expect(summary.agents["antigravity"]?.week == Usage.Tally(messages: 2, totalTokens: 127))
        #expect(summary.agents["gemini"] == nil && summary.agents["claude"] == nil)
        let body = try JSONEncoder().encode(summary)
        let agents = try #require(json(body)["agents"] as? [String: [String: Any]])
        #expect(agents["antigravity"]?["today"] as? [String: Int] == ["totalTokens": 120, "messages": 1])
        #expect(agents["codex"]?["model"] as? String == "gpt-test")
        #expect(!String(decoding: body, as: UTF8.self).contains("b-1234567890"))
        try write([prior], to: journal)
        first.saveIfNeeded()
        #expect(calls.value == 1)
        let saved = try String(contentsOf: file, encoding: .utf8)
        #expect(!saved.contains("PRIVATE") && !saved.contains("claude-test"))
        // 任务列表回退、换顺序、同一个编号带不同数字回来，也不改已计入的量。
        try write([note(total: 1000), prior], to: journal)
        let restarted = open()
        #expect(restarted.summary() == summary)
        try write([prior, current, note("b-0000000002", total: 8)], to: journal)
        restarted.saveIfNeeded()
        #expect(open().summary().agents["antigravity"]?.week == Usage.Tally(messages: 3, totalTokens: 135))
    }

    @Test func rejectsUntrustedOrStaleData() throws {
        let home = TestEnv.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: home) }
        let file = home.appendingPathComponent("journal.json")
        let now = Date()
        let bad: [Any] = [false, true, 0, -1, "100", NSNull(), 1.5, 4294967296]
        var rows = bad.map { note(total: $0) }
        rows += [note(date: now.addingTimeInterval(-8 * 86400)), note(date: now.addingTimeInterval(60))]
        let invalid: [[String: Any]] = [
            ["state": "lost"], ["via": "relay"], ["kind": "run"], ["band": "b-a"],
            ["from": ["loft": "remote"]], ["to": ["loft": "remote", "agent": "antigravity"]],
            ["to": ["loft": "local", "agent": "gemini"]], ["ended": true], ["ended": NSNull()],
            ["created": Int(now.timeIntervalSince1970 * 1000) + 1000],
        ]
        rows += invalid.map { note(date: now).merging($0) { _, b in b } }
        for change in [["machine": ""], ["machine": "remote"], ["method": "agy"], ["method": "gemini"]] {
            var n = note(date: now)
            let track = try #require(n["track"] as? [String: Any])
            n["track"] = track.merging(change) { _, b in b }
            rows.append(n)
        }
        var old = note(date: now)
        old["track"] = ["method": "agycli", "machine": Paths.localHostname()]
        old["usage"] = ["total_tokens": 88]
        try write(rows + [old], to: file)
        var scanner = AntigravityUsage()
        #expect(scanner.scan(file, now: now.addingTimeInterval(0.5)).isEmpty)
        let other = home.appendingPathComponent("other.json")
        try write([note()], to: other)
        let link = home.appendingPathComponent("symlink.json")
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: other)
        #expect(scanner.scan(link, now: Date()).isEmpty)
        #expect(scanner.scan(other, now: Date()).count == 1)
        #expect(scanner.scan(other, now: Date()).isEmpty)
    }
}

// 这个用例会启动 Hub，使用进程共用的设置、任务记录和用量文件。
extension HubHTTPTests {
    @Test func usageAPIAndEvents() async throws {
        let home = TestEnv.root
        let chats = home.appendingPathComponent(".gemini/tmp/agy-test/chats")
        let book = Paths.settingsFile.deletingLastPathComponent().appendingPathComponent("usage.json")
        defer { try? FileManager.default.removeItem(at: chats); try? FileManager.default.removeItem(at: book) }
        try FileManager.default.createDirectory(at: chats, withIntermediateDirectories: true)
        let msg: [String: Any] = ["type": "gemini", "id": "one", "timestamp": Date().ISO8601Format(),
                                  "tokens": ["input": 3, "output": 2, "cached": 1]]
        try (jsonBytes(msg) + Data([10])).write(to: chats.appendingPathComponent("session-test.jsonl"))
        let hub = try await startHub(), client = Client(port: hub.port)
        defer { hub.stop(); client.session.invalidateAndCancel() }
        let url = URL(string: "http://127.0.0.1:\(hub.port)/events")!
        let (stream, _) = try await client.session.bytes(for: URLRequest(url: url, timeoutInterval: 8))
        var events = stream.lines.makeAsyncIterator()
        func next(_ type: String) async throws -> [String: Any] {
            while let line = try await events.next() {
                guard line.hasPrefix("data: ") else { continue }
                let obj = json(Data(line.dropFirst(6).utf8))
                if obj["type"] as? String == type { return obj }
            }
            throw URLError(.badServerResponse)
        }
        _ = try await next("detect")
        let initial = try await client.get("/api/usage")
        #expect(initial.0 == 200)
        let gemini = try await next("usage")
        let first = try #require(gemini["usage"] as? [String: Any])
        #expect((first["agents"] as? [String: Any])?.keys.sorted() == ["gemini"])
        var event = note()
        event["hook_event_name"] = "PigeonNote"
        event.removeValue(forKey: "track")
        try write([note()], to: Paths.journalFile)
        for _ in 0..<2 { _ = try await client.post("/ev", event) }
        let updated = try await next("usage")
        let usage = try #require(updated["usage"] as? [String: Any])
        let agents = try #require(usage["agents"] as? [String: [String: Any]])
        #expect(agents.keys.sorted() == ["antigravity", "gemini"])
        #expect(agents["antigravity"]?["week"] as? [String: Int] == ["totalTokens": 120, "messages": 1])
        let get = try await client.get("/api/usage")
        #expect(NSDictionary(dictionary: json(get.1)).isEqual(to: usage))
        #expect(!String(decoding: get.1, as: UTF8.self).contains("PRIVATE"))
    }
}
