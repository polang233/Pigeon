import AppKit
import PigeonNotch

/// 把本机服务的数据喂给原生刘海，把刘海上的操作交回本机服务。
///
/// 刘海那个包（mac/Notch）不认识本机服务，只认 `NotchModel` 和 `NotchActions`。这里负责两边的翻译：
/// 设备和对话来自 `GET /api/lofts` 那份数据，等你的一队来自 `GET /api/queue`，在路上的消息、回信、
/// 等你批准的对话来自 `Watch.Snapshot`，其余读设置。任何一样变了就整份重算一次，交给 `notch.update`。
@MainActor
final class NotchBridge {
    let notch: NotchController
    private let hub: Hub
    /// 打开主窗口；参数是要翻到的页（空串就是不翻页）
    private let showWindow: (String) -> Void

    private var lofts: [[String: Any]] = []
    private var queue: [[String: Any]] = []
    private var snapshot = Watch.Snapshot()
    private var agents: Agents?
    private var settings: [String: Any] = [:]
    private var codexModels: [Settings.CodexModel] = []
    /// 每个对话的附加信息（经哪条路、工作目录），跳回对话时用
    private var sessionMeta: [String: (via: String, cwd: String)] = [:]
    /// 在刘海上看过的回信（只记在内存里）
    private var readBands: Set<String> = []
    private var rebuildPending = false

    /// 菜单栏图标上要挂的数字变了
    var onBadge: ((Int) -> Void)? {
        didSet { notch.onBadgeChange = onBadge }
    }

    init(hub: Hub, showWindow: @escaping (String) -> Void) {
        self.hub = hub
        self.showWindow = showWindow
        notch = NotchController(model: .empty, actions: .none, placement: .hidden)
        notch.actions = makeActions()
        reloadSettings()
    }

    // MARK: 数据进来

    func update(snapshot s: Watch.Snapshot) { snapshot = s; scheduleRebuild() }
    func update(agents a: Agents) {
        agents = a
        settings = Settings.object()
        scheduleRebuild()
    }

    /// `GET /api/lofts` 那份 JSON
    func update(lofts data: Data) {
        let root = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        lofts = root?["lofts"] as? [[String: Any]] ?? []
        var meta: [String: (via: String, cwd: String)] = [:]
        for loft in lofts {
            let dev = loft["id"] as? String ?? ""
            for s in loft["sessions"] as? [[String: Any]] ?? [] {
                if let sid = s["id"] as? String, !sid.isEmpty {
                    meta["\(dev)|\(sid)"] = (via: s["via"] as? String ?? "", cwd: s["cwd"] as? String ?? "")
                }
            }
        }
        sessionMeta = meta
        scheduleRebuild()
    }

    /// `GET /api/queue` 那份 JSON
    func update(queue data: Data) {
        let root = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        queue = root?["items"] as? [[String: Any]] ?? []
        scheduleRebuild()
    }

    /// 设置变了：重读设置和 Codex 的模型列表，刘海还是菜单栏也跟着换
    /// 换了界面语言：刘海整块重画；对话、对象这些按语言写的字重新拼一遍
    func relang() {
        notch.relang()
        scheduleRebuild()
    }

    func reloadSettings() {
        settings = Settings.object()
        codexModels = Settings.codexModels()
        notch.placement = Settings.notchEnabled() ? .notch : .menuBar
        notch.appearance = Self.appearance(Settings.notchLook(), bars: Settings.notchBars())
        scheduleRebuild()
    }

    /// 设置里的写法 → 刘海的外观；不认识的写法用默认
    static func appearance(_ raw: Settings.NotchLook, bars: Any? = nil) -> NotchAppearance {
        let d = NotchAppearance.standard
        return NotchAppearance(light: NotchLight(rawValue: raw.light) ?? d.light, lightWhen: NotchLightWhen(rawValue: raw.lightWhen) ?? d.lightWhen,
                               ears: NotchEars(rawValue: raw.ears) ?? d.ears, form: NotchForm(rawValue: raw.shape) ?? d.form,
                               expandedWidth: NotchExpandedWidth(rawValue: raw.expandedWidth) ?? d.expandedWidth, bars: NotchBar.list(from: bars))
    }

    /// 网页让刘海打开某个状态（`POST /api/notch` 的请求体）
    func handleRequest(_ data: Data) {
        guard let body = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let state = NotchState(rawValue: body["state"] as? String ?? "") else { return }
        if state == .idle { notch.collapse(); return }
        let session = body["session"] as? String ?? "", band = body["band"] as? String ?? ""
        notch.show(state, target: TargetKey(body["target"] as? String ?? ""),
                   session: session.isEmpty ? nil : session, band: band.isEmpty ? nil : band,
                   demo: body["demo"] as? Bool ?? false)
    }

    /// 点菜单栏图标：在图标下面展开或收起同一个面板
    func toggleFromMenuBar(anchor: NSRect?) { notch.toggleFromMenuBar(anchor: anchor) }

    /// 全局快捷键（⌥ 空格）或菜单「快速派活」：在刘海或菜单栏下切换快速派活面板
    func toggleCompose(anchor: NSRect? = nil) {
        if let anchor { notch.setMenuBarAnchor(anchor) }
        if notch.state == .compose {
            notch.collapse()
        } else {
            notch.show(.compose, takeFocus: true)
        }
    }

    /// 同一轮里来的几次变化合成一次重算
    private func scheduleRebuild() {
        guard !rebuildPending else { return }
        rebuildPending = true
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            self.rebuildPending = false
            self.notch.update(Self.build(settings: self.settings, lofts: self.lofts, queue: self.queue, snapshot: self.snapshot,
                                         agents: self.agents, codexModels: self.codexModels, readBands: self.readBands))
        }
    }

    // MARK: 操作出去

    private func makeActions() -> NotchActions {
        NotchActions(
            resolve: { [weak self] id, decision in self?.hub.resolveQueue(id: id, action: decision.rawValue) },
            jump: { [weak self] target in self?.jump(target) },
            setPaused: { [weak self] on in self?.hub.setPaused(loft: nil, on: on) },
            send: { [weak self] request in await self?.send(request) ?? .failed(tr("app.quitting")) },
            suggest: { [weak self] text in await self?.suggest(text) ?? ComposeAdvice() },
            autoRelay: { [weak self] id in self?.hub.autoRelay(id: id) },
            markReplyRead: { [weak self] band in
                self?.readBands.insert(band)
                self?.scheduleRebuild()
            },
            forward: { _ in },
            openMainWindow: { [weak self] page in self?.showWindow(page.rawValue) }
        )
    }

    private func jump(_ target: Endpoint) {
        guard target.agent.supportsSessions else { return }
        // Claude Code 没有对话链接，不能用桌面聊天代替。
        guard target.agent != .claude else { return }
        var body: [String: Any] = ["loft": target.device, "agent": target.agent.rawValue, "session": target.session]
        if target.agent == .antigravity, let meta = sessionMeta["\(target.device)|\(target.session)"], meta.via == "cli" {
            body["via"] = "cli"
            body["cwd"] = meta.cwd
        }
        hub.open(Self.data(body)) { _ in }
    }

    private func send(_ request: SendRequest) async -> SendOutcome {
        let hub = self.hub
        if request.to.device != "local" {
            // 不等下一次轮询，直接重读生成 /api/lofts 的本机清单。失败也要让面板看到新选项。
            let latest: Data = await withCheckedContinuation { c in hub.currentLofts { c.resume(returning: $0) } }
            update(lofts: latest)
        }
        let payload: Data
        do {
            payload = try Self.sendPayload(request, settings: Settings.object(), lofts: lofts)
        } catch {
            return .failed(error.message)
        }
        let out: Data = await withCheckedContinuation { c in hub.send(payload) { c.resume(returning: $0) } }
        let reply = (try? JSONSerialization.jsonObject(with: out)) as? [String: Any] ?? [:]
        if reply["ok"] as? Bool == true { return .sent(band: reply["band"] as? String ?? "") }
        return .failed(Self.text(reply["error"]) ?? tr("notch.notSent"))
    }

    private func suggest(_ text: String) async -> ComposeAdvice {
        let hub = self.hub
        let payload = Self.data(["text": text, "from": "you"])
        let out: Data = await withCheckedContinuation { c in hub.suggest(payload) { c.resume(returning: $0) } }
        let reply = (try? JSONSerialization.jsonObject(with: out)) as? [String: Any] ?? [:]
        let smart = (reply["smart"] as? [String: Any])?["choices"] as? [[String: Any]]
        let choices = smart?.compactMap { row -> ComposeAdvice.Choice? in
            guard let name = row["agent"] as? String, let agent = AgentKind(rawValue: name), let reason = row["reason"] as? String else { return nil }
            return .init(target: TargetKey(agent: agent, device: "local"), reason: reason)
        }
        let suggested = reply["suggested"] as? String ?? ""
        let blocked = suggested.isEmpty ? TargetKey(reply["snoozed"] as? String ?? "") : nil
        guard let key = TargetKey(suggested),
              key.agent != .claude, Hub.receivers.contains(key.agent.rawValue),
              Dispatch.Roster(settings).canReceiveKey(key.description) else { return ComposeAdvice(blocked: blocked, smart: choices) }
        return ComposeAdvice(target: key)
    }

    struct SendFailure: Error {
        let message: String
    }

    /// 与 Hub.send 之间的最后一道检查。只接受面板明确带来的选择，绝不在这里补项目。
    static func sendPayload(_ request: SendRequest, settings: [String: Any], lofts: [[String: Any]]) throws(SendFailure) -> Data {
        let to = request.to
        guard to.agent != .claude, Hub.receivers.contains(to.agent.rawValue),
              Dispatch.Roster(settings).canReceiveKey(to.description) else {
            throw SendFailure(message: tr("compose.notConnected", ["name": to.agent.displayName]))
        }
        var body: [String: Any] = [
            "to": ["loft": to.device, "agent": to.agent.rawValue, "session": request.session],
            "text": request.text, "model": request.model, "effort": request.effort?.rawValue ?? "",
            "why": ["reason": "你在 Pigeon 里自己派的"],
        ]
        if request.snoozeOK { body["snoozeOk"] = true }
        if to.device == "local" {
            if request.session.isEmpty, !request.cwd.isEmpty { body["cwd"] = request.cwd }
        } else {
            let matches = lofts.filter { ($0["id"] as? String)?.lowercased() == to.device.lowercased() }
            guard to.agent == .codex, matches.count == 1, let loft = matches.first,
                  remoteID(loft) == to.device else { throw SendFailure(message: tr("compose.pickTarget")) }
            guard loft["online"] as? Bool != false else {
                throw SendFailure(message: tr("compose.offline", ["name": text(loft["name"]) ?? to.device]))
            }
            if request.session.isEmpty {
                guard let pick = request.remoteProject, pick.matches(device: to.device, projects: remoteProjects(loft)) else {
                    throw SendFailure(message: tr("compose.projectChanged"))
                }
                body["project"] = pick.project.id
            } else {
                let sessions = loft["sessions"] as? [[String: Any]] ?? []
                guard sessions.contains(where: { $0["id"] as? String == request.session && $0["agent"] as? String == to.agent.rawValue
                    && $0["relay"] as? Bool != true }) else { throw SendFailure(message: tr("compose.sessionGone")) }
            }
        }
        return data(body)
    }

    /// 插件 findLoft 会把空白和本机别名解析到本机。
    private static func remoteID(_ loft: [String: Any]) -> String? {
        guard let id = text(loft["id"]), id == id.trimmingCharacters(in: .whitespacesAndNewlines),
              !["local", "这台 mac"].contains(id.lowercased()), !id.contains("@"), !id.contains("\0") else { return nil }
        return id
    }

    private static func remoteProjects(_ loft: [String: Any]) -> [RemoteProject] {
        // 保留缺 ID 的行参与计数，防止把残缺的多项目清单误当成单项目。
        (loft["projects"] as? [[String: Any]] ?? []).map {
            RemoteProject(id: $0["id"] as? String ?? "", name: $0["name"] as? String ?? "", path: $0["path"] as? String ?? "")
        }
    }

    // MARK: 拼成刘海要的样子

    static func build(settings: [String: Any], lofts: [[String: Any]], queue: [[String: Any]], snapshot: Watch.Snapshot,
                      agents: Agents?, codexModels: [Settings.CodexModel], readBands: Set<String>) -> NotchModel {
        let devices = settings["devices"] as? [String: Any] ?? [:]
        let roster = Dispatch.Roster(settings)
        let snoozed = Snooze.active(settings)
        let hidden = Set(devices["hidden"] as? [String] ?? [])
        let off = devices["off"] as? [String: [String]] ?? [:]
        let defaults = devices["models"] as? [String: [String: Any]] ?? [:]
        let post = settings["post"] as? [String: Any] ?? [:]
        let shown = lofts.filter { !hidden.contains($0["id"] as? String ?? "") }

        func deviceName(_ id: String, fallback: String = "") -> String {
            let names = devices["names"] as? [String: String] ?? [:]
            if let n = names[id], !n.isEmpty { return n }
            if id == "local" { return tr("device.here") }
            let loft = lofts.first { $0["id"] as? String == id }
            return Self.text(loft?["name"]) ?? (fallback.isEmpty ? tr("device.other") : fallback)
        }

        // 审批、在途任务和回信都保留原始身份，接入清单只限制新派活。
        func endpoint(_ p: Watch.Party) -> Endpoint {
            let kind = AgentKind(rawValue: p.agent)
            var title = p.title
            if title.isEmpty, !p.session.isEmpty {
                let list = lofts.first { $0["id"] as? String == p.loft }?["sessions"] as? [[String: Any]] ?? []
                title = Self.text(list.first { $0["id"] as? String == p.session && $0["agent"] as? String == p.agent }?["title"]) ?? ""
            }
            return Endpoint(agent: kind ?? .unknown, device: p.loft, deviceName: deviceName(p.loft, fallback: p.loftName),
                            isLocal: !p.isRemote, session: p.session, sessionTitle: title, otherAgentID: kind == nil ? p.agent : nil)
        }

        // 对话
        var sessions: [SessionInfo] = []
        for loft in shown {
            let id = loft["id"] as? String ?? ""
            for s in loft["sessions"] as? [[String: Any]] ?? [] where s["relay"] as? Bool != true {
                guard let agent = AgentKind(rawValue: s["agent"] as? String ?? ""), agent.supportsSessions,
                      let sid = s["id"] as? String else { continue }
                sessions.append(SessionInfo(id: sid, agent: agent, device: id, deviceName: deviceName(id), isLocal: id == "local",
                                            title: Self.text(s["title"]) ?? tr("common.untitledSession"),
                                            state: RunState(rawValue: s["state"] as? String ?? "") ?? .idle,
                                            detail: s["detail"] as? String ?? "", parent: s["parent"] as? String ?? ""))
            }
        }

        // 谁派给了谁：总览把派出去的对话挂在发起的下面
        let handoffs = snapshot.handoffs.compactMap { n -> Handoff? in
            guard !n.to.session.isEmpty else { return nil }
            var from = n.from
            if from.agent != "you", !from.origin.isEmpty {
                from.session = from.origin
                if !from.originTitle.isEmpty { from.title = from.originTitle }
            }
            return Handoff(band: n.band, from: endpoint(from), to: endpoint(n.to),
                           sent: !["asking", "refused"].contains(n.state), replyTo: n.links.replyTo)
        }

        // ACP 只接新任务，单独列进派活面板。Cursor 应用在不在、开没开都不能代替 cursor-agent。
        let acp = ACPAgent.allCases.compactMap { item -> ComposeAgent? in
            let id = item.rawValue
            guard agents?.acpAvailable.contains(id) == true, roster.canReceive(id),
                  let kind = AgentKind(rawValue: id) else { return nil }
            return ComposeAgent(agent: kind, viaACP: true)
        }

        // 本机接着哪几家：两耳和光带用
        let installed: [(AgentKind, Bool)] = agents.map {
            [(.claude, $0.claude.installed), (.codex, $0.codex.installed), (.cursor, $0.cursor.installed), (.deepseek, $0.deepseek.installed),
             (.antigravity, $0.antigravity.installed)]
        } ?? [(.claude, true), (.codex, true)]
        let present = installed.filter { $0.1 && roster.allows($0.0.rawValue) }.map(\.0)
        let local = present.map { agent -> LocalAgent in
            if agent == .cursor, !acp.contains(where: { $0.agent == .cursor }) { return LocalAgent(agent: agent, state: .off) }
            let states = sessions.filter { $0.isLocal && $0.agent == agent }.map(\.state)
            let worst: RunState = [.wait, .error, .run, .done].first(where: states.contains) ?? .idle
            return LocalAgent(agent: agent, state: worst)
        }

        // 等你的一队
        let rules = ((settings["dispatch"] as? [String: Any])?["rules"] as? [[String: Any]]) ?? []
        let items = queue.compactMap { q -> QueueItem? in
            guard let id = q["id"] as? String else { return nil }
            let from = endpoint(Watch.Party(q["from"])), to = endpoint(Watch.Party(q["to"]))
            let ruleID = q["rule"] as? String ?? ""
            let rule = ruleID.isEmpty ? nil : rules.first { $0["id"] as? String == ruleID }
            let parts = (q["parts"] as? [[String: Any]] ?? []).map { QueuePart(to: endpoint(Watch.Party($0["to"])), preview: $0["preview"] as? String ?? "") }
            return QueueItem(id: id, kind: QueueKind(rawValue: q["kind"] as? String ?? "") ?? .cross, band: q["band"] as? String ?? "",
                             from: from, to: to, preview: q["preview"] as? String ?? "", text: q["text"] as? String ?? "",
                             chars: (q["chars"] as? NSNumber)?.intValue, files: q["files"] as? [String] ?? [],
                             project: q["project"] as? String ?? "", ruleLabel: Self.text(rule?["when"]) ?? "",
                             created: Self.date(q["created"]) ?? Date(), deadline: Self.date(q["deadline"]),
                             secrets: q["secrets"] as? [String] ?? [], parts: parts,
                             canJump: from.agent.supportsSessions && from.agent != .claude)
        }

        // 等你批准或回答的对话
        let prompts = snapshot.waiting.map { w -> WaitingPrompt in
            let codex = w.session.hasPrefix("codex:")
            let sid = codex ? String(w.session.dropFirst("codex:".count)) : w.session
            let who = Endpoint(agent: codex ? .codex : .claude, session: sid,
                               sessionTitle: sessions.first { $0.id == sid }?.title ?? w.folder)
            return WaitingPrompt(id: w.session, who: who, title: w.title, message: w.message, since: w.since, canJump: codex)
        }

        // 在路上的消息和最近的回信
        let notes = snapshot.inFlight.map { n in
            NoteInFlight(band: n.band, from: endpoint(n.from), to: endpoint(n.to),
                         state: NoteState(rawValue: n.state) ?? .flying, title: n.preview, since: n.since)
        }
        let replies = snapshot.replies.map { r -> Reply in
            let answered = endpoint(r.to), recipient = endpoint(r.from)
            let canJump = answered.agent == .codex ? !answered.session.isEmpty : [.deepseek, .antigravity].contains(answered.agent)
            return Reply(band: r.band, from: answered, to: recipient, title: r.preview, answer: r.answer, at: r.at,
                         unread: !readBands.contains(r.band), canForward: false,
                         canJump: canJump, duration: Watch.duration(r.took))
        }

        // 派活面板
        let codexDefault = (settings["codex"] as? [String: Any]) ?? [:]
        let customModels = devices["customModels"] as? [String: [String]] ?? [:]
        let modelOptions = codexModels.map { ModelOption(id: $0.slug, efforts: $0.efforts.compactMap(Effort.init(rawValue:))) }
        func refs(_ loft: String, _ agent: AgentKind = .codex) -> [SessionRef] {
            sessions.filter { $0.device == loft && $0.agent == agent && $0.parent.isEmpty }.prefix(20).map { SessionRef(id: $0.id, title: $0.title) }
        }
        var compose: [ComposeDevice] = []
        for loft in shown {
            let id = loft["id"] as? String ?? ""
            if id == "local" {
                // 刘海不能表达无项目、无模型的 Claude 单轮收件，保留原来的对话和指挥展示。
                let list = present.filter { $0 != .cursor && $0 != .claude }.map { agent -> ComposeAgent in
                    switch agent {
                    case .codex:
                        let saved = defaults["codex@local"] ?? [:]
                        let model = Self.text(saved["model"]) ?? Self.text(codexDefault["model"]) ?? modelOptions.first?.id ?? ""
                        let effort = Effort(rawValue: Self.text(saved["effort"]) ?? Self.text(codexDefault["effort"]) ?? "")
                        return ComposeAgent(agent: .codex, models: modelOptions, defaultModel: model, defaultEffort: effort, sessions: refs("local"))
                    case .deepseek:
                        // DSH 用它自己配的模型
                        return ComposeAgent(agent: .deepseek, sessions: refs("local", .deepseek))
                    case .antigravity:
                        // 模型列表是插件上次从 Antigravity 读到的（系列 + 几档思考强度）；默认先看接入页选的，再看它自己的默认
                        let saved = defaults["antigravity@local"] ?? [:]
                        let (options, def) = Self.antigravityModels()
                        let model = Self.text(saved["model"]) ?? def.model ?? options.first?.id ?? ""
                        let effort = Effort(rawValue: Self.text(saved["effort"]) ?? def.effort ?? "")
                        return ComposeAgent(agent: .antigravity, models: options, defaultModel: model, defaultEffort: effort, sessions: refs("local", .antigravity))
                    default:
                        return ComposeAgent(agent: agent, enabled: false, disabledReason: tr("compose.notConnected", ["name": agent.displayName]))
                    }
                }
                compose.append(ComposeDevice(id: id, name: deviceName(id), isLocal: true, agents: list + acp))
            } else {
                guard remoteID(loft) != nil, !Set(off[id] ?? []).contains("codex") else { continue }
                let saved = defaults["codex@\(id)"] ?? [:]
                let mine = (customModels["codex@\(id)"] ?? [])
                    .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
                    .filter { name in !name.isEmpty && !modelOptions.contains(where: { $0.id == name }) }
                    .map { ModelOption(id: $0, efforts: Effort.allCases, note: tr("compose.customModel")) }
                let remoteModels = modelOptions + mine
                let defModel = Self.text(saved["model"]) ?? remoteModels.first?.id ?? ""
                let defEffort = Effort(rawValue: Self.text(saved["effort"]) ?? "")
                compose.append(ComposeDevice(id: id, name: deviceName(id, fallback: id), isLocal: false, online: loft["online"] as? Bool ?? true,
                                             agents: [ComposeAgent(agent: .codex, models: remoteModels, defaultModel: defModel, defaultEffort: defEffort, sessions: refs(id))],
                                             remoteProjects: remoteProjects(loft)))
            }
        }
        // 用户说了暂时不用的，每台设备上都标出来，还能选，发之前要用户点“这次照派”
        for i in compose.indices {
            for j in compose[i].agents.indices {
                compose[i].agents[j].snoozed = snoozed[compose[i].agents[j].agent.rawValue]?.detail() ?? ""
            }
        }
        // 两台机器可能用了相同的显示名。让对象按钮和项目菜单都能区分它们。
        let names = Dictionary(grouping: compose, by: \.name)
        for i in compose.indices where !compose[i].isLocal && (names[compose[i].name]?.count ?? 0) > 1 {
            compose[i].name += " · " + compose[i].id
        }
        var localProjects: [ProjectRef] = []
        var seenPaths: Set<String> = []
        func addProject(path rawPath: String, name rawName: String? = nil) {
            let clean = (rawPath as NSString).standardizingPath
            guard !clean.isEmpty, !seenPaths.contains(clean), localProjects.count < 15 else { return }
            seenPaths.insert(clean)
            let fallback = URL(fileURLWithPath: clean).lastPathComponent
            let name = Self.text(rawName) ?? (fallback.isEmpty ? clean : fallback)
            localProjects.append(ProjectRef(name: name, path: clean))
        }
        if let localLoft = shown.first(where: { ($0["id"] as? String) == "local" }) {
            for p in localLoft["projects"] as? [[String: Any]] ?? [] {
                if let path = p["path"] as? String { addProject(path: path, name: p["name"] as? String) }
            }
            for s in localLoft["sessions"] as? [[String: Any]] ?? [] {
                if let cwd = s["cwd"] as? String { addProject(path: cwd) }
            }
        }
        let hasLocalCodex = compose.first { $0.isLocal }?.agents.contains { $0.agent == .codex && $0.enabled } ?? false
        let defaultTarget = hasLocalCodex ? TargetKey(agent: .codex, device: "local") : nil

        let leadKeys = Dispatch.leadKeys(settings: settings)
        let lead: Lead
        if let first = leadKeys.first {
            let parts = first.split(separator: "@", maxSplits: 1).map(String.init)
            lead = .agent(AgentKind(rawValue: parts.first ?? "") ?? .unknown, device: parts.count > 1 ? parts[1] : "local")
        } else {
            lead = .you
        }
        let timeout = (post["crossTimeoutSec"] as? NSNumber)?.intValue ?? 90

        return NotchModel(
            paused: ((settings["paused"] as? [String: Any])?["all"] as? Bool) ?? false,
            lead: lead, agents: local, sessions: sessions, handoffs: handoffs, queue: items, prompts: prompts, notes: notes, replies: replies,
            compose: ComposeData(devices: compose, projects: localProjects, defaultTarget: defaultTarget,
                                 crossNeedsConfirm: (post["confirmRemote"] as? Bool) ?? true,
                                 smartEnabled: (settings["dispatch"] as? [String: Any])?["smart"] as? Bool != false),
            settings: NotchSettings(secrets: SecretsMode(rawValue: (settings["secrets"] as? [String: Any])?["mode"] as? String ?? "") ?? .warn,
                                    crossTimeoutSec: timeout > 0 ? timeout : 90))
    }

    // MARK: 小工具

    private static func data(_ obj: [String: Any]) -> Data {
        (try? JSONSerialization.data(withJSONObject: obj)) ?? Data("{}".utf8)
    }

    /// 非空的字符串，否则 nil
    /// 数据目录的 models/antigravity.json → 刘海派活面板的模型选项和它自己的默认
    static func antigravityModels() -> ([ModelOption], (model: String?, effort: String?)) {
        guard let data = try? Data(contentsOf: Paths.antigravityModelsFile),
              let root = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return ([], (nil, nil)) }
        let list = (root["models"] as? [[String: Any]] ?? []).compactMap { m -> ModelOption? in
            guard let id = m["id"] as? String, !id.isEmpty else { return nil }
            let efforts = (m["efforts"] as? [String] ?? []).compactMap(Effort.init(rawValue:))
            return ModelOption(id: id, efforts: efforts, note: m["name"] as? String ?? "")
        }
        let def = root["default"] as? [String: Any] ?? [:]
        return (list, (text(def["model"]), text(def["effort"])))
    }

    private static func text(_ raw: Any?) -> String? {
        guard let s = raw as? String, !s.isEmpty else { return nil }
        return s
    }

    private static func number(_ raw: Any?) -> Double { (raw as? NSNumber)?.doubleValue ?? 0 }

    /// 接口里的时间是毫秒
    private static func date(_ raw: Any?) -> Date? {
        let ms = number(raw)
        return ms > 0 ? Date(timeIntervalSince1970: ms / 1000) : nil
    }
}
