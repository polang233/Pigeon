// 画 dmg 安装窗口的背景图：左边放 Pigeon、右边放“应用程序”，中间一个箭头，上面一行中英双语的“拖过去”，
// 下面一行指向说明文件。图标本身由访达画，这里画底图（有插画用插画，没有用渐变）、箭头和字。
// 用法：swift mac/scripts/dmg-background.swift <输出目录>
// 产出 background.png（1x）和 background@2x.png；build-dmg.sh 再用 tiffutil 合成一张带两种分辨率的 background.tiff。
// 位置和 dmg-layout.applescript 里摆图标的坐标是一套（窗口内容区 640×480，坐标原点在左上）。
// 内容都在上面 430 点以内：看的人访达开着路径栏、状态栏时，这两条会盖住窗口底下 40 多点，那里只有底色。
//
// 配色：访达在浅色模式下用黑字、深色模式下用白字写图标名，背景图不跟着变。
// 所以底色取中间调的蓝灰（黑字约 6:1、白字约 3.5:1 都看得清），自己的字用白色加淡阴影。
import AppKit

let W: CGFloat = 640, H: CGFloat = 480
let artURL = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../Resources/dmg-background-art.png").standardized
let pigeonAt = CGPoint(x: 170, y: 200), appsAt = CGPoint(x: 470, y: 200), readmeAt = CGPoint(x: 470, y: 340)

func render(scale: CGFloat) -> Data {
    let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(W * scale), pixelsHigh: Int(H * scale),
                               bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
                               colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    rep.size = NSSize(width: W, height: H)
    NSGraphicsContext.saveGraphicsState()
    let ctx = NSGraphicsContext(bitmapImageRep: rep)!
    NSGraphicsContext.current = ctx
    let cg = ctx.cgContext
    // 翻成左上角为原点，和访达的图标坐标一致
    cg.translateBy(x: 0, y: H)
    cg.scaleBy(x: 1, y: -1)

    // 底图：mac/Resources/dmg-background-art.png（1280×960 的像素风插画，不带字）；没有就用上浅下深的蓝灰
    if let art = NSImage(contentsOf: artURL) {
        cg.saveGState()
        cg.translateBy(x: 0, y: H)
        cg.scaleBy(x: 1, y: -1)
        ctx.imageInterpolation = .none
        art.draw(in: NSRect(x: 0, y: 0, width: W, height: H))
        cg.restoreGState()
    } else {
        let top = NSColor(srgbRed: 0x8F / 255, green: 0x9B / 255, blue: 0xA9 / 255, alpha: 1)
        let bottom = NSColor(srgbRed: 0x71 / 255, green: 0x7D / 255, blue: 0x8C / 255, alpha: 1)
        NSGradient(starting: bottom, ending: top)!.draw(in: NSRect(x: 0, y: 0, width: W, height: H), angle: -90)
    }

    // 箭头：从 Pigeon 指向“应用程序”
    let y = pigeonAt.y - 8
    let x0 = pigeonAt.x + 72, x1 = appsAt.x - 72
    cg.setStrokeColor(NSColor.white.withAlphaComponent(0.85).cgColor)
    cg.setLineWidth(5)
    cg.setLineCap(.round)
    cg.setLineJoin(.round)
    cg.setLineDash(phase: 0, lengths: [0.5, 12])
    cg.move(to: CGPoint(x: x0, y: y))
    cg.addLine(to: CGPoint(x: x1 - 14, y: y))
    cg.strokePath()
    cg.setLineDash(phase: 0, lengths: [])
    cg.move(to: CGPoint(x: x1 - 18, y: y - 14))
    cg.addLine(to: CGPoint(x: x1, y: y))
    cg.addLine(to: CGPoint(x: x1 - 18, y: y + 14))
    cg.strokePath()

    // 字：用 AppKit 画要先翻回来
    func text(_ s: String, size: CGFloat, weight: NSFont.Weight, alpha: CGFloat, centerX: CGFloat, topY: CGFloat, align: NSTextAlignment = .center, width: CGFloat = W - 40) {
        let shadow = NSShadow()
        shadow.shadowColor = NSColor.black.withAlphaComponent(0.25)
        shadow.shadowOffset = NSSize(width: 0, height: -1)
        shadow.shadowBlurRadius = 2
        let para = NSMutableParagraphStyle()
        para.alignment = align
        let attrs: [NSAttributedString.Key: Any] = [
            .font: NSFont.systemFont(ofSize: size, weight: weight),
            .foregroundColor: NSColor.white.withAlphaComponent(alpha),
            .paragraphStyle: para, .shadow: shadow,
        ]
        let str = NSAttributedString(string: s, attributes: attrs)
        let h = str.boundingRect(with: NSSize(width: width, height: 200), options: [.usesLineFragmentOrigin]).height
        cg.saveGState()
        cg.translateBy(x: 0, y: topY + h)
        cg.scaleBy(x: 1, y: -1)
        let x = align == .center ? centerX - width / 2 : centerX
        str.draw(with: NSRect(x: x, y: 0, width: width, height: h), options: [.usesLineFragmentOrigin])
        cg.restoreGState()
    }
    text("把 Pigeon 拖到“应用程序”里", size: 20, weight: .semibold, alpha: 1, centerX: W / 2, topY: 34)
    text("Drag Pigeon onto the Applications folder", size: 13, weight: .regular, alpha: 0.9, centerX: W / 2, topY: 64)
    // 底下一行：说明文件放在右下，字靠右贴着它
    let left = readmeAt.x - 64 - 380
    text("第一次打开被拦下？看这份说明 →", size: 14, weight: .medium, alpha: 1, centerX: left, topY: readmeAt.y - 26, align: .right, width: 380)
    text("Blocked on first open? Read this first →", size: 12, weight: .regular, alpha: 0.9, centerX: left, topY: readmeAt.y - 4, align: .right, width: 380)

    NSGraphicsContext.restoreGraphicsState()
    return rep.representation(using: .png, properties: [:])!
}

let out = URL(fileURLWithPath: CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : ".")
try! FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
try! render(scale: 1).write(to: out.appendingPathComponent("background.png"))
try! render(scale: 2).write(to: out.appendingPathComponent("background@2x.png"))
print("已画好 \(out.path)/background.png、background@2x.png（\(Int(W))×\(Int(H))）")
