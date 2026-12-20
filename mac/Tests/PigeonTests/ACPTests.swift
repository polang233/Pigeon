import Foundation
import PigeonNotch
import Testing
@testable import Pigeon

private func acpEntry(_ places: [String]) -> [String: Any] {
    ["added": ["places": places]]
}

@Test func acpRoutingKeepsMCPSeparate() {
    let rules = [
        ["id": "review", "kw": "审查", "when": "审查", "to": "cursor@local"],
        ["id": "code", "kw": "代码", "when": "代码", "to": "gemini@local", "fb": "cursor@local"]
    ]
    var settings: [String: Any] = [
        "leads": [["agent": "cursor", "place": "config"], ["agent": "gemini", "place": "acp"], ["agent": "opencode"]],
        "agents": ["cursor": acpEntry(["config"]), "gemini": acpEntry(["acp"]), "opencode": acpEntry(["acp"])],
        "dispatch": ["rules": rules]
    ]
    let roster = Dispatch.Roster(settings)
    #expect(!Dispatch.Roster([:]).canReceive("cursor"))
    #expect(!roster.canReceive("cursor") && !roster.canReceive("copilot"))
    #expect(roster.canReceive("opencode") && !roster.canReceive("opencode", loft: "win"))
    #expect(Dispatch.leadKeys(settings: settings) == ["cursor@local"])
    #expect(Dispatch.leadsJSON(settings: settings) == [["agent": "cursor", "loft": "local", "place": "config"]])
    #expect(Dispatch.promptText(settings: settings, alive: []).contains("你自己做"))
    #expect(Dispatch.promptText(settings: settings, alive: ["cursor@local"], forLead: "claude@local").isEmpty)

    var input = Dispatch.Input()
    #expect(Dispatch.suggest(text: "代码", to: nil, Dispatch.context(settings: settings, input: input)).suggested.isEmpty)
    input.alive = ["cursor@local", "gemini@local", "gemini@win"]
    input.quota = ["gemini@local": 10]
    let ctx = Dispatch.context(settings: settings, input: input)
    #expect(ctx.alive == ["gemini@local"])
    #expect(Dispatch.suggest(text: "审查", to: nil, from: "you", ctx).suggested.isEmpty)
    #expect(Dispatch.suggest(text: "审查", to: nil, from: "cursor@local", ctx).suggested == "cursor@local")
    #expect(Dispatch.suggest(text: "代码", to: nil, from: "you", ctx).suggested == "gemini@local")
    settings["agents"] = ["cursor": acpEntry(["config", "acp"]), "gemini": acpEntry(["acp"])]
    let both = Dispatch.context(settings: settings, input: input)
    #expect(Dispatch.suggest(text: "代码", to: nil, from: "you", both).suggested == "cursor@local")
    settings["devices"] = ["hidden": ["local"]]
    #expect(Dispatch.context(settings: settings, input: input).alive == [])
}

@MainActor @Test func acpNotchShowsOnlyEnabledLocalCLIs() throws {
    let yes = AgentStatus(installed: true, running: true, detail: "")
    var detected = Agents(claude: yes, codex: yes, cursor: yes, deepseek: yes, antigravity: yes, minimax: yes)
    let settings: [String: Any] = [
        "connect": ["v": 1],
        "agents": ["cursor": acpEntry(["acp"]), "gemini": acpEntry(["config"]),
                   "copilot": acpEntry(["config", "acp"]), "opencode": acpEntry(["acp"])],
        "devices": ["models": ["copilot@local": ["model": "old", "effort": "high"]]]
    ]
    func model() -> NotchModel {
        NotchBridge.build(settings: settings, lofts: [
            ["id": "local", "projects": [["path": "/demo"]], "sessions": [["id": "old", "agent": "copilot"]]],
            ["id": "win"]
        ], queue: [], snapshot: Watch.Snapshot(), agents: detected, codexModels: [], readBands: [])
    }
    #expect(model().compose.devices.first?.agents.isEmpty == true)
    detected.acpAvailable = ["cursor", "gemini", "copilot", "opencode"]
    let data = model().compose
    let local = try #require(data.devices.first?.agents)
    #expect(local.map(\.agent) == [.cursor, .copilot, .opencode])
    #expect(local.allSatisfy { $0.viaACP && $0.enabled && $0.sessions.isEmpty && $0.models.isEmpty &&
        $0.defaultModel.isEmpty && $0.defaultEffort == nil })
    #expect(data.projects.map(\.path) == ["/demo"])
    #expect(data.devices.last?.agents.map(\.agent) == [.codex])
}

extension HubHTTPTests {
    @Test func acpDetectsExecutableFilesOnly() throws {
        let cli = bin.appendingPathComponent("cursor-agent")
        try Data().write(to: cli)
        #expect(!ACPAgent.cursor.available())
        try fakeCLI(cli)
        #expect(ACPAgent.cursor.available())
        #expect(!ACPAgent.cursor.available(env: ["PIGEON_BIN_DIRS": "", "PATH": bin.path]))
        #expect(!ACPAgent.cursor.available(env: ["PIGEON_BIN_DIRS": ".", "PATH": bin.path]))
        try FileManager.default.createDirectory(at: bin.appendingPathComponent("gemini"), withIntermediateDirectories: true)
        #expect(!ACPAgent.gemini.available())
        try FileManager.default.createSymbolicLink(at: bin.appendingPathComponent("opencode"), withDestinationURL: cli)
        #expect(ACPAgent.opencode.available())
        try FileManager.default.removeItem(at: cli)
        #expect(!ACPAgent.opencode.available())
    }

    @Test(.enabled(if: TestEnv.hasNode)) func acpSendAndDispatch() async throws {
        let ids = ["cursor", "gemini", "copilot", "opencode"]
        for command in ids {
            try fakeCLI(bin.appendingPathComponent(command))
        }
        let cursorAgent = bin.appendingPathComponent("cursor-agent")
        let settings: [String: Any] = [
            "connect": ["v": 1], "leads": [["agent": "claude"]],
            "agents": ["claude": acpEntry(["plugin"]), "cursor": acpEntry(["config", "acp"]),
                       "gemini": acpEntry(["config"]), "copilot": acpEntry(["acp"]), "opencode": acpEntry(["acp"])],
            "devices": ["off": ["local": ["copilot"]]],
            "dispatch": ["rules": [["id": "review", "to": "cursor@local", "kw": "审查", "when": "审查"]]]
        ]
        try Settings.save(jsonBytes(settings))
        let hub = try await startHub()
        defer { hub.stop() }
        hub.pluginScriptsOverride = try fakePlugin(script: Self.recorder)
        let c = Client(port: hub.port)
        let stale = jsonBytes(["alive": ids.map { "\($0)@local" } + ["opencode@win"], "text": "过期的建议"])
        let request: [String: Any] = ["to": ["agent": "cursor"], "text": "审查"]
        _ = try await c.get("/api/detect")
        let rejected = json(try await c.request("PUT", "/api/dispatch", body: stale).1)
        #expect(rejected["alive"] as? [String] == ["opencode@local"])
        #expect(rejected["text"] as? String == "")
        #expect(try await c.post("/api/send", request).0 == 409)
        for agent in ["gemini", "copilot"] {
            #expect(try await c.post("/api/send", ["to": ["agent": agent], "text": "x"]).0 == 501)
        }
        for field in ["session", "loft", "model", "effort"] {
            var body = request
            if field == "session" || field == "loft" { body["to"] = ["agent": "cursor", field: "old"] }
            else { body[field] = "high" }
            #expect(try await c.post("/api/send", body).0 == 400)
        }
        let record = Paths.dataDir.appendingPathComponent("fake-call.json")
        #expect(!FileManager.default.fileExists(atPath: record.path))
        try fakeCLI(cursorAgent)
        _ = try await c.get("/api/detect")
        let fresh = json(try Data(contentsOf: Paths.dispatchFile))
        #expect(fresh["alive"] as? [String] == ["cursor@local", "opencode@local"])
        #expect((fresh["text"] as? String)?.contains("Cursor") == true)
        #expect(json(try await c.post("/api/dispatch/suggest", ["text": "审查"]).1)["suggested"] as? String == "cursor@local")

        // 插件只增删位置，接入记录仍在，下一次轮询也要重算。
        try Settings.update {
            $0["devices"] = nil
            $0["agents"] = Dictionary(uniqueKeysWithValues: ids.map { ($0, acpEntry(["acp"])) })
        }
        hub.queue.sync { hub.loftsTickFired() }
        for agent in ids {
            let result = try await c.post("/api/send", [
                "to": ["agent": agent], "text": "审查\n正文", "cwd": bin.path, "project": "demo",
                "model": "", "effort": "", "why": ["reason": "复核"]
            ])
            #expect(result.0 == 200 && json(result.1)["ok"] as? Bool == true)
            let call = json(try Data(contentsOf: record))
            #expect(call["args"] as? [String] == ["new", "--loft=local", "--title=审查", "--agent=\(agent)",
                                                  "--project=demo", "--cwd=\(bin.path)", "--reason=复核", "--stdin", "--json"])
            #expect(call["stdin"] as? String == "审查\n正文" && call["user"] as? Bool == true)
        }
        try Settings.update { Settings.merge(&$0, patch: ["agents": ["cursor": acpEntry(["config"])]]) }
        hub.queue.sync { hub.loftsTickFired() }
        #expect(json(try Data(contentsOf: Paths.dispatchFile))["alive"] as? [String] == ["copilot@local", "gemini@local", "opencode@local"])
        #expect(try await c.post("/api/send", request).0 == 501)
        #expect(json(try await c.post("/api/dispatch/suggest", ["text": "审查"]).1)["suggested"] as? String == "")
        // CLI 在两次检测之间被移除时，旧网页推来的名单也不能重新启用它。
        try FileManager.default.removeItem(at: bin.appendingPathComponent("opencode"))
        let missing = json(try await c.request("PUT", "/api/dispatch", body: stale).1)
        #expect(missing["alive"] as? [String] == ["copilot@local", "gemini@local"])
        #expect(try await c.post("/api/send", ["to": ["agent": "opencode"], "text": "x"]).0 == 409)
    }

    @Test(.enabled(if: TestEnv.hasNode)) func acpAgentPlacesAndHandshake() async throws {
        let fm = FileManager.default
        let log = bin.appendingPathComponent("received")
        let cursor = MCPInstall.Client.cursor.configFile
        let original = try? Data(contentsOf: cursor)
        defer {
            if let original { try? original.write(to: cursor) }
            else { try? fm.removeItem(at: cursor) }
        }
        try fakeCLI(bin.appendingPathComponent("cursor-agent"), script: #"""
        #!/usr/bin/env node
        const fs = require('node:fs');
        const lines = require('node:readline').createInterface({ input: process.stdin });
        lines.on('line', line => {
          const { id, method } = JSON.parse(line);
          fs.appendFileSync(__dirname + '/received', process.argv.slice(2).join(' ') + ' ' + method + '\n');
          console.log(JSON.stringify({ jsonrpc: '2.0', id, result: {
            protocolVersion: 1, agentCapabilities: { loadSession: true, _meta: { private: 'omit' } }
          } }));
        });
        """#)
        let hub = try await startHub()
        defer { hub.stop() }
        hub.pluginScriptsOverride = Paths.packageDir.appendingPathComponent("../plugin/scripts").standardizedFileURL
        let c = Client(port: hub.port)
        let acp: [String: Any] = ["agent": "cursor", "places": ["acp"]]
        #expect(try await c.post("/api/agents/add", ["agent": "cursor", "places": "acp"]).0 == 400)
        #expect(try await c.post("/api/agents/add", ["agent": "cursor", "places": ["acp,config"]]).0 == 400)
        #expect(try await c.post("/api/agents/add", acp).0 == 200)
        #expect(try await c.post("/api/agents/add", ["agent": "opencode"]).0 == 200)
        #expect(!fm.fileExists(atPath: MCPInstall.wrapperURL.path))
        #expect((try? Data(contentsOf: cursor)) == original)
        let list = json(try await c.get("/api/agents").1)
        let agents = try #require(list["agents"] as? [[String: Any]])
        let commands = ["cursor": "cursor-agent acp", "gemini": "gemini --acp",
                        "copilot": "copilot --acp --stdio", "opencode": "opencode acp"]
        for (id, command) in commands {
            let family = try #require(agents.first { $0["id"] as? String == id })
            let state = try #require(family["acp"] as? [String: Any])
            #expect(state["command"] as? String == command)
            #expect(state["enabled"] as? Bool == (id == "cursor" || id == "opencode"))
            #expect(state["available"] as? Bool == (id == "cursor"))
            #expect(family["login"] as? String != "ok")
        }
        #expect(!fm.fileExists(atPath: log.path))
        let result = json(try await c.post("/api/agents/test", acp).1)
        #expect(result["ok"] as? Bool == true && result["agent"] as? String == "cursor")
        #expect(result["protocolVersion"] as? Int == 1)
        #expect(result["agentCapabilities"] as? [String: Bool] == ["loadSession": true])
        #expect(result["singleTurn"] as? Bool == true)
        #expect(try String(contentsOf: log, encoding: .utf8) == "acp initialize\n")
        #expect(try await c.post("/api/agents/remove", acp).0 == 200)
        #expect(try await c.post("/api/agents/add", ["agent": "cursor"]).0 == 200)
        #expect(fm.isExecutableFile(atPath: MCPInstall.wrapperURL.path))
        #expect(!Dispatch.Roster(Settings.object()).canReceive("cursor"))
        #expect(try await c.post("/api/agents/add", ["agent": "cursor", "places": ["acp", "config"]]).0 == 200)
        #expect(Dispatch.Roster(Settings.object()).canReceive("cursor"))
        #expect(MCPInstall.isInstalled(client: .cursor))
    }
}
