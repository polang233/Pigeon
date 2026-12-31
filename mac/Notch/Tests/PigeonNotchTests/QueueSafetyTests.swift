import Foundation
import Testing
@testable import PigeonNotch

@Suite struct QueueSafety {
    private func row(_ id: String) -> QueueItem {
        QueueItem(id: id, kind: .relay, from: Endpoint(agent: .codex), to: Endpoint(agent: .claude),
                  preview: "转派", text: "原文", created: Date())
    }

    @Test func 快捷键长按不连续审批() {
        var ctx = KeyContext(state: .queue, pointerInside: true, focusInside: false, editingText: false,
                             focusedButton: .release, hasSelection: true)
        #expect(KeyRouter.route(.enter, ctx) == .press(.release))
        #expect(KeyRouter.route(.enter, ctx, repeating: true) == .ignoreRepeat)
        #expect(KeyRouter.route(.delete, ctx, repeating: true) == .ignoreRepeat)
        #expect(KeyRouter.route(.down, ctx, repeating: true) == .step(1))
        ctx.editingText = true
        #expect(KeyRouter.route(.delete, ctx, repeating: true) == .pass)
    }

    @Test func 转派过期和截断不能绕过() {
        var q = row("a")
        let now = Date()
        q.deadline = now
        #expect(QueueLogic.enterDecision(q, now: now) == nil)
        #expect(!QueueLogic.buttons(for: q, now: now).leading.contains(.autoRelay))
        #expect(QueueLogic.decision(for: .block, item: q, now: now) == nil)
        q.deadline = nil
        q.chars += 1
        #expect(QueueLogic.decision(for: .release, item: q, now: now) == nil)
        #expect(QueueLogic.decision(for: .block, item: q, now: now) == .block)
    }

    @MainActor @Test func 自动展开后不抢选中项也不继承旧按钮() {
        let vm = NotchViewModel()
        let a = row("a"), b = row("b")
        var calls: [String] = []
        vm.realActions = NotchActions(resolve: { calls.append("\($0):\($1.rawValue)") }, autoRelay: { calls.append($0) })
        vm.realModel.queue = [a]
        vm.queueChanged(old: [], autoOpen: true)
        vm.displayedQueueID = a.id
        vm.focusedButton = .autoRelay
        vm.realModel.queue = [b, a]
        vm.queueChanged(old: [a], autoOpen: true)
        #expect(vm.selectedItem?.id == a.id)
        vm.realModel.queue = [b]
        vm.queueChanged(old: [b, a], autoOpen: true)
        #expect(vm.focusedButton == nil)
        vm.releaseSelected()
        vm.blockSelected()
        vm.displayedQueueID = b.id
        vm.press(.autoRelay, on: a)
        vm.press(.release, on: a)
        #expect(calls.isEmpty)
        vm.releaseSelected()
        vm.releaseSelected()
        vm.press(.autoRelay, on: b)
        vm.blockSelected()
        #expect(calls == ["b:release"])
    }

    @MainActor @Test func 按钮和回车放行同一份正文() {
        let vm = NotchViewModel()
        var q = row("a")
        q.text = "确认正文"
        q.chars = q.text.unicodeScalars.count
        var calls: [QueueDecision] = []
        vm.realActions = NotchActions(resolve: { _, action in calls.append(action) })
        func display(_ id: String) {
            let old = vm.realModel.queue
            q.id = id
            vm.realModel.queue = [q]
            vm.queueChanged(old: old, autoOpen: true)
            vm.displayedQueueID = id
        }
        display("a")
        vm.releaseSelected()
        display("b")
        vm.press(.release, on: q)
        display("c")
        vm.blockSelected()
        #expect(calls == [.release, .release, .block])
    }
}
