import Foundation
import PigeonNotch
import CoreFoundation

/// 任务事件和磁盘快照使用一致的失败字段。旧 run 沿用原摘要。
enum TaskFailure {
    private static let codes: Set<String> = ["quota", "auth", "permission", "too_long", "timeout", "network", "unknown"]

    static func clean(_ row: [String: Any], state: String?, defaultUnknown: Bool = false) -> [String: Any] {
        var out = row
        let raw = out.removeValue(forKey: "failure") as? [String: Any]
        guard state == "failed" else { return out }
        guard let code = raw?["code"] as? String, codes.contains(code) else {
            if defaultUnknown { out["failure"] = ["code": "unknown"] }
            return out
        }
        var failure: [String: Any] = ["code": code]
        if let n = raw?["resetsAt"] as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(),
           n.doubleValue > 0, n.doubleValue <= 8.64e15, n.doubleValue.rounded(.towardZero) == n.doubleValue {
            failure["resetsAt"] = n.int64Value
        }
        out["failure"] = failure
        return out
    }

    static func message(_ row: [String: Any]) -> String {
        let failure = row["failure"] as? [String: Any]
        let code = failure?["code"] as? String ?? "unknown"
        if code == "quota", let reset = failure?["resetsAt"] as? NSNumber {
            return tr("task.failure.quotaAt", ["time": resetTime(reset.doubleValue)])
        }
        if code == "unknown", let error = (row["error"] ?? row["summary"]) as? String, !error.isEmpty {
            return String(Secrets.masked(error).prefix(480))
        }
        return tr("task.failure.\(codes.contains(code) ? code : "unknown")")
    }
    static func resetTime(_ ms: Double, language: String = L10n.language, timeZone: TimeZone = .current) -> String {
        let short = DateFormatter()
        short.locale = Locale(identifier: ["zh-Hans": "zh_CN", "zh-Hant": "zh_TW", "en": "en_US"][language] ?? language)
        short.timeZone = timeZone
        short.dateStyle = .short
        short.timeStyle = .short
        return short.string(from: Date(timeIntervalSince1970: ms / 1000))
    }

}

/// 从 hook 事件里整理出"谁在干活、谁在等你"，并决定要不要发系统通知。
/// 和网页里的 Store 规则一致，但只留菜单栏和通知需要的那一小部分。只在 Hub 的 queue 上调用。
struct Watch {
    struct Running: Sendable {
        var id: String
        var title: String
        var kind: Kind
        var session: String
        var agentID: String?
        var since: Date
        /// 包装层任务同时有派活双方。菜单栏仍只算一件，刘海按在途任务展示。
        var run: Note?

        var label: String {
            if let run { return "\(run.from.label) → \(run.to.name)" }
            return kind == .codex ? "Codex" : tr("notify.subagent")
        }
    }
    struct Waiting: Sendable {
        var title: String
        var session: String
        var folder: String
        var message: String
        var kind: WaitKind
        var since: Date
    }
    /// 一条消息的一端（发件人或收件人）
    struct Party: Sendable {
        var loft = "local"
        var loftName = ""
        var agent = ""
        var session = ""
        var title = ""
        var cwd = ""
        /// 会话号没写在 session 里时，从 origin 认出发起的对话（子代理认它的顶层对话）。只用于显示关系
        var origin = ""
        var originTitle = ""

        init() {}
        init(_ raw: Any?) {
            guard let d = raw as? [String: Any] else { return }
            loft = (d["loft"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? "local"
            loftName = d["loft_name"] as? String ?? ""
            agent = d["agent"] as? String ?? ""
            session = d["session"] as? String ?? ""
            title = d["title"] as? String ?? ""
            cwd = d["cwd"] as? String ?? ""
            let o = d["origin"] as? [String: Any] ?? [:]
            origin = [o["root"], o["session"]].compactMap { $0 as? String }.first { !$0.isEmpty } ?? ""
            originTitle = o["title"] as? String ?? ""
        }

        var isRemote: Bool { loft != "local" }

        /// 例如 `Claude`、`Codex「问候」`、`Codex「问候」@CHEN-PC`
        var label: String {
            var s = Self.agentName(agent)
            if !title.isEmpty { s = tr("notify.party.titled", ["name": s, "title": title.count > 16 ? String(title.prefix(16)) + "…" : title]) }
            if isRemote { s += "@" + (loftName.isEmpty ? tr("device.remote") : loftName) }
            return s
        }

        /// 不带对话标题的短名字，例如 `Codex@CHEN-PC`
        var name: String {
            Self.agentName(agent) + (isRemote ? "@" + (loftName.isEmpty ? tr("device.remote") : loftName) : "")
        }

        var codexURL: URL? {
            guard agent == "codex", !session.isEmpty else { return nil }
            return URL(string: "codex://threads/\(session)")
        }

        static func agentName(_ agent: String) -> String {
            switch agent {
            case "claude": "Claude"
            case "codex": "Codex"
            case "deepseek": "DeepSeek Harness"
            case "antigravity": "Antigravity"
            case "cursor": "Cursor"
            case "you", "": tr("agent.you")
            default: AgentNames.name(agent) ?? agent
            }
        }

        /// 后来的事件可能只补了一部分字段（比如新对话建好后才有 session），空的不覆盖旧值
        mutating func merge(_ other: Party) {
            if other.loft != "local" || loft.isEmpty { loft = other.loft }
            if !other.loftName.isEmpty { loftName = other.loftName }
            if !other.agent.isEmpty { agent = other.agent }
            if !other.session.isEmpty { session = other.session }
            if !other.title.isEmpty { title = other.title }
            if !other.cwd.isEmpty { cwd = other.cwd }
            if !other.origin.isEmpty { origin = other.origin }
            if !other.originTitle.isEmpty { originTitle = other.originTitle }
        }
    }

    /// 父任务、回复对象和重发原件可能不同。后续进度事件经常只带其中几个字段。
    struct Links: Sendable {
        var chain = ""
        var parentID = ""
        var count: Int?
        var replyTo = ""
        var retryOf = ""

        mutating func merge(_ raw: [String: Any]) {
            if let id = raw["chain"] as? String, !id.isEmpty { chain = id }
            if let id = raw["parent_id"] as? String, !id.isEmpty { parentID = id }
            if let n = raw["count"] as? Int { count = n }
            if let id = raw["reply_to"] as? String, !id.isEmpty { replyTo = id }
            if let id = raw["retry_of"] as? String, !id.isEmpty { retryOf = id }
        }
    }
    /// 还在路上的消息（等你确认、排队、进行中、已送达）
    struct Note: Sendable {
        var band: String
        var state: String
        var from: Party
        var to: Party
        var since: Date
        var updated: Date
        var preview: String
        var links = Links()

        var stateText: String { Watch.noteStateText(state) }
        /// 点这一行时打开哪里：优先对方的 Codex 对话，其次发件的 Codex 对话
        var url: URL? { to.codexURL ?? from.codexURL }
    }
    enum Kind: Sendable { case subagent, codex }
    enum WaitKind: Sendable { case permission, question, idle, other }

    /// 一封回信（已回信的任务）。只留最近几封，给刘海的“回信到了”用
    struct Reply: Sendable {
        var band: String
        /// 当初发出的一方（回信是回给它的）
        var from: Party
        /// 当初收到的一方（回信是它写的）
        var to: Party
        var preview: String
        var answer: String
        var at: Date
        var took: TimeInterval
        var links: Links
    }

    struct Snapshot: Sendable {
        var running: [Running] = []
        var waiting: [Waiting] = []
        var notes: [Note] = []
        var replies: [Reply] = []
        /// 最近派出去的活，做完的也在，从新到旧。刘海总览按它看谁派给了谁
        var handoffs: [Note] = []

        var inFlight: [Note] {
            (notes + running.compactMap(\.run)).sorted { $0.since < $1.since }
        }
    }
    struct Alert: Sendable {
        var title: String
        var body: String
        /// 没有可跳转的对话时打开 Pigeon，只有来自本机 Claude 的才切到 Claude。
        var url: URL? = nil
        var focusClaude = false
    }

    private var running: [String: Running] = [:]
    private var waiting: [String: Waiting] = [:]
    private var turnStart: [String: Date] = [:]
    private var lastTurnAlert: [String: Date] = [:]
    private var notes: [String: Note] = [:]
    /// 最近的回信，新的在前
    private var replies: [Reply] = []
    static let keepReplies = 10
    /// 最近派出去的活，按编号
    private var handoffs: [String: Note] = [:]
    static let keepHandoffs = 200
    /// 收过尾的编号防止重复提醒。没回音的保留双方和链，方便补取回信。
    private var endedBands: [String: (at: Date, lost: Note?)] = [:]

    var snapshot: Snapshot {
        Snapshot(running: running.values.sorted { $0.since < $1.since },
                 waiting: waiting.values.sorted { $0.since < $1.since },
                 notes: notes.values.sorted { $0.since < $1.since },
                 replies: replies,
                 handoffs: handoffs.values.sorted { ($0.since, $0.band) > ($1.since, $1.band) })
    }

    /// 处理一条 hook 原文；返回需要发出的通知（可能没有）。
    /// `watching` 为真表示用户正看着 Pigeon 窗口：照样更新状态，但不发通知，也不记作"已提醒过"。
    mutating func ingest(_ p: [String: Any], notify: NotifyPrefs, watching: Bool, now: Date = Date()) -> Alert? {
        let event = p["hook_event_name"] as? String ?? ""
        let session = p["session_id"] as? String ?? ""
        let folder = Self.folder(p["cwd"] as? String)
        if event == "PigeonNote" {
            let alert = note(p, notify: notify, now: now)
            return watching ? nil : alert
        }
        if (p["source"] as? String) == "codex" {
            let alert = codex(p, event: event, session: session, folder: folder, notify: notify, now: now)
            return watching ? nil : alert
        }
        // 子代理里的工具调用也带同一个 session_id，不能拿来判断主对话已经不等你了
        let fromMain = p["agent_id"] == nil
        dropStale(now)

        let alert: Alert?
        switch event {
        case "UserPromptSubmit":
            waiting[session] = nil
            turnStart[session] = now
            lastTurnAlert[session] = nil
            alert = nil
        case "Notification":
            let message = p["message"] as? String ?? ""
            guard let kind = Self.waitKind(p["notification_type"] as? String, message) else {
                // 登录成功、问询结束之类不是在等你；问询结束要把对应的等待清掉
                if (p["notification_type"] as? String)?.hasPrefix("elicitation_") == true { waiting[session] = nil }
                return nil
            }
            waiting[session] = Waiting(title: Self.waitTitle(kind), session: session, folder: folder, message: message, kind: kind, since: now)
            // 刚提醒过"说完了"，紧跟着的空闲提醒就不再重复
            if kind == .idle, lastTurnAlert[session] != nil { return nil }
            alert = notify.waiting ? Alert(title: Self.waitTitle(kind), body: Self.join(folder, Self.waitBody(kind, message)), focusClaude: true) : nil
        case "StopFailure":
            guard fromMain else { return nil }
            waiting[session] = nil
            turnStart[session] = nil
            return nil
        case "Stop":
            waiting[session] = nil
            guard let start = turnStart.removeValue(forKey: session) else { return nil }
            let took = now.timeIntervalSince(start)
            guard notify.turnEnd, took >= Double(notify.turnMinSec) else { return nil }
            alert = Alert(title: tr("notify.turnEnd.title"), body: Self.join(folder, tr("notify.turnEnd.body", ["took": Self.duration(took)])), focusClaude: true)
            if !watching { lastTurnAlert[session] = now }
        case "PreToolUse":
            if fromMain { waiting[session] = nil }
            let name = p["tool_name"] as? String ?? ""
            guard let id = p["tool_use_id"] as? String else { return nil }
            let input = p["tool_input"] as? [String: Any] ?? [:]
            if name == "Agent" || name == "Task" {
                let title = (input["description"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? tr("notify.subagentTask")
                running[id] = Running(id: id, title: title, kind: .subagent, session: session, since: now)
            } else if Self.isCodexCall(name, input) {
                running[id] = Running(id: id, title: tr("notify.codexTask"), kind: .codex, session: session, since: now)
            }
            alert = nil
        case "PostToolUse", "PostToolUseFailure":
            if fromMain { waiting[session] = nil }
            guard let id = p["tool_use_id"] as? String, var task = running[id] else { return nil }
            let resp = p["tool_response"]
            if event == "PostToolUse", let r = resp as? [String: Any],
               (r["isAsync"] as? Bool) == true || (r["status"] as? String) == "async_launched" {
                task.agentID = r["agentId"] as? String  // 后台子代理：等 SubagentStop 再算结束
                running[id] = task
                return nil
            }
            running[id] = nil
            alert = finished(task, ok: event == "PostToolUse" && !Self.failed(resp), folder: folder, notify: notify)
        case "SubagentStop":
            // 只有后台子代理靠这个收尾；同步子代理已经在 Agent 的 PostToolUse 结束了
            guard let agent = p["agent_id"] as? String,
                  let task = running.values.first(where: { $0.kind == .subagent && $0.agentID == agent }) else { return nil }
            running[task.id] = nil
            alert = finished(task, ok: true, folder: folder, notify: notify)
        case "PigeonRun":
            guard let id = p["task_id"] as? String, !id.isEmpty else { return nil }
            switch p["phase"] as? String {
            case "start":
                startRun(id: id, raw: p, since: Self.date(p["ts"]) ?? now)
                alert = nil
            case "thread":
                if let thread = p["thread_id"] as? String, !thread.isEmpty { running[id]?.run?.to.session = thread }
                if let run = running[id]?.run { remember(run) }
                alert = nil
            case "end":
                guard var task = running.removeValue(forKey: id), task.run != nil else { return nil }
                if let thread = p["thread_id"] as? String, !thread.isEmpty { task.run?.to.session = thread }
                if var run = task.run { run.state = "ended"; remember(run) }
                if p["status"] as? String == "done", let run = task.run {
                    addReply(run, answer: String((p["summary"] as? String ?? "").prefix(160)), now: now)
                }
                // 停下（stopped）是有人让它停的，不是失败，不提醒
                let status = p["status"] as? String
                alert = status == "stopped" || status == "unconfirmed" ? nil : finished(task, ok: status == "done", folder: folder, notify: notify,
                    failure: status == "failed" && p["failure"] != nil ? TaskFailure.message(p) : nil)
            default:
                alert = nil
            }
        default:
            alert = nil
        }
        return watching ? nil : alert
    }

    /// Codex 自己的 hook 事件（Pigeon 装在 ~/.codex/hooks.json 里的）。
    /// 包装层派的任务带 pigeon_task_id，开始和结束已经由包装层报过，这里只管"等你批准"。
    /// 用户自己在 Codex 里聊的，每一轮算一件 Codex 的活。
    private mutating func codex(_ p: [String: Any], event: String, session: String, folder: String,
                                notify: NotifyPrefs, now: Date) -> Alert? {
        let key = "codex:" + session
        let viaWrapper = !((p["pigeon_task_id"] as? String) ?? "").isEmpty
        switch event {
        case "UserPromptSubmit":
            waiting[key] = nil
            guard !viaWrapper else { return nil }
            let prompt = (p["prompt"] as? String ?? "").split(separator: "\n").first.map(String.init) ?? ""
            let title = prompt.isEmpty ? tr("notify.codexSession") : String(prompt.prefix(24))
            running[key] = Running(id: key, title: title, kind: .codex, session: session, since: now)
        case "PermissionRequest":
            let tool = p["tool_name"] as? String ?? ""
            let message = tool.isEmpty ? tr("notify.codexApprove") : tr("notify.codexUses", ["tool": tool])
            waiting[key] = Waiting(title: tr("notify.codexApprove"), session: key, folder: folder, message: message, kind: .permission, since: now)
            return notify.waiting ? Alert(title: tr("notify.codexApprove"), body: Self.join(folder, message)) : nil
        case "PreToolUse", "PostToolUse":
            waiting[key] = nil
        case "Stop":
            waiting[key] = nil
            guard let task = running.removeValue(forKey: key) else { return nil }
            // 自己在 Codex 里聊的短回合很多，只有较长的一轮才提醒
            guard now.timeIntervalSince(task.since) >= Double(notify.turnMinSec) else { return nil }
            return finished(task, ok: true, folder: folder, notify: notify)
        default:
            break
        }
        return nil
    }

    // MARK: 消息

    private mutating func startRun(id: String, raw: [String: Any], since: Date) {
        let run = runNote(id: id, raw: raw, since: since)
        running[id] = Running(id: id, title: run.preview, kind: .codex, session: run.from.session, since: run.since, run: run)
        remember(run)
    }

    /// start 事件和启动时读到的 meta 共用同一套来源、链和接收方映射。
    private func runNote(id: String, raw: [String: Any], since: Date) -> Note {
        let title = (raw["title"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? tr("notify.codexTask")
        let from = Party(raw["from"])
        var to = Party()
        to.agent = "codex"
        to.session = raw["thread"] as? String ?? ""
        to.title = title
        to.cwd = raw["cwd"] as? String ?? ""
        var run = running[id]?.run ?? Note(band: id, state: "flying", from: from, to: to,
                                          since: since, updated: since, preview: title)
        run.from.merge(from)
        run.to.merge(to)
        run.links.merge(raw)
        return run
    }

    private mutating func addReply(_ n: Note, answer: String, now: Date) {
        replies.insert(Reply(band: n.band, from: n.from, to: n.to, preview: n.preview, answer: answer,
                             at: now, took: now.timeIntervalSince(n.since), links: n.links), at: 0)
        if replies.count > Self.keepReplies { replies.removeLast(replies.count - Self.keepReplies) }
    }

    private mutating func remember(_ n: Note) {
        handoffs[n.band] = n
        guard handoffs.count > Self.keepHandoffs,
              let oldest = handoffs.values.min(by: { ($0.since, $0.band) < ($1.since, $1.band) }) else { return }
        handoffs[oldest.band] = nil
    }

    static let inFlightStates: Set<String> = ["asking", "queued", "flying", "delivered"]

    /// 处理一条 PigeonNote：在路上的记下来，收尾的（已回信、没发出、没回音）拿掉并按设置提醒。
    private mutating func note(_ p: [String: Any], notify: NotifyPrefs, now: Date) -> Alert? {
        guard let band = p["band"] as? String, !band.isEmpty else { return nil }
        let state = p["state"] as? String ?? ""
        let inFlight = Self.inFlightStates.contains(state)
        guard inFlight || ["home", "refused", "lost", "stopped", "failed"].contains(state) else { return nil }
        let ended = endedBands[band]
        if let ended {
            guard let prior = ended.lost,
                  state == "home" || (state == "failed" && prior.to.isRemote) else { return nil }
        }
        var n = notes[band] ?? ended?.lost ?? handoffs[band]
            ?? Note(band: band, state: state, from: Party(), to: Party(),
                    since: Self.date(p["created"]) ?? Self.date(p["ts"]) ?? now, updated: now, preview: "")
        n.state = state
        n.updated = now
        n.from.merge(Party(p["from"]))
        n.to.merge(Party(p["to"]))
        n.links.merge(p)
        if let preview = p["preview"] as? String, !preview.isEmpty { n.preview = preview }
        remember(n)
        if inFlight {
            notes[band] = n
            return nil
        }
        notes[band] = nil
        endedBands[band] = (now, state == "lost" ? n : nil)
        let route = "\(n.from.label) → \(n.to.label)"
        let took = now.timeIntervalSince(n.since)
        func messageAlert(_ title: String, _ detail: String) -> Alert {
            Alert(title: title, body: "\(route) · \(detail)", url: n.url, focusClaude: n.from.agent == "claude" && !n.from.isRemote)
        }
        switch state {
        case "stopped":
            // 你（或者派活的那边）让它停的，不用再提醒
            return nil
        case "home":
            let answer = (p["answer_preview"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            addReply(n, answer: answer, now: now)
            guard notify.noteHome else { return nil }
            let tail = answer.isEmpty ? tr("notify.took", ["took": Self.duration(took)]) : answer
            return messageAlert(tr("hud.state.reply"), tail)
        case "refused":
            // 你自己点的拦下不用再提醒一遍
            let reason = p["reason"] as? String ?? ""
            guard notify.noteLost, reason != "blocked" else { return nil }
            let error = (p["error"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            let why = Self.refusedText(reason) ?? (error.isEmpty ? tr("notify.refused.unknown") : error)
            return messageAlert(tr("notify.refused.title"), why)
        case "failed":
            guard notify.noteLost else { return nil }
            return messageAlert(tr("task.failed"), TaskFailure.message(p))
        default:
            // 刚点过停止、没法确认停没停的，结果已经当场说了
            guard notify.noteLost, p["stop_unconfirmed"] as? Bool != true else { return nil }
            return messageAlert(tr("notify.lost.title"), tr("notify.lost.body", ["took": Self.duration(took)]))
        }
    }

    /// 应用启动时从任务记录里接上还在路上的消息（不发通知）。只认两小时内更新过的。
    /// `pastRuns` 是已经结束的 pigeon run，只用来记谁派给了谁。
    mutating func seed(journal: [[String: Any]], liveRuns: [[String: Any]] = [], pastRuns: [[String: Any]] = [], now: Date = Date()) {
        for raw in pastRuns {
            guard let id = raw["id"] as? String ?? raw["task_id"] as? String, !id.isEmpty else { continue }
            var run = runNote(id: id, raw: raw, since: Self.date(raw["started"]) ?? now)
            run.state = "ended"
            remember(run)
        }
        for raw in liveRuns where raw["status"] as? String == "running" {
            guard let id = raw["id"] as? String ?? raw["task_id"] as? String, !id.isEmpty else { continue }
            startRun(id: id, raw: raw, since: Self.date(raw["started"]) ?? now)
        }
        for raw in journal {
            guard let band = raw["band"] as? String, !band.isEmpty,
                  let state = raw["state"] as? String, notes[band] == nil else { continue }
            let updated = Self.date(raw["updated"]) ?? now
            var n = Note(band: band, state: state, from: Party(raw["from"]), to: Party(raw["to"]),
                         since: Self.date(raw["created"]) ?? updated, updated: updated, preview: raw["preview"] as? String ?? "")
            n.links.merge(raw)
            remember(n)  // 做完的只记关系，不算在路上
            guard Self.inFlightStates.contains(state), now.timeIntervalSince(updated) < Self.noteStaleAfter else { continue }
            notes[band] = n
        }
    }

    /// 两小时没有任何动静的消息多半是看护进程没了，不再算在路上
    static let noteStaleAfter: TimeInterval = 2 * 3600

    /// 没发出的原因（接口里的 reason）怎么说；不认识的返回 nil
    static func refusedText(_ reason: String) -> String? {
        switch reason {
        case "blocked", "timeout", "no_target", "max_hops", "offline", "snoozed": tr("reason.\(reason)")
        default: nil
        }
    }

    static func noteStateText(_ state: String) -> String {
        switch state {
        case "asking", "queued", "flying", "delivered", "home", "refused", "lost", "stopped", "failed": tr("task.\(state)")
        default: state
        }
    }

    /// 毫秒时间戳 → Date
    private static func date(_ raw: Any?) -> Date? {
        guard let ms = (raw as? NSNumber)?.doubleValue, ms > 0 else { return nil }
        return Date(timeIntervalSince1970: ms / 1000)
    }

    /// 定时调用：会话直接关掉后不会再有事件，靠这里把过期状态清掉。返回状态是否变了。
    mutating func expire(now: Date = Date()) -> Bool {
        let before = (running.count, waiting.count, notes.count)
        dropStale(now)
        return before != (running.count, waiting.count, notes.count)
    }

    /// 和网页 store.js 的识别规则一致：Codex 的 MCP 工具，或 Bash 里直接跑 codex 命令
    private static func isCodexCall(_ name: String, _ input: [String: Any]) -> Bool {
        if name.lowercased().hasPrefix("mcp__codex") { return true }
        guard name == "Bash", let command = input["command"] as? String else { return false }
        return command.range(of: #"(^|[\s;&|(])codex(\s|$)"#, options: .regularExpression) != nil
    }

    private func finished(_ task: Running, ok: Bool, folder: String, notify: NotifyPrefs, failure: String? = nil) -> Alert? {
        guard ok ? notify.done : notify.failed else { return nil }
        let took = Self.duration(Date().timeIntervalSince(task.since))
        let claude = task.run.map { $0.from.agent == "claude" && !$0.from.isRemote } ?? !task.id.hasPrefix("codex:")
        return Alert(title: tr(ok ? "notify.finished" : "notify.failed", ["who": task.label]),
                     body: Self.join(folder, failure ?? "\(task.title) · \(took)"), url: task.run?.url, focusClaude: claude)
    }

    /// 两小时还没收尾的任务多半是丢了结束事件（会话被关掉等），不再算在跑。
    private mutating func dropStale(_ now: Date) {
        running = running.filter { now.timeIntervalSince($0.value.since) < 2 * 3600 }
        waiting = waiting.filter { now.timeIntervalSince($0.value.since) < 6 * 3600 }
        turnStart = turnStart.filter { now.timeIntervalSince($0.value) < 6 * 3600 }
        notes = notes.filter { now.timeIntervalSince($0.value.updated) < Self.noteStaleAfter }
        endedBands = endedBands.filter { now.timeIntervalSince($0.value.at) < 3600 }
    }

    // MARK: 文案

    /// 返回 nil 表示这条通知不是在等你（比如登录成功）。老版本 Claude Code 不带类型，只能看文字猜。
    static func waitKind(_ type: String?, _ message: String) -> WaitKind? {
        switch type {
        case "permission_prompt": return .permission
        case "elicitation_dialog": return .question
        case "idle_prompt": return .idle
        case nil, "":
            if message.localizedCaseInsensitiveContains("permission") { return .permission }
            if message.localizedCaseInsensitiveContains("waiting for your input") { return .idle }
            return .other
        default:
            return nil
        }
    }

    static func waitTitle(_ kind: WaitKind) -> String {
        switch kind {
        case .permission: tr("notify.wait.permission")
        case .question: tr("notify.wait.question")
        case .idle: tr("notify.wait.idle")
        case .other: tr("notify.wait.other")
        }
    }

    private static func waitBody(_ kind: WaitKind, _ message: String) -> String {
        // Claude Code 的提示是英文固定句，常见的按界面语言换个说法，其余原样显示
        if kind == .idle { return tr("notify.wait.idleBody") }
        if let range = message.range(of: "Claude needs your permission to use ") {
            return tr("notify.wait.uses", ["tool": String(message[range.upperBound...])])
        }
        return message.isEmpty ? tr("notify.wait.look") : message
    }

    private static func join(_ folder: String, _ text: String) -> String {
        folder.isEmpty ? text : "\(folder) · \(text)"
    }

    static func folder(_ cwd: String?) -> String {
        guard let cwd, !cwd.isEmpty else { return "" }
        return URL(fileURLWithPath: cwd).lastPathComponent
    }

    static func duration(_ seconds: TimeInterval) -> String {
        let s = max(1, Int(seconds.rounded()))
        return s < 60 ? tr("time.secs", ["n": s]) : tr("time.minSecs", ["m": s / 60, "s": s % 60])
    }

    private static func failed(_ resp: Any?) -> Bool {
        if let r = resp as? [String: Any] {
            if (r["is_error"] as? Bool) == true || (r["isError"] as? Bool) == true { return true }
            if let e = r["error"], !(e is NSNull) { return true }
            return false
        }
        if let s = resp as? String {
            return s.trimmingCharacters(in: .whitespaces).range(of: #"^(error|错误|failed)\b"#, options: [.regularExpression, .caseInsensitive]) != nil
        }
        return false
    }
}

/// 设置里的 `notify` 一段；缺省时全开。
struct NotifyPrefs: Sendable {
    var done = true
    var failed = true
    var waiting = true
    var turnEnd = true
    var turnMinSec = 60
    /// 回信到了
    var noteHome = true
    /// 消息没发出或没回音
    var noteLost = true

    static func load() -> NotifyPrefs {
        var prefs = NotifyPrefs()
        guard let n = Settings.object()["notify"] as? [String: Any] else { return prefs }
        if let v = n["done"] as? Bool { prefs.done = v }
        if let v = n["failed"] as? Bool { prefs.failed = v }
        if let v = n["waiting"] as? Bool { prefs.waiting = v }
        if let v = n["turnEnd"] as? Bool { prefs.turnEnd = v }
        if let v = n["turnMinSec"] as? Int { prefs.turnMinSec = min(3600, max(10, v)) }
        if let v = n["noteHome"] as? Bool { prefs.noteHome = v }
        if let v = n["noteLost"] as? Bool { prefs.noteLost = v }
        return prefs
    }
}
