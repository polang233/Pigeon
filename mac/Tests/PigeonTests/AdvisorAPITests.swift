import Foundation
import Testing
@testable import Pigeon

@Suite struct AdvisorAPITests {
    private let port = UInt16.random(in: 49152...65535)

    private func request() -> HTTPRequest {
        HTTPRequest(method: "POST", target: AdvisorAPI.path, version: "HTTP/1.1",
                    headers: ["host": "127.0.0.1:\(port)", "origin": "http://127.0.0.1:\(port)",
                              "content-type": "application/json; charset=utf-8"],
                    body: Data("{}".utf8))
    }

    @Test func rejectsOtherOriginsAndMethods() {
        var req = request()
        #expect(AdvisorAPI.rejection(req, port: port) == nil)
        for origin in [nil, "null", "https://example.test", "http://localhost:\(port)"] {
            req.headers["origin"] = origin
            #expect(AdvisorAPI.rejection(req, port: port) == 403)
        }
        req = request()
        req.headers["host"] = nil
        #expect(AdvisorAPI.rejection(req, port: port) == 403)
        for method in ["GET", "PUT", "OPTIONS"] {
            req = request()
            req.method = method
            #expect(AdvisorAPI.rejection(req, port: port) == 405)
        }
    }

    @Test func boundsBodyAndRequiresJSON() {
        var req = request()
        req.body = Data(repeating: 0, count: AdvisorAPI.maxBody + 1)
        #expect(AdvisorAPI.rejection(req, port: port) == 413)
        req = request()
        req.headers["content-type"] = "text/plain"
        #expect(AdvisorAPI.rejection(req, port: port) == 400)
        req = request()
        req.headers["content-encoding"] = "gzip"
        #expect(AdvisorAPI.rejection(req, port: port) == 400)
        req = request()
        req.target += "?agent=claude"
        #expect(AdvisorAPI.rejection(req, port: port) == 400)
    }

    @Test func reconstructsRepliesAndUsesGenericErrors() {
        let (ok, body) = AdvisorAPI.response(Data(#"""
            {"ok":true,"agent":"claude","text":"Try connecting.","intent":"connect","other":"/private/example"}
            """#.utf8), for: "claude")
        #expect(ok == 200)
        #expect(body == Hub.jsonData(["ok": true, "agent": "claude", "text": "Try connecting.", "intent": "connect"]))
        let (timeout, error) = AdvisorAPI.response(Data(#"""
            {"ok":false,"code":"timeout","error":"/private/example"}
            """#.utf8), for: "minimax")
        #expect(timeout == 504)
        #expect(error == AdvisorAPI.Failure.timeout.body)
        let (bad, badBody) = AdvisorAPI.response(Data(#"""
            {"ok":true,"agent":"claude","text":"Try connecting.","intent":"execute"}
            """#.utf8), for: "claude")
        #expect(bad == 502)
        #expect(badBody == AdvisorAPI.Failure.failed.body)
    }

    @Test func refusesSubstitutionAndUnsupportedSuccess() {
        for (requested, returned) in [("minimax", "claude"), ("codex", "minimax"), ("codex", "codex")] {
            let data = jsonBytes(["ok": true, "agent": returned, "intent": "help", "text": "PRIVATE_MARKER"])
            let (status, body) = AdvisorAPI.response(data, for: requested)
            #expect(status == 502)
            #expect(body == AdvisorAPI.Failure.failed.body)
        }
    }

    @Test func localHelperIsolatesStatusAndNeverFallsBack() throws {
        let fm = FileManager.default
        let home = TestEnv.temporaryDirectory.appendingPathComponent("advisor \(UUID().uuidString)")
        let bin = home.appendingPathComponent(".local/bin")
        try fm.createDirectory(at: bin, withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: home) }
        let settings = home.appendingPathComponent("Library/Application Support/Pigeon/settings.json")
        try fm.createDirectory(at: settings.deletingLastPathComponent(), withIntermediateDirectories: true)
        let raw = Data(#"""
            {"advisor":{"enabled":true},"agents":{"codex":{"added":{"places":[]}},"minimax":{"added":{"places":[]}}}}
            """#.utf8)
        try raw.write(to: settings)
        let scripts = Paths.packageDir.deletingLastPathComponent().appendingPathComponent("plugin/scripts")
        let fake = #"""
        #!/bin/sh
        echo "$TMPDIR" >> "$HOME/calls"
        if [ "$*" = "auth status --output json" ]; then
          echo '{"method":"api-key","usage":{"model_remains":[]},"key":"PRIVATE_MARKER"}'
        elif [ "$*" = "text chat --messages-file - --output json --non-interactive --max-tokens 65536 --model MiniMax-M4" ]; then
          /bin/cat > /dev/null
          echo '{"content":[{"type":"text","text":"{\"text\":\"OK\",\"intent\":\"help\"}"}]}'
        else
          exit 1
        fi
        """#
        for name in ["mmx", "codex"] {
            let file = bin.appendingPathComponent(name)
            try Data(fake.utf8).write(to: file)
            try fm.setAttributes([.posixPermissions: 0o700], ofItemAtPath: file.path)
        }
        func ask(_ agent: String, _ model: String) -> (Int, Data) {
            let body = jsonBytes(["agent": agent, "lang": "en", "message": "Connect?", "model": model])
            return AdvisorAPI.run(body, scripts: scripts, port: port, home: home, binDirs: bin.path)
        }
        let calls = home.appendingPathComponent("calls")
        let (unavailable, error) = ask("codex", "gpt-6.2-sol")
        #expect(unavailable == 503)
        #expect(error == AdvisorAPI.Failure.unavailable.body)
        #expect(!fm.fileExists(atPath: calls.path))
        let (ok, body) = ask("minimax", "MiniMax-M4")
        #expect(ok == 200)
        #expect(body == Hub.jsonData(["ok": true, "agent": "minimax", "text": "OK", "intent": "help"]))
        let dirs = try String(contentsOf: calls, encoding: .utf8).split(separator: "\n")
        #expect(dirs.count == 2)
        #expect(Set(dirs).count == 1)
        for dir in dirs { #expect(!fm.fileExists(atPath: String(dir))) }
        #expect(try Data(contentsOf: settings) == raw)
    }
}
