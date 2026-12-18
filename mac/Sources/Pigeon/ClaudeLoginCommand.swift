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

    private static func execute(home: URL, tmp: URL, path: String, timeout: TimeInterval) -> Code {
        let trusted = Set(Detector.extraBinDirs(home: home.path) + ["/usr/bin", "/bin"])
        guard let node = Detector.which("node"), trusted.contains((node as NSString).deletingLastPathComponent),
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
        process.executableURL = URL(fileURLWithPath: node)
        process.arguments = [script.path, "--pigeon-mac-login"]
        process.currentDirectoryURL = cwd
        let extra = [(node as NSString).deletingLastPathComponent, "/usr/local/bin", "/opt/homebrew/bin", "/usr/bin", "/bin",
                     home.appendingPathComponent(".local/bin").path]
        let dirs = path.split(separator: ":").map(String.init).filter(trusted.contains) + extra
        process.environment = ["HOME": home.path, "TMPDIR": cwd.path, "PATH": dirs.joined(separator: ":")]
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
