import Foundation
import Testing
@testable import Pigeon

struct RoleEvidenceTests {
    private func write(_ value: Any, _ url: URL) throws {
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try JSONSerialization.data(withJSONObject: value).write(to: url)
    }

    @Test func migratedPluginTracksEvidenceAndExplicitChoices() throws {
        let home = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: home) }
        let registry = home.appendingPathComponent(".claude/plugins/installed_plugins.json")
        let local = home.appendingPathComponent(".claude/settings.local.json")
        let lead = ["agent": "claude", "loft": "local"]
        let key = "claude@local"
        var settings: [String: Any] = [
            "connect": ["v": 1], "lead": lead,
            "dispatch": ["rules": [["when": "规划", "kw": "规划", "to": key]]]
        ]
        func roster(_ by: String = "migrated", changed: Int = 0) -> Dispatch.Roster {
            let added: [String: Any] = ["by": by, "places": ["plugin"], "changedAt": changed]
            settings["agents"] = ["claude": ["added": added, "mcp": ["send": "yes"]]]
            return Dispatch.Roster(settings, home: home)
        }
        try write(["plugins": ["pigeon@pigeon": [["version": " "]], "not-pigeon@pigeon": [["version": "1"]]]], registry)
        try write(["note": "/repo/pigeon/scripts/forward.sh"], local)
        let ghost = roster()
        #expect(!ghost.canLeadKey(key))
        #expect(ghost.canLeadKey("claude@remote"))
        #expect(Dispatch.leadsJSON(settings: settings, roster: ghost).isEmpty)
        #expect(Dispatch.promptText(settings: settings, alive: [], forLead: key, roster: ghost).isEmpty)
        #expect(roster("app").canLeadKey(key))
        #expect(roster(changed: 10).canLeadKey(key))
        #expect(Dispatch.leadKeys(settings: ["lead": lead]) == [key])

        try write(["hooks": ["Stop": [["hooks": [["type": "command", "command": "${CLAUDE_PLUGIN_ROOT}/scripts/forward.sh"]]]]]], local)
        let hooked = roster()
        #expect(ghost != hooked)
        #expect(Dispatch.leadsJSON(settings: settings, roster: hooked) == [lead])
        #expect(Dispatch.promptText(settings: settings, alive: [], roster: hooked).contains("你自己做"))
        settings["leads"] = []
        #expect(Dispatch.leadKeys(settings: settings, roster: hooked).isEmpty)
        settings["leads"] = [lead]
        try write(["plugins": ["pigeon@pigeon": [["installPath": "/fixture/pigeon"]]]], registry)
        try write(["enabledPlugins": ["pigeon@pigeon": true]], local)
        #expect(roster().canLeadKey(key, place: "plugin"))
        try write(["enabledPlugins": ["pigeon@pigeon": false]], local)
        #expect(!roster().canLeadKey(key))
        #expect(!roster("cli").canLeadKey(key))
    }

    @Test func desktopCannotGrantPluginOrLoseReceiver() throws {
        let home = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: home) }
        let wrapper = home.appendingPathComponent("pigeon-mcp")
        let config = home.appendingPathComponent("Library/Application Support/Claude/claude_desktop_config.json")
        let added: [String: Any] = ["by": "migrated", "places": ["desktop", "plugin", "cli"]]
        let desktop = ["agent": "claude", "loft": "local", "place": "desktop"]
        let settings: [String: Any] = ["agents": ["claude": ["added": added]], "leads": [["agent": "claude"], desktop]]
        func snapshot() -> Dispatch.Roster { Dispatch.Roster(settings, home: home, wrapper: wrapper) }
        var entry: [String: Any] = ["command": wrapper.path, "args": ["--place", "desktop", "--client", "claude"]]
        try write(["mcpServers": ["pigeon": entry]], config)
        #expect(!snapshot().canLeadKey("claude@local"))
        try Data("#!/bin/sh\nexit 1\n".utf8).write(to: wrapper)
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: wrapper.path)
        #expect(Dispatch.leadsJSON(settings: settings, roster: snapshot()) == [desktop])
        var pluginOnly = settings
        pluginOnly["leads"] = [["agent": "claude"]]
        pluginOnly["dispatch"] = ["rules": [["when": "规划", "to": "claude@local"]]]
        #expect(Dispatch.promptText(settings: pluginOnly, alive: [], forLead: "claude@local", roster: snapshot()).isEmpty)
        entry["disabled"] = true
        try write(["mcpServers": ["pigeon": entry]], config)
        #expect(!snapshot().canLeadKey("claude@local"))
        #expect(snapshot().canReceive("claude"))
    }

    @Test func copilotPlaces() {
        for places in [["config"], ["cli-mcp"], ["acp"], ["config", "cli-mcp", "acp"]] {
            let settings: [String: Any] = [
                "connect": ["v": 1], "agents": ["copilot": ["added": ["places": places]]],
                "leads": ["config", "cli-mcp", "acp"].map { ["agent": "copilot", "place": $0] }
            ]
            let roster = Dispatch.Roster(settings)
            let senders = places.filter { $0 != "acp" }
            #expect(roster.canLeadKey("copilot@local") == !senders.isEmpty)
            #expect(roster.canReceive("copilot") == places.contains("acp"))
            #expect(Dispatch.leadsJSON(settings: settings).compactMap { $0["place"] } == senders)
            for place in ["config", "cli-mcp", "acp", "other"] {
                #expect(roster.canLeadKey("copilot@local", place: place) == senders.contains(place))
            }
        }
        #expect(!Dispatch.Roster([:]).canLeadKey("copilot@local", place: "acp"))
    }
}
