import SwiftUI

/// 等你处理的一队：每件一行，选中的那件展开；底下是全部暂停
struct QueueView: View {
    @Bindable var vm: NotchViewModel
    @FocusState private var focus: QueueButton?

    var body: some View {
        let m = vm.model
        VStack(alignment: .leading, spacing: 0) {
            if m.queue.isEmpty && m.prompts.isEmpty {
                EmptyActions(vm: vm)
            } else {
                HudHeader(title: tr("notch.queue.title", ["n": m.waitingCount])) { EmptyView() }
                    .help(m.queue.isEmpty ? "" : tr("notch.queue.keys"))
                ForEach(m.prompts) { p in PromptRow(vm: vm, prompt: p) }
                ScrollViewReader { proxy in
                    ScrollView {
                        VStack(spacing: 4) {
                            ForEach(m.queue) { item in
                                QueueRow(vm: vm, item: item, selected: vm.cursor.selectedID == item.id, focus: $focus).id(item.id)
                            }
                        }
                    }
                    .frame(maxHeight: 420)
                    .fixedSize(horizontal: false, vertical: true)
                    .onChange(of: vm.cursor.selectedID) { _, id in
                        guard let id else { return }
                        withAnimation(vm.reduceMotion ? nil : .easeOut(duration: 0.15)) { proxy.scrollTo(id) }
                    }
                }
                HudFooter(vm: vm) {
                    Button(tr("notch.open")) { vm.openMain(.tasks) }.buttonStyle(.hud())
                }
            }
        }
        .onChange(of: focus) { _, f in vm.focusedButton = f }
    }
}

struct PauseButton: View {
    @Bindable var vm: NotchViewModel
    var body: some View {
        let p = vm.model.paused
        Button { vm.setPaused(!p) } label: { Label(p ? tr("common.resume") : tr("common.pauseAll"), systemImage: p ? "play.fill" : "pause.fill") }
            .buttonStyle(.hud(p ? .go : .no))
            .help(p ? tr("common.resume.tip") : tr("common.pauseAll.tip"))
    }
}

/// 一行：类别、谁发给谁、一句话、时间；选中时下面展开
struct QueueRow: View {
    @Bindable var vm: NotchViewModel
    var item: QueueItem
    var selected: Bool
    var focus: FocusState<QueueButton?>.Binding
    @State private var hover = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button { vm.select(item) } label: { head }
                .buttonStyle(.plain)
                .accessibilityLabel(QueueA11y.rowLabel(item, now: Date()))
                .accessibilityHint(selected ? tr("notch.queue.rowKeys") : tr("notch.queue.select"))
                .accessibilityAddTraits(selected ? .isSelected : [])
            if selected {
                QueueDetail(vm: vm, item: item, focus: focus)
                    .onAppear { if vm.cursor.selectedID == item.id { vm.displayedQueueID = item.id } }
                    .onDisappear { if vm.displayedQueueID == item.id { vm.displayedQueueID = nil } }
                    .padding(.horizontal, 10).padding(.bottom, 10)
            }
        }
        .background(RoundedRectangle(cornerRadius: 11, style: .continuous)
            .fill(.white.opacity(selected ? 0.07 : (hover ? 0.05 : 0))))
        .overlay(RoundedRectangle(cornerRadius: 11, style: .continuous)
            .strokeBorder(.white.opacity(selected ? 0.1 : 0), lineWidth: 1))
        .onHover { hover = $0 }
    }

    private var head: some View {
        HStack(spacing: 6) {
            KindBadge(kind: item.kind)
            AgentLogo(agent: item.from.agent, size: 16)
            Text("→").foregroundStyle(Theme.arrow)
            HStack(spacing: 2) {
                if item.kind == .split {
                    ForEach(Array(item.parts.enumerated()), id: \.offset) { _, p in AgentLogo(agent: p.to.agent, size: 16) }
                } else {
                    AgentLogo(agent: item.to.agent, size: 16)
                }
            }
            Text(Secrets.masked(item.preview)).foregroundStyle(Theme.mut).lineLimit(1).truncationMode(.tail)
            Spacer(minLength: 4)
            TimelineView(.periodic(from: .now, by: 1)) { c in
                if let d = item.deadline {
                    Text(TimeText.countdownShort(d, now: c.date)).foregroundStyle(Theme.red).monospacedDigit()
                } else {
                    Text(TimeText.ago(item.created, now: c.date)).foregroundStyle(Theme.faint)
                }
            }
            .font(.system(size: 11))
        }
        .font(.system(size: 12.5))
        .padding(.horizontal, 9).padding(.vertical, 7)
        .contentShape(Rectangle())
    }
}

struct KindBadge: View {
    var kind: QueueKind
    var body: some View {
        Text(kind.label)
            .font(.system(size: 10.5))
            .padding(.horizontal, 6)
            .frame(height: 17)
            .foregroundStyle(kind == .cross ? Theme.red : Theme.mut)
            .background(RoundedRectangle(cornerRadius: 5).fill(kind == .cross ? Theme.redBg : .white.opacity(0.1)))
    }
}

/// 展开的那件
struct QueueDetail: View {
    @Bindable var vm: NotchViewModel
    var item: QueueItem
    var focus: FocusState<QueueButton?>.Binding

    var body: some View {
        let mode = vm.model.settings.secrets
        VStack(alignment: .leading, spacing: 0) {
            switch item.kind {
            case .cross:
                RouteLine(from: item.from, to: item.to, device: item.to.deviceName).padding(.top, 2)
                if !item.from.isLocal {
                    Text(tr("conn.ssh.incoming", ["name": item.from.deviceName]))
                        .font(.system(size: 11.5)).foregroundStyle(Theme.soft).padding(.top, 4)
                }
                projectLabel
                fullText(mode)
                if let note = Secrets.note(kinds: item.secrets, found: Secrets.find(in: item.text).count, mode: mode) {
                    Label(note, systemImage: "key.fill")
                        .font(.system(size: 11.5)).foregroundStyle(mode == .mask ? Theme.maskedFg : Theme.red)
                        .padding(.bottom, 6)
                }
            case .relay:
                Text(whoLine("notch.queue.relay", item))
                    .font(.system(size: 12.5)).foregroundStyle(Theme.soft).padding(.top, 2)
                fullText(mode)
            case .edit:
                Text(whoLine("notch.queue.edit", item))
                    .font(.system(size: 12.5)).foregroundStyle(Theme.soft).padding(.top, 2)
                projectLabel
                fullText(mode)
            case .split:
                Text(tr("notch.queue.split", ["title": item.from.sessionTitle.isEmpty ? item.preview : item.from.sessionTitle, "n": item.parts.count]))
                    .font(.system(size: 12.5)).foregroundStyle(Theme.soft).padding(.top, 2)
                VStack(spacing: 4) {
                    ForEach(Array(item.parts.enumerated()), id: \.offset) { _, p in
                        HStack(spacing: 7) {
                            AgentLogo(agent: p.to.agent, size: 16)
                            Text(p.to.agent == .unknown ? p.to.displayName : p.to.agent.shortName).fontWeight(.medium)
                            Text(p.preview).foregroundStyle(Theme.mut).lineLimit(1)
                            Spacer(minLength: 0)
                        }
                        .font(.system(size: 12.5))
                        .padding(.horizontal, 8).padding(.vertical, 6)
                        .background(RoundedRectangle(cornerRadius: 8).fill(Theme.well))
                        .accessibilityElement(children: .combine)
                    }
                }
                .padding(.vertical, 8)
            }
            buttons(mode)
        }
    }

    @ViewBuilder private var projectLabel: some View {
        if !item.project.isEmpty {
            Label(item.project, systemImage: "folder")
                .font(.system(size: 11.5)).foregroundStyle(Theme.soft)
                .lineLimit(1).truncationMode(.middle).help(item.project).padding(.top, 4)
        }
    }

    @ViewBuilder private func fullText(_ mode: SecretsMode) -> some View {
        let body = item.text.isEmpty ? item.preview : item.text
        ScrollView {
            SecretText.render(body, mode: mode)
                .font(.system(size: 12.5)).foregroundStyle(Theme.soft)
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 11).padding(.vertical, 9)
        }
        .frame(maxHeight: 140)
        .fixedSize(horizontal: false, vertical: true)
        .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Theme.well))
        .padding(.top, 7).padding(.bottom, 8)
        .accessibilityLabel(tr("notch.queue.textAria", ["text": mode == .off ? body : Secrets.masked(body)]))
        if QueueLogic.isCut(item) {
            Label(tr("notch.queue.cut", ["total": item.chars, "got": item.text.unicodeScalars.count]), systemImage: "exclamationmark.triangle.fill")
                .font(.system(size: 11.5)).foregroundStyle(Theme.red)
                .padding(.bottom, 6)
        }
    }

    @ViewBuilder private func buttons(_ mode: SecretsMode) -> some View {
        let set = QueueLogic.buttons(for: item, mode: mode, now: Date())
        let leading = ForEach(set.leading, id: \.self) { b in button(b) }
        let trailing = ForEach(set.trailing, id: \.self) { b in button(b) }
        // 放不下时把跳转和放行分两行，保留“原样”和“打码”的完整区别。
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 4) {
                leading
                Spacer(minLength: 4)
                trailing
            }
            VStack(spacing: 4) {
                HStack(spacing: 4) { leading; Spacer(minLength: 0) }
                HStack(spacing: 4) { Spacer(minLength: 0); trailing }
            }
        }
    }

    private func button(_ b: QueueButton) -> some View {
        let title = QueueLogic.title(b, kind: item.kind)
        let style: HudButtonStyle.Kind = switch b {
        case .jump, .autoRelay: .link
        case .block: .no
        case .release, .releaseMasked: .go
        case .releaseRaw: .plain
        }
        return Button {
            if let e = NSApp.currentEvent, e.type == .leftMouseUp, e.clickCount > 1 { return }
            vm.press(b, on: item)
        } label: {
            if b == .jump { Label(title, systemImage: "arrow.up.right") } else { Text(title) }
        }
        .buttonStyle(.hud(style))
        .focused(focus, equals: b)
        .help(b == .autoRelay ? tr("notch.queue.autoRelay.tip") : "")
    }
}

/// 转派、改文件那件的说明：“Codex（某对话）想把这件转给 Claude Code @ CHEN”，对象加粗
private func whoLine(_ key: String, _ item: QueueItem) -> AttributedString {
    let who = item.from.sessionTitle.isEmpty ? item.from.displayName : tr("notch.queue.fromIn", ["name": item.from.displayName, "title": item.from.sessionTitle])
    let marker = "\u{1}"
    let line = tr(key, ["from": who, "to": marker])
    var out = AttributedString()
    let pieces = line.components(separatedBy: marker)
    for (i, p) in pieces.enumerated() {
        out += AttributedString(p)
        if i < pieces.count - 1 { var b = AttributedString(item.to.whoText); b.font = .system(size: 12.5, weight: .semibold); out += b }
    }
    return out
}

/// 读给 VoiceOver 听的句子，以及跨设备那件的说明行
enum QueueA11y {
    static func rowLabel(_ item: QueueItem, now: Date) -> String {
        var to = item.kind == .split ? L10n.list(item.parts.map(\.to.displayName)) : item.to.whoText
        if item.kind == .cross || item.kind == .edit, !item.project.isEmpty { to += " · " + item.project }
        let when = item.kind == .cross ? item.deadline.map { TimeText.countdownShort($0, now: now) } : nil
        let from = item.from.isLocal ? item.from.displayName : item.from.displayName + " · " + item.from.deviceName
        let s = tr("notch.queue.rowAria", ["kind": item.kind.label, "from": from, "to": to, "preview": Secrets.masked(item.preview), "when": when ?? TimeText.ago(item.created, now: now)])
        return s
    }

    /// 跨设备：带几个文件、多少上下文、倒计时
    static func crossNote(_ item: QueueItem, now: Date) -> String {
        var parts: [String] = []
        parts.append(item.files.isEmpty ? tr("notch.queue.noFiles") : tr("notch.queue.files", ["n": item.files.count]))
        if item.chars > 0 { parts.append(tr("notch.queue.chars", ["n": item.chars])) }
        if let t = item.contextTokens { parts.append(TimeText.tokens(t)) }
        if let d = item.deadline { parts.append(TimeText.countdownLong(d, now: now)) }
        return parts.joined(separator: " · ")
    }
}
