import AppKit
import Foundation
import PigeonNotch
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
    static var pigeonDir: URL { Paths.defaultDataDir }
    static var legacyPigeonDir: URL { Paths.legacyDefaultDir }
    static var settingsDir: URL { Paths.settingsFile.deletingLastPathComponent() }

    private static func samePath(_ a: URL, _ b: URL) -> Bool {
        Paths.normalizePath(a.path).lowercased() == Paths.normalizePath(b.path).lowercased()
    }

    /// 旧默认目录 ~/.pigeon 里还剩什么（和 plugin/scripts/lib/reset.mjs 的 legacyLeft 同一套规则）：
    ///   whole 为真：还有数据、真的入口脚本或者数据目录标记（没迁走，或者新旧两边都有东西）——整个目录都是 Pigeon 的，和以前一样整个删；
    ///   否则只剩迁走后留下的转发脚本和跳转标记：列出这几个文件，删完目录空了再删目录。
    /// 目录不在、或者里面只有不认得的东西时是 nil：不当成 Pigeon 的，不动
    static func legacyLeft() -> (whole: Bool, paths: [URL])? {
        let leg = legacyPigeonDir
        guard !samePath(leg, pigeonDir), exists(leg) else { return nil }
        let st = Paths.legacyDirState(leg)
        if st.hasData || st.hasRealScripts || Paths.hasDataMarker(leg) { return (true, [leg]) }
        var files = Paths.entryScripts.map { leg.appendingPathComponent($0) }.filter { Paths.isForwardingStub($0) }
        files.append(leg.appendingPathComponent(Paths.movedMarkerFile))
        files = files.filter(exists)
        return files.isEmpty ? nil : (false, files)
    }

    /// 默认目录里 Pigeon 自己的那几样（数据清单里的、入口脚本、标记、锁）。XDG_CONFIG_HOME 把默认目录指到 HOME 外面时只删这些，不整个删目录
    static func ownEntries(inDefault d: URL) -> [URL] {
        ((try? FileManager.default.contentsOfDirectory(atPath: d.path)) ?? [])
            .filter { isCustomPigeonEntry($0) || Paths.isIgnorableDataDirEntry($0, isDefault: true) || $0 == Paths.dataMarkerFile }
            .map { d.appendingPathComponent($0) }
    }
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

    /// 自定义数据目录下只允许删的 Pigeon 自己的文件和子目录；永远不整个删掉用户指定的目录
    static let customDataEntries: Set<String> = [
        "journal.json", "journal.json.lock", "lofts.json", "lofts.json.lock", "running.lock",
        "dispatch.json", "mcp-seen.json", "reads.jsonl",
        "bodies", "answers", "trails", "runs", "outputs", "running", "changes", "tmp", "models",
        Paths.dataMarkerFile, Paths.movedMarkerFile, Paths.dshPatchFile,
    ]

    static func isCustomPigeonEntry(_ name: String) -> Bool {
        if customDataEntries.contains(name) { return true }
        if name.hasPrefix("journal.json.bad-") || name.hasPrefix("lofts.json.bad-") { return true }
        if name.hasPrefix("journal.json.lock.") || name.hasPrefix("lofts.json.lock.") || name.hasPrefix("running.lock.") { return true }
        if name.hasSuffix(".tmp") && (name.hasPrefix("journal.json.") || name.hasPrefix("lofts.json.") || name.hasPrefix("mcp-seen.json.") || name.hasPrefix(".pigeon-data.") || name.hasPrefix(".pigeon-moved.")) {
            return true
        }
        return false
    }

    /// storage.dataDir 或 PIGEON_HOME 指向默认目录（新的、旧的）以外的地方时返回它
    static var customDataDir: URL? {
        // dataDir 已规范化。再让 Foundation 改写 /private 前缀会把默认目录重复列为自定义目录。
        let d = Paths.dataDir
        guard !samePath(d, pigeonDir), !samePath(d, legacyPigeonDir) else { return nil }
        return d
    }
    /// 自定义目录必须通过路径校验且带有 .pigeon-data 标记文件才允许自动清理
    static func customDataDirSafe(_ d: URL) -> Bool {
        guard Paths.unmountedVolume(of: d) == nil else { return false }
        guard Paths.validateStorageDir(d.path, home: home).ok else { return false }
        return Paths.hasDataMarker(d)
    }
    static func customDataTargets(_ d: URL) -> [URL] {
        guard customDataDirSafe(d) else { return [] }
        let names = ((try? FileManager.default.contentsOfDirectory(atPath: d.path)) ?? []).filter(isCustomPigeonEntry)
        return names.map { d.appendingPathComponent($0) }.filter(exists)
    }
    static func measureCustomEntries(_ d: URL) -> (size: Int64, files: Int) {
        let names = ((try? FileManager.default.contentsOfDirectory(atPath: d.path)) ?? []).filter(isCustomPigeonEntry)
        var size: Int64 = 0, files = 0
        for name in names {
            let u = d.appendingPathComponent(name)
            guard exists(u) else { continue }
            let m = measure(u)
            size += m.size
            files += m.files
        }
        return (size, files)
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
    static func footprint(scripts: URL?, node: String? = Detector.which("node")) -> [String: Any]? {
        guard let node, let dir = scripts ?? PluginScripts.locate() else { return nil }
        var env = ProcessInfo.processInfo.environment
        if let envHome = Paths.envValue("PIGEON_HOME") { env["PIGEON_HOME"] = envHome }
        let r = Runner.run(executable: node, arguments: [dir.appendingPathComponent("pigeon.mjs").path, "agents", "footprint", "--json"],
                           stdin: nil, environment: env, cwd: home, timeout: 20)
        guard r.status == 0, let obj = (try? JSONSerialization.jsonObject(with: r.stdout)) as? [String: Any], obj["items"] is [Any] else { return nil }
        return obj
    }

    static func inventory(busy: Int = 0, scripts: URL? = nil) -> [String: Any] {
        let fp = footprint(scripts: scripts)
        var items: [Item] = []
        let sys = touchesSystem
        let sysNote = !realHome ? tr("data.sys.testHome")
            : !packaged ? tr("data.sys.unpackaged") : ""

        // 我们自己的文件
        let leg = legacyLeft()
        var dirs: [(id: String, dir: URL, title: String, what: String, whole: Bool)] = [
            ("data", pigeonDir, tr("data.item.data"), tr("data.item.data.what"), true),
        ]
        if leg?.whole == true { dirs.append(("data-legacy", legacyPigeonDir, tr("data.item.dataLegacy"), tr("data.item.dataLegacy.what"), true)) }
        if let c = customDataDir { dirs.append(("data-custom", c, tr("data.item.dataCustom"), tr("data.item.data.what"), false)) }
        for (id, d, title, what, whole) in dirs {
            let m = whole ? measure(d) : measureCustomEntries(d)
            let journal = (readJSON(d.appendingPathComponent("journal.json"))?["notes"] as? [Any])?.count ?? 0
            let runs = countFiles(d.appendingPathComponent("runs"), suffix: ".meta.json")
            let bodies = countFiles(d.appendingPathComponent("bodies")), answers = countFiles(d.appendingPathComponent("answers"))
            let parts = [
                journal > 0 ? tr("data.count.journal", ["n": journal]) : "",
                runs > 0 ? tr("data.count.runs", ["n": runs]) : "",
                bodies > 0 ? tr("data.count.bodies", ["n": bodies]) : "",
                answers > 0 ? tr("data.count.answers", ["n": answers]) : "",
                exists(d.appendingPathComponent("pigeon-mcp")) ? tr("data.count.mcp") : "",
                exists(d.appendingPathComponent("codex-hook.sh")) ? tr("data.count.hook") : "",
                exists(d.appendingPathComponent(Paths.dshPatchFile)) ? tr("data.count.dshPatch") : "",
            ].filter { !$0.isEmpty }
            let safe = whole || customDataDirSafe(d)
            items.append(Item(id: id, group: "ours", title: title, what: what,
                              paths: [d.path], action: safe ? .delete : .manual, exists: whole ? exists(d) : m.files > 0, size: m.size, count: m.files,
                              detail: safe ? parts.joined(separator: tr("common.listSep")) : tr("data.item.dataCustom.unsafe")))
        }
        if let leg, !leg.whole {
            let sz = leg.paths.reduce(Int64(0)) { $0 + measure($1).size }
            items.append(Item(id: "legacy-entry", group: "ours", title: tr("data.item.legacyEntry"), what: tr("data.item.legacyEntry.what"),
                              paths: leg.paths.map(\.path), action: .delete, exists: true, size: sz, count: leg.paths.count))
        }
        let sm = measure(settingsDir)
        items.append(Item(id: "settings", group: "ours", title: tr("data.item.settings"), what: tr("data.item.settings.what"),
                          paths: [settingsDir.path], action: .delete, exists: exists(settingsDir), size: sm.size, count: sm.files))
        if let ch = fp?["changes"] as? [String: Any] {
            let n = ch["count"] as? Int ?? 0, d = ch["dir"] as? String ?? Ledger.dir.path
            items.append(Item(id: "changes", group: "ours", title: tr("data.item.changes"), what: tr("data.item.changes.what"),
                              paths: [d], action: .delete, exists: exists(URL(fileURLWithPath: d)), count: n,
                              detail: n > 0 ? tr("data.item.changes.detail", ["n": n]) : ""))
        }
        let backups = (fp?["backups"] as? [String]).map { $0.map { URL(fileURLWithPath: $0) } } ?? configBackups.filter(exists)
        items.append(Item(id: "backups", group: "ours", title: tr("data.item.backupsOld"), what: tr("data.item.backupsOld.what"),
                          paths: backups.map(\.path), action: .delete, exists: !backups.isEmpty, count: backups.count))

        // 别的应用的配置里我们加的
        for o in fp?["items"] as? [[String: Any]] ?? [] {
            items.append(Item(id: o["id"] as? String ?? "mcp", group: "others", title: o["title"] as? String ?? "Pigeon MCP",
                              what: tr("data.item.mcp.whatEntry"), paths: o["paths"] as? [String] ?? [],
                              action: .strip, exists: o["exists"] as? Bool ?? false,
                              detail: tr("data.item.mcp.detailRest", ["detail": o["detail"] as? String ?? ""])))
        }
        for c in MCPInstall.Client.allCases where fp == nil {
            let f = c.configFile
            items.append(Item(id: "mcp-\(c.rawValue)", group: "others", title: tr("data.item.mcp", ["name": c.displayName]),
                              what: c == .codex ? tr("data.item.mcp.whatCodex") : tr("data.item.mcp.what"),
                              paths: [f.path], action: .strip, exists: MCPInstall.isInstalled(client: c),
                              detail: tr("data.item.mcp.detail")))
        }
        let hooks = CodexHooks.status(lastEventAt: nil)
        items.append(Item(id: "codex-hooks", group: "others", title: tr("data.item.hooks"), what: tr("data.item.hooks.what", ["n": CodexHooks.events.count]),
                          paths: [CodexHooks.hooksFile.path], action: .strip, exists: hooks.installed,
                          detail: tr("data.item.hooks.detail")))

        // 系统里登记的
        let login = LoginItem.snapshot()
        let loginOn = (login["enabled"] as? Bool) == true
        items.append(Item(id: "login", group: "system", title: tr("data.item.login"), what: tr("data.item.login.what"),
                          action: sys ? .unregister : .manual, exists: sys ? loginOn : false,
                          detail: sys ? "" : sysNote))
        items.append(Item(id: "prefs", group: "system", title: tr("data.item.prefs"), what: tr("data.item.prefs.what"),
                          paths: [prefsFile.path], action: .delete, exists: exists(prefsFile), size: measure(prefsFile).size))
        let web = webData.filter(exists)
        items.append(Item(id: "webdata", group: "system", title: tr("data.item.webdata"), what: tr("data.item.webdata.what"),
                          paths: web.map(\.path), action: .delete, exists: !web.isEmpty,
                          size: web.reduce(0) { $0 + measure($1).size }))
        let dev = devLeftovers.filter(exists)
        if !dev.isEmpty {
            items.append(Item(id: "devleftover", group: "system", title: tr("data.item.devleftover"), what: tr("data.item.devleftover.what"),
                              paths: dev.map(\.path), action: .delete, exists: true, size: dev.reduce(0) { $0 + measure($1).size },
                              optional: true, on: false))
        }
        items.append(Item(id: "hotkey", group: "system", title: tr("data.item.hotkey"), what: tr("data.item.hotkey.what"),
                          action: .auto, exists: true))

        // 不会动的
        items.append(imagesItem())

        // Claude Code 里装着的插件
        items.append(claudeItem())

        // 要你自己做的
        items.append(Item(id: "notify", group: "manual", title: tr("data.item.notify"), what: tr("data.item.notify.what"),
                          action: .manual, exists: true))
        items.append(threadsItem())
        let appPath = Bundle.main.bundleIdentifier != nil ? Bundle.main.bundlePath : "/Applications/Pigeon.app"
        items.append(Item(id: "app", group: "manual", title: tr("data.item.app"), what: tr("data.item.app.what"),
                          paths: [appPath], action: .manual, exists: true))

        return ["home": home.path, "testHome": !realHome, "packaged": packaged, "busy": busy,
                "items": items.map(\.json)]
    }

    /// 派活生成的图：复制进项目的那份是用户的成果，不动。从派活记录的 copied 找出放在哪些目录
    /// （旧记录没有 copied，照旧按 files 算；Pigeon 自己留的那份在数据目录的 outputs/ 里，跟着数据目录删）
    static func imagesItem() -> Item {
        var dirs: [String: Int] = [:]
        let runs = Paths.runsDir
        for name in (try? FileManager.default.contentsOfDirectory(atPath: runs.path)) ?? [] where name.hasSuffix(".meta.json") {
            guard let m = readJSON(runs.appendingPathComponent(name)), let files = (m["copied"] as? [String]) ?? (m["files"] as? [String]) else { continue }
            for f in files { dirs[URL(fileURLWithPath: f).deletingLastPathComponent().path, default: 0] += 1 }
        }
        let n = dirs.values.reduce(0, +)
        return Item(id: "images", group: "keep", title: tr("data.item.images"), what: tr("data.item.images.what"),
                    paths: dirs.keys.sorted(), action: .keep, exists: true, count: n,
                    detail: n > 0 ? "" : tr("data.item.images.none"))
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
        if !relays.isEmpty { parts.append(tr("data.item.threads.relays", ["n": relays.count, "ids": relays.sorted().joined(separator: tr("common.listSep"))])) }
        if made > 0 { parts.append(tr("data.item.threads.made", ["n": made])) }
        return Item(id: "threads", group: "manual", title: tr("data.item.threads"),
                    what: tr("data.item.threads.what"),
                    action: .manual, exists: true, detail: parts.isEmpty ? tr("data.item.threads.none") : parts.joined(separator: tr("common.sep")))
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
        return Item(id: "claude-plugin", group: "manual", title: tr("data.item.claude"),
                    what: tr("data.item.claude.what", ["dir": claudeDir.path]),
                    paths: [claudeDir.appendingPathComponent("plugins").path], action: .manual, exists: installed,
                    detail: !installed ? tr("data.item.claude.none") : cli != nil ? tr("data.item.claude.cli") : "",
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
    /// 不然那份配置还指着入口目录里的 pigeon-mcp、codex-hook.sh，删了以后 Codex 每次都报错。此时 after 是 nil
    /// 插件的 `pigeon agents remove --all`：按 catalog.mjs 把每家配置里 Pigeon 那一项去掉（和接入页“移除”同一套），去掉后只剩空壳的删掉。
    /// 没有 node 时是 nil
    static func stripViaPlugin(scripts: URL?, node: String?) -> [[String: Any]]? {
        guard let node, let dir = scripts ?? PluginScripts.locate() else { return nil }
        var env = ProcessInfo.processInfo.environment
        if let envHome = Paths.envValue("PIGEON_HOME") { env["PIGEON_HOME"] = envHome }
        env["PIGEON_CHANGE_BY"] = "app"
        let r = Runner.run(executable: node, arguments: [dir.appendingPathComponent("pigeon.mjs").path, "agents", "remove", "--all", "--keep-added", "--drop-shell", "--json"],
                           stdin: nil, environment: env, cwd: home, timeout: 60)
        guard let obj = (try? JSONSerialization.jsonObject(with: r.stdout)) as? [String: Any], let rs = obj["results"] as? [[String: Any]] else {
            return [["id": "mcp", "ok": false, "detail": tr("data.done.mcpError", ["error": String(r.stderrText.prefix(200))])]]
        }
        return rs.filter { ($0["changed"] as? Bool) == true || ($0["ok"] as? Bool) == false }.map { x in
            let ok = x["ok"] as? Bool ?? false, file = x["file"] as? String ?? ""
            return ["id": "mcp-\(x["agent"] as? String ?? "")", "ok": ok, "detail": ok ? tr("data.done.mcp", ["path": file]) : (x["error"] as? String ?? tr("data.done.mcpNotRemoved", ["path": file]))]
        }
    }

    static func perform(_ opt: Options, scripts: URL? = nil, node: String? = Detector.which("node")) -> (results: [[String: Any]], after: [URL]?) {
        var out: [[String: Any]] = []
        func note(_ id: String, _ ok: Bool, _ text: String) { out.append(["id": id, "ok": ok, "detail": text]) }
        if let mv = Paths.activeStorageMove() {
            let alive = (mv["alive"] as? Bool) == true
            note("moving", false, alive ? tr("data.done.moving") : tr("data.done.moveInterrupted"))
            return (out, nil)
        }
        let fm = FileManager.default
        let fp = footprint(scripts: scripts, node: node)

        // 1. 别人的配置：只去掉我们那一项（和接入页“移除”同一套代码）
        let viaPlugin = stripViaPlugin(scripts: scripts, node: node)
        out += viaPlugin ?? []
        var stripped: [MCPInstall.Client] = []
        for c in MCPInstall.Client.allCases where viaPlugin == nil && MCPInstall.isInstalled(client: c) {
            do {
                guard try MCPInstall.uninstall(client: c) else { continue }
                stripped.append(c)
                note("mcp-\(c.rawValue)", true, tr("data.done.mcp", ["path": c.configFile.path]))
            } catch {
                let m = switch error { case let .io(t): t }
                note("mcp-\(c.rawValue)", false, m)
            }
        }
        let hadHooks = CodexHooks.status(lastEventAt: nil).installed
        if hadHooks {
            do {
                try CodexHooks.uninstall()
                note("codex-hooks", true, tr("data.done.hooks", ["path": CodexHooks.hooksFile.path]))
            } catch {
                let m = switch error { case let .io(t): t }
                note("codex-hooks", false, m)
            }
        }
        if out.contains(where: { ($0["ok"] as? Bool) == false }) {
            note("stopped", false, tr("data.done.stopped"))
            return (out, nil)
        }
        // 插件自己处理空壳。这里只清理本次确实移除过入口的文件，保留用户原有的空配置。
        if hadHooks, let obj = readJSON(CodexHooks.hooksFile), obj.isEmpty, deletable(CodexHooks.hooksFile) {
            try? fm.removeItem(at: CodexHooks.hooksFile)
        }
        for c in stripped {
            let f = c.configFile
            guard deletable(f), (try? f.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true else { continue }
            if c == .codex {
                if let t = try? String(contentsOf: f, encoding: .utf8), t.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    try? fm.removeItem(at: f)
                }
                continue
            }
            guard let obj = readJSON(f) else { continue }
            let servers = obj["mcpServers"] as? [String: Any]
            if obj.isEmpty || (obj.count == 1 && servers?.isEmpty == true) { try? fm.removeItem(at: f) }
        }

        // 2. 停掉后台的派活、等回信进程
        let pids = backgroundPIDs()
        for p in pids { kill(p, SIGTERM) }
        if !pids.isEmpty { note("busy", true, tr("data.done.busy", ["n": pids.count])) }

        // 3. 登录项
        if touchesSystem, (LoginItem.snapshot()["enabled"] as? Bool) == true {
            do { try SMAppService.mainApp.unregister(); note("login", true, tr("data.done.login")) }
            catch { note("login", false, tr("data.done.loginFailed", ["error": error.localizedDescription])) }
        }

        // 4. Claude Code 插件（勾了才做，用它自己的官方命令）
        if opt.claudePlugin, claudePluginInstalled(), let cli = claudeCLI() {
            var env = ProcessInfo.processInfo.environment
            env["HOME"] = home.path
            if Paths.envValue("CLAUDE_CONFIG_DIR") == nil && !realHome { env["CLAUDE_CONFIG_DIR"] = claudeDir.path }
            let a = Runner.run(executable: cli, arguments: claudeUninstall, stdin: nil, environment: env, cwd: home, timeout: 60)
            let b = Runner.run(executable: cli, arguments: claudeMarketRemove, stdin: nil, environment: env, cwd: home, timeout: 60)
            let ok = a.status == 0 && !claudePluginInstalled()
            let msg = ok ? (b.status == 0 ? tr("data.done.claudeAll") : tr("data.done.claudeMarket", ["error": String(b.stderrText.prefix(160))]))
                : tr("data.done.claudeFailed", ["error": String((a.stderrText + a.stdoutText).trimmingCharacters(in: .whitespacesAndNewlines).prefix(200))])
            note("claude-plugin", ok, msg)
        }

        // 5. 我们自己的文件
        let backups = (fp?["backups"] as? [String]).map { $0.map { URL(fileURLWithPath: $0) } } ?? configBackups
        let leg = legacyLeft()
        // 默认目录：在 HOME 里面就整个删；XDG_CONFIG_HOME 把它指到 HOME 外面时只删 Pigeon 自己的那几样。
        // 旧默认目录 ~/.pigeon：还有数据或真的入口脚本就整个删（和以前一样）；只剩转发脚本和跳转标记就删这几个，目录空了再删目录
        let outside = !deletable(pigeonDir)
        var after: [URL] = (outside ? [] : [pigeonDir]) + (leg?.paths ?? []) + [settingsDir, prefsFile] + webData + backups
        if opt.devLeftover { after += devLeftovers }
        after = after.filter { deletable($0) }
        if outside { after += ownEntries(inDefault: pigeonDir) }
        // 自定义数据目录：必须带 .pigeon-data 标记才动手；只删清单里 Pigeon 自己的文件和子目录，目录本身和里面的别的文件永远不删
        if let d = customDataDir {
            if customDataDirSafe(d) {
                after += customDataTargets(d)
            } else if exists(d) {
                note("data-custom", false, tr("data.done.customNoMarker", ["path": d.path]))
            }
        }
        for u in after where exists(u) {
            do { try fm.removeItem(at: u) } catch { note("delete", false, tr("data.done.deleteFailed", ["path": u.path, "error": error.localizedDescription])) }
        }
        // 只删了里面几样的目录（旧默认目录、HOME 外面的默认目录）：空了（只剩 .DS_Store）就把目录也删掉
        var emptied: [URL] = []
        if let leg, !leg.whole, deletable(legacyPigeonDir) { emptied.append(legacyPigeonDir) }
        if outside { emptied.append(pigeonDir) }
        for d in emptied where exists(d) {
            let rest = ((try? fm.contentsOfDirectory(atPath: d.path)) ?? []).filter { $0 != ".DS_Store" }
            if rest.isEmpty { try? fm.removeItem(at: d) }
        }
        note("files", true, tr("data.done.files"))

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
        let moveMarker = Paths.activeStorageMove()
        if storageMove.running || moveMarker != nil {
            let alive = storageMove.running || (moveMarker?["alive"] as? Bool) == true
            let msg = alive ? tr("data.done.moving") : tr("data.done.moveInterrupted")
            let code = alive ? "move_in_progress" : "move_interrupted"
            let body = Self.jsonData(["ok": false, "code": code, "quitting": false, "error": msg,
                                      "results": [["id": "moving", "ok": false, "detail": msg]]])
            return respondStatus(conn, 409, body, keepAlive: keepAlive)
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
