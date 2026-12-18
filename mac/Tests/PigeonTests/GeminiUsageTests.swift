import Foundation
import Testing
@testable import Pigeon

@Suite(.serialized)
struct GeminiUsageTests {
    private struct Fixture {
        let home = TestEnv.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        var file: URL { home.appendingPathComponent("usage.json") }
        var chats: URL { home.appendingPathComponent(".gemini/tmp/my-project/chats") }
        var log: URL { chats.appendingPathComponent("session-2026-12-01T00-00-abcd1234.jsonl") }
        var snapshot: URL { log.deletingPathExtension().appendingPathExtension("json") }
        func usage() -> Usage { Usage(file: file, home: home) }

        func message(_ id: String, date: Date = Date(), model: String = "gemini-2.5-pro") -> [String: Any] {
            ["id": id, "type": "gemini", "timestamp": date.ISO8601Format(.init(includingFractionalSeconds: true)),
             "model": model, "content": "PRIVATE_BODY", "thoughts": [["subject": "PRIVATE_THOUGHT"]],
             "tokens": ["input": 100, "cached": 40, "output": 12, "thoughts": 8, "tool": 5, "total": 125]]
        }

        func lines(_ rows: [[String: Any]]) -> Data {
            rows.reduce(into: Data()) { data, row in
                data.append(jsonBytes(row))
                data.append(10)
            }
        }

        func append(_ data: Data) throws {
            let handle = try FileHandle(forWritingTo: log)
            defer { try? handle.close() }
            try handle.seekToEnd()
            try handle.write(contentsOf: data)
        }
    }

    private let one = Usage.Tally(input: 65, output: 20, cacheRead: 40, messages: 1)

    @Test func absentOrUnrelatedFiles() throws {
        let f = Fixture()
        let fm = FileManager.default
        defer { try? fm.removeItem(at: f.home) }
        let usage = f.usage()
        #expect(usage.summary().agents.isEmpty)
        usage.saveIfNeeded()
        #expect(!fm.fileExists(atPath: f.home.path))

        try fm.createDirectory(at: f.chats, withIntermediateDirectories: true)
        let other = f.chats.appendingPathComponent("log.jsonl")
        try f.lines([f.message("not-a-session")]).write(to: other)
        try fm.createSymbolicLink(at: f.log, withDestinationURL: other)
        let nested = f.chats.appendingPathComponent("parent")
        try fm.createDirectory(at: nested, withIntermediateDirectories: true)
        try f.lines([f.message("child")]).write(to: nested.appendingPathComponent("session-nested.jsonl"))
        let agy = f.home.appendingPathComponent(".gemini/antigravity/chats")
        try fm.createDirectory(at: agy, withIntermediateDirectories: true)
        try f.lines([f.message("agy")]).write(to: agy.appendingPathComponent("session-test.jsonl"))
        #expect(f.usage().summary().agents.isEmpty)
    }

    @Test func appendRestartAndTruncate() throws {
        let f = Fixture()
        defer { try? FileManager.default.removeItem(at: f.home) }
        try FileManager.default.createDirectory(at: f.chats, withIntermediateDirectories: true)
        var pending = f.message("one")
        pending["tokens"] = NSNull()
        let first = f.message("one")
        let second = f.lines([f.message("two")])
        let header = ["sessionId": "test", "projectHash": "project"]
        let initial = f.lines([header, pending, first, ["$set": ["summary": "PRIVATE_SUMMARY"]], first])
        try (initial + second.prefix(20)).write(to: f.log)
        let usage = f.usage()
        #expect(usage.summary().agents["gemini"]?.today == one)
        usage.saveIfNeeded()
        let saved = try String(contentsOf: f.file, encoding: .utf8)
        #expect(!saved.contains("PRIVATE_"))
        #expect(!saved.contains("my-project"))
        try f.append(second.dropFirst(20) + f.lines([first, ["$rewindTo": "one"]]))
        #expect(usage.summary().agents["gemini"]?.week == one) // 同一分钟限频
        let resumed = f.usage()
        resumed.saveIfNeeded() // 无 hook 时定时保存也会发现新增用量
        #expect(resumed.summary().agents["gemini"]?.week == one + one)
        try f.lines([header, first, f.message("three")]).write(to: f.log)
        #expect(f.usage().summary().agents["gemini"]?.week == one + one + one)
    }

    @Test func snapshotRewriteAndMigration() throws {
        let f = Fixture()
        defer { try? FileManager.default.removeItem(at: f.home) }
        try FileManager.default.createDirectory(at: f.chats, withIntermediateDirectories: true)
        try Data(#"{"days":{},"models":{"codex":"gpt-test"},"files":{}}"#.utf8).write(to: f.file)
        let latest = f.message("latest")
        let earlier = f.message("earlier", date: Calendar.current.date(byAdding: .day, value: -1, to: Date())!, model: "old")
        try jsonBytes(["sessionId": "test", "messages": [latest]]).write(to: f.snapshot)
        let usage = f.usage()
        #expect(usage.summary().agents["codex"]?.model == "gpt-test")
        #expect(usage.summary().agents["gemini"]?.week == one)
        usage.saveIfNeeded()
        try jsonBytes(["sessionId": "test", "messages": [latest, earlier, ["type": "user"]]]).write(to: f.snapshot)
        let rewritten = f.usage()
        #expect(rewritten.summary().agents["gemini"]?.week == one + one)
        rewritten.saveIfNeeded()
        try f.lines([["sessionId": "test", "projectHash": "project"], latest, earlier]).write(to: f.log)
        let agents = f.usage().summary().agents
        #expect(agents["gemini"]?.today == one)
        #expect(agents["gemini"]?.week == one + one)
        #expect(agents["gemini"]?.model == "gemini-2.5-pro")
        #expect(agents["antigravity"] == nil)
    }

    @Test func invalidAndStaleMessages() throws {
        let f = Fixture()
        defer { try? FileManager.default.removeItem(at: f.home) }
        try FileManager.default.createDirectory(at: f.chats, withIntermediateDirectories: true)
        let bad: [[String: Any]] = [
            ["tokens": ["total": 100]], ["tokens": ["input": 3, "cached": 4, "output": 0]],
            ["tokens": ["input": -1, "cached": 0, "output": 1]], ["tokens": ["input": 0, "cached": 0, "output": 0]],
            ["timestamp": "bad"], ["type": "user"], ["id": ""], ["tokens": NSNull()]
        ]
        let rows = bad.enumerated().map { index, fields in f.message("bad-\(index)").merging(fields) { _, value in value } }
        let stale = f.message("old", date: Date().addingTimeInterval(-8 * 86400))
        try (Data("broken\n".utf8) + f.lines(rows + [stale])).write(to: f.log)
        #expect(f.usage().summary().agents.isEmpty)
    }

    @Test func sandboxAndUnchangedTail() throws {
        let f = Fixture()
        let fm = FileManager.default
        defer { try? fm.removeItem(at: f.home) }
        let sandbox = f.home.appendingPathComponent(".cache/.gemini/tmp/another/chats")
        try fm.createDirectory(at: sandbox, withIntermediateDirectories: true)
        try fm.createDirectory(at: f.chats, withIntermediateDirectories: true)
        let shared = f.message("copied")
        var extra = f.message("sandbox")
        extra["tokens"] = ["input": 10, "cached": 10, "output": 2]
        try f.lines([shared, extra]).write(to: sandbox.appendingPathComponent("session-test.jsonl"))
        try (f.lines([shared]) + Data("{".utf8)).write(to: f.log)
        let usage = f.usage()
        #expect(usage.summary().agents["gemini"]?.week == one + Usage.Tally(output: 2, cacheRead: 10, messages: 1))
        usage.saveIfNeeded()
        struct Saved: Decodable { let gemini: GeminiUsage }
        var scanner = try JSONDecoder().decode(Saved.self, from: Data(contentsOf: f.file)).gemini
        let roots = GeminiUsage.roots(in: f.home)
        #expect(scanner.scan(roots: roots, now: Date()) == nil)
        try f.append(Data("}\n".utf8) + f.lines([f.message("new")]))
        let batch = scanner.scan(roots: roots, now: Date())
        #expect(batch?.entries.map(\.1) == [one])
    }
}
