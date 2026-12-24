import Foundation

// 示例内容：演示程序和设置页的“演示”按钮（`show(..., demo: true)`）用。照网页 web/src/data/mock.js 的示例改写，
// 不是真数据，正式运行时不该出现在别处。

extension NotchModel {
    /// 示例。now 是“现在”，跨设备那件的倒计时按它算
    public static func sample(now: Date = Date()) -> NotchModel {
        let chen = "remote-control:env_chen"
        func local(_ a: AgentKind, _ s: String = "", _ t: String = "") -> Endpoint {
            Endpoint(agent: a, device: "local", deviceName: tr("device.here"), isLocal: true, session: s, sessionTitle: t)
        }
        func far(_ a: AgentKind, _ s: String = "", _ t: String = "") -> Endpoint {
            Endpoint(agent: a, device: chen, deviceName: "CHEN", isLocal: false, session: s, sessionTitle: t)
        }
        let ago = { (s: Double) in now.addingTimeInterval(-s) }

        let lead = local(.claude, "s1", tr("sample.s.s1.title"))
        let full: [Effort] = [.low, .medium, .high, .xhigh]
        let three: [Effort] = [.low, .medium, .high]
        let claudeModels = [ModelOption(id: "Opus 5.5", efforts: full), ModelOption(id: "Sonnet 5.5", efforts: full),
                            ModelOption(id: "Haiku 5.5", efforts: three)]
        let codexModels = [ModelOption(id: "GPT-5.5", efforts: full), ModelOption(id: "GPT-5.5 mini", efforts: three),
                           ModelOption(id: "group/smart", routedByMagpie: true, note: tr("sample.notch.1"))]
        let cursorModels = [ModelOption(id: "Composer 2"), ModelOption(id: "Sonnet 5.5", efforts: three),
                            ModelOption(id: "GPT-5.5", efforts: three)]
        let dsModels = [ModelOption(id: "DeepSeek V4 Pro", efforts: [.low, .high]), ModelOption(id: "DeepSeek V4 Flash", efforts: [.low, .high])]

        let crossText = tr("sample.notch.crossText")

        return NotchModel(
            paused: false,
            lead: .agent(.claude, device: "local"),
            agents: [LocalAgent(agent: .claude, state: .run), LocalAgent(agent: .codex, state: .run),
                     LocalAgent(agent: .cursor, state: .run), LocalAgent(agent: .deepseek, state: .idle)],
            sessions: [
                SessionInfo(id: "s1", agent: .claude, title: tr("sample.s.s1.title"), state: .run, detail: tr("sample.s.s1.note")),
                SessionInfo(id: "s2", agent: .codex, title: tr("sample.s.s2.title"), state: .run, detail: tr("sample.s.s2.note")),
                SessionInfo(id: "s3", agent: .codex, title: tr("sample.s.s3.title"), state: .done, detail: tr("sample.s.s3.note")),
                SessionInfo(id: "s4", agent: .cursor, title: tr("sample.s.s4.title"), state: .run, detail: tr("sample.s.s4.note")),
                SessionInfo(id: "s5", agent: .deepseek, title: tr("sample.s.s5.title"), state: .idle, detail: tr("sample.notch.2")),
                SessionInfo(id: "s6", agent: .codex, device: chen, deviceName: "CHEN", isLocal: false, title: tr("sample.s.s6.title"),
                            state: .run, detail: tr("sample.s.s6.note")),
                SessionInfo(id: "s9", agent: .cursor, device: chen, deviceName: "CHEN", isLocal: false, title: tr("sample.s.s9.title"),
                            state: .error, detail: tr("sample.s.s9.error")),
                SessionInfo(id: "s1a", agent: .claude, title: tr("sample.s.s1a.title"), state: .run, detail: tr("sample.s.s1a.note"), parent: "s1"),
            ],
            handoffs: [
                Handoff(band: "t-8f2c", from: lead, to: local(.codex, "s2", tr("sample.s.s2.title"))),
                Handoff(band: "t-71ab", from: lead, to: far(.codex, "s6", tr("sample.s.s6.title"))),
                Handoff(band: "t-66d0", from: local(.codex, "s2", tr("sample.s.s2.title")), to: local(.cursor, "s4", tr("sample.s.s4.title"))),
                Handoff(band: "t-5c11", from: lead, to: local(.codex, "s3", tr("sample.s.s3.title"))),
            ],
            queue: [
                QueueItem(id: "q2", kind: .relay, from: local(.codex, "s2", tr("sample.s.s2.title")), to: local(.deepseek),
                          preview: tr("sample.t.tc0d5.title"),
                          text: tr("sample.notch.3"),
                          ruleLabel: tr("sample.notch.4"), created: ago(300)),
                QueueItem(id: "q3", kind: .split, from: lead, to: local(.cursor),
                          preview: tr("sample.notch.5"), created: ago(150),
                          parts: [QueuePart(to: local(.cursor), preview: tr("sample.q.preview")),
                                  QueuePart(to: local(.codex), preview: tr("sample.q.preview2")),
                                  QueuePart(to: local(.deepseek), preview: tr("sample.notch.6"))]),
                QueueItem(id: "q1", kind: .cross, band: "t-3a07", from: lead, to: far(.claude, "s8", tr("sample.s.s8.title")),
                          preview: tr("sample.t.t3a07.title"), text: crossText, files: ["tests/README.md"],
                          project: "pigeon", contextTokens: 2400, ruleLabel: tr("sample.notch.7"), created: ago(25),
                          deadline: ago(25).addingTimeInterval(90), secrets: ["npm token"]),
            ],
            prompts: [
                WaitingPrompt(id: "p1", who: local(.claude, "s1", tr("sample.s.s1.title")), title: tr("sample.notch.8"),
                              message: tr("sample.notch.9"), since: ago(40)),
            ],
            notes: [
                NoteInFlight(band: "t-8f2c", from: lead, to: local(.codex, "s2", tr("sample.s.s2.title")), state: .flying,
                             title: tr("sample.t.t8f2c.title"), since: ago(130)),
                NoteInFlight(band: "t-71ab", from: lead, to: far(.codex, "s6", tr("sample.s.s6.title")), state: .delivered,
                             title: tr("sample.t.t71ab.title"), since: ago(242)),
            ],
            replies: [
                Reply(band: "t-5c11", from: local(.codex, "s3", tr("sample.s.s3.title")), to: lead, title: tr("sample.t.t5c11.title"),
                      answer: tr("sample.t.t5c11.reply"),
                      at: ago(20), unread: true, canForward: true, duration: "0:52"),
                Reply(band: "t-4b90", from: local(.codex, "s2", tr("sample.s.s2.title")), to: lead, title: tr("sample.t.t4b90.title"),
                      answer: tr("sample.t.t4b90.reply"), at: ago(780),
                      unread: false, canForward: true, duration: "0:04"),
            ],
            compose: ComposeData(
                devices: [
                    ComposeDevice(id: "local", name: tr("device.here"), isLocal: true, agents: [
                        ComposeAgent(agent: .claude, models: claudeModels, defaultModel: "Opus 5.5", defaultEffort: .high,
                                     sessions: [SessionRef(id: "s1", title: tr("sample.s.s1.title"))]),
                        ComposeAgent(agent: .codex, models: codexModels, defaultModel: "GPT-5.5", defaultEffort: .medium,
                                     sessions: [SessionRef(id: "s2", title: tr("sample.s.s2.title")), SessionRef(id: "s3", title: tr("sample.s.s3.title"))]),
                        ComposeAgent(agent: .cursor, models: cursorModels, defaultModel: "Composer 2"),
                        ComposeAgent(agent: .deepseek, enabled: false, disabledReason: tr("sample.notch.10"),
                                     models: dsModels, defaultModel: "DeepSeek V4 Flash", defaultEffort: .low),
                    ]),
                    ComposeDevice(id: chen, name: "CHEN", isLocal: false, agents: [
                        ComposeAgent(agent: .codex, models: Array(codexModels.prefix(2)), defaultModel: "GPT-5.5", defaultEffort: .high,
                                     sessions: [SessionRef(id: "s6", title: tr("sample.s.s6.title")), SessionRef(id: "s7", title: tr("sample.s.s7.title"))]),
                        ComposeAgent(agent: .claude, models: claudeModels, defaultModel: "Sonnet 5.5", defaultEffort: .medium,
                                     sessions: [SessionRef(id: "s8", title: tr("sample.s.s8.title"))]),
                        ComposeAgent(agent: .cursor, enabled: false, disabledReason: tr("sample.notch.11"),
                                     models: cursorModels, defaultModel: "Composer 2"),
                    ], remoteProjects: [RemoteProject(id: "demo-pigeon", name: "pigeon", path: "F:/Code/Projects/pigeon")]),
                ],
                projects: [
                    ProjectRef(name: "pigeon", path: "/Users/demo/Projects/pigeon"),
                    ProjectRef(name: "notes", path: "/Users/demo/Projects/notes"),
                ],
                defaultTarget: TargetKey(agent: .codex, device: "local")),
            settings: NotchSettings(secrets: .warn, crossTimeoutSec: 90)
        )
    }

    /// 示例（现在算起）
    public static var sample: NotchModel { sample() }

    /// 演示里“来一件”用：一件新的转派、拆活或跨设备
    public static func sampleItem(_ kind: QueueKind, now: Date = Date(), id: String = UUID().uuidString) -> QueueItem {
        let local = { (a: AgentKind, s: String, t: String) in Endpoint(agent: a, session: s, sessionTitle: t) }
        switch kind {
        case .relay:
            return QueueItem(id: id, kind: .relay, from: local(.cursor, "s4", tr("sample.s.s4.title")), to: local(.codex, "", ""),
                             preview: tr("sample.demo.preview"), text: tr("sample.notch.12"),
                             ruleLabel: tr("sample.notch.13"), created: now)
        case .split:
            return QueueItem(id: id, kind: .split, from: local(.claude, "s1", tr("sample.s.s1.title")), to: local(.codex, "", ""),
                             preview: tr("sample.notch.14"), created: now,
                             parts: [QueuePart(to: local(.codex, "", ""), preview: tr("sample.demo.preview2")),
                                     QueuePart(to: local(.cursor, "", ""), preview: tr("sample.demo.preview3")),
                                     QueuePart(to: local(.deepseek, "", ""), preview: tr("sample.demo.preview4"))])
        case .edit:
            return QueueItem(id: id, kind: .edit, from: local(.codex, "s2", tr("sample.s.s2.title")), to: local(.claude, "", ""),
                             preview: tr("sample.demo.preview5"), text: tr("sample.demo.preview5"),
                             project: "/Users/demo/Code/pigeon", created: now, deadline: now.addingTimeInterval(90))
        case .cross:
            return QueueItem(id: id, kind: .cross, band: "t-" + id.prefix(4).lowercased(), from: local(.claude, "s1", tr("sample.s.s1.title")),
                             to: Endpoint(agent: .codex, device: "remote-control:env_chen", deviceName: "CHEN", isLocal: false,
                                          session: "s6", sessionTitle: tr("sample.s.s6.title")),
                             preview: tr("sample.notch.15"), text: tr("sample.notch.16"),
                             contextTokens: 900, created: now, deadline: now.addingTimeInterval(90))
        }
    }
}
