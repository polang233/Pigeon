import Darwin
import Foundation
import ImageIO
import zlib

/// 只证明检查时收件箱里的成品能解码。任务是否成功、生成来源和内容质量另看。
enum ImageProof {
    private struct Run: Decodable {
        let id, kind: String
        let status: String?
        let outputs, copied, files: [String]?
    }

    // 试画单独按严格类型读取，避免把数字 1 当作 true，也不让普通任务依赖试画字段。
    private struct Trial: Decodable {
        struct Sender: Decodable { let agent, session: String }
        let imageCheck: Bool
        let from: Sender
    }

    private enum Failure: String, Error { case invalid, unavailable }
    private static let openFlags = O_RDONLY | O_CLOEXEC | O_NOFOLLOW_ANY | O_NONBLOCK
    private static let maxBytes = 24 * 1024 * 1024
    private static let maxPixels = 4096 * 4096
    private static let thumbnailSide = 256

    /// 由 Hub 传入 Paths.dataDir。同步读盘和解码，宜在后台按需调用。
    static func inspect(id: String, dataDir: URL, trialOnly: Bool = false) -> [String: Any] {
        func empty(_ state: String) -> [String: Any] { ["state": state, "images": [[String: Any]]()] }
        guard Hub.isRunID(id), dataDir.isFileURL, !dataDir.path.utf8.contains(0) else { return empty("invalid") }
        let root = open(dataDir.path, openFlags | O_DIRECTORY)
        guard root >= 0 else { return empty("unavailable") }
        defer { close(root) }
        let meta: Data
        do {
            meta = try readFile("runs/\(id).meta.json", at: root, limit: 2 * 1024 * 1024)
        } catch Failure.unavailable { return empty("unavailable") }
        catch { return empty("invalid") }
        let decoder = JSONDecoder()
        guard let run = try? decoder.decode(Run.self, from: meta), run.id == id, run.kind == "image"
        else { return empty("invalid") }
        if run.status == "running" { return empty("pending") }
        if trialOnly {
            guard run.status == "done", let trial = try? decoder.decode(Trial.self, from: meta),
                  trial.imageCheck, trial.from.agent == "claude",
                  !trial.from.session.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            else { return empty("invalid") }
        }

        // finishOutputs 复制即删时清空 outputs。files / copied 只用来区分没产出和不再保留。
        guard let outputs = run.outputs, !outputs.isEmpty else {
            let removed = run.copied?.isEmpty == false || run.files?.isEmpty == false
            return empty(removed ? "unavailable" : "missing")
        }

        let box = "outputs/\(id)/"
        let prefix = dataDir.path + "/" + box
        var images = [[String: Any]](), seen = Set<String>()
        var rejected = false, remaining = 3 * maxBytes, attempts = 8
        for path in outputs.prefix(64) where seen.insert(path).inserted {
            guard let file = product(path, prefix: prefix),
                  ["png", "jpg", "jpeg", "webp"].contains((file.name as NSString).pathExtension.lowercased())
            else { rejected = true; continue }
            do {
                let data = try readFile(box + file.relative, at: root, limit: min(maxBytes, remaining))
                remaining -= data.count
                attempts -= 1
                if let image = autoreleasepool(invoking: { decode(data, name: file.name) }) {
                    images.append(image)
                } else { rejected = true }
            } catch Failure.unavailable { continue }
            catch { rejected = true }
            if images.count == 3 || attempts == 0 || remaining == 0 { break }
        }
        if images.isEmpty { return empty(rejected ? "invalid" : "unavailable") }
        return ["state": "ready", "images": images]
    }

    // 按文件系统的字节边界切分，避免组合字符让 Swift 把斜杠或前导点并进别的字符。
    private static func product(_ path: String, prefix: String) -> (relative: String, name: String)? {
        guard path.utf8.count < MAXPATHLEN, path.utf8.starts(with: prefix.utf8),
              !path.unicodeScalars.contains(where: { CharacterSet.controlCharacters.contains($0) || $0 == "\\" })
        else { return nil }
        let relative = path.utf8.dropFirst(prefix.utf8.count)
        let parts = relative.split(separator: 47, omittingEmptySubsequences: false)
        guard let last = parts.last, parts.allSatisfy({ !$0.isEmpty && $0.first != 46 }),
              !parts.dropLast().contains(where: { String(decoding: $0, as: UTF8.self).lowercased() == "raw" })
        else { return nil }
        return (String(decoding: relative, as: UTF8.self), String(decoding: last, as: UTF8.self))
    }

    // openat 一次拒绝路径上所有符号链接。管道不等写端，校验和限量读取共用同一个描述符。
    private static func readFile(_ path: String, at root: Int32, limit: Int) throws -> Data {
        let fd = openat(root, path, openFlags)
        guard fd >= 0 else { throw errno == ENOENT ? Failure.unavailable : Failure.invalid }
        defer { close(fd) }
        var info = stat()
        guard fstat(fd, &info) == 0, info.st_mode & S_IFMT == S_IFREG, info.st_nlink == 1,
              info.st_flags & UInt32(UF_HIDDEN) == 0, info.st_size > 0, info.st_size <= limit
        else { throw Failure.invalid }
        let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: false)
        guard let data = try handle.read(upToCount: Int(info.st_size)), data.count == info.st_size,
              fstat(fd, &info) == 0, info.st_nlink == 1, info.st_size == data.count else { throw Failure.invalid }
        return data
    }

    private static func decode(_ data: Data, name: String) -> [String: Any]? {
        let type: String
        switch (name as NSString).pathExtension.lowercased() {
        case "png":
            guard completePNG(data) else { return nil }
            type = "public.png"
        case "jpg", "jpeg":
            guard data.starts(with: [0xff, 0xd8, 0xff]), data.suffix(2).elementsEqual([0xff, 0xd9]) else { return nil }
            type = "public.jpeg"
        case "webp":
            guard data.count > 20, data.starts(with: "RIFF".utf8), data[8..<12].elementsEqual("WEBP".utf8),
                  data.withUnsafeBytes({ UInt32(littleEndian: $0.loadUnaligned(fromByteOffset: 4, as: UInt32.self)) }) == data.count - 8
            else { return nil }
            // 即使系统解码器只认第一帧，也不把动画当作静态成品。
            if data[12..<16].elementsEqual("VP8X".utf8), data[20] & 0x02 != 0 { return nil }
            type = "org.webmproject.webp"
        default: return nil
        }

        // 读过属性的 source 对截断的 JPEG 可能一直报 complete。用同一份受限数据另开 source
        // 强制解码整张，再检查解码状态，不能只看内嵌预览或缩略图。
        guard let header = CGImageSourceCreateWithData(data as CFData, nil),
              CGImageSourceGetType(header) as String? == type, CGImageSourceGetCount(header) == 1,
              let props = CGImageSourceCopyPropertiesAtIndex(header, 0, nil) as? [CFString: Any],
              let width = props[kCGImagePropertyPixelWidth] as? Int,
              let height = props[kCGImagePropertyPixelHeight] as? Int,
              (1...8192).contains(width), (1...8192).contains(height), width * height <= maxPixels,
              let source = CGImageSourceCreateWithData(data as CFData, nil),
              let full = CGImageSourceCreateImageAtIndex(source, 0, [kCGImageSourceShouldCacheImmediately: true] as CFDictionary),
              full.width == width, full.height == height, CGImageSourceGetStatus(source) == .statusComplete,
              CGImageSourceGetStatusAtIndex(source, 0) == .statusComplete else { return nil }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: thumbnailSide
        ]
        guard let small = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary),
              let thumbnail = thumbnailURL(small) else { return nil }
        return ["name": name, "width": width, "height": height, "thumbnail": thumbnail]
    }

    // 重绘到新的 sRGB 白底位图，既不照搬内嵌预览，也不带出原文件的 EXIF、文本和自定义色彩配置。
    private static func thumbnailURL(_ image: CGImage) -> String? {
        guard max(image.width, image.height) <= thumbnailSide,
              let space = CGColorSpace(name: CGColorSpace.sRGB),
              let context = CGContext(data: nil, width: image.width, height: image.height, bitsPerComponent: 8,
                                      bytesPerRow: 0, space: space, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
        else { return nil }
        let bounds = CGRect(x: 0, y: 0, width: image.width, height: image.height)
        context.setFillColor(gray: 1, alpha: 1)
        context.fill(bounds)
        context.draw(image, in: bounds)
        let output = NSMutableData()
        guard let clean = context.makeImage(),
              let dest = CGImageDestinationCreateWithData(output, "public.jpeg" as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(dest, clean, [kCGImageDestinationLossyCompressionQuality: 0.8] as CFDictionary)
        guard CGImageDestinationFinalize(dest) else { return nil }
        return "data:image/jpeg;base64," + (output as Data).base64EncodedString()
    }

    // ImageIO 对缺行的 PNG 也可能返回 complete，甚至每块的 CRC 都可以是对的。
    // 用固定缓冲区验证 IDAT 压缩流是否完整，展开字节数必须与扫描行吻合。
    private static func completePNG(_ data: Data) -> Bool {
        guard data.count >= 33, data.starts(with: [137, 80, 78, 71, 13, 10, 26, 10]) else { return false }
        return data.withUnsafeBytes { bytes in
            func word(_ offset: Int) -> UInt32 {
                UInt32(bigEndian: bytes.loadUnaligned(fromByteOffset: offset, as: UInt32.self))
            }
            let width = Int(word(16)), height = Int(word(20)), depth = Int(bytes[24])
            guard word(8) == 13, word(12) == 0x49484452, // IHDR
                  (1...8192).contains(width), (1...8192).contains(height), width * height <= maxPixels,
                  [1, 2, 4, 8, 16].contains(depth), bytes[28] <= 1,
                  let channels = [0: 1, 2: 3, 3: 1, 4: 2, 6: 4][Int(bytes[25])] else { return false }
            // 每行带一个滤波字节。Adam7 交错图片的七轮分别按整字节对齐。
            let passes = bytes[28] == 0 ? [(0, 0, 1, 1)] :
                [(0, 0, 8, 8), (4, 0, 8, 8), (0, 4, 4, 8), (2, 0, 4, 4),
                 (0, 2, 2, 4), (1, 0, 2, 2), (0, 1, 1, 2)]
            var expected = 0
            for (x, y, dx, dy) in passes where width > x && height > y {
                let columns = (width - x + dx - 1) / dx, rows = (height - y + dy - 1) / dy
                expected += rows * (1 + (columns * channels * depth + 7) / 8)
            }

            var stream = z_stream()
            guard inflateInit_(&stream, ZLIB_VERSION, Int32(MemoryLayout<z_stream>.size)) == Z_OK else { return false }
            defer { inflateEnd(&stream) }
            let buffer = UnsafeMutablePointer<UInt8>.allocate(capacity: 32768)
            defer { buffer.deallocate() }
            var offset = 8, status = Z_OK
            for _ in 0..<8192 {
                guard offset <= bytes.count - 12 else { return false }
                let length = Int(word(offset)), end = offset + 8 + length
                guard end <= bytes.count - 4 else { return false }
                let chunk = bytes.baseAddress!.advanced(by: offset + 4).assumingMemoryBound(to: UInt8.self)
                guard crc32(0, chunk, UInt32(length + 4)) == word(end) else { return false }
                switch word(offset + 4) {
                case 0x49444154: // IDAT
                    stream.next_in = UnsafeMutablePointer(mutating: chunk.advanced(by: 4))
                    stream.avail_in = UInt32(length)
                    while stream.avail_in > 0 {
                        guard status == Z_OK else { return false }
                        stream.next_out = buffer
                        stream.avail_out = 32768
                        status = inflate(&stream, Z_NO_FLUSH)
                        guard stream.total_out <= expected else { return false }
                    }
                case 0x49454e44: // IEND
                    return status == Z_STREAM_END && stream.total_out == expected && length == 0 && end + 4 == bytes.count
                case 0x6163544c: return false // acTL，动画
                default: break
                }
                offset = end + 4
            }
            return false
        }
    }
}
