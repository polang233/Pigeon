import Foundation
import Testing
@testable import Pigeon

// 和其他会读写 TestEnv 的 Hub 用例串行。直接调用路由处理函数，不启动服务。
extension HubHTTPTests {
    private func reviewTaskRequest(_ id: String, _ accepted: Any, origin: String = Hub.origin) async -> (Int, Data) {
        let request = HTTPRequest(method: "POST", target: "/api/tasks/\(id)/review", version: "HTTP/1.1",
                                  headers: ["origin": origin, "host": "127.0.0.1:\(Hub.port)"],
                                  body: jsonBytes(["accepted": accepted]))
        let hub = Hub(webRoot: TestEnv.root, port: Hub.port)
        return await withCheckedContinuation { done in
            hub.reviewTask(id, request: request) { status, body in
                withExtendedLifetime(hub) { done.resume(returning: (status, body)) }
            }
        }
    }

    @Test(.enabled(if: TestEnv.hasNode)) func reviewTaskPersistsSeparately() async throws {
        let fm = FileManager.default
        let note = "b-1122334455", run = "pg-112233"
        let answers = Paths.dataDir.appendingPathComponent("answers")
        try fm.createDirectory(at: answers, withIntermediateDirectories: true)
        try fm.createDirectory(at: Paths.runsDir, withIntermediateDirectories: true)
        let changes: [String: Any] = ["state": "ok", "files": [], "concurrent": [], "truncated": false]
        // 即便插件写进了同名字段也只认独立的验收记录。
        let fake: [String: Any] = ["accepted": true, "updated": 123]
        let journal = jsonBytes(["notes": [["band": note, "state": "home", "changes": changes, "review": fake]]])
        let meta = jsonBytes(["id": run, "status": "done", "changes": changes, "review": fake])
        let metaFile = Paths.runsDir.appendingPathComponent("\(run).meta.json")
        try journal.write(to: Paths.journalFile)
        try meta.write(to: metaFile)
        try Data("已改好".utf8).write(to: answers.appendingPathComponent("\(note).md"))
        try Data("已检查".utf8).write(to: Paths.runsDir.appendingPathComponent("\(run).last.md"))
        for id in [note, run] {
            let key = id == note ? "notes" : "runs"
            func snapshot() -> [String: Any] {
                let data = id == note ? Hub.notesBody() : Hub.runsBody()
                let row = (json(data)[key] as? [[String: Any]])?.first
                #expect((row?["changes"] as? [String: Any])?["state"] as? String == "ok")
                return row?["review"] as? [String: Any] ?? [:]
            }
            #expect(snapshot().isEmpty)
            let (status, data) = await reviewTaskRequest(id, true)
            #expect(status == 200)
            #expect(json(data)["id"] as? String == id)
            let saved = snapshot()
            #expect(saved["accepted"] as? Bool == true)
            #expect(saved["by"] as? String == "user")
            let stamp = try #require(saved["updated"] as? Int64)
            let dir = id == note ? "bodies" : "runs"
            let file = Paths.dataDir.appendingPathComponent("\(dir)/\(id).review.json")
            let attrs = try fm.attributesOfItem(atPath: file.path)
            #expect(attrs[.posixPermissions] as? Int == 0o600)
            #expect(try json(Data(contentsOf: file))["updated"] as? Int64 == stamp)
            #expect(await reviewTaskRequest(id, true).1 == data)
            #expect(await reviewTaskRequest(id, false).0 == 200)
            let undone = snapshot()
            #expect(undone["accepted"] as? Bool == false)
            #expect((undone["updated"] as? Int64 ?? 0) > stamp)
            try Data("损坏".utf8).write(to: file)
            #expect(snapshot().isEmpty)
            try jsonBytes(["accepted": false, "by": "lead", "agent": "claude", "reason": "少了测试", "updated": stamp + 10])
                .write(to: file)
            #expect(snapshot()["agent"] as? String == "claude")
            #expect(snapshot()["reason"] as? String == "少了测试")
            #expect(await reviewTaskRequest(id, false).0 == 200)
            #expect(snapshot()["by"] as? String == "user")
            #expect(snapshot()["reason"] == nil)
        }
        #expect(try Data(contentsOf: Paths.journalFile) == journal)
        #expect(try Data(contentsOf: metaFile) == meta)
    }

    @Test(.enabled(if: TestEnv.hasNode)) func reviewTaskRequiresLocalPageAndRealReply() async throws {
        let fm = FileManager.default
        let note = "b-abcdef9999", run = "pg-abcdef"
        try fm.createDirectory(at: Paths.runsDir, withIntermediateDirectories: true)
        try jsonBytes(["notes": [["band": note, "state": "home", "answer_preview": "  \n"]]])
            .write(to: Paths.journalFile)
        let metaFile = Paths.runsDir.appendingPathComponent("\(run).meta.json")
        #expect(await reviewTaskRequest(note, true, origin: "").0 == 403)
        #expect(await reviewTaskRequest(note, true, origin: "https://invalid.example").0 == 403)
        #expect(await reviewTaskRequest(note, 1).0 == 400)
        #expect(await reviewTaskRequest("../\(note)", true).0 == 400)
        #expect(await reviewTaskRequest(run + "\n", true).0 == 400)
        #expect(await reviewTaskRequest("b-0000000000", true).0 == 404)
        #expect(await reviewTaskRequest(note, true).0 == 409)
        try jsonBytes(["id": run, "status": "failed", "summary": "出错了"]).write(to: metaFile)
        #expect(await reviewTaskRequest(run, true).0 == 409)
        try jsonBytes(["id": run, "status": "done"]).write(to: metaFile)
        #expect(await reviewTaskRequest(run, true).0 == 409)
        try jsonBytes(["id": run, "status": "done", "summary": "已回复"]).write(to: metaFile)
        #expect(await reviewTaskRequest(run, true).0 == 200)
        try jsonBytes(["notes": [["band": note, "state": "delivered", "answer_preview": "还在做"]]])
            .write(to: Paths.journalFile)
        #expect(await reviewTaskRequest(note, true).0 == 409)
        try jsonBytes(["notes": [["band": note, "state": "home", "answer_preview": "回信"]]])
            .write(to: Paths.journalFile)
        try fm.createSymbolicLink(at: Paths.dataDir.appendingPathComponent("bodies"), withDestinationURL: Paths.runsDir)
        #expect(await reviewTaskRequest(note, true).0 == 500)
        #expect(!fm.fileExists(atPath: Paths.runsDir.appendingPathComponent("\(note).review.json").path))
    }
}
