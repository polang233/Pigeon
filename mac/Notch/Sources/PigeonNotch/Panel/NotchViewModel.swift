import AppKit
import Observation
import SwiftUI

/// 面板摆放出来的几何：刘海多宽、上面那一排多高、是贴顶的刘海还是悬着的灵动岛
struct NotchGeometry: Equatable {
    var placement: NotchPlacement = .notch
    /// 这块屏幕有物理刘海
    var hasNotch = false
    /// 刘海（摄像头那一块）的宽度；没有刘海的屏幕上是中间留的一小段
    var notchWidth: CGFloat = 0
    /// 上面那一排的高度：刘海高，或菜单栏高
    var topHeight: CGFloat = 32
    /// 灵动岛外形：悬在菜单栏里的胶囊，四角都圆，不贴屏幕上沿
    var island = false

    /// 灵动岛离屏幕上沿多远（上下各留这么多，胶囊在菜单栏里居中）
    var topGap: CGFloat { island && placement == .notch ? (topHeight < 28 ? 3 : 4) : 0 }
    /// 收起时那一排（黑色形状）多高
    var rowHeight: CGFloat { topHeight - 2 * topGap }
    /// 顶上两角往外反弯多少：只有贴顶的刘海有
    var edgeFlare: CGFloat { island || placement != .notch ? 0 : Self.flare }
    /// 收起时的圆角：刘海按高度算（32 高时是 13，比原来的 10 更圆，像一颗药丸而不是一条横杠）；灵动岛是整个半圆
    var idleCorner: CGFloat { island ? rowHeight / 2 : min(Self.idleRadius, (topHeight - Self.flare) / 2) }
    var openCorner: CGFloat { island ? Self.islandOpenRadius : Self.openRadius }

    /// 开孔比这窄就当成屏幕里的小圆孔（新款 MacBook Pro），自动用灵动岛外形；以前的刘海都有一百七八十宽
    static let holeMaxWidth: CGFloat = 110

    /// 用不用灵动岛外形：设置里选了就用；自动时只有开孔很窄才用
    static func usesIsland(form: NotchForm, hasNotch: Bool, notchWidth: CGFloat) -> Bool {
        switch form {
        case .island: true
        case .notch: false
        case .auto: hasNotch && notchWidth > 0 && notchWidth < holeMaxWidth
        }
    }

    /// 透明窗口按标准档留足空间，切换档位只改变里面的面板。
    static let openWidth: CGFloat = 440
    static let menuWidth: CGFloat = 400

    static let contentInset: CGFloat = 14
    /// 光带在面板下面占的高度
    static let stripRoom: CGFloat = 8
    /// 顶上两角往外反弯的小圆角：把黑色形状和菜单栏接上，像刘海本身那样
    static let flare: CGFloat = 6
    /// 下沿圆角：收起时最大这么圆，展开后更大
    static let idleRadius: CGFloat = 13
    static let openRadius: CGFloat = 24
    static let islandOpenRadius: CGFloat = 28
    /// 菜单栏模式下的圆角
    static let menuRadius: CGFloat = 18
    /// 面板窗口比形状大出来的透明边，给阴影和弹簧回弹留地方
    static let shadowPad: CGFloat = 36
}

/// 面板的全部状态：数据、打开到哪、选中哪件、派活的草稿。视图读它，控制器照它摆窗口。
@MainActor @Observable
final class NotchViewModel {
    // MARK: 数据
    var realModel = NotchModel.empty
    var realActions = NotchActions.none
    private(set) var demo = false
    var demoModel = NotchModel.sample()
    /// 演示里每个操作都写一句（演示程序把它打到标准输出）
    @ObservationIgnored var demoLog: (String) -> Void = { _ in }

    var model: NotchModel { demo ? demoModel : realModel }
    /// 界面语言。换了就整块重画（RootView 用它当 id）
    var language = L10n.language

    // MARK: 面板
    var machine = PanelMachine()
    var geometry = NotchGeometry()
    /// 灯效、两侧、外形和展开宽度（设置里选的）
    var appearance = NotchAppearance.standard

    /// 面板主体宽度，不含贴顶刘海两角的反弯。
    var expandedWidth: CGFloat {
        switch appearance.expandedWidth {
        case .compact: 360
        case .standard: geometry.placement == .menuBar ? NotchGeometry.menuWidth : NotchGeometry.openWidth
        }
    }

    var cursor = QueueCursor() {
        didSet {
            if oldValue.selectedID != cursor.selectedID {
                focusedButton = nil
                displayedQueueID = nil
            }
        }
    }
    // 自动补位后，等新详情出现再接收快捷键。方向键属于明确选择。
    var displayedQueueID: String?
    // 动作发出到 Hub 推送移除之间，按钮和快捷键共用这份记录。
    private var submittedQueueIDs: Set<String> = []
    private var realCompose = ComposeState()
    private var demoCompose = ComposeState()
    var compose: ComposeState {
        get { demo ? demoCompose : realCompose }
        set { if demo { demoCompose = newValue } else { realCompose = newValue } }
    }
    var focusedButton: QueueButton?
    /// 回信那一页显示哪一封；nil 是最新的一封
    var replyBand: String?
    var pointerInside = false
    /// 光带上起飞、落地时亮一下的那一段
    var pulse: [AgentKind: Date] = [:]
    var reduceMotion = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
    /// 黑色形状现在（动画的终点）在面板窗口里的位置，左上角为原点。控制器按它放行鼠标、摆窗口
    var panelRect: CGRect = .zero

    /// 形状变化用的动画：展开带一点弹性，收起干脆；减少动态效果时只淡入淡出
    var motion: Animation {
        if reduceMotion { return .easeInOut(duration: 0.14) }
        return state == .idle ? .spring(response: 0.24, dampingFraction: 1) : .spring(response: 0.3, dampingFraction: 0.8)
    }

    /// 状态变了要不要拿键盘焦点，由控制器接
    @ObservationIgnored var onKeyAllowedChange: (Bool) -> Void = { _ in }
    @ObservationIgnored private var suggestTask: Task<Void, Never>?

    var state: NotchState { machine.state }

    // MARK: 打开和收起

    func show(_ s: NotchState, opener: PanelOpener, takeFocus: Bool, target: TargetKey? = nil, session: String? = nil, band: String? = nil) {
        let before = machine.keyAllowed
        machine.show(s, opener: opener, takeFocus: takeFocus)
        switch s {
        case .compose:
            ComposeLogic.open(&compose, target: target, session: session, in: model.compose)
        case .queue:
            cursor.sync(model.queue)
            if let band, let q = model.queue.first(where: { $0.band == band || $0.id == band }) { cursor.select(q.id, in: model.queue) }
        case .reply:
            replyBand = band
        default: break
        }
        if machine.keyAllowed != before { onKeyAllowedChange(machine.keyAllowed) }
    }

    func collapse() {
        let wasKey = machine.keyAllowed
        machine.collapse()
        focusedButton = nil
        if demo { setDemo(false) }
        if wasKey { onKeyAllowedChange(false) }
    }

    func setDemo(_ on: Bool) {
        if on != demo { suggestTask?.cancel() }
        if on && !demo { demoModel = NotchModel.sample(); demoCompose = ComposeState() }
        demo = on
        cursor.sync(model.queue)
    }

    func clickedInside() {
        let before = machine.keyAllowed
        machine.clickedInside()
        if machine.keyAllowed != before { onKeyAllowedChange(machine.keyAllowed) }
    }

    func clickedOutside() {
        let before = machine.keyAllowed
        machine.clickedOutside()
        if !machine.isOpen { focusedButton = nil; if demo { setDemo(false) } }
        if machine.keyAllowed != before { onKeyAllowedChange(machine.keyAllowed) }
    }

    // MARK: 等你的一队

    var selectedItem: QueueItem? { cursor.selected(in: model.queue) }

    func select(_ item: QueueItem) { cursor.select(item.id, in: model.queue) }

    func step(_ d: Int) {
        cursor.step(d, in: model.queue)
        displayedQueueID = cursor.selectedID
    }

    func press(_ b: QueueButton, on item: QueueItem) {
        // 只认这件现在给得出的按钮（焦点可能还停在刚才那件的按钮上）
        guard state == .queue, item.id == displayedQueueID, item.id == selectedItem?.id else { return }
        let now = Date(), mode = model.settings.secrets
        if b == .jump || b == .autoRelay {
            guard QueueLogic.buttons(for: item, mode: mode, now: now).leading.contains(b) else { return }
            if b == .jump { jump(item.from) }
            else if demo { demoLog("autoRelay \(item.id)"); demoRemove(item.id) }
            else if submittedQueueIDs.insert(item.id).inserted { realActions.autoRelay(item.id) }
        } else if let d = QueueLogic.decision(for: b, item: item, mode: mode, now: now) {
            resolve(item, d)
        }
    }

    private func resolve(_ item: QueueItem, _ d: QueueDecision) {
        if demo {
            demoLog("resolve \(item.id) \(d.rawValue)")
            demoRemove(item.id)
        } else if submittedQueueIDs.insert(item.id).inserted {
            realActions.resolve(item.id, d)
        }
    }

    func releaseSelected() {
        guard state == .queue, let it = selectedItem, it.id == displayedQueueID, let d = QueueLogic.enterDecision(it, mode: model.settings.secrets, now: Date()) else { return }
        resolve(it, d)
    }

    func blockSelected() {
        guard let it = selectedItem else { return }
        press(.block, on: it)
    }

    private func demoRemove(_ id: String) {
        demoModel.queue.removeAll { $0.id == id }
        queueChanged(old: nil)
    }

    /// 队列变了以后：选中跟着走，空了就收起，来了新的看要不要自动打开
    func queueChanged(old: [QueueItem]?, autoOpen: Bool = false) {
        let items = model.queue
        if !demo { submittedQueueIDs.formIntersection(items.map(\.id)) }
        let oldIDs = Set((old ?? []).map(\.id))
        let arrived = old != nil && items.contains { !oldIDs.contains($0.id) }
        let becameEmpty = items.isEmpty && (old == nil || !(old ?? []).isEmpty)
        let wasOpen = state == .queue
        machine.queueChanged(arrived: arrived, becameEmpty: becameEmpty, autoOpen: autoOpen)
        if !wasOpen, arrived, machine.state == .queue, let newest = items.last(where: { !oldIDs.contains($0.id) }), machine.opener == .attention {
            cursor.select(newest.id, in: items)
        }
        cursor.sync(items)
        if !machine.isOpen { focusedButton = nil }
    }

    // MARK: 其他操作

    func jump(_ e: Endpoint) {
        if demo { demoLog("jump \(e.key) \(e.session)") } else { realActions.jump(e) }
    }

    func setPaused(_ on: Bool) {
        if demo { demoLog("setPaused \(on)"); demoModel.paused = on } else { realActions.setPaused(on) }
    }

    func openMain(_ p: MainPage) {
        if demo { demoLog("openMainWindow \(p.rawValue)") } else { realActions.openMainWindow(p) }
        collapse()
    }

    var currentReply: Reply? {
        let r = model.replies
        if let b = replyBand, let x = r.first(where: { $0.band == b }) { return x }
        return r.first(where: \.unread) ?? r.first
    }

    func markRead(_ r: Reply) {
        if demo {
            demoLog("markReplyRead \(r.band)")
            if let i = demoModel.replies.firstIndex(where: { $0.band == r.band }) { demoModel.replies[i].unread = false }
        } else {
            realActions.markReplyRead(r.band)
        }
    }

    func forward(_ r: Reply) {
        if demo { demoLog("forward \(r.band)") } else { realActions.forward(r.band) }
        markRead(r)
        collapse()
    }

    // MARK: 快速派活

    func draftChanged(_ v: String) {
        compose.sentBand = nil
        compose.draft = v
        compose.error = nil
        compose.blockedSuggestion = nil
        compose.smartChoices = nil
        suggestTask?.cancel()
        let text = v.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { ComposeLogic.applySuggestion(&compose, nil, in: model.compose); return }
        let isDemo = demo, actions = realActions
        suggestTask = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(300))
            guard !Task.isCancelled else { return }
            let result = isDemo ? ComposeAdvice(target: Self.demoSuggest(text)) : await actions.suggest(text)
            guard let self, !Task.isCancelled, self.compose.draft.trimmingCharacters(in: .whitespacesAndNewlines) == text else { return }
            self.compose.blockedSuggestion = result.blocked
            self.compose.smartChoices = result.smart
            ComposeLogic.applySuggestion(&self.compose, result.target, in: self.model.compose)
        }
    }

    /// 演示里的建议：说到 Windows 就给 CHEN 上的 Codex，说到图就给本机 Codex
    static func demoSuggest(_ t: String) -> TargetKey? {
        if t.localizedCaseInsensitiveContains("windows") { return TargetKey(agent: .codex, device: "remote-control:env_chen") }
        if t.contains("图") || t.localizedCaseInsensitiveContains("icon") { return TargetKey(agent: .codex, device: "local") }
        if t.contains("审") { return TargetKey(agent: .claude, device: "local") }
        return nil
    }

    /// 插件可能直接发出，也可能排进确认队列。并发时队尾未必是刚发的那件。
    func finishCompose(band: String, cross: Bool) {
        guard state == .compose, compose.sentBand == band else { return }
        if cross, !band.isEmpty, let item = model.queue.first(where: { $0.band == band }) {
            show(.queue, opener: .click, takeFocus: true)
            select(item)
        } else {
            collapse()
        }
    }

    /// `snoozeOK`：对方暂时停用中，用户点的是“这次照派”。回车不算点过
    func send(snoozeOK: Bool = false) {
        guard !compose.sending, var req = ComposeLogic.request(compose, in: model.compose) else {
            compose.error = ComposeLogic.blockReason(compose, in: model.compose)
            return
        }
        if ComposeLogic.snoozeNote(compose, in: model.compose) != nil {
            guard snoozeOK else { compose.error = tr("snooze.ask.note"); return }
            req.snoozeOK = true
        }
        let cross = ComposeLogic.isCross(compose, in: model.compose)
        suggestTask?.cancel()
        compose.sending = true
        compose.error = nil
        let isDemo = demo, actions = realActions
        Task { [weak self, req] in
            let out: SendOutcome
            if isDemo {
                self?.demoLog("send \(req.to) session=\(req.session) model=\(req.model) effort=\(req.effort?.rawValue ?? "-") text=\(req.text)")
                try? await Task.sleep(for: .milliseconds(600))
                out = req.text.contains("失败") ? .failed(tr("notch.demo.failed")) : .sent(band: "t-demo")
            } else {
                out = await actions.send(req)
            }
            guard let self else { return }
            var state = isDemo ? self.demoCompose : self.realCompose
            state.sending = false
            switch out {
            case .failed(let msg):
                state.error = msg
            case .sent(let band):
                state.sentBand = band
                state.draft = ""
                state.suggestion = nil
                state.blockedSuggestion = nil
                state.smartChoices = nil
                if state.remoteProject?.automatic == false { state.remoteProject = nil }
            }
            if isDemo { self.demoCompose = state } else { self.realCompose = state }
            if case .sent(let band) = out, isDemo == self.demo {
                if isDemo && cross {
                    var q = NotchModel.sampleItem(.cross)
                    q.band = band
                    q.project = req.remoteProject?.project.name ?? ""
                    q.preview = String(req.text.prefix(80)); q.text = req.text; q.chars = req.text.count
                    q.from = Endpoint(agent: .you)
                    self.demoModel.queue.append(q)
                }
                try? await Task.sleep(for: .milliseconds(900))
                if isDemo == self.demo { self.finishCompose(band: band, cross: cross) }
            }
        }
    }
}
