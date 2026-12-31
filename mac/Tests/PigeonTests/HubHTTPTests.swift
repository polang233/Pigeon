import Foundation
import Testing
@testable import Pigeon

/// 共用进程环境、Paths 和设置的用例放在同一套件串行跑。HTTP 服务只监听本机临时端口。
@Suite(.serialized) struct HubHTTPTests {
    let bin = TestEnv.bin

    // Swift Testing 为每个用例新建一个实例。只有这个串行套件能清理临时 HOME。
    init() throws {
        let fm = FileManager.default
        for file in try fm.contentsOfDirectory(at: TestEnv.root, includingPropertiesForKeys: nil) {
            try fm.removeItem(at: file)
        }
        try fm.createDirectory(at: bin, withIntermediateDirectories: true)
    }

    func queueItems(_ c: Client) async throws -> [[String: Any]] {
        json(try await c.get("/api/queue").1)["items"] as? [[String: Any]] ?? []
    }

    @Test(.enabled(if: TestEnv.hasNode)) func readsFailedAndLostTasks() async throws {
        let hub = try await startHub()
        defer { hub.stop() }
        let c = Client(port: hub.port)
        let now = Int64(Date().timeIntervalSince1970 * 1000), reset = now + 60000
        let party = ["loft": "local", "agent": "codex", "session": ""]
        let bad = "b-0100000001", lost = "b-0100000002"
        let base: [String: Any] = ["kind": "new", "via": "queue", "from": party, "to": party, "created": now, "updated": now]
        let rows = [base.merging(["band": bad, "state": "failed", "failure": ["code": "quota", "resetsAt": reset, "raw": "discard"]]) { _, v in v },
                    base.merging(["band": lost, "state": "lost", "retryable": true]) { _, v in v }]
        try FileManager.default.createDirectory(at: Paths.dataDir, withIntermediateDirectories: true)
        try jsonBytes(["notes": rows]).write(to: Paths.journalFile)
        let notes = json(try await c.get("/api/notes").1)["notes"] as? [[String: Any]] ?? []
        let failed = try #require(notes.first { $0["band"] as? String == bad })
        let failure = try #require(failed["failure"] as? [String: Any])
        #expect(failed["state"] as? String == "failed")
        #expect(failure["code"] as? String == "quota" && failure["resetsAt"] as? Int64 == reset && failure["raw"] == nil)
        let unresolved = try #require(notes.first { $0["band"] as? String == lost })
        #expect(unresolved["state"] as? String == "lost" && unresolved["retryable"] == nil && unresolved["failure"] == nil)
        let (status, full) = try await c.get("/api/notes/\(bad)")
        #expect(status == 200)
        #expect((json(full)["failure"] as? [String: Any])?["resetsAt"] as? Int64 == reset)
    }

    @Test func askHoldsThenResolves() async throws {
        let hub = try await startHub()
        defer { hub.stop() }
        let c = Client(port: hub.port)
        let body: [String: Any] = ["kind": "cross", "band": "b-aaa", "from": ["agent": "claude"], "to": ["agent": "codex", "loft": "remote-x"],
                                   "preview": "构建", "text": "原文内容", "secrets": ["npm token"]]
        let bodyData = jsonBytes(body)
        let first = Task { try await c.request("POST", "/api/ask", body: bodyData) }
        #expect(try await c.waitUntil { try await queueItems(c).count == 1 })
        // 同一个 band 再问，接着等原来那条
        let second = Task { try await c.request("POST", "/api/ask", body: bodyData) }
        try #require(try await c.waitUntil { hub.queue.sync { hub.asks.items.first?.waiters.count == 2 } })
        let items = try await queueItems(c)
        #expect(items.count == 1)
        let item = try #require(items.first)
        #expect(item["text"] as? String == "原文内容" && item["deadline"] != nil && item["secrets"] == nil)
        let id = try #require(item["id"] as? String)

        let bad = try await c.post("/api/queue/\(id)", ["action": "nope"])
        #expect(bad.0 == 400)
        for old in ["release_masked", "mask"] {
            #expect(try await c.post("/api/queue/\(id)", ["action": old]).0 == 400)
        }
        let ok = try await c.post("/api/queue/\(id)", ["action": "release"])
        #expect(ok.0 == 200)
        for t in [first, second] {
            let (status, data) = try await t.value
            #expect(status == 200 && json(data)["action"] as? String == "release")
        }
        #expect(try await queueItems(c).isEmpty)
        #expect(try await c.post("/api/queue/\(id)", ["action": "block"]).0 == 404)
    }

    @Test func cutTextCannotBeReleased() async throws {
        let hub = try await startHub()
        defer { hub.stop() }
        let c = Client(port: hub.port)
        // chars 比收到的正文长：面板里看不全，只能拦下
        let t = Task { try await c.request("POST", "/api/ask", body: jsonBytes(["kind": "cross", "band": "b-cut", "preview": "x", "text": "前面", "chars": 100_001, "timeoutSec": 30])) }
        #expect(try await c.waitUntil { try await queueItems(c).count == 1 })
        let id = try #require(try await queueItems(c).first?["id"] as? String)
        #expect(try await c.post("/api/queue/\(id)", ["action": "release"]).0 == 409)
        #expect(try await c.post("/api/queue/\(id)", ["action": "release_masked"]).0 == 400)
        hub.resolveQueue(id: id, action: "release")
        hub.queue.sync {}  // 等 resolveQueue 检查完截断的正文
        #expect(try await queueItems(c).count == 1, "刘海那条路也不能放")
        #expect(try await c.post("/api/queue/\(id)", ["action": "block"]).0 == 200)
        #expect(json(try await t.value.1)["action"] as? String == "block")

        // 不带 chars：按收到的码点数算；家庭 emoji 一个字素好几个码点，不会因为口径不同漏掉或误判
        let family = String(repeating: "👨‍👩‍👧", count: 3)
        let t2 = Task { try await c.request("POST", "/api/ask", body: jsonBytes(["kind": "relay", "band": "b-emo", "preview": "x", "text": family, "timeoutSec": 30])) }
        #expect(try await c.waitUntil { try await queueItems(c).count == 1 })
        let it = try #require(try await queueItems(c).first)
        #expect(it["text"] as? String == family && it["chars"] as? Int == family.unicodeScalars.count)
        #expect(try await c.post("/api/queue/\(try #require(it["id"] as? String))", ["action": "release"]).0 == 200)
        _ = try await t2.value
        // chars 比正文还短（伪造的）：按正文算，不会把截过的认成没截
        let t3 = Task { try await c.request("POST", "/api/ask", body: jsonBytes(["kind": "cross", "band": "b-neg", "preview": "x", "text": "好", "chars": -5, "timeoutSec": 30])) }
        #expect(try await c.waitUntil { try await queueItems(c).count == 1 })
        #expect(try await queueItems(c).first?["chars"] as? Int == 1)
        #expect(try await c.post("/api/queue/\(try #require(try await queueItems(c).first?["id"] as? String))", ["action": "block"]).0 == 200)
        _ = try await t3.value
    }

    @Test func askTimeout() async throws {
        let hub = try await startHub()
        defer { hub.stop() }
        let c = Client(port: hub.port)
        let (_, data) = try await c.post("/api/ask", ["kind": "cross", "band": "b-t", "preview": "x", "timeoutSec": 1])
        #expect(json(data)["action"] as? String == "timeout")
        #expect(try await queueItems(c).isEmpty)
        // 转派也有等待上限，不会一直挂着
        let (_, d2) = try await c.post("/api/ask", ["kind": "relay", "band": "b-r", "preview": "x", "timeoutSec": 1])
        #expect(json(d2)["action"] as? String == "timeout")
        #expect(try await queueItems(c).isEmpty)
    }

    @Test func brokenSettingsBackedUpBeforeOverwrite() throws {
        let fm = FileManager.default
        let dir = Paths.settingsFile.deletingLastPathComponent()
        try fm.createDirectory(at: dir, withIntermediateDirectories: true)
        for f in (try? fm.contentsOfDirectory(atPath: dir.path)) ?? [] where f.hasPrefix("settings.json.bad-") {
            try? fm.removeItem(at: dir.appendingPathComponent(f))
        }
        try Data("{ \"post\": { 写坏了".utf8).write(to: Paths.settingsFile)
        #expect(Settings.object().isEmpty)
        try Settings.update { $0["perch"] = ["notch": true] }
        let baks = try fm.contentsOfDirectory(atPath: dir.path).filter { $0.hasPrefix("settings.json.bad-") }
        #expect(baks.count == 1)
        let bak = try String(contentsOf: dir.appendingPathComponent(baks[0]), encoding: .utf8)
        #expect(bak.contains("写坏了"))
        #expect((Settings.object()["perch"] as? [String: Any])?["notch"] as? Bool == true)
        try? fm.removeItem(at: Paths.settingsFile)
        for f in baks { try? fm.removeItem(at: dir.appendingPathComponent(f)) }
    }

    @Test func settingsDefaultTimeoutUsed() async throws {
        try FileManager.default.createDirectory(at: Paths.settingsFile.deletingLastPathComponent(), withIntermediateDirectories: true)
        try jsonBytes(["post": ["crossTimeoutSec": 1]]).write(to: Paths.settingsFile)
        let hub = try await startHub()
        defer { hub.stop() }
        let (_, data) = try await Client(port: hub.port).post("/api/ask", ["band": "b-d"])
        #expect(json(data)["action"] as? String == "timeout")
    }

    @Test func droppedConnectionRemovesItem() async throws {
        let hub = try await startHub()
        defer { hub.stop() }
        let c = Client(port: hub.port)
        let dropBody = jsonBytes(["kind": "relay", "band": "b-drop", "preview": "p"])
        let t = Task { try await c.request("POST", "/api/ask", body: dropBody) }
        #expect(try await c.waitUntil { try await queueItems(c).count == 1 })
        t.cancel()  // URLSession 取消会关掉连接
        _ = await t.result
        #expect(try await c.waitUntil { try await queueItems(c).isEmpty })
    }

    @Test func queueCallbacksAndResolveAPI() async throws {
        let hub = try await startHub()
        defer { hub.stop() }
        let seen = Box<[Int]>([])
        hub.onQueue = { data in seen.mutate { $0.append((json(data)["items"] as? [Any])?.count ?? -1) } }
        let c = Client(port: hub.port)
        let splitBody = jsonBytes(["kind": "split", "band": "b-s", "preview": "p", "parts": [["preview": "a"]]])
        let t = Task { try await c.request("POST", "/api/ask", body: splitBody) }
        #expect(try await c.waitUntil { try await queueItems(c).count == 1 })
        let id = try #require(try await queueItems(c).first?["id"] as? String)
        hub.resolveQueue(id: id, action: "block")
        let (_, data) = try await t.value
        #expect(json(data)["action"] as? String == "block")
        #expect(seen.value == [1, 0])
        let q = await withCheckedContinuation { cont in hub.currentQueue { cont.resume(returning: $0) } }
        #expect((json(q)["items"] as? [Any])?.isEmpty == true)
    }

    @Test func pauseUpdatesSettings() async throws {
        try FileManager.default.createDirectory(at: Paths.settingsFile.deletingLastPathComponent(), withIntermediateDirectories: true)
        try jsonBytes(["notify": ["done": false]]).write(to: Paths.settingsFile)
        let hub = try await startHub()
        defer { hub.stop() }
        let fired = Box<Int>(0)
        hub.onSettings = { _ in fired.mutate { $0 += 1 } }
        let c = Client(port: hub.port)
        #expect(try await c.post("/api/pause", ["on": true]).0 == 200)
        #expect(try await c.post("/api/pause", ["loft": "remote-x", "on": true]).0 == 200)
        var s = json(try await c.get("/api/settings").1)
        #expect((s["paused"] as? [String: Any])?["all"] as? Bool == true)
        #expect(((s["paused"] as? [String: Any])?["lofts"] as? [String: Any])?["remote-x"] as? Bool == true)
        #expect((s["notify"] as? [String: Any])?["done"] as? Bool == false)
        #expect(try await c.post("/api/pause", ["on": false]).0 == 200)
        #expect(try await c.post("/api/pause", ["loft": "remote-x", "on": false]).0 == 200)
        s = json(try await c.get("/api/settings").1)
        #expect((s["paused"] as? [String: Any])?["all"] as? Bool == false)
        #expect(((s["paused"] as? [String: Any])?["lofts"] as? [String: Any])?.isEmpty == true)
        #expect(try await c.post("/api/pause", ["x": 1]).0 == 400)
        #expect(fired.value == 4)
        hub.setPaused(loft: nil, on: true)
        #expect(try await c.waitUntil { (json(try await c.get("/api/settings").1)["paused"] as? [String: Any])?["all"] as? Bool == true })
    }

    @Test func dispatchWithoutLeadDropsImplicitClaude() async throws {
        let hub = try await startHub()
        defer { hub.stop() }
        let c = Client(port: hub.port)
        let stale = jsonBytes(["alive": ["codex@local"], "text": "旧默认指挥", "texts": ["claude@local": "旧默认指挥"]])
        let (status, data) = try await c.request("PUT", "/api/dispatch", body: stale)
        let saved = json(data)
        #expect(status == 200 && saved["lead"] == nil)
        #expect(saved["leads"] as? [[String: String]] == [])
        #expect(saved["text"] as? String == "" && saved["texts"] == nil)
    }

    @Test func dispatchPutAndSuggest() async throws {
        // 首次建议要有在线的 codex，和本机有没有安装无关。
        try fakeCLI(bin.appendingPathComponent("codex"))
        try FileManager.default.createDirectory(at: Paths.settingsFile.deletingLastPathComponent(), withIntermediateDirectories: true)
        let rules: [[String: Any]] = [["id": "r1", "when": "审", "kw": "审 review", "to": "codex@local", "fb": "deepseek@local", "ask": false, "on": true]]
        try jsonBytes(["dispatch": ["rules": rules], "lead": ["kind": "you"]]).write(to: Paths.settingsFile)
        let hub = try await startHub()
        defer { hub.stop() }
        #expect(hub.queue.sync { hub.lastAgents?.codex.installed == true })
        let c = Client(port: hub.port)
        var r = json(try await c.post("/api/dispatch/suggest", ["text": "帮我审一下", "to": "codex@local"]).1)
        #expect(r["rule"] as? String == "r1" && r["kind"] as? String == "rule")
        let put = try await c.request("PUT", "/api/dispatch", body: jsonBytes(["text": "提示原文", "low": 20, "quota": ["codex@local": 5], "alive": ["codex@local", "deepseek@local"]]))
        #expect(put.0 == 200)
        r = json(try await c.post("/api/dispatch/suggest", ["text": "帮我审一下", "to": "deepseek@local"]).1)
        #expect(r["suggested"] as? String == "deepseek@local" && r["fb"] as? Bool == true && r["kind"] as? String == "quota")
        let file = json(try Data(contentsOf: Paths.dispatchFile))
        #expect(file["text"] as? String == "提示原文")
        #expect(file["updated"] != nil)
        #expect((file["lead"] as? [String: Any])?["kind"] as? String == "you")
        #expect(file["alive"] as? [String] == ["codex@local", "deepseek@local"])
        #expect(try await c.request("PUT", "/api/dispatch", body: Data("[1]".utf8)).0 == 400)
        let viaAPI = await withCheckedContinuation { cont in hub.suggest(jsonBytes(["text": "无关"])) { cont.resume(returning: $0) } }
        #expect(json(viaAPI)["rule"] as? String == "")
    }

    @Test func smartDispatchUsesLocalPlugin() async throws {
        guard TestEnv.hasNode else { return }
        let fm = FileManager.default
        let codex = bin.appendingPathComponent("codex")
        try fakeCLI(codex)
        defer {
            try? fm.removeItem(at: codex)
            try? fm.removeItem(at: Paths.settingsFile)
            try? fm.removeItem(at: Paths.dispatchFile)
        }
        try Settings.save(jsonBytes(["agents": ["codex": ["added": ["places": ["config"], "at": 1]]]]))
        let hub = try await startHub()
        defer { hub.stop() }
        let client = Client(port: hub.port)
        let text = ["text": "修改 src/main.ts 的接口", "from": "you"]
        func choices(_ result: [String: Any]) -> [[String: Any]]? {
            (result["smart"] as? [String: Any])?["choices"] as? [[String: Any]]
        }
        let res = json(try await client.post("/api/dispatch/suggest", text).1)
        #expect(res["suggested"] as? String == "")
        #expect(choices(res)?.first?["agent"] as? String == "codex")
        #expect(choices(res)?.first?["limited"] as? Bool == true)
        let rules = [["id": "manual", "kw": "接口", "to": "codex@local"]]
        let rule = try await client.request("PATCH", "/api/settings", body: jsonBytes(["dispatch": ["rules": rules]]))
        #expect(rule.0 == 200)
        let matched = json(try await client.post("/api/dispatch/suggest", text).1)
        #expect(matched["rule"] as? String == "manual")
        #expect(choices(matched) == nil)
        let disable = try await client.request("PATCH", "/api/settings", body: jsonBytes(["dispatch": ["rules": [], "smart": false]]))
        #expect(disable.0 == 200)
        #expect(choices(json(try await client.post("/api/dispatch/suggest", text).1)) == nil)
    }

    @Test func magpieProxyScrubs() async throws {
        let hub = try await startHub { hub in
            hub.magpieFetch = { path in
                if path == "/v1/models" {
                    return jsonBytes(["localPort": -1, "url": "https://invalid.example", "data": [["id":"demo/v1", "token":"SECRET"]]])
                }
                if path.hasPrefix("/v1/magpie/quotas") {
                    return jsonBytes(["data": [["provider": "p", "name": "someone@example.com", "token": "T", "windows": [["name": "w", "remaining": 50]]]]])
                }
                throw URLError(.cannotConnectToHost)
            }
        }
        defer { hub.stop() }
        let c = Client(port: hub.port)
        let (status, data) = try await c.get("/api/magpie/quotas")
        let text = String(decoding: data, as: UTF8.self)
        #expect(status == 200 && !text.contains("@") && text.contains("‹账号›") && !text.contains("\"token\""))
        let models = try await c.get("/api/magpie/models")
        let current = Magpie.port(env: ProcessInfo.processInfo.environment, home: Paths.home)
        #expect(json(models.1)["localPort"] as? Int == current)
        #expect(!String(decoding: models.1, as: UTF8.self).contains("SECRET") && json(models.1)["url"] == nil)
        let down = try await c.get("/api/magpie/hello")
        #expect(down.0 == 502 && json(down.1)["error"] != nil)
    }

    @Test func notchForwards() async throws {
        let hub = try await startHub()
        defer { hub.stop() }
        let got = Box<[Data]>([])
        hub.onNotch = { d in got.mutate { $0.append(d) } }
        let c = Client(port: hub.port)
        #expect(try await c.post("/api/notch", ["state": "queue", "demo": true]).0 == 200)
        #expect(try await c.post("/api/notch", ["state": "bogus"]).0 == 400)
        #expect(got.value.count == 1)
        #expect(json(got.value[0])["state"] as? String == "queue" && json(got.value[0])["demo"] as? Bool == true)
    }

    @Test func detectLocalReceivers() async throws {
        let mmx = bin.appendingPathComponent("mmx")
        try fakeCLI(mmx, script: "#!/bin/sh\ntouch \"$HOME/mmx-invoked\"\n")
        let settings: [String: Any] = ["leads": [["agent": "minimax"], ["agent": "codex"]], "connect": ["v": 1],
                                       "agents": ["codex": ["added": ["at": 1]], "deepseek": ["added": NSNull()]],
                                       "dispatch": ["rules": [["id": "text", "kw": "翻译", "when": "翻译", "to": "minimax@local"]]]]
        try Settings.save(jsonBytes(settings))
        let hub = try await startHub()
        defer { hub.stop() }
        let c = Client(port: hub.port)
        let (_, data) = try await c.get("/api/detect")
        #expect(json(data)["deepseek"] != nil)
        #expect((json(data)["minimax"] as? [String: Any])?["installed"] as? Bool == true)
        #expect(!FileManager.default.fileExists(atPath: TestEnv.root.appendingPathComponent("mmx-invoked").path))
        #expect(Dispatch.leadKeys(settings: settings) == ["codex@local"])
        let stale = jsonBytes(["alive": ["minimax@local", "minimax@remote", "deepseek@local", "codex@remote"],
                               "text": "旧提示 MiniMax", "texts": ["codex@local": "旧提示 MiniMax"]])
        let detected = json(try Data(contentsOf: Paths.dispatchFile))
        #expect((detected["alive"] as? [String])?.contains("minimax@local") == false)
        let rejected = json(try await c.request("PUT", "/api/dispatch", body: stale).1)
        #expect(rejected["alive"] as? [String] == ["codex@remote"])
        #expect(rejected["text"] as? String == "")
        #expect(json(try await c.post("/api/dispatch/suggest", ["text": "翻译"]).1)["suggested"] as? String == "")

        // 插件直接写设置后，即使检测没变，也要重算名单并通知刘海。
        let refreshed = Box(false)
        hub.onSettings = { _ in refreshed.mutate { $0 = true } }
        _ = try Settings.update { Settings.merge(&$0, patch: ["agents": ["minimax": ["added": ["at": 2]]]]) }
        hub.queue.sync { hub.loftsTickFired() }
        #expect(refreshed.value)
        let dispatch = json(try Data(contentsOf: Paths.dispatchFile))
        #expect((dispatch["alive"] as? [String])?.contains("minimax@local") == true)
        #expect((dispatch["text"] as? String)?.contains("MiniMax") == true)
        #expect((dispatch["leads"] as? [[String: String]])?.map { $0["agent"] } == ["codex"])
        #expect(json(try await c.post("/api/dispatch/suggest", ["text": "翻译"]).1)["suggested"] as? String == "minimax@local")
        #expect(try await c.post("/api/mcp", ["client": "minimax", "enable": true]).0 == 400)
        let patch = try await c.request("PATCH", "/api/settings", body: jsonBytes(["devices": ["off": ["local": ["minimax"]]]]))
        #expect(patch.0 == 200)
        // 设置接口先回给网页，再在同一队列上同步分派文件。
        hub.queue.sync {}
        let disabled = json(try Data(contentsOf: Paths.dispatchFile))
        #expect((disabled["alive"] as? [String])?.contains("minimax@local") == false)
        _ = try Settings.update { $0["devices"] = nil }
        try FileManager.default.removeItem(at: mmx)
        _ = try await c.get("/api/detect")
        let missing = json(try await c.request("PUT", "/api/dispatch", body: stale).1)
        #expect(missing["alive"] as? [String] == ["codex@remote"])
    }

    @Test func loftsReflectHooks() async throws {
        let hub = try await startHub()
        defer { hub.stop() }
        let c = Client(port: hub.port)
        let pushed = Box<[Data]>([])
        hub.onLofts = { d in pushed.mutate { $0.append(d) } }
        _ = try await c.post("/ev", ["hook_event_name": "UserPromptSubmit", "session_id": "cl1", "cwd": "/tmp/demo", "prompt": "写个测试"])
        _ = try await c.post("/ev", ["hook_event_name": "PreToolUse", "session_id": "cl1", "tool_name": "Edit", "tool_use_id": "u1"])
        #expect(try await c.waitUntil {
            let sessions = ((json(try await c.get("/api/lofts").1)["lofts"] as? [[String: Any]])?.first?["sessions"] as? [[String: Any]]) ?? []
            return sessions.first?["activity"] as? String == "typing"
        })
        #expect(try await c.waitUntil { hub.queue.sync { !hub.loftsPending } && !pushed.value.isEmpty })
        #expect(pushed.value.count >= 1 && pushed.value.count <= 2)  // 两条 hook 合并推送
    }

    // MARK: 应用自己派活（用假的 pigeon.mjs）

    @Test(.enabled(if: TestEnv.hasNode)) func textOnlyAgentAndConfiguredStatus() async throws {
        let hub = try await startHub()
        defer { hub.stop() }
        hub.pluginScriptsOverride = try fakePlugin(script: """
        const args = process.argv.slice(2);
        const status = { demo: { present: true, configured: false }, active: { configured: true } };
        if (args.join(' ') === 'agents list --json') console.log(JSON.stringify({ agents: [{ id: 'codex', status }] }));
        else console.log(JSON.stringify({ ok: args.join(' ') === 'agents add minimax --json' }));
        """)
        let c = Client(port: hub.port)
        let add = try await c.post("/api/agents/add", ["agent": "minimax"])
        #expect(add.0 == 200 && json(add.1)["ok"] as? Bool == true)
        #expect(!FileManager.default.fileExists(atPath: MCPInstall.wrapperURL.path))
        let agents = json(try await c.get("/api/agents").1)["agents"] as? [[String: Any]]
        let status = try #require(agents?.first?["status"] as? [String: [String: Bool]])
        #expect(status["demo"]?["configured"] == false && status["active"]?["configured"] == true)
    }

    func fakePlugin(script: String) throws -> URL {
        let root = TestEnv.root.appendingPathComponent("fake-\(UUID().uuidString)")
        let scripts = root.appendingPathComponent("scripts")
        try FileManager.default.createDirectory(at: scripts, withIntermediateDirectories: true)
        try script.write(to: scripts.appendingPathComponent("pigeon.mjs"), atomically: true, encoding: .utf8)
        return scripts
    }

    static let recorder = """
    import fs from 'node:fs';
    const out = process.env.PIGEON_HOME + '/fake-call.json';
    let stdin = fs.readFileSync(0, 'utf8');
    fs.mkdirSync(process.env.PIGEON_HOME, { recursive: true });
    const inherited = Object.keys(process.env).filter(k => (k.startsWith('PIGEON_FROM_') && k !== 'PIGEON_FROM_AGENT')
      || ['CLAUDE_CODE_SESSION_ID', 'CODEX_THREAD_ID', 'CODEX_SESSION_ID', 'PIGEON_WORKER_AGENT', 'PIGEON_VIA_MCP', 'PIGEON_CHECK_CLIENT', 'PIGEON_TASK_ID', 'PIGEON_BAND'].includes(k));
    const user = process.env.PIGEON_FROM_AGENT === 'you' && inherited.length === 0;
    fs.writeFileSync(out, JSON.stringify({ args: process.argv.slice(2), stdin, user, port: process.env.PIGEON_PORT,
      localBin: process.env.PATH.split(':').includes(process.env.HOME + '/.local/bin') }));
    if (process.argv[2] === 'lofts') process.exit(0);
    console.log(JSON.stringify({ ok: true, band: 'b-fake000001', state: 'flying' }));
    """

    /// 模拟从有上游任务的终端启动应用，只让假插件记录校验结果。
    func simulateParent() -> () -> Void {
        for key in TestEnv.parentKeys { setenv(key, "1", 1) }
        return { for key in TestEnv.parentKeys { unsetenv(key) } }
    }

    /// 浏览器里别的网站的页面也能往 127.0.0.1 发请求。带着别处的 Origin 来的一律拒绝，免得它读到等你确认的原文、替你点放行。
    @Test func foreignOriginIsRefused() async throws {
        let hub = try await startHub()
        let port = hub.port
        defer { hub.stop() }
        func call(_ method: String, _ path: String, origin: String?, body: String? = nil) async throws -> (Int, [AnyHashable: Any]) {
            var r = URLRequest(url: URL(string: "http://127.0.0.1:\(port)\(path)")!)
            r.httpMethod = method
            if let origin { r.setValue(origin, forHTTPHeaderField: "Origin") }
            if let body { r.httpBody = Data(body.utf8); r.setValue("text/plain", forHTTPHeaderField: "Content-Type") }
            let (_, resp) = try await Client(port: port).session.data(for: r)
            let http = resp as! HTTPURLResponse
            return (http.statusCode, http.allHeaderFields)
        }
        for (method, path, body) in [("GET", "/api/queue", nil), ("POST", "/api/queue/q1", #"{"action":"release"}"#),
                                     ("POST", "/api/send", #"{"to":{"agent":"codex"},"text":"x"}"#), ("PUT", "/api/settings", "{}"),
                                     ("PATCH", "/api/settings", "{}"), ("POST", "/api/pause", #"{"on":true}"#), ("POST", "/ev", "{}"),
                                     ("OPTIONS", "/api/settings", nil), ("GET", "/events", nil)] as [(String, String, String?)] {
            #expect(try await call(method, path, origin: "https://evil.example", body: body).0 == 403, "\(method) \(path)")
        }
        #expect(try await call("GET", "/api/queue", origin: "null").0 == 403)
        // 本页面自己的、和不带 Origin 的（curl、插件）照常
        let own = try await call("GET", "/api/queue", origin: "http://127.0.0.1:\(port)")
        #expect(own.0 == 200)
        #expect(own.1["Access-Control-Allow-Origin"] == nil, "不再给任何来源开跨域")
        #expect(try await call("GET", "/api/queue", origin: nil).0 == 200)
        #expect(json(Settings.load())["paused"] == nil, "被拒的请求什么都没改")
    }

    /// `PATCH /api/settings` 只改给的那几处：逐层合并，null 删掉，别的原样留着
    @Test func snoozeRequiresDesktopPage() async throws {
        let hub = try await startHub()
        defer {
            hub.stop()
            try? FileManager.default.removeItem(at: Paths.settingsFile)
        }
        let client = Client(port: hub.port)
        let origin = ["Origin": "http://127.0.0.1:\(hub.port)"]
        var page = origin
        page["X-Pigeon-Snooze"] = hub.snoozeUIToken
        let body = jsonBytes(["snooze": ["codex": ["until": 0]]])
        #expect(try await client.request("PATCH", "/api/settings", body: body, headers: origin).0 == 403)
        #expect(try await client.request("PATCH", "/api/settings", body: body, headers: page).0 == 200)
        #expect(Snooze.active(Settings.object())["codex"] != nil)
        #expect(try await client.request("PUT", "/api/settings", body: jsonBytes([:]), headers: origin).0 == 403)
        let send = jsonBytes(["snoozeOk": true])
        #expect(try await client.request("POST", "/api/send", body: send, headers: origin).0 == 403)
        #expect(try await client.request("POST", "/api/send", body: send, headers: page).0 == 400)
        let resume = jsonBytes(["snooze": ["codex": NSNull()]])
        #expect(try await client.request("PATCH", "/api/settings", body: resume, headers: page).0 == 200)
        #expect(Snooze.active(Settings.object())["codex"] == nil)
    }

    @Test func patchSettingsMerges() async throws {
        let hub = try await startHub()
        defer { hub.stop() }
        let c = Client(port: hub.port)
        _ = try await c.request("PUT", "/api/settings", body: jsonBytes(["keep": ["x": 1], "post": ["maxHops": 7, "relayThread": "t1"], "quota": ["low": 20], "drop": true]))
        hub.setPaused(loft: nil, on: true)   // 页面读完之后、写之前，别处改了暂停
        let (st, data) = try await c.request("PATCH", "/api/settings", body: jsonBytes(["post": ["maxHops": 5], "quota": ["show": "always"], "drop": NSNull(), "devices": ["hidden": ["a"]]]))
        #expect(st == 200)
        let s = json(data)
        #expect((s["keep"] as? [String: Any])?["x"] as? Int == 1)
        #expect((s["post"] as? [String: Any])?["maxHops"] as? Int == 5)
        #expect((s["post"] as? [String: Any])?["relayThread"] as? String == "t1")
        #expect((s["quota"] as? [String: Any])?["low"] as? Int == 20)
        #expect((s["quota"] as? [String: Any])?["show"] as? String == "always")
        #expect(s["drop"] == nil)
        #expect((s["devices"] as? [String: Any])?["hidden"] as? [String] == ["a"])
        #expect((s["paused"] as? [String: Any])?["all"] as? Bool == true, "别处刚改的暂停还在")
        #expect(try await c.request("PATCH", "/api/settings", body: Data("[1]".utf8)).0 == 400)
    }

    @Test(.enabled(if: TestEnv.hasNode)) func sshHandoffUsesStandardInput() async throws {
        let hub = try await startHub()
        defer { hub.stop() }
        hub.pluginScriptsOverride = try fakePlugin(script: Self.recorder)
        let c = Client(port: hub.port)
        let raw: [String: Any] = ["to": ["loft": "pc-0123456789abcdef", "agent": "copilot"], "text": "中文 & %PATH% \n"]
        let (status, data) = try await c.post("/api/send", raw)
        #expect(status == 200 && json(data)["ok"] as? Bool == true)
        let capture = Paths.dataDir.appendingPathComponent("fake-call.json")
        let sent = json(try Data(contentsOf: capture))
        #expect(sent["args"] as? [String] == ["_remote-send", "--json"])
        #expect(json(Data((sent["stdin"] as? String ?? "").utf8))["text"] as? String == raw["text"] as? String)

        let incoming: [String: Any] = ["v": 1, "receiver": "pc-0123456789abcdef", "band": "b-1234567890", "text": "接收"]
        #expect(try await c.post("/api/remote/run", incoming.merging(["v": 99]) { _, next in next }).0 == 400)
        #expect(try await c.post("/api/remote/run", incoming).0 == 202)
        var received: [String: Any] = [:]
        for _ in 0..<80 {
            if let body = try? Data(contentsOf: capture) {
                received = json(body)
                if (received["args"] as? [String])?.first == "_remote-run" { break }
            }
            try await Task.sleep(for: .milliseconds(25))
        }
        #expect(received["args"] as? [String] == ["_remote-run", "--json"])
        #expect(json(Data((received["stdin"] as? String ?? "").utf8))["text"] as? String == "接收")
    }

    @Test(.enabled(if: TestEnv.hasNode)) func sendAndRetry() async throws {
        let restore = simulateParent()
        defer { restore() }
        let hub = try await startHub()
        defer { hub.stop() }
        hub.pluginScriptsOverride = try fakePlugin(script: Self.recorder)
        let c = Client(port: hub.port)
        let call = { json(try Data(contentsOf: Paths.dataDir.appendingPathComponent("fake-call.json"))) }

        let (st, data) = try await c.post("/api/send", ["to": ["loft": "local", "agent": "codex", "session": ""], "text": "多行\n正文", "title": "标题",
                                                         "project": "Mac", "model": "m1", "effort": "high", "why": ["kind": "lead", "reason": "因为所以"]])
        #expect(st == 200 && json(data)["ok"] as? Bool == true && json(data)["band"] as? String == "b-fake000001")
        var rec = try call()
        let args = rec["args"] as? [String] ?? []
        #expect(args.starts(with: ["new", "--loft=local", "--title=标题", "--project=Mac", "--model=m1", "--effort=high", "--reason=因为所以"]))
        #expect(args.suffix(2) == ["--stdin", "--json"])
        #expect(rec["stdin"] as? String == "多行\n正文")
        #expect(rec["user"] as? Bool == true)
        #expect(rec["port"] as? String == String(hub.port))

        // 插件把派活原文存在 bodies/<编号>.order.json：有原文的记 retryable（命令行派的、应用重启以前派的也算）
        try FileManager.default.createDirectory(at: Paths.dataDir.appendingPathComponent("bodies"), withIntermediateDirectories: true)
        try jsonBytes(["v": 1, "cmd": "new", "text": "多行\n正文"]).write(to: Paths.dataDir.appendingPathComponent("bodies/b-fa0e000001.order.json"))
        try jsonBytes(["notes": [["band": "b-fa0e000001", "updated": 2], ["band": "b-0123456789", "updated": 1]]]).write(to: Paths.journalFile)
        let notes = json(try await c.get("/api/notes").1)["notes"] as? [[String: Any]] ?? []
        #expect(notes[0]["retryable"] as? Bool == true && notes[1]["retryable"] == nil)

        // 重发：不带原文，带 retry_of，交给插件的 pigeon resend 从盘上读原文
        let re = try await c.post("/api/send", ["retry_of": "b-fa0e000001"])
        #expect(re.0 == 200)
        rec = try call()
        #expect(rec["args"] as? [String] == ["resend", "b-fa0e000001", "--json"])
        #expect(rec["user"] as? Bool == true)
        #expect(try await c.post("/api/send", ["retry_of": "b-0123456789"]).0 == 400, "没有原文")
        #expect(try await c.post("/api/send", ["retry_of": "b-unknown"]).0 == 400)

        // 页面查看任务全文，不能继承外部指挥的验证标记，也不能替它取回回信。
        #expect(try await c.get("/api/notes/b-fa0e000001").0 == 200)
        rec = try call()
        #expect(rec["args"] as? [String] == ["read", "b-fa0e000001", "--json", "--passive"])
        #expect(rec["user"] as? Bool == true)

        // 停下：交给插件的 pigeon stop
        let stop = try await c.post("/api/notes/b-0123456789/stop", [:])
        #expect(stop.0 == 200)
        #expect(try call()["args"] as? [String] == ["stop", "b-0123456789", "--json"])
        #expect(try await c.post("/api/notes/nope/stop", [:]).0 == 400)
        #expect(try await c.get("/api/notes/b-0123456789/stop").0 == 405)

        // 给已有对话发
        _ = try await c.post("/api/send", ["to": ["loft": "remote-control:env_1", "agent": "codex", "session": "sess-1"], "text": "hi"])
        #expect((try call()["args"] as? [String])?.starts(with: ["send", "--to=sess-1@remote-control:env_1"]) == true)

        // 不支持的对象
        let bad = try await c.post("/api/send", ["to": ["agent": "cursor"], "text": "x"])
        #expect(bad.0 == 501 && json(bad.1)["ok"] as? Bool == false)
        #expect(try await c.post("/api/send", ["to": ["agent": "codex"], "text": "  "]).0 == 400)

        // 函数接口
        let viaAPI = await withCheckedContinuation { cont in
            hub.send(jsonBytes(["to": ["agent": "codex", "session": "s9"], "text": "yo"])) { cont.resume(returning: $0) }
        }
        #expect(json(viaAPI)["band"] as? String == "b-fake000001")

        // 本机新开对话带上 cwd（频道派活时用）
        let withCwd = try await c.post("/api/send", ["to": ["loft": "local", "agent": "antigravity", "session": ""], "text": "听一下", "cwd": "/tmp/my-proj"])
        #expect(withCwd.0 == 200 && json(withCwd.1)["ok"] as? Bool == true)
        let cwdArgs = try call()["args"] as? [String] ?? []
        #expect(cwdArgs.contains("--agent=antigravity") && cwdArgs.contains("--cwd=/tmp/my-proj"))

        let mini = try await c.post("/api/send", ["to": ["agent": "minimax"], "text": "翻译\n正文"])
        #expect(mini.0 == 200 && json(mini.1)["ok"] as? Bool == true)
        rec = try call()
        #expect(rec["args"] as? [String] == ["new", "--loft=local", "--title=翻译", "--agent=minimax", "--stdin", "--json"])
        #expect(rec["user"] as? Bool == true && rec["localBin"] as? Bool == true)
        #expect(rec["stdin"] as? String == "翻译\n正文")
        #expect(try await c.post("/api/send", ["to": ["agent": "minimax", "session": "old"], "text": "续聊"]).0 == 400)
        #expect(try await c.post("/api/send", ["to": ["agent": "minimax", "loft": "remote"], "text": "跨机"]).0 == 400)
    }

    /// 对话频道里派的活：编号只经一次性的发送号交给插件，不进参数和环境变量
    @Test(.enabled(if: TestEnv.hasNode)) func sendCarriesChannelOrigin() async throws {
        let restore = simulateParent()
        defer { restore() }
        let hub = try await startHub()
        defer { hub.stop() }
        hub.pluginScriptsOverride = try fakePlugin(script: """
        import fs from 'node:fs';
        const ask = async send_id => { const r = await fetch(`http://127.0.0.1:${process.env.PIGEON_PORT}/api/send/origin`, { method: 'POST', body: JSON.stringify({ send_id }) }); return [r.status, await r.json()]; };
        const forged = await ask('made-up'), first = await ask(process.env.PIGEON_SEND_ID), again = await ask(process.env.PIGEON_SEND_ID);
        const { PIGEON_SEND_ID, ...env } = process.env;
        fs.mkdirSync(process.env.PIGEON_HOME, { recursive: true });
        fs.writeFileSync(process.env.PIGEON_HOME + '/fake-call.json', JSON.stringify({ forged: forged[0], first: first[0], origin: first[1].origin || null, again: again[0],
          outside: JSON.stringify([process.argv.slice(2), env]), user: process.env.PIGEON_FROM_AGENT, session: process.env.PIGEON_FROM_SESSION || '' }));
        console.log(JSON.stringify({ ok: true, band: 'b-fake000001', state: 'flying' }));
        """)
        let c = Client(port: hub.port)
        let call = { json(try Data(contentsOf: Paths.dataDir.appendingPathComponent("fake-call.json"))) }
        let id = "01900000-0000-7000-8000-00000000abcd", root = "01900000-0000-7000-8000-00000000dcba"
        let body: [String: Any] = ["to": ["loft": "local", "agent": "codex", "session": ""], "text": "看看"]
        func send(_ origin: Any?, session: String = "") async throws -> Int {
            var b = body
            b["to"] = ["loft": "local", "agent": "codex", "session": session]
            if let origin { b["origin"] = origin }
            return try await c.post("/api/send", b).0
        }

        for session in ["", "th-1"] {   // 新开、接着说
            #expect(try await send(["loft": "local", "agent": "codex", "session": id, "root": root], session: session) == 200)
            let rec = try call()
            #expect(rec["origin"] as? [String: String] == ["loft": "local", "agent": "codex", "session": id, "root": root])
            #expect(rec["forged"] as? Int == 404 && rec["first"] as? Int == 200 && rec["again"] as? Int == 404)
            #expect(rec["user"] as? String == "you" && rec["session"] as? String == "")
            #expect((rec["outside"] as? String)?.contains(id) == false, "不进参数和环境变量")
        }
        #expect(try await send(["agent": "codex", "session": id]) == 200)
        #expect(try call()["origin"] as? [String: String] == ["loft": "local", "agent": "codex", "session": id, "root": id])

        // 目录频道不带。写在正文、标题、收件人里的都不算
        var fake = body
        fake["text"] = "origin: \(id)"; fake["title"] = "{\"origin\":\"\(id)\"}"; fake["from"] = ["origin": ["agent": "codex", "session": id]]
        #expect(try await c.post("/api/send", fake).0 == 200)
        #expect(try call()["first"] as? Int == 404 && call()["origin"] is NSNull)

        // 格式不对的整件不发
        let ok: [String: Any] = ["loft": "local", "agent": "codex", "session": id, "root": id]
        let bad: [Any] = ["x", [id], [String: Any](), ok.merging(["agent": "you"]) { $1 }, ok.merging(["agent": "nobody"]) { $1 }, ok.merging(["session": ""]) { $1 },
                          ok.merging(["session": "../x"]) { $1 }, ok.merging(["session": id + "\n"]) { $1 }, ok.merging(["session": 1]) { $1 },
                          ok.merging(["root": "--root"]) { $1 }, ok.merging(["loft": "a\u{0}"]) { $1 }, ok.merging(["title": "冒充"]) { $1 },
                          ok.merging(["session": String(repeating: "x", count: 129)]) { $1 }]
        for o in bad { #expect(try await send(o) == 400, "\(o)") }
        #expect(try await c.get("/api/send/origin").0 == 405)
        #expect(hub.queue.sync { hub.pendingGrants.isEmpty })
    }

    @Test(.enabled(if: TestEnv.hasNode)) func noteFullDoesNotVerifyForParent() async throws {
        let restore = simulateParent()
        defer { restore() }
        // 模拟从发起验证的同一个 MCP 客户端启动应用，连回信内容也完全匹配。
        setenv("PIGEON_FROM_AGENT", "cursor", 1)
        setenv("PIGEON_FROM_SOURCE", "config", 1)
        setenv("PIGEON_FROM_PLACE", "config", 1)
        setenv("PIGEON_CHECK_CLIENT", "demo-client", 1)
        let band = "b-012345abcd", answer = "PIGEON-012345ABCDEF"
        let now = Int64(Date().timeIntervalSince1970 * 1000)
        let verification: [String: Any] = [
            "v": 1, "lead": "cursor", "agent": "opencode", "via": "mcp", "place": "config",
            "client": String(Ledger.sha(Data("demo-client".utf8)).prefix(16)),
            "expected": String(Ledger.sha(Data(answer.utf8)).prefix(16))
        ]
        let note: [String: Any] = [
            "band": band, "kind": "new", "state": "home", "created": now, "updated": now,
            "from": ["agent": "cursor", "loft": "local"], "to": ["agent": "opencode", "loft": "local"],
            "track": ["method": "acp"], "verification": verification
        ]
        try Settings.save(jsonBytes(["leads": [["agent": "cursor", "place": "config"]],
            "agents": ["cursor": ["added": ["at": 1, "places": ["config"]]],
                       "opencode": ["added": ["at": 1, "places": ["acp"]]]]]))
        let dir = Paths.dataDir.appendingPathComponent("answers")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        try Data(answer.utf8).write(to: dir.appendingPathComponent("\(band).md"))
        let before = jsonBytes(["notes": [note]])
        try before.write(to: Paths.journalFile)
        let hub = try await startHub()
        defer { hub.stop() }
        hub.pluginScriptsOverride = Paths.packageDir.appendingPathComponent("../plugin/scripts").standardizedFileURL
        let (status, body) = try await Client(port: hub.port).get("/api/notes/\(band)")
        #expect(status == 200 && json(body)["answer"] as? String == answer)
        let check = try #require(json(body)["verification"] as? [String: Any])
        #expect(check["retrieved"] == nil && check["matched"] == nil)
        #expect(try Data(contentsOf: Paths.journalFile) == before)
        let agents = try #require(Settings.object()["agents"] as? [String: [String: Any]])
        #expect(agents["cursor"]?["lastVerified"] == nil)
    }

    @Test(.enabled(if: TestEnv.hasNode)) func setupAndLocalLoftsRefresh() async throws {
        let hub = try await startHub()
        defer { hub.stop() }
        hub.pluginScriptsOverride = try fakePlugin(script: Self.recorder)
        // 假的 codex：说没登录（不去跑本机真的 codex）
        let fakeCodex = TestEnv.root.appendingPathComponent("fake-codex-\(UUID().uuidString)")
        try "#!/bin/sh\necho 'Not logged in'\nexit 1\n".write(to: fakeCodex, atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: fakeCodex.path)
        defer { try? FileManager.default.removeItem(at: fakeCodex) }
        let fakeCodexPath = fakeCodex.path
        hub.codexBinFinder = { fakeCodexPath }
        let c = Client(port: hub.port)

        let meta = hub.pluginScriptsOverride!.deletingLastPathComponent().appendingPathComponent(".claude-plugin")
        try FileManager.default.createDirectory(at: meta, withIntermediateDirectories: true)
        try #"{"name":"pigeon","version":"9.9.9"}"#.write(to: meta.appendingPathComponent("plugin.json"), atomically: true, encoding: .utf8)
        let (st1, setupData) = try await c.get("/api/setup")
        #expect(st1 == 200)
        let setup = json(setupData)
        #expect((setup["version"] as? [String: Any])?["plugin"] as? String == "9.9.9")
        let (stv, verData) = try await c.get("/api/version")
        #expect(stv == 200 && json(verData)["plugin"] as? String == "9.9.9")
        // Claude Code 里装的：没写 version 用 installPath 最后一段；老写法键是 pigeon、值是对象
        #expect(hub.versionInfo(installedPlugins: #"{"plugins":{"pigeon@pigeon":[{"installPath":"/c/pigeon/0.4.1"}]}}"#)["claudePlugin"] as? String == "0.4.1")
        #expect(hub.versionInfo(installedPlugins: #"{"pigeon":{"version":"0.2.0"}}"#)["claudePlugin"] as? String == "0.2.0")
        #expect(hub.versionInfo(installedPlugins: "")["claudePlugin"] as? String == "")
        #expect((setup["node"] as? [String: Any])?["ok"] as? Bool == true)
        #expect((setup["node"] as? [String: Any])?["manager"] is String)
        #expect(setup["claudePlugin"] != nil && setup["codexHooks"] != nil)
        // Codex 登录：找到了命令、没登录；临时 CODEX_HOME 里的空 auth.json 不能推翻官方探测结果
        let cx = setup["codex"] as? [String: Any] ?? [:]
        #expect(cx["found"] as? Bool == true && cx["bin"] as? String == fakeCodexPath)
        #expect(cx["loggedIn"] as? Bool == false && cx["via"] as? String == "cli")
        let auth = Paths.codexHome.appendingPathComponent("auth.json")
        try FileManager.default.createDirectory(at: Paths.codexHome, withIntermediateDirectories: true)
        try "{}".write(to: auth, atomically: true, encoding: .utf8)
        defer { try? FileManager.default.removeItem(at: auth) }
        let cx2 = json(try await c.get("/api/setup").1)["codex"] as? [String: Any] ?? [:]
        #expect(cx2["loggedIn"] as? Bool == false && cx2["via"] as? String == "cli")
        hub.codexBinFinder = { nil }
        let cx3 = json(try await c.get("/api/setup").1)["codex"] as? [String: Any] ?? [:]
        #expect(cx3["found"] as? Bool == false)

        let (st2, localData) = try await c.post("/api/lofts/local", [String: Any]())
        #expect(st2 == 200 && json(localData)["ok"] as? Bool == true)
        let rec = json(try Data(contentsOf: Paths.dataDir.appendingPathComponent("fake-call.json")))
        #expect(rec["args"] as? [String] == ["lofts"])

        // 过程：编号或 run 的 id 交给 pigeon trail；别的不认
        let (st3, _) = try await c.get("/api/trail/b-12345678")
        #expect(st3 == 200)
        #expect(json(try Data(contentsOf: Paths.dataDir.appendingPathComponent("fake-call.json")))["args"] as? [String] == ["trail", "b-12345678", "--json"])
        let (st4, _) = try await c.get("/api/trail/pg-mx00dcu3nzqw")
        #expect(st4 == 200)
        let (st5, _) = try await c.get("/api/trail/..%2Fx")
        #expect(st5 == 400)
    }

    @Test(.enabled(if: TestEnv.hasNode)) func refreshRunsLoftsCommand() async throws {
        let hub = try await startHub()
        defer { hub.stop() }
        hub.pluginScriptsOverride = try fakePlugin(script: Self.recorder)
        let (st, data) = try await Client(port: hub.port).post("/api/lofts/refresh", [String: Any]())
        #expect(st == 200 && json(data)["ok"] as? Bool == true)
        let rec = json(try Data(contentsOf: Paths.dataDir.appendingPathComponent("fake-call.json")))
        #expect(rec["args"] as? [String] == ["lofts", "--refresh"])

        hub.pluginScriptsOverride = try fakePlugin(script: "console.error('不行'); process.exit(3);")
        let fail = try await Client(port: hub.port).post("/api/lofts/refresh", [String: Any]())
        #expect(json(fail.1)["ok"] as? Bool == false && json(fail.1)["error"] as? String == "不行")
    }

    @Test func openUsesInjectedOpener() async throws {
        let hub = try await startHub()
        defer { hub.stop() }
        let calls = Box<[[String]]>([])
        hub.opener = { args in calls.mutate { $0.append(args) }; return (true, "") }
        let c = Client(port: hub.port)
        let r = try await c.post("/api/open", ["loft": "local", "agent": "codex", "session": "abc"])
        #expect(json(r.1)["ok"] as? Bool == true && calls.value == [["codex://threads/abc"]])
        #expect(try await c.post("/api/open", ["agent": "codex", "session": "a b"]).0 == 400)
    }

    @Test func taskNotificationOrigin() throws {
        var watch = Watch()
        for agent in ["you", "claude", "cursor"] {
            let event: [String: Any] = ["hook_event_name": "PigeonRun", "task_id": "pg-\(agent)"]
            _ = watch.ingest(event.merging(["phase": "start", "from": ["loft": "local", "agent": agent]]) { $1 },
                             notify: NotifyPrefs(), watching: false)
            #expect(watch.snapshot.inFlight.first?.from.agent == agent)
            let done = event.merging(["phase": "end", "status": "done"]) { $1 }
            let result = watch.ingest(done, notify: NotifyPrefs(), watching: false)
            let alert = try #require(result)
            #expect(alert.focusClaude == (agent == "claude"))
            #expect(alert.title.contains(Watch.Party.agentName(agent)))
        }
    }

    @Test func taskOriginsAndLinks() async throws {
        let id = "pg-test1234", band = "b-1122334455"
        let now = Int64(Date().timeIntervalSince1970 * 1000)
        let origin = ["agent": "codex", "loft": "local", "session": "source", "title": "上游", "cwd": "/tmp/source"]
        let links: [String: Any] = ["from": origin, "chain": "b-0123456789", "parent_id": "pg-parent01",
                                    "retry_of": "pg-original", "count": 3]
        let run = links.merging(["id": id, "status": "running", "started": now, "title": "下游", "thread": "worker"]) { $1 }
        let note = links.merging(["band": band, "state": "flying", "reply_to": "b-9988776655", "updated": now,
                                  "to": ["agent": "deepseek", "cwd": "/tmp/target"]]) { $1 }
        let result = Runner.Result(status: 0, stdout: jsonBytes(note), stderr: Data(), timedOut: false)
        let sent = json(Hub.interpretSend(result).1)
        #expect(sent["parent_id"] as? String == "pg-parent01" && sent["reply_to"] as? String == "b-9988776655")
        #expect(sent["chain"] as? String == "b-0123456789" && sent["retry_of"] as? String == "pg-original")
        for dir in [Paths.runsDir, Paths.runningDir] {
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        }
        try jsonBytes(run).write(to: Paths.runsDir.appendingPathComponent("\(id).meta.json"))
        try Data().write(to: Paths.runningDir.appendingPathComponent("\(getpid()).\(id)"))
        try jsonBytes(["notes": [note]]).write(to: Paths.journalFile)
        let hub = try await startHub()
        defer { hub.stop() }
        let c = Client(port: hub.port)
        func snapshot() async -> Watch.Snapshot {
            await withCheckedContinuation { cont in hub.currentSnapshot { cont.resume(returning: $0) } }
        }
        let initial = await snapshot()
        #expect(initial.inFlight.count == 2)
        let task = try #require(initial.running.first?.run)
        #expect(task.from.agent == "codex" && task.from.session == "source" && task.from.cwd == "/tmp/source")
        #expect(task.to.session == "worker" && task.links.count == 3)
        #expect(initial.notes.first?.links.replyTo == "b-9988776655")
        #expect(initial.notes.first?.to.cwd == "/tmp/target")
        for (path, key) in [("/api/runs", "runs"), ("/api/runs/\(id)/full", ""), ("/api/notes", "notes")] {
            let body = json(try await c.get(path).1)
            let item = key.isEmpty ? body : (body[key] as? [[String: Any]])?.first ?? [:]
            #expect(item["from"] as? [String: String] == origin)
            #expect(item["chain"] as? String == "b-0123456789" && item["count"] as? Int == 3)
            #expect(item["parent_id"] as? String == "pg-parent01" && item["retry_of"] as? String == "pg-original")
            if key == "notes" {
                #expect(item["reply_to"] as? String == "b-9988776655")
                #expect((item["to"] as? [String: String])?["cwd"] == "/tmp/target")
            }
        }

        // 先等到 detect 首帧，再发两种事件，验证 SSE 保留整个 payload。
        let (stream, _) = try await c.session.bytes(from: URL(string: "http://127.0.0.1:\(hub.port)/events")!)
        defer { stream.task.cancel() }
        let start = links.merging(["hook_event_name": "PigeonRun", "task_id": "pg-next1234", "phase": "start", "title": "下一件"]) { $1 }
        let progress = note.merging(["hook_event_name": "PigeonNote"]) { $1 }
        var events = [start, progress]
        for try await line in stream.lines {
            if line.hasPrefix(": ping") { break }
            guard line.hasPrefix("data: ") else { continue }
            let frame = json(Data(line.dropFirst(6).utf8))
            if frame["type"] as? String == "detect" {
                for event in events { #expect(try await c.post("/ev", event).0 == 204) }
            } else if frame["type"] as? String == "hook" {
                let expected = events.removeFirst()
                #expect((frame["payload"] as? NSDictionary)?.isEqual(to: expected) == true)
                if events.isEmpty { break }
            }
        }
        #expect(events.isEmpty)
        #expect(hub.queue.sync { hub.lastHookAt == nil })
        _ = try await c.post("/ev", ["hook_event_name": "PigeonRun", "task_id": "pg-next1234", "phase": "thread", "thread_id": "new-worker"])
        _ = try await c.post("/ev", ["hook_event_name": "PigeonRun", "task_id": "pg-next1234", "phase": "end", "status": "done", "summary": "好了"])
        _ = try await c.post("/ev", ["hook_event_name": "PigeonRun", "task_id": id, "phase": "end", "status": "stopped"])
        _ = try await c.post("/ev", ["hook_event_name": "PigeonNote", "band": band, "state": "lost"])
        _ = try await c.post("/ev", ["hook_event_name": "PigeonNote", "band": band, "state": "home", "retry_of": ""])
        let done = await snapshot()
        #expect(done.inFlight.isEmpty && done.replies.count == 2)
        let reply = try #require(done.replies.first { $0.band == "pg-next1234" })
        #expect(reply.from.session == "source" && reply.from.title == "上游" && reply.to.session == "new-worker")
        #expect(reply.answer == "好了" && reply.links.parentID == "pg-parent01")
        let late = try #require(done.replies.first { $0.band == band })
        #expect(late.links.replyTo == "b-9988776655" && late.links.retryOf == "pg-original")
        #expect(late.from.agent == "codex" && late.links.chain == "b-0123456789")
        #expect(late.to.cwd == "/tmp/target")
    }

    @Test func runsAndAutostartEndpoints() async throws {
        let fm = FileManager.default
        try fm.createDirectory(at: Paths.runsDir, withIntermediateDirectories: true)
        try fm.createDirectory(at: Paths.runningDir, withIntermediateDirectories: true)
        defer {
            try? fm.removeItem(at: Paths.runsDir)
            try? fm.removeItem(at: Paths.runningDir)
        }
        try jsonBytes(["id": "pg-done", "title": "已完成", "kind": "review", "status": "done", "started": 1000, "ended": 2000, "updated": 2000])
            .write(to: Paths.runsDir.appendingPathComponent("pg-done.meta.json"))
        try jsonBytes(["id": "pg-stale", "title": "中断了", "kind": "code", "status": "running", "started": 3000, "updated": 3000])
            .write(to: Paths.runsDir.appendingPathComponent("pg-stale.meta.json"))
        let deadLock = Paths.runningDir.appendingPathComponent("999999.pg-stale")
        try Data("3000".utf8).write(to: deadLock)
        try jsonBytes(["id": "pg-live", "title": "还在跑", "kind": "code", "status": "running", "started": 4000, "updated": 4000])
            .write(to: Paths.runsDir.appendingPathComponent("pg-live.meta.json"))
        let pid = ProcessInfo.processInfo.processIdentifier
        let liveLock = Paths.runningDir.appendingPathComponent("\(pid).pg-live")
        try Data("4000".utf8).write(to: liveLock)

        let hub = try await startHub()
        defer { hub.stop() }
        let c = Client(port: hub.port)

        let (stRuns, runsData) = try await c.get("/api/runs")
        #expect(stRuns == 200)
        let runs = json(runsData)["runs"] as? [[String: Any]] ?? []
        let byID = Dictionary(uniqueKeysWithValues: runs.compactMap { r in (r["id"] as? String).map { ($0, r) } })
        #expect(byID["pg-done"]?["status"] as? String == "done")
        #expect(byID["pg-stale"]?["status"] as? String == "stopped", "没人占位的“在跑”记成已停止，不算失败")
        #expect(byID["pg-live"]?["status"] as? String == "running")
        #expect(!fm.fileExists(atPath: deadLock.path))
        #expect(fm.fileExists(atPath: liveLock.path))

        let (stAuto, autoData) = try await c.get("/api/autostart")
        #expect(stAuto == 200)
        let auto = json(autoData)
        #expect(auto["supported"] as? Bool == false && auto["enabled"] as? Bool == false)
    }

    /// 停下、重发一件 run：交给插件的 pigeon stop / pigeon resend --background；有派活原文的才算能重发
    @Test(.enabled(if: TestEnv.hasNode)) func runStopAndResend() async throws {
        let restore = simulateParent()
        defer { restore() }
        let fm = FileManager.default
        try fm.createDirectory(at: Paths.runsDir, withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: Paths.runsDir) }
        let id = "pg-mx00stop01"
        try jsonBytes(["id": id, "title": "挂着", "kind": "code", "status": "done", "started": 1000, "updated": 2000])
            .write(to: Paths.runsDir.appendingPathComponent("\(id).meta.json"))
        let hub = try await startHub()
        defer { hub.stop() }
        hub.pluginScriptsOverride = try fakePlugin(script: Self.recorder)
        let c = Client(port: hub.port)
        let call = { json(try Data(contentsOf: Paths.dataDir.appendingPathComponent("fake-call.json"))) }

        #expect(try await c.post("/api/runs/\(id)/stop", [:]).0 == 200)
        #expect(try call()["args"] as? [String] == ["stop", id, "--json"])
        #expect(try await c.get("/api/runs/\(id)/stop").0 == 405)
        #expect(try await c.post("/api/runs/pg-mx00nothere/stop", [:]).0 == 404)

        // 没有原文：不能重发，列表里也不标 retryable
        #expect(try await c.post("/api/runs/\(id)/resend", [:]).0 == 400)
        var runs = json(try await c.get("/api/runs").1)["runs"] as? [[String: Any]] ?? []
        #expect(runs.first?["retryable"] == nil)
        try jsonBytes(["v": 1, "cmd": "run", "text": "一直跑", "args": ["kind": "code"]]).write(to: Paths.runsDir.appendingPathComponent("\(id).order.json"))
        runs = json(try await c.get("/api/runs").1)["runs"] as? [[String: Any]] ?? []
        #expect(runs.first?["retryable"] as? Bool == true)
        #expect(try await c.post("/api/runs/\(id)/resend", [:]).0 == 200)
        #expect(try call()["args"] as? [String] == ["resend", id, "--background", "--json"])
        #expect(try call()["user"] as? Bool == true)
    }

    /// 派活产出：全文读 runs 目录里的三个文件；文件、在访达里显示只认 meta 里列着的路径；复制交给插件的 pigeon outputs copy
    @Test func runOutputsEndpoints() async throws {
        let fm = FileManager.default
        let id = "pg-mx00out1abcd"
        let box = Paths.dataDir.appendingPathComponent("outputs/\(id)"), proj = TestEnv.root.appendingPathComponent("proj/.local/generated")
        try fm.createDirectory(at: box, withIntermediateDirectories: true)
        try fm.createDirectory(at: proj, withIntermediateDirectories: true)
        try fm.createDirectory(at: Paths.runsDir, withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: Paths.runsDir); try? fm.removeItem(at: box.deletingLastPathComponent()); try? fm.removeItem(at: TestEnv.root.appendingPathComponent("proj")) }
        let png = Data([0x89, 0x50, 0x4E, 0x47, 1, 2, 3])
        let inbox = box.appendingPathComponent("icon.png"), copied = proj.appendingPathComponent("icon.png")
        let secret = TestEnv.root.appendingPathComponent("proj/secret.txt"), page = box.appendingPathComponent("x.html")
        try png.write(to: inbox); try png.write(to: copied)
        try Data("别给看".utf8).write(to: secret); try Data("<script>1</script>".utf8).write(to: page)
        try jsonBytes(["id": id, "title": "画图标", "kind": "image", "status": "done", "cwd": TestEnv.root.appendingPathComponent("proj").path, "thread": "th-1", "summary": "画好了",
                       "files": [copied.path], "outputs": [inbox.path, page.path], "copied": [copied.path], "raw": [String](), "out_dir": box.path])
            .write(to: Paths.runsDir.appendingPathComponent("\(id).meta.json"))
        try Data("# 任务\n画一个图标，不要文字".utf8).write(to: Paths.runsDir.appendingPathComponent("\(id).brief.md"))
        try Data("画好了，放在 .local/generated/icon.png".utf8).write(to: Paths.runsDir.appendingPathComponent("\(id).last.md"))

        // 设置 → 数据里“派活生成的图”只数复制进项目的那份，收件箱里的不算
        #expect(DataReset.imagesItem().json["paths"] as? [String] == [proj.path])

        let hub = try await startHub()
        let port = hub.port
        defer { hub.stop() }
        let calls = Box<[[String]]>([])
        hub.opener = { args in calls.mutate { $0.append(args) }; return (true, "") }
        let c = Client(port: port)
        let q = { (p: String) in p.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "" }

        // 全文
        let (st1, d1) = try await c.get("/api/runs/\(id)/full")
        let full = json(d1)
        #expect(st1 == 200 && full["ok"] as? Bool == true && full["kind"] as? String == "image")
        #expect(full["brief"] as? String == "# 任务\n画一个图标，不要文字" && full["answer"] as? String == "画好了，放在 .local/generated/icon.png")
        #expect(full["copied"] as? [String] == [copied.path] && full["raw"] as? [String] == [] && full["summary"] as? String == "画好了")
        #expect(try await c.post("/api/runs/\(id)/full", [String: Any]()).0 == 405)
        #expect(try await c.get("/api/runs/pg-nosuchrun00/full").0 == 404)
        #expect(try await c.get("/api/runs/b-12345678/full").0 == 400)
        #expect(try await c.get("/api/runs/..%2F..%2Fx/full").0 == 400)
        #expect(try await c.get("/api/runs/\(id)/nope").0 == 404)

        // 文件：列着的给，按扩展名给类型、不缓存；没列着的、绕路的都 404；html 不当页面给
        var r = URLRequest(url: URL(string: "http://127.0.0.1:\(port)/api/runs/\(id)/file?p=\(q(inbox.path))")!)
        let (img, resp) = try await c.session.data(for: r)
        let http = resp as! HTTPURLResponse
        #expect(http.statusCode == 200 && img == png)
        #expect(http.value(forHTTPHeaderField: "Content-Type") == "image/png" && http.value(forHTTPHeaderField: "Cache-Control") == "no-store")
        #expect(http.value(forHTTPHeaderField: "Content-Security-Policy")?.contains("sandbox") == true)
        #expect(try await c.get("/api/runs/\(id)/file?p=\(q(copied.path))").0 == 200)
        #expect(try await c.get("/api/runs/\(id)/file?p=\(q(secret.path))").0 == 404)
        #expect(try await c.get("/api/runs/\(id)/file?p=\(q(box.path + "/../../../proj/secret.txt"))").0 == 404)
        #expect(try await c.get("/api/runs/\(id)/file").0 == 404)
        r = URLRequest(url: URL(string: "http://127.0.0.1:\(port)/api/runs/\(id)/file?p=\(q(page.path))")!)
        let (_, pageResp) = try await c.session.data(for: r)
        #expect((pageResp as! HTTPURLResponse).value(forHTTPHeaderField: "Content-Type") == "application/octet-stream")
        try fm.removeItem(at: copied)
        #expect(try await c.get("/api/runs/\(id)/file?p=\(q(copied.path))").0 == 404, "列着但已经删了")

        // 在访达里显示：列着的文件、收件箱目录可以；别的不行
        let rv = try await c.post("/api/runs/\(id)/reveal", ["path": inbox.path])
        #expect(rv.0 == 200 && json(rv.1)["ok"] as? Bool == true)
        #expect(try await c.post("/api/runs/\(id)/reveal", ["path": box.path]).0 == 200)
        #expect(try await c.post("/api/runs/\(id)/reveal", ["path": secret.path]).0 == 404)
        #expect(try await c.post("/api/runs/\(id)/reveal", ["path": copied.path]).0 == 404, "文件不在了")
        #expect(try await c.get("/api/runs/\(id)/reveal").0 == 405)
        #expect(calls.value == [["-R", inbox.path], ["-R", box.path]])

        // 复制到项目：跑 pigeon outputs copy <编号> --json，原样回它的 JSON
        guard TestEnv.hasNode else { return }
        hub.pluginScriptsOverride = try fakePlugin(script: """
        import fs from 'node:fs';
        fs.mkdirSync(process.env.PIGEON_HOME, { recursive: true });
        fs.writeFileSync(process.env.PIGEON_HOME + '/fake-call.json', JSON.stringify({ args: process.argv.slice(2) }));
        if (process.argv[4] === 'pg-mx00out1abcd') console.log(JSON.stringify({ ok: true, copied: ['/p/a.png'], files: ['/p/a.png'] }));
        else { console.log(JSON.stringify({ ok: false, error: '没有收件箱' })); process.exit(1); }
        """)
        let (st2, d2) = try await c.post("/api/runs/\(id)/copy", [String: Any]())
        #expect(st2 == 200 && json(d2)["copied"] as? [String] == ["/p/a.png"])
        #expect(json(try Data(contentsOf: Paths.dataDir.appendingPathComponent("fake-call.json")))["args"] as? [String] == ["outputs", "copy", id, "--json"])
        #expect(try await c.get("/api/runs/\(id)/copy").0 == 405)
        #expect(try await c.post("/api/runs/pg-nosuchrun00/copy", [String: Any]()).0 == 404, "没有 meta 不去跑命令")
    }

    @Test func mcpInstallAndHTTPEndpoints() async throws {
        let fm = FileManager.default
        let codexFile = MCPInstall.Client.codex.configFile
        let agyFile = MCPInstall.Client.antigravity.configFile
        let cursorFile = MCPInstall.Client.cursor.configFile
        try? fm.removeItem(at: codexFile)
        try? fm.removeItem(at: agyFile)
        try? fm.removeItem(at: cursorFile)
        try? fm.removeItem(at: MCPInstall.wrapperURL)

        // 已有注释、其他 MCP、项目表都要原样保留
        try fm.createDirectory(at: codexFile.deletingLastPathComponent(), withIntermediateDirectories: true)
        let initialToml = """
        # keep comment
        [mcp_servers.node_repl]
        command = "node"

        [projects."/tmp/demo"]
        trust_level = "trusted"
        """
        try Data(initialToml.utf8).write(to: codexFile)

        try fm.createDirectory(at: cursorFile.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data(#"{"mcpServers":{"other":{"command":"echo"}}}"#.utf8).write(to: cursorFile)

        // 改配置交给插件的 pigeon agents（只加只删、记台账），用仓库里那份脚本
        let scripts = Paths.packageDir.appendingPathComponent("../plugin/scripts").standardizedFileURL
        guard TestEnv.hasNode else { return }

        let hub = try await startHub()
        hub.pluginScriptsOverride = scripts
        defer { hub.stop() }
        let c = Client(port: hub.port)

        let (stGet, getData) = try await c.get("/api/mcp")
        #expect(stGet == 200)
        let clients0 = json(getData)["clients"] as? [String: Any]
        #expect((clients0?["codex"] as? [String: Any])?["installed"] as? Bool == false)
        #expect((clients0?["cursor"] as? [String: Any])?["installed"] as? Bool == false)

        // 安装 codex / antigravity / cursor
        let (stCodexOn, codexOn) = try await c.post("/api/mcp", ["client": "codex", "enable": true])
        #expect(stCodexOn == 200)
        #expect(((json(codexOn)["clients"] as? [String: Any])?["codex"] as? [String: Any])?["installed"] as? Bool == true)
        let savedToml = try String(contentsOf: codexFile, encoding: .utf8)
        #expect(savedToml.contains("# keep comment"))
        #expect(savedToml.contains("[mcp_servers.node_repl]"))
        #expect(savedToml.contains("[projects.\"/tmp/demo\"]"))
        #expect(savedToml.contains("[mcp_servers.pigeon]"))
        #expect(fm.isExecutableFile(atPath: MCPInstall.wrapperURL.path))

        let (stAgyOn, _) = try await c.post("/api/mcp", ["client": "antigravity", "enable": true])
        #expect(stAgyOn == 200)
        let agyObj = json(try Data(contentsOf: agyFile))
        #expect(((agyObj["mcpServers"] as? [String: Any])?["pigeon"] as? [String: Any])?["args"] as? [String] == ["--client", "antigravity", "--place", "config"])

        let (stCurOn, _) = try await c.post("/api/mcp", ["client": "cursor", "enable": true])
        #expect(stCurOn == 200)
        let curObj = json(try Data(contentsOf: cursorFile))
        let curServers = curObj["mcpServers"] as? [String: Any]
        #expect(curServers?["other"] != nil && curServers?["pigeon"] != nil)

        // 卸载 codex & cursor：原有内容完好
        #expect(try await c.post("/api/mcp", ["client": "codex", "enable": false]).0 == 200)
        let afterToml = try String(contentsOf: codexFile, encoding: .utf8)
        #expect(!afterToml.contains("[mcp_servers.pigeon]"))
        #expect(afterToml.contains("[mcp_servers.node_repl]"))
        #expect(afterToml.contains("[projects.\"/tmp/demo\"]"))

        #expect(try await c.post("/api/mcp", ["client": "cursor", "enable": false]).0 == 200)
        let curAfter = json(try Data(contentsOf: cursorFile))["mcpServers"] as? [String: Any]
        #expect(curAfter?["other"] != nil && curAfter?["pigeon"] == nil)
        // 去掉后文件和加之前逐字节一样，每次改动都记在台账里
        #expect(try String(contentsOf: cursorFile, encoding: .utf8) == #"{"mcpServers":{"other":{"command":"echo"}}}"#)
        #expect(try String(contentsOf: codexFile, encoding: .utf8) == initialToml)
        let (stCh, chData) = try await c.get("/api/changes")
        #expect(stCh == 200)
        #expect((json(chData)["changes"] as? [Any])?.count == 5)
        let (stAg, agData) = try await c.get("/api/agents")
        #expect(stAg == 200)
        let ids = (json(agData)["agents"] as? [[String: Any]] ?? []).compactMap { $0["id"] as? String }
        #expect(ids.contains("gemini") && ids.contains("codex"))
        #expect(try await c.post("/api/agents/plan", ["agent": "--evil"]).0 == 400)
        #expect(try await c.get("/api/changes/../../x").0 == 404)

        // 非法 client 与损坏的 JSON 均回 400 且不覆盖
        #expect(try await c.post("/api/mcp", ["client": "bogus", "enable": true]).0 == 400)
        try Data("{bad-json".utf8).write(to: cursorFile)
        #expect(try await c.post("/api/mcp", ["client": "cursor", "enable": true]).0 == 400)
        #expect(try String(contentsOf: cursorFile, encoding: .utf8) == "{bad-json")
    }
}

/// 测试里在回调和测试之间共享的小盒子
final class Box<T: Sendable>: @unchecked Sendable {
    private let lock = NSLock()
    private var v: T
    init(_ v: T) { self.v = v }
    var value: T { lock.lock(); defer { lock.unlock() }; return v }
    func mutate(_ f: (inout T) -> Void) { lock.lock(); f(&v); lock.unlock() }
}

extension HubHTTPTests {
    /// 设置留在内存里，但别处改了文件（命令行、手改）要读到新的
    @Test func settingsCacheFollowsFile() throws {
        #expect(Settings.object().isEmpty)
        #expect(Settings.hotkeyEnabled())
        #expect(Settings.hotkeySpec() == .defaultSpec)
        try Settings.save(Data(#"{"perch":{"notch":false,"hotkey":false,"hotkeySpec":"cmd+shift+p"}}"#.utf8))
        #expect(!Settings.notchEnabled())
        #expect(!Settings.hotkeyEnabled())
        #expect(Settings.hotkeySpec().raw == "shift+cmd+p")
        #expect(Settings.hotkeySpec().displayLabel == "⇧ ⌘ P")
        // 绕过 Settings 直接改文件
        try Data(#"{"perch":{"notch":true},"lead":"x"}"#.utf8).write(to: Paths.settingsFile, options: .atomic)
        #expect(Settings.notchEnabled())
        #expect(Settings.object()["lead"] as? String == "x")
        // 刘海的外观：没写过是空串（应用用默认），写了什么读到什么
        #expect(Settings.notchLook() == ("", "", "", "", ""))
        try Settings.save(Data(#"{"perch":{"light":"pixel","lightWhen":"active","ears":"urgent","shape":"island","expandedWidth":"compact"}}"#.utf8))
        #expect(Settings.notchLook() == ("pixel", "active", "urgent", "island", "compact"))
        try FileManager.default.removeItem(at: Paths.settingsFile)
        #expect(Settings.object().isEmpty)
        #expect(String(decoding: Settings.load(), as: UTF8.self) == "{}")
    }

    @Test func settingsReadsNotchBarsAsWritten() throws {
        defer { try? FileManager.default.removeItem(at: Paths.settingsFile) }
        #expect(Settings.notchBars() == nil)
        try Settings.save(Data(##"{"perch":{"bars":[{"a":"codex","on":false,"c":"#FF7EB6"},"原样保留",{"a":"claude"}]}}"##.utf8))
        let bars = try #require(Settings.notchBars() as? [Any])
        #expect(bars.count == 3)
        let first = try #require(bars.first as? [String: Any])
        #expect(first["a"] as? String == "codex")
        #expect(first["on"] as? Bool == false)
        #expect(first["c"] as? String == "#FF7EB6")
        #expect(bars.dropFirst().first as? String == "原样保留")
        #expect(bars.last as? [String: String] == ["a": "claude"])
        try Data(#"{"perch":{"bars":"坏值"}}"#.utf8).write(to: Paths.settingsFile, options: .atomic)
        #expect(Settings.notchBars() as? String == "坏值")
    }

    @Test func storageSettingsValidationAndMoveContract() async throws {
        defer { try? FileManager.default.removeItem(at: Paths.settingsFile) }
        let hub = try await startHub()
        defer { hub.stop() }
        let c = Client(port: hub.port)

        // PATCH /api/settings 拒绝相对路径、顶层目录（~/Desktop）和系统目录（/）
        for bad in ["relative/dir", "~/Desktop", "/", "~other/pigeon"] {
            let (st1, d1) = try await c.request("PATCH", "/api/settings", body: jsonBytes(["storage": ["dataDir": bad]]))
            #expect(st1 == 400, "PATCH dataDir=\(bad) 应返回 400")
            #expect(json(d1)["error"] as? String != nil)
            let (st2, d2) = try await c.request("PUT", "/api/settings", body: jsonBytes(["storage": ["tmpDir": bad]]))
            #expect(st2 == 400, "PUT tmpDir=\(bad) 应返回 400")
            #expect(json(d2)["error"] as? String != nil)
        }

        // 合法的新路径（不存在）允许保存
        let okTmp = TestEnv.root.appendingPathComponent("ok-tmp-\(UUID().uuidString)").path
        let (stOk, _) = try await c.request("PATCH", "/api/settings", body: jsonBytes(["storage": ["tmpDir": okTmp]]))
        #expect(stOk == 200)

        // POST /api/storage/move 拒绝带 from 或缺 to
        let (stFrom, dFrom) = try await c.post("/api/storage/move", ["from": "/a", "to": "/b"])
        #expect(stFrom == 400)
        #expect((json(dFrom)["error"] as? String)?.isEmpty == false)
        let (stNeed, dNeed) = try await c.post("/api/storage/move", [:])
        #expect(stNeed == 400)
        #expect((json(dNeed)["error"] as? String)?.isEmpty == false)

        // 全局搬家标记存在（活进程）时：
        // - GET /api/storage/move 返回正在搬和进度
        // - PUT /api/dispatch 拒绝写入（409）
        // - 别的设置开关（notify.done）PATCH 照常成功且不覆盖 storage.dataDir
        // - 不带匹配 X-Pigeon-Move-Token 的 PATCH/PUT 试图改 storage.dataDir 被拒（409）
        let fm = FileManager.default
        let marker = Paths.movingMarkerURL
        try fm.createDirectory(at: marker.deletingLastPathComponent(), withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: marker) }
        let aliveNowMs = Int64(Date().timeIntervalSince1970 * 1000)
        try jsonBytes([
            "version": 1, "pid": Int(getpid()), "host": Paths.localHostname(),
            "token": "tok-test-123", "startedAt": aliveNowMs, "updatedAt": aliveNowMs,
            "from": Paths.dataDir.path, "to": TestEnv.root.appendingPathComponent("next-dir").path,
            "phase": "moving", "done": 3, "total": 10,
        ]).write(to: marker)

        let (stProg, dProg) = try await c.get("/api/storage/move")
        #expect(stProg == 200)
        #expect(json(dProg)["running"] as? Bool == true)
        #expect(json(dProg)["done"] as? Int == 3)
        #expect(json(dProg)["total"] as? Int == 10)

        let (stDisp, dDisp) = try await c.request("PUT", "/api/dispatch", body: jsonBytes(["text": "搬家时不能写"]))
        #expect(stDisp == 409)
        #expect(json(dDisp)["code"] as? String == "storage_moving")

        // 别的开关 PATCH 照常成功
        let (stOther, _) = try await c.request("PATCH", "/api/settings", body: jsonBytes(["notify": ["done": false]]))
        #expect(stOther == 200)

        // 没带搬家 token 试图改 storage.dataDir 被拒
        let targetDir = TestEnv.root.appendingPathComponent("blocked-dir-\(UUID().uuidString)").path
        let (stBlocked, dBlocked) = try await c.request("PATCH", "/api/settings", body: jsonBytes(["storage": ["dataDir": targetDir]]))
        #expect(stBlocked == 409)
        #expect(json(dBlocked)["code"] as? String == "move_in_progress")

        // 已有搬家进行中时，再调 POST /api/storage/move 也回 409
        let (stDup, _) = try await c.post("/api/storage/move", ["to": targetDir])
        #expect(stDup == 409)
    }

    /// #9：X-Pigeon-Move-Token 只在 saving_settings 阶段有效，rolling_back / moving 阶段即便令牌对也拒绝（409）
    /// 小问题 1：搬家期间 POST /api/data/reset 被拒（409）且不删搬家标记
    @Test func moveTokenOnlyValidDuringSavingSettingsAndResetBlockedWhileMoving() async throws {
        defer { try? FileManager.default.removeItem(at: Paths.settingsFile) }
        let hub = try await startHub()
        defer { hub.stop() }
        let c = Client(port: hub.port)
        let fm = FileManager.default
        let marker = Paths.movingMarkerURL
        try fm.createDirectory(at: marker.deletingLastPathComponent(), withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: marker) }

        let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
        let targetDir = TestEnv.root.appendingPathComponent("tok-target-\(UUID().uuidString)").path

        func writeMarker(phase: String) throws {
            try jsonBytes([
                "version": 1, "pid": Int(getpid()), "host": ProcessInfo.processInfo.hostName,
                "token": "tok-phase-test", "startedAt": nowMs, "updatedAt": nowMs,
                "from": Paths.dataDir.path, "to": targetDir,
                "phase": phase, "done": 1, "total": 1,
            ]).write(to: marker)
        }
        func patchWithToken(_ dir: String) async throws -> (Int, Data) {
            var r = URLRequest(url: URL(string: "http://127.0.0.1:\(hub.port)/api/settings")!)
            r.httpMethod = "PATCH"
            r.httpBody = jsonBytes(["storage": ["dataDir": dir]])
            r.setValue("application/json", forHTTPHeaderField: "Content-Type")
            r.setValue("tok-phase-test", forHTTPHeaderField: "X-Pigeon-Move-Token")
            let (d, resp) = try await c.session.data(for: r)
            return ((resp as! HTTPURLResponse).statusCode, d)
        }

        // moving 阶段带正确令牌也必须拒绝
        try writeMarker(phase: "moving")
        #expect(try await patchWithToken(targetDir).0 == 409)

        // rolling_back 阶段带正确令牌也必须拒绝
        try writeMarker(phase: "rolling_back")
        #expect(try await patchWithToken(targetDir).0 == 409)

        // 搬家期间 POST /api/data/reset 必须拒绝（409）且不删标记
        let (stReset, _) = try await c.post("/api/data/reset", ["confirm": "reset"])
        #expect(stReset == 409)
        #expect(fm.fileExists(atPath: marker.path))

        // saving_settings 阶段带正确令牌允许写入
        try writeMarker(phase: "saving_settings")
        #expect(try await patchWithToken(targetDir).0 == 200)
    }

    /// #8：应用开着时发现搬家标记已死，PUT /api/dispatch 拒绝写入并触发恢复，恢复完后数据回到旧目录且写入放行
    @Test func appTriggersRecoveryOnDeadMarkerAndBlocksWritesUntilDone() async throws {
        defer { try? FileManager.default.removeItem(at: Paths.settingsFile) }
        let hub = try await startHub()
        defer { hub.stop() }
        let c = Client(port: hub.port)
        let fm = FileManager.default

        let dirA = Paths.dataDir
        let dirB = TestEnv.root.appendingPathComponent("dead-move-dst-\(UUID().uuidString)", isDirectory: true)
        try fm.createDirectory(at: dirA, withIntermediateDirectories: true)
        try fm.createDirectory(at: dirB, withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: dirB) }
        try Data("{\"version\":1}\n".utf8).write(to: dirA.appendingPathComponent(".pigeon-data"))
        try Data("{\"version\":1,\"notes\":[{\"band\":\"b-0000000008\",\"state\":\"home\"}]}".utf8)
            .write(to: dirB.appendingPathComponent("journal.json"))

        let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
        let marker = Paths.movingMarkerURL
        try jsonBytes([
            "version": 1, "pid": 999999, "host": ProcessInfo.processInfo.hostName,
            "token": "tok-dead-app", "startedAt": nowMs - 2000, "updatedAt": nowMs - 2000,
            "from": dirA.path, "to": dirB.path, "settingValue": dirB.path,
            "phase": "moving", "done": 1, "total": 1, "moved": ["journal.json"], "current": "",
        ]).write(to: marker)

        // 标记已死时 PUT /api/dispatch 必须返回 409（恢复完成前绝不写数据目录），同时触发恢复
        let (st1, _) = try await c.request("PUT", "/api/dispatch", body: jsonBytes(["text": "半路不能写"]))
        #expect(st1 == 409)
        #expect(!fm.fileExists(atPath: dirA.appendingPathComponent("dispatch.json").path))

        // 等后台自动恢复把 journal.json 搬回 dirA 并清掉标记
        let recovered = try await c.waitUntil(timeout: 8) {
            hub.queue.sync { !hub.storageRecovering } && !fm.fileExists(atPath: marker.path) && fm.fileExists(atPath: dirA.appendingPathComponent("journal.json").path)
        }
        #expect(recovered, "应用应自动触发恢复并把文件搬回旧目录")

        // 恢复完成后写入恢复正常
        let (st2, _) = try await c.request("PUT", "/api/dispatch", body: jsonBytes(["text": "恢复后可写"]))
        #expect(st2 == 200)
    }

    /// #1（Swift）：经设置接口把 storage.dataDir 改回空串时清掉默认目录的 .pigeon-moved，且解析不再跟着跳转
    @Test func patchSettingsEmptyDataDirClearsDefaultMovedMarker() async throws {
        defer { try? FileManager.default.removeItem(at: Paths.settingsFile) }
        let hub = try await startHub()
        defer { hub.stop() }
        let c = Client(port: hub.port)
        let fm = FileManager.default
        let defDir = Paths.defaultDataDir
        #expect(defDir.path == Paths.home.appendingPathComponent(".config/pigeon").path)
        let dirA = TestEnv.root.appendingPathComponent("moved-a-\(UUID().uuidString)", isDirectory: true)
        try fm.createDirectory(at: defDir, withIntermediateDirectories: true)
        try fm.createDirectory(at: dirA, withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: dirA) }
        try Data("{\"version\":1,\"to\":\"\(dirA.path)\"}\n".utf8).write(to: defDir.appendingPathComponent(".pigeon-moved"))

        try Settings.save(jsonBytes(["storage": ["dataDir": dirA.path]]))
        let (st, _) = try await c.request("PATCH", "/api/settings", body: jsonBytes(["storage": ["dataDir": ""]]))
        #expect(st == 200)
        #expect(!fm.fileExists(atPath: defDir.appendingPathComponent(".pigeon-moved").path), "改回默认应清掉默认目录的 .pigeon-moved")

        // 即使 .pigeon-moved 仍在，resolveConfiguredDataDir 也不应被默认目录的旧跳转标记带走
        try Data("{\"version\":1,\"to\":\"\(dirA.path)\"}\n".utf8).write(to: defDir.appendingPathComponent(".pigeon-moved"))
        #expect(Paths.resolveConfiguredDataDir(settings: ["storage": ["dataDir": ""]], home: Paths.home).path == Paths.normalizePath(defDir.path))
    }

    /// #4/#5/#8（Swift）：pid=1、早于开机时间、主机名大小写不同均判死；标记已死时 ensureDataDir 拒绝写入并触发恢复
    @Test func movingMarkerHostCaseBootTimeAndDeadGuard() throws {
        let fm = FileManager.default
        let marker = Paths.movingMarkerURL
        try fm.createDirectory(at: marker.deletingLastPathComponent(), withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: marker) }

        let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
        // #4：pid=1（系统进程 EPERM）必须判死
        try jsonBytes([
            "version": 1, "pid": 1, "host": Paths.localHostname(),
            "token": "tok-pid1", "startedAt": nowMs, "updatedAt": nowMs,
            "from": Paths.dataDir.path, "to": TestEnv.root.appendingPathComponent("dst").path,
            "phase": "moving",
        ]).write(to: marker)
        #expect((Paths.activeStorageMove()?["alive"] as? Bool) == false, "pid=1 必须判死")

        // #4：startedAt 早于本次开机时间（即使 pid 是当前活进程）必须判死
        try jsonBytes([
            "version": 1, "pid": Int(getpid()), "host": Paths.localHostname(),
            "token": "tok-old", "startedAt": Int64(1_600_000_000_000), "updatedAt": nowMs,
            "from": Paths.dataDir.path, "to": TestEnv.root.appendingPathComponent("dst").path,
            "phase": "moving",
        ]).write(to: marker)
        #expect((Paths.activeStorageMove()?["alive"] as? Bool) == false, "早于开机时间的标记必须判死")

        // #5：主机名大小写不同（例如全大写）仍判同机，死 PID 立刻判死，不误走 5 分钟远端分支
        let upperHost = Paths.localHostname().uppercased()
        try jsonBytes([
            "version": 1, "pid": 999999, "host": upperHost,
            "token": "tok-case", "startedAt": nowMs, "updatedAt": nowMs,
            "from": Paths.dataDir.path, "to": TestEnv.root.appendingPathComponent("dst").path,
            "phase": "moving",
        ]).write(to: marker)
        #expect((Paths.activeStorageMove()?["alive"] as? Bool) == false, "大小写不同的同机主机名死 PID 应立即判死")

        // #8：标记已死时 ensureDataDir 不能放行写入（必须抛错并触发恢复）
        let triggered = Box(false)
        let prev = Paths.onInterruptedMove
        Paths.onInterruptedMove = { triggered.mutate { $0 = true } }
        defer { Paths.onInterruptedMove = prev }
        #expect(throws: (any Error).self) {
            try Paths.ensureDataDir(Paths.dataDir)
        }
        #expect(triggered.value, "发现死标记时 ensureDataDir 必须触发恢复回调")
    }

    /// 小问题 1（Swift）：搬家标记存在时 DataReset.perform 拒绝清理，不删标记也不退出
    @Test func dataResetRefusesWhileMoving() throws {
        let fm = FileManager.default
        let marker = Paths.movingMarkerURL
        try fm.createDirectory(at: marker.deletingLastPathComponent(), withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: marker) }
        let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
        try jsonBytes([
            "version": 1, "pid": Int(getpid()), "host": Paths.localHostname(),
            "token": "tok-reset-guard", "startedAt": nowMs, "updatedAt": nowMs,
            "from": Paths.dataDir.path, "to": TestEnv.root.appendingPathComponent("dst").path,
            "phase": "moving",
        ]).write(to: marker)
        let r = DataReset.perform(DataReset.Options())
        #expect(r.after == nil, "搬家时不能退出或删文件")
        #expect(r.results.contains { ($0["id"] as? String) == "moving" && ($0["ok"] as? Bool) == false })
        #expect(fm.fileExists(atPath: marker.path), "搬家标记绝不能被删")
    }

    /// R5-必须修 #6：带 X-Pigeon-Move-Token 的迟到 PATCH 在无活标记 / 死标记 / 非 saving_settings 阶段 / 令牌不对时一律 409
    @Test func r5LateMoveTokenPatchRejected() async throws {
        defer { try? FileManager.default.removeItem(at: Paths.settingsFile) }
        let hub = try await startHub()
        defer { hub.stop() }
        let c = Client(port: hub.port)
        let fm = FileManager.default
        let marker = Paths.movingMarkerURL
        try fm.createDirectory(at: marker.deletingLastPathComponent(), withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: marker) }

        let targetDir = TestEnv.root.appendingPathComponent("r5-late-patch-\(UUID().uuidString)", isDirectory: true).path
        try Settings.save(jsonBytes(["storage": ["dataDir": ""]]))

        func patchWithToken(_ token: String, dir: String) async throws -> (Int, [String: Any]) {
            var r = URLRequest(url: URL(string: "http://127.0.0.1:\(hub.port)/api/settings")!)
            r.httpMethod = "PATCH"
            r.httpBody = jsonBytes(["storage": ["dataDir": dir]])
            r.setValue("application/json", forHTTPHeaderField: "Content-Type")
            r.setValue(token, forHTTPHeaderField: "X-Pigeon-Move-Token")
            let (d, resp) = try await c.session.data(for: r)
            return ((resp as! HTTPURLResponse).statusCode, json(d))
        }

        // 1) 无搬家标记时（模拟命令行已超时回滚删了标记）迟到的搬家 PATCH 必须回 409，绝不能把 dataDir 写成新目录
        try? fm.removeItem(at: marker)
        let (stNoMarker, _) = try await patchWithToken("tok-late", dir: targetDir)
        #expect(stNoMarker == 409, "无搬家标记时带搬家令牌的迟到 PATCH 必须返回 409")
        let curAfter1 = (Settings.object()["storage"] as? [String: Any])?["dataDir"] as? String ?? ""
        #expect(curAfter1 == "", "迟到 PATCH 被拒后 settings.json 不得被修改")

        // 2) 死标记时即使令牌匹配且阶段为 saving_settings，也必须回 409
        let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
        try jsonBytes([
            "version": 1, "pid": 999999, "host": Paths.localHostname(),
            "token": "tok-dead", "startedAt": nowMs - 2000, "updatedAt": nowMs - 2000,
            "from": Paths.dataDir.path, "to": targetDir, "phase": "saving_settings",
        ]).write(to: marker)
        let (stDead, _) = try await patchWithToken("tok-dead", dir: targetDir)
        #expect(stDead == 409, "死标记时带令牌 PATCH 必须返回 409")
    }

    /// R5-必须修 #3（Swift）：恢复失败后退避 30-60 秒不再每 2 秒起 node，写数据目录报“恢复失败”而非“正在自动恢复”，POST /api/storage/abandon 可放弃
    @Test func r5InterruptedMoveBackoffErrorAndAbandonRoute() async throws {
        defer { try? FileManager.default.removeItem(at: Paths.settingsFile) }
        let hub = try await startHub()
        defer { hub.stop() }
        let c = Client(port: hub.port)
        let fm = FileManager.default
        let marker = Paths.movingMarkerURL
        try fm.createDirectory(at: marker.deletingLastPathComponent(), withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: marker) }

        let dirA = Paths.dataDir
        try fm.createDirectory(at: dirA, withIntermediateDirectories: true)
        let unmountedTo = "/Volumes/PigeonMissing-R5SwiftBackoff/pigeon"
        let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
        try jsonBytes([
            "version": 1, "pid": 999999, "host": Paths.localHostname(),
            "token": "tok-backoff-r5", "startedAt": nowMs - 3000, "updatedAt": nowMs - 3000,
            "from": dirA.path, "to": unmountedTo, "settingValue": unmountedTo,
            "phase": "moving", "total": 1, "done": 1, "moved": ["journal.json"],
        ]).write(to: marker)

        // 触发一次恢复并等待这次失败完成
        hub.queue.async { hub.recoverInterruptedMoveIfNeeded() }
        let failedOnce = try await c.waitUntil(timeout: 10) {
            hub.queue.sync { !hub.storageRecovering && hub.recoveryFailCount >= 1 }
        }
        #expect(failedOnce, "恢复失败后应记录 recoveryFailCount >= 1")

        let (failCount1, nextAt) = hub.queue.sync { (hub.recoveryFailCount, hub.nextRecoveryAttempt) }
        let backoff = nextAt.timeIntervalSinceNow
        #expect(backoff >= 25 && backoff <= 65, "恢复失败后应退避 30-60 秒，实际剩余 \(backoff)s")

        // 立刻再调 loftsTickFired / recoverInterruptedMoveIfNeeded 不能重复拉起 node
        hub.queue.sync { hub.loftsTickFired() }
        let (recoveringNow, failCount2) = hub.queue.sync { (hub.storageRecovering, hub.recoveryFailCount) }
        #expect(!recoveringNow && failCount2 == failCount1, "退避期内不应再次拉起恢复进程")

        // 此时 PUT /api/dispatch 返回 409，文案应说明恢复失败而非“正在自动恢复”
        let (stDisp, dispBody) = try await c.request("PUT", "/api/dispatch", body: jsonBytes(["text": "恢复失败时不能写"]))
        #expect(stDisp == 409)
        let errText = (json(dispBody)["error"] as? String) ?? ""
        #expect(!errText.contains("正在自动恢复"), "恢复已失败时不应一直报“正在自动恢复”，实际：\(errText)")
        #expect(errText.contains("放弃") || errText.contains("无法自动恢复"), "报错应指明恢复失败和放弃出路，实际：\(errText)")

        // POST /api/storage/abandon 放弃后清标记，PUT /api/dispatch 恢复正常
        let (stAb, abBody) = try await c.post("/api/storage/abandon", [:])
        #expect(stAb == 200, "POST /api/storage/abandon 应成功，实际 \(stAb): \(String(decoding: abBody, as: UTF8.self))")
        #expect((json(abBody)["abandoned"] as? Bool) == true)
        #expect(!fm.fileExists(atPath: marker.path))

        let (stAfter, _) = try await c.request("PUT", "/api/dispatch", body: jsonBytes(["text": "放弃后可写"]))
        #expect(stAfter == 200)
    }

    /// R5-小问题 3（Swift）：Ledger.tracked 在数据目录不可写/搬家中时先失败，绝不能先改外部配置文件再悄悄丢台账
    @Test func r5LedgerDoesNotModifyExternalFileWhenDataDirUnavailable() throws {
        let fm = FileManager.default
        let marker = Paths.movingMarkerURL
        try fm.createDirectory(at: marker.deletingLastPathComponent(), withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: marker) }

        try fm.createDirectory(at: CodexHooks.codexHome, withIntermediateDirectories: true)
        let origHooks = Data(#"{"hooks":{"UserPromptSubmit":[{"hooks":[{"type":"command","command":"echo keep-me"}]}]}}"#.utf8)
        try origHooks.write(to: CodexHooks.hooksFile)
        defer { try? fm.removeItem(at: CodexHooks.hooksFile) }

        // 放一个活搬家标记使 Paths.ensureDataDir 抛错
        let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
        try jsonBytes([
            "version": 1, "pid": Int(getpid()), "host": Paths.localHostname(),
            "token": "tok-ledger-guard", "startedAt": nowMs, "updatedAt": nowMs,
            "from": Paths.dataDir.path, "to": TestEnv.root.appendingPathComponent("dst").path,
            "phase": "moving",
        ]).write(to: marker)

        #expect(throws: (any Error).self) {
            try CodexHooks.install()
        }
        let afterData = try Data(contentsOf: CodexHooks.hooksFile)
        #expect(afterData == origHooks, "数据目录不可写时 CodexHooks.install 绝不能先改坏 hooks.json")
    }

    /// R5-必须修 #1（Swift）：kill(pid, 0) 返回 EPERM 时判进程存在，ESRCH 或 pid<=1 判死
    @Test func r5PidAliveTreatsEpermAsAlive() {
        #expect(!Paths.pidAlive(1))
        #expect(!Paths.pidAlive(0))
        #expect(Paths.pidAlive(getpid()))
        #expect(Paths.pidAlive(12345, signalCheck: { _ in (-1, EPERM) }), "EPERM 必须判进程存在")
        #expect(!Paths.pidAlive(12345, signalCheck: { _ in (-1, ESRCH) }), "ESRCH 必须判死")
        #expect(!Paths.pidAlive(1, signalCheck: { _ in (-1, EPERM) }), "pid=1 即使 EPERM 也必须判死")
    }
}
