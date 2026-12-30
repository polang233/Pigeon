import Foundation
import Testing
@testable import Pigeon

@Suite struct ClaudeThemesTests {
    @Test func readsOnlyUserScopeBackdropThemes() {
        let installed = """
        {"version":2,"plugins":{"harbor@backdropkit-harbor":[{"scope":"user"}],"sunfield@backdropkit-sunfield":[{"scope":"user"}],
          "tide-line@backdropkit-tide-line":[{"scope":"project"}],"harbor@backdropkit-other":[{"scope":"user"}],
          "pigeon@pigeon":[{"scope":"user"}]}}
        """
        let settings = #"{"enabledPlugins":{"harbor@backdropkit-harbor":true,"sunfield@backdropkit-sunfield":false,"pigeon@pigeon":true}}"#
        #expect(ClaudeThemes.parse(installed: installed, settings: settings) == ["harbor": true, "sunfield": false])
        #expect(ClaudeThemes.parse(installed: "坏的", settings: "{") == nil, "读不懂不能当成都没开")
        #expect(ClaudeThemes.parse(installed: "", settings: "") == [:], "没有这两个文件时是没装")
        #expect(ClaudeThemes.parse(installed: installed, settings: nil) == nil)
    }

    @Test func pluginStateLooksForThemeModule() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let installed = #"{"plugins":{"pigeon@pigeon":[{"scope":"user","installPath":"\#(root.path)"}]}}"#
        #expect(ClaudeThemes.pluginState(installed: "{}", settings: "{}") == "none")
        #expect(ClaudeThemes.pluginState(installed: installed, settings: "{}") == "old")
        let module = root.appendingPathComponent("hooks/theme")
        try FileManager.default.createDirectory(at: module, withIntermediateDirectories: true)
        try Data().write(to: module.appendingPathComponent("register.tsx"))
        #expect(ClaudeThemes.pluginState(installed: installed, settings: "{}") == "ready")
        #expect(ClaudeThemes.pluginState(installed: installed, settings: #"{"enabledPlugins":{"pigeon@pigeon":false}}"#) == "none")

        // 从文件夹装的以文件夹里的为准，和装好的副本新旧无关
        func from(_ dir: URL) -> String { #"{"pigeon":{"source":{"source":"directory","path":"\#(dir.path)"}}}"# }
        let market = root.appendingPathComponent("market")
        #expect(ClaudeThemes.pluginState(installed: installed, settings: "{}", marketplaces: from(market)) == "old")
        let live = market.appendingPathComponent("plugin/hooks/theme")
        try FileManager.default.createDirectory(at: live, withIntermediateDirectories: true)
        try Data().write(to: live.appendingPathComponent("register.tsx"))
        let stale = installed.replacingOccurrences(of: root.path, with: "/nowhere")
        #expect(ClaudeThemes.pluginState(installed: stale, settings: "{}", marketplaces: from(market)) == "ready")
        #expect(ClaudeThemes.pluginState(installed: installed, settings: "{}", marketplaces: #"{"pigeon":{"source":{"source":"github","repo":"a/b"}}}"#) == "ready")
    }

    /// 应用带的每个主题都能写成插件认得的样子
    @Test func everyBundledThemeHasContent() throws {
        let web = Paths.packageDir.appendingPathComponent("../web").standardizedFileURL
        let cache = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let catalog = try #require(ExtensionCatalog.current(webRoot: web, cache: cache)).catalog
        let themes = catalog.items.keys.compactMap { id in catalog.moments(id).map { (id, $0) } }
        #expect(themes.count == 15)
        for (id, moments) in themes {
            #expect(moments.allSatisfy { ExtensionCatalog.data($0.file, webRoot: web, cache: cache).map { ExtensionCatalog.safe($0, ext: "svg") } == true }, "\(id) 过不了联网时的检查")
            let body = try #require(ClaudeThemes.content(id, webRoot: web, cache: cache)), out = json(body)
            #expect(out["version"] as? Int == 1 && out["id"] as? String == id)
            let list = try #require(out["moments"] as? [[String: Any]])
            #expect(list.count == moments.count)
            #expect(list.allSatisfy { ($0["svg"] as? String)?.hasPrefix("<svg") == true && $0["tint"] is String && $0["start"] is Int && $0["dark"] is Bool })
        }
        #expect(ClaudeThemes.content("nope", webRoot: web) == nil)
        #expect(json(try #require(ClaudeThemes.content("", webRoot: web)))["id"] as? String == "")
    }

    @Test func turnsOffSeparateThemePluginsOrRollsBack() throws {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString).json")
        defer { try? FileManager.default.removeItem(at: file) }
        func apply(_ text: String, _ start: [String: Bool], stuck: String = "") -> (ClaudeThemes.Outcome, [String: Bool], [String]) {
            var state = start, log: [String] = []
            let ok = ClaudeThemes.apply(Data(text.utf8), file: file, read: { state }) { verb, id in
                let name = String(id.prefix { $0 != "@" })
                log.append("\(verb) \(name)")
                if name != stuck { state[name] = verb == "enable" }
            }
            return (ok, state, log)
        }
        #expect(apply("x", ["a": true, "b": true], stuck: "b") == (.failed, ["a": true, "b": true], ["disable a", "disable b", "enable a"]))
        #expect(!FileManager.default.fileExists(atPath: file.path), "没成时不留下新文件")
        #expect(apply("一", ["a": true, "b": false]) == (.done(.init(file: nil, plugins: ["a"])), ["a": false, "b": false], ["disable a"]))
        #expect(apply("二", ["a": false]) == (.done(.init(file: Data("一".utf8), plugins: [])), ["a": false], []))
        #expect(apply("三", ["a": true], stuck: "a").0 == .failed)
        #expect(try String(contentsOf: file, encoding: .utf8) == "二")
    }

    /// 配置中途读不出来、恢复命令没起作用时，都不能报成功
    @Test func reportsUnreadableSettingsAndFailedRollback() throws {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString).json")
        defer { try? FileManager.default.removeItem(at: file) }
        try Data("原来的".utf8).write(to: file)
        func now() throws -> String { try String(contentsOf: file, encoding: .utf8) }
        #expect(ClaudeThemes.apply(Data("新".utf8), file: file, read: { nil }, run: { _, _ in Issue.record("读不出来时不该动插件") }) == .config)
        #expect(try now() == "原来的")

        // 关掉以后有一次读不出来：退回去，并确认回到了原样
        var on = true, reads = 0
        #expect(ClaudeThemes.apply(Data("新".utf8), file: file, read: { reads += 1; return reads == 2 ? nil : ["a": on] }, run: { verb, _ in on = verb == "enable" }) == .failed)
        #expect(try on && now() == "原来的")

        // 关得掉一个、关不掉另一个，恢复命令也没起作用
        var state = ["a": true, "b": true]
        #expect(ClaudeThemes.apply(Data("新".utf8), file: file, read: { state }, run: { verb, id in if verb == "disable", id.hasPrefix("a@") { state["a"] = false } }) == .stuck)
        #expect(try now() == "原来的")
    }

    @Test func undoPutsBackFileAndPlugins() throws {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString).json")
        defer { try? FileManager.default.removeItem(at: file) }
        var state = ["a": true, "b": false]
        func apply(_ body: Data?, keep: [String] = []) -> ClaudeThemes.Outcome {
            ClaudeThemes.apply(body, keep: keep, file: file, read: { state }, run: { verb, id in state[String(id.prefix { $0 != "@" })] = verb == "enable" })
        }
        guard case .done(let before) = apply(Data("新".utf8)) else { Issue.record("没换成"); return }
        #expect(state == ["a": false, "b": false])
        #expect(apply(before.file, keep: before.plugins) == .done(.init(file: Data("新".utf8), plugins: [])))
        #expect(state == ["a": true, "b": false] && !FileManager.default.fileExists(atPath: file.path))
    }
}

extension HubHTTPTests {
    @Test func themesHandOverToClaudePlugin() async throws {
        let fm = FileManager.default
        let claude = TestEnv.root.appendingPathComponent(".claude"), cli = TestEnv.root.appendingPathComponent("fake-claude")
        try fm.createDirectory(at: claude.appendingPathComponent("plugins"), withIntermediateDirectories: true)
        try #"{"plugins":{"harbor@backdropkit-harbor":[{"scope":"user"}]}}"#
            .write(to: claude.appendingPathComponent("plugins/installed_plugins.json"), atomically: true, encoding: .utf8)
        try #"{"enabledPlugins":{"harbor@backdropkit-harbor":true}}"#
            .write(to: claude.appendingPathComponent("settings.json"), atomically: true, encoding: .utf8)
        func install(_ extra: String) throws {
            try #"{"plugins":{"harbor@backdropkit-harbor":[{"scope":"user"}]\#(extra)}}"#
                .write(to: claude.appendingPathComponent("plugins/installed_plugins.json"), atomically: true, encoding: .utf8)
        }
        // 退出码是 0 但什么都没做
        try fakeCLI(cli, script: "#!/bin/sh\nexit 0\n")
        let web = Paths.packageDir.appendingPathComponent("../web").standardizedFileURL
        let hub = try await startHub(webRoot: web) { $0.claudeCLIFinder = { cli.path } }
        defer { hub.stop(); try? fm.removeItem(at: claude); try? fm.removeItem(at: cli) }
        let client = Client(port: hub.port)
        let origin = ["Origin": "http://127.0.0.1:\(hub.port)"]
        let page = origin.merging(["X-Pigeon-Snooze": hub.snoozeUIToken]) { $1 }
        func post(_ body: [String: Any], _ headers: [String: String]) async throws -> (Int, [String: Any]) {
            let (status, data) = try await client.request("POST", "/api/themes", body: jsonBytes(body), headers: headers)
            return (status, json(data))
        }
        let first = json(try await client.request("GET", "/api/themes").1)
        #expect(first["theme"] as? String == "harbor" && first["plugin"] as? String == "none", "没选过时显示单独启用着的")

        #expect(try await post(["theme": "sunfield"], origin).0 == 403)
        #expect(try await post(["theme": "sunfield", "x": 1], page).0 == 400)
        let missing = try await post(["theme": "../x"], page)
        #expect(missing.0 == 409 && missing.1["code"] as? String == "missing")
        let gap = try await post(["theme": "sunfield"], page)
        #expect(gap.0 == 409 && gap.1["code"] as? String == "plugin", "插件没装好时不换，也不关用户自己的主题")
        #expect(ClaudeThemes.read() == ["harbor": true] && !fm.fileExists(atPath: ClaudeThemes.file.path))
        #expect(try await post(["undo": true], page).1["code"] as? String == "undo", "没换过，没有可撤回的")
        let module = claude.appendingPathComponent("pigeon/hooks/theme")
        try fm.createDirectory(at: module, withIntermediateDirectories: true)
        try Data().write(to: module.appendingPathComponent("register.tsx"))
        try install(#","pigeon@pigeon":[{"scope":"user","installPath":"\#(claude.path)/pigeon"}]"#)

        let settings = claude.appendingPathComponent("settings.json"), saved = try Data(contentsOf: settings)
        try Data("{".utf8).write(to: settings)
        let unreadable = try await post(["theme": "sunfield"], page)
        #expect(unreadable.0 == 409 && unreadable.1["code"] as? String == "config")
        #expect(!fm.fileExists(atPath: ClaudeThemes.file.path))
        try saved.write(to: settings)

        let failed = try await post(["theme": "sunfield"], page)
        #expect(failed.0 == 503 && failed.1["theme"] as? String == "harbor", "旧插件没关掉，不算成功")
        #expect(!fm.fileExists(atPath: ClaudeThemes.file.path))

        // 照真的那样改用户设置
        try fakeCLI(cli, script: #"""
        #!/bin/sh
        [ "$2" = enable ] && to=true || to=false
        sed -i '' "s/\"$3\":[a-z]*/\"$3\":$to/" "$CLAUDE_CONFIG_DIR/settings.json"
        """#)
        let on = try await post(["theme": "sunfield"], page)
        #expect(on.0 == 200 && on.1["theme"] as? String == "sunfield")
        #expect(ClaudeThemes.read() == ["harbor": false])
        #expect((json(try Data(contentsOf: ClaudeThemes.file))["moments"] as? [Any])?.count == 4)
        let undone = try await post(["undo": true], page)
        #expect(undone.0 == 200 && undone.1["theme"] as? String == "harbor")
        #expect(ClaudeThemes.read() == ["harbor": true] && !fm.fileExists(atPath: ClaudeThemes.file.path), "自己装的主题重新开着")
        #expect(try await post(["undo": true], page).0 == 409)
        #expect(try await post(["theme": "sunfield"], page).0 == 200)
        let off = try await post(["theme": ""], page)
        #expect(off.0 == 200 && off.1["theme"] as? String == "")
    }
}
