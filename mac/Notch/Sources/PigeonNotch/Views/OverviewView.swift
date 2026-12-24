import SwiftUI

/// 悬停总览：等你的一条、在等你回答的 agent、新回信、正在进行的对话
struct OverviewView: View {
    @Bindable var vm: NotchViewModel

    var body: some View {
        let m = vm.model
        if m.queue.isEmpty && m.unreadReplies == 0 && m.prompts.isEmpty && m.liveSessions.isEmpty {
            EmptyActions(vm: vm)
        } else {
            busy(m)
        }
    }

    @ViewBuilder private func busy(_ m: NotchModel) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            if m.queue.count > 0 {
                Banner(text: tr("notch.over.waiting", ["n": m.queue.count]), color: Theme.red, bg: Theme.redBg) {
                    vm.show(.queue, opener: .click, takeFocus: true)
                }
            }
            if m.unreadReplies > 0 {
                Banner(text: tr("notch.over.replies", ["n": m.unreadReplies]), color: Theme.go, bg: Theme.maskedBg) {
                    vm.show(.reply, opener: .click, takeFocus: false)
                }
            }
            ForEach(m.prompts) { p in
                PromptRow(vm: vm, prompt: p)
            }
            if !m.liveSessions.isEmpty {
                // 标题这一行也能点：打开 Pigeon 的指挥台看全部
                Button { vm.openMain(.stage) } label: {
                    HudHeader(title: tr("notch.over.live")) {
                        Text("\(m.liveSessions.count)").monospacedDigit()
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .help(tr("notch.over.seeAll"))
                ForEach(m.overviewRows.prefix(6)) { row in SessionRow(vm: vm, row: row) }
                if m.liveSessions.count > 6 {
                    Button(tr("notch.over.more", ["n": m.liveSessions.count - 6])) { vm.openMain(.stage) }.buttonStyle(.hud(.link))
                }
            }
            HudFooter(vm: vm) {
                Button(tr("notch.open")) { vm.openMain(.stage) }.buttonStyle(.hud())
                Button { vm.show(.compose, opener: .click, takeFocus: true) } label: { Label(tr("common.assign"), systemImage: "paperplane.fill") }.buttonStyle(.hud(.go))
            }
        }
    }
}

struct Banner: View {
    var text: String
    var color: Color
    var bg: Color
    var action: () -> Void
    @State private var hover = false

    var body: some View {
        Button(action: action) {
            HStack { Text(text); Spacer(); Text("›") }
                .font(.system(size: 12.5, weight: .semibold))
                .foregroundStyle(color)
                .padding(.horizontal, 11).padding(.vertical, 7)
                .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(bg.opacity(hover ? 1.4 : 1)))
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hover = $0 }
        .padding(.bottom, 8)
    }
}

/// 在等你回答的 agent（比如 Claude Code 等你批准一个工具）
struct PromptRow: View {
    @Bindable var vm: NotchViewModel
    var prompt: WaitingPrompt

    @State private var hover = false

    var body: some View {
        HStack(spacing: 9) {
            AgentLogo(agent: prompt.who.agent, size: 18)
            VStack(alignment: .leading, spacing: 1) {
                Text(prompt.title).font(.system(size: 12.5, weight: .semibold)).lineLimit(1)
                Text([prompt.who.sessionTitle, prompt.message].filter { !$0.isEmpty }.joined(separator: " · "))
                    .font(.system(size: 11.5)).foregroundStyle(Theme.dim).lineLimit(1)
            }
            Spacer(minLength: 4)
            if prompt.canJump { Image(systemName: "arrow.up.right").font(.system(size: 12)).foregroundStyle(hover ? Theme.text : Theme.dim) }
        }
        .padding(.horizontal, 8).padding(.vertical, 6)
        .background(RoundedRectangle(cornerRadius: 9).fill(Theme.redBg.opacity(hover && prompt.canJump ? 0.9 : 0.6)))
        .contentShape(Rectangle())
        .onHover { hover = $0 }
        .onTapGesture { if prompt.canJump { vm.jump(prompt.who); vm.collapse() } }
        .help(prompt.canJump ? tr("notch.over.jump") : "")
        .padding(.bottom, 8)
        .accessibilityElement(children: .combine)
        .accessibilityLabel(tr("notch.over.promptAria", ["name": prompt.who.agent.displayName, "title": prompt.title]))
        .accessibilityAddTraits(prompt.canJump ? .isButton : [])
        .accessibilityAction { if prompt.canJump { vm.jump(prompt.who); vm.collapse() } }
    }
}

/// 派来的对话左边那条线：从发起的那一行拐进来，同一层还有下一个就继续往下。旁边穿过去的是上一层的线
struct LinkLine: View {
    static let step: CGFloat = 26
    var row: OverviewRow

    private func x(_ depth: Int) -> CGFloat { CGFloat(depth) * Self.step - 7 }

    var body: some View {
        GeometryReader { g in
            let h = g.size.height
            ForEach(row.rails, id: \.self) { rail in
                Path { p in
                    p.move(to: CGPoint(x: x(rail.depth), y: 0))
                    p.addLine(to: CGPoint(x: x(rail.depth), y: h))
                }
                .stroke(Theme.link(rail.agent), lineWidth: 2)
            }
            if row.depth > 0, let by = row.by {
                Path { p in
                    let x = x(row.depth), r: CGFloat = 7
                    p.move(to: CGPoint(x: x, y: -4))
                    p.addLine(to: CGPoint(x: x, y: h / 2 - r))
                    p.addQuadCurve(to: CGPoint(x: x + r, y: h / 2), control: CGPoint(x: x, y: h / 2))
                    p.addLine(to: CGPoint(x: x + 13, y: h / 2))
                    if !row.last {
                        p.move(to: CGPoint(x: x, y: h / 2 - r))
                        p.addLine(to: CGPoint(x: x, y: h))
                    }
                }
                .stroke(Theme.link(by.agent), lineWidth: 2)
            }
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

struct SessionRow: View {
    @Bindable var vm: NotchViewModel
    var row: OverviewRow
    private var s: SessionInfo { row.session }
    @State private var hover = false

    /// 发起的写明派出几件；发起方不在这一列里时写明是谁派的
    private var link: String {
        [row.sent > 0 ? tr("notch.over.sent", ["n": row.sent]) : "",
         row.depth == 0 ? row.by.map { tr("notch.over.from", ["name": $0.displayName]) } ?? "" : ""]
            .filter { !$0.isEmpty }.joined(separator: " · ")
    }

    /// 谁派来的，悬停提示和读屏用
    private var source: String {
        guard let by = row.by else { return "" }
        return by.sessionTitle.isEmpty ? tr("notch.over.from", ["name": by.displayName])
            : tr("notch.over.fromIn", ["name": by.displayName, "title": by.sessionTitle])
    }

    var body: some View {
        HStack(spacing: 9) {
            AgentLogo(agent: s.agent, size: 18).frame(width: 22)
            VStack(alignment: .leading, spacing: 1) {
                Text(s.title).font(.system(size: 12.5, weight: .medium)).lineLimit(1)
                (Text(s.agent.displayName + (s.isLocal ? "" : " @ \(s.deviceName)"))
                    + Text(link.isEmpty ? "" : " · ") + Text(link).foregroundStyle(Theme.soft)
                    + Text(s.detail.isEmpty ? "" : " · \(s.detail)"))
                    .font(.system(size: 11.5)).foregroundStyle(Theme.dim).lineLimit(1)
            }
            Spacer(minLength: 4)
            Text(s.state.label).font(.system(size: 11)).foregroundStyle(Theme.state(s.state))
        }
        .padding(.horizontal, 8).padding(.vertical, 5)
        .background(RoundedRectangle(cornerRadius: 9).fill(.white.opacity(hover ? 0.07 : 0)))
        .onHover { hover = $0 }
        .contentShape(Rectangle())
        .onTapGesture { vm.jump(s.endpoint) }
        .padding(.leading, CGFloat(row.depth) * LinkLine.step)
        .background(LinkLine(row: row))
        .help([source, tr("notch.over.clickJump")].filter { !$0.isEmpty }.joined(separator: "\n"))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel([(s.isLocal ? tr("notch.over.sessionAria", ["title": s.title, "agent": s.agent.displayName, "state": s.state.label, "detail": s.detail]) : tr("notch.over.sessionAriaRemote", ["title": s.title, "agent": s.agent.displayName, "device": s.deviceName, "state": s.state.label, "detail": s.detail])), row.sent > 0 ? tr("notch.over.sent", ["n": row.sent]) : "", source].filter { !$0.isEmpty }.joined(separator: " "))
        .accessibilityAddTraits(.isButton)
        .accessibilityAction { vm.jump(s.endpoint) }
    }
}

/// 回信到了：谁答的、答给谁、任务、答话，跳回对话、知道了、转给指挥
struct ReplyView: View {
    @Bindable var vm: NotchViewModel

    var body: some View {
        if let r = vm.currentReply {
            VStack(alignment: .leading, spacing: 0) {
                HudHeader(title: r.unread ? tr("hud.state.reply") : tr("notch.over.reply")) {
                    TimelineView(.periodic(from: .now, by: 30)) { c in Text(TimeText.ago(r.at, now: c.date)) }
                }
                RouteLine(from: r.from, to: r.to, device: r.from.isLocal ? nil : r.from.deviceName)
                    .contentShape(Rectangle())
                    .onTapGesture { if r.canJump { vm.jump(r.from); vm.markRead(r); vm.collapse() } }
                    .help(r.canJump ? tr("notch.over.jumpReply") : "")
                Text(r.title).font(.system(size: 12)).foregroundStyle(Theme.dim).lineLimit(2).padding(.top, 6)
                ScrollView { Quote(text: Text(r.answer)) }
                    .frame(maxHeight: 160).fixedSize(horizontal: false, vertical: true)
                    .padding(.vertical, 8)
                    .accessibilityLabel(tr("notch.over.replyAria", ["text": r.answer]))
                let others = vm.model.replies.filter { $0.band != r.band && $0.unread }
                if !others.isEmpty {
                    HudHeader(title: tr("notch.over.moreReplies", ["n": others.count])) { EmptyView() }.padding(.top, 2)
                    ForEach(others.prefix(3)) { o in
                        Button { vm.replyBand = o.band } label: {
                            HStack(spacing: 6) {
                                AgentLogo(agent: o.from.agent, size: 14)
                                Text(o.title).lineLimit(1).foregroundStyle(Theme.mut)
                                Spacer()
                                Text(TimeText.ago(o.at, now: Date())).foregroundStyle(Theme.faint)
                            }.font(.system(size: 12)).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain).padding(.vertical, 3)
                    }
                }
                HudFooter(vm: vm, pause: false) {
                    if r.canJump {
                        Button { vm.jump(r.from); vm.markRead(r); vm.collapse() } label: { Label(tr("queue.btn.jump"), systemImage: "arrow.up.right") }
                            .buttonStyle(.hud())
                    }
                    Button(tr("notch.over.gotIt")) { vm.markRead(r); vm.collapse() }.buttonStyle(.hud(r.canForward ? .plain : .go))
                    if r.canForward { Button(tr("notch.over.toLead")) { vm.forward(r) }.buttonStyle(.hud(.go)) }
                }
            }
        } else {
            EmptyActions(vm: vm)
        }
    }
}
