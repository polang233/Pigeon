import Darwin
import Foundation
import ImageIO
import Testing
@testable import Pigeon

struct ImageProofTests {
    private let id = "pg-abc123"
    private let fm = FileManager.default
    // resolvingSymlinksInPath 会把 /private/var 缩回 /var（/var 本身是符号链接），
    // 而 ImageProof 用 O_NOFOLLOW_ANY 拒绝路径上任何链接，所以这里用 realpath 取真实路径。
    private let root: URL = {
        let tmp = TestEnv.temporaryDirectory.path
        let real = realpath(tmp, nil).map { defer { free($0) }; return String(cString: $0) } ?? tmp
        return URL(fileURLWithPath: real, isDirectory: true).appendingPathComponent("image-proof-\(UUID().uuidString)")
    }()
    private var box: URL { root.appendingPathComponent("outputs/\(id)") }
    private var meta: URL { root.appendingPathComponent("runs/\(id).meta.json") }

    private func setup() throws {
        for dir in [box, meta.deletingLastPathComponent()] {
            try fm.createDirectory(at: dir, withIntermediateDirectories: true)
        }
    }

    private func save(_ paths: [String], _ extra: [String: Any] = [:]) throws {
        var row: [String: Any] = ["id": id, "kind": "image", "status": "done", "outputs": paths,
                                  "files": paths, "copied": [], "raw": [], "out_dir": box.path]
        row.merge(extra) { _, new in new }
        try JSONSerialization.data(withJSONObject: row).write(to: meta)
    }

    @discardableResult
    private func check(_ state: String, task: String? = nil, sourceLocation: SourceLocation = #_sourceLocation)
        throws -> [[String: Any]] {
        let result = ImageProof.inspect(id: task ?? id, dataDir: root)
        #expect(result["state"] as? String == state, sourceLocation: sourceLocation)
        #expect(Set(result.keys) == ["state", "images"])
        let rows = try #require(result["images"] as? [[String: Any]])
        #expect(rows.isEmpty == (state != "ready"), sourceLocation: sourceLocation)
        let payload = try JSONSerialization.data(withJSONObject: result, options: [.withoutEscapingSlashes])
        #expect(payload.range(of: Data(root.path.utf8)) == nil)
        return rows
    }

    // 用真实的扫描行，截到一半后仍有完整文件头，甚至可能读得到内嵌预览。
    private func bitmap(_ type: String = "public.png", width: Int = 512, height: Int = 256) throws -> Data {
        let context = try #require(CGContext(data: nil, width: width, height: height, bitsPerComponent: 8,
                                             bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
                                             bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        for row in 0..<height {
            context.setFillColor(red: CGFloat(row % 7) / 7, green: CGFloat(row % 43) / 43, blue: 0.2, alpha: 1)
            context.fill(CGRect(x: 0, y: row, width: width, height: 1))
        }
        let bytes = NSMutableData()
        let writer = try #require(CGImageDestinationCreateWithData(bytes, type as CFString, 1, nil))
        let props: [CFString: Any] = [kCGImagePropertyTIFFDictionary: [kCGImagePropertyTIFFArtist: "secret-artist"],
                                     kCGImagePropertyPNGDictionary: [kCGImagePropertyPNGComment: "secret-comment"]]
        CGImageDestinationAddImage(writer, try #require(context.makeImage()), props as CFDictionary)
        try #require(CGImageDestinationFinalize(writer))
        return bytes as Data
    }

    @Test func previewsOnlyListedProductsAndReencodesPixels() throws {
        try setup()
        defer { try? fm.removeItem(at: root) }
        let dir = box.appendingPathComponent("封面/第 2 版")
        try fm.createDirectory(at: dir, withIntermediateDirectories: true)
        let png = try bitmap(), jpg = try bitmap("public.jpeg")
        #expect(jpg.range(of: Data("secret-artist".utf8)) != nil)
        let webp = try #require(Data(base64Encoded: "UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA"))
        let files = ["猫.png", "dog.JPEG", "dot.webp", "more.png", "unlisted.png"].map { dir.appendingPathComponent($0) }
        for (file, data) in zip(files, [png, jpg, webp, png, png]) { try data.write(to: file) }
        let paths = files.map(\.path)
        try save([paths[0], paths[0]] + paths[1...3], ["files": ["/project/foo.png"], "copied": ["/project/foo.png"]])
        let rows = try check("ready")
        #expect(rows.compactMap { $0["name"] as? String } == ["猫.png", "dog.JPEG", "dot.webp"])
        #expect(rows.compactMap { $0["width"] as? Int } == [512, 512, 1])
        #expect(rows.compactMap { $0["height"] as? Int } == [256, 256, 1])
        for row in rows {
            #expect(Set(row.keys) == ["name", "width", "height", "thumbnail"])
            let url = try #require(row["thumbnail"] as? String)
            let prefix = "data:image/jpeg;base64,"
            try #require(url.hasPrefix(prefix))
            let data = try #require(Data(base64Encoded: String(url.dropFirst(prefix.count))))
            #expect(data.range(of: Data("secret-".utf8)) == nil)
            let source = try #require(CGImageSourceCreateWithData(data as CFData, nil))
            #expect(CGImageSourceGetType(source) as String? == "public.jpeg")
            let image = try #require(CGImageSourceCreateImageAtIndex(source, 0, nil))
            #expect(max(image.width, image.height) <= 256)
            if row["width"] as? Int == 512 { #expect(image.width == 2 * image.height) }
        }
    }

    @Test func staticWebPOnly() throws {
        try setup()
        defer { try? fm.removeItem(at: root) }
        let file = box.appendingPathComponent("proof.webp")
        try save([file.path])
        // 预览列表覆盖了有损 VP8。这里用无损 VP8L 及由它组成的双帧动画。
        let still = try #require(Data(base64Encoded: "UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA=="))
        let animation = try #require(Data(base64Encoded:
            "UklGRoAAAABXRUJQVlA4WAoAAAASAAAAAAAAAAAAQU5JTQYAAAAAAAAAAABBTk1GJgAAAAAAAAAAAAAAAAAAADIAAABWUDhM" +
            "DQAAAC8AAAAQBxAREYiI/gcAQU5NRiYAAAAAAAAAAAAAAAAAAAAyAAAAVlA4TA0AAAAvAAAAEAcQERGIiP4HAA=="))
        try still.write(to: file)
        try check("ready")
        try still.dropLast(5).write(to: file)
        try check("invalid")
        try animation.write(to: file)
        try check("invalid")
    }

    @Test func requiresMatchingImageRunAndDistinguishesRemovedFromEmpty() throws {
        try setup()
        defer { try? fm.removeItem(at: root) }
        let file = box.appendingPathComponent("image.png")
        let copy = root.appendingPathComponent("project.png")
        try bitmap().write(to: file)
        try fm.copyItem(at: file, to: copy)
        try check("unavailable")
        try save([file.path])
        for task in ["pg-x", "pg-ABC123", id + "\n", "../" + id, id + "/../" + id, "pg-" + String(repeating: "a", count: 25)] {
            try check("invalid", task: task)
        }
        for patch in [["kind": "code"], ["id": "pg-def456"]] {
            try save([file.path], patch)
            try check("invalid")
        }
        try save([file.path], ["status": "running"])
        try check("pending")
        try save([])
        try check("missing")
        try fm.removeItem(at: box)
        try save([], ["files": [copy.path], "copied": [copy.path]])
        try check("unavailable")
        try save([file.path], ["files": [copy.path], "copied": [copy.path]])
        try check("unavailable")
    }

    @Test func trialOnlyRequiresCompletedClaudeTrialInASession() throws {
        try setup()
        defer { try? fm.removeItem(at: root) }
        let file = box.appendingPathComponent("trial.png")
        try bitmap().write(to: file)
        let sender = ["agent": "claude", "session": "test-session"]
        let trial: [String: Any] = ["imageCheck": true, "from": sender]
        func verify(_ fields: [String: Any], _ expected: String) throws {
            try save([file.path], fields)
            let result = ImageProof.inspect(id: id, dataDir: root, trialOnly: true)
            #expect(result["state"] as? String == expected)
            let images = try #require(result["images"] as? [[String: Any]])
            #expect(images.count == (expected == "ready" ? 1 : 0))
        }
        try verify([:], "invalid")
        try check("ready")
        try verify(["from": sender], "invalid")
        try verify(["imageCheck": true], "invalid")
        for patch: [String: Any] in [
            ["imageCheck": 1], ["imageCheck": "true"], ["imageCheck": false],
            ["from": ["agent": "codex", "session": "test-session"]],
            ["from": ["agent": "claude"]], ["from": ["agent": "claude", "session": " \n\t"]],
            ["status": "failed"], ["status": "stopped"], ["status": NSNull()],
            ["id": "pg-other1"], ["kind": "general"]
        ] {
            try verify(trial.merging(patch) { _, new in new }, "invalid")
        }
        try verify(trial.merging(["status": "running"]) { _, new in new }, "pending")
        try verify(trial, "ready")
        try Data("fake".utf8).write(to: file)
        try verify(trial, "invalid")
    }

    @Test func rejectsForeignHiddenRawAndTraversalPaths() throws {
        try setup()
        defer { try? fm.removeItem(at: root) }
        let data = try bitmap()
        let good = box.appendingPathComponent("good.png")
        try data.write(to: good)
        var paths = [box.path + "/../../outside.png", box.path + "//good.png", good.path + "\0fake.png", "good.png"]
        for path in ["outside.png", "outputs/\(id)2/foreign.png", "outputs/\(id)/raw/draft.png",
                     "outputs/\(id)/.hidden.png", "outputs/\(id)/.dir/private.png"] {
            let file = root.appendingPathComponent(path)
            try fm.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
            try data.write(to: file)
            paths.append(file.path)
        }
        try save(paths, ["out_dir": root.path, "files": [good.path], "raw": [good.path]])
        try check("invalid")
        try save(paths + [good.path])
        #expect(try check("ready").compactMap { $0["name"] as? String } == ["good.png"])
    }

    @Test func rejectsLinkedFilesDirectoriesAndPipes() throws {
        try setup()
        defer { try? fm.removeItem(at: root) }
        let outside = root.appendingPathComponent("external.png")
        try bitmap().write(to: outside)
        let symlink = box.appendingPathComponent("link.png"), hard = box.appendingPathComponent("hard.png")
        let fifo = box.appendingPathComponent("pipe.png"), dir = box.appendingPathComponent("nested")
        try fm.createSymbolicLink(at: symlink, withDestinationURL: outside)
        try fm.createSymbolicLink(at: dir, withDestinationURL: root)
        try #require(mkfifo(fifo.path, 0o600) == 0)
        try save([symlink.path, dir.path + "/external.png", fifo.path])
        try check("invalid")
        try fm.linkItem(at: outside, to: hard)
        try save([hard.path])
        try check("invalid")
        let good = box.appendingPathComponent("good.png")
        try fm.copyItem(at: outside, to: good)
        try save([good.path])
        try check("ready")
        let saved = root.appendingPathComponent("saved")
        try fm.moveItem(at: meta, to: saved)
        try fm.createSymbolicLink(at: meta, withDestinationURL: saved)
        try check("invalid")
        try fm.removeItem(at: meta)
        try fm.linkItem(at: saved, to: meta)
        try check("invalid")
        try fm.removeItem(at: meta)
        try #require(mkfifo(meta.path, 0o600) == 0)
        try check("invalid")
    }

    @Test func rejectsTruncatedImagesEvenWithRestoredEndMarker() throws {
        try setup()
        defer { try? fm.removeItem(at: root) }
        for (type, ext, tail) in [("public.jpeg", "jpg", 2), ("public.png", "png", 12)] {
            let original = try bitmap(type)
            let half = original.prefix(original.count / 2)
            let file = box.appendingPathComponent("proof." + ext)
            try save([file.path])
            for bad in [Data("fake image".utf8), half, half + original.suffix(tail), original.dropLast(1)] {
                try bad.write(to: file)
                try check("invalid")
            }
        }
    }

    @Test func requiresAllPNGScanlinesEvenWithValidChunkChecksums() throws {
        try setup()
        defer { try? fm.removeItem(at: root) }
        let file = box.appendingPathComponent("two.png")
        try save([file.path])
        // 三份 2×2 RGB，块长度和 CRC 均正确。依次为完整图、截断的压缩流、只压了一行。
        for (encoded, state) in [
            ("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP4z8DAwPAfigAb8gP9EjvjQQAAAABJRU5ErkJggg==", "ready"),
            ("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAACklEQVR4nGP4z8DAwPAfl/aoZgAAAABJRU5ErkJggg==", "invalid"),
            ("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAD0lEQVR4nGP4z8DAwPAfAAcAAf9+CLHQAAAAAElFTkSuQmCC", "invalid")
        ] {
            try #require(Data(base64Encoded: encoded)).write(to: file)
            try check(state)
        }
    }

    @Test func rejectsOversizedInputBeforeDecode() throws {
        try setup()
        defer { try? fm.removeItem(at: root) }
        let file = box.appendingPathComponent("large.png")
        try save([file.path])
        try bitmap(width: 8193, height: 1).write(to: file)
        try check("invalid")
        for target in [file, meta] {
            let handle = try FileHandle(forWritingTo: target)
            try handle.truncate(atOffset: 100 * 1024 * 1024)
            try handle.close()
            try check("invalid")
        }
    }
}
