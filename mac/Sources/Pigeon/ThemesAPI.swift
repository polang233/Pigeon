import Foundation

/// 换 Claude 的背景主题：把选中的主题写成一个文件，Pigeon 的 Claude 插件盯着它，开着的对话当场就换。
/// 用户自己单独启用的 BackdropKit 插件（harbor@backdropkit-harbor）会抢背景，切换时用官方的
/// `claude plugin disable --scope user` 关掉。接口见 docs/CONTRACT.md「Claude 主题」。
enum ClaudeThemes {
    static let path = "/api/themes"
    static let commandTimeout: TimeInterval = 20

    static func pluginID(_ theme: String) -> String { "\(theme)@backdropkit-\(theme)" }

    /// 用户范围里单独装的主题插件 → 开着没有。
    static func parse(installed: String, settings: String) -> [String: Bool] {
        func object(_ text: String) -> [String: Any] {
            (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any] ?? [:]
        }
        let root = object(installed)
        let flags = object(settings)["enabledPlugins"] as? [String: Any] ?? [:]
        var themes: [String: Bool] = [:]
        for (id, raw) in root["plugins"] as? [String: Any] ?? root {
            guard let name = id.split(separator: "@").first.map(String.init), id == pluginID(name),
                  name.range(of: "^[a-z0-9][a-z0-9-]*$", options: .regularExpression) != nil else { continue }
            let entries = raw as? [[String: Any]] ?? (raw as? [String: Any]).map { [$0] } ?? []
            guard entries.contains(where: { $0["scope"] == nil || $0["scope"] as? String == "user" }) else { continue }
            themes[name] = flags[id] as? Bool == true
        }
        return themes
    }

    private static func text(_ name: String) -> String {
        (try? String(contentsOf: DataReset.claudeDir.appendingPathComponent(name), encoding: .utf8)) ?? ""
    }
    static func read() -> [String: Bool] { parse(installed: text("plugins/installed_plugins.json"), settings: text("settings.json")) }
    static func pluginState() -> String { pluginState(installed: text("plugins/installed_plugins.json"), settings: text("settings.json")) }

    // MARK: 选中的主题

    /// 插件里的 hooks/theme 每秒看一次这个文件，变了就给开着的对话换背景。
    static var file: URL { DataReset.claudeDir.appendingPathComponent("pigeon-theme.json") }

    /// 选中的主题名。空字符串是停用，nil 是还没在 Pigeon 里选过。
    static func chosen() -> String? {
        guard let data = try? Data(contentsOf: file),
              let body = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return nil }
        return body["id"] as? String
    }

    /// 要写进文件的内容，画面取自扩展目录。没有这个主题或画面缺一张就不写
    static func content(_ theme: String, webRoot: URL, cache: URL = ExtensionCatalog.cacheDir) -> Data? {
        var moments: [[String: Any]] = []
        if !theme.isEmpty {
            guard let list = ExtensionCatalog.current(webRoot: webRoot, cache: cache)?.catalog.moments(theme) else { return nil }
            for (fields, file) in list {
                guard let data = ExtensionCatalog.data(file, webRoot: webRoot, cache: cache) else { return nil }
                moments.append(fields.merging(["svg": String(decoding: data, as: UTF8.self)]) { $1 })
            }
        }
        return try? JSONSerialization.data(withJSONObject: ["version": 1, "id": theme, "moments": moments])
    }

    /// 写进选中的主题，再关掉单独启用的 BackdropKit 插件，免得两边抢背景。关不掉就全部退回原样。
    static func apply(_ content: Data, file: URL = file, read: () -> [String: Bool], run: (String, String) -> Void) -> Bool {
        let before = try? Data(contentsOf: file)
        do { try content.write(to: file, options: .atomic) } catch { return false }
        let old = read().filter(\.value).keys.sorted()
        for (i, name) in old.enumerated() {
            run("disable", pluginID(name))
            guard read()[name] == true else { continue }
            if let before { try? before.write(to: file, options: .atomic) } else { try? FileManager.default.removeItem(at: file) }
            for done in old[..<i] { run("enable", pluginID(done)) }
            return false
        }
        return true
    }

    /// Claude 里的 Pigeon 插件能不能实时换主题：ready 能，old 是旧版，none 没装或停用了
    static func pluginState(installed: String, settings: String) -> String {
        func object(_ text: String) -> [String: Any] {
            (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any] ?? [:]
        }
        let root = object(installed), plugins = root["plugins"] as? [String: Any] ?? root
        let raw = plugins[ClaudePluginUpdate.id]
        let entries = raw as? [[String: Any]] ?? (raw as? [String: Any]).map { [$0] } ?? []
        let on = (object(settings)["enabledPlugins"] as? [String: Any])?[ClaudePluginUpdate.id] as? Bool
        guard on != false, let entry = entries.first(where: { $0["scope"] == nil || $0["scope"] as? String == "user" }) else { return "none" }
        let module = (entry["installPath"] as? String ?? "") + "/hooks/theme/register.tsx"
        return FileManager.default.fileExists(atPath: module) ? "ready" : "old"
    }

    static func run(cli: String, verb: String, plugin: String) {
        var env = ProcessInfo.processInfo.environment
        env["HOME"] = Paths.home.path
        if Paths.envValue("CLAUDE_CONFIG_DIR") != nil || !DataReset.realHome { env["CLAUDE_CONFIG_DIR"] = DataReset.claudeDir.path }
        _ = Runner.run(executable: cli, arguments: ["plugin", verb, plugin, "--scope", "user"],
                       stdin: nil, environment: env, cwd: Paths.home, timeout: commandTimeout)
    }

    /// 请求体只能是 { "theme": "名字" }，空字符串是停用
    static func theme(in req: HTTPRequest) -> String? {
        guard req.target == req.path, req.body.count <= 200,
              let body = (try? JSONSerialization.jsonObject(with: req.body)) as? [String: Any], body.count == 1 else { return nil }
        return body["theme"] as? String
    }
}

extension Hub {
    private func themesBody(ok: Bool, code: String = "") -> Data {
        // 还没在 Pigeon 里选过时，照实显示单独启用着的那个
        let theme = ClaudeThemes.chosen() ?? ClaudeThemes.read().filter(\.value).keys.sorted().first ?? ""
        return Self.jsonData(["ok": ok, "code": code, "theme": theme, "plugin": ClaudeThemes.pluginState()])
    }

    func handleThemes(_ req: HTTPRequest, conn: HTTPConnection, keepAlive: Bool) {
        if req.method == "GET" { return respondStatus(conn, 200, themesBody(ok: true), keepAlive: keepAlive) }
        guard req.method == "POST" else { return methodNotAllowed(conn, keepAlive: keepAlive) }
        func fail(_ status: Int, _ code: String) { respondStatus(conn, status, themesBody(ok: false, code: code), keepAlive: keepAlive) }
        guard canManageSnooze(req) else { return respondStatus(conn, 403, Self.jsonData(["ok": false, "code": "invalid"]), keepAlive: false) }
        guard let theme = ClaudeThemes.theme(in: req) else { return fail(400, "invalid") }
        guard theme.isEmpty || ExtensionCatalog.current(webRoot: webRoot)?.catalog.moments(theme) != nil else { return fail(409, "missing") }
        // 有单独启用的主题插件要关时才用得着命令行
        let cli = claudeCLIFinder()
        guard cli != nil || !ClaudeThemes.read().values.contains(true) else { return fail(409, "cli") }
        guard !themeSwitching, !pluginUpdating else { return fail(409, "busy") }
        themeSwitching = true
        let root = webRoot
        DispatchQueue.global(qos: .userInitiated).async { [self] in
            let ok = ClaudeThemes.content(theme, webRoot: root).map { body in
                ClaudeThemes.apply(body, read: ClaudeThemes.read) { verb, id in
                    if let cli { ClaudeThemes.run(cli: cli, verb: verb, plugin: id) }
                }
            } ?? false
            queue.async { [self] in
                themeSwitching = false
                respondStatus(conn, ok ? 200 : 503, themesBody(ok: ok, code: ok ? "" : "failed"), keepAlive: keepAlive)
            }
        }
    }
}
