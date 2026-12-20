import Foundation
import Testing
@testable import Pigeon

extension HubHTTPTests {
    @Test func taskChangeOverlapReadback() throws {
        let band = "b-1234567890", run = "pg-test123"
        let dir = Paths.runsDir, fm = FileManager.default
        try fm.createDirectory(at: dir, withIntermediateDirectories: true)
        let file = dir.appendingPathComponent("\(run).meta.json")
        let changes: [String: Any] = [
            "state": "partial", "truncated": true, "concurrent": [band, run, run],
            "files": [["path": "src/a", "kind": "modified", "preexisting": true],
                      ["path": "other/a", "kind": "added"], ["path": "é", "kind": "modified"]]
        ]
        let note: [String: Any] = ["band": band, "state": "home", "changes": changes]
        let meta: [String: Any] = ["id": run, "status": "failed", "changes": [
            "state": "ok", "concurrent": [band], "files": [
                ["path": "src/a", "kind": "deleted"], ["path": "e\u{301}", "kind": "added"]
            ]
        ]]
        func readback(_ noteFirst: Bool) throws -> [[String: Any]] {
            var recent = [noteFirst ? note : meta]
            if noteFirst {
                Hub.attachChangeOverlaps(to: &recent, notes: [note])
            } else {
                Hub.attachChangeOverlaps(to: &recent, runs: [meta])
            }
            let result = try #require(recent.first?["changes"] as? [String: Any])
            if noteFirst { #expect(result["truncated"] as? Bool == true) }
            return try #require(result["files"] as? [[String: Any]])
        }
        #expect(try readback(true)[0]["overlap"] == nil)
        #expect(try readback(false)[0]["overlap"] == nil)
        let journal = jsonBytes(["notes": [note]]), data = jsonBytes(meta)
        try journal.write(to: Paths.journalFile)
        try data.write(to: file)
        for first in [true, false] {
            let files = try readback(first)
            #expect(files[0]["overlap"] as? [String] == [first ? run : band])
            #expect(files.dropFirst().allSatisfy { $0["overlap"] == nil })
            if first { #expect(files[0]["preexisting"] as? Bool == true) }
        }
        #expect(try Data(contentsOf: Paths.journalFile) == journal)
        #expect(try Data(contentsOf: file) == data)
        try fm.removeItem(at: Paths.journalFile)
        let linkedJournal = dir.appendingPathComponent("linked-journal")
        try journal.write(to: linkedJournal)
        try fm.createSymbolicLink(at: Paths.journalFile, withDestinationURL: linkedJournal)
        #expect(try readback(false)[0]["overlap"] == nil)
        try jsonBytes(["id": "pg-another", "changes": meta["changes"]!]).write(to: file)
        #expect(try readback(true)[0]["overlap"] == nil)
        try fm.removeItem(at: file)
        let target = dir.appendingPathComponent("outside")
        try data.write(to: target)
        try fm.createSymbolicLink(at: file, withDestinationURL: target)
        #expect(try readback(true)[0]["overlap"] == nil)
    }

    @Test func taskChangeOverlapOutsideRecentList() throws {
        func row(_ id: String, _ peers: [String], _ state: String = "ok") -> [String: Any] {
            ["id": id, "status": "done", "changes": ["state": state, "concurrent": peers,
                "files": [["path": "a", "kind": "added"]]]]
        }
        let first = row("pg-first01", ["pg-hidden1", "pg-broken1", "pg-verify1"])
        var hidden = (0..<100).map { row("pg-other\($0)", []) }
        hidden.append(row("pg-hidden1", []))
        hidden.append(row("pg-broken1", [], "unavailable"))
        var verification = row("pg-verify1", [])
        verification["verification"] = ["v": 1]
        hidden.append(verification)
        var result = [first]
        Hub.attachChangeOverlaps(to: &result, runs: [first] + hidden)
        let changes = try #require(result[0]["changes"] as? [String: Any])
        let files = try #require(changes["files"] as? [[String: Any]])
        #expect(files[0]["overlap"] as? [String] == ["pg-hidden1"])
    }
}
