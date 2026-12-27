import Foundation
import PigeonNotch
import Testing
@testable import Pigeon

/// 设置里刘海外观的写法 → 刘海包的类型；写错的、没写的都落到默认，不会让刘海不显示
@MainActor @Test func notchAppearanceFromSettings() {
    let d = NotchAppearance.standard
    #expect(NotchBridge.appearance(("", "", "", "", "")) == d)
    #expect(NotchBridge.appearance(("pixel", "active", "urgent", "island", "compact")) == NotchAppearance(light: .pixel, lightWhen: .active, ears: .urgent, form: .island, expandedWidth: .compact))
    #expect(NotchBridge.appearance(("rainbow", "sometimes", "big", "square", "wide")) == d)
    #expect(NotchBridge.appearance(("off", "", "off", "notch", "standard")) == NotchAppearance(light: .off, lightWhen: d.lightWhen, ears: .off, form: .notch))
}

@MainActor @Test func notchBarsFromSettings() {
    let bars: [[String: Any]] = [
        ["a": "codex", "on": false, "c": "#FF7EB6"],
        ["a": "claude", "on": "false", "c": "pink"],
    ]
    let look = NotchBridge.appearance(("pixel", "", "", "", ""), bars: bars)
    #expect(look.light == .pixel)
    #expect(look.bars.map(\.agent) == [.codex, .claude, .cursor, .deepseek, .antigravity])
    #expect(look.bars[0] == NotchBar(agent: .codex, on: false, hex: 0xff7eb6))
    #expect(look.bars[1] == NotchBar(agent: .claude))
    #expect(NotchBridge.appearance(("", "", "", "", ""), bars: "bad") == .standard)
}

@MainActor @Test func notchKeepsTaskIdentitiesAfterRemoval() throws {
    let source = ["agent": "x-editor", "session": "origin"]
    let mini = ["agent": "minimax"]
    let queue: [[String: Any]] = [
        ["id": "a", "from": source, "to": mini],
        ["id": "b", "from": mini, "to": source],
        ["id": "c", "from": ["agent": "unknown"], "to": mini],
        ["id": "d", "from": ["agent": "you"], "to": mini]
    ]
    var watch = Watch()
    let event: [String: Any] = ["hook_event_name": "PigeonNote", "from": source, "to": mini]
    for state in ["flying", "home"] {
        _ = watch.ingest(event.merging(["band": state, "state": state]) { $1 }, notify: NotifyPrefs(), watching: true)
    }
    let yes = AgentStatus(installed: true, running: false, detail: "")
    let detected = Agents(claude: yes, codex: yes, cursor: yes, deepseek: yes, antigravity: yes, minimax: yes)
    let settings: [String: Any] = ["connect": ["v": 1], "agents": [
        "codex": ["added": NSNull()], "minimax": ["added": ["at": 1]], "deepseek": ["added": ["at": 2]]]]
    let model = NotchBridge.build(settings: settings, lofts: [["id": "local"]], queue: queue,
                                  snapshot: watch.snapshot, agents: detected, codexModels: [], readBands: [])
    #expect(model.queue.map(\.id) == ["a", "b", "c", "d"])
    #expect(model.queue.map(\.from.agent) == [.unknown, .minimax, .unknown, .you])
    #expect(model.queue.allSatisfy { !$0.canJump })
    #expect(model.queue.first?.from.otherAgentID == "x-editor")
    #expect(model.notes.first?.from.session == "origin" && model.notes.first?.to.agent == .minimax)
    #expect(model.replies.first?.from.agent == .minimax && model.replies.first?.canJump == false)
    #expect(model.replies.first?.to.otherAgentID == "x-editor")
    #expect(model.agents.map(\.agent) == [.deepseek])
    #expect(model.compose.devices.first?.agents.map(\.agent) == [.deepseek])
    #expect(model.compose.defaultTarget == nil)
    #expect(model.lead == .you && NotchModel.empty.lead == .you)
}

@Suite struct DispatchTests {
    static let fixtureURL = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        .appendingPathComponent("tests/fixtures/dispatch-cases.json")

    @Test func snoozeFixtures() throws {
        let url = Self.fixtureURL.deletingLastPathComponent().appendingPathComponent("snooze-cases.json")
        let root = json(try Data(contentsOf: url))
        let now = Date(timeIntervalSince1970: try #require(root["now"] as? Double) / 1000)
        for row in try #require(root["cases"] as? [[String: Any]]) {
            let got = Snooze(row["entry"], now: now)
            let expected = row["expect"] as? [String: Any]
            #expect(got?.until == expected?["until"] as? Double, "\(row["name"] ?? "")")
            #expect(got?.reason == expected?["reason"] as? String, "\(row["name"] ?? "")")
        }
    }

    @Test func fixtureCases() throws {
        let root = json(try Data(contentsOf: Self.fixtureURL))
        let low = (root["low"] as? NSNumber)?.doubleValue ?? 20
        let rules = Dispatch.rules(from: ["dispatch": ["rules": root["rules"] ?? []]])
        let cases = try #require(root["cases"] as? [[String: Any]])
        #expect(cases.count >= 20)
        for c in cases {
            let name = c["name"] as? String ?? ""
            var ctx = Dispatch.Context(rules: rules, low: low)
            ctx.alive = Set((c["alive"] as? [String]) ?? [])
            for (k, v) in c["quota"] as? [String: Any] ?? [:] { ctx.quota[k] = (v as? NSNumber)?.doubleValue }
            ctx.confirmRemote = c["confirmRemote"] as? Bool ?? true
            if let ls = c["leads"] as? [String] {
                ctx.leads = Set(ls)
            } else if let l = c["lead"] as? String {
                ctx.leads = [l]
            } else {
                ctx.leads = []
            }
            ctx.snoozed = Set(Snooze.active(["snooze": c["snooze"] ?? [:]]).keys)
            let got = Dispatch.suggest(text: c["text"] as? String ?? "", to: c["to"] as? String, from: c["from"] as? String, ctx)
            let exp = c["expect"] as? [String: Any] ?? [:]
            #expect(got.rule == exp["rule"] as? String, "\(name): rule")
            #expect(got.suggested == exp["suggested"] as? String, "\(name): suggested")
            #expect(got.fb == exp["fb"] as? Bool, "\(name): fb")
            #expect(got.ask == exp["ask"] as? Bool, "\(name): ask")
            if let kind = exp["kind"] as? String { #expect(got.kind == kind, "\(name): kind") }
            #expect(got.snoozed == exp["snoozed"] as? String, "\(name): snoozed")
        }
    }

    @Test func imageRuleFixtures() throws {
        let root = json(try Data(contentsOf: Self.fixtureURL))
        for rule in try #require(root["imageRules"] as? [[String: Any]]) {
            let fixtures = try #require(root["imageCases"] as? [[String: Any]])
            let reviewed = try #require(root["imageReviewCases"] as? [[String: Any]])
            let holdout = try #require(root["imageHoldoutCases"] as? [[String: Any]])
            for c in fixtures + reviewed + holdout {
                let edit = c["edit"] as? [String: Any] ?? [:]
                if edit["to"] != nil && rule["id"] as? String == "pigeon-image" { continue }
                let rules = Dispatch.rules(from: ["dispatch": ["rules": [rule.merging(edit) { _, new in new }]]])
                let ctx = Dispatch.Context(rules: rules, alive: ["codex@local", "antigravity@local"])
                let got = Dispatch.suggest(text: c["text"] as? String ?? "", to: nil, ctx)
                #expect((!got.rule.isEmpty) == (c["hit"] as? Bool), "\(c["name"] ?? "")")
            }
        }
    }

    @Test func aliveUnlimitedByDefault() {
        let rules = [Dispatch.Rule(id: "r1", kw: "图", to: "codex@x")]
        let s = Dispatch.suggest(text: "画图", to: nil, Dispatch.Context(rules: rules))
        #expect(s.rule == "r1")
        #expect(s.ask)  // 不在本机，默认要问
    }

    @Test func removedTargetsAndOfflineMiniMax() {
        let settings: [String: Any] = [
            "agents": ["codex": ["added": NSNull()], "minimax": ["added": ["at": 1]]],
            "leads": [["agent": "codex"], ["agent": "claude"]],
            "dispatch": ["rules": [
                ["id": "text", "kw": "翻译", "when": "翻译", "to": "minimax@local"],
                ["id": "code", "kw": "代码", "when": "代码", "to": "codex@local"]
            ]]
        ]
        // 迁移前也尊重明确移除的项。未提供在线名单时不能推定 mmx 可用。
        let ctx = Dispatch.context(settings: settings, input: Dispatch.Input())
        #expect(ctx.leads == ["claude@local"])
        #expect(Dispatch.suggest(text: "翻译代码", to: nil, ctx).suggested.isEmpty)
        #expect(Dispatch.promptText(settings: settings, alive: ["codex@local"]).isEmpty)
        #expect(!Dispatch.Roster([:]).allows("minimax"))
        #expect(!Dispatch.Roster(settings).allows("minimax", loft: "remote"))
        #expect(Dispatch.Roster(settings).allows("codex", loft: "remote"))
    }

    @Test func promptTextGeneration() {
        let settings: [String: Any] = [
            "lead": ["kind": "agent", "agent": "claude", "loft": "local"],
            "devices": ["names": ["win": "台式机"]],
            "post": ["confirmRemote": true, "crossTimeoutSec": 90],
            "dispatch": ["rules": [
                ["id": "r1", "when": "生图", "kw": "画图", "to": "codex@local", "fb": "deepseek@local", "ask": false, "on": true, "mode": "must"],
                ["id": "r2", "when": "远程", "kw": "win", "to": "codex@win", "fb": "", "ask": false, "on": true, "mode": "suggest"],
            ]],
        ]
        let prompt = Dispatch.promptText(settings: settings, alive: ["codex@local", "deepseek@local", "codex@win"],
                                         quota: ["codex@local": 15], low: 20)
        #expect(prompt.contains("标了“照做”的要照做"))
        #expect(prompt.contains("生图 → Codex（本机）。它的额度现在只剩 15%，先交给 DeepSeek Harness（本机）。照做"))
        #expect(prompt.contains("远程 → Codex（台式机）。发之前要用户确认"))

        let youSettings: [String: Any] = ["lead": ["kind": "you"], "dispatch": settings["dispatch"]!]
        #expect(Dispatch.promptText(settings: youSettings, alive: ["codex@local"]).isEmpty)
    }

    /// 交给的正好是指挥：写成“你自己做”，不在能接活的名单里也写，不写要确认；改派写的是指挥时写“它额度不够时你自己做”
    @Test func promptTextForLeadItself() {
        let rules: [[String: Any]] = [
            ["id": "p", "when": "规划、拆解", "kw": "规划", "to": "claude@local", "fb": "", "ask": true, "on": true, "mode": "suggest"],
            ["id": "c", "when": "创作", "kw": "创作", "to": "antigravity@local", "fb": "claude@local", "ask": false, "on": true, "mode": "suggest"],
        ]
        let settings: [String: Any] = ["leads": [["agent": "claude"]], "dispatch": ["rules": rules]]
        let prompt = Dispatch.promptText(settings: settings, alive: ["antigravity@local"])
        #expect(prompt.contains("- 规划、拆解 → 你自己做，不用交出去\n"))
        #expect(prompt.contains("- 创作 → Antigravity（本机）。它额度不够时你自己做\n"))
        let low = Dispatch.promptText(settings: settings, alive: ["antigravity@local"], quota: ["antigravity@local": 8], low: 20)
        #expect(low.contains("创作 → Antigravity（本机）。它的额度现在只剩 8%，先你自己做"))

        // 指挥换成 Codex：Claude Code 不在能接活的名单里，规划那条不写，创作那条也不提它
        let codexLead: [String: Any] = ["lead": ["kind": "agent", "agent": "codex", "loft": "local"], "dispatch": ["rules": rules]]
        let other = Dispatch.promptText(settings: codexLead, alive: ["antigravity@local", "codex@local"])
        #expect(!other.contains("规划"))
        #expect(other.contains("- 创作 → Antigravity（本机）\n"))

        // 给派出去的活打标签：建议指挥自己做、它却派了出去，算改判
        var ctx = Dispatch.context(settings: settings, input: Dispatch.Input())
        ctx.alive = ["antigravity@local"]
        let s = Dispatch.suggest(text: "规划一下", to: "antigravity@local", ctx)
        #expect(s.rule == "p" && s.suggested == "claude@local" && !s.ask && s.kind == "override")
    }

    @Test func defaultSettingsHasNoImplicitMcpLeads() {
        #expect(Dispatch.leadsJSON(settings: [:]).isEmpty)
        #expect(Dispatch.leadKeys(settings: [:]).isEmpty)
        #expect(Dispatch.leadKey(settings: [:]) == nil)
        let settings: [String: Any] = [
            "agents": ["claude": ["added": ["places": ["plugin"]]]],
            "dispatch": ["rules": [["id": "plan", "when": "规划", "kw": "规划", "to": "claude@local"]]]
        ]
        let ctx = Dispatch.context(settings: settings, input: Dispatch.Input())
        #expect(ctx.leads.isEmpty)
        #expect(Dispatch.suggest(text: "规划", to: nil, ctx).suggested.isEmpty)
        #expect(Dispatch.promptText(settings: settings, alive: ["claude@local"]).isEmpty)
        let explicit = Dispatch.leadsJSON(settings: ["leads": [["agent": "codex", "loft": "local", "place": "config"]]])
        #expect(explicit.count == 1)
        #expect(explicit[0]["agent"] == "codex")
        #expect(explicit[0]["place"] == "config")
    }

    @Test func sharedLeadsFixtureCases() throws {
        let leadsFixtureURL = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("tests/fixtures/leads-cases.json")
        let root = json(try Data(contentsOf: leadsFixtureURL))
        let cases = try #require(root["cases"] as? [[String: Any]])
        #expect(cases.count >= 8)
        for c in cases {
            let name = c["name"] as? String ?? ""
            let settings = c["settings"] as? [String: Any] ?? [:]
            let wantLeads = try #require(c["expectLeads"] as? [[String: String]])
            let wantKeys = try #require(c["expectLeadKeys"] as? [String])
            #expect(Dispatch.leadsJSON(settings: settings) == wantLeads, "\(name): leadsJSON")
            #expect(Dispatch.leadKeys(settings: settings) == wantKeys, "\(name): leadKeys")
        }
    }
}

@Suite struct StoragePathTests {
    // 即使显式传入 home，defaultDataDir 也会读取并缓存 Paths.home。这里只初始化，不清目录。
    init() { _ = TestEnv.root }

    static let fixtureURL = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        .appendingPathComponent("tests/fixtures/storage-path-cases.json")

    @Test func sharedDataEntryCases() throws {
        let file = Self.fixtureURL.deletingLastPathComponent().appendingPathComponent("storage-entry-cases.json")
        let groups = try JSONDecoder().decode([String: [String]].self, from: Data(contentsOf: file))
        for group in ["lockOrTemp", "ignored", "defaultOnly", "occupied"] {
            let names = try #require(groups[group])
            #expect(!names.isEmpty)
            for name in names {
                let ignore = group == "lockOrTemp" || group == "ignored"
                #expect(Paths.isIgnorableDataDirEntry(name, isDefault: false) == ignore, "\(name)")
                #expect(Paths.isIgnorableDataDirEntry(name, isDefault: true) == (group != "occupied"), "\(name)")
            }
        }
    }

    @Test func sharedPathCases() throws {
        let root = json(try Data(contentsOf: Self.fixtureURL))
        let homePath = try #require(root["home"] as? String)
        let homeURL = URL(fileURLWithPath: homePath)
        let cases = try #require(root["cases"] as? [[String: Any]])
        #expect(cases.count >= 50)
        for c in cases {
            let name = c["name"] as? String ?? ""
            let input = c["input"] as? String ?? ""
            let wantOK = c["ok"] as? Bool ?? false
            let res = Paths.validateStorageDir(input, home: homeURL, checkContents: false)
            #expect(res.ok == wantOK, "\(name) (\(input)): got ok=\(res.ok) code=\(res.code)")
            if wantOK, let wantResolved = c["resolved"] as? String {
                #expect(res.resolved == wantResolved, "\(name) resolved: got \(res.resolved), want \(wantResolved)")
            }
            if !wantOK, let code = c["code"] as? String {
                #expect(res.code == code, "\(name) code: got \(res.code), want \(code)")
            }
        }
    }

    /// 默认目录：~/.config/pigeon；设了 XDG_CONFIG_HOME（绝对路径）用 $XDG_CONFIG_HOME/pigeon。和 plugin/tests/default-migrate.test.mjs 第一条对着
    @Test func defaultDirFollowsXdgConfigHome() {
        let home = URL(fileURLWithPath: "/Users/someone", isDirectory: true)
        #expect(Paths.defaultDataDir(home: home).path == "/Users/someone/.config/pigeon")
        #expect(Paths.defaultDataDir(home: home, xdgConfigHome: "/Users/someone/cfg").path == "/Users/someone/cfg/pigeon")
        #expect(Paths.defaultDataDir(home: home, xdgConfigHome: "/Users/someone/cfg/").path == "/Users/someone/cfg/pigeon")
        // 相对路径、空串不认（XDG 规范要求绝对路径）
        #expect(Paths.defaultDataDir(home: home, xdgConfigHome: "relative/cfg").path == "/Users/someone/.config/pigeon")
        #expect(Paths.defaultDataDir(home: home, xdgConfigHome: "  ").path == "/Users/someone/.config/pigeon")
    }

    /// 旧默认目录 ~/.pigeon 还有没有没迁走的东西；新默认目录算不算已经有东西。和 common.mjs 的 legacyDirState / defaultDirOccupied 同一套规则
    @Test func legacyDirStateAndOccupied() throws {
        let fm = FileManager.default
        let base = TestEnv.temporaryDirectory.appendingPathComponent("pigeon-legacy-state-\(UUID().uuidString)")
        try fm.createDirectory(at: base, withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: base) }
        func stub(_ name: String) -> Data { Data("#!/bin/sh\n\(Paths.forwardStubTag)\nexec \"/new/\(name)\" \"$@\"\n".utf8) }

        // 不存在：没什么要迁的
        let none = Paths.legacyDirState(base.appendingPathComponent("nope"))
        #expect(!none.exists && !none.pending)

        // 真的入口脚本：要迁
        let real = base.appendingPathComponent("real")
        try fm.createDirectory(at: real, withIntermediateDirectories: true)
        try Data("#!/bin/sh\nexec node x\n".utf8).write(to: real.appendingPathComponent("pigeon-mcp"))
        let realState = Paths.legacyDirState(real)
        #expect(realState.exists && realState.hasRealScripts && !realState.hasStubs && realState.pending)
        #expect(!Paths.isForwardingStub(real.appendingPathComponent("pigeon-mcp")))

        // 只有数据：要迁；留过跳转标记（数据搬去别处了）就不算
        let data = base.appendingPathComponent("data")
        try fm.createDirectory(at: data.appendingPathComponent("runs"), withIntermediateDirectories: true)
        try Data("{\"version\":1,\"notes\":[]}".utf8).write(to: data.appendingPathComponent("journal.json"))
        let dataState = Paths.legacyDirState(data)
        #expect(dataState.hasData && Set(dataState.dataNames) == ["journal.json", "runs"] && dataState.pending)
        try Data("{\"version\":1,\"to\":\"\(base.appendingPathComponent("elsewhere").path)\"}\n".utf8).write(to: data.appendingPathComponent(Paths.movedMarkerFile))
        let movedState = Paths.legacyDirState(data)
        #expect(movedState.hasData && movedState.moved && !movedState.pending)

        // 迁完了：只剩转发脚本和跳转标记
        let done = base.appendingPathComponent("done")
        try fm.createDirectory(at: done, withIntermediateDirectories: true)
        for name in Paths.entryScripts { try stub(name).write(to: done.appendingPathComponent(name)) }
        try Data("{\"version\":1,\"to\":\"/new\"}\n".utf8).write(to: done.appendingPathComponent(Paths.movedMarkerFile))
        let doneState = Paths.legacyDirState(done)
        #expect(doneState.hasStubs && !doneState.hasRealScripts && !doneState.hasData && !doneState.pending)
        #expect(Paths.isForwardingStub(done.appendingPathComponent("codex-hook.sh")))

        // 新默认目录：不存在、只有入口脚本和标记、锁——都不算有东西；有数据或别的文件才算
        let target = base.appendingPathComponent("target")
        #expect(!Paths.defaultDirOccupied(target))
        try fm.createDirectory(at: target, withIntermediateDirectories: true)
        for name in ["pigeon-mcp", "codex-hook.sh", Paths.dshPatchFile, Paths.dataMarkerFile, Paths.movingMarkerFile, ".DS_Store"] {
            try Data("x".utf8).write(to: target.appendingPathComponent(name))
        }
        #expect(!Paths.defaultDirOccupied(target))
        try Data("{}".utf8).write(to: target.appendingPathComponent("journal.json"))
        #expect(Paths.defaultDirOccupied(target))
    }

    /// 设了 PIGEON_HOME（测试里一直设着）时什么都不迁：不看旧目录，也不起 node
    @Test func migrationSkippedUnderPigeonHome() {
        #expect(Paths.envValue("PIGEON_HOME") != nil)
        #expect(!Paths.usesLegacyDefault)
        #expect(Paths.activeDefaultDir.path == Paths.defaultDataDir.path)
        #expect(!StorageMigration.needsRun())
        #expect(StorageMigration.runOnLaunchIfNeeded() == "skipped")
    }

    @Test func diskContentValidation() throws {
        let fm = FileManager.default
        let base = TestEnv.temporaryDirectory.appendingPathComponent("pigeon-path-check-\(UUID().uuidString)")
        try fm.createDirectory(at: base, withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: base) }

        let nonExist = base.appendingPathComponent("brand-new")
        #expect(Paths.validateStorageDir(nonExist.path, home: base, checkContents: true).ok)

        let emptyDir = base.appendingPathComponent("empty")
        try fm.createDirectory(at: emptyDir, withIntermediateDirectories: true)
        #expect(Paths.validateStorageDir(emptyDir.path, home: base, checkContents: true).ok)

        // 不能凭 runs/models/tmp 子目录名接受
        let mlDir = base.appendingPathComponent("ml-project")
        for sub in ["runs", "models", "tmp"] {
            try fm.createDirectory(at: mlDir.appendingPathComponent(sub), withIntermediateDirectories: true)
        }
        let badML = Paths.validateStorageDir(mlDir.path, home: base, checkContents: true)
        #expect(!badML.ok && badML.code == "not_empty")

        // 自定义目录没有 .pigeon-data 标记，即使有 journal.json 也拒绝
        let noMarker = base.appendingPathComponent("no-marker")
        try fm.createDirectory(at: noMarker, withIntermediateDirectories: true)
        try Data("{\"version\":1,\"notes\":[]}".utf8).write(to: noMarker.appendingPathComponent("journal.json"))
        #expect(!Paths.validateStorageDir(noMarker.path, home: base, checkContents: true).ok)

        // 带 .pigeon-data 标记的已有目录接受
        let pigeonDir = base.appendingPathComponent("pigeon-existing")
        try fm.createDirectory(at: pigeonDir, withIntermediateDirectories: true)
        try Data("{\"version\":1}\n".utf8).write(to: pigeonDir.appendingPathComponent(".pigeon-data"))
        try Data("{\"version\":1,\"notes\":[]}".utf8).write(to: pigeonDir.appendingPathComponent("journal.json"))
        #expect(Paths.validateStorageDir(pigeonDir.path, home: base, checkContents: true).ok)

        // 老的默认 ~/.pigeon 没有标记时凭 journal.json 认一次并补上标记
        let legacyDef = base.appendingPathComponent(".pigeon")
        try fm.createDirectory(at: legacyDef, withIntermediateDirectories: true)
        try Data("{\"version\":1,\"notes\":[]}".utf8).write(to: legacyDef.appendingPathComponent("journal.json"))
        #expect(Paths.validateStorageDir(legacyDef.path, home: base, checkContents: true).ok)
        #expect(Paths.hasDataMarker(legacyDef))

        let userDir = base.appendingPathComponent("user-dir")
        try fm.createDirectory(at: userDir, withIntermediateDirectories: true)
        try Data("mine".utf8).write(to: userDir.appendingPathComponent("notes.txt"))
        let badDir = Paths.validateStorageDir(userDir.path, home: base, checkContents: true)
        #expect(!badDir.ok && badDir.code == "not_empty")
        #expect(!Paths.validateStorageDir(userDir.path, home: base, checkContents: true, kind: "tmpDir").ok)

        let regFile = base.appendingPathComponent("plain-file")
        try Data("x".utf8).write(to: regFile)
        let badFile = Paths.validateStorageDir(regFile.path, home: base, checkContents: true)
        #expect(!badFile.ok && badFile.code == "not_directory")

        // 符号链接指向禁止目录：按真实路径拒绝
        let codexDir = base.appendingPathComponent(".codex")
        let libDir = base.appendingPathComponent("Library")
        try fm.createDirectory(at: codexDir, withIntermediateDirectories: true)
        try fm.createDirectory(at: libDir, withIntermediateDirectories: true)
        let linkCodex = base.appendingPathComponent("link-codex")
        let linkLib = base.appendingPathComponent("link-lib")
        let linkTmp = base.appendingPathComponent("link-tmp")
        try fm.createSymbolicLink(at: linkCodex, withDestinationURL: codexDir)
        try fm.createSymbolicLink(at: linkLib, withDestinationURL: libDir)
        try fm.createSymbolicLink(at: linkTmp, withDestinationURL: URL(fileURLWithPath: "/tmp"))
        #expect(Paths.validateStorageDir(linkCodex.path, home: base).code == "forbidden")
        let subCodexPath = linkCodex.appendingPathComponent("sub").path
        let subCodexRes = Paths.validateStorageDir(subCodexPath, home: base)
        #expect(subCodexRes.code == "forbidden", "sub=\(subCodexPath) realTarget=\(Paths.resolveRealPrefix(subCodexPath)) realHome=\(Paths.resolveRealPrefix(base.path)) res=\(subCodexRes)")
        #expect(Paths.validateStorageDir(linkLib.path, home: base).code == "forbidden")
        #expect(Paths.validateStorageDir(linkTmp.path, home: base).code == "forbidden")

        // 未挂载的外接盘：checkContents 拒绝且返回 volume_unmounted
        let unmounted = Paths.validateStorageDir("/Volumes/PigeonUnmountedDisk-SwiftTest/pigeon-data", home: base, checkContents: true)
        #expect(!unmounted.ok && unmounted.code == "volume_unmounted")
        #expect(!fm.fileExists(atPath: "/Volumes/PigeonUnmountedDisk-SwiftTest"))

        // #6：非默认目录里只剩 .pigeon-moved 和 Pigeon 锁/临时文件时按空目录放行；默认目录只有入口脚本时也放行
        let prevUsed = base.appendingPathComponent("prev-used")
        try fm.createDirectory(at: prevUsed.appendingPathComponent("journal.json.lock"), withIntermediateDirectories: true)
        try Data("{\"version\":1,\"to\":\"/tmp/other\"}\n".utf8).write(to: prevUsed.appendingPathComponent(".pigeon-moved"))
        try Data("tmp".utf8).write(to: prevUsed.appendingPathComponent("journal.json.1234.tmp"))
        #expect(Paths.validateStorageDir(prevUsed.path, home: base, checkContents: true).ok, "只剩 .pigeon-moved 和锁/临时文件应允许搬回")

        let defOnlyEntry = base.appendingPathComponent("def-entry-home")
        let defPigeon = defOnlyEntry.appendingPathComponent(".config/pigeon")
        try fm.createDirectory(at: defPigeon, withIntermediateDirectories: true)
        try Data("#!/bin/sh\n".utf8).write(to: defPigeon.appendingPathComponent("pigeon-mcp"))
        try Data("#!/bin/sh\n".utf8).write(to: defPigeon.appendingPathComponent("codex-hook.sh"))
        try Data("patches: []\n".utf8).write(to: defPigeon.appendingPathComponent("dsh-mcp.patch.yml"))
        #expect(Paths.validateStorageDir(defPigeon.path, home: defOnlyEntry, checkContents: true).ok, "默认目录只有入口脚本应允许搬入")

        // 新默认目录 ~/.config/pigeon 没有标记时也凭 journal.json 认一次并补上标记
        let newDefHome = base.appendingPathComponent("new-def-home")
        let newDef = newDefHome.appendingPathComponent(".config/pigeon")
        try fm.createDirectory(at: newDef, withIntermediateDirectories: true)
        try Data("{\"version\":1,\"notes\":[]}".utf8).write(to: newDef.appendingPathComponent("journal.json"))
        #expect(Paths.validateStorageDir(newDef.path, home: newDefHome, checkContents: true).ok)
        #expect(Paths.hasDataMarker(newDef))

        // 迁走以后的旧 ~/.pigeon（只剩转发脚本）不再是默认目录：不能当数据目录用
        let migratedHome = base.appendingPathComponent("migrated-home")
        let oldPigeon = migratedHome.appendingPathComponent(".pigeon")
        try fm.createDirectory(at: oldPigeon, withIntermediateDirectories: true)
        for name in Paths.entryScripts {
            try Data("#!/bin/sh\n\(Paths.forwardStubTag)\nexec \"/x/\(name)\" \"$@\"\n".utf8).write(to: oldPigeon.appendingPathComponent(name))
        }
        let oldRes = Paths.validateStorageDir(oldPigeon.path, home: migratedHome, checkContents: true)
        #expect(!oldRes.ok && oldRes.code == "not_empty", "只剩转发脚本的旧 ~/.pigeon 不该再被当成数据目录")

        // 小问题 7：上级目录无权限读（stat 报 EACCES）时返回 code=io，不按不存在放行
        let lockedParent = base.appendingPathComponent("locked-parent")
        let hiddenSub = lockedParent.appendingPathComponent("sub")
        try fm.createDirectory(at: hiddenSub, withIntermediateDirectories: true)
        try fm.setAttributes([.posixPermissions: 0o000], ofItemAtPath: lockedParent.path)
        defer { try? fm.setAttributes([.posixPermissions: 0o700], ofItemAtPath: lockedParent.path) }
        let ioRes = Paths.validateStorageDir(hiddenSub.path, home: base, checkContents: true)
        #expect(!ioRes.ok && ioRes.code == "io", "不可读目录应返回 code=io，实际: \(ioRes)")
    }
}

@Suite struct DetectorAndWatchTests {
    @Test func extraBinDirsAndNodeVersion() throws {
        let root = TestEnv.temporaryDirectory.appendingPathComponent("det-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: root) }
        try FileManager.default.createDirectory(at: root.appendingPathComponent(".nvm/versions/node/v20.11.0/bin"), withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: root.appendingPathComponent(".nvm/versions/node/v22.16.0/bin"), withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: root.appendingPathComponent(".nvm/alias"), withIntermediateDirectories: true)
        try "22.16.0\n".write(to: root.appendingPathComponent(".nvm/alias/default"), atomically: true, encoding: .utf8)

        let dirs = Detector.extraBinDirs(home: root.path)
        #expect(dirs.contains("\(root.path)/.asdf/shims"))
        #expect(dirs.contains("\(root.path)/.local/share/mise/shims"))
        #expect(dirs.contains("\(root.path)/.nodenv/shims"))
        #expect(dirs.contains("\(root.path)/.fnm/current/bin"))
        let i22 = dirs.firstIndex(of: "\(root.path)/.nvm/versions/node/v22.16.0/bin")!
        let i20 = dirs.firstIndex(of: "\(root.path)/.nvm/versions/node/v20.11.0/bin")!
        #expect(i22 < i20)

        #expect(Detector.parseNodeZstdSupport("v22.15.0"))
        #expect(Detector.parseNodeZstdSupport("v24.1.0"))
        #expect(!Detector.parseNodeZstdSupport("v22.14.9"))
        #expect(!Detector.parseNodeZstdSupport("v20.18.0"))

        // 谁装的 node：页面按它给升级命令
        #expect(Detector.nodeManager(path: "/opt/homebrew/bin/node") == "brew")
        #expect(Detector.nodeManager(path: "\(root.path)/.nvm/versions/node/v20.11.0/bin/node") == "nvm")
        #expect(Detector.nodeManager(path: "/Users/x/.volta/bin/node") == "volta")
        #expect(Detector.nodeManager(path: "") == "")
    }

    // Codex 登没登录：照插件的 codexLoggedIn。有 key 或 auth.json 不跑命令；都没有时看 codex login status 说什么
    @Test func codexLoginStatus() throws {
        let root = TestEnv.temporaryDirectory.appendingPathComponent("cx-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: root) }
        let home = root.appendingPathComponent(".codex")
        try FileManager.default.createDirectory(at: home, withIntermediateDirectories: true)
        func fake(_ name: String, _ body: String) throws -> String {
            let f = root.appendingPathComponent(name)
            try "#!/bin/sh\n\(body)\n".write(to: f, atomically: true, encoding: .utf8)
            try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: f.path)
            return f.path
        }
        let out = try fake("codex-out", "echo 'Not logged in' >&2; exit 1")
        let inn = try fake("codex-in", "[ \"$1 $2\" = 'login status' ] && echo 'Logged in using ChatGPT'")
        let odd = try fake("codex-odd", "exit 3")
        let env = ["PATH": "/usr/bin:/bin"]

        #expect(CodexLogin.check(bin: out, env: env, codexHome: home, home: root.path) == .init(found: true, bin: out, loggedIn: false, via: "cli"))
        #expect(CodexLogin.check(bin: inn, env: env, codexHome: home, home: root.path) == .init(found: true, bin: inn, loggedIn: true, via: "cli"))
        #expect(CodexLogin.check(bin: odd, env: env, codexHome: home, home: root.path).loggedIn == nil)
        #expect(CodexLogin.check(bin: nil, env: env, codexHome: home, home: root.path) == .init(found: false, bin: "", loggedIn: nil, via: ""))
        #expect(CodexLogin.check(bin: out, env: env.merging(["OPENAI_API_KEY": "sk-test"]) { $1 }, codexHome: home, home: root.path).via == "apiKey")
        try "{}".write(to: home.appendingPathComponent("auth.json"), atomically: true, encoding: .utf8)
        #expect(CodexLogin.check(bin: out, env: env, codexHome: home, home: root.path) == .init(found: true, bin: out, loggedIn: false, via: "cli"))
        // 只有空文件，也找不到命令时，不能判断登录状态
        #expect(CodexLogin.check(bin: nil, env: env, codexHome: home, home: root.path) == .init(found: false, bin: "", loggedIn: nil, via: ""))
        // 找命令：PIGEON_CODEX_BIN 优先
        #expect(CodexLogin.findBin(env: ["PIGEON_CODEX_BIN": inn], home: root.path) == inn)
    }

    @Test func watchPartyAgentNames() {
        #expect(Watch.Party.agentName("deepseek") == "DeepSeek Harness")
        #expect(Watch.Party.agentName("antigravity") == "Antigravity")
        #expect(Watch.Party.agentName("cursor") == "Cursor")
        #expect(Watch.Party.agentName("codex") == "Codex")
    }
}

@Suite struct ActivityTests {
    @Test func classify() {
        #expect(Activity.classify(tool: "Read", input: [:]) == "reading")
        #expect(Activity.classify(tool: "Grep", input: [:]) == "reading")
        #expect(Activity.classify(tool: "Edit", input: [:]) == "typing")
        #expect(Activity.classify(tool: "Bash", input: ["command": "swift build -c release"]) == "building")
        #expect(Activity.classify(tool: "Bash", input: ["command": "npm test"]) == "testing")
        #expect(Activity.classify(tool: "Bash", input: ["command": "cargo test"]) == "testing")
        #expect(Activity.classify(tool: "Bash", input: ["command": "node pigeon.mjs send --to x"]) == "delegating")
        #expect(Activity.classify(tool: "Agent", input: [:]) == "delegating")
        #expect(Activity.classify(tool: "Bash", input: ["command": "ls"]) == "thinking")
    }

    @Test func detailTruncates() {
        let long = String(repeating: "a", count: 200)
        #expect(Activity.detail(tool: "Bash", input: ["command": long]).count == 80)
        #expect(Activity.detail(tool: "Read", input: [:]) == "Read")
    }
}

@Suite struct SessionTrackerTests {
    let t0 = Date(timeIntervalSince1970: 1_800_000_000)

    func ev(_ name: String, _ extra: [String: Any] = [:], sid: String = "s1") -> [String: Any] {
        var d: [String: Any] = ["hook_event_name": name, "session_id": sid, "cwd": "/tmp/proj"]
        for (k, v) in extra { d[k] = v }
        return d
    }

    @Test func turnLifecycle() {
        var t = SessionTracker()
        t.ingest(ev("UserPromptSubmit", ["prompt": "修一下登录\n第二行"]), now: t0)
        var e = t.entry(agent: "claude", id: "s1")!
        #expect(e.state == "run" && e.activity == "thinking" && e.title == "修一下登录")
        // Claude Code 自己发起的一轮（后台任务做完的通知、斜杠命令）不改标题
        for raw in ["<task-notification>\n<task-id>b1</task-id>", "<command-name>/clear</command-name>", "  \n<local-command-stdout>x</local-command-stdout>"] {
            t.ingest(ev("UserPromptSubmit", ["prompt": raw]), now: t0)
        }
        #expect(t.entry(agent: "claude", id: "s1")!.title == "修一下登录")
        #expect(SessionTracker.title("<b>粗体</b> 也是用户写的") == "<b>粗体</b> 也是用户写的")
        t.ingest(ev("PreToolUse", ["tool_name": "Bash", "tool_input": ["command": "swift test"], "tool_use_id": "u1"]), now: t0 + 1)
        e = t.entry(agent: "claude", id: "s1")!
        #expect(e.activity == "testing" && e.detail == "swift test")
        t.ingest(ev("Notification", ["notification_type": "permission_prompt", "message": "Claude needs your permission to use Bash"]), now: t0 + 2)
        #expect(t.entry(agent: "claude", id: "s1")!.state == "wait")
        t.ingest(ev("PreToolUse", ["tool_name": "Read", "tool_use_id": "u2"]), now: t0 + 3)
        #expect(t.entry(agent: "claude", id: "s1")!.state == "run")
        t.ingest(ev("Stop"), now: t0 + 10)
        e = t.entry(agent: "claude", id: "s1")!
        #expect(t.effectiveState(e, now: t0 + 11) == "done")
        #expect(t.effectiveState(e, now: t0 + 10 + 601) == "idle")
        #expect(t.hasTransition(from: t0 + 100, to: t0 + 700))
        #expect(!t.hasTransition(from: t0 + 11, to: t0 + 100))
    }

    @Test func answerHeadAndBand() throws {
        #expect(Hub.isBand("b-0123abcdef"))
        #expect(!Hub.isBand("b-../../etc1"))
        #expect(!Hub.isBand("b-0123ABCDEF"))
        let dir = TestEnv.temporaryDirectory.appendingPathComponent("pg-ans-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let f = dir.appendingPathComponent("a.md")
        try ("\n  改好了" + String(repeating: "长", count: 3000)).write(to: f, atomically: true, encoding: .utf8)
        let h = Hub.answerHead(f)
        #expect(h?.hasPrefix("改好了") == true)
        #expect(h?.unicodeScalars.count == 160)
        #expect(Hub.answerHead(dir.appendingPathComponent("none.md")) == nil)
        let link = dir.appendingPathComponent("link.md")
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: f)
        #expect(Hub.answerHead(link) == nil)
        #expect(!Hub.isBand("b-０１２３abcdef"))
    }

    @Test func lostThenHomeStillAlerts() {
        var w = Watch()
        let base: [String: Any] = ["hook_event_name": "PigeonNote", "band": "b-0000000c01",
                                   "from": ["agent": "claude"], "to": ["agent": "codex", "title": "构建"]]
        func ev(_ state: String, _ extra: [String: Any] = [:]) -> [String: Any] { base.merging(["state": state].merging(extra) { $1 }) { $1 } }
        _ = w.ingest(ev("flying"), notify: NotifyPrefs(), watching: false)
        #expect(w.ingest(ev("lost"), notify: NotifyPrefs(), watching: false)?.title != nil)
        // 同一个终态不重复提醒
        #expect(w.ingest(ev("lost"), notify: NotifyPrefs(), watching: false) == nil)
        // 没回音之后补取到了回信：照样提醒，回信也收进列表
        let home = w.ingest(ev("home", ["answer_preview": "好了"]), notify: NotifyPrefs(), watching: false)
        #expect(home?.title == "回信到了")
        #expect(w.ingest(ev("home"), notify: NotifyPrefs(), watching: false) == nil)
    }

    @Test func subagentChild() {
        var t = SessionTracker()
        t.ingest(ev("UserPromptSubmit", ["prompt": "x"]), now: t0)
        t.ingest(ev("PreToolUse", ["tool_name": "Agent", "tool_use_id": "tu9",
                                   "tool_input": ["description": "查日志", "model": "haiku"]]), now: t0 + 1)
        #expect(t.entry(agent: "claude", id: "s1:tu9")?.parent == "s1")
        #expect(t.entry(agent: "claude", id: "s1")!.activity == "delegating")
        t.ingest(ev("PreToolUse", ["tool_name": "Grep", "agent_id": "a1", "tool_use_id": "u5"]), now: t0 + 2)
        #expect(t.entry(agent: "claude", id: "s1:tu9")!.activity == "reading")
        #expect(t.entry(agent: "claude", id: "s1")!.activity == "delegating")  // 主对话不受子代理影响
        t.ingest(ev("PostToolUse", ["tool_name": "Agent", "tool_use_id": "tu9", "tool_response": [String: Any]()]), now: t0 + 3)
        #expect(t.entry(agent: "claude", id: "s1:tu9")!.state == "done")
    }

    @Test func composeAddsClaudeAndOverlaysCodex() throws {
        var t = SessionTracker()
        t.ingest(ev("UserPromptSubmit", ["prompt": "你好"], sid: "cl1"), now: t0)
        t.ingest(ev("PreToolUse", ["tool_name": "Agent", "tool_use_id": "tu1", "tool_input": ["description": "子任务"]], sid: "cl1"), now: t0 + 1)
        t.ingest(ev("UserPromptSubmit", ["prompt": "codex 在干活", "source": "codex", "model": "gpt-x"], sid: "cx1"), now: t0)
        let file = jsonBytes(["version": 1, "updated": 5, "lofts": [
            ["id": "local", "name": "这台 Mac", "online": true, "projects": [],
             "sessions": [["id": "cx1", "agent": "codex", "title": "老标题", "updated": 1], ["id": "cx2", "agent": "codex", "title": "没 hook"]]],
            ["id": "remote-x", "name": "远程", "online": true, "projects": [], "sessions": [["id": "r1", "agent": "codex", "title": "t"]]],
        ]])
        let out = json(LoftsComposer.compose(file: file, tracker: t, now: t0 + 5))
        let lofts = try #require(out["lofts"] as? [[String: Any]])
        let local = try #require(lofts.first { $0["id"] as? String == "local" }?["sessions"] as? [[String: Any]])
        func s(_ id: String) -> [String: Any] { local.first { $0["id"] as? String == id } ?? [:] }
        #expect(s("cx1")["state"] as? String == "run")
        #expect(s("cx1")["model"] as? String == "gpt-x")
        #expect(s("cx2")["state"] as? String == "idle")
        #expect(s("cl1")["title"] as? String == "你好")
        #expect(s("cl1")["agent"] as? String == "claude")
        #expect(s("cl1:tu1")["parent"] as? String == "cl1")
        let remote = try #require(lofts.first { $0["id"] as? String == "remote-x" }?["sessions"] as? [[String: Any]])
        #expect(remote[0]["state"] as? String == "idle")
        #expect(out["updated"] as? Int == 5)
    }

    @Test func composeWithoutFile() throws {
        let out = json(LoftsComposer.compose(file: nil, tracker: SessionTracker(), now: t0))
        let lofts = try #require(out["lofts"] as? [[String: Any]])
        #expect(lofts.count == 1 && lofts[0]["id"] as? String == "local")
    }
}

@Suite struct MagpieTests {
    @Test func scrubEmails() {
        // 两个键打码后重名：不能崩，留一个
        let twin = Magpie.scrub(["a@example.com": 1, "b@example.com": 2] as [String: Any]) as? [String: Any]
        #expect(twin?.count == 1 && twin?["‹账号›"] != nil)
        #expect(Magpie.scrub("登录为 someone@example.com 的账号") == "登录为 ‹账号› 的账号")
        let nested = Magpie.scrub(["a": ["x@example.org", ["k": "y.z+1@mail.example.co.uk"]]] as [String: Any])
        let text = String(decoding: jsonBytes(nested), as: UTF8.self)
        #expect(!text.contains("@"))
    }

    @Test func quotasWhitelist() throws {
        let raw: [String: Any] = ["data": [[
            "provider": "openai", "name": "someone@example.com", "plan": "Pro", "token": "SECRET", "email": "someone@example.com",
            "balance": ["note": "owner other@example.com"],
            "windows": [["name": "7 天", "used": 10, "remaining": 90, "secret": "x", "text": "账号 someone@example.com"]],
        ]]]
        let out = Magpie.slim(.quotas, raw)
        let text = String(decoding: jsonBytes(out), as: UTF8.self)
        #expect(!text.contains("@") && !text.contains("SECRET") && !text.contains("\"email\""))
        let card = try #require((out as? [String: Any])?["data"] as? [[String: Any]])[0]
        #expect(card["name"] as? String == "‹账号›")
        let w = try #require(card["windows"] as? [[String: Any]])[0]
        #expect(w["secret"] == nil && w["remaining"] as? Int == 90)
    }

    @Test func helloAndModels() {
        let h = Magpie.slim(.hello, ["name": "magpie", "version": "1", "path": "/x"]) as? [String: Any]
        #expect(h?.keys.sorted() == ["name", "version"])
        let m = Magpie.slim(.models, ["data": [["id": "a", "context_window": 1000, "reasoning_levels": ["low"], "owned_by": "x"]]]) as? [String: Any]
        #expect(((m?["data"] as? [[String: Any]])?[0].keys.sorted()) == ["context_window", "id", "reasoning_levels"])
    }

    @Test func portResolution() throws {
        let home = TestEnv.temporaryDirectory.appendingPathComponent("mp-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: home) }
        try FileManager.default.createDirectory(at: home.appendingPathComponent(".config/magpie"), withIntermediateDirectories: true)
        #expect(Magpie.port(env: [:], home: home) == 3425)
        try Data(#"{"port": 4555}"#.utf8).write(to: home.appendingPathComponent(".config/magpie/settings.json"))
        #expect(Magpie.port(env: [:], home: home) == 4555)
        #expect(Magpie.port(env: ["MAGPIE_PORT": "4000"], home: home) == 4000)
    }
}

@Suite struct SenderPureTests {
    @Test func locateScripts() {
        let existing: Set<String> = ["/root/scripts/pigeon.mjs", "/app/Resources/plugin/scripts/pigeon.mjs"]
        let exists: (String) -> Bool = { existing.contains($0) }
        let pkg = URL(fileURLWithPath: "/nowhere/mac")
        #expect(PluginScripts.locate(env: ["PIGEON_PLUGIN_ROOT": "/root"], resourceURL: URL(fileURLWithPath: "/app/Resources"), packageDir: pkg, fileExists: exists)?.path == "/root/scripts")
        #expect(PluginScripts.locate(env: [:], resourceURL: URL(fileURLWithPath: "/app/Resources"), packageDir: pkg, fileExists: exists)?.path == "/app/Resources/plugin/scripts")
        #expect(PluginScripts.locate(env: [:], resourceURL: nil, packageDir: pkg, fileExists: exists) == nil)
        #expect(PluginScripts.locate(env: [:], resourceURL: nil, packageDir: pkg, fileExists: { $0 == "/nowhere/plugin/scripts/pigeon.mjs" })?.path == "/nowhere/plugin/scripts")
    }

    @Test func interpretOutput() {
        func r(_ out: String, _ err: String = "", _ status: Int32 = 0) -> Runner.Result {
            Runner.Result(status: status, stdout: Data(out.utf8), stderr: Data(err.utf8), timedOut: false)
        }
        var (_, d) = Hub.interpretSend(r("提示\n{\"ok\":true,\"band\":\"b-1\",\"state\":\"flying\"}\n"))
        #expect(json(d)["band"] as? String == "b-1" && json(d)["ok"] as? Bool == true)
        (_, d) = Hub.interpretSend(r("{\"ok\":false,\"band\":\"b-2\",\"state\":\"refused\",\"reason\":\"blocked\",\"error\":\"拦下\"}", "", 1))
        #expect(json(d)["ok"] as? Bool == false && json(d)["reason"] as? String == "blocked")
        (_, d) = Hub.interpretSend(r("", "boom\n", 2))
        #expect(json(d)["error"] as? String == "boom")
        #expect(json(d)["uncertain"] as? Bool == true)
        (_, d) = Hub.interpretSend(.init(status: 9, stdout: Data(), stderr: Data(), timedOut: true))
        #expect(json(d)["uncertain"] as? Bool == true)
    }

    @Test func relayArgs() {
        #expect(Hub.relayArguments(["action": "use", "id": "t1"]).args == ["relay", "use", "t1", "--json"])
        #expect(Hub.relayArguments(["action": "use", "id": "t1", "host": "h"]).args == ["relay", "use", "t1", "--host", "h", "--json"])
        // 不给 id 只给 host：那台跟着共用的
        #expect(Hub.relayArguments(["action": "use", "host": "h"]).args == ["relay", "use", "default", "--host", "h", "--json"])
        #expect(Hub.relayArguments(["action": "delete", "id": "t1"]).args == ["relay", "delete", "t1", "--json"])
        #expect(Hub.relayArguments(["action": "delete"]).args == nil)
        #expect(Hub.relayArguments(["action": "rm", "id": "t1"]).args == nil)
        #expect(Hub.relayArguments(["action": "use"]).args == nil)
        let r = { (out: String, status: Int32) in Runner.Result(status: status, stdout: Data(out.utf8), stderr: Data("坏了\n".utf8), timedOut: false) }
        #expect(Hub.interpretRelay(r("{\"relays\":[]}\n", 0)).0 == 200)
        #expect(Hub.interpretRelay(r("{\"ok\":false,\"error\":\"还在用\"}", 1)).0 == 409)
        #expect(Hub.interpretRelay(r("{\"ok\":false,\"error\":\"用法\"}", 64)).0 == 400)
        #expect(Hub.interpretRelay(r("", 2)).0 == 500)
    }

    @Test func openArgs() {
        #expect(Hub.openArguments(agent: "codex", session: "abc-123").args == ["codex://threads/abc-123"])
        #expect(Hub.openArguments(agent: "codex", session: "a b/../x").args == nil)
        #expect(Hub.openArguments(agent: "you", session: "").args == nil)
        // agy 命令行的对话：在终端里 agy -r 接着打开，目录用单引号包好
        let sc = Hub.agyTerminalScript(session: "4db2e2c5-a12d", cwd: "/Users/x/it's", agy: "/Users/x/.local/bin/agy")
        #expect(sc == "#!/bin/zsh\ncd '/Users/x/it'\\''s' 2>/dev/null || cd ~\nexec '/Users/x/.local/bin/agy' -r 4db2e2c5-a12d\n")
        #expect(Hub.agyTerminalScript(session: "a; rm -rf x", cwd: "", agy: "agy") == nil)
    }
}

@Suite struct HookForwardTests {
    @Test func 只把网页用得到的转给网页() {
        #expect(Hub.forwardsHook(["hook_event_name": "PigeonNote", "band": "b-1"]))
        #expect(Hub.forwardsHook(["hook_event_name": "PigeonRun", "task_id": "pg-1"]))
        // Claude Code 自己的 hook、Codex 的 hook 只在应用里用
        #expect(!Hub.forwardsHook(["hook_event_name": "PreToolUse", "tool_name": "Edit"]))
        #expect(!Hub.forwardsHook(["hook_event_name": "UserPromptSubmit"]))
        #expect(!Hub.forwardsHook(["hook_event_name": "PigeonRun", "source": "codex"]))
        #expect(!Hub.forwardsHook([:]))
    }
}

@Suite struct HotKeySpecTests {
    @Test func parsesCanonicalSpecsAndLabels() {
        #expect(HotKeySpec.defaultSpec.raw == "opt+space")
        #expect(HotKeySpec.defaultSpec.displayLabel == "⌥ 空格")
        let a = HotKeySpec.parse("Cmd+Shift+P")
        #expect(a?.raw == "shift+cmd+p")
        #expect(a?.displayLabel == "⇧ ⌘ P")
        let b = HotKeySpec.parse("alt + control + F5")
        #expect(b?.raw == "ctrl+opt+f5")
        #expect(b?.displayLabel == "⌃ ⌥ F5")
        #expect(HotKeySpec.parse("space") == nil)
        #expect(HotKeySpec.parse("opt+bogus") == nil)
        #expect(HotKeySpec.parse("shift+a") == nil)
        #expect(HotKeySpec.parse("shift+f5")?.raw == "shift+f5")
        #expect(HotKeySpec.parse("") == nil)
    }
}

@Suite struct CodexConfigEdit {
    @Test func 删pigeon表不连带后面的表() {
        let src = """
        model = "x"

        [mcp_servers.pigeon]
        command = "/old"
        args = ["--client", "codex"]

        [mcp_servers.pigeon.env]
        A = "1"

        [projects."/Users/me/foo"] # 备注
        trust_level = "trusted"

        [ desktop ]
        x = 1
        """
        let out = MCPInstall.stripCodexSection(src)
        #expect(!out.contains("/old"))
        #expect(!out.contains("A = \"1\""))
        #expect(out.contains("[projects.\"/Users/me/foo\"] # 备注"))
        #expect(out.contains("trust_level = \"trusted\""))
        #expect(out.contains("[ desktop ]"))
        #expect(out.contains("model = \"x\""))
    }

    @Test func 认得各种写法的表头() {
        #expect(MCPInstall.tomlHeaderKeys("[mcp_servers.pigeon]  # 注释") == ["mcp_servers", "pigeon"])
        #expect(MCPInstall.tomlHeaderKeys("[ mcp_servers . \"pigeon\" ]") == ["mcp_servers", "pigeon"])
        #expect(MCPInstall.tomlHeaderKeys("[[skills.config]]") == ["skills", "config"])
        #expect(MCPInstall.tomlHeaderKeys("  [1, 2]") == nil)
        #expect(MCPInstall.tomlHeaderKeys("[a] x") == nil)
        #expect(MCPInstall.scanCodex("[mcp_servers.\"pigeon\"] # x\ncommand = \"a\"\n").tables == 1)
    }

    @Test func 多行字符串里的方括号不当表头() {
        let src = "[mcp_servers.pigeon]\ncommand = \"a\"\n[other]\nnote = \"\"\"\n[mcp_servers.pigeon]\n\"\"\"\n"
        #expect(MCPInstall.scanCodex(src).tables == 1)
        let out = MCPInstall.stripCodexSection(src)
        #expect(out.contains("[other]"))
        #expect(out.contains("note = \"\"\"\n[mcp_servers.pigeon]\n\"\"\""))
    }

    @Test func 别的写法认出来但不自动改() {
        #expect(MCPInstall.scanCodex("[mcp_servers]\npigeon = { command = \"a\" }\n").other)
        #expect(MCPInstall.scanCodex("mcp_servers.pigeon.command = \"a\"\n").other)
        #expect(!MCPInstall.scanCodex("[mcp_servers]\nidea = { command = \"a\" }\n").other)
        #expect(MCPInstall.isCodexInstalled("[mcp_servers]\npigeon.command = \"a\"\n"))
    }

    @Test func 写配置保留链接和权限并留备份() throws {
        let fm = FileManager.default
        let dir = TestEnv.temporaryDirectory.appendingPathComponent("pigeon-safewrite-\(UUID().uuidString)")
        try fm.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: dir) }
        let real = dir.appendingPathComponent("real.toml"), link = dir.appendingPathComponent("config.toml")
        try Data("old\n".utf8).write(to: real)
        try fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: real.path)
        try fm.createSymbolicLink(at: link, withDestinationURL: real)
        try MCPInstall.safeWrite(Data("new\n".utf8), to: link)
        #expect(try fm.destinationOfSymbolicLink(atPath: link.path) == real.path)
        #expect(try String(contentsOf: real, encoding: .utf8) == "new\n")
        let perms = try fm.attributesOfItem(atPath: real.path)[.posixPermissions] as? NSNumber
        #expect(perms?.intValue == 0o600)
        let bak = try String(contentsOf: dir.appendingPathComponent("real.toml.pigeon-bak").resolvingSymlinksInPath(), encoding: .utf8)
        #expect(bak == "old\n")
    }
}
