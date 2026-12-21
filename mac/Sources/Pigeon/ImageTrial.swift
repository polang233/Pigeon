import Darwin
import Foundation

/// 一次性试画。网页只能申请一个固定用途编号，实际发起方必须是 Claude Code 插件。
enum ImageTrial {
    static let path = "/api/assistant/image-trial"
    static let slot = DispatchSemaphore(value: 1)

    static func valid(_ id: String) -> Bool {
        id.hasPrefix("pg-pic") && id.utf8.count == 22 &&
            id.utf8.dropFirst(6).allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
    }

    // 只撤回未被领取的一次性指令。不撤销、停止或删掉已经发出去的任务。
    static func cancel(id: String, root: URL) -> Bool {
        guard valid(id) else { return false }
        let fd = open(root.appendingPathComponent("runs").path, O_RDONLY | O_DIRECTORY | O_CLOEXEC | O_NOFOLLOW_ANY)
        guard fd >= 0 else { return false }
        defer { close(fd) }
        let name = ".image-check-" + id
        var st = stat()
        guard fstatat(fd, name, &st, AT_SYMLINK_NOFOLLOW) == 0, st.st_mode & S_IFMT == S_IFREG,
              st.st_nlink == 1, st.st_size == 22 else { return false }
        return unlinkat(fd, name, 0) == 0
    }

    // 密码、正文、工作目录和命令都不由网页指定。未使用的编号十分钟失效。
    static func prepare(root: URL, now: Date = Date()) -> String? {
        let dir = root.appendingPathComponent("runs", isDirectory: true)
        let fm = FileManager.default
        do {
            try fm.createDirectory(at: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
            let fd = open(dir.path, O_RDONLY | O_DIRECTORY | O_CLOEXEC | O_NOFOLLOW_ANY)
            guard fd >= 0 else { return nil }
            defer { close(fd) }
            let prefix = ".image-check-"
            let pending = try fm.contentsOfDirectory(atPath: dir.path)
                .filter { $0.hasPrefix(prefix) && valid(String($0.dropFirst(prefix.count))) }
            var count = 0
            for name in pending {
                var st = stat()
                guard fstatat(fd, name, &st, AT_SYMLINK_NOFOLLOW) == 0, st.st_mode & S_IFMT == S_IFREG,
                      st.st_nlink == 1, st.st_size == 22 else { continue }
                if now.timeIntervalSince1970 - Double(st.st_mtimespec.tv_sec) > 600 { _ = unlinkat(fd, name, 0) }
                else { count += 1 }
            }
            guard count < 5 else { return nil }
            let id = "pg-pic" + UUID().uuidString.lowercased().replacingOccurrences(of: "-", with: "").prefix(16)
            let file = openat(fd, prefix + id, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC | O_NOFOLLOW, 0o600)
            guard file >= 0 else { return nil }
            defer { close(file) }
            let n = id.withCString { Darwin.write(file, $0, id.utf8.count) }
            guard n == id.utf8.count else { _ = unlinkat(fd, prefix + id, 0); return nil }
            return id
        } catch { return nil }
    }
}

extension Hub {
    func handleImageTrial(_ req: HTTPRequest, conn: HTTPConnection, keepAlive: Bool) {
        func reply(_ status: Int, _ obj: [String: Any]) {
            respondStatus(conn, status, Self.jsonData(obj), keepAlive: keepAlive)
        }
        guard let host = req.header("host")?.lowercased(), let origin = req.header("origin")?.lowercased(),
              origin == "http://" + host, Self.allowedOrigins(port: port).contains(origin) else {
            return reply(403, ["ok":false, "code":"origin"])
        }
        guard req.body.count <= 256, req.target == ImageTrial.path,
              req.header("content-type")?.split(separator: ";").first?.trimmingCharacters(in: .whitespaces).lowercased() == "application/json",
              let args = (try? JSONSerialization.jsonObject(with: req.body)) as? [String: String] else {
            return reply(400, ["ok":false, "code":"invalid"])
        }
        if args == ["action":"prepare"] {
            let settings = Settings.object()
            guard Dispatch.Roster(settings).canReceiveKey("codex@local"),
                  Dispatch.leadsJSON(settings: settings).contains(where: {
                      $0["agent"] == "claude" && $0["loft"] == "local" && ["", "plugin"].contains($0["place"] ?? "")
                  }), let dir = try? Paths.ensureDataDir(), let id = ImageTrial.prepare(root: dir)
            else { return reply(409, ["ok":false, "code":"unavailable"]) }
            return reply(200, ["ok":true, "id":id, "expires":600])
        }
        guard let id = args["id"], ImageTrial.valid(id), args.count == 2
        else { return reply(400, ["ok":false, "code":"invalid"]) }
        if args["action"] == "cancel" {
            guard ImageTrial.cancel(id: id, root: Paths.dataDir)
            else { return reply(409, ["ok":false, "code":"claimed"]) }
            return reply(200, ["ok":true])
        }
        guard args["action"] == "inspect" else { return reply(400, ["ok":false, "code":"invalid"]) }
        let slot = ImageTrial.slot
        guard slot.wait(timeout: .now()) == .success else { return reply(409, ["ok":false, "code":"busy"]) }
        let root = Paths.dataDir
        DispatchQueue.global(qos: .userInitiated).async { [self] in
            let body = Self.jsonData(ImageProof.inspect(id: id, dataDir: root, trialOnly: true))
            queue.async { [self] in
                slot.signal()
                respondStatus(conn, 200, body, keepAlive: keepAlive)
            }
        }
    }
}
