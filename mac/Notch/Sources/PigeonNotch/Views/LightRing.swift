import AppKit
import QuartzCore
import SwiftUI

// 环绕刘海的一圈光（流光、像素流光）。和光带一样交给 Core Animation：
// 一条横着的渐变色带在一张不动的“镂空图”后面走，镂空图只在刘海的边缘那一圈透光。
// 色带的移动在渲染服务里跑，应用自己不每帧重画；不流动时（都闲着、减少动态效果）就是一张静止的图。

private func cg(_ hex: UInt32, alpha: CGFloat = 1) -> CGColor {
    CGColor(srgbRed: CGFloat((hex >> 16) & 0xff) / 255, green: CGFloat((hex >> 8) & 0xff) / 255,
            blue: CGFloat(hex & 0xff) / 255, alpha: alpha)
}

/// 镂空图：沿着刘海的边画一圈，越往外越淡。纯计算，测试和预览图也用它
enum LightMask {
    /// 像素流光一格多大、格与格之间空多少
    static let cell: CGFloat = 4
    static let cellGap: CGFloat = 1
    /// 像素流光分几档亮度
    static let levels: [CGFloat] = [0, 0.2, 0.42, 0.7, 1]

    /// outline 用左上角为原点的坐标（和 SwiftUI 一样），size 是整张图的大小（点），scale 是每点几个像素
    static func image(size: CGSize, scale: CGFloat, outline: CGPath, style: NotchLight) -> CGImage? {
        let w = Int((size.width * scale).rounded(.up)), h = Int((size.height * scale).rounded(.up))
        guard w > 0, h > 0, w < 8192, h < 8192,
              let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0,
                                  space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
        else { return nil }
        // 翻成左上角为原点
        ctx.translateBy(x: 0, y: CGFloat(h))
        ctx.scaleBy(x: scale, y: -scale)
        let white = CGColor(gray: 1, alpha: 1)
        if style == .pixel {
            guard let cells = pixelCells(size: size, outline: outline) else { return nil }
            for (row, line) in cells.enumerated() {
                for (col, a) in line.enumerated() where a > 0 {
                    ctx.setFillColor(CGColor(gray: 1, alpha: a))
                    ctx.fill(CGRect(x: CGFloat(col) * cell, y: CGFloat(row) * cell, width: cell - cellGap, height: cell - cellGap))
                }
            }
        } else {
            ctx.setLineCap(.round)
            ctx.setLineJoin(.round)
            // 外面一大圈淡的光晕，里面一圈亮的
            ctx.setShadow(offset: .zero, blur: 11 * scale, color: white)
            ctx.setStrokeColor(CGColor(gray: 1, alpha: 0.8))
            ctx.setLineWidth(4)
            ctx.addPath(outline)
            ctx.strokePath()
            ctx.setShadow(offset: .zero, blur: 3.5 * scale, color: white)
            ctx.setStrokeColor(white)
            ctx.setLineWidth(2)
            ctx.addPath(outline)
            ctx.strokePath()
        }
        return ctx.makeImage()
    }

    /// 像素流光每一格多亮（0 到 1，已经分好档）：先把那条边在一张很小的图上画糊，一个像素就是一格
    static func pixelCells(size: CGSize, outline: CGPath) -> [[CGFloat]]? {
        let cols = Int((size.width / cell).rounded(.up)), rows = Int((size.height / cell).rounded(.up))
        guard cols > 0, rows > 0,
              let small = CGContext(data: nil, width: cols, height: rows, bitsPerComponent: 8, bytesPerRow: cols,
                                    space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue),
              let data = small.data
        else { return nil }
        small.setFillColor(CGColor(gray: 0, alpha: 1))
        small.fill(CGRect(x: 0, y: 0, width: cols, height: rows))
        small.translateBy(x: 0, y: CGFloat(rows))
        small.scaleBy(x: 1 / cell, y: -1 / cell)
        let white = CGColor(gray: 1, alpha: 1)
        small.setLineCap(.round)
        small.setLineJoin(.round)
        small.setShadow(offset: .zero, blur: 2.2, color: white)
        small.setStrokeColor(white)
        small.setLineWidth(cell * 1.6)
        small.addPath(outline)
        small.strokePath()
        let bytes = data.bindMemory(to: UInt8.self, capacity: cols * rows)
        var out: [[CGFloat]] = []
        for row in 0..<rows {
            var line: [CGFloat] = []
            for col in 0..<cols {
                // 加一点固定的抖动，亮度的分界不是一条齐线，像撒了一把像素
                let v = CGFloat(bytes[row * small.bytesPerRow + col]) / 255 + (noise(col, row) - 0.5) * 0.2
                line.append(levels.min { abs($0 - v) < abs($1 - v) } ?? 0)
            }
            out.append(line)
        }
        return out
    }

    /// 由格子位置算出的固定“随机数”，0 到 1。同一格每次一样，重画不会闪
    static func noise(_ x: Int, _ y: Int) -> CGFloat {
        var n = UInt32(truncatingIfNeeded: x &* 73856093 ^ y &* 19349663)
        n = (n ^ (n >> 13)) &* 1274126177
        return CGFloat((n ^ (n >> 16)) & 0xffff) / 65535
    }
}

/// 环绕的光。铺在黑色形状后面，比形状四周各大 `pad`
struct LightRing: NSViewRepresentable {
    /// 光往形状外面漫出多少
    nonisolated static let pad: CGFloat = 14

    var style: NotchLight
    var shape: NotchShape
    var plan: LightPlan
    /// 面板展开了：这一圈淡掉，动画也停
    var hidden: Bool

    func makeNSView(context: Context) -> LightRingLayerView { LightRingLayerView() }

    func updateNSView(_ view: LightRingLayerView, context: Context) {
        view.apply(style: style, shape: shape, plan: plan, hidden: hidden)
    }
}

final class LightRingLayerView: NSView {
    private let root = CALayer()
    private let band = CAGradientLayer()
    private let hole = CALayer()

    private var style: NotchLight = .aurora
    private var shape = NotchShape(flare: 0, bottomRadius: 0)
    private var plan: LightPlan?
    private var hiddenNow = false
    /// 镂空图是照什么画的：大小、外形、样式都没变就不重画
    private var maskKey = ""
    private var motionKey = ""

    override init(frame: NSRect) {
        super.init(frame: frame)
        wantsLayer = true
        layer?.masksToBounds = false
        band.startPoint = CGPoint(x: 0, y: 0.5)
        band.endPoint = CGPoint(x: 1, y: 0.5)
        band.anchorPoint = CGPoint(x: 0, y: 0)
        root.addSublayer(band)
        root.mask = hole
        layer?.addSublayer(root)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override func hitTest(_ point: NSPoint) -> NSView? { nil }
    override var wantsUpdateLayer: Bool { true }

    func apply(style: NotchLight, shape: NotchShape, plan: LightPlan, hidden: Bool) {
        self.style = style
        self.shape = shape
        self.plan = plan
        hiddenNow = hidden
        refresh()
    }

    override func layout() {
        super.layout()
        refresh()
    }

    override func viewDidChangeBackingProperties() {
        super.viewDidChangeBackingProperties()
        maskKey = ""
        refresh()
    }

    /// 色带一个来回多宽：像素流光凑成整格，一格一格走才对得上
    private func period(_ width: CGFloat) -> CGFloat {
        style == .pixel ? (width / LightMask.cell).rounded(.up) * LightMask.cell : width
    }

    private func refresh() {
        guard let plan, bounds.width > 1, bounds.height > 1 else { return }
        let scale = window?.backingScaleFactor ?? 2
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        root.frame = bounds
        hole.frame = bounds
        hole.contentsScale = scale
        root.opacity = plan.dim ? 0.5 : 1

        // 展开时形状每一帧都在变，这一圈反正看不见，不跟着重画
        if !hiddenNow {
            let key = "\(style.rawValue) \(bounds.size) \(shape.flare) \(shape.bottomRadius) \(shape.topRadius) \(scale)"
            if key != maskKey {
                maskKey = key
                let inner = CGRect(x: LightRing.pad, y: LightRing.pad, width: bounds.width - 2 * LightRing.pad, height: bounds.height - 2 * LightRing.pad)
                hole.contents = LightMask.image(size: bounds.size, scale: scale, outline: shape.outline(in: inner).cgPath, style: style)
            }
        }

        // 色带：两个来回那么宽，往左走一个来回正好接上
        let p = period(bounds.width)
        band.frame = CGRect(x: 0, y: 0, width: p * 2, height: bounds.height)
        let loop = plan.colors + [plan.colors[0]]
        band.colors = (loop.dropLast() + loop).map { cg($0) }
        let n = Double(band.colors?.count ?? 2) - 1
        band.locations = (0...Int(n)).map { NSNumber(value: Double($0) / n) }

        let moving = plan.moving && !hiddenNow
        let mKey = "\(moving) \(style.rawValue) \(p) \(plan.fast)"
        if mKey != motionKey {
            motionKey = mKey
            band.removeAnimation(forKey: "flow")
            if moving { band.add(flow(period: p, fast: plan.fast), forKey: "flow") }
        }
        CATransaction.commit()
    }

    private func flow(period p: CGFloat, fast: Bool) -> CAAnimation {
        if style == .pixel {
            // 一格一格地跳
            let steps = max(1, Int((p / LightMask.cell).rounded()))
            let a = CAKeyframeAnimation(keyPath: "position.x")
            a.values = (0...steps).map { -CGFloat($0) * LightMask.cell }
            a.calculationMode = .discrete
            a.duration = Double(steps) * (fast ? 0.05 : 0.09)
            a.repeatCount = .infinity
            a.isRemovedOnCompletion = false
            return a
        }
        let a = CABasicAnimation(keyPath: "position.x")
        a.fromValue = 0
        a.toValue = -p
        a.duration = fast ? 3.2 : 6.5
        a.repeatCount = .infinity
        a.timingFunction = CAMediaTimingFunction(name: .linear)
        // 窗口收起、换 Space 后回来接着走
        a.isRemovedOnCompletion = false
        return a
    }
}

/// 不靠窗口，直接把“黑色形状加一圈光”合成一张图：测试和文档截图用，也用来核对镂空图的朝向
enum LightPreview {
    static func png(size: CGSize, shape: NotchShape, style: NotchLight, colors: [UInt32], scale: CGFloat = 2, backdrop: UInt32 = 0x3a4252) -> Data? {
        let pad = LightRing.pad
        let full = CGSize(width: size.width + 2 * pad, height: size.height + 2 * pad)
        let inner = CGRect(x: pad, y: pad, width: size.width, height: size.height)
        let w = Int(full.width * scale), h = Int(full.height * scale)
        guard let mask = LightMask.image(size: full, scale: scale, outline: shape.outline(in: inner).cgPath, style: style),
              let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
                                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue),
              !colors.isEmpty
        else { return nil }
        let all = CGRect(x: 0, y: 0, width: w, height: h)
        ctx.setFillColor(cg(backdrop))
        ctx.fill(all)
        // 透过镂空图画渐变：先画镂空图，再只在它不透明的地方画颜色
        ctx.beginTransparencyLayer(auxiliaryInfo: nil)
        ctx.draw(mask, in: all)
        ctx.setBlendMode(.sourceIn)
        let loop = colors + [colors[0]]
        if let grad = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: loop.map { cg($0) } as CFArray, locations: nil) {
            ctx.drawLinearGradient(grad, start: .zero, end: CGPoint(x: CGFloat(w), y: 0), options: [])
        }
        ctx.endTransparencyLayer()
        ctx.setBlendMode(.normal)
        // 黑色形状盖在上面
        ctx.translateBy(x: 0, y: CGFloat(h))
        ctx.scaleBy(x: scale, y: -scale)
        ctx.addPath(shape.path(in: inner).cgPath)
        ctx.setFillColor(CGColor(gray: 0, alpha: 1))
        ctx.fillPath()
        guard let img = ctx.makeImage() else { return nil }
        return NSBitmapImageRep(cgImage: img).representation(using: .png, properties: [:])
    }
}
