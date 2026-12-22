import SwiftUI

/// 快速派活：按设备选对象，选新开对话还是发到已有对话，选模型和思考强度，写一句，发出
struct ComposeView: View {
    @Bindable var vm: NotchViewModel
    @FocusState private var fieldFocused: Bool
    private let labelWidth: CGFloat = 72
    private let columnGap: CGFloat = 10

    var body: some View {
        let data = vm.model.compose
        let s = vm.compose
        // 给左右内边距、设备名和列间距留位置，长标题和模型列表留在第二列内。
        let fieldWidth = min(310, vm.expandedWidth - 2 * NotchGeometry.contentInset - labelWidth - columnGap)
        VStack(alignment: .leading, spacing: 0) {
            HudHeader(title: ComposeLogic.title(s, in: data)) { EmptyView() }
            Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: columnGap, verticalSpacing: 7) {
                ForEach(data.devices) { d in
                    GridRow {
                        label(d.online ? d.name : tr("compose.nameOffline", ["name": d.name]))
                        FlowChips(spacing: 6, maxWidth: fieldWidth) {
                            ForEach(d.agents, id: \.agent) { a in
                                TargetChip(agent: a, selected: s.target == TargetKey(agent: a.agent, device: d.id)) {
                                    ComposeLogic.selectTarget(&vm.compose, TargetKey(agent: a.agent, device: d.id), in: data)
                                }
                            }
                        }
                    }
                }
                if let t = s.target, let found = ComposeLogic.lookup(t, in: data) {
                    let agent = found.agent
                    let missingSession = !ComposeLogic.sessionValid(s, in: data)
                    if !agent.sessions.isEmpty || missingSession {
                        GridRow {
                            label(tr("compose.sendTo"))
                            Picker(tr("compose.sendTo"), selection: Binding(get: { vm.compose.session },
                                                            set: { ComposeLogic.selectSession(&vm.compose, $0, in: data) })) {
                                if missingSession { Text(tr("compose.sessionGone")).tag(s.session).disabled(true) }
                                Text(tr("compose.newSession")).tag("")
                                // 标题太长的截一下：这个下拉的宽度跟着最长的那一项走，不截会把面板撑宽
                                ForEach(agent.sessions) { r in
                                    Text(tr("compose.existing", ["title": r.title.count > 22 ? String(r.title.prefix(22)) + "…" : r.title])).tag(r.id)
                                }
                            }
                            .labelsHidden().pickerStyle(.menu).controlSize(.small).frame(maxWidth: fieldWidth, alignment: .leading)
                            .accessibilityLabel(tr("compose.sendTo.aria"))
                        }
                    }
                    if s.session.isEmpty, found.device.isLocal, !data.projects.isEmpty {
                        GridRow {
                            label(tr("compose.folder"))
                            Picker(tr("compose.folder"), selection: Binding(get: { vm.compose.cwd },
                                                            set: { ComposeLogic.selectCwd(&vm.compose, $0, in: data) })) {
                                Text(tr("compose.folder.default")).tag("")
                                ForEach(data.projects) { p in
                                    Text(p.name.count > 26 ? String(p.name.prefix(26)) + "…" : p.name).tag(p.path)
                                }
                            }
                            .labelsHidden().pickerStyle(.menu).controlSize(.small).frame(maxWidth: fieldWidth, alignment: .leading)
                            .accessibilityLabel(tr("compose.folder.aria"))
                        }
                    }
                    if s.session.isEmpty, !found.device.isLocal {
                        GridRow {
                            label(tr("compose.project"))
                            remoteProject(found.device, width: fieldWidth)
                        }
                    }
                    let pick = ComposeLogic.pick(s, for: t, in: data)
                    if agent.viaACP {
                        GridRow {
                            label("ACP")
                            Text(tr("compose.acpHint")).font(.system(size: 11)).foregroundStyle(Theme.soft)
                                .fixedSize(horizontal: false, vertical: true).frame(maxWidth: fieldWidth, alignment: .leading)
                        }
                    } else {
                        GridRow {
                            label(tr("compose.model"))
                            FlowChips(spacing: 5, maxWidth: fieldWidth) {
                                ForEach(agent.models) { m in
                                    ModelChip(model: m, selected: pick?.model == m.id) {
                                        ComposeLogic.selectModel(&vm.compose, m.id, in: data)
                                    }
                                    .frame(maxWidth: fieldWidth, alignment: .leading)
                                }
                            }
                        }
                    }
                    // magpie 的路由组自己定思考强度，这一行就不出现
                    if !agent.viaACP && !ComposeLogic.isRouted(agent, model: pick?.model ?? "") {
                        GridRow {
                            label(tr("compose.effort"))
                            EffortPicker(levels: ComposeLogic.levels(agent, model: pick?.model ?? ""), current: pick?.effort) {
                                ComposeLogic.selectEffort(&vm.compose, $0, in: data)
                            }
                        }
                    }
                }
            }
            .disabled(s.sending)
            TextField(tr("compose.placeholder"), text: Binding(get: { vm.compose.draft }, set: { vm.draftChanged($0) }), axis: .vertical)
                .textFieldStyle(.plain)
                .lineLimit(1...5)
                .font(.system(size: 13))
                .padding(.horizontal, 10).padding(.vertical, 8)
                .background(RoundedRectangle(cornerRadius: 10).fill(Theme.well))
                .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(.white.opacity(0.12)))
                .focused($fieldFocused)
                .onSubmit { vm.send() }
                .disabled(s.sending)
                .padding(.top, 10).padding(.bottom, 8)
                .accessibilityLabel(tr("compose.text.aria"))
            suggestion.disabled(s.sending)
            let snoozed = ComposeLogic.snoozeNote(s, in: data)
            if let snoozed, s.sentBand == nil, s.blockedSuggestion != s.target {
                Label(snoozed, systemImage: "pause.circle").font(.system(size: 11.5)).foregroundStyle(Theme.soft)
                    .fixedSize(horizontal: false, vertical: true).padding(.bottom, 6)
            }
            if let e = s.error ?? (s.target.flatMap { ComposeLogic.lookup($0, in: data) } == nil ? tr("compose.pickTarget") : nil) {
                Label(e, systemImage: "exclamationmark.triangle.fill").font(.system(size: 11.5)).foregroundStyle(Theme.red)
                    .padding(.bottom, 6)
            } else if s.sentBand != nil {
                Label(tr("compose.sent"), systemImage: "checkmark").font(.system(size: 11.5)).foregroundStyle(Theme.go).padding(.bottom, 6)
            }
            HudFooter(vm: vm, pause: false) {
                Button(tr("common.cancel")) { vm.collapse() }.buttonStyle(.hud())
                Button { vm.send(snoozeOK: snoozed != nil) } label: { Label(s.sending ? tr("compose.sending") : snoozed != nil ? tr("snooze.ask.once") : tr("compose.send"), systemImage: "paperplane.fill") }
                    .buttonStyle(.hud(.go))
                    .disabled(s.sending || ComposeLogic.blockReason(s, in: data) != nil)
                    // 发到哪、要不要先确认，放在悬停提示里
                    .help(ComposeLogic.blockReason(s, in: data) ?? tr("compose.footerHelp", ["footer": ComposeLogic.footer(s, in: data)]))
            }
        }
        .onAppear { if vm.machine.keyAllowed { fieldFocused = true } }
        .onChange(of: vm.machine.keyAllowed) { _, k in if k { fieldFocused = true } }
    }

    @ViewBuilder private func remoteProject(_ device: ComposeDevice, width: CGFloat) -> some View {
        let projects = device.remoteProjects ?? []
        let options = RemoteProject.options(projects)
        let choice = vm.compose.remoteProject
        let selected = choice.flatMap { $0.matches(device: device.id, projects: projects) ? $0.project : nil }
        let name = device.name
        let title = selected.map { ComposeLogic.projectLabel($0, among: options) }
            ?? (choice == nil ? tr("compose.pickProject") : tr("compose.projectChanged"))
        let destination = HStack(spacing: 5) {
            Text(name).truncationMode(.middle).frame(maxWidth: width * 0.35, alignment: .leading)
            Text("›").foregroundStyle(Theme.mut)
            Text(title).truncationMode(.middle)
        }
        .lineLimit(1).font(.system(size: 11.5))
        .help("\(name) · \(title)")
        .accessibilityElement(children: .combine)

        if options.isEmpty {
            VStack(alignment: .leading, spacing: 2) {
                Text("\(name) · " + tr("compose.noRemoteProject"))
                    .font(.system(size: 11.5)).foregroundStyle(Theme.soft)
                Button(tr("conn.setup.goChan")) { vm.openMain(.tasks) }.buttonStyle(.hud(.link))
            }
            .frame(maxWidth: width, alignment: .leading)
        } else if options.count == 1 && selected != nil {
            destination.frame(maxWidth: width, alignment: .leading)
        } else {
            Menu {
                ForEach(options) { project in
                    Button {
                        let pick = RemoteProjectPick(device: device.id, project: project)
                        ComposeLogic.selectProject(&vm.compose, pick, in: vm.model.compose)
                    } label: {
                        let text = ComposeLogic.projectLabel(project, among: options)
                        if project == selected { Label(text, systemImage: "checkmark") } else { Text(text) }
                    }
                }
            } label: { destination }
            .controlSize(.small)
            .frame(maxWidth: width, alignment: .leading)
            .accessibilityLabel("\(name) · \(title)")
        }
    }

    private func label(_ t: String) -> some View {
        Text(t).font(.system(size: 11)).foregroundStyle(Color(hex: 0x7d7f88)).lineLimit(1)
            .truncationMode(.middle).help(t)
            .frame(maxWidth: labelWidth, alignment: .trailing)
            .gridColumnAlignment(.trailing)
    }

    @ViewBuilder private var suggestion: some View {
        let data = vm.model.compose
        if data.smartEnabled, let choices = vm.compose.smartChoices {
            if choices.isEmpty {
                Text(tr("smart.none")).font(.system(size: 11.5)).foregroundStyle(Theme.soft)
            } else {
                ForEach(Array(choices.enumerated()), id: \.element.target) { index, choice in
                    let title = tr(index == 0 ? "smart.first" : "smart.backup") + " · " + choice.target.agent.displayName
                    VStack(alignment: .leading, spacing: 2) {
                        if choice.target != vm.compose.target,
                           ComposeLogic.isSelectable(choice.target, in: data),
                           ComposeLogic.lookup(choice.target, in: data)?.agent.snoozed.isEmpty == true {
                            Button(title) { ComposeLogic.selectTarget(&vm.compose, choice.target, in: data) }.buttonStyle(.hud(.link))
                        } else {
                            Text(title).font(.system(size: 11.5, weight: .semibold))
                        }
                        Text(choice.reason).font(.system(size: 11.5)).foregroundStyle(Theme.soft)
                    }
                    .fixedSize(horizontal: false, vertical: true).padding(.bottom, 5)
                }
            }
        }
        if let key = vm.compose.blockedSuggestion, let agent = ComposeLogic.lookup(key, in: data)?.agent, !agent.snoozed.isEmpty {
            Label(tr("snooze.try.none", ["original": agent.agent.displayName, "detail": agent.snoozed]), systemImage: "pause.circle")
                .font(.system(size: 11.5)).foregroundStyle(Theme.soft).fixedSize(horizontal: false, vertical: true)
                .padding(.bottom, 6)
        }
        if let k = vm.compose.suggestion, let found = ComposeLogic.lookup(k, in: data) {
            let name = found.agent.agent.displayName + (found.device.isLocal ? "" : " @ \(found.device.name)")
            if k != vm.compose.target {
                Button { ComposeLogic.selectTarget(&vm.compose, k, in: data) } label: { Label(tr("compose.switchTo", ["name": name]), systemImage: "arrow.triangle.branch") }
                    .buttonStyle(.hud(.link))
                    .padding(.bottom, 6)
            }
        }
    }
}

/// 对象：logo 加短名；不能选的压暗，悬停写原因
struct TargetChip: View {
    var agent: ComposeAgent
    var selected: Bool
    var action: () -> Void
    @State private var hover = false

    var body: some View {
        Button(action: action) {
            HStack(spacing: 5) {
                AgentLogo(agent: agent.agent, size: 14)
                Text(agent.agent.shortName)
            }
            .font(.system(size: 12))
            .foregroundStyle(Theme.soft)
            .padding(.leading, 5).padding(.trailing, 9).padding(.vertical, 3)
            .background(Capsule().fill(selected ? Theme.chipOn : .white.opacity(hover ? 0.06 : 0)))
            .overlay(Capsule().strokeBorder(selected ? .clear : Theme.line))
            .opacity(agent.enabled ? 1 : 0.5)
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .disabled(!agent.enabled)
        .onHover { hover = $0 }
        .help(agent.enabled ? agent.agent.displayName : agent.disabledReason)
        .accessibilityLabel(agent.enabled ? agent.agent.displayName : tr("compose.agentDisabled", ["name": agent.agent.displayName, "reason": agent.disabledReason]))
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

struct ModelChip: View {
    var model: ModelOption
    var selected: Bool
    var action: () -> Void
    @State private var hover = false

    var body: some View {
        Button(action: action) {
            Text(model.id)
                .font(.system(size: 11.5, design: .monospaced))
                .lineLimit(1).truncationMode(.middle)
                .foregroundStyle(selected ? Color(hex: 0x0b0b0d) : Theme.mut)
                .padding(.horizontal, 8).padding(.vertical, 2)
                .background(RoundedRectangle(cornerRadius: 7).fill(selected ? Theme.text : .white.opacity(hover ? 0.08 : 0)))
                .overlay(RoundedRectangle(cornerRadius: 7)
                    .strokeBorder(selected ? .clear : Theme.line, style: StrokeStyle(lineWidth: 1, dash: model.routedByMagpie ? [3, 2] : [])))
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hover = $0 }
        .help(model.note)
        .accessibilityLabel(tr("compose.model.aria", ["id": model.id]))
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

/// 思考强度：和节点上一样的竖条，点第几格就是哪一档
struct EffortPicker: View {
    var levels: [Effort]
    var current: Effort?
    var pick: (Effort) -> Void

    var body: some View {
        if levels.isEmpty {
            Text(tr("compose.noEffort")).font(.system(size: 11.5)).foregroundStyle(Color(hex: 0x7d7f88))
        } else {
            let ci = current.flatMap { levels.firstIndex(of: $0) } ?? -1
            HStack(alignment: .bottom, spacing: 2) {
                ForEach(Array(levels.enumerated()), id: \.element) { i, l in
                    Button { pick(l) } label: {
                        RoundedRectangle(cornerRadius: 1.5)
                            .fill(i <= ci ? Theme.text : .white.opacity(0.2))
                            .frame(width: 5, height: CGFloat(5 + l.bars * 3))
                            .padding(.horizontal, 2).padding(.bottom, 2)
                            .frame(height: 20, alignment: .bottom)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .help(l.label)
                    .accessibilityLabel(tr("compose.effort.aria", ["label": l.label]))
                    .accessibilityAddTraits(l == current ? .isSelected : [])
                }
                Text(current?.label ?? "").font(.system(size: 11.5)).foregroundStyle(Theme.mut).padding(.leading, 5).padding(.bottom, 3)
            }
        }
    }
}

/// 一排放不下就折行
struct FlowChips: Layout {
    var spacing: CGFloat = 6
    /// 最宽占多少。面板的宽度是按内容量出来的，不设上限的话，模型一多就排成一长行，把面板撑得比屏幕上那块还宽
    var maxWidth: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let maxW = min(proposal.width ?? .infinity, maxWidth)
        var x: CGFloat = 0, y: CGFloat = 0, row: CGFloat = 0, widest: CGFloat = 0
        for v in subviews {
            let s = v.sizeThatFits(.unspecified)
            if x > 0 && x + s.width > maxW { y += row + spacing; x = 0; row = 0 }
            x += s.width + spacing
            row = max(row, s.height)
            widest = max(widest, x - spacing)
        }
        return CGSize(width: min(widest, maxW), height: y + row)
    }

    func placeSubviews(in b: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var x = b.minX, y = b.minY, row: CGFloat = 0
        for v in subviews {
            let s = v.sizeThatFits(.unspecified)
            if x > b.minX && x + s.width > b.maxX { y += row + spacing; x = b.minX; row = 0 }
            v.place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(s))
            x += s.width + spacing
            row = max(row, s.height)
        }
    }
}
