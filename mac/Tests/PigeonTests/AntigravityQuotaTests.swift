import Foundation
import Network
import Testing
@testable import Pigeon

@Suite struct AntigravityQuotaTests {
    static let stdout = Data(#"""
    {"status":"success","command":{"name":"usage","data":{"groups":[
      {"name":"PRIVATE","buckets":[
        {"id":"gemini-weekly","name":"PRIVATE","window":"weekly","remaining_fraction":0.99,"reset_time":"2026-12-22T05:57:08Z"},
        {"id":"gemini-5h","window":"5h","remaining_fraction":0.125,"reset_time":"PRIVATE"},
        {"id":"other-5h","window":"5h","remaining_fraction":1}]},
      {"name":"Claude and GPT models","buckets":[
        {"id":"3p-5h","window":"5h","remaining_fraction":1.02,"reset_time":"2026-12-22T05:57:08.000Z"},
        {"id":"3p-weekly","window":"weekly","remaining_fraction":-0.1}]}
    ]}},"token":"PRIVATE"}
    """#.utf8)

    @Test func onlyKnownWindowsAndNormalizedDates() {
        let result = AntigravityQuota.response(.success(Self.stdout), now: Date(timeIntervalSince1970: 0))
        let time = "2026-12-22T05:57:08Z"
        let expected: [String: Any] = [
            "ok": true, "readAt": "1970-01-01T00:00:00Z",
            "groups": [
                ["id": "gemini", "windows": [
                    ["window": "weekly", "remaining": 99, "resetsAt": time],
                    ["window": "5h", "remaining": 12.5, "resetsAt": ""],
                ]],
                ["id": "3p", "windows": [
                    ["window": "weekly", "remaining": 0, "resetsAt": ""],
                    ["window": "5h", "remaining": 100, "resetsAt": time],
                ]],
            ],
        ]
        #expect(result == Hub.jsonData(expected))
    }

    @Test func noDiagnosticsOrInvalidNumbers() {
        for raw in ["PRIVATE", "{}", #"{"command":{"data":{"groups":[]}}}"#,
                    #"{"command":{"data":{"groups":[{"buckets":[{"id":"3p-5h","window":"5h","remaining_fraction":true},{"id":"gemini-weekly","window":"5h","remaining_fraction":0.5}]}]}}}"#] {
            #expect(AntigravityQuota.response(.success(Data(raw.utf8))) == Hub.jsonData(["ok": false, "code": "invalid"]))
        }
        let error = Data(#"{"status":"error","message":"PRIVATE"}"#.utf8)
        #expect(AntigravityQuota.response(.success(error)) == Hub.jsonData(["ok": false, "code": "unavailable"]))
    }

    @Test func magpieFieldsAndSwitch() {
        for flag: Any in [0, "false", NSNull(), true] {
            #expect(Magpie.enabled(in: ["integrations": ["magpie": ["enabled": flag]]]))
        }
        let card: [String: Any] = [
            "name": "local@host", "from": "PRIVATE", "error": "PRIVATE", "balance": ["token": "PRIVATE"],
            "windows": [["text": "PRIVATE", "display": "Bearer PRIVATE", "remaining": 7, "name": ["key": "PRIVATE"]]],
        ]
        let models: [String: Any] = ["data": [["id": "group/ok", "reasoning_levels": [["token": "PRIVATE"]]]]]
        let out = [Magpie.slim(.quotas, ["data": [card]]), Magpie.slim(.models, models),
                   Magpie.slim(.hello, ["version": ["key": "PRIVATE"]])]
        let text = String(decoding: jsonBytes(out), as: UTF8.self)
        #expect(!text.contains("PRIVATE") && !text.contains("@"))
        #expect(text.contains("‹账号›") && text.contains("remaining") && text.contains("remote"))
    }
}

// 和其他共用临时 HOME 的 Hub 测试串行。调用的可执行文件、上游和端口全由测试指定。
extension HubHTTPTests {
    @Test func quotaFixedCommand() throws {
        let root = TestEnv.root
        let fake = root.appendingPathComponent("fake-agy-\(UUID().uuidString)")
        func run(_ script: String) throws -> Result<Data, AntigravityQuota.Failure> {
            try Data(("#!/bin/sh\n" + script).utf8).write(to: fake)
            try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: fake.path)
            return AntigravityQuota.run(executable: fake.path, timeout: 0.5)
        }
        #expect(AntigravityQuota.run(executable: nil) == .failure(.missing))
        let result = try run(#"""
        [ "$#" = 2 ] && [ "$1" = usage ] && [ "$2" = --json ] || echo args
        [ . -ef "$HOME" ] || echo cwd
        if read line; then echo stdin; fi
        echo PRIVATE >&2
        printf '{}'
        """#)
        #expect(try String(decoding: result.get(), as: UTF8.self) == "{}")
        #expect(try run("echo PRIVATE; exit 1") == .failure(.unavailable))
        #expect(try run("exec /usr/bin/yes") == .failure(.invalid))
        #expect(try run("exec /bin/sleep 5") == .failure(.timeout))
    }

    @Test func quotaRoutes() async throws {
        let runs = Box(0), upstream = Box<[String]>([])
        let gate = DispatchSemaphore(value: 0)
        let hub = try await startHub { hub in
            hub.antigravityUsageRun = {
                runs.mutate { $0 += 1 }
                guard gate.wait(timeout: .now() + 5) == .success else { return .failure(.timeout) }
                return .success(AntigravityQuotaTests.stdout)
            }
            hub.magpieFetch = { path in
                upstream.mutate { $0.append(path) }
                guard path == "/v1/magpie/quotas?kept=1" else { throw URLError(.cannotConnectToHost) }
                return jsonBytes(["data": [["provider": "p", "name": "local@host", "token": "PRIVATE"]]])
            }
        }
        defer { gate.signal(); hub.stop() }
        let port = hub.port, client = Client(port: port)
        let origin = "http://127.0.0.1:\(port)", path = "/api/antigravity/usage"
        @Sendable func query(_ body: String = "{}", suffix: String = "", source: String? = nil) async throws -> (Int, Data) {
            var req = URLRequest(url: URL(string: origin + path + suffix)!)
            req.httpMethod = "POST"
            req.setValue(source ?? origin, forHTTPHeaderField: "Origin")
            req.httpBody = Data(body.utf8)
            let (data, resp) = try await client.session.data(for: req)
            return ((resp as! HTTPURLResponse).statusCode, data)
        }
        #expect(try await client.get(path).0 == 405)
        #expect(try await client.post(path, [:]).0 == 403)
        #expect(try await query(source: "http://localhost:\(port)").0 == 403)
        let forbidden = try await query(source: "https://example.invalid")
        #expect(forbidden.0 == 403 && forbidden.1 == Hub.jsonData(["ok": false, "code": "invalid"]))
        #expect(try await query(suffix: "?args=login").0 == 400)
        #expect(try await query(#"{"args":["login"]}"#).0 == 400)
        #expect(runs.value == 0)
        async let first = query()
        async let second = query("")
        let joined = try await client.waitUntil { hub.queue.sync { hub.antigravityUsageWaiters.count == 2 } }
        gate.signal()
        let (a, b) = try await (first, second)
        #expect(joined && runs.value == 1)
        #expect(a.0 == 200 && b.0 == 200 && a.1 == b.1 && json(a.1)["ok"] as? Bool == true)
        hub.queue.sync { hub.antigravityUsageRun = { .failure(.timeout) } }
        #expect(try await query().1 == Hub.jsonData(["ok": false, "code": "timeout"]))

        try Settings.save(Data(#"{"integrations":{"magpie":{"enabled":false}}}"#.utf8))
        for endpoint in ["hello", "models", "quotas"] {
            let (status, body) = try await client.get("/api/magpie/" + endpoint)
            #expect(status == 403 && json(body)["code"] as? String == "disabled")
        }
        #expect(upstream.value.isEmpty)
        try Settings.save(Data("{}".utf8))
        let (status, body) = try await client.get("/api/magpie/quotas")
        let text = String(decoding: body, as: UTF8.self)
        #expect(status == 200 && text.contains("‹账号›") && !text.contains("PRIVATE") && !text.contains("@"))
        let down = try await client.get("/api/magpie/hello")
        #expect(down.0 == 502 && json(down.1)["error"] != nil)
        #expect(upstream.value == ["/v1/magpie/quotas?kept=1", "/api/hello"])
    }
}

extension AntigravityQuotaTests {
    @Test func magpieDoesNotFollowRedirects() async throws {
        let params = NWParameters.tcp
        params.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: .any)
        let listener = try NWListener(using: params)
        let hits = Box(0), queue = DispatchQueue(label: "test.quota.redirect")
        listener.newConnectionHandler = { connection in
            connection.start(queue: queue)
            connection.receive(minimumIncompleteLength: 1, maximumLength: 4096) { _, _, _, _ in
                hits.mutate { $0 += 1 }
                let response = "HTTP/1.1 302 Found\r\nLocation: /blocked\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                connection.send(content: Data(response.utf8), completion: .contentProcessed { _ in connection.cancel() })
            }
        }
        defer { listener.cancel() }
        try await withCheckedThrowingContinuation { (cc: CheckedContinuation<Void, Error>) in
            listener.stateUpdateHandler = { state in
                switch state {
                case .ready: cc.resume()
                case .failed(let error): cc.resume(throwing: error)
                default: break
                }
            }
            listener.start(queue: queue)
        }
        let port = try #require(listener.port)
        await #expect(throws: Magpie.Failure.self) {
            _ = try await Magpie.fetch(.hello, port: Int(port.rawValue))
        }
        #expect(hits.value == 1)
    }
}
