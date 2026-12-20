import Foundation

/// Codex 能不能用、登没登录（接入页检查清单读，见 GET /api/setup 的 codex）。
/// 与插件 run.mjs 的 codexLoggedIn 一致。文件和钥匙串都交给 Codex 判断，避免读取凭据或误认残留文件。
/// 会起子进程，调用方放到后台跑，别卡住本机服务的队列。
enum CodexLogin {
    struct Status: Equatable, Sendable {
        /// 找到 codex 命令没有（ChatGPT 应用里自带的也算）
        var found: Bool
        var bin: String
        /// true 登录了，false 没登录，nil 说不准（命令跑不起来、超时）
        var loggedIn: Bool?
        /// 怎么知道的：apiKey、cli；说不准时是空串
        var via: String

        var json: [String: Any] {
            ["found": found, "bin": bin, "loggedIn": loggedIn.map { $0 as Any } ?? NSNull(), "via": via]
        }
    }

    /// codex 命令在哪：顺序和插件一样，ChatGPT 应用里自带的优先，最后在 PATH 和常见安装位置里找
    static func findBin(env: [String: String] = ProcessInfo.processInfo.environment, home: String = Paths.home.path) -> String? {
        func dirs(_ value: String) -> [String] {
            value.split(separator: ":").map(String.init).filter { $0.hasPrefix("/") }
        }
        let apps = env["PIGEON_APPS_DIRS"].map(dirs) ?? ["/Applications", "\(home)/Applications"]
        let bins = env["PIGEON_BIN_DIRS"].map(dirs) ??
            ["/opt/homebrew/bin", "/usr/local/bin", "\(home)/.local/bin"] + dirs(env["PATH"] ?? "")
        var candidates = [env["PIGEON_CODEX_BIN"] ?? ""]
        for app in ["ChatGPT.app", "Codex.app"] {
            for dir in apps {
                let root = "\(dir)/\(app)/Contents/Resources/codex-cli"
                candidates += ["\(root)/bin/codex", "\(root)/CodexCLI.app/Contents/MacOS/codex"]
            }
        }
        candidates += bins.map { "\($0)/codex" }
        let fm = FileManager.default
        return candidates.first { file in
            var isDir: ObjCBool = false
            return file.hasPrefix("/") && fm.fileExists(atPath: file, isDirectory: &isDir) &&
                !isDir.boolValue && fm.isExecutableFile(atPath: file)
        }
    }

    static func check(bin: String?, env: [String: String] = ProcessInfo.processInfo.environment,
                      codexHome: URL = Paths.codexHome, home: String = Paths.home.path, timeout: TimeInterval = 8) -> Status {
        if let key = env["OPENAI_API_KEY"], !key.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return Status(found: bin != nil, bin: bin ?? "", loggedIn: true, via: "apiKey")
        }
        let unknown = Status(found: bin != nil, bin: bin ?? "", loggedIn: nil, via: "")
        guard let bin else { return unknown }
        // 图形界面启动的应用 PATH 很短：npm 装的 codex 要找得到 node
        var e = env
        e["CODEX_HOME"] = codexHome.path
        e["PATH"] = ((env["PATH"] ?? "/usr/bin:/bin").split(separator: ":").map(String.init)
            + Detector.extraBinDirs(home: home)).joined(separator: ":")
        let r = Runner.run(executable: bin, arguments: ["login", "status"], stdin: nil, environment: e, timeout: timeout)
        guard !r.timedOut, r.status == 0 || r.status == 1 else { return unknown }
        // 只匹配状态行，诊断文字和账号信息不带进接入页。
        let lines = [r.stdoutText, r.stderrText].flatMap { $0.components(separatedBy: .newlines) }
            .map { $0.trimmingCharacters(in: .whitespaces).lowercased() }
        if lines.contains("not logged in") { return Status(found: true, bin: bin, loggedIn: false, via: "cli") }
        guard r.status == 0, lines.contains(where: {
            $0 == "logged in" || $0.hasPrefix("logged in using ") || $0.hasPrefix("api key configured - ")
        }) else { return unknown }
        return Status(found: true, bin: bin, loggedIn: true, via: "cli")
    }
}
