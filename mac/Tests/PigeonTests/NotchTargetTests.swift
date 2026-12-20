import Foundation
import PigeonNotch
import Testing
@testable import Pigeon

/// 用刘海实际读取的清单和交给 Hub.send 的 JSON 验证目的地，不打开窗口、不执行发送。
@MainActor
struct NotchTargetTests {
    let target = TargetKey(agent: .codex, device: "win")
    let first = ["id": "a", "name": "app", "path": "C:/app"]
    let second = ["id": "b", "name": "app", "path": "D:/app"]
    let project = RemoteProject(id: "b", name: "app", path: "D:/app")

    func loft(_ projects: [[String: String]], online: Bool = true) -> [String: Any] {
        ["id": "win", "name": "PC", "online": online, "projects": projects,
         "sessions": [["agent": "codex", "id": "recent", "projectId": "a", "updated": 100]]]
    }

    func request(_ pick: RemoteProjectPick? = nil) -> SendRequest {
        SendRequest(to: target, session: "", text: "草稿", model: "m", effort: .high, cwd: "/local", remoteProject: pick)
    }

    @Test func notchUsesOnlyExplicitRemoteID() throws {
        let lofts = [loft([first, second])]
        let settings: [String: Any] = ["devices": ["names": ["win": "工作机"]], "post": ["confirmRemote": false]]
        let model = NotchBridge.build(settings: settings, lofts: lofts, queue: [], snapshot: Watch.Snapshot(),
                                      agents: nil, codexModels: [], readBands: [])
        let device = try #require(model.compose.devices.first)
        #expect(device.name == "工作机" && !model.compose.crossNeedsConfirm)
        #expect(device.remoteProjects?.map(\.id) == ["a", "b"])
        #expect(device.remoteProjects?.last == project)
        #expect(throws: NotchBridge.SendFailure.self) {
            try NotchBridge.sendPayload(request(), settings: settings, lofts: lofts)
        }
        let req = request(RemoteProjectPick(device: device.id, project: project))
        let body = json(try NotchBridge.sendPayload(req, settings: settings, lofts: lofts))
        #expect(body["to"] as? [String: String] == ["loft": "win", "agent": "codex", "session": ""])
        #expect(body["project"] as? String == "b" && body["cwd"] == nil)
        #expect(body["model"] as? String == "m" && body["effort"] as? String == "high")
    }

    @Test func notchRechecksLatestLoftsAndRoster() throws {
        let req = request(RemoteProjectPick(device: "win", project: project))
        let changed = ["id": "b", "name": "app", "path": "C:/new"]
        for latest in [[], [loft([])], [loft([first])], [loft([changed])], [loft([second], online: false)],
                       [loft([second, second])], [loft([second]), loft([first])]] {
            #expect(throws: NotchBridge.SendFailure.self) {
                try NotchBridge.sendPayload(req, settings: [:], lofts: latest)
            }
        }
        let latest = [loft([second])]
        for devices: [String: Any] in [["hidden": ["win"]], ["off": ["win": ["codex"]]]] {
            #expect(throws: NotchBridge.SendFailure.self) {
                try NotchBridge.sendPayload(req, settings: ["devices": devices], lofts: latest)
            }
        }
        let auto = request(RemoteProjectPick(device: "win", project: project, automatic: true))
        #expect(try json(NotchBridge.sendPayload(auto, settings: [:], lofts: latest))["project"] as? String == "b")
        for invalid in [request(), request(RemoteProjectPick(device: "other", project: project))] {
            #expect(throws: NotchBridge.SendFailure.self) {
                try NotchBridge.sendPayload(invalid, settings: [:], lofts: latest)
            }
        }
        #expect(throws: NotchBridge.SendFailure.self) {
            try NotchBridge.sendPayload(auto, settings: [:], lofts: [loft([second, first])])
        }
    }

    @Test func notchDistinguishesHostsWithoutUniqueNames() {
        let model = NotchBridge.build(settings: [:], lofts: [loft([first]), ["id": "win2", "name": "PC"], ["id": "win3"]],
                                      queue: [], snapshot: Watch.Snapshot(), agents: nil, codexModels: [], readBands: [])
        #expect(model.compose.devices.map(\.name) == ["PC · win", "PC · win2", "win3"])
        #expect(model.compose.defaultTarget == nil)
    }

    @Test func notchSessionAndLocalPayloads() throws {
        var req = request()
        req.session = "recent"
        let body = json(try NotchBridge.sendPayload(req, settings: [:], lofts: [loft([])]))
        #expect(body["project"] == nil && body["cwd"] == nil)
        #expect((body["to"] as? [String: String])?["session"] == "recent")
        req.session = "gone"
        #expect(throws: NotchBridge.SendFailure.self) {
            try NotchBridge.sendPayload(req, settings: [:], lofts: [loft([first])])
        }
        req.to.device = "local"
        req.session = ""
        let local = json(try NotchBridge.sendPayload(req, settings: [:], lofts: []))
        #expect(local["cwd"] as? String == "/local" && local["project"] == nil)
    }
}
