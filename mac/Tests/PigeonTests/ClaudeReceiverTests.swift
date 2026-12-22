import Foundation
import PigeonNotch
import Testing
@testable import Pigeon

private func claudeSettings(_ places: [String]) -> [String: Any] {
    [
        "connect": ["v": 1],
        "agents": ["claude": ["added": ["places": places], "mcp": ["send": "no", "read": "off"]],
                   "codex": ["added": ["places": ["config"]]]],
        "leads": [["agent": "claude"], ["agent": "claude", "place": "desktop"], ["agent": "claude", "place": "cli"]],
        "dispatch": ["rules": [["id": "plan", "when": "规划", "kw": "规划", "to": "claude@local", "ask": true]]]
    ]
}

private func claudeList(_ login: String, enabled: Bool = true, available: Bool = true, source: String = "cli") -> Data {
    let status: [String: Any] = ["enabled": enabled, "available": available, "login": login, "source": source]
    return jsonBytes(["agents": [["id": "claude", "receive": "claude-code", "claudeCode": status]]])
}

@Test func claudeReceiverSeparatesPlacesAndDevices() {
    #expect(!Dispatch.Roster([:]).canReceive("claude"))
    for places in [[], ["plugin"], ["desktop"], ["plugin", "desktop"]] {
        #expect(!Dispatch.Roster(claudeSettings(places)).canReceive("claude"))
    }
    let only = claudeSettings(["cli"])
    #expect(Dispatch.Roster(only).canReceive("claude"))
    #expect(!Dispatch.Roster(only).canReceive("claude", loft: "win"))
    #expect(Dispatch.leadKeys(settings: only).isEmpty)
    #expect(Dispatch.leadsJSON(settings: claudeSettings(["desktop", "cli"])) ==
            [["agent": "claude", "loft": "local", "place": "desktop"]])
    #expect(Dispatch.leadsJSON(settings: claudeSettings(["plugin", "cli"])) ==
            [["agent": "claude", "loft": "local"]])
    #expect(Dispatch.leadsJSON(settings: claudeSettings(["plugin", "desktop", "cli"])).count == 2)
    #expect(Dispatch.leadKeys(settings: ["lead": ["agent": "claude", "place": "cli"]]).isEmpty)
    var settings = only
    settings["devices"] = ["off": ["local": ["claude"]]]
    #expect(!Dispatch.Roster(settings).canReceive("claude"))
    settings["devices"] = ["hidden": ["local"]]
    #expect(!Dispatch.Roster(settings).canReceive("claude"))
}

@Test func claudeReceiverNeedsPluginStatus() throws {
    let settings = claudeSettings(["cli", "plugin"])
    var input = try #require(Dispatch.Input(["alive": ["claude@local", "claude@win"], "claude": ["ready": true]]))
    func suggestion(_ from: String) -> Dispatch.Suggestion {
        Dispatch.suggest(text: "规划", to: nil, from: from, Dispatch.context(settings: settings, input: input))
    }
    #expect(suggestion("you").suggested.isEmpty)
    #expect(suggestion("claude@local").suggested == "claude@local")
    #expect(!suggestion("claude@local").ask)
    for data in [claudeList("unknown"), claudeList("loggedOut"), claudeList("ok", enabled: false),
                 claudeList("ok", available: false), jsonBytes(["agents": [["id": "claude", "login": "ok"]]]), Data()] {
        let check = input.claude.beginCheck()
        input.claude.update(data, started: check)
        #expect(!input.claude.ready)
        #expect(suggestion("you").suggested.isEmpty)
    }
    // 先发后到的旧回包不能覆盖新状态，即使两次检查使用相同的时刻。
    let now = ContinuousClock.now
    let earlier = input.claude.beginCheck(at: now - .seconds(1))
    let latest = input.claude.beginCheck(at: now)
    #expect(earlier.at < latest.at)
    input.claude.update(claudeList("loggedOut"), started: latest)
    input.claude.update(claudeList("ok"), started: earlier)
    #expect(!input.claude.ready)
    let first = input.claude.beginCheck(at: now)
    let second = input.claude.beginCheck(at: now)
    #expect(first != second)
    input.claude.update(claudeList("ok"), started: first)
    #expect(!input.claude.ready)
    input.claude.update(claudeList("loggedOut"), started: second)
    input.claude.update(claudeList("ok"), started: first)
    #expect(input.claude.canLogin && !input.claude.ready)
    let expired = input.claude.beginCheck(at: now - .seconds(121))
    input.claude.update(claudeList("ok"), started: expired)
    #expect(suggestion("you").suggested.isEmpty)
    let current = input.claude.beginCheck()
    input.claude.update(claudeList("ok", source: "desktop"), started: current)
    #expect(Dispatch.context(settings: settings, input: input).alive == ["claude@local"])
    #expect(suggestion("you").suggested == "claude@local" && suggestion("you").ask)
    #expect(Dispatch.context(settings: claudeSettings(["plugin"]), input: input).alive == [])
    let legacy = try #require(Dispatch.Input(["text": "旧的 Claude 建议"]))
    #expect(legacy.needsClaudeRebuild(settings: settings))
}

@Test func claudeReceiverFallbackAndSelfTest() throws {
    var settings = claudeSettings(["cli"])
    settings["dispatch"] = ["rules": [["id": "review", "kw": "审", "to": "codex@local", "fb": "claude@local"]]]
    var input = try #require(Dispatch.Input(["alive": ["codex@local", "claude@local"], "quota": ["codex@local": 5]]))
    func target() -> String {
        Dispatch.suggest(text: "审一下", to: nil, from: "you", Dispatch.context(settings: settings, input: input)).suggested
    }
    #expect(target() == "codex@local")
    let check = input.claude.beginCheck()
    input.claude.update(jsonBytes(["agent": "claude", "claudeCode": ["enabled": true, "available": true, "login": "ok", "source": "cli"]]), started: check)
    #expect(target() == "claude@local")
    settings["agents"] = claudeSettings(["desktop"])["agents"]
    #expect(target() == "codex@local")
}

@MainActor @Test func claudeReceiverNotchKeepsOriginalSessionsSeparate() {
    let yes = AgentStatus(installed: true, running: true, detail: "")
    let agents = Agents(claude: yes, codex: yes, cursor: yes, deepseek: yes, antigravity: yes, minimax: yes)
    let model = NotchBridge.build(settings: claudeSettings(["cli", "plugin"]), lofts: [
        ["id": "local", "sessions": [["id": "hook", "agent": "claude"]]], ["id": "win"]
    ], queue: [], snapshot: Watch.Snapshot(), agents: agents, codexModels: [], readBands: [])
    #expect(model.sessions.map(\.id) == ["hook"])
    #expect(!model.compose.devices.flatMap(\.agents).contains { $0.agent == .claude && $0.enabled })
    #expect(Hub.openArguments(agent: "claude", session: "").args == nil)
    #expect(Hub.openArguments(agent: "claude", session: "hook").args == nil)
}

extension HubHTTPTests {
    /// 只在内存中调 Hub，绝不监听端口。临时脚本读取固定的接口数据，记录交给插件的参数。
    @Test(.enabled(if: TestEnv.hasNode)) func claudeReceiverSend() async throws {
        let root = TestEnv.root
        let port = UInt16.random(in: 49152...65535)
        let hub = Hub(webRoot: root, port: port)
        let scripts = try fakePlugin(script: """
        import fs from 'node:fs';
        const data = process.env.PIGEON_HOME;
        if (process.argv[2] === 'agents') {
          process.stdout.write(fs.readFileSync(new URL('./list.json', import.meta.url)));
        } else {
          const args = process.argv.slice(2), stdin = fs.readFileSync(0, 'utf8');
          const user = process.env.PIGEON_FROM_AGENT === 'you', port = process.env.PIGEON_PORT;
          fs.writeFileSync(data + '/fake-call.json', JSON.stringify({ args, stdin, user, port }));
          console.log(JSON.stringify(stdin === 'offline' ? { ok: false, reason: 'offline' } : { ok: true }));
        }
        """)
        hub.pluginScriptsOverride = scripts
        let record = Paths.dataDir.appendingPathComponent("fake-call.json")
        let body: [String: Any] = ["to": ["agent": "claude"], "text": "规划\n第二行", "model": "", "effort": "",
                                   "project": "ignored"]
        func send(_ request: [String: Any]) async -> Int {
            let payload = jsonBytes(request)
            return await withCheckedContinuation { result in
                hub.queue.async { hub.performSend(payload) { status, _ in result.resume(returning: status) } }
            }
        }
        func refresh(_ data: Data) async throws {
            try data.write(to: scripts.appendingPathComponent("list.json"))
            let result: Data = await withCheckedContinuation { result in
                hub.queue.async { hub.performPigeonJSON(["agents", "list"]) { _, out in result.resume(returning: out) } }
            }
            #expect(result == data)
        }
        try Settings.save(jsonBytes(claudeSettings(["plugin", "desktop"])))
        #expect(await send(body) == 501)
        try Settings.save(jsonBytes(claudeSettings(["cli"])))
        let original = Settings.load()
        #expect(await send(body) == 409)
        try await refresh(claudeList("loggedOut"))
        #expect(await send(body) == 409)
        try await refresh(claudeList("ok"))
        let live = json(try Data(contentsOf: Paths.dispatchFile))
        #expect((live["alive"] as? [String])?.contains("claude@local") == true)
        for key in ["session", "loft", "model", "effort"] {
            var bad = body
            if key == "session" || key == "loft" { bad["to"] = ["agent": "claude", key: "old"] }
            else { bad[key] = "old" }
            #expect(await send(bad) == 400)
        }
        #expect(!FileManager.default.fileExists(atPath: record.path))
        #expect(await send(body) == 200)
        let call = json(try Data(contentsOf: record))
        #expect(call["args"] as? [String] == ["new", "--loft=local", "--title=规划", "--agent=claude", "--stdin", "--json"])
        // 带目录：默认只读，可改要明确写。没有目录或档位不认识的都拒绝
        func args(_ extra: [String: Any]) async throws -> [String]? {
            guard await send(body.merging(extra) { _, new in new }) == 200 else { return nil }
            return json(try Data(contentsOf: record))["args"] as? [String]
        }
        let head = ["new", "--loft=local", "--title=规划", "--agent=claude"]
        #expect(try await args(["cwd": "/tmp/p"]) == head + ["--cwd=/tmp/p", "--stdin", "--json"])
        #expect(try await args(["cwd": "/tmp/p", "sandbox": "workspace-write"]) == head + ["--cwd=/tmp/p", "--sandbox=workspace-write", "--stdin", "--json"])
        #expect(try await args(["project": "p"]) == head + ["--stdin", "--json"])
        #expect(try await args(["sandbox": "workspace-write"]) == nil)
        #expect(try await args(["cwd": "/tmp/p", "sandbox": "danger-full-access"]) == nil)
        #expect(try await args(["to": ["agent": "claude", "session": "b-123456789a"], "sandbox": "read-only"])
                == ["send", "--agent=claude", "--to=b-123456789a", "--sandbox=read-only", "--stdin", "--json"])
        #expect(try await args(["to": ["agent": "codex"], "sandbox": "read-only", "cwd": "/tmp/p"]) == nil)
        #expect(call["user"] as? Bool == true && call["port"] as? String == String(port))
        #expect(call["stdin"] as? String == "规划\n第二行")
        #expect(Settings.load() == original)
        #expect(await send(["to": ["agent": "claude"], "text": "offline"]) == 200)
        #expect(await send(body) == 409)
        try await refresh(claudeList("unknown"))
        #expect(await send(body) == 409)
        let dispatch = json(try Data(contentsOf: Paths.dispatchFile))
        #expect((dispatch["alive"] as? [String])?.contains("claude@local") == false)
        try await refresh(claudeList("ok"))
        try Settings.save(jsonBytes(claudeSettings(["plugin"])))
        hub.queue.sync { hub.loftsTickFired() }
        #expect(await send(body) == 501)
        #expect(!hub.dispatchInput.claude.ready)
    }

    @Test func claudeNotesStripSessionAndEditQueue() throws {
        let journalFile = Paths.journalFile
        let prior = try? Data(contentsOf: journalFile)
        defer {
            if let prior { try? prior.write(to: journalFile) }
            else { try? FileManager.default.removeItem(at: journalFile) }
        }
        try FileManager.default.createDirectory(at: journalFile.deletingLastPathComponent(), withIntermediateDirectories: true)
        let journal: [String: Any] = ["notes": [[
            "band": "b-123456789a", "state": "home", "access": "edit", "updated": 1000,
            "from": ["agent": "you", "loft": "local"],
            "to": ["agent": "claude", "loft": "local", "session": "b-123456789a", "acpResume": true, "cwd": "/tmp/p"],
            "track": ["method": "claude-code", "claudeSession": "00000000-0000-4000-8000-000000000001", "cwd": "/tmp/p"],
        ]]]
        try jsonBytes(journal).write(to: journalFile)
        let out = json(Hub.notesBody())
        let note = try #require((out["notes"] as? [[String: Any]])?.first)
        #expect(note["access"] as? String == "edit")
        let track = try #require(note["track"] as? [String: Any])
        #expect(track["claudeSession"] == nil)
    }
}
