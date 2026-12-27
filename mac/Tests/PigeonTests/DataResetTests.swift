import Foundation
import Testing
@testable import Pigeon

extension HubHTTPTests {
    @Test func entryPathPreservesSystemAliases() {
        for prefix in ["/tmp", "/private/tmp", "/var", "/private/var"] {
            let base = "\(prefix)/pigeon-test"
            let p = Paths.explicitHome("\(base)/./work/../data/")
            #expect(p.path == "\(base)/data")
            #expect(p.appendingPathComponent("pigeon-mcp").path == "\(base)/data/pigeon-mcp")
        }
    }

    private func writeResetConfig(_ file: URL, _ text: String) throws {
        try #require(file.path.hasPrefix(TestEnv.root.path + "/") && !DataReset.realHome)
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data(text.utf8).write(to: file)
    }

    @Test func resetWithoutNodeKeepsForeignMCP() throws {
        let wrapper = MCPInstall.wrapperURL.path
        let configs: [MCPInstall.Client: String] = [
            .codex: """
            [mcp_servers.pigeon]
            command = "/other/pigeon-mcp"
            args = ["\(wrapper)"]
            [mcp_servers.pigeon.env]
            command = "\(wrapper)"
            """,
            .cursor: #"{"mcpServers":{"pigeon":{"command":"\#(wrapper)-custom"}}}"#,
            .antigravity: #"{"mcpServers":{"pigeon":{"url":"https://example.invalid"}}}"#,
        ]
        for (client, text) in configs {
            try writeResetConfig(client.configFile, text)
            #expect(!MCPInstall.isInstalled(client: client))
            #expect(try MCPInstall.uninstall(client: client) == false)
            #expect(!DataReset.exists(client.configFile.appendingPathExtension("pigeon-bak")))
        }
        let reset = DataReset.perform(.init(), node: nil)
        #expect(reset.after != nil)
        #expect(!reset.results.contains { ($0["id"] as? String)?.hasPrefix("mcp-") == true })
        for (client, text) in configs {
            #expect(try Data(contentsOf: client.configFile) == Data(text.utf8))
        }
    }

    @Test func resetWithoutNodeRespectsCodexTableBoundaries() throws {
        let file = MCPInstall.Client.codex.configFile
        let command = "command = \"\(MCPInstall.wrapperURL.path)\""
        let header = "[mcp_servers.pigeon]\n"
        let user = "[projects.demo]\ntrust_level = \"trusted\"\n"
        try writeResetConfig(file, header + "note = '''\n\(command)\n'''\n" + user)
        #expect(try MCPInstall.uninstall(client: .codex) == false)
        try writeResetConfig(file, header + command + " # \"\"\"\n" + user)
        #expect(DataReset.perform(.init(), node: nil).after != nil)
        #expect(try String(contentsOf: file, encoding: .utf8) == user)
    }

    @Test func resetWithoutNodeOnlyDropsShellsItEmptied() throws {
        let codex = MCPInstall.Client.codex.configFile, cursor = MCPInstall.Client.cursor.configFile
        let agy = MCPInstall.Client.antigravity.configFile
        try writeResetConfig(codex, " \n")
        try writeResetConfig(cursor, #"{"mcpServers":{}}"#)
        try writeResetConfig(agy, "{}")
        try writeResetConfig(CodexHooks.hooksFile, "{}")
        #expect(DataReset.perform(.init(), node: nil).after != nil)
        #expect(try String(contentsOf: codex, encoding: .utf8) == " \n")
        #expect(try String(contentsOf: cursor, encoding: .utf8) == #"{"mcpServers":{}}"#)
        #expect(DataReset.exists(agy) && DataReset.exists(CodexHooks.hooksFile))

        let wrapper = MCPInstall.wrapperURL.path
        try writeResetConfig(codex, "[mcp_servers.\"pigeon\"]\ncommand = '\(wrapper)' # Pigeon\n")
        try writeResetConfig(cursor, #"{"mcpServers":{"pigeon":{"command":"\#(wrapper)"}}}"#)
        try writeResetConfig(agy, #"{"mcpServers":{"pigeon":{"command":"\#(wrapper)"},"other":{}}}"#)
        #expect(DataReset.perform(.init(), node: nil).after != nil)
        #expect(!DataReset.exists(codex) && !DataReset.exists(cursor))
        let servers = try #require(DataReset.readJSON(agy)?["mcpServers"] as? [String: Any])
        #expect(servers["other"] != nil && servers["pigeon"] == nil)
    }

    /// 设置 → 数据：只删 HOME 里面的；清单里该有的都有。真清理的流程在 tests/e2e/data-reset.test.mjs 里跑
    @Test func dataResetOnlyDeletesInsideHome() {
        let home = TestEnv.root
        #expect(DataReset.deletable(home) == false)
        #expect(DataReset.deletable(home.appendingPathComponent(".config/pigeon")))
        #expect(DataReset.deletable(home.appendingPathComponent(".pigeon")))
        // 默认目录换到 ~/.config/pigeon；清单里的“数据目录”指的是它
        #expect(DataReset.pigeonDir.path == home.appendingPathComponent(".config/pigeon").path)
        #expect(DataReset.deletable(home.appendingPathComponent("Library/Preferences/dev.polang.pigeon.plist")))
        #expect(DataReset.deletable(URL(fileURLWithPath: "/tmp/pigeon-x")) == false)
        #expect(DataReset.deletable(home.deletingLastPathComponent()) == false)
        #expect(DataReset.deletable(home.appendingPathComponent("../elsewhere")) == false)
        // 临时 HOME：不是用户真的主目录，系统里登记的（登录项、偏好、网页数据）不动
        #expect(DataReset.realHome == false)
        #expect(DataReset.touchesSystem == false)
    }

    @Test func dataResetInventoryListsEverything() {
        let inv = DataReset.inventory()
        let items = inv["items"] as? [[String: Any]] ?? []
        let ids = Set(items.compactMap { $0["id"] as? String })
        for id in ["data", "settings", "backups", "mcp-codex", "mcp-antigravity", "mcp-cursor", "codex-hooks",
                   "login", "prefs", "webdata", "hotkey", "images", "claude-plugin", "notify", "threads", "app"] {
            #expect(ids.contains(id), "清单里少了 \(id)")
        }
        #expect(inv["testHome"] as? Bool == true)
        let claude = items.first { $0["id"] as? String == "claude-plugin" } ?? [:]
        #expect(claude["action"] as? String == "manual")
        #expect((claude["commands"] as? [String]) == ["claude plugin uninstall pigeon@pigeon", "claude plugin marketplace remove pigeon"])
        let images = items.first { $0["id"] as? String == "images" } ?? [:]
        #expect(images["action"] as? String == "keep")
    }

    /// 自定义数据目录清理：必须带 .pigeon-data 标记，只列清单里 Pigeon 自己的文件和子目录（含 .bad-* 与锁文件），绝不把目录本身或用户的其他文件放进待删列表
    @Test func dataResetCustomDirOnlyTargetsPigeonEntries() throws {
        let fm = FileManager.default
        let home = TestEnv.root
        let custom = home.appendingPathComponent("custom-reset-\(UUID().uuidString)")
        try fm.createDirectory(at: custom.appendingPathComponent("bodies"), withIntermediateDirectories: true)
        try fm.createDirectory(at: custom.appendingPathComponent("outputs/pg-x"), withIntermediateDirectories: true)
        try fm.createDirectory(at: custom.appendingPathComponent("lofts.json.lock"), withIntermediateDirectories: true)
        try fm.createDirectory(at: custom.appendingPathComponent("running.lock"), withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: custom) }
        try Data("{\"version\":1,\"notes\":[]}".utf8).write(to: custom.appendingPathComponent("journal.json"))
        try Data("bad".utf8).write(to: custom.appendingPathComponent("journal.json.bad-1"))
        try Data("hi".utf8).write(to: custom.appendingPathComponent("bodies/b-1.md"))
        try Data("mine".utf8).write(to: custom.appendingPathComponent("my-notes.txt"))
        // 名字像临时文件，其实是用户自己的
        for name in ["journal.json.notes.tmp", ".DS_Store", "journal.json.17.tmp"] {
            try Data("x".utf8).write(to: custom.appendingPathComponent(name))
        }

        // 缺少 .pigeon-data 标记时什么都不删
        #expect(DataReset.customDataTargets(custom).isEmpty)

        // 写上 .pigeon-data 标记后只列出 Pigeon 条目（含 .bad-* 与锁文件）
        try Data("{\"version\":1}\n".utf8).write(to: custom.appendingPathComponent(".pigeon-data"))
        let targets = DataReset.customDataTargets(custom)
        let names = Set(targets.map(\.lastPathComponent))
        #expect(names.contains("journal.json"))
        #expect(names.contains("journal.json.bad-1"))
        #expect(names.contains("lofts.json.lock"))
        #expect(names.contains("running.lock"))
        #expect(names.contains(".pigeon-data"))
        #expect(names.contains("bodies"))
        #expect(names.contains("outputs"), "Pigeon 自己留的派活产出也算 Pigeon 的数据，可以清")
        #expect(!names.contains("my-notes.txt"))
        #expect(!names.contains("journal.json.notes.tmp"))
        #expect(!names.contains(".DS_Store"))
        #expect(names.contains("journal.json.17.tmp"))
        #expect(!targets.contains { $0.standardizedFileURL == custom.standardizedFileURL })
    }
}

/// 从哪里打开的：安装包里、系统临时位置、正常位置
@Test func installPlaceClassify() {
    #expect(InstallPlace.classify("/Volumes/Pigeon/Pigeon.app") == .diskImage(volume: "/Volumes/Pigeon"))
    #expect(InstallPlace.classify("/Volumes/Pigeon 1/Pigeon.app") == .diskImage(volume: "/Volumes/Pigeon 1"))
    #expect(InstallPlace.classify("/private/var/folders/x/AppTranslocation/ABC/d/Pigeon.app") == .translocated)
    #expect(InstallPlace.classify("/Applications/Pigeon.app") == .fine)
    #expect(InstallPlace.classify("/Users/me/Code/pigeon/build/Pigeon.app") == .fine)
}

/// 拷进“应用程序”时去掉隔离属性：用临时目录假装是“应用程序”
@Test func installPlaceCopyStripsQuarantine() throws {
    let fm = FileManager.default
    let base = TestEnv.temporaryDirectory.appendingPathComponent("pigeon-install-\(UUID().uuidString)")
    let src = base.appendingPathComponent("src/Pigeon.app")
    try fm.createDirectory(at: src.appendingPathComponent("Contents/MacOS"), withIntermediateDirectories: true)
    let bin = src.appendingPathComponent("Contents/MacOS/Pigeon")
    try Data("x".utf8).write(to: bin)
    let q = "0083;00000000;;TEST"
    for p in [src.path, bin.path] { _ = setxattr(p, "com.apple.quarantine", q, q.utf8.count, 0, 0) }
    defer { try? fm.removeItem(at: base) }
    #expect(getxattr(bin.path, "com.apple.quarantine", nil, 0, 0, 0) > 0, "测试没设上隔离属性")
    let dest = try InstallPlace.copyIn(src, to: base.appendingPathComponent("Applications"))
    #expect(fm.fileExists(atPath: dest.appendingPathComponent("Contents/MacOS/Pigeon").path))
    for p in [dest.path, dest.appendingPathComponent("Contents/MacOS/Pigeon").path] {
        #expect(getxattr(p, "com.apple.quarantine", nil, 0, 0, 0) < 0, "\(p) 还带着隔离属性")
    }
}

/// /Volumes 下面不是挂着的磁盘映像（外接盘）就不算临时位置；系统临时位置总算
@Test func transientOnlyForDiskImages() {
    #expect(MCPInstall.isTransient(URL(fileURLWithPath: "/Volumes/没挂这个盘-\(UUID().uuidString)/Pigeon.app")) == false)
    #expect(MCPInstall.isTransient(URL(fileURLWithPath: "/private/var/folders/x/AppTranslocation/ABC/d/Pigeon.app")))
    #expect(MCPInstall.isTransient(URL(fileURLWithPath: "/Applications/Pigeon.app")) == false)
}

/// 拷到临时名：失败时不留半个
@Test func installPlaceCopyToStagingName() throws {
    let fm = FileManager.default
    let base = TestEnv.temporaryDirectory.appendingPathComponent("pigeon-stage-\(UUID().uuidString)")
    defer { try? fm.removeItem(at: base) }
    let src = base.appendingPathComponent("src/Pigeon.app")
    try fm.createDirectory(at: src, withIntermediateDirectories: true)
    let out = try InstallPlace.copyIn(src, to: base.appendingPathComponent("Apps"), name: ".Pigeon-installing.app")
    #expect(out.lastPathComponent == ".Pigeon-installing.app")
    #expect(throws: (any Error).self) { try InstallPlace.copyIn(base.appendingPathComponent("不存在.app"), to: base.appendingPathComponent("Apps"), name: ".x.app") }
    #expect(!fm.fileExists(atPath: base.appendingPathComponent("Apps/.x.app").path))
}
