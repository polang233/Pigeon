import Foundation
import PigeonNotch

// 验收单独落盘，和派活原文一起过期。撤销也记时间，避免旧快照把验收加回来。
extension Hub {
    private struct ReviewRequest: Decodable { let accepted: Bool }
    private struct Receipt: Decodable {
        let accepted: Bool
        let updated: Int64
        let by: String?
        let agent: String?
        let reason: String?
    }

    static func taskReview(_ id: String, in dir: URL) -> [String: Any]? {
        guard isBand(id) || isRunID(id),
              (try? FileManager.default.attributesOfItem(atPath: dir.path))?[.type] as? FileAttributeType == .typeDirectory,
              let data = readRegular(dir.appendingPathComponent("\(id).review.json").path, limit: 1024),
              let receipt = try? JSONDecoder().decode(Receipt.self, from: data),
              receipt.updated > 0, receipt.updated <= 9_007_199_254_740_991 else { return nil }
        var result: [String: Any] = ["accepted": receipt.accepted, "updated": receipt.updated]
        if receipt.by == "user" { result["by"] = "user" }
        if receipt.by == "lead" {
            guard let agent = receipt.agent, agent.range(of: #"\A[a-z0-9][a-z0-9-]{0,63}\z"#, options: .regularExpression) != nil else { return nil }
            result["by"] = "lead"
            result["agent"] = agent
            if !receipt.accepted { result["reason"] = receipt.reason }
        }
        return result
    }

    /// 插件只传编号，页面收到的是 Hub 从磁盘读出的回执。
    func publishTaskReview(_ id: String) {
        let dir = Self.isRunID(id) ? Paths.runsDir : Paths.dataDir.appendingPathComponent("bodies")
        guard let review = Self.taskReview(id, in: dir) else { return }
        let result = Self.jsonData(["ok": true, "id": id, "review": review])
        broadcast(Self.envelope(type: "taskReview", key: "result", json: result))
    }

    /// 请求是否来自本机页面的同源地址。
    static func fromPage(_ request: HTTPRequest, port: UInt16) -> Bool {
        guard let origin = request.header("origin")?.lowercased() else { return false }
        return allowedOrigins(port: port).contains(origin) && origin == "http://" + (request.header("host")?.lowercased() ?? "")
    }

    func canManageSnooze(_ request: HTTPRequest) -> Bool {
        Self.fromPage(request, port: port) && request.header("x-pigeon-snooze") == snoozeUIToken
    }

    func snoozeOKAllowed(_ request: HTTPRequest) -> Bool {
        let body = (try? JSONSerialization.jsonObject(with: request.body)) as? [String: Any]
        return body?["snoozeOk"] as? Bool != true || canManageSnooze(request)
    }

    /// 人工验收只接受本机页面。与 CLI 共用存储和文件锁，锁等待在 Hub 队列之外。
    func reviewTask(_ id: String, request: HTTPRequest, completion: @escaping @Sendable (Int, Data) -> Void) {
        func fail(_ status: Int, _ key: String) {
            completion(status, Self.jsonData(["ok": false, "error": tr(key)]))
        }
        guard Self.fromPage(request, port: port) else {
            return fail(403, "tasks.review.localOnly")
        }
        guard Self.isBand(id) || Self.isRunID(id) else { return fail(400, "send.err.badBand") }
        guard let input = try? JSONDecoder().decode(ReviewRequest.self, from: request.body) else {
            return fail(400, "tasks.review.invalid")
        }
        guard Paths.activeStorageMove() == nil else { return fail(409, "agentsApi.storageMove.inProgress") }
        let dataDir = Paths.dataDir
        guard Paths.unmountedVolume(of: dataDir) == nil else { return fail(503, "tasks.review.saveError") }
        guard let node = Detector.which("node"), let scripts = pluginScriptsOverride ?? PluginScripts.locate() else {
            return fail(503, "tasks.review.saveError")
        }
        let args = [scripts.appendingPathComponent("lib/task-review.mjs").path, id, input.accepted ? "true" : "false"]
        let env = childEnvironment(nodePath: node).merging(["PIGEON_HOME": dataDir.path]) { _, value in value }
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            let run = Runner.run(executable: node, arguments: args, stdin: nil, environment: env, cwd: Paths.home, timeout: 15)
            let value = (try? JSONSerialization.jsonObject(with: run.stdout)) as? [String: Any]
            let status = value?["status"] as? Int ?? 500
            let body = Self.jsonData(value?["result"] as? [String: Any] ?? ["ok": false, "error": tr("tasks.review.saveError")])
            self?.queue.async { [weak self] in
                if status == 200 { self?.publishTaskReview(id) }
                completion(status, body)
            }
        }
    }
}
