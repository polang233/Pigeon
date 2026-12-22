import Foundation
import PigeonNotch
@testable import Pigeon

/// Paths.home 只初始化一次。并行用例可以先取 root 固定路径，清理工作留给串行的 HubHTTPTests。
enum TestEnv {
    // macOS 的 FileManager.temporaryDirectory 可能忽略运行测试时指定的 TMPDIR。
    static let temporaryDirectory: URL = {
        if let path = ProcessInfo.processInfo.environment["TMPDIR"], path.hasPrefix("/") {
            return URL(fileURLWithPath: path, isDirectory: true)
        }
        return FileManager.default.temporaryDirectory
    }()

    private static let dir = temporaryDirectory.appendingPathComponent("pigeon-test-\(UUID().uuidString)", isDirectory: true)
    static let bin = dir.appendingPathComponent(".local/bin")
    static let parentKeys = [
        "CLAUDE_CODE_SESSION_ID", "CODEX_THREAD_ID", "CODEX_SESSION_ID", "PIGEON_WORKER_AGENT", "PIGEON_CHECK_CLIENT",
        "PIGEON_FROM_AGENT", "PIGEON_FROM_SESSION", "PIGEON_FROM_CWD", "PIGEON_FROM_SOURCE", "PIGEON_FROM_PLACE",
        "PIGEON_FROM_TITLE", "PIGEON_VIA_MCP", "PIGEON_TASK_ID", "PIGEON_BAND",
    ]

    static let root: URL = {
        do {
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        } catch {
            fatalError("无法创建测试 HOME：\(error)")
        }
        setenv("HOME", dir.path, 1)
        setenv("PIGEON_HOME", dir.appendingPathComponent(".pigeon").path, 1)
        setenv("CODEX_HOME", dir.appendingPathComponent(".codex").path, 1)
        setenv("PIGEON_PORT", String(UInt16.random(in: 49152...65535)), 1)
        // 插件只在临时目录查找命令和应用。切换用例时换文件，不来回改进程环境。
        setenv("PIGEON_BIN_DIRS", bin.path, 1)
        setenv("PIGEON_APPS_DIRS", dir.appendingPathComponent("Applications").path, 1)
        setenv("XDG_CONFIG_HOME", dir.appendingPathComponent(".config").path, 1)
        unsetenv("PIGEON_SETTINGS_FILE")
        unsetenv("PIGEON_MMX_BIN")
        unsetenv("PIGEON_CLAUDE_BIN")
        unsetenv("CLAUDE_CONFIG_DIR")
        unsetenv("OPENAI_API_KEY")
        for key in parentKeys { unsetenv(key) }
        precondition(Paths.home.path == dir.path && Paths.dataDir.path == dir.appendingPathComponent(".pigeon").path,
                     "测试没有用上临时 HOME")
        return dir
    }()

    static let hasNode: Bool = {
        _ = root
        return Detector.which("node") != nil
    }()
}

extension HubHTTPTests {
    func fakeCLI(_ file: URL, script: String = "#!/bin/sh\nexit 1\n") throws {
        try script.write(to: file, atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: file.path)
    }

    /// 监听就绪时首次检测还在主线程排队。等它同步完 dispatch.json 再把 Hub 交给用例。
    func startHub(webRoot: URL = TestEnv.root, configure: (Hub) -> Void = { _ in }) async throws -> Hub {
        for _ in 0..<5 {
            let port = UInt16.random(in: 49152...65535)
            let hub = Hub(webRoot: webRoot, port: port)
            hub.codexBinFinder = { nil }
            configure(hub)
            let failure: String? = await withCheckedContinuation { ready in
                hub.onAgents = { [weak hub] _ in
                    hub?.onAgents = nil
                    ready.resume(returning: nil)
                }
                hub.start(onReady: {}, onFailure: { [weak hub] message in
                    guard hub?.lastAgents == nil else { return }
                    hub?.onAgents = nil
                    ready.resume(returning: message)
                })
            }
            guard let failure else { return hub }
            hub.stop()
            // 只在端口被占用时换一个，其他启动错误直接报给测试。
            guard failure == tr("app.portBusy", ["port": String(port)]) else {
                throw NSError(domain: "hub", code: 1, userInfo: [NSLocalizedDescriptionKey: failure])
            }
        }
        throw POSIXError(.EADDRINUSE)
    }
}

func json(_ data: Data) -> [String: Any] {
    (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
}

func jsonBytes(_ obj: Any) -> Data {
    (try? JSONSerialization.data(withJSONObject: obj)) ?? Data()
}

/// 极简 HTTP 客户端：不走代理，不复用连接
struct Client: Sendable {
    let port: UInt16
    let session: URLSession

    init(port: UInt16) {
        self.port = port
        let cfg = URLSessionConfiguration.ephemeral
        cfg.connectionProxyDictionary = [:]
        cfg.timeoutIntervalForRequest = 30
        session = URLSession(configuration: cfg)
    }

    func request(_ method: String, _ path: String, body: Data? = nil, headers: [String: String] = [:]) async throws -> (Int, Data) {
        var r = URLRequest(url: URL(string: "http://127.0.0.1:\(port)\(path)")!)
        r.httpMethod = method
        if let body { r.httpBody = body; r.setValue("application/json", forHTTPHeaderField: "Content-Type") }
        for (key, value) in headers { r.setValue(value, forHTTPHeaderField: key) }
        let (data, resp) = try await session.data(for: r)
        return ((resp as! HTTPURLResponse).statusCode, data)
    }

    func get(_ path: String) async throws -> (Int, Data) { try await request("GET", path) }
    func post(_ path: String, _ obj: Any) async throws -> (Int, Data) { try await request("POST", path, body: jsonBytes(obj)) }

    func waitUntil(timeout: Double = 3, _ cond: () async throws -> Bool) async throws -> Bool {
        let end = Date().addingTimeInterval(timeout)
        while Date() < end {
            if try await cond() { return true }
            try await Task.sleep(nanoseconds: 50_000_000)
        }
        return false
    }
}
