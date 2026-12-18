import Foundation
import PigeonNotch

/// 把统一的 Pigeon MCP 服务（`~/.config/pigeon/pigeon-mcp`）一键写进 Codex / Antigravity / Cursor 的配置里，或者安全移除。
/// 注意：所有路径都用计算属性读 `Paths.*`，不在静态初始化期提前求值，方便测试用临时 `HOME`。
enum MCPInstall {
    enum Client: String, CaseIterable, Sendable {
        case codex
        case antigravity
        case cursor

        var configFile: URL {
            switch self {
            case .codex: Paths.codexHome.appendingPathComponent("config.toml")
            case .antigravity: Paths.home.appendingPathComponent(".gemini/config/mcp_config.json")
            case .cursor: Paths.home.appendingPathComponent(".cursor/mcp.json")
            }
        }

        var displayName: String {
            switch self {
            case .codex: "Codex"
            case .antigravity: "Antigravity"
            case .cursor: "Cursor"
            }
        }
    }

    enum Failure: Error {
        case io(String)
    }

    static var wrapperURL: URL {
        Paths.entryDir.appendingPathComponent("pigeon-mcp")
    }

    static func scriptURL(scriptsDir: URL?) -> URL? {
        guard let dir = scriptsDir ?? PluginScripts.locate() else { return nil }
        let file = dir.appendingPathComponent("mcp.mjs")
        return FileManager.default.fileExists(atPath: file.path) ? file : nil
    }

    static let installedScript = URL(fileURLWithPath: "/Applications/Pigeon.app/Contents/Resources/plugin/scripts/mcp.mjs")

    /// 临时位置：从 dmg 里直接打开（/Volumes/…），或者没拖进“应用程序”就打开、被系统挪到随机目录（AppTranslocation）。
    /// 应用一关这些路径就没了，入口脚本不能指向这里
    static func isTransient(_ url: URL) -> Bool {
        let p = url.resolvingSymlinksInPath().path
        if p.contains("/AppTranslocation/") { return true }
        // /Volumes 下面的不一定是安装包：放在外接盘上的应用是长期的，只有挂着的磁盘映像才算临时
        guard p.hasPrefix("/Volumes/") else { return false }
        return diskImageMounts().contains { p == $0 || p.hasPrefix($0 + "/") }
    }

    /// 现在挂着的磁盘映像（dmg）的挂载点，读 hdiutil info
    static func diskImageMounts() -> [String] {
        let r = Runner.run(executable: "/usr/bin/hdiutil", arguments: ["info", "-plist"], stdin: nil,
                           environment: ProcessInfo.processInfo.environment, timeout: 10)
        guard r.status == 0,
              let root = try? PropertyListSerialization.propertyList(from: r.stdout, format: nil) as? [String: Any],
              let images = root["images"] as? [[String: Any]] else { return [] }
        return images.flatMap { ($0["system-entities"] as? [[String: Any]] ?? []).compactMap { $0["mount-point"] as? String } }
    }

    /// 入口脚本该指向哪份 mcp.mjs：当前这份在临时位置时，改用装在“应用程序”里的那份（有的话）
    static func stableScript(scriptsDir: URL?) -> (url: URL, transient: Bool)? {
        guard let script = scriptURL(scriptsDir: scriptsDir) else { return nil }
        guard isTransient(script) else { return (script, false) }
        if FileManager.default.fileExists(atPath: installedScript.path) { return (installedScript, false) }
        return (script, true)
    }

    /// 启动时把已有的入口脚本指到这份应用（应用挪过位置也跟着走）。在临时位置打开的不改，免得指向关掉就消失的路径
    static func refreshWrapperIfPresent(scriptsDir: URL?) {
        let fm = FileManager.default
        guard fm.fileExists(atPath: wrapperURL.path),
              let nodePath = Detector.which("node"),
              let script = stableScript(scriptsDir: scriptsDir), !script.transient else { return }
        try? writeWrapper(nodePath: nodePath, scriptPath: script.url.path)
    }

    /// 添加 agent 前先写好入口脚本。写不了时回一句给人看的原因
    static func prepareWrapper(scriptsDir: URL?) -> String? {
        guard let nodePath = Detector.which("node"), !nodePath.isEmpty else { return tr("mcp.err.noNode") }
        guard let script = stableScript(scriptsDir: scriptsDir) else { return tr("mcp.err.noScript") }
        if script.transient { return tr("mcp.err.transientAdd") }
        do { try writeWrapper(nodePath: nodePath, scriptPath: script.url.path) } catch {
            return switch error { case let .io(m): m }
        }
        return nil
    }

    static func statusObject(scriptsDir: URL?) -> [String: Any] {
        let nodePath = Detector.which("node") ?? ""
        let script = scriptURL(scriptsDir: scriptsDir)?.path ?? ""
        var clients: [String: Any] = [:]
        for c in Client.allCases {
            let file = c.configFile
            let installed = isInstalled(client: c)
            let detail = installed
                ? tr("mcp.status.on", ["path": file.path])
                : tr("mcp.status.off", ["path": file.path])
            clients[c.rawValue] = [
                "installed": installed,
                "configPath": file.path,
                "detail": detail,
            ]
        }
        return [
            "wrapper": wrapperURL.path,
            "script": script,
            "nodeOk": !nodePath.isEmpty,
            "clients": clients,
        ]
    }

    static func body(scriptsDir: URL?) -> Data {
        Hub.jsonData(statusObject(scriptsDir: scriptsDir))
    }

    static func setEnabled(clientName: String, enable: Bool, scriptsDir: URL?) -> (status: Int, body: Data) {
        guard let client = Client(rawValue: clientName.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()) else {
            return (400, Hub.jsonData(["error": "client 只能是 codex、antigravity、cursor"]))
        }
        do {
            if enable {
                try install(client: client, scriptsDir: scriptsDir)
            } else {
                try uninstall(client: client)
            }
        } catch {
            let message = switch error { case let .io(m): m }
            return (400, Hub.jsonData(["error": message]))
        }
        return (200, body(scriptsDir: scriptsDir))
    }

    static func isInstalled(client: Client) -> Bool {
        let file = client.configFile
        guard let data = try? Data(contentsOf: file) else { return false }
        switch client {
        case .codex:
            let text = String(decoding: data, as: UTF8.self)
            return isCodexInstalled(text)
        case .antigravity, .cursor:
            guard let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let servers = root["mcpServers"] as? [String: Any] else { return false }
            return ownsJSONEntry(servers)
        }
    }

    static func install(client: Client, scriptsDir: URL?) throws(Failure) {
        guard let nodePath = Detector.which("node"), !nodePath.isEmpty else {
            throw .io(tr("mcp.err.noNode"))
        }
        guard let script = stableScript(scriptsDir: scriptsDir) else {
            throw .io(tr("mcp.err.noScript"))
        }
        if script.transient {
            throw .io(tr("mcp.err.transientOn"))
        }
        try writeWrapper(nodePath: nodePath, scriptPath: script.url.path)
        let wp = wrapperURL.path
        switch client {
        case .codex:
            try installCodex(wrapperPath: wp)
        case .antigravity, .cursor:
            try installJSON(client: client, wrapperPath: wp)
        }
    }

    /// 用即将改写的内容重新核对入口。只有实际移除过，重置时才能继续清理空文件。
    @discardableResult
    static func uninstall(client: Client) throws(Failure) -> Bool {
        switch client {
        case .codex:
            try uninstallCodex()
        case .antigravity, .cursor:
            try uninstallJSON(client: client)
        }
    }

    // MARK: Wrapper Script

    private static func shSingleQuote(_ s: String) -> String {
        "'" + s.replacingOccurrences(of: "'", with: "'\\''") + "'"
    }

    static func writeWrapper(nodePath: String, scriptPath: String) throws(Failure) {
        let nodeDir = URL(fileURLWithPath: nodePath).deletingLastPathComponent().path
        let content = """
        #!/bin/sh
        # Pigeon MCP 入口：由 Pigeon 应用自动维护，移动应用位置后会自动更新路径。
        export PATH=\(shSingleQuote(nodeDir))':/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin':"${PATH:-}"
        NODE=\(shSingleQuote(nodePath))
        [ -x "$NODE" ] || NODE="$(command -v node 2>/dev/null || true)"
        SCRIPT=\(shSingleQuote(scriptPath))
        [ -f "$SCRIPT" ] || SCRIPT="/Applications/Pigeon.app/Contents/Resources/plugin/scripts/mcp.mjs"
        exec "$NODE" "$SCRIPT" "$@"

        """
        do {
            try FileManager.default.createDirectory(at: wrapperURL.deletingLastPathComponent(), withIntermediateDirectories: true)
            try Data(content.utf8).write(to: wrapperURL, options: .atomic)
            try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: wrapperURL.path)
        } catch {
            throw .io(tr("common.writeFailed", ["path": wrapperURL.path, "error": error.localizedDescription]))
        }
    }

    // MARK: Codex (TOML)
    // 不引 TOML 库，只认表头和键名：表头可以带空格、引号键、行尾注释，多行字符串里的内容不当表头。
    // Pigeon 只管 [mcp_servers.pigeon] 这一张表（和它的子表）。别的写法（[mcp_servers] 下的 pigeon = {…}、
    // 点号键 mcp_servers.pigeon.command = …）认得出来但不动，让用户手动改，免得改坏。

    /// 从 s 开头读一串点号连起来的键名（a."b".'c'），读完停在键名后第一个不是点的字符上。读不出来返回 nil
    private static func readDottedKeys(_ s: inout Substring) -> [String]? {
        func skipWS() { while let c = s.first, c == " " || c == "\t" { s = s.dropFirst() } }
        var keys: [String] = []
        while true {
            skipWS()
            guard let c = s.first else { return nil }
            if c == "\"" || c == "'" {
                s = s.dropFirst()
                var key = ""
                var closed = false
                while let ch = s.first {
                    s = s.dropFirst()
                    if ch == c { closed = true; break }
                    if c == "\"" && ch == "\\" {
                        guard let n = s.first else { return nil }
                        s = s.dropFirst()
                        key.append(n)
                        continue
                    }
                    key.append(ch)
                }
                guard closed else { return nil }
                keys.append(key)
            } else {
                var key = ""
                while let ch = s.first, ch.isASCII, ch.isLetter || ch.isNumber || ch == "_" || ch == "-" {
                    key.append(ch)
                    s = s.dropFirst()
                }
                guard !key.isEmpty else { return nil }
                keys.append(key)
            }
            skipWS()
            guard s.first == "." else { return keys }
            s = s.dropFirst()
        }
    }

    /// 这一行是表头（[a.b] 或 [[a.b]]）就返回各段键名，不是返回 nil
    static func tomlHeaderKeys(_ line: String) -> [String]? {
        var s = Substring(line.trimmingCharacters(in: .whitespaces))
        guard s.hasPrefix("[") else { return nil }
        let double = s.hasPrefix("[[")
        s = s.dropFirst(double ? 2 : 1)
        guard let keys = readDottedKeys(&s), s.first == "]" else { return nil }
        s = s.dropFirst()
        if double {
            guard s.first == "]" else { return nil }
            s = s.dropFirst()
        }
        let rest = s.trimmingCharacters(in: .whitespaces)
        return rest.isEmpty || rest.hasPrefix("#") ? keys : nil
    }

    private static func tomlAssignment(_ line: String) -> (keys: [String], value: String)? {
        var s = Substring(line.trimmingCharacters(in: .whitespaces))
        guard let keys = readDottedKeys(&s), s.first == "=" else { return nil }
        return (keys, s.dropFirst().trimmingCharacters(in: .whitespaces))
    }

    private struct TomlLine {
        let text: String
        let header: [String]?
        let table: [String]
        let inString: Bool
    }

    /// 注释或普通字符串中的三个引号不能遮住下一张表，否则移除时会把它一起删掉。
    private static func multilineEnd(_ line: String, previous: String?) -> String? {
        guard line.contains("\"\"\"") || line.contains("'''") else { return previous }
        var rest = line[...], end = previous
        while let ch = rest.first {
            if let delimiter = end {
                if rest.hasPrefix(delimiter) {
                    rest = rest.dropFirst(delimiter.count)
                    end = nil
                } else {
                    rest = rest.dropFirst(ch == "\\" && delimiter.first == "\"" ? 2 : 1)
                }
            } else if ch == "#" {
                break
            } else if ch == "\"" || ch == "'" {
                let triple = String(repeating: ch, count: 3)
                let delimiter = rest.hasPrefix(triple) ? triple : String(ch)
                end = delimiter
                rest = rest.dropFirst(delimiter.count)
            } else {
                rest = rest.dropFirst()
            }
        }
        return end?.count == 3 ? end : nil
    }

    /// 逐行扫一遍：是不是表头、属于哪张表。多行字符串（三个引号）里的行不当表头
    private static func codexLines(_ content: String) -> [TomlLine] {
        var out: [TomlLine] = []
        var table: [String] = []
        var multiline: String?
        for raw in content.split(separator: "\n", omittingEmptySubsequences: false).map(String.init) {
            let wasInString = multiline != nil
            multiline = multilineEnd(raw, previous: multiline)
            let header = wasInString ? nil : tomlHeaderKeys(raw)
            if let header { table = header }
            out.append(TomlLine(text: raw, header: header, table: table, inString: wasInString))
        }
        return out
    }

    private static func isPigeonTable(_ keys: [String]) -> Bool {
        keys.count >= 2 && keys[0] == "mcp_servers" && keys[1] == "pigeon"
    }

    /// tables：[mcp_servers.pigeon] 这张表出现几次；other：有没有用别的写法写 pigeon
    static func scanCodex(_ content: String) -> (tables: Int, other: Bool, command: String?) {
        var tables = 0, other = false
        var command: String?
        for l in codexLines(content) where !l.inString {
            if let h = l.header {
                if h == ["mcp_servers", "pigeon"] {
                    tables += 1
                    if tables > 1 || l.text.trimmingCharacters(in: .whitespaces).hasPrefix("[[") { other = true }
                }
                continue
            }
            guard let a = tomlAssignment(l.text) else { continue }
            if l.table == ["mcp_servers", "pigeon"], a.keys == ["command"] {
                if command != nil { other = true }
                command = a.value
            } else if !isPigeonTable(l.table), isPigeonTable(l.table + a.keys) { other = true }
        }
        return (tables, other, command)
    }

    /// 只认当前入口的完整路径，允许引号后的注释。子表、参数或注释里的路径都不算。
    private static func ownsCodexCommand(_ value: String?) -> Bool {
        guard let value else { return false }
        let path = wrapperURL.path
        for literal in ["\"\(tomlEscape(path))\"", "'\(path)'"] where value.hasPrefix(literal) {
            let rest = value.dropFirst(literal.count).trimmingCharacters(in: .whitespaces)
            return rest.isEmpty || rest.hasPrefix("#")
        }
        return false
    }

    static func isCodexInstalled(_ content: String) -> Bool {
        let s = scanCodex(content)
        // 其他写法仍交给卸载流程报错，避免删掉它可能引用的入口脚本。
        return s.other || ownsCodexCommand(s.command)
    }

    static func stripCodexSection(_ content: String) -> String {
        var out: [String] = []
        var skipping = false
        for l in codexLines(content) {
            if let h = l.header {
                skipping = isPigeonTable(h)
                if skipping { continue }
            }
            if !skipping { out.append(l.text) }
        }
        while out.last?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == true {
            out.removeLast()
        }
        if out.isEmpty { return "" }
        return out.joined(separator: "\n") + "\n"
    }

    private static func otherFormError(_ file: URL) -> Failure {
        .io(tr("mcp.err.tomlOther", ["path": file.path]))
    }

    private static func tomlEscape(_ s: String) -> String {
        s.replacingOccurrences(of: "\\", with: "\\\\")
            .replacingOccurrences(of: "\"", with: "\\\"")
    }

    private static func installCodex(wrapperPath: String) throws(Failure) {
        let file = Client.codex.configFile
        var old = ""
        if FileManager.default.fileExists(atPath: file.path) {
            do {
                old = try String(contentsOf: file, encoding: .utf8)
            } catch {
                throw .io(tr("common.readFailed", ["path": file.path, "error": error.localizedDescription]))
            }
        }
        if scanCodex(old).other { throw otherFormError(file) }
        var next = stripCodexSection(old)
        if !next.isEmpty { next += "\n" }
        next += """
        [mcp_servers.pigeon]
        command = "\(tomlEscape(wrapperPath))"
        args = ["--client", "codex"]

        """
        let after = scanCodex(next)
        guard after.tables == 1, !after.other else {
            throw .io(tr("mcp.err.tomlCheck", ["path": file.path, "n": after.tables]))
        }
        try safeWrite(Data(next.utf8), to: file)
    }

    private static func uninstallCodex() throws(Failure) -> Bool {
        let file = Client.codex.configFile
        guard FileManager.default.fileExists(atPath: file.path) else { return false }
        let old: String
        do {
            old = try String(contentsOf: file, encoding: .utf8)
        } catch {
            throw .io(tr("common.readFailed", ["path": file.path, "error": error.localizedDescription]))
        }
        let scan = scanCodex(old)
        if scan.other { throw otherFormError(file) }
        guard ownsCodexCommand(scan.command) else { return false }
        try safeWrite(Data(stripCodexSection(old).utf8), to: file)
        return true
    }

    // MARK: 写配置文件
    // 是链接就写到它指向的文件，链接本身留着；写之前把原文件存一份 <文件名>.pigeon-bak（只留最近一份）；
    // 原文件的权限照旧（Codex 的 config.toml 是 0600，原子写会换成默认的 0644）
    static func safeWrite(_ data: Data, to file: URL) throws(Failure) {
        let fm = FileManager.default
        let target = file.resolvingSymlinksInPath()
        do {
            try fm.createDirectory(at: target.deletingLastPathComponent(), withIntermediateDirectories: true)
            var perms: NSNumber?
            if fm.fileExists(atPath: target.path) {
                perms = (try? fm.attributesOfItem(atPath: target.path))?[.posixPermissions] as? NSNumber
                let bak = target.deletingLastPathComponent().appendingPathComponent(target.lastPathComponent + ".pigeon-bak")
                try? fm.removeItem(at: bak)
                try fm.copyItem(at: target, to: bak)
            }
            try data.write(to: target, options: .atomic)
            if let perms { try fm.setAttributes([.posixPermissions: perms], ofItemAtPath: target.path) }
        } catch {
            throw .io(tr("common.writeFailed", ["path": file.path, "error": error.localizedDescription]))
        }
    }

    // MARK: Antigravity / Cursor (JSON)

    private static func readJSONConfig(at file: URL) throws(Failure) -> [String: Any] {
        guard FileManager.default.fileExists(atPath: file.path) else { return [:] }
        let data: Data
        do {
            data = try Data(contentsOf: file)
        } catch {
            throw .io(tr("common.readFailed", ["path": file.path, "error": error.localizedDescription]))
        }
        let trimmed = String(decoding: data, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { return [:] }
        guard let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw .io(tr("mcp.err.notJson", ["path": file.path]))
        }
        return obj
    }

    /// JSON 是整份重写的：内容都在，但键会按字母排、缩进会变（写之前备份过一份）
    private static func writeJSONConfig(_ root: [String: Any], to file: URL) throws(Failure) {
        let data: Data
        do {
            data = try JSONSerialization.data(withJSONObject: root, options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes])
        } catch {
            throw .io(tr("common.writeFailed", ["path": file.path, "error": error.localizedDescription]))
        }
        try safeWrite(data, to: file)
    }

    private static func installJSON(client: Client, wrapperPath: String) throws(Failure) {
        let file = client.configFile
        var root = try readJSONConfig(at: file)
        var servers: [String: Any] = [:]
        if let existing = root["mcpServers"] {
            guard let dict = existing as? [String: Any] else {
                throw .io(tr("mcp.err.serversNotObject", ["path": file.path]))
            }
            servers = dict
        }
        servers["pigeon"] = [
            "command": wrapperPath,
            "args": ["--client", client.rawValue],
        ]
        root["mcpServers"] = servers
        try writeJSONConfig(root, to: file)
    }

    private static func ownsJSONEntry(_ servers: [String: Any]) -> Bool {
        (servers["pigeon"] as? [String: Any])?["command"] as? String == wrapperURL.path
    }

    private static func uninstallJSON(client: Client) throws(Failure) -> Bool {
        let file = client.configFile
        var root = try readJSONConfig(at: file)
        guard let existing = root["mcpServers"] else { return false }
        guard var servers = existing as? [String: Any] else {
            throw .io(tr("mcp.err.serversNotObject", ["path": file.path]))
        }
        guard ownsJSONEntry(servers) else { return false }
        servers.removeValue(forKey: "pigeon")
        root["mcpServers"] = servers
        try writeJSONConfig(root, to: file)
        return true
    }
}
