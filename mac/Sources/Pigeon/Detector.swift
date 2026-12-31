import AppKit
import PigeonNotch
import Darwin

struct AgentStatus: Codable, Equatable, Sendable {
    var installed: Bool
    var running: Bool
    var detail: String
}

struct Agents: Codable, Equatable, Sendable {
    var claude: AgentStatus
    var codex: AgentStatus
    var cursor: AgentStatus
    var deepseek: AgentStatus
    var antigravity: AgentStatus
    var minimax: AgentStatus

    /// 只供本机路由和刘海用。/api/detect 保留应用状态，网页从 /api/agents 读插件的 acp 字段。
    var acpAvailable: Set<String> = []
    private enum CodingKeys: String, CodingKey {
        case claude, codex, cursor, deepseek, antigravity, minimax
    }
}

/// 与插件 acp-agents.mjs 的固定名单一致。原生只检查文件，命令参数和握手由插件负责。
enum ACPAgent: String, CaseIterable, Sendable {
    case cursor, gemini, copilot, opencode, cline, qwen, kilo
    case kimi, qoder, codebuddy, goose, vibe

    var executable: String {
        switch self {
        case .cursor: "cursor-agent"
        case .qoder: "qodercli"
        case .vibe: "vibe-acp"
        default: rawValue
        }
    }
    /// 只能接活，不能当指挥
    static let receiveOnly: Set<String> = ["opencode", "goose", "vibe"]

    func available(env: [String: String] = ProcessInfo.processInfo.environment, settings: [String: Any]? = nil) -> Bool {
        let home = env["HOME"] ?? Paths.home.path
        var dirs = env["PIGEON_BIN_DIRS"]?.split(separator: ":").map(String.init)
            ?? ["\(home)/.local/bin", "/opt/homebrew/bin", "/usr/local/bin", "\(home)/.opencode/bin"]
        if env["PIGEON_BIN_DIRS"] == nil && ![.cursor, .gemini, .copilot, .opencode].contains(self) {
            if self == .kilo { dirs.append("\(home)/.kilo/bin") }
            if self == .qwen, let root = env["QWEN_INSTALL_ROOT"], root.hasPrefix("/") { dirs.append("\(root)/bin") }
            dirs += ["\(home)/.npm-global/bin", "\(home)/.volta/bin", "\(home)/.bun/bin", "/usr/bin"]
            for (manager, suffix) in [(".nvm/versions/node", "bin"), (".local/share/fnm/node-versions", "installation/bin")] {
                let root = "\(home)/\(manager)"
                let versions = (try? FileManager.default.contentsOfDirectory(atPath: root)) ?? []
                dirs += versions.filter { $0.range(of: #"^v\d+\.\d+\.\d+$"#, options: .regularExpression) != nil }
                    .map { "\(root)/\($0)/\(suffix)" }
            }
        }
        let legacyAvailable = dirs.contains { dir in
            guard let target = Self.executableTarget(executable, in: dir) else { return false }
            return self != .cursor || target.lastPathComponent == executable
        }
        guard self == .cursor else { return legacyAvailable }
        let agents = (settings ?? Settings.object())["agents"] as? [String: Any]
        let cursor = agents?["cursor"] as? [String: Any]
        let added = cursor?["added"] as? [String: Any]
        let places = added?["places"] as? [String]
        guard places?.contains("acp") == true, added?["acpProvider"] as? String == "grok-build" else { return legacyAvailable }
        guard !legacyAvailable else { return false }
        let grokHome = env["GROK_HOME"].flatMap { $0.hasPrefix("/") ? $0 : nil } ?? "\(home)/.grok"
        let downloads = URL(fileURLWithPath: grokHome).appendingPathComponent("downloads").resolvingSymlinksInPath().path
        let grokDirs = env["PIGEON_BIN_DIRS"] == nil ? dirs + ["\(grokHome)/bin"] : dirs
        let targets = grokDirs.compactMap { Self.executableTarget("grok", in: $0) }.filter { target in
            target.deletingLastPathComponent().path == downloads && target.lastPathComponent.range(
                of: #"^agent-host-2\.\d+\.\d+-(macos|linux)-(aarch64|x86_64)$"#, options: .regularExpression) != nil
        }
        return Set(targets.map(\.path)).count == 1
    }

    private static func executableTarget(_ name: String, in dir: String) -> URL? {
        guard dir.hasPrefix("/") else { return nil }
        let file = URL(fileURLWithPath: dir, isDirectory: true).appendingPathComponent(name).standardizedFileURL
        let target = file.resolvingSymlinksInPath()
        guard FileManager.default.isExecutableFile(atPath: file.path),
              (try? target.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true else { return nil }
        return target
    }
}

enum Detector {
    static let codexBundleID = "com.openai.codex"
    static let cursorBundleID = "com.todesktop.230313mzl4w4u92"
    static let cursorNightlyBundleID = "co.anysphere.cursor.nightly"
    static let claudeBundleID = "com.anthropic.claudefordesktop"
    static let deepseekBundleID = "com.deepseek.dsh"
    static let antigravityBundleID = "com.google.antigravity"
    static let hookWindow: TimeInterval = 10 * 60

    @MainActor
    static func runningBundleIDs() -> Set<String> {
        Set(NSWorkspace.shared.runningApplications.compactMap(\.bundleIdentifier))
    }

    static func detect(runningIDs: Set<String>, lastHookAt: Date?, now: Date = Date()) -> Agents {
        let acpAvailable = Set(ACPAgent.allCases.filter { $0.available() }.map(\.rawValue))
        return Agents(
            claude: detectClaude(runningIDs: runningIDs, lastHookAt: lastHookAt, now: now),
            codex: detectCodex(runningIDs: runningIDs),
            cursor: detectCursor(runningIDs: runningIDs, acpAvailable: acpAvailable.contains(ACPAgent.cursor.rawValue)),
            deepseek: detectDeepSeek(runningIDs: runningIDs),
            antigravity: detectAntigravity(runningIDs: runningIDs),
            minimax: detectMiniMax(),
            acpAvailable: acpAvailable
        )
    }

    private static func detectClaude(runningIDs: Set<String>, lastHookAt: Date?, now: Date) -> AgentStatus {
        let cli = which("claude") != nil
        let app = appExists("Claude.app")
        let hookRecent = lastHookAt.map { now.timeIntervalSince($0) <= hookWindow } ?? false
        let appRunning = runningIDs.contains(claudeBundleID)
        let running = hookRecent || appRunning
        let detail: String
        switch (hookRecent, appRunning) {
        case (true, true): detail = tr("detect.claude.hookAndApp")
        case (true, false): detail = tr("detect.claude.hook")
        case (false, true): detail = tr("detect.claude.app")
        default:
            if cli || app {
                detail = lastHookAt == nil ? tr("detect.claude.noHookYet") : tr("detect.claude.quiet")
            } else {
                detail = tr("detect.claude.none")
            }
        }
        return AgentStatus(installed: cli || app || running, running: running, detail: detail)
    }

    private static var currentHomePath: String {
        if let h = ProcessInfo.processInfo.environment["HOME"], !h.isEmpty { return h }
        return FileManager.default.homeDirectoryForCurrentUser.path
    }

    private static func detectCodex(runningIDs: Set<String>) -> AgentStatus {
        let cli = which("codex") != nil
        let framework = exists("/Applications/ChatGPT.app/Contents/Frameworks/Codex Framework.framework")
            || exists("\(currentHomePath)/Applications/ChatGPT.app/Contents/Frameworks/Codex Framework.framework")
        let codexApp = appExists("Codex.app")
        let appRunning = runningIDs.contains(codexBundleID)
        let cliRunning = !appRunning && processRunning(named: "codex")
        let running = appRunning || cliRunning
        let detail: String
        if appRunning {
            detail = framework ? tr("detect.codex.chatgpt") : tr("detect.codex.app")
        } else if cliRunning {
            detail = tr("detect.codex.cliRunning")
        } else if framework {
            detail = tr("detect.codex.chatgptClosed")
        } else if codexApp {
            detail = tr("detect.codex.appClosed")
        } else if cli {
            detail = tr("detect.codex.cliIdle")
        } else {
            detail = tr("detect.codex.none")
        }
        return AgentStatus(installed: cli || framework || codexApp || running, running: running, detail: detail)
    }

    static func detectCursor(runningIDs: Set<String>, acpAvailable: Bool,
                             appDirs: [String] = ["/Applications", "\(currentHomePath)/Applications"]) -> AgentStatus {
        let legacyApps = ["Cursor.app", "Cursor Nightly.app"]
        func appPaths(_ name: String) -> [String] { appDirs.map { "\($0)/\(name)" } }
        func installedApp(_ name: String) -> Bool { appPaths(name).contains(where: exists) }
        let grok = installedApp("Grok Build.app") || installedApp("Grok Build Nightly.app")
            || legacyApps.contains { app in
                appPaths(app).contains { appPath in
                    let launcher = URL(fileURLWithPath: appPath).appendingPathComponent("Contents/Resources/app/bin/grok-build")
                    return FileManager.default.isExecutableFile(atPath: launcher.path)
                        && (try? launcher.resolvingSymlinksInPath().resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true
                }
            }
        let running = runningIDs.contains(cursorBundleID) || runningIDs.contains(cursorNightlyBundleID)
        let installed = running || grok || legacyApps.contains(where: installedApp) || acpAvailable || which("cursor") != nil
        let name = grok ? "Grok Build" : "Cursor"
        let detail = running ? tr("detect.running", ["name": name]) : (installed ? tr("detect.installedClosed") : tr("detect.notFound", ["name": name]))
        return AgentStatus(installed: installed, running: running, detail: detail)
    }

    private static func detectDeepSeek(runningIDs: Set<String>) -> AgentStatus {
        let app = appExists("DeepSeek Harness.app")
        let cli = which("dsh") != nil
        let running = runningIDs.contains(deepseekBundleID)
        let detail: String
        if running {
            detail = tr("detect.running", ["name": "DeepSeek Harness"])
        } else if cli {
            detail = app ? tr("detect.dsh.cli") : tr("detect.dsh.cliInstalled")
        } else if app {
            detail = tr("detect.installedClosed")
        } else {
            detail = tr("detect.notFound", ["name": "DeepSeek Harness"])
        }
        return AgentStatus(installed: app || cli || running, running: running, detail: detail)
    }

    private static func detectAntigravity(runningIDs: Set<String>) -> AgentStatus {
        let app = appExists("Antigravity.app")
        let agy = which("agy") != nil
        let running = runningIDs.contains(antigravityBundleID)
        let detail: String
        if running && agy {
            detail = tr("detect.agy.runningCli")
        } else if running {
            detail = tr("detect.running", ["name": "Antigravity"])
        } else if agy {
            detail = tr("detect.agy.cli")
        } else if app {
            detail = tr("detect.agy.closed")
        } else {
            detail = tr("detect.agy.none")
        }
        return AgentStatus(installed: app || agy || running, running: running, detail: detail)
    }

    /// 单次文本任务只需要命令可执行，不启动 mmx，也不查询登录状态。
    private static func detectMiniMax() -> AgentStatus {
        // 和插件 minimax.mjs 的 mmxBin 一致，避免识别出派活时找不到的命令。
        let env = ProcessInfo.processInfo.environment
        let dirs = env["PIGEON_BIN_DIRS"]?.split(separator: ":").map(String.init)
            ?? ["\(currentHomePath)/.local/bin", "/opt/homebrew/bin", "/usr/local/bin"]
        let candidates = env["PIGEON_MMX_BIN"].map { [$0] } ?? dirs.map { $0 + "/mmx" }
        let installed = candidates.contains { path in
            path.hasPrefix("/") && FileManager.default.isExecutableFile(atPath: path)
                && (try? URL(fileURLWithPath: path).resolvingSymlinksInPath().resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true
        }
        let detail = installed ? tr("agents.pick.detected") + " mmx" : tr("agents.minimax.missing")
        return AgentStatus(installed: installed, running: false, detail: detail)
    }

    private static func exists(_ path: String) -> Bool {
        FileManager.default.fileExists(atPath: path)
    }

    private static func appExists(_ name: String) -> Bool {
        exists("/Applications/\(name)") || exists("\(currentHomePath)/Applications/\(name)")
    }

    /// GUI 应用拿到的 PATH 很短，这里补上常见安装位置和版本管理器（nvm / fnm / mise / asdf / nodenv）；不启动 login shell。
    static func extraBinDirs(home: String) -> [String] {
        var dirs = [
            "/usr/local/bin", "/opt/homebrew/bin",
            "\(home)/.local/bin", "\(home)/.npm-global/bin",
            "\(home)/.claude/local", "\(home)/.bun/bin", "\(home)/.volta/bin", "\(home)/bin",
            "\(home)/.asdf/shims", "\(home)/.local/share/mise/shims", "\(home)/.nodenv/shims",
            "\(home)/.fnm/current/bin", "\(home)/Library/Application Support/fnm/current/bin",
        ]
        dirs += nvmBinDirs(home: home)
        dirs += fnmBinDirs(base: "\(home)/.local/share/fnm/node-versions")
        dirs += fnmBinDirs(base: "\(home)/Library/Application Support/fnm/node-versions")
        return dirs
    }

    private static func nvmBinDirs(home: String) -> [String] {
        let versionsDir = "\(home)/.nvm/versions/node"
        guard let names = try? FileManager.default.contentsOfDirectory(atPath: versionsDir) else { return [] }
        let sorted = names.filter { $0.hasPrefix("v") }.sorted { compareSemver($0, $1) == .orderedDescending }
        var out: [String] = []
        if let alias = (try? String(contentsOfFile: "\(home)/.nvm/alias/default", encoding: .utf8))?
            .trimmingCharacters(in: .whitespacesAndNewlines), !alias.isEmpty {
            let norm = alias.hasPrefix("v") ? alias : "v\(alias)"
            if let hit = sorted.first(where: { $0 == norm || $0.hasPrefix(norm + ".") }) {
                out.append("\(versionsDir)/\(hit)/bin")
            }
        }
        for v in sorted {
            let bin = "\(versionsDir)/\(v)/bin"
            if !out.contains(bin) { out.append(bin) }
        }
        return out
    }

    private static func fnmBinDirs(base: String) -> [String] {
        guard let names = try? FileManager.default.contentsOfDirectory(atPath: base) else { return [] }
        return names.sorted { compareSemver($0, $1) == .orderedDescending }
            .map { "\(base)/\($0)/installation/bin" }
    }

    private static func compareSemver(_ a: String, _ b: String) -> ComparisonResult {
        func parts(_ s: String) -> [Int] {
            s.drop(while: { $0 == "v" || $0 == "V" }).split(separator: ".").map { Int($0) ?? 0 }
        }
        let pa = parts(a), pb = parts(b)
        for i in 0..<max(pa.count, pb.count) {
            let va = i < pa.count ? pa[i] : 0, vb = i < pb.count ? pb[i] : 0
            if va != vb { return va < vb ? .orderedAscending : .orderedDescending }
        }
        return .orderedSame
    }

    static func which(_ name: String) -> String? {
        let home = currentHomePath
        var dirs = (ProcessInfo.processInfo.environment["PATH"] ?? "")
            .split(separator: ":").map(String.init)
        dirs += extraBinDirs(home: home)
        var seen = Set<String>()
        for dir in dirs where !dir.isEmpty && seen.insert(dir).inserted {
            let path = (dir as NSString).appendingPathComponent(name)
            if FileManager.default.isExecutableFile(atPath: path) { return path }
        }
        return nil
    }

    private static let nodeCacheLock = NSLock()
    nonisolated(unsafe) private static var nodeCache: [String: (version: String, zstd: Bool)] = [:]

    static func parseNodeZstdSupport(_ version: String) -> Bool {
        let clean = version.trimmingCharacters(in: .whitespacesAndNewlines)
        let parts = (clean.hasPrefix("v") ? String(clean.dropFirst()) : clean).split(separator: ".").map { Int($0) ?? 0 }
        let major = parts.count > 0 ? parts[0] : 0
        let minor = parts.count > 1 ? parts[1] : 0
        return major > 22 || (major == 22 && minor >= 15)
    }

    static func nodeInfo(at path: String?) -> (ok: Bool, path: String, version: String, zstd: Bool) {
        guard let path, !path.isEmpty else { return (false, "", "", false) }
        // 按真实文件和它的修改时间记：升级 node（brew upgrade、装新的安装包）后路径常常不变，点“重新检查”要读到新版本
        let real = (path as NSString).resolvingSymlinksInPath
        let mtime = ((try? FileManager.default.attributesOfItem(atPath: real))?[.modificationDate] as? Date)?.timeIntervalSince1970 ?? 0
        let key = "\(real)|\(mtime)"
        nodeCacheLock.lock()
        if let cached = nodeCache[key] {
            nodeCacheLock.unlock()
            return (true, path, cached.version, cached.zstd)
        }
        nodeCacheLock.unlock()
        let r = Runner.run(executable: path, arguments: ["-v"], stdin: nil, environment: ProcessInfo.processInfo.environment, timeout: 3)
        let ver = r.status == 0 ? r.stdoutText.trimmingCharacters(in: .whitespacesAndNewlines) : ""
        let zstd = !ver.isEmpty && parseNodeZstdSupport(ver)
        if !ver.isEmpty {
            nodeCacheLock.lock()
            nodeCache[key] = (ver, zstd)
            nodeCacheLock.unlock()
        }
        return (true, path, ver, zstd)
    }

    /// node 是谁装的（页面按它给升级命令）：brew、nvm、fnm、volta；看不出来是空串
    static func nodeManager(path: String) -> String {
        guard !path.isEmpty else { return "" }
        let p = [path, (path as NSString).resolvingSymlinksInPath].joined(separator: "\n")
        if p.contains("/.nvm/") { return "nvm" }
        if p.contains("/fnm/") || p.contains("/.fnm/") { return "fnm" }
        if p.contains("/.volta/") { return "volta" }
        if p.contains("/homebrew/") || p.contains("/Cellar/") { return "brew" }
        return ""
    }

    static func processRunning(named target: String) -> Bool {
        let count = proc_listallpids(nil, 0)
        guard count > 0 else { return false }
        var pids = [pid_t](repeating: 0, count: Int(count) + 128)
        let n = pids.withUnsafeMutableBufferPointer {
            proc_listallpids($0.baseAddress, Int32($0.count * MemoryLayout<pid_t>.stride))
        }
        guard n > 0 else { return false }
        var buf = [CChar](repeating: 0, count: 256)
        for pid in pids.prefix(Int(n)) where pid > 0 {
            let len = proc_name(pid, &buf, UInt32(buf.count))
            guard len > 0 else { continue }
            let name = buf.withUnsafeBufferPointer { String(cString: $0.baseAddress!) }
            if name == target { return true }
        }
        return false
    }
}
