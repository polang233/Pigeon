import Foundation
import Testing
@testable import Pigeon

extension HubHTTPTests {
    @Test func runHistoryOnlyRepairsLocalSlots() throws {
        let fm = FileManager.default
        for dir in [Paths.runsDir, Paths.runningDir] {
            try fm.createDirectory(at: dir, withIntermediateDirectories: true)
        }
        // PID 1 由 Paths.pidAlive 直接排除，测试不探测系统进程。
        func slot(_ id: String) -> URL { Paths.runningDir.appendingPathComponent("1.\(id)") }
        func file(_ id: String) -> URL { Paths.runsDir.appendingPathComponent("\(id).meta.json") }
        let local = "pg-local01", remote = "pg-remote1", unknown = "pg-unknown", legacy = "pg-legacy1"
        let hosts = [local: Paths.localHostname().uppercased(), remote: "other.invalid", unknown: " "]
        for id in [local, remote, unknown, legacy] {
            var meta: [String: Any] = ["id": id, "status": "running", "pgid": Int32.max, "updated": 123]
            meta["host"] = hosts[id]
            try jsonBytes(meta).write(to: file(id))
            try Data("123".utf8).write(to: slot(id))
        }
        let original = try Data(contentsOf: file(remote))
        let rows = try #require(json(Hub.runsBody())["runs"] as? [[String: Any]])
        func status(_ id: String) -> String? {
            rows.first { $0["id"] as? String == id }?["status"] as? String
        }
        for id in [remote, unknown] {
            #expect(status(id) == "running")
            #expect(fm.fileExists(atPath: slot(id).path))
        }
        #expect(try Data(contentsOf: file(remote)) == original)
        for id in [local, legacy] {
            #expect(status(id) == "stopped")
            #expect(!fm.fileExists(atPath: slot(id).path))
            #expect(try json(Data(contentsOf: file(id)))["status"] as? String == "stopped")
        }
    }

    @Test func runGroupIsUnsureUnlessGoneOrReused() {
        let meta: [String: Any] = ["pgid": 4321, "spawnedAt": 100_000]
        #expect(Hub.runGroupMayLive(meta, alive: { _ in true }, processStart: { _ in 100_000 }))
        #expect(Hub.runGroupMayLive(meta, alive: { _ in true }, processStart: { _ in nil }), "查不到启动时间，不能说已停止")
        #expect(!Hub.runGroupMayLive(meta, alive: { _ in true }, processStart: { _ in 200_000 }), "编号被别的进程复用")
        #expect(!Hub.runGroupMayLive(meta, alive: { _ in false }, processStart: { _ in 100_000 }))
        #expect(!Hub.runGroupMayLive([:], alive: { _ in true }, processStart: { _ in nil }))
    }
}
