import Foundation
import PigeonNotch

/// 一件 `pigeon run` 的全文和产出：`/api/runs/<编号>/full|file|reveal|copy`（见 docs/CONTRACT.md「派活产出」），
/// 还有停下和重发：`/api/runs/<编号>/stop|resend`（交给插件的 pigeon stop / pigeon resend）。
/// 只认 runs 目录里这件的 meta：路径必须出现在它的 files / outputs / copied / raw 里才给看、才在访达里选中。
extension Hub {
    static let runFileKeys = ["files", "outputs", "copied", "raw"]
    /// 一张图最多读多大（比这大的不给，免得把应用撑住）
    static let runFileMax = 64 * 1024 * 1024
    /// 任务说明、回复最多读多少
    static let runTextMax = 2 * 1024 * 1024
    /// 返回文件时一律不让它在本页面的来源里跑脚本（SVG、HTML 直接打开也一样）
    static let runFileHeaders: [(String, String)] = [
        ("Cache-Control", "no-store"),
        ("X-Content-Type-Options", "nosniff"),
        ("Content-Security-Policy", "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox"),
    ]

    static func isRunID(_ s: String) -> Bool {
        let range = NSRange(s.startIndex..., in: s)
        return runIdPattern.firstMatch(in: s, range: range)?.range == range
    }

    /// runs 目录里这件的 meta；编号要先校验过。没有、坏了都是 nil
    static func runMeta(_ id: String) -> [String: Any]? {
        guard isRunID(id), let data = try? Data(contentsOf: Paths.runsDir.appendingPathComponent("\(id).meta.json")) else { return nil }
        return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    }

    /// meta 里列着的路径（只认绝对路径）
    static func runListed(_ meta: [String: Any], keys: [String] = runFileKeys) -> [String] {
        var seen = Set<String>(), out: [String] = []
        for k in keys {
            for p in meta[k] as? [String] ?? [] where p.hasPrefix("/") && seen.insert(p).inserted { out.append(p) }
        }
        return out
    }

    /// 普通文件才读（符号链接、目录、管道都不碰），超过 limit 的不读
    static func readRegular(_ path: String, limit: Int) -> Data? {
        guard let a = try? FileManager.default.attributesOfItem(atPath: path), a[.type] as? FileAttributeType == .typeRegular,
              ((a[.size] as? NSNumber)?.intValue ?? 0) <= limit else { return nil }
        return FileManager.default.contents(atPath: path)
    }

    /// 文本文件读成字符串，太长的截掉；没有就是空串
    static func readText(_ url: URL, limit: Int = runTextMax) -> String {
        guard let a = try? FileManager.default.attributesOfItem(atPath: url.path), a[.type] as? FileAttributeType == .typeRegular,
              let h = try? FileHandle(forReadingFrom: url) else { return "" }
        defer { try? h.close() }
        guard let d = try? h.read(upToCount: limit) else { return "" }
        return String(decoding: d, as: UTF8.self)
    }

    /// 按扩展名给类型：图片照常；文本按纯文本；别的（含 html、js）都当二进制，不让浏览器当页面跑
    static func runFileType(_ path: String) -> String {
        let ext = (path as NSString).pathExtension.lowercased()
        switch ext {
        case "png", "jpg", "jpeg", "gif", "webp", "svg", "ico": return StaticFiles.types[ext] ?? "application/octet-stream"
        case "avif": return "image/avif"
        case "bmp": return "image/bmp"
        case "heic": return "image/heic"
        case "txt", "md", "csv", "log": return "text/plain; charset=utf-8"
        case "json": return "application/json; charset=utf-8"
        default: return "application/octet-stream"
        }
    }

    /// `GET /api/runs/<编号>/full` 的内容
    static func runFullBody(_ id: String, meta: [String: Any]) -> Data {
        var out: [String: Any] = ["ok": true, "id": id]
        for k in ["title", "kind", "status", "cwd", "thread", "summary"] { out[k] = meta[k] as? String ?? "" }
        for k in ["from", "chain", "parent_id", "count", "reply_to", "retry_of"] { out[k] = meta[k] }
        for k in runFileKeys { out[k] = (meta[k] as? [String]) ?? [] }
        out["brief"] = readText(Paths.runsDir.appendingPathComponent("\(id).brief.md"))
        out["answer"] = readText(Paths.runsDir.appendingPathComponent("\(id).last.md"))
        return jsonData(out)
    }

    /// 在 queue 上调用。path 是 `/api/runs/<编号>/<动作>`
    func handleRunOutputs(_ req: HTTPRequest, path: String, conn: HTTPConnection, keepAlive: Bool) {
        let parts = path.dropFirst("/api/runs/".count).split(separator: "/", omittingEmptySubsequences: false).map(String.init)
        let respond: @Sendable (Int, Data) -> Void = { [weak self] status, body in self?.respondStatus(conn, status, body, keepAlive: keepAlive) }
        let fail: @Sendable (Int, String) -> Void = { status, message in respond(status, Self.jsonData(["ok": false, "error": message])) }
        guard parts.count == 2, ["full", "file", "reveal", "copy", "stop", "resend"].contains(parts[1]) else {
            return conn.respond(status: 404, headers: Self.cors, body: Data(#"{"error":"not found"}"#.utf8),
                                contentType: "application/json; charset=utf-8", keepAlive: keepAlive)
        }
        let (id, action) = (parts[0], parts[1])
        let want = action == "full" || action == "file" ? "GET" : "POST"
        guard req.method == want || (action == "file" && req.method == "HEAD") else { return methodNotAllowed(conn, keepAlive: keepAlive) }
        guard Self.isRunID(id) else { return fail(400, tr("send.err.badBand")) }
        guard let meta = Self.runMeta(id) else { return fail(404, tr("run.err.noRun")) }
        switch action {
        case "stop":
            performStop(id: id, completion: respond)
        case "resend":
            guard snoozeOKAllowed(req) else { return fail(403, tr("snooze.localOnly")) }
            let body = (try? JSONSerialization.jsonObject(with: req.body)) as? [String: Any]
            performRunResend(id: id, snoozeOK: body?["snoozeOk"] as? Bool == true, completion: respond)
        case "full":
            respond(200, Self.runFullBody(id, meta: meta))
        case "file":
            let p = URLComponents(string: "http://x" + req.target)?.queryItems?.first(where: { $0.name == "p" })?.value ?? ""
            guard Self.runListed(meta).contains(p) else { return fail(404, tr("run.err.noFile")) }
            let q = queue, head = req.method == "HEAD"
            DispatchQueue.global(qos: .userInitiated).async {
                let data = Self.readRegular(p, limit: Self.runFileMax)
                q.async {
                    guard let data else { return fail(404, tr("run.err.noFile")) }
                    conn.respond(status: 200, headers: Self.cors + Self.runFileHeaders, body: data,
                                 contentType: Self.runFileType(p), keepAlive: keepAlive, headOnly: head)
                }
            }
        case "reveal":
            let body = (try? JSONSerialization.jsonObject(with: req.body)) as? [String: Any]
            let p = body?["path"] as? String ?? ""
            // 收件箱目录也算列着的（产出不止一个时整个目录打开）
            let allowed = Self.runListed(meta) + [meta["out_dir"] as? String ?? ""].filter { $0.hasPrefix("/") }
            guard allowed.contains(p), FileManager.default.fileExists(atPath: p) else { return fail(404, tr("run.err.noFile")) }
            let opener = self.opener, q = queue
            DispatchQueue.global(qos: .userInitiated).async {
                let (ok, message) = opener(["-R", p])
                let out: [String: Any] = ok ? ["ok": true] : ["ok": false, "error": message]
                let body = Self.jsonData(out)
                q.async { respond(200, body) }
            }
        default: // copy：交给插件的 pigeon outputs copy，它复制、改 meta、补报一条 PigeonRun files 事件
            guard let node = Detector.which("node") else { return fail(500, tr("send.err.noNode")) }
            guard let scripts = pluginScriptsOverride ?? PluginScripts.locate() else { return fail(500, tr("send.err.noScripts")) }
            let env = childEnvironment(nodePath: node), q = queue
            let args = [scripts.appendingPathComponent("pigeon.mjs").path, "outputs", "copy", id, "--json"]
            DispatchQueue.global(qos: .userInitiated).async {
                let r = Runner.run(executable: node, arguments: args, stdin: nil, environment: env, cwd: Paths.home, timeout: 60)
                let (status, out) = Self.interpretRelay(r)
                q.async { respond(status, out) }
            }
        }
    }
}
