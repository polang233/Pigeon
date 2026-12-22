import Foundation
import PigeonNotch

// 人工验收单独落盘，和派活原文一起过期。撤销也记时间，避免较晚抵达的旧快照把验收加回来。
extension Hub {
    private struct ReviewRequest: Decodable { let accepted: Bool }
    private struct Receipt: Decodable { let accepted: Bool; let updated: Int64 }

    private static func receiptDirectory(_ dir: URL) -> Bool {
        let attrs = try? FileManager.default.attributesOfItem(atPath: dir.path)
        return attrs?[.type] as? FileAttributeType == .typeDirectory
    }

    static func taskReview(_ id: String, in dir: URL) -> [String: Any]? {
        guard isBand(id) || isRunID(id), receiptDirectory(dir),
              let data = readRegular(dir.appendingPathComponent("\(id).review.json").path, limit: 1024),
              let receipt = try? JSONDecoder().decode(Receipt.self, from: data),
              receipt.updated > 0, receipt.updated < Int64.max else { return nil }
        return ["accepted": receipt.accepted, "updated": receipt.updated]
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

    /// 在 Hub 串行队列上处理。只接受本机页面的显式操作，插件事件和验证流程都不能代用户验收。
    static func reviewTask(_ id: String, request: HTTPRequest, port: UInt16) -> (Int, Data) {
        func fail(_ status: Int, _ key: String) -> (Int, Data) {
            (status, jsonData(["ok": false, "error": tr(key)]))
        }
        guard fromPage(request, port: port) else {
            return fail(403, "tasks.review.localOnly")
        }
        guard isBand(id) || isRunID(id) else { return fail(400, "send.err.badBand") }
        guard let input = try? JSONDecoder().decode(ReviewRequest.self, from: request.body) else {
            return fail(400, "tasks.review.invalid")
        }
        guard Paths.activeStorageMove() == nil else { return fail(409, "agentsApi.storageMove.inProgress") }
        let base = Paths.dataDir
        guard Paths.unmountedVolume(of: base) == nil else { return fail(503, "tasks.review.saveError") }
        let run = isRunID(id)
        let dir = base.appendingPathComponent(run ? "runs" : "bodies")
        let row: [String: Any]
        if run {
            guard let meta = runMeta(id), (meta["id"] as? String ?? meta["task_id"] as? String) == id else {
                return fail(404, "run.err.noRun")
            }
            row = meta
        } else {
            guard let note = readJournal().first(where: { $0["band"] as? String == id }) else {
                return fail(404, "run.err.noRun")
            }
            row = note
        }
        let old = taskReview(id, in: dir)
        // 回信过期后仍可撤销。仅有“完成”状态或失败摘要不能作为验收依据。
        if input.accepted || old == nil {
            let done = run ? row["status"] as? String == "done" : row["state"] as? String == "home"
            let preview = row[run ? "summary" : "answer_preview"] as? String ?? ""
            let answer = base.appendingPathComponent(run ? "runs/\(id).last.md" : "answers/\(id).md")
            guard done, !preview.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || answerHead(answer) != nil else {
                return fail(409, "tasks.review.noReply")
            }
        }
        func success(_ receipt: [String: Any]) -> (Int, Data) {
            (200, jsonData(["ok": true, "id": id, "review": receipt]))
        }
        if let old, old["accepted"] as? Bool == input.accepted { return success(old) }
        let now = Int64(Date().timeIntervalSince1970 * 1000)
        let receipt: [String: Any] = ["accepted": input.accepted, "updated": max(now, (old?["updated"] as? Int64 ?? 0) + 1)]
        do {
            let fm = FileManager.default
            if !fm.fileExists(atPath: dir.path) {
                try fm.createDirectory(at: dir, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
            }
            guard receiptDirectory(dir) else { return fail(500, "tasks.review.saveError") }
            let file = dir.appendingPathComponent("\(id).review.json")
            if let attrs = try? fm.attributesOfItem(atPath: file.path), attrs[.type] as? FileAttributeType != .typeRegular {
                return fail(500, "tasks.review.saveError")
            }
            try jsonData(receipt).write(to: file, options: .atomic)
            try? fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
            return success(receipt)
        } catch {
            return fail(500, "tasks.review.saveError")
        }
    }
}
