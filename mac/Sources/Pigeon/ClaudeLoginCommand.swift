import Foundation

/// 专用子进程只接受内置的登录入口。两边都丢弃标准输出和诊断，不通过通用命令行收集文本。
enum ClaudeLoginCommand {
    typealias Code = ClaudeLogin.Code

    static func run(home: URL = Paths.home, tmp: URL = FileManager.default.temporaryDirectory,
                    path: String = Paths.envValue("PATH") ?? "", timeout: TimeInterval = 190) async -> Code {
        await withCheckedContinuation { continuation in
            DispatchQueue.global(qos: .userInitiated).async {
                continuation.resume(returning: execute(home: home, tmp: tmp, path: path, timeout: timeout))
            }
        }
    }

    /// 和 claude.mjs 的 EXIT 配套。脚本过旧、漏执行或意外以 0 退出都不能当成已登录。
    static func result(_ status: Int32) -> Code {
        switch status {
        case 20: .ok
        case 21: .disabled
        case 22: .unavailable
        case 23: .timeout
        default: .failed
        }
    }

    static func launchPaths(home: URL, path: String) -> (node: URL, path: String)? {
        let defaults = Detector.extraBinDirs(home: home.path) + ["/usr/bin", "/bin"]
        let trusted = Set(defaults)
        let nvm = ".nvm/versions/node"
        let managedRoots = [nvm, ".local/share/mise/installs/node"]
        let realHome = home.resolvingSymlinksInPath()
        let fm = FileManager.default

        func managedRoot(for dir: String) -> String? {
            managedRoots.first { dir.hasPrefix(home.appendingPathComponent($0).path + "/") }
        }

        func trustedDirectory(_ dir: String, manager: String?) -> Bool {
            if let manager {
                let prefix = home.appendingPathComponent(manager).path + "/"
                let suffix = dir.dropFirst(prefix.count)
                guard suffix.wholeMatch(of: /v?[0-9]+\.[0-9]+\.[0-9]+\/bin/) != nil,
                      suffix.hasPrefix("v") == (manager == nvm) else { return false }
                // 版本目录必须留在 HOME 的固定安装树里，不能用链接把别处加入信任名单。
                let expected = realHome.appendingPathComponent(manager).appendingPathComponent(String(suffix))
                return URL(fileURLWithPath: dir).resolvingSymlinksInPath().path == expected.path
            }
            return trusted.contains(dir)
        }

        let onPath = path.split(separator: ":").map(String.init)
        for dir in onPath + defaults {
            let manager = managedRoot(for: dir)
            guard trustedDirectory(dir, manager: manager) else { continue }
            let node = URL(fileURLWithPath: dir).appendingPathComponent("node")
            let realNode = node.resolvingSymlinksInPath()
            guard fm.isExecutableFile(atPath: node.path),
                  let resolved = try? realNode.resourceValues(forKeys: [.isRegularFileKey]),
                  resolved.isRegularFile == true else { continue }
            if manager != nil,
               realNode.deletingLastPathComponent().path != URL(fileURLWithPath: dir).resolvingSymlinksInPath().path {
                continue
            }
            let inherited = onPath.filter { trusted.contains($0) && trustedDirectory($0, manager: managedRoot(for: $0)) }
            let extra = [dir, "/usr/local/bin", "/opt/homebrew/bin", "/usr/bin", "/bin", home.appendingPathComponent(".local/bin").path]
            return (node, (inherited + extra).joined(separator: ":"))
        }
        return nil
    }

    private static func execute(home: URL, tmp: URL, path: String, timeout: TimeInterval) -> Code {
        guard let launch = launchPaths(home: home, path: path),
              let scripts = PluginScripts.locate(env: [:], resourceURL: Bundle.main.bundleIdentifier == nil ? nil : Bundle.main.resourceURL,
                                                 packageDir: Paths.packageDir) else { return .unavailable }
        let script = scripts.appendingPathComponent("lib/claude.mjs").resolvingSymlinksInPath()
        let fm = FileManager.default
        guard fm.isReadableFile(atPath: script.path) else { return .unavailable }
        let cwd = tmp.appendingPathComponent("pigeon-claude-login-\(UUID().uuidString)", isDirectory: true)
        do { try fm.createDirectory(at: cwd, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700]) }
        catch { return .failed }
        defer { try? fm.removeItem(at: cwd) }

        let process = Process(), lifetime = Pipe()
        process.executableURL = launch.node
        process.arguments = [script.path, "--pigeon-mac-login"]
        process.currentDirectoryURL = cwd
        process.environment = ["HOME": home.path, "TMPDIR": cwd.path, "PATH": launch.path]
        process.standardInput = lifetime
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        let done = DispatchSemaphore(value: 0)
        process.terminationHandler = { _ in done.signal() }
        do { try process.run() } catch { return .unavailable }
        // Node 自己先超时并回收 CLI 进程组。应用退出时管道也会自动关闭。
        defer { try? lifetime.fileHandleForWriting.close() }
        guard done.wait(timeout: .now() + timeout) == .success else {
            if process.isRunning { process.terminate() }
            if done.wait(timeout: .now() + 2) == .timedOut, process.isRunning {
                kill(process.processIdentifier, SIGKILL)
                _ = done.wait(timeout: .now() + 1)
            }
            return .timeout
        }
        return process.terminationReason == .exit ? result(process.terminationStatus) : .failed
    }
}
