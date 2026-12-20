import Foundation
import Testing
@testable import Pigeon

extension HubHTTPTests {
    @Test func queueSafetyRestartAndReplay() async throws {
        func round(previous: String?) async throws -> String {
            let hub = try await startHub()
            defer { hub.stop() }
            let c = Client(port: hub.port)
            let request = Task { try await c.post("/api/ask", ["band": "b-same", "text": "待核对"]) }
            defer { request.cancel() }
            try #require(try await c.waitUntil { try await queueItems(c).count == 1 })
            let id = try #require(try await queueItems(c).first?["id"] as? String)
            if let previous {
                try #require(id != previous)
                for stale in [previous, "q1"] {
                    #expect(try await c.post("/api/queue/\(stale)", ["action": "release"]).0 == 404)
                }
            }
            async let first = c.post("/api/queue/\(id)", ["action": "release_masked"]).0
            async let second = c.post("/api/queue/\(id)", ["action": "release_masked"]).0
            let codes = try await [first, second]
            #expect(codes.sorted() == [200, 404])
            #expect(json(try await request.value.1)["action"] as? String == "release_masked")
            return id
        }
        let initial = try await round(previous: nil)
        _ = try await round(previous: initial)
    }

    @Test func queueSafetyStaleAutoRelay() async throws {
        let hub = try await startHub()
        defer { hub.stop() }
        let before = (Settings.object()["post"] as? [String: Any])?["askRelay"] as? Bool
        hub.autoRelay(id: "gone")
        hub.queue.sync {}
        hub.queue.sync {}
        #expect(((Settings.object()["post"] as? [String: Any])?["askRelay"] as? Bool) == before)
    }
}

extension HubHTTPTests {
    @Test func queueSafetyConflict() async throws {
        let hub = try await startHub()
        defer { hub.stop() }
        let c = Client(port: hub.port)
        let original: [String: Any] = ["band": "b-1", "kind": "relay", "text": "é", "send_id": "send-1",
                                       "to": ["agent": "codex"], "timeoutSec": 4]
        let data = jsonBytes(original)
        let first = Task { try await c.request("POST", "/api/ask", body: data) }
        defer { first.cancel() }
        try #require(try await c.waitUntil { try await queueItems(c).count == 1 })
        let row = try #require(try await queueItems(c).first)
        let id = try #require(row["id"] as? String)
        #expect(row["requestDigest"] == nil && row["send_id"] == nil)
        let changes: [[String: Any]] = [
            ["text": "e\u{301}"], ["text": "另一件"], ["kind": "cross"], ["from": ["agent": "claude"]],
            ["to": ["agent": "codex", "session": "other"]], ["send_id": "send-2"],
            ["files": ["other.txt"]], ["chars": 200], ["secrets": ["npm token"]], ["project": "other"],
        ]
        for change in changes {
            let r = try await c.post("/api/ask", original.merging(change) { _, new in new })
            try #require(r.0 == 200 && json(r.1)["action"] as? String == "block")
        }
        #expect(hub.queue.sync { hub.asks.items.first?.waiters.count } == 1)
        #expect(try await c.post("/api/queue/\(id)", ["action": "release"]).0 == 200)
        #expect(json(try await first.value.1)["action"] as? String == "release")
    }

    @Test func queueSafetyReconnect() async throws {
        let hub = try await startHub()
        defer { hub.stop() }
        let c = Client(port: hub.port)
        func ask() -> Task<(Int, Data), Error> {
            Task { try await c.post("/api/ask", ["band": "b-retry", "text": "同一份"]) }
        }
        let first = ask()
        try #require(try await c.waitUntil { try await queueItems(c).count == 1 })
        let oldID = try #require(try await queueItems(c).first?["id"] as? String)
        let second = ask()
        try #require(try await c.waitUntil { hub.queue.sync { hub.asks.items.first?.waiters.count == 2 } })
        first.cancel()
        try #require(try await c.waitUntil { hub.queue.sync { hub.asks.items.first?.waiters.count == 1 } })
        #expect(try await queueItems(c).first?["id"] as? String == oldID)
        second.cancel()
        try #require(try await c.waitUntil { try await queueItems(c).isEmpty })
        let next = ask()
        defer { next.cancel() }
        try #require(try await c.waitUntil { try await queueItems(c).count == 1 })
        let newID = try #require(try await queueItems(c).first?["id"] as? String)
        #expect(newID != oldID)
        hub.resolveQueue(id: oldID, action: "release")
        #expect(try await c.post("/api/queue/\(oldID)", ["action": "release_masked"]).0 == 404)
        #expect(try await c.post("/api/queue/\(newID)", ["action": "block"]).0 == 200)
        #expect(json(try await next.value.1)["action"] as? String == "block")
    }

    @Test func queueSafetyDeadlineBeforeTimer() async throws {
        let hub = try await startHub()
        defer { hub.stop() }
        let c = Client(port: hub.port)
        for kind in ["cross", "relay"] {
            let req = Task { try await c.post("/api/ask", ["kind": kind, "text": "测试"]) }
            defer { req.cancel() }
            try #require(try await c.waitUntil { try await queueItems(c).count == 1 })
            let result = hub.queue.sync { () -> Bool? in
                guard let item = hub.asks.items.first, let deadline = item.deadline else { return nil }
                return hub.asks.resolve(id: item.id, action: "release", now: deadline)
            }
            #expect(result == false)
            #expect(json(try await req.value.1)["action"] as? String == "timeout")
        }
    }

    @Test func queueSafetyAutoRelayOnlyAfterSuccess() async throws {
        let hub = try await startHub()
        defer { hub.stop() }
        let c = Client(port: hub.port)
        for kind in ["cross", "cut", "relay"] {
            let req = Task {
                try await c.post("/api/ask", ["kind": kind == "cross" ? "cross" : "relay",
                                              "chars": kind == "cut" ? 900 : 2, "text": "正文", "secrets": ["npm token"]])
            }
            defer { req.cancel() }
            try #require(try await c.waitUntil { try await queueItems(c).count == 1 })
            let id = try #require(try await queueItems(c).first?["id"] as? String)
            hub.autoRelay(id: id)
            hub.queue.sync {}
            hub.queue.sync {} // updateSettings 另排一次
            let enabled = (Settings.object()["post"] as? [String: Any])?["askRelay"] as? Bool
            if kind == "relay" {
                #expect(enabled == false)
                #expect(json(try await req.value.1)["action"] as? String == "release_masked")
            } else {
                #expect(enabled != false)
                #expect(try await c.post("/api/queue/\(id)", ["action": "block"]).0 == 200)
                #expect(json(try await req.value.1)["action"] as? String == "block")
            }
        }
    }
}
