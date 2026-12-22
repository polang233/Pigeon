import Foundation

/// 一个对象选过的模型和思考强度
struct ComposePick: Equatable {
    var model: String
    /// nil：这个模型不分思考强度，或由 magpie 的路由组决定
    var effort: Effort?
}

/// 快速派活的草稿。对象、发给哪个对话、写了一半的话、每个对象各记一份的模型和思考强度。
struct ComposeState: Equatable {
    var target: TargetKey?
    /// 手动点过对象：之后不再按建议自动换
    var manualTarget = false
    /// 空串是新开对话；否则发到这个已有对话
    var session = ""
    /// 本机新开对话时选的工作目录；空串用默认
    var cwd = ""
    var remoteProject: RemoteProjectPick?
    var draft = ""
    var picks: [TargetKey: ComposePick] = [:]
    /// 应用按分派规则建议的对象
    var suggestion: TargetKey?
    var blockedSuggestion: TargetKey?
    var smartChoices: [ComposeAdvice.Choice]?
    var sending = false
    var error: String?
    /// 刚发出的那件的脚环
    var sentBand: String?
}

/// 派活的规矩，照原型 store.js 的 hud 一节：换模型时原来那档没有就落到中间那档；没选过就用它在接入里配的。纯逻辑。
enum ComposeLogic {
    static func lookup(_ key: TargetKey, in data: ComposeData) -> (device: ComposeDevice, agent: ComposeAgent)? {
        guard let d = data.devices.first(where: { $0.id == key.device }),
              let a = d.agents.first(where: { $0.agent == key.agent }) else { return nil }
        return (d, a)
    }

    static func isSelectable(_ key: TargetKey, in data: ComposeData) -> Bool {
        lookup(key, in: data)?.agent.enabled ?? false
    }

    /// 中间那档：四档落到“中”，两档落到第一档，没有档为 nil
    static func midLevel(_ levels: [Effort]) -> Effort? {
        guard !levels.isEmpty else { return nil }
        return levels[(levels.count - 1) / 2]
    }

    static func levels(_ agent: ComposeAgent, model: String) -> [Effort] {
        guard let m = agent.models.first(where: { $0.id == model }), !m.routedByMagpie else { return [] }
        return m.efforts
    }

    static func isRouted(_ agent: ComposeAgent, model: String) -> Bool {
        agent.models.first(where: { $0.id == model })?.routedByMagpie ?? false
    }

    /// 没选过时：它在接入里配的模型（不在列表里就用第一个），思考强度不合这个模型就落到中间
    static func defaultPick(_ agent: ComposeAgent) -> ComposePick {
        let model = agent.models.contains(where: { $0.id == agent.defaultModel }) ? agent.defaultModel : (agent.models.first?.id ?? agent.defaultModel)
        let lv = levels(agent, model: model)
        let effort = agent.defaultEffort.flatMap { lv.contains($0) ? $0 : nil } ?? midLevel(lv)
        return ComposePick(model: model, effort: effort)
    }

    static func pick(_ s: ComposeState, for key: TargetKey, in data: ComposeData) -> ComposePick? {
        if let p = s.picks[key] { return p }
        return lookup(key, in: data).map { defaultPick($0.agent) }
    }

    /// 没有指定对象时优先本机。多台远程设备不能按清单顺序选一台。
    static func initialTarget(preferred: TargetKey?, in data: ComposeData) -> TargetKey? {
        if let p = preferred, isSelectable(p, in: data) { return p }
        if let d = data.defaultTarget, isSelectable(d, in: data) { return d }
        let choices = data.devices.compactMap { d in
            d.agents.first(where: { $0.enabled }).map { TargetKey(agent: $0.agent, device: d.id) }
        }
        return choices.first(where: { $0.device == "local" }) ?? (choices.count == 1 ? choices.first : nil)
    }

    /// 只在确定目的地时取一次单项目快照。刷新清单不能把草稿自动转到别处。
    private static func soleProject(_ key: TargetKey?, in data: ComposeData) -> RemoteProjectPick? {
        guard let key, let d = lookup(key, in: data)?.device, !d.isLocal,
              let projects = d.remoteProjects, projects.count == 1,
              let p = RemoteProject.options(projects).first else { return nil }
        return RemoteProjectPick(device: d.id, project: p, automatic: true)
    }

    /// 快捷键重开保留草稿，网页指定对象时按请求区分新开和续聊。
    static func open(_ s: inout ComposeState, target: TargetKey?, session: String?, in data: ComposeData) {
        guard !s.sending else { return }
        s.error = nil
        s.sentBand = nil
        let previous = s.target
        if let t = target {
            // 保留旧的本机空白面板行为，但不能把定向请求回退到其他设备。
            if t.device == "local", previous?.device == "local", s.draft.isEmpty, session == nil,
               !isSelectable(t, in: data) { return }
            s.target = t
            s.manualTarget = true
            s.session = ""
        } else if s.target == nil {
            s.target = initialTarget(preferred: nil, in: data)
            s.manualTarget = false
            s.session = ""
        }
        if let session { s.session = session }
        // 手选项目跟随有正文的草稿，不作为下一单的默认项目。
        if previous != s.target || s.draft.isEmpty {
            s.remoteProject = soleProject(s.target, in: data)
        }
    }

    static func sessionValid(_ s: ComposeState, in data: ComposeData) -> Bool {
        guard !s.session.isEmpty else { return true }
        guard let t = s.target, let a = lookup(t, in: data)?.agent else { return false }
        return a.sessions.contains { $0.id == s.session }
    }

    /// 手动选了对象：不再按建议自动换；换了对象就不是发给原来那个对话了
    static func selectTarget(_ s: inout ComposeState, _ key: TargetKey, in data: ComposeData) {
        guard isSelectable(key, in: data) else { return }
        if s.target != key {
            s.session = ""
            s.remoteProject = soleProject(key, in: data)
        }
        s.target = key
        s.manualTarget = true
        s.error = nil
    }

    static func selectModel(_ s: inout ComposeState, _ model: String, in data: ComposeData) {
        guard let t = s.target, let a = lookup(t, in: data)?.agent, a.models.contains(where: { $0.id == model }) else { return }
        var p = pick(s, for: t, in: data) ?? defaultPick(a)
        p.model = model
        let lv = levels(a, model: model)
        if let e = p.effort, lv.contains(e) {} else { p.effort = midLevel(lv) }
        s.picks[t] = p
    }

    static func selectEffort(_ s: inout ComposeState, _ effort: Effort, in data: ComposeData) {
        guard let t = s.target, let a = lookup(t, in: data)?.agent, var p = pick(s, for: t, in: data) else { return }
        guard levels(a, model: p.model).contains(effort) else { return }
        p.effort = effort
        s.picks[t] = p
    }

    static func selectSession(_ s: inout ComposeState, _ id: String, in data: ComposeData) {
        guard id.isEmpty || (s.target.flatMap { lookup($0, in: data) }?.agent.sessions.contains { $0.id == id } ?? false) else { return }
        s.session = id
        s.error = nil
    }

    static func projectLabel(_ project: RemoteProject, among projects: [RemoteProject]) -> String {
        let name = project.name.trimmingCharacters(in: .whitespacesAndNewlines)
        let path = project.path.trimmingCharacters(in: .whitespacesAndNewlines)
        let title = [name, path == name ? "" : path].filter { !$0.isEmpty }.joined(separator: " · ")
        if title.isEmpty { return project.id }
        let duplicate = projects.contains { $0.id != project.id && $0.name == project.name && $0.path == project.path }
        return duplicate ? "\(title) · \(project.id)" : title
    }

    static func selectProject(_ s: inout ComposeState, _ pick: RemoteProjectPick, in data: ComposeData) {
        guard s.session.isEmpty, let t = s.target, let d = lookup(t, in: data)?.device, !d.isLocal,
              pick.matches(device: d.id, projects: d.remoteProjects ?? []) else { return }
        s.remoteProject = pick
        s.manualTarget = true
        s.error = nil
    }

    static func selectCwd(_ s: inout ComposeState, _ path: String, in data: ComposeData) {
        guard path.isEmpty || data.projects.contains(where: { $0.path == path }) else { return }
        s.cwd = path
    }

    /// 跨设备建议只显示切换按钮，避免打字时把草稿自动改投另一台电脑。
    static func applySuggestion(_ s: inout ComposeState, _ key: TargetKey?, in data: ComposeData) {
        let k = key.flatMap { isSelectable($0, in: data) ? $0 : nil }
        s.suggestion = k
        if let k, !s.manualTarget, s.session.isEmpty, s.target != k, s.target?.device == k.device {
            s.target = k
            s.remoteProject = soleProject(k, in: data)
        }
    }

    /// 发不出去的原因；能发返回 nil
    static func blockReason(_ s: ComposeState, in data: ComposeData) -> String? {
        guard let t = s.target, let (d, a) = lookup(t, in: data) else { return tr("compose.pickTarget") }
        if !a.enabled { return a.disabledReason.isEmpty ? tr("compose.cantPick", ["name": a.agent.displayName]) : a.disabledReason }
        if !d.online { return tr("compose.offline", ["name": d.name]) }
        guard sessionValid(s, in: data) else { return tr("compose.sessionGone") }
        if !d.isLocal && s.session.isEmpty {
            let projects = d.remoteProjects ?? []
            guard s.remoteProject?.matches(device: d.id, projects: projects) == true else {
                if RemoteProject.options(projects).isEmpty { return tr("compose.noRemoteProject") }
                return s.remoteProject == nil ? tr("compose.pickProject") : tr("compose.projectChanged")
            }
        }
        if s.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return tr("compose.needText") }
        return nil
    }

    /// 选中的那家暂时停用中：直接能显示的一句；没停用返回 nil
    static func snoozeNote(_ s: ComposeState, in data: ComposeData) -> String? {
        guard let t = s.target, let a = lookup(t, in: data)?.agent, a.enabled, !a.snoozed.isEmpty else { return nil }
        return tr("snooze.ask.title", ["names": a.agent.displayName]) + " · " + a.snoozed
    }

    /// 底下那一句：发到哪、跨设备还要不要确认
    static func footer(_ s: ComposeState, in data: ComposeData) -> String {
        guard let t = s.target, let (d, _) = lookup(t, in: data) else { return tr("compose.pickTarget") }
        if !d.online { return tr("compose.offline", ["name": d.name]) }
        let base = s.session.isEmpty ? (d.isLocal ? tr("compose.localNew") : tr("compose.crossNew")) : tr("compose.toSession")
        return (!d.isLocal && data.crossNeedsConfirm) ? tr("compose.confirmLater", ["base": base]) : base
    }

    /// 标题：快速派活、发给「某个对话」
    static func title(_ s: ComposeState, in data: ComposeData) -> String {
        if !s.session.isEmpty, let t = s.target, let a = lookup(t, in: data)?.agent,
           let ref = a.sessions.first(where: { $0.id == s.session }) {
            return tr("compose.titleTo", ["title": ref.title])
        }
        return tr("hud.state.compose")
    }

    static func request(_ s: ComposeState, in data: ComposeData) -> SendRequest? {
        guard blockReason(s, in: data) == nil, let t = s.target, let found = lookup(t, in: data), let p = pick(s, for: t, in: data) else { return nil }
        let cwd = (s.session.isEmpty && found.device.isLocal) ? s.cwd : ""
        return SendRequest(to: t, session: s.session, text: s.draft.trimmingCharacters(in: .whitespacesAndNewlines),
                           model: p.model, effort: p.effort, cwd: cwd,
                           remoteProject: s.session.isEmpty && !found.device.isLocal ? s.remoteProject : nil)
    }

    /// 发出的对象在别的电脑上
    static func isCross(_ s: ComposeState, in data: ComposeData) -> Bool {
        guard let t = s.target, let d = lookup(t, in: data)?.device else { return false }
        return !d.isLocal
    }
}
