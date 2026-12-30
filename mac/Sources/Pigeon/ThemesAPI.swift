import Foundation

/// 换 Claude 的背景主题：把选中的主题写成一个文件，Pigeon 的 Claude 插件盯着它，开着的对话当场就换。
/// 用户自己单独启用的 BackdropKit 插件（harbor@backdropkit-harbor）会抢背景，切换时用官方的
/// `claude plugin disable --scope user` 关掉。接口见 docs/CONTRACT.md「Claude 主题」。
enum ClaudeThemes {
    static let path = "/api/themes"
    static let commandTimeout: TimeInterval = 20

    static func pluginID(_ theme: String) -> String { "\(theme)@backdropkit-\(theme)" }

    /// 一份 Claude 配置。空的算没有这个文件，读不懂回 nil
    private static func object(_ text: String?) -> [String: Any]? {
        guard let text else { return nil }
        if text.isEmpty { return [:] }
        return (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any]
    }

    /// 用户范围里单独装的主题插件 → 开着没有。配置读不出来回 nil，不能当成都没开
    static func parse(installed: String?, settings: String?) -> [String: Bool]? {
        guard let root = object(installed), let flags = object(settings) else { return nil }
        let enabled = flags["enabledPlugins"] as? [String: Any] ?? [:]
        var themes: [String: Bool] = [:]
        for (id, raw) in root["plugins"] as? [String: Any] ?? root {
            guard let name = id.split(separator: "@").first.map(String.init), id == pluginID(name),
                  name.range(of: "^[a-z0-9][a-z0-9-]*$", options: .regularExpression) != nil else { continue }
            let entries = raw as? [[String: Any]] ?? (raw as? [String: Any]).map { [$0] } ?? []
            guard entries.contains(where: { $0["scope"] == nil || $0["scope"] as? String == "user" }) else { continue }
            themes[name] = enabled[id] as? Bool == true
        }
        return themes
    }

    /// 没有这个文件回空字符串，有但读不出来回 nil
    private static func text(_ name: String) -> String? {
        do { return try String(contentsOf: DataReset.claudeDir.appendingPathComponent(name), encoding: .utf8) }
        catch CocoaError.fileReadNoSuchFile { return "" } catch { return nil }
    }
    static func read() -> [String: Bool]? { parse(installed: text("plugins/installed_plugins.json"), settings: text("settings.json")) }
    static func pluginState() -> String {
        pluginState(installed: text("plugins/installed_plugins.json"), settings: text("settings.json"), marketplaces: text("plugins/known_marketplaces.json"))
    }

    // MARK: 选中的主题

    /// 插件里的 hooks/theme 每秒看一次这个文件，变了就给开着的对话换背景。
    static var file: URL { DataReset.claudeDir.appendingPathComponent("pigeon-theme.json") }

    /// 文件最大多少字节，和插件一致。自带的都不到 1 MB
    static let fileLimit = 16 * 1024 * 1024

    /// 选中的主题名。空字符串是停用，nil 是还没在 Pigeon 里选过。
    static func chosen() -> String? {
        guard let size = try? file.resourceValues(forKeys: [.fileSizeKey]).fileSize, size <= fileLimit,
              let data = try? Data(contentsOf: file),
              let body = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return nil }
        return body["id"] as? String
    }

    /// 要写进文件的内容，画面取自扩展目录。缓存的那份缺了画面就用自带的，都不全就不写
    static func content(_ theme: String, webRoot: URL, cache: URL = ExtensionCatalog.cacheDir) -> Data? {
        func body(_ moments: [[String: Any]]) -> Data? {
            (try? JSONSerialization.data(withJSONObject: ["version": 1, "id": theme, "moments": moments], options: .sortedKeys)).flatMap { $0.count <= fileLimit ? $0 : nil }
        }
        if theme.isEmpty { return body([]) }
        for (catalog, _) in ExtensionCatalog.all(webRoot: webRoot, cache: cache) {
            guard let list = catalog.moments(theme) else { continue }
            let moments = list.compactMap { x in
                ExtensionCatalog.data(x.file, webRoot: webRoot, cache: cache).map { x.fields.merging(["svg": String(decoding: $0, as: UTF8.self)]) { $1 } }
            }
            if moments.count == list.count { return body(moments) }
        }
        return nil
    }

    /// 切换前的样子，撤回时照着放回去：主题文件的内容（没有是 nil），开着的 BackdropKit 插件
    struct Before: Sendable, Equatable { let file: Data?, plugins: [String] }
    /// done 成了；failed 没成，已确认退回原样；stuck 没成，也没能确认退回了原样；config 读不出 Claude 的配置，什么都没动
    enum Outcome: Sendable, Equatable {
        case done(Before), failed, stuck, config
        var code: String { switch self { case .done: ""; case .failed: "failed"; case .stuck: "stuck"; case .config: "config" } }
    }

    /// 换上 content（nil 是删掉文件），单独启用的 BackdropKit 插件只留 keep 里的，免得两边抢背景。
    /// 每一步都看实际状态，有一步没成就全部退回原样。
    static func apply(_ content: Data?, keep: [String] = [], file: URL = file, read: () -> [String: Bool]?, run: (String, String) -> Void) -> Outcome {
        guard let start = read() else { return .config }
        let before = try? Data(contentsOf: file)
        if before == nil, FileManager.default.fileExists(atPath: file.path) { return .failed }
        func put(_ data: Data?) -> Bool {
            if let data { return (try? data.write(to: file, options: .atomic)) != nil }
            try? FileManager.default.removeItem(at: file)
            return !FileManager.default.fileExists(atPath: file.path)
        }
        func set(_ name: String, _ on: Bool) { run(on ? "enable" : "disable", pluginID(name)) }
        guard put(content) else { return .failed }
        let names = start.keys.sorted().filter { start[$0] != keep.contains($0) }
        for (i, name) in names.enumerated() {
            let on = keep.contains(name)
            set(name, on)
            if read()?[name] == on { continue }
            let restored = put(before), now = read()
            for done in names[...i] where now?[done] != start[done] { set(done, start[done] == true) }
            return restored && read() == start ? .failed : .stuck
        }
        return .done(Before(file: before, plugins: start.filter(\.value).keys.sorted()))
    }

    /// Claude 里的 Pigeon 插件能不能实时换主题：ready 能，old 是旧版，none 没装或停用了
    /// 从本机文件夹装的（应用自带的就是），Claude 每次直接读那个文件夹，不读装好的副本，所以看文件夹里的
    static func pluginState(installed: String?, settings: String?, marketplaces: String? = "") -> String {
        guard let root = object(installed), let flags = object(settings) else { return "none" }
        let plugins = root["plugins"] as? [String: Any] ?? root
        let raw = plugins[ClaudePluginUpdate.id]
        let entries = raw as? [[String: Any]] ?? (raw as? [String: Any]).map { [$0] } ?? []
        let on = (flags["enabledPlugins"] as? [String: Any])?[ClaudePluginUpdate.id] as? Bool
        guard on != false, let entry = entries.first(where: { $0["scope"] == nil || $0["scope"] as? String == "user" }) else { return "none" }
        var dir = entry["installPath"] as? String ?? ""
        let market = object(marketplaces)?[String(ClaudePluginUpdate.id.split(separator: "@")[1])] as? [String: Any]
        if let source = market?["source"] as? [String: Any], source["source"] as? String == "directory", let path = source["path"] as? String {
            let relative = (entry["entryDeclarations"] as? [String: Any])?["relativeSource"] as? String ?? "./plugin"
            dir = URL(fileURLWithPath: path, isDirectory: true).appendingPathComponent(relative).standardizedFileURL.path
        }
        let module = dir + "/hooks/theme/register.tsx"
        return FileManager.default.fileExists(atPath: module) ? "ready" : "old"
    }

    static func run(cli: String, verb: String, plugin: String) {
        var env = ProcessInfo.processInfo.environment
        env["HOME"] = Paths.home.path
        if Paths.envValue("CLAUDE_CONFIG_DIR") != nil || !DataReset.realHome { env["CLAUDE_CONFIG_DIR"] = DataReset.claudeDir.path }
        _ = Runner.run(executable: cli, arguments: ["plugin", verb, plugin, "--scope", "user"],
                       stdin: nil, environment: env, cwd: Paths.home, timeout: commandTimeout)
    }

    enum Change: Equatable { case pick(String), undo }
    /// 请求体只能是 { "theme": "名字" }（空字符串是停用）或 { "undo": true }
    static func change(in req: HTTPRequest) -> Change? {
        guard req.target == req.path, req.body.count <= 200,
              let body = (try? JSONSerialization.jsonObject(with: req.body)) as? [String: Any], body.count == 1 else { return nil }
        if body["undo"] as? Bool == true { return .undo }
        return (body["theme"] as? String).map(Change.pick)
    }
}

extension Hub {
    private func themesBody(ok: Bool, code: String = "") -> Data {
        // 还没在 Pigeon 里选过时，照实显示单独启用着的那个
        let theme = ClaudeThemes.chosen() ?? ClaudeThemes.read()?.filter(\.value).keys.sorted().first ?? ""
        return Self.jsonData(["ok": ok, "code": code, "theme": theme, "plugin": ClaudeThemes.pluginState()])
    }

    func handleThemes(_ req: HTTPRequest, conn: HTTPConnection, keepAlive: Bool) {
        if req.method == "GET" { return respondStatus(conn, 200, themesBody(ok: true), keepAlive: keepAlive) }
        guard req.method == "POST" else { return methodNotAllowed(conn, keepAlive: keepAlive) }
        func fail(_ status: Int, _ code: String) { respondStatus(conn, status, themesBody(ok: false, code: code), keepAlive: keepAlive) }
        guard canManageSnooze(req) else { return respondStatus(conn, 403, Self.jsonData(["ok": false, "code": "invalid"]), keepAlive: false) }
        guard let change = ClaudeThemes.change(in: req) else { return fail(400, "invalid") }
        guard !themeSwitching, !pluginUpdating else { return fail(409, "busy") }
        guard let plugins = ClaudeThemes.read() else { return fail(409, "config") }
        let theme: String, back: ClaudeThemes.Before?
        switch change {
        case .pick(let name):
            guard name.isEmpty || ExtensionCatalog.current(webRoot: webRoot)?.catalog.moments(name) != nil else { return fail(409, "missing") }
            // 没有能换主题的插件时，选了也显示不出来，更不能先把用户自己的主题关掉
            guard name.isEmpty || ClaudeThemes.pluginState() == "ready" else { return fail(409, "plugin") }
            (theme, back) = (name, nil)
        case .undo:
            guard let themeUndo else { return fail(409, "undo") }
            (theme, back) = ("", themeUndo)
        }
        // 有单独启用的主题插件要关或要开时才用得着命令行
        let keep = back?.plugins ?? [], cli = claudeCLIFinder()
        guard cli != nil || !plugins.contains(where: { $0.value != keep.contains($0.key) }) else { return fail(409, "cli") }
        themeSwitching = true
        let root = webRoot
        DispatchQueue.global(qos: .userInitiated).async { [self] in
            func apply(_ body: Data?) -> ClaudeThemes.Outcome {
                ClaudeThemes.apply(body, keep: keep, read: ClaudeThemes.read) { verb, id in
                    if let cli { ClaudeThemes.run(cli: cli, verb: verb, plugin: id) }
                }
            }
            let outcome = back.map { apply($0.file) } ?? ClaudeThemes.content(theme, webRoot: root).map { apply($0) } ?? .failed
            queue.async { [self] in
                themeSwitching = false
                // 只能撤回最近一次，撤回过就没有了
                if case .done(let before) = outcome { themeUndo = back == nil ? before : nil }
                respondStatus(conn, outcome.code.isEmpty ? 200 : 503, themesBody(ok: outcome.code.isEmpty, code: outcome.code), keepAlive: keepAlive)
            }
        }
    }
}
