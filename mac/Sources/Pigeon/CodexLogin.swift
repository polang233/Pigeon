import Foundation

/// Codex 能不能用、登没登录（接入页检查清单读，见 GET /api/setup 的 codex）。
/// 照插件的做法：找 codex 命令照 plugin/scripts/lib/common.mjs 的 codexBin，判断登录照 run.mjs 的 codexLoggedIn——
/// 有 OPENAI_API_KEY 或 CODEX_HOME 下有 auth.json 就算登录了；都没有时跑一次 `codex login status`。
/// 会起子进程，调用方放到后台跑，别卡住本机服务的队列。
enum CodexLogin {
    struct Status: Equatable, Sendable {
        /// 找到 codex 命令没有（ChatGPT 应用里自带的也算）
        var found: Bool
        var bin: String
        /// true 登录了，false 没登录，nil 说不准（命令跑不起来、超时）
        var loggedIn: Bool?
        /// 怎么知道的：apiKey、authFile、cli；说不准时是空串
        var via: String

        var json: [String: Any] {
            ["found": found, "bin": bin, "loggedIn": loggedIn.map { $0 as Any } ?? NSNull(), "via": via]
        }
    }

    /// codex 命令在哪：顺序和插件一样，ChatGPT 应用里自带的优先，最后在 PATH 和常见安装位置里找
    static func findBin(env: [String: String] = ProcessInfo.processInfo.environment, home: String = Paths.home.path) -> String? {
        var cands: [String] = []
        if let b = env["PIGEON_CODEX_BIN"], !b.isEmpty { cands.append(b) }
        cands += [
            "/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex",
            "\(home)/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex",
            "/Applications/Codex.app/Contents/Resources/codex-cli/bin/codex",
            "\(home)/Applications/Codex.app/Contents/Resources/codex-cli/bin/codex",
            "/opt/homebrew/bin/codex", "/usr/local/bin/codex", "\(home)/.local/bin/codex",
        ]
        for c in cands where FileManager.default.isExecutableFile(atPath: c) { return c }
        return Detector.which("codex")
    }

    static func check(bin: String?, env: [String: String] = ProcessInfo.processInfo.environment,
                      codexHome: URL = Paths.codexHome, home: String = Paths.home.path, timeout: TimeInterval = 8) -> Status {
        let found = bin != nil, path = bin ?? ""
        if let key = env["OPENAI_API_KEY"], !key.isEmpty { return Status(found: found, bin: path, loggedIn: true, via: "apiKey") }
        if FileManager.default.fileExists(atPath: codexHome.appendingPathComponent("auth.json").path) {
            return Status(found: found, bin: path, loggedIn: true, via: "authFile")
        }
        guard let bin else { return Status(found: false, bin: "", loggedIn: nil, via: "") }
        // 图形界面启动的应用 PATH 很短：npm 装的 codex 要找得到 node
        var e = env
        e["CODEX_HOME"] = codexHome.path
        e["PATH"] = ((env["PATH"] ?? "/usr/bin:/bin").split(separator: ":").map(String.init)
            + Detector.extraBinDirs(home: home)).joined(separator: ":")
        let r = Runner.run(executable: bin, arguments: ["login", "status"], stdin: nil, environment: e, timeout: timeout)
        if r.timedOut { return Status(found: true, bin: bin, loggedIn: nil, via: "") }
        let out = r.stdoutText + r.stderrText
        if out.range(of: "not logged in", options: .caseInsensitive) != nil { return Status(found: true, bin: bin, loggedIn: false, via: "cli") }
        return Status(found: true, bin: bin, loggedIn: r.status == 0 ? true : nil, via: r.status == 0 ? "cli" : "")
    }
}
