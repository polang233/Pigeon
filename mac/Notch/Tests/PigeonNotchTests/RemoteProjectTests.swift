import Foundation
import Testing
@testable import PigeonNotch

struct RemoteProjectTests {
    let win = TargetKey(agent: .codex, device: "win")
    let other = TargetKey(agent: .codex, device: "other")
    let a = RemoteProject(id: "a", name: "app", path: "C:/app")
    let b = RemoteProject(id: "b", name: "app", path: "D:/app")

    func device(_ key: TargetKey, _ projects: [RemoteProject]?) -> ComposeDevice {
        ComposeDevice(id: key.device, name: "PC", isLocal: false,
                      agents: [ComposeAgent(agent: .codex, sessions: [SessionRef(id: "s", title: "旧对话")])],
                      remoteProjects: projects)
    }

    @Test func 多项目明确选择后才能发送_换设备不带选择() {
        let data = ComposeData(devices: [device(win, [a, b]), device(other, [a, b])])
        var s = ComposeState(draft: "草稿")
        ComposeLogic.open(&s, target: nil, session: nil, in: data)
        #expect(s.target == nil)
        ComposeLogic.selectTarget(&s, win, in: data)
        #expect(ComposeLogic.request(s, in: data) == nil)
        let pick = RemoteProjectPick(device: win.device, project: b)
        ComposeLogic.selectProject(&s, pick, in: data)
        ComposeLogic.open(&s, target: nil, session: nil, in: data)
        #expect(ComposeLogic.request(s, in: data)?.remoteProject == pick)
        #expect(ComposeLogic.request(s, in: ComposeData(devices: [device(win, [b, a])]))?.remoteProject == pick)
        #expect(ComposeLogic.request(s, in: ComposeData(devices: [device(win, [a])])) == nil)
        ComposeLogic.selectTarget(&s, other, in: data)
        ComposeLogic.selectProject(&s, pick, in: data)
        #expect(s.remoteProject == nil && s.draft == "草稿")
        #expect(ComposeLogic.request(s, in: data) == nil)
    }

    @Test func 新单不沿用上次手选的项目() {
        let data = ComposeData(devices: [device(win, [a, b])])
        var s = ComposeState()
        ComposeLogic.open(&s, target: win, session: nil, in: data)
        ComposeLogic.selectProject(&s, RemoteProjectPick(device: win.device, project: b), in: data)
        #expect(s.remoteProject?.project == b)
        ComposeLogic.open(&s, target: nil, session: nil, in: data)
        s.draft = "下一单"
        #expect(s.remoteProject == nil && ComposeLogic.request(s, in: data) == nil)
    }

    @Test func 单项目只在确定目的地时自动选_清单变化不改投() {
        let data = ComposeData(devices: [device(win, [b])])
        var s = ComposeState(draft: "原文")
        ComposeLogic.open(&s, target: nil, session: nil, in: data)
        #expect(ComposeLogic.request(s, in: data)?.remoteProject == RemoteProjectPick(device: "win", project: b, automatic: true))
        for list in [[a], [a, b], [RemoteProject(id: "b", name: "app", path: "C:/app")], []] {
            let fresh = ComposeData(devices: [device(win, list)])
            ComposeLogic.open(&s, target: nil, session: nil, in: fresh)
            #expect(ComposeLogic.request(s, in: fresh) == nil)
        }
        let removed = ComposeData(devices: [device(other, [b])])
        ComposeLogic.open(&s, target: nil, session: nil, in: removed)
        #expect(ComposeLogic.request(s, in: removed) == nil && s.draft == "原文")
        let changed = ComposeData(devices: [device(win, [a])])
        ComposeLogic.selectProject(&s, RemoteProjectPick(device: "win", project: a), in: changed)
        #expect(ComposeLogic.request(s, in: changed)?.remoteProject?.project == a)
    }

    @Test func 没有可用项目仍能续聊_失效对话不转新开() {
        for list in [nil, [], [RemoteProject(id: " ")], [a, a], [a, RemoteProject(id: "")]] {
            let data = ComposeData(devices: [device(win, list)])
            var s = ComposeState(draft: "保留")
            ComposeLogic.open(&s, target: win, session: nil, in: data)
            #expect(ComposeLogic.request(s, in: data) == nil)
            ComposeLogic.selectSession(&s, "s", in: data)
            let req = ComposeLogic.request(s, in: data)
            #expect(req?.session == "s" && req?.remoteProject == nil && req?.cwd == "")
        }
        let data = ComposeData(devices: [device(win, [a])])
        var s = ComposeState(draft: "保留")
        ComposeLogic.open(&s, target: win, session: "gone", in: data)
        #expect(ComposeLogic.request(s, in: data) == nil)
        ComposeLogic.open(&s, target: win, session: nil, in: data)
        #expect(ComposeLogic.request(s, in: data)?.session == "")
    }

    @Test func 同名项目可区分并排除歧义ID() {
        let same = RemoteProject(id: "c", name: a.name, path: a.path)
        let projects = [a, b, same]
        #expect(Set(projects.map { ComposeLogic.projectLabel($0, among: projects) }).count == 3)
        #expect(RemoteProject.options([a, b, RemoteProject(id: "app"), RemoteProject(id: "C:/app")]) == [a, b])
    }

    @Test func 旧清单仍可解码但不盲发() throws {
        let json = #"{"id":"win","name":"PC","isLocal":false,"online":true,"agents":[]}"#
        var d = try JSONDecoder().decode(ComposeDevice.self, from: Data(json.utf8))
        d.agents = [ComposeAgent(agent: .codex)]
        let data = ComposeData(devices: [d])
        var s = ComposeState(draft: "原文")
        ComposeLogic.open(&s, target: win, session: nil, in: data)
        #expect(ComposeLogic.request(s, in: data) == nil)
    }

    @MainActor @Test func 回车和按钮共用校验_失败和演示不破坏草稿() async {
        let vm = NotchViewModel()
        let data = ComposeData(devices: [device(win, [a, b])])
        vm.realModel.compose = data
        var requests: [SendRequest] = []
        vm.realActions = NotchActions(send: { req in
            requests.append(req)
            return .failed("已变化")
        })
        vm.show(.compose, opener: .programmatic, takeFocus: true, target: win)
        vm.compose.draft = "草稿"
        vm.send()
        #expect(!vm.compose.sending && vm.compose.error != nil)
        let pick = RemoteProjectPick(device: win.device, project: b)
        ComposeLogic.selectProject(&vm.compose, pick, in: data)
        vm.send()
        vm.collapse()
        vm.show(.compose, opener: .programmatic, takeFocus: true)
        #expect(vm.compose.sending)
        let deadline = ContinuousClock.now + .seconds(2)
        while vm.compose.sending && ContinuousClock.now < deadline { await Task.yield() }
        #expect(requests.map(\.remoteProject) == [pick])
        #expect(vm.compose.error == "已变化" && vm.compose.draft == "草稿")
        vm.setDemo(true)
        vm.compose.draft = "演示"
        vm.collapse()
        #expect(vm.compose.draft == "草稿" && vm.compose.remoteProject == pick)
    }

    @MainActor @Test func 并发派单只定位同一脚环_直接发出不选队尾() {
        let vm = NotchViewModel()
        var mine = NotchModel.sampleItem(.cross)
        mine.project = "selected-project"
        mine.band = "mine"
        var another = NotchModel.sampleItem(.cross)
        another.band = "another"
        vm.realModel.queue = [mine, another]
        vm.show(.compose, opener: .programmatic, takeFocus: true)
        vm.compose.sentBand = "mine"
        vm.finishCompose(band: "mine", cross: true)
        #expect(vm.state == .queue && vm.selectedItem?.id == mine.id)
        #expect(QueueA11y.rowLabel(mine, now: Date()).contains(mine.project))
        vm.show(.compose, opener: .programmatic, takeFocus: true)
        vm.compose.sentBand = "sent"
        vm.finishCompose(band: "sent", cross: true)
        #expect(vm.state == .idle)
    }
}
