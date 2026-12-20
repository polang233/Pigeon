import Foundation
import Testing
@testable import Pigeon

@Suite struct CodexLoginEvidenceTests {
    @Test func loginEvidence() throws {
        let root = TestEnv.temporaryDirectory.appendingPathComponent("codex-login-\(UUID().uuidString)")
        let home = root.appendingPathComponent("custom codex")
        try FileManager.default.createDirectory(at: home, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let bin = root.appendingPathComponent("codex")
        let auth = home.appendingPathComponent("auth.json")
        func cli(_ body: String) throws {
            let script = """
            #!/bin/sh
            [ "$CODEX_HOME" = "$HOME/custom codex" ] && [ "$1 $2" = 'login status' ] || exit 64
            \(body)
            """
            try script.write(to: bin, atomically: true, encoding: .utf8)
            try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: bin.path)
        }
        func check(key: String = "", missing: Bool = false, timeout: TimeInterval = 2) -> CodexLogin.Status {
            let env = ["HOME": root.path, "TMPDIR": root.path, "PATH": "/usr/bin:/bin", "OPENAI_API_KEY": key]
            return CodexLogin.check(bin: missing ? nil : bin.path, env: env, codexHome: home, home: root.path, timeout: timeout)
        }

        let unknown = CodexLogin.Status(found: true, bin: bin.path, loggedIn: nil, via: "")
        let loggedIn = CodexLogin.Status(found: true, bin: bin.path, loggedIn: true, via: "cli")
        let loggedOut = CodexLogin.Status(found: true, bin: bin.path, loggedIn: false, via: "cli")
        #expect(check() == unknown)
        try cli("echo 'Not logged in' >&2; exit 1")
        for contents in ["", "{}", "{", #"{"fake":true}"#, #"{"tokens":{},"auth_mode":"chatgpt"}"#] {
            try contents.write(to: auth, atomically: true, encoding: .utf8)
            #expect(check() == loggedOut)
            #expect(check(missing: true) == .init(found: false, bin: "", loggedIn: nil, via: ""))
        }
        #expect(check(key: "   ") == loggedOut)
        #expect(check(key: "private-marker").via == "apiKey")
        try cli("echo 'Logged in using ChatGPT' >&2")
        #expect(check() == loggedIn)
        try cli("echo 'API key configured - private-marker'")
        let result = check()
        #expect(result == loggedIn)
        let json = try JSONSerialization.data(withJSONObject: result.json)
        #expect(!String(decoding: json, as: UTF8.self).contains("private-marker"))

        for body in ["exit 0", "echo 'usage: login status'", "echo 'Logged in using ChatGPT'; exit 2",
                     "echo 'Error checking login status: not logged in private-marker' >&2; exit 1"] {
            try cli(body)
            #expect(check() == unknown)
        }
        try cli("echo 'Not logged in'; exec /bin/sleep 2")
        let timedOut = check(timeout: 0.1)
        #expect(timedOut == unknown)
        #expect(timedOut.json["loggedIn"] is NSNull)
    }
}
