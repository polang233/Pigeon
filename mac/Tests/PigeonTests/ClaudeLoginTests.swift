import Foundation
import Testing
@testable import Pigeon

/// 不创建窗口、不启动 Hub，不改共享 HOME 或其他测试的设置。
@MainActor
struct ClaudeLoginTests {
    typealias Code = ClaudeLogin.Code

    @Test func exactOriginAndMessage() {
        let port = UInt16.random(in: 49152...65000)
        let root = "http://127.0.0.1:\(port)"
        func accepts(_ body: Any = "login", main: Bool = true, scheme: String = "http",
                     host: String = "127.0.0.1", originPort: Int? = nil,
                     request: String? = nil, page: String? = nil) -> Bool {
            ClaudeLogin.accepts(body: body, mainFrame: main, scheme: scheme, host: host,
                                port: originPort ?? Int(port), request: URL(string: request ?? root + "/"),
                                page: URL(string: page ?? root + "/?page=agents#claude"), hubPort: port)
        }
        #expect(ClaudeLogin.name == "pigeonClaudeLogin")
        #expect(accepts())
        for body: Any in ["login ", "Login", "auth login", ["action": "login"], ["login"], 1, NSNull()] {
            #expect(!accepts(body))
        }
        #expect(!accepts(main: false))
        #expect(!accepts(scheme: "https"))
        #expect(!accepts(host: "localhost"))
        #expect(!accepts(host: "::1"))
        #expect(!accepts(originPort: Int(port) + 1))
        for url in ["about:blank", "data:text/html,x", "blob:\(root)/x", "file:///index.html",
                    "http://user@127.0.0.1:\(port)", "http://127.0.0.1:\(port)@example.invalid",
                    "http://127.0.0.1.invalid:\(port)/", "http://localhost:\(port)/", "http://[::1]:\(port)/",
                    "http://127.0.0.1", "http://127.0.0.1:\(port + 1)/", "https://127.0.0.1:\(port)/"] {
            #expect(!accepts(page: url))
            #expect(!accepts(request: url))
        }
    }

    @Test func onlyExplicitLoggedOutCanAsk() {
        var receiver = ClaudeReceiver()
        #expect(!receiver.canLogin)
        func state(_ login: String, enabled: Bool = true, available: Bool = true) -> Data {
            let status: [String: Any] = ["enabled": enabled, "available": available, "login": login]
            return jsonBytes(["agents": [["id": "claude", "receive": "claude-code", "claudeCode": status]]])
        }
        // 两次检查必须有不同的开始时间，不能假定连续两次读时钟就能区分。
        let now = ContinuousClock.now
        let older = receiver.beginCheck(at: now - .seconds(1))
        let current = receiver.beginCheck(at: now)
        #expect(older.at < current.at)
        receiver.update(state("loggedOut"), started: older)
        #expect(!receiver.canLogin)
        receiver.update(state("loggedOut"), started: current)
        #expect(receiver.canLogin && !receiver.ready)
        for data in [state("ok"), state("unknown"), state("loggedOut", enabled: false),
                     state("loggedOut", available: false), Data()] {
            let check = receiver.beginCheck()
            receiver.update(data, started: check)
            #expect(!receiver.canLogin)
        }
        let check = receiver.beginCheck()
        receiver.update(jsonBytes(["agent": "claude", "claudeCode": [
            "enabled": true, "available": true, "login": "loggedOut"
        ]]), started: check)
        #expect(receiver.canLogin)
    }

    @Test func cancelAndDenyHaveNoSideEffects() async {
        let bridge = ClaudeLogin()
        var prompts = 0, commands = 0
        func run() -> Code { commands += 1; return .ok }
        for code in [Code.disabled, .unavailable] {
            let result = await bridge.request(check: { code }, confirm: { prompts += 1; return true }, login: { run() })
            #expect(result == code)
        }
        #expect(prompts == 0)
        let cancelled = await bridge.request(check: { nil }, confirm: { prompts += 1; return false }, login: { run() })
        #expect(cancelled == .cancelled)
        #expect(prompts == 1)
        var disabled = false
        let changed = await bridge.request(check: { disabled ? .disabled : nil },
                                           confirm: { disabled = true; return true }, login: { run() })
        #expect(changed == .disabled)
        #expect(commands == 0)
    }

    @Test func busyIncludesSheetAndCommand() async {
        let bridge = ClaudeLogin()
        func repeatClick() async -> Code {
            await bridge.request(check: { nil }, confirm: { true }, login: { .failed })
        }
        let result = await bridge.request(check: { nil }, confirm: {
            #expect(await repeatClick() == .busy)
            return true
        }, login: {
            #expect(await repeatClick() == .busy)
            return .timeout
        })
        #expect(result == .timeout)
        #expect(await repeatClick() == .failed)
    }

    @Test func resultIsClosedAndRedacted() {
        for code in [Code.ok, .disabled, .unavailable, .timeout, .failed, .busy, .cancelled] {
            #expect(Set(code.reply.keys) == ["ok", "code"])
            #expect(code.reply["ok"] as? Bool == (code == .ok))
            #expect(code.reply["code"] as? String == code.rawValue)
        }
        for status: Int32 in [-1, 0, 1, 24, 42, 127] {
            #expect(ClaudeLoginCommand.result(status) == .failed)
        }
        #expect(ClaudeLoginCommand.result(20) == .ok)
        #expect(ClaudeLoginCommand.result(21) == .disabled)
        #expect(ClaudeLoginCommand.result(22) == .unavailable)
        #expect(ClaudeLoginCommand.result(23) == .timeout)
    }

    @Test func nodeSearchUsesTrustedInstallations() throws {
        let fm = FileManager.default
        let root = TestEnv.temporaryDirectory.appendingPathComponent("pigeon-login-paths-\(UUID().uuidString)")
        let home = root.appendingPathComponent("home")
        defer { try? fm.removeItem(at: root) }

        func node(in dir: URL) throws -> URL {
            try fm.createDirectory(at: dir, withIntermediateDirectories: true)
            let file = dir.appendingPathComponent("node")
            try Data("#!/bin/sh\nexit 99\n".utf8).write(to: file)
            try fm.setAttributes([.posixPermissions: 0o700], ofItemAtPath: file.path)
            return file
        }

        let outside = root.appendingPathComponent("outside/bin")
        let outsideNode = try node(in: outside)
        let local = try node(in: home.appendingPathComponent("bin"))
        let nvm = try node(in: home.appendingPathComponent(".nvm/versions/node/v24.24.0/bin"))
        let miseRoot = home.appendingPathComponent(".local/share/mise/installs/node")
        let mise = try node(in: miseRoot.appendingPathComponent("24.24.0/bin"))
        let alias = miseRoot.appendingPathComponent("latest/bin")
        _ = try node(in: alias)
        let redirected = miseRoot.appendingPathComponent("24.24.1")
        try fm.createSymbolicLink(at: redirected, withDestinationURL: outside.deletingLastPathComponent())
        let linked = miseRoot.appendingPathComponent("24.24.2/bin")
        try fm.createDirectory(at: linked, withIntermediateDirectories: true)
        try fm.createSymbolicLink(at: linked.appendingPathComponent("node"), withDestinationURL: outsideNode)

        for selected in [nvm, mise] {
            let search = [".", outside.path, alias.path, redirected.appendingPathComponent("bin").path,
                          linked.path, selected.deletingLastPathComponent().path, local.deletingLastPathComponent().path]
                .joined(separator: ":")
            let launch = try #require(ClaudeLoginCommand.launchPaths(home: home, path: search))
            #expect(launch.node.path == selected.path)
            #expect(!launch.path.split(separator: ":").contains(Substring(outside.path)))
        }
    }

    @Test(arguments: [false, true])
    nonisolated func nativeCommandUsesPrivateHelper(hang: Bool) async throws {
        let fm = FileManager.default
        let home = TestEnv.temporaryDirectory.appendingPathComponent("pigeon-auth-test-\(UUID().uuidString)")
        let bin = home.appendingPathComponent("bin")
        let cli = bin.appendingPathComponent("claude")
        let tmp = home.appendingPathComponent("tmp")
        let settings = home.appendingPathComponent("Library/Application Support/Pigeon/settings.json")
        try fm.createDirectory(at: bin, withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: home) }
        let node = try #require(Detector.which("node"), "登录夹具需要可直接执行的 Node.js")
        try fm.createSymbolicLink(at: bin.appendingPathComponent("node"), withDestinationURL: URL(fileURLWithPath: node))
        try fm.createDirectory(at: tmp, withIntermediateDirectories: true)
        try fm.createDirectory(at: settings.deletingLastPathComponent(), withIntermediateDirectories: true)
        let raw = Data(#"{"agents":{"claude":{"added":{"places":["cli"]}}}}"#.utf8)
        try raw.write(to: settings)
        if hang { try Data().write(to: home.appendingPathComponent("hang")) }
        let fake = """
        #!/bin/sh
        printf '%s\\n' "$*" >> "$HOME/calls"
        if [ "$*" = "auth status --json" ]; then
          if [ -f "$HOME/done" ]; then echo '{"loggedIn":true}'; exit 0; fi
          echo '{"loggedIn":false}'; exit 1
        fi
        if [ "$*" = "auth login --claudeai" ]; then
          echo 'FAKE_PRIVATE_OUTPUT'; echo 'FAKE_PRIVATE_ERROR' >&2
          if [ -f "$HOME/hang" ]; then
            trap '' TERM
            echo "$$" > "$HOME/pid"
            exec /bin/sleep 30
          fi
          : > "$HOME/done"; exit 0
        fi
        exit 64
        """
        try Data(fake.utf8).write(to: cli)
        try fm.setAttributes([.posixPermissions: 0o700], ofItemAtPath: cli.path)
        try #require(fm.isExecutableFile(atPath: cli.path))
        let result = await ClaudeLoginCommand.run(home: home, tmp: tmp, path: bin.path, timeout: hang ? 2 : 8)
        try #require(result == (hang ? .timeout : .ok))
        let calls = try String(contentsOf: home.appendingPathComponent("calls"), encoding: .utf8)
        if hang {
            #expect(calls == "auth status --json\nauth login --claudeai\n")
            let id = try String(contentsOf: home.appendingPathComponent("pid"), encoding: .utf8)
            let pid = try #require(Int32(id.trimmingCharacters(in: .whitespacesAndNewlines)))
            #expect(pid > 1 && kill(-pid, 0) == -1 && errno == ESRCH)
        } else {
            #expect(calls == "auth status --json\nauth login --claudeai\nauth status --json\n")
        }
        #expect(try Data(contentsOf: settings) == raw)
        #expect(try fm.contentsOfDirectory(atPath: tmp.path).isEmpty)
    }
}
