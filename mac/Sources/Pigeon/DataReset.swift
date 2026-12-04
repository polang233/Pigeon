import AppKit
import Foundation
import ServiceManagement
import WebKit

/// 设置里的“数据”：列出 Pigeon（应用加插件）在这台 Mac 上留下的全部东西，一键清理并退出。
///
/// 规矩：
/// - 所有路径都从 `Paths.home`（HOME，测试时是临时目录）推出来，只处理下面写死的这几样，不拼接别的路径。
/// - 别人的配置文件只做外科式的改动：复用关掉开关时走的代码，只去掉我们加的那一段，其余原样。
/// - 偏好、登录项、网页数据这些登记在系统里的东西，只在 HOME 是这个用户真的主目录时才动；
///   临时 HOME（测试）下照样列出来，标明“测试环境不动”，免得测试把真用户的登录项、网页数据清掉。
/// - 退出前删一遍，退出后再由一个小脚本删一遍（应用退出时还会写窗口位置、设置，会把刚删的又写回来）。
enum DataReset {
    static let bundleID = "dev.polang.pigeon"

    enum Action: String { case delete, strip, unregister, keep, manual, auto }

    struct Item {
        var id: String
        var group: String          // ours 我们的文件 / others 别的应用里我们加的 / system 登记在系统里的 / keep 不会动 / manual 要你自己做
        var title: String
        var what: String
        var paths: [String] = []
        var action: Action
        var exists: Bool
        var size: Int64? = nil
        var count: Int? = nil
        var detail: String = ""
        var optional = false
        var on = true
        var commands: [String] = []

        var json: [String: Any] {
            var o: [String: Any] = ["id": id, "group": group, "title": title, "what": what, "paths": paths,
                                    "action": action.rawValue, "exists": exists, "detail": detail,
                                    "optional": optional, "on": on]
            if let size { o["size"] = size }
            if let count { o["count"] = count }
            if !commands.isEmpty { o["commands"] = commands }
            return o
        }
    }

    // MARK: 路径（全部从 HOME 推出来）

    static var home: URL { Paths.home }
    static func lib(_ rel: String) -> URL { home.appendingPathComponent("Library/" + rel) }
    static var pigeonDir: URL { home.appendingPathComponent(".pigeon", isDirectory: true) }
    static var settingsDir: URL { Paths.settingsFile.deletingLastPathComponent() }
    static var prefsFile: URL { lib("Preferences/\(bundleID).plist") }
    static var webData: [URL] {
        [lib("WebKit/\(bundleID)"), lib("Caches/\(bundleID)"), lib("HTTPStorages/\(bundleID)"),
         lib("HTTPStorages/\(bundleID).binarycookies"), lib("Saved Application State/\(bundleID).savedState")]
    }
    /// 不打包、从源码直接跑（swift run）时系统按进程名 Pigeon 记的网页数据。名字很普通，默认不勾
    static var devLeftovers: [URL] { [lib("WebKit/Pigeon"), lib("Caches/Pigeon")] }
    static var configBackups: [URL] {
        MCPInstall.Client.allCases.map { c in
            let f = c.configFile.resolvingSymlinksInPath()
            return f.deletingLastPathComponent().appendingPathComponent(f.lastPathComponent + ".pigeon-bak")
        }
    }
    static var claudeDir: URL {
        if let d = Paths.envValue("CLAUDE_CONFIG_DIR") { return URL(fileURLWithPath: (d as NSString).expandingTildeInPath, isDirectory: true) }
        return home.appendingPathComponent(".claude", isDirectory: true)
    }

    /// HOME 是不是这个用户真的主目录（不是测试用的临时目录）
    static var realHome: Bool {
        guard let pw = getpwuid(getuid()), let dir = pw.pointee.pw_dir else { return false }
        return URL(fileURLWithPath: String(cString: dir)).standardizedFileURL.path == home.standardizedFileURL.path
    }
    /// 打包成 Pigeon.app 运行（有 bundle id），登录项、偏好、网页数据才是这个应用的
    static var packaged: Bool { Bundle.main.bundleIdentifier == bundleID }
    static var touchesSystem: Bool { realHome && packaged }

    /// 只删 HOME 里面的东西；HOME 自己、HOME 外面的一律不删
    static func deletable(_ url: URL) -> Bool {
        // 两边都换成真实路径再比（临时目录 /var 其实是 /private/var）；目标自己是链接时只删链接，不跟过去
        // 路径还不存在时，找到最近一层存在的上级换成真实路径，再把剩下的接回去
        func real(_ u: URL) -> String {
            var head = u.standardizedFileURL, tail: [String] = []
            while realpath(head.path) == nil, head.path != "/" { tail.insert(head.lastPathComponent, at: 0); head.deleteLastPathComponent() }
            return tail.reduce(realpath(head.path) ?? head.path) { ($0 as NSString).appendingPathComponent($1) }
        }
        let u = url.standardizedFileURL
        let p = (real(u.deletingLastPathComponent()) as NSString).appendingPathComponent(u.lastPathComponent)
        let h = real(home)
        return p != h && p.hasPrefix(h + "/") && !p.contains("/../")
    }
    private static func realpath(_ p: String) -> String? {
        guard let r = Darwin.realpath(p, nil) else { return nil }
        defer { free(r) }
        return String(cString: r)
    }

    /// PIGEON_HOME 改到别处时（测试），名字里带 pigeon、又不是 HOME 或它的上级才当作我们的
    static var customDataDir: URL? {
        let d = Paths.dataDir.standardizedFileURL
        guard d.path != pigeonDir.standardizedFileURL.path else { return nil }
        return d
    }
    static func customDataDirSafe(_ d: URL) -> Bool {
        let p = d.path, h = home.standardizedFileURL.path
        // 里面真有 Pigeon 的文件才算（防止 PIGEON_HOME 指到一个名字里恰好带 pigeon 的别的目录，比如源码仓库）
        let ours = ["journal.json", "lofts.json", "dispatch.json", "runs"].contains { exists(d.appendingPathComponent($0)) }
        return ours && d.lastPathComponent.lowercased().contains("pigeon") && p != "/" && p != h && !h.hasPrefix(p + "/")
    }

    // MARK: 大小和条数

    static func exists(_ url: URL) -> Bool { FileManager.default.fileExists(atPath: url.path) }

    static func measure(_ url: URL) -> (size: Int64, files: Int) {
        let fm = FileManager.default
        var isDir: ObjCBool = false
        guard fm.fileExists(atPath: url.path, isDirectory: &isDir) else { return (0, 0) }
        if !isDir.boolValue {
            return (((try? fm.attributesOfItem(atPath: url.path))?[.size] as? NSNumber)?.int64Value ?? 0, 1)
        }
        var size: Int64 = 0, files = 0
        if let e = fm.enumerator(at: url, includingPropertiesForKeys: [.fileSizeKey, .isRegularFileKey], options: []) {
            for case let f as URL in e {
                let v = try? f.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey])
                if v?.isRegularFile == true { files += 1; size += Int64(v?.fileSize ?? 0) }
            }
        }
        return (size, files)
    }

    static func countFiles(_ dir: URL, suffix: String = "") -> Int {
        ((try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? []).filter { suffix.isEmpty || $0.hasSuffix(suffix) }.count
    }

    static func readJSON(_ url: URL) -> [String: Any]? {
        (try? Data(contentsOf: url)).flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
    }

    // MARK: 清单

    /// 插件那边按 catalog.mjs、台账算出来的：别的应用的配置里 Pigeon 加的那一项、台账几笔、旧备份在哪（`pigeon agents footprint`）。
    /// 没有 node 或插件脚本时是 nil，退回只认 Codex、Antigravity、Cursor 三家的老办法
    static func footprint(scripts: URL?) -> [String: Any]? {
        guard let node = Detector.which("node"), let dir = scripts ?? PluginScripts.locate() else { return nil }
        var env = ProcessInfo.processInfo.environment
        env["PIGEON_HOME"] = Paths.dataDir.path
        let r = Runner.run(executable: node, arguments: [dir.appendingPathComponent("pigeon.mjs").path, "agents", "footprint", "--json"],
                           stdin: nil, environment: env, cwd: home, timeout: 20)
        guard r.status == 0, let obj = (try? JSONSerialization.jsonObject(with: r.stdout)) as? [String: Any], obj["items"] is [Any] else { return nil }
        return obj
    }

    static func inventory(busy: Int = 0, scripts: URL? = nil) -> [String: Any] {
        let fp = footprint(scripts: scripts)
        var items: [Item] = []
        let sys = touchesSystem
        let sysNote = !realHome ? "测试环境（HOME 不是你的主目录），不动系统里的登记"
            : !packaged ? "没打包成 Pigeon.app 运行，系统里登记的不是这个应用" : ""

        // 我们自己的文件
        let dirs = [pigeonDir] + (customDataDir.map { [$0] } ?? [])
        for (i, d) in dirs.enumerated() {
            let m = measure(d)
            let journal = (readJSON(d.appendingPathComponent("journal.json"))?["notes"] as? [Any])?.count ?? 0
            let runs = countFiles(d.appendingPathComponent("runs"), suffix: ".meta.json")
            let bodies = countFiles(d.appendingPathComponent("bodies")), answers = countFiles(d.appendingPathComponent("answers"))
            let parts = [
                journal > 0 ? "消息记录 \(journal) 条" : "",
                runs > 0 ? "派活记录 \(runs) 份" : "",
                bodies > 0 ? "消息原文 \(bodies) 份" : "",
                answers > 0 ? "回信 \(answers) 份" : "",
                exists(d.appendingPathComponent("pigeon-mcp")) ? "MCP 入口脚本" : "",
                exists(d.appendingPathComponent("codex-hook.sh")) ? "Codex 事件转发脚本" : "",
            ].filter { !$0.isEmpty }
            let safe = i == 0 || customDataDirSafe(d)
            items.append(Item(id: i == 0 ? "data" : "data-custom", group: "ours", title: i == 0 ? "Pigeon 的数据目录" : "Pigeon 的数据目录（PIGEON_HOME）",
                              what: "消息和派活记录、设备和对话的缓存、派活建议、MCP 入口和 Codex 事件转发脚本",
                              paths: [d.path], action: safe ? .delete : .manual, exists: exists(d), size: m.size, count: m.files,
                              detail: safe ? parts.joined(separator: "、") : "名字里没有 pigeon，不自动删，请自己看一下"))
        }
        let sm = measure(settingsDir)
        items.append(Item(id: "settings", group: "ours", title: "应用设置", what: "设置（分派规则、通知、刘海……）和用量统计",
                          paths: [settingsDir.path], action: .delete, exists: exists(settingsDir), size: sm.size, count: sm.files))
        if let ch = fp?["changes"] as? [String: Any] {
            let n = ch["count"] as? Int ?? 0, d = ch["dir"] as? String ?? Ledger.dir.path
            items.append(Item(id: "changes", group: "ours", title: "Pigeon 改过的文件的台账", what: "每次改别的应用的配置都记一笔，存着改之前和改之后的原文。在数据目录里，跟着一起删",
                              paths: [d], action: .delete, exists: exists(URL(fileURLWithPath: d)), count: n,
                              detail: n > 0 ? "\(n) 笔。要先还原哪一笔，在“接入 → 改过的文件”里还原" : ""))
        }
        let backups = (fp?["backups"] as? [String]).map { $0.map { URL(fileURLWithPath: $0) } } ?? configBackups.filter(exists)
        items.append(Item(id: "backups", group: "ours", title: "配置文件的旧备份", what: "0.5.0 之前 Pigeon 改配置前在旁边存的一份旧版（.pigeon-bak）。打开接入页时会挪进台账",
                          paths: backups.map(\.path), action: .delete, exists: !backups.isEmpty, count: backups.count))

        // 别的应用的配置里我们加的
        for o in fp?["items"] as? [[String: Any]] ?? [] {
            items.append(Item(id: o["id"] as? String ?? "mcp", group: "others", title: o["title"] as? String ?? "Pigeon MCP",
                              what: "配置里 Pigeon 加的那一项（指向 Pigeon 的 MCP 服务）", paths: o["paths"] as? [String] ?? [],
                              action: .strip, exists: o["exists"] as? Bool ?? false,
                              detail: (o["detail"] as? String ?? "") + "，文件里别的内容原样不动"))
        }
        for c in MCPInstall.Client.allCases where fp == nil {
            let f = c.configFile
            items.append(Item(id: "mcp-\(c.rawValue)", group: "others", title: "\(c.displayName) 里的 Pigeon MCP",
                              what: c == .codex ? "config.toml 里的 [mcp_servers.pigeon] 一段" : "mcpServers 里的 pigeon 一项",
                              paths: [f.path], action: .strip, exists: MCPInstall.isInstalled(client: c),
                              detail: "只去掉这一段，文件里别的内容原样不动"))
        }
        let hooks = CodexHooks.status(lastEventAt: nil)
        items.append(Item(id: "codex-hooks", group: "others", title: "Codex 的事件回调", what: "hooks.json 里指向 Pigeon 转发脚本的 \(CodexHooks.events.count) 条",
                          paths: [CodexHooks.hooksFile.path], action: .strip, exists: hooks.installed,
                          detail: "只去掉 Pigeon 的条目，你自己的 hook 原样不动"))

        // 系统里登记的
        let login = LoginItem.snapshot()
        let loginOn = (login["enabled"] as? Bool) == true
        items.append(Item(id: "login", group: "system", title: "登录时自动打开", what: "系统设置 → 通用 → 登录项里的 Pigeon",
                          action: sys ? .unregister : .manual, exists: sys ? loginOn : false,
                          detail: sys ? "" : sysNote))
        items.append(Item(id: "prefs", group: "system", title: "应用偏好", what: "窗口位置这类系统替应用记的东西",
                          paths: [prefsFile.path], action: .delete, exists: exists(prefsFile), size: measure(prefsFile).size))
        let web = webData.filter(exists)
        items.append(Item(id: "webdata", group: "system", title: "网页数据和缓存", what: "窗口里网页记的外观设置、看到哪了，以及缓存",
                          paths: web.map(\.path), action: .delete, exists: !web.isEmpty,
                          size: web.reduce(0) { $0 + measure($1).size }))
        let dev = devLeftovers.filter(exists)
        if !dev.isEmpty {
            items.append(Item(id: "devleftover", group: "system", title: "从源码直接运行留下的网页数据", what: "不打包直接跑时按进程名 Pigeon 记的。名字很普通，可能也属于别的同名应用，默认不勾",
                              paths: dev.map(\.path), action: .delete, exists: true, size: dev.reduce(0) { $0 + measure($1).size },
                              optional: true, on: false))
        }
        items.append(Item(id: "hotkey", group: "system", title: "全局快捷键", what: "应用开着时才占用，退出就放开，不留东西",
                          action: .auto, exists: true))

        // 不会动的
        items.append(imagesItem())

        // Claude Code 里装着的插件
        items.append(claudeItem())

        // 要你自己做的
        items.append(Item(id: "notify", group: "manual", title: "通知授权", what: "系统设置 → 通知 → Pigeon，可以在那里关掉或移除",
                          action: .manual, exists: true))
        items.append(threadsItem())
        let appPath = Bundle.main.bundleIdentifier != nil ? Bundle.main.bundlePath : "/Applications/Pigeon.app"
        items.append(Item(id: "app", group: "manual", title: "Pigeon 应用本身", what: "清理完会自动退出。不用了就把它拖进废纸篓",
                          paths: [appPath], action: .manual, exists: true))

        return ["home": home.path, "testHome": !realHome, "packaged": packaged, "busy": busy,
                "items": items.map(\.json)]
    }

    /// 派活生成的图：用户的成果，不动。从派活记录里找出放在哪些目录
    static func imagesItem() -> Item {
        var dirs: [String: Int] = [:]
        let runs = Paths.runsDir
        for name in (try? FileManager.default.contentsOfDirectory(atPath: runs.path)) ?? [] where name.hasSuffix(".meta.json") {
            guard let m = readJSON(runs.appendingPathComponent(name)), let files = m["files"] as? [String] else { continue }
            for f in files { dirs[URL(fileURLWithPath: f).deletingLastPathComponent().path, default: 0] += 1 }
        }
        let n = dirs.values.reduce(0, +)
        return Item(id: "images", group: "keep", title: "派活生成的图", what: "在各个项目里（默认 assets/generated/），是你的成果，不会删",
                    paths: dirs.keys.sorted(), action: .keep, exists: true, count: n,
                    detail: n > 0 ? "" : "派活记录里没找到生成过的图")
    }

    /// Codex 里 Pigeon 用过的中继站对话、新开的对话：应用删不了，要在 Codex 里归档
    static func threadsItem() -> Item {
        let s = Settings.object()
        let post = s["post"] as? [String: Any] ?? [:]
        var relays = Set<String>()
        if let r = post["relayThread"] as? String, !r.isEmpty { relays.insert(r) }
        for v in (post["relayByHost"] as? [String: Any] ?? [:]).values { if let r = v as? String, !r.isEmpty { relays.insert(r) } }
        for r in post["relayUsed"] as? [String] ?? [] where !r.isEmpty { relays.insert(r) }
        let notes = readJSON(Paths.journalFile)?["notes"] as? [[String: Any]] ?? []
        let made = notes.filter { ($0["kind"] as? String) == "new" }.count
        var parts: [String] = []
        if !relays.isEmpty { parts.append("中继站对话 \(relays.count) 个：" + relays.sorted().joined(separator: "、")) }
        if made > 0 { parts.append("Pigeon 新开的对话 \(made) 个") }
        return Item(id: "threads", group: "manual", title: "在别的 agent 里开的对话",
                    what: "Codex 里的中继站对话、Pigeon 帮你新开的对话（Codex、DeepSeek Harness、Antigravity 里都可能有）。它们是那些应用的数据，要在那边归档或删除",
                    action: .manual, exists: true, detail: parts.isEmpty ? "记录里没有" : parts.joined(separator: "；"))
    }

    // MARK: Claude Code 插件

    static let claudeUninstall = ["plugin", "uninstall", "pigeon@pigeon"]
    static let claudeMarketRemove = ["plugin", "marketplace", "remove", "pigeon"]

    /// Claude Code 的命令行：PATH 和常见位置，再找 Claude 桌面应用自带的那份（版本号最大的）
    static func claudeCLI() -> String? {
        if let p = Detector.which("claude") { return p }
        let base = lib("Application Support/Claude/claude-code")
        let fm = FileManager.default
        let versions = ((try? fm.contentsOfDirectory(atPath: base.path)) ?? []).sorted { a, b in
            a.compare(b, options: .numeric) == .orderedDescending
        }
        for v in versions {
            let vdir = base.appendingPathComponent(v)
            for sub in (try? fm.contentsOfDirectory(atPath: vdir.path)) ?? [] {
                let bin = vdir.appendingPathComponent(sub).appendingPathComponent("claude.app/Contents/MacOS/claude")
                if fm.isExecutableFile(atPath: bin.path) { return bin.path }
            }
        }
        return nil
    }

    static func claudePluginInstalled() -> Bool {
        let text = (try? String(contentsOf: claudeDir.appendingPathComponent("plugins/installed_plugins.json"), encoding: .utf8)) ?? ""
        return text.contains("\"pigeon@") || text.contains("\"pigeon\"")
    }

    static func claudeItem() -> Item {
        let installed = claudePluginInstalled()
        let cli = claudeCLI()
        let cmds = ["claude " + claudeUninstall.joined(separator: " "), "claude " + claudeMarketRemove.joined(separator: " ")]
        return Item(id: "claude-plugin", group: "manual", title: "Claude Code 里的 Pigeon 插件",
                    what: "是你自己在 Claude Code 里装的，应用从没往 \(claudeDir.path) 写过东西。在 Claude Code 里用 /plugin 卸掉，或在终端跑下面两条",
                    paths: [claudeDir.appendingPathComponent("plugins").path], action: .manual, exists: installed,
                    detail: !installed ? "没检测到装着" : cli != nil ? "找到了 Claude Code 的命令行，可以勾上让 Pigeon 用它的官方命令替你卸" : "",
                    optional: installed && cli != nil, on: false, commands: cmds)
    }

    // MARK: 清理

    struct Options { var claudePlugin = false; var devLeftover = false }

    /// 正在跑的 Pigeon 后台进程（派活、等回信）：清掉数据前先停掉，免得它们又把记录写回来。
    /// 只停命令行里真的是 pigeon.mjs 的进程
    static func backgroundPIDs() -> [Int32] {
        var pids = Set<Int32>()
        for name in (try? FileManager.default.contentsOfDirectory(atPath: Paths.runningDir.path)) ?? [] {
            if let p = Int32(name.split(separator: ".").first ?? "") { pids.insert(p) }
        }
        let live: Set<String> = ["asking", "queued", "flying", "delivered"]
        for n in readJSON(Paths.journalFile)?["notes"] as? [[String: Any]] ?? [] where live.contains(n["state"] as? String ?? "") {
            let t = n["track"] as? [String: Any] ?? [:]
            for k in ["watcher", "asker"] { if let p = (t[k] as? NSNumber)?.int32Value { pids.insert(p) } }
        }
        return pids.filter { $0 > 1 && $0 != getpid() && commandLine(of: $0).contains("pigeon.mjs") }.sorted()
    }

    static func commandLine(of pid: Int32) -> String {
        Runner.run(executable: "/bin/ps", arguments: ["-o", "command=", "-p", String(pid)], stdin: nil,
                   environment: ProcessInfo.processInfo.environment, timeout: 3).stdoutText
    }

    static func busyCount() -> Int {
        let live: Set<String> = ["asking", "queued", "flying", "delivered"]
        let notes = (readJSON(Paths.journalFile)?["notes"] as? [[String: Any]] ?? []).filter { live.contains($0["state"] as? String ?? "") }.count
        return notes + countFiles(Paths.runningDir)
    }

    /// 退出前做的那部分。返回每一项的结果；退出后要再删一遍的路径放在 `after` 里
    /// 别人的配置里有一处没去掉（写法不认得、文件坏了、写不进去），就整个停下：什么都不删、不退出。
    /// 不然那份配置还指着 ~/.pigeon 里的 pigeon-mcp、codex-hook.sh，删了以后 Codex 每次都报错。此时 after 是 nil
    /// 插件的 `pigeon agents remove --all`：按 catalog.mjs 把每家配置里 Pigeon 那一项去掉（和接入页“移除”同一套），去掉后只剩空壳的删掉。
    /// 没有 node 时是 nil
    static func stripViaPlugin(scripts: URL?) -> [[String: Any]]? {
        guard let node = Detector.which("node"), let dir = scripts ?? PluginScripts.locate() else { return nil }
        var env = ProcessInfo.processInfo.environment
        env["PIGEON_HOME"] = Paths.dataDir.path
        env["PIGEON_CHANGE_BY"] = "app"
        let r = Runner.run(executable: node, arguments: [dir.appendingPathComponent("pigeon.mjs").path, "agents", "remove", "--all", "--keep-added", "--drop-shell", "--json"],
                           stdin: nil, environment: env, cwd: home, timeout: 60)
        guard let obj = (try? JSONSerialization.jsonObject(with: r.stdout)) as? [String: Any], let rs = obj["results"] as? [[String: Any]] else {
            return [["id": "mcp", "ok": false, "detail": "去掉各家配置里的 Pigeon 时出错了：\(r.stderrText.prefix(200))"]]
        }
        return rs.filter { ($0["changed"] as? Bool) == true || ($0["ok"] as? Bool) == false }.map { x in
            let ok = x["ok"] as? Bool ?? false, file = x["file"] as? String ?? ""
            return ["id": "mcp-\(x["agent"] as? String ?? "")", "ok": ok, "detail": ok ? "去掉了 \(file) 里的 pigeon" : (x["error"] as? String ?? "\(file) 没去掉")]
        }
    }

    static func perform(_ opt: Options, scripts: URL? = nil) -> (results: [[String: Any]], after: [URL]?) {
        var out: [[String: Any]] = []
        func note(_ id: String, _ ok: Bool, _ text: String) { out.append(["id": id, "ok": ok, "detail": text]) }
        let fm = FileManager.default
        let fp = footprint(scripts: scripts)

        // 1. 别人的配置：只去掉我们那一项（和接入页“移除”同一套代码）
        let viaPlugin = stripViaPlugin(scripts: scripts)
        out += viaPlugin ?? []
        for c in MCPInstall.Client.allCases where viaPlugin == nil && MCPInstall.isInstalled(client: c) {
            do {
                try MCPInstall.uninstall(client: c)
                note("mcp-\(c.rawValue)", true, "去掉了 \(c.configFile.path) 里的 pigeon")
            } catch {
                let m = switch error { case let .io(t): t }
                note("mcp-\(c.rawValue)", false, m)
            }
        }
        if CodexHooks.status(lastEventAt: nil).installed {
            do {
                try CodexHooks.uninstall()
                note("codex-hooks", true, "去掉了 \(CodexHooks.hooksFile.path) 里 Pigeon 的条目")
            } catch {
                let m = switch error { case let .io(t): t }
                note("codex-hooks", false, m)
            }
        }
        if out.contains(where: { ($0["ok"] as? Bool) == false }) {
            note("stopped", false, "上面这处没能自动去掉，所以这次什么都没删、Pigeon 也没退出（删了的话那份配置会指着不存在的文件，那个应用每次都会报错）。照提示手动删掉那一段，再点一次清理")
            return (out, nil)
        }
        // 去掉后只剩空壳的，多半是 Pigeon 新建的：删掉，和没装过一样
        if let obj = readJSON(CodexHooks.hooksFile), obj.isEmpty, deletable(CodexHooks.hooksFile) {
            try? fm.removeItem(at: CodexHooks.hooksFile)
        }
        let toml = MCPInstall.Client.codex.configFile
        if let t = try? String(contentsOf: toml, encoding: .utf8), t.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, deletable(toml) {
            try? fm.removeItem(at: toml)
        }
        for c in [MCPInstall.Client.antigravity, .cursor] where viaPlugin == nil {
            let f = c.configFile
            guard let obj = readJSON(f), deletable(f) else { continue }
            let servers = obj["mcpServers"] as? [String: Any]
            if obj.isEmpty || (obj.count == 1 && servers?.isEmpty == true) { try? fm.removeItem(at: f) }
        }

        // 2. 停掉后台的派活、等回信进程
        let pids = backgroundPIDs()
        for p in pids { kill(p, SIGTERM) }
        if !pids.isEmpty { note("busy", true, "停掉了 \(pids.count) 个还在跑的 Pigeon 后台进程") }

        // 3. 登录项
        if touchesSystem, (LoginItem.snapshot()["enabled"] as? Bool) == true {
            do { try SMAppService.mainApp.unregister(); note("login", true, "取消了登录时自动打开") }
            catch { note("login", false, "取消登录项失败：\(error.localizedDescription)。请到 系统设置 → 通用 → 登录项 里去掉 Pigeon") }
        }

        // 4. Claude Code 插件（勾了才做，用它自己的官方命令）
        if opt.claudePlugin, claudePluginInstalled(), let cli = claudeCLI() {
            var env = ProcessInfo.processInfo.environment
            env["HOME"] = home.path
            if Paths.envValue("CLAUDE_CONFIG_DIR") == nil && !realHome { env["CLAUDE_CONFIG_DIR"] = claudeDir.path }
            let a = Runner.run(executable: cli, arguments: claudeUninstall, stdin: nil, environment: env, cwd: home, timeout: 60)
            let b = Runner.run(executable: cli, arguments: claudeMarketRemove, stdin: nil, environment: env, cwd: home, timeout: 60)
            let ok = a.status == 0 && !claudePluginInstalled()
            let msg = ok ? "用 Claude Code 的命令卸掉了插件" + (b.status == 0 ? "和插件市场" : "（插件市场没去掉：\(b.stderrText.prefix(160))）")
                : "卸插件失败：\((a.stderrText + a.stdoutText).trimmingCharacters(in: .whitespacesAndNewlines).prefix(200))"
            note("claude-plugin", ok, msg)
        }

        // 5. 我们自己的文件
        let backups = (fp?["backups"] as? [String]).map { $0.map { URL(fileURLWithPath: $0) } } ?? configBackups
        var after: [URL] = [pigeonDir, settingsDir, prefsFile] + webData + backups
        if let d = customDataDir, customDataDirSafe(d) { after.append(d) }
        if opt.devLeftover { after += devLeftovers }
        after = after.filter { $0 == customDataDir || deletable($0) }
        for u in after where exists(u) {
            do { try fm.removeItem(at: u) } catch { note("delete", false, "删 \(u.path) 失败：\(error.localizedDescription)") }
        }
        note("files", true, "删掉了 Pigeon 的数据目录、设置、偏好、网页数据和配置备份")

        // 6. 偏好：系统替应用缓存着，光删文件不够
        if touchesSystem { UserDefaults.standard.removePersistentDomain(forName: bundleID) }
        return (out, after)
    }

    /// 退出，并在退出后再删一遍（窗口位置、设置这些会在退出时写回来）。在哪个线程上调都行。
    /// 先起清扫的小脚本（只拿到固定的几条路径当参数，不拼接命令），再退出：
    /// 没界面（PIGEON_HEADLESS）时直接 exit；有界面时切到主线程清网页数据、让应用正常退出
    nonisolated static func quitAfterReset(_ paths: [URL]) {
        let script = """
        pid="$1"; sys="$2"; dom="$3"; shift 3
        i=0; while kill -0 "$pid" 2>/dev/null && [ $i -lt 300 ]; do sleep 0.1; i=$((i+1)); done
        [ "$sys" = 1 ] && /usr/bin/defaults delete "$dom" >/dev/null 2>&1
        for p in "$@"; do /bin/rm -rf -- "$p"; done
        """
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/bin/sh")
        p.arguments = ["-c", script, "pigeon-sweep", String(getpid()), touchesSystem ? "1" : "0", bundleID] + paths.map(\.path)
        p.standardInput = FileHandle.nullDevice
        p.standardOutput = FileHandle.nullDevice
        p.standardError = FileHandle.nullDevice
        try? p.run()
        if Paths.envValue("PIGEON_HEADLESS") == "1" { exit(0) }
        let system = touchesSystem
        Task { @MainActor in finishQuit(clearWebData: system) }
    }

    @MainActor
    private static func finishQuit(clearWebData: Bool) {
        guard let app = NSApp else { exit(0) }
        guard clearWebData else { app.terminate(nil); return }
        // 清完就退出；迟迟清不完，3 秒后也照样退出（退出中再调一次 terminate 不会怎样）
        WKWebsiteDataStore.default().removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast) {
            Task { @MainActor in NSApp?.terminate(nil) }
        }
        Task { @MainActor in
            try? await Task.sleep(nanoseconds: 3_000_000_000)
            app.terminate(nil)
        }
    }
}

// MARK: 接口：GET /api/data 列清单，POST /api/data/reset 清理并退出

extension Hub {
    func handleDataList(conn: HTTPConnection, keepAlive: Bool) {
        let q = queue
        let hub = self
        DispatchQueue.global(qos: .userInitiated).async {
            let body = Hub.jsonData(DataReset.inventory(busy: DataReset.busyCount(), scripts: hub.pluginScriptsOverride))
            q.async { hub.respondStatus(conn, 200, body, keepAlive: keepAlive) }
        }
    }

    /// 请求体必须带 `"confirm": "reset"`，防止误调。先回结果，再退出
    func handleDataReset(_ req: HTTPRequest, conn: HTTPConnection, keepAlive: Bool) {
        guard let obj = (try? JSONSerialization.jsonObject(with: req.body)) as? [String: Any],
              obj["confirm"] as? String == "reset" else {
            return respondStatus(conn, 400, Self.jsonData(["error": "请求体要带 \"confirm\": \"reset\""]), keepAlive: keepAlive)
        }
        let opt = DataReset.Options(claudePlugin: obj["claudePlugin"] as? Bool ?? false,
                                    devLeftover: obj["devLeftover"] as? Bool ?? false)
        let q = queue, quit = quitter, hub = self
        DispatchQueue.global(qos: .userInitiated).async {
            let r = DataReset.perform(opt, scripts: hub.pluginScriptsOverride)
            let quitting = r.after != nil
            let body = Hub.jsonData(["ok": true, "quitting": quitting, "results": r.results])
            let after = r.after
            q.async {
                hub.respondStatus(conn, 200, body, keepAlive: false)
                if let after { q.asyncAfter(deadline: .now() + 0.4) { quit(after) } }
            }
        }
    }
}
