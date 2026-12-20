import AppKit
import SwiftUI
import Testing
@testable import PigeonNotch

// 刘海形状：从收起长到展开的每一帧都要是一个贴着顶边、不超出边界、两角圆的形状。
// 设了 NOTCH_SHAPE_DIR 时，把收起、动画中间（0.3、0.6）、展开四帧画成 PNG，人眼看过渡是否连贯。

private struct Frame { var w: CGFloat; var h: CGFloat; var bottom: CGFloat }
private let idle = Frame(w: 343, h: 32, bottom: NotchGeometry.idleRadius)
private let open = Frame(w: 456, h: 300, bottom: NotchGeometry.openRadius)
private func lerp(_ t: CGFloat) -> Frame {
    Frame(w: idle.w + (open.w - idle.w) * t, h: idle.h + (open.h - idle.h) * t, bottom: idle.bottom + (open.bottom - idle.bottom) * t)
}

@Test func notchShapeStaysInsideAndTouchesTop() throws {
    for i in 0...10 {
        let f = lerp(CGFloat(i) / 10)
        let r = CGRect(x: 0, y: 0, width: f.w, height: f.h)
        let p = NotchShape(flare: NotchGeometry.flare, bottomRadius: f.bottom).path(in: r)
        let b = p.boundingRect
        #expect(abs(b.minX - r.minX) < 0.5 && abs(b.maxX - r.maxX) < 0.5, "第 \(i) 帧左右要贴边")
        #expect(abs(b.minY - r.minY) < 0.5 && abs(b.maxY - r.maxY) < 0.5, "第 \(i) 帧上下要贴边")
        // 顶边正中是实心的，下沿四角是空的（圆角）
        #expect(p.contains(CGPoint(x: r.midX, y: 1)))
        #expect(!p.contains(CGPoint(x: NotchGeometry.flare + 1, y: r.maxY - 1)))
        #expect(!p.contains(CGPoint(x: r.maxX - NotchGeometry.flare - 1, y: r.maxY - 1)))
        // 反弯在 y = flare 处接上直边。避免让 contains 的水平射线恰好穿过两侧的曲线端点。
        // 在接点上、下半个点各取样，两翼的外侧必须空，靠内的直边必须实。
        let edge = NotchGeometry.flare
        for y in [edge - 0.5, edge + 0.5] {
            for x in [CGFloat(1), r.width - 1] {
                #expect(!p.contains(CGPoint(x: x, y: y)), "第 \(i) 帧反弯外侧 \(x), \(y)")
            }
            for x in [edge + 1, r.width - edge - 1] {
                #expect(p.contains(CGPoint(x: x, y: y)), "第 \(i) 帧反弯内侧 \(x), \(y)")
            }
        }
        var ends: [CGPoint] = []
        p.forEach { element in
            if case .curve(let end, _, _) = element { ends.append(end) }
        }
        #expect(ends.first == CGPoint(x: edge, y: edge))
        let right = try #require(ends.last)
        // SwiftUI 路径可能按单精度保存分数宽度。容差小于千分之一点。
        #expect(abs(right.x - r.maxX) < 0.001 && right.y == r.minY)
    }
}

@Test func menuShapeHasFourRoundCorners() {
    let r = CGRect(x: 0, y: 0, width: 400, height: 300)
    let p = NotchShape(flare: 0, bottomRadius: NotchGeometry.menuRadius, topRadius: NotchGeometry.menuRadius).path(in: r)
    for c in [CGPoint(x: 1, y: 1), CGPoint(x: 399, y: 1), CGPoint(x: 1, y: 299), CGPoint(x: 399, y: 299)] {
        #expect(!p.contains(c))
    }
    #expect(p.contains(CGPoint(x: 200, y: 150)))
}

// 灵动岛：收起是一颗悬着的胶囊（上下都是半圆），展开是四角圆的面板；灯效沿着走的边，刘海不走顶边、胶囊走一整圈
@Test func islandShapeIsAPillAndOpensRound() {
    var g = NotchGeometry()
    g.island = true
    g.topHeight = 32
    #expect(g.topGap == 4 && g.rowHeight == 24 && g.edgeFlare == 0 && g.idleCorner == 12)
    g.topHeight = 24
    #expect(g.topGap == 3 && g.rowHeight == 18)
    let r = CGRect(x: 0, y: 0, width: 120, height: 24)
    let pill = NotchShape(flare: 0, bottomRadius: 12, topRadius: 12).path(in: r)
    for c in [CGPoint(x: 1, y: 1), CGPoint(x: 119, y: 1), CGPoint(x: 1, y: 23), CGPoint(x: 119, y: 23)] { #expect(!pill.contains(c)) }
    // 左右两头是整个半圆：离端点 3、离上下沿 3 的地方已经在外面
    #expect(!pill.contains(CGPoint(x: 3, y: 3)) && pill.contains(CGPoint(x: 6, y: 12)) && pill.contains(CGPoint(x: 60, y: 1)))
    // 自动：现在的刘海（一百七八十宽）还是刘海，很窄的开孔当成小圆孔用灵动岛，没有开孔的外接屏照旧；设置里选了就照选的
    #expect(!NotchGeometry.usesIsland(form: .auto, hasNotch: true, notchWidth: 179))
    #expect(NotchGeometry.usesIsland(form: .auto, hasNotch: true, notchWidth: 46))
    #expect(!NotchGeometry.usesIsland(form: .auto, hasNotch: false, notchWidth: 12))
    #expect(NotchGeometry.usesIsland(form: .island, hasNotch: false, notchWidth: 12))
    #expect(!NotchGeometry.usesIsland(form: .notch, hasNotch: true, notchWidth: 46))
    // 贴顶的刘海不受影响
    var n = NotchGeometry()
    n.topHeight = 32
    #expect(n.topGap == 0 && n.rowHeight == 32 && n.edgeFlare == NotchGeometry.flare && n.idleCorner == 13)
}

@Test func lightOutlineSkipsTheTopEdgeOnANotch() {
    let r = CGRect(x: 0, y: 0, width: 260, height: 32)
    let notch = NotchShape(flare: NotchGeometry.flare, bottomRadius: 13)
    // 描 2 宽的边：下沿正中在边上，顶边正中不在（顶边贴着屏幕上沿，不该发光）
    let edge = notch.outline(in: r).cgPath.copy(strokingWithWidth: 2, lineCap: .round, lineJoin: .round, miterLimit: 1)
    #expect(edge.contains(CGPoint(x: 130, y: 32)) && !edge.contains(CGPoint(x: 130, y: 0)))
    let pill = NotchShape(flare: 0, bottomRadius: 16, topRadius: 16)
    let ring = pill.outline(in: r).cgPath.copy(strokingWithWidth: 2, lineCap: .round, lineJoin: .round, miterLimit: 1)
    #expect(ring.contains(CGPoint(x: 130, y: 32)) && ring.contains(CGPoint(x: 130, y: 0)))
}

// 镂空图：只在边缘那一圈透光，形状正中和远处都不透；上下没画反（光在下沿，不在上面）
@Test func lightMaskGlowsAlongTheEdgeOnly() throws {
    let pad = LightRing.pad
    let size = CGSize(width: 260 + 2 * pad, height: 32 + 2 * pad)
    let inner = CGRect(x: pad, y: pad, width: 260, height: 32)
    let outline = NotchShape(flare: NotchGeometry.flare, bottomRadius: 13).outline(in: inner).cgPath
    for style in [NotchLight.aurora, .pixel] {
        let img = try #require(LightMask.image(size: size, scale: 1, outline: outline, style: style))
        let data = try #require(img.dataProvider?.data as Data?)
        // 左上角为原点的点 (x, y) 的不透明度
        func alpha(_ x: CGFloat, _ y: CGFloat) -> UInt8 { data[Int(y) * img.bytesPerRow + Int(x) * 4 + 3] }
        var lit = 0
        for dx in -2...2 { for dy in -2...2 where alpha(size.width / 2 + CGFloat(dx), inner.maxY + CGFloat(dy)) > 60 { lit += 1 } }
        #expect(lit > 0, "\(style) 下沿正中要亮")
        #expect(alpha(size.width / 2, inner.midY) < 40, "\(style) 形状正中不亮")
        #expect(alpha(size.width / 2, 1) < 40, "\(style) 上面不亮")
    }
    // 像素流光分了档，而且同一张图每次算出来一样
    let a = try #require(LightMask.pixelCells(size: size, outline: outline)), b = try #require(LightMask.pixelCells(size: size, outline: outline))
    #expect(a == b && Set(a.flatMap { $0 }).isSubset(of: Set(LightMask.levels)) && Set(a.flatMap { $0 }).count >= 3)
}

@MainActor @Test func renderLightPreviewsWhenAsked() throws {
    guard let dir = ProcessInfo.processInfo.environment["NOTCH_SHAPE_DIR"] else { return }
    let colors: [UInt32] = [AgentKind.claude.identityHex, AgentKind.codex.identityHex, AgentKind.deepseek.identityHex]
    for style in [NotchLight.aurora, .pixel] {
        let notch = try #require(LightPreview.png(size: CGSize(width: 260, height: 32), shape: NotchShape(flare: NotchGeometry.flare, bottomRadius: 13), style: style, colors: colors))
        try notch.write(to: URL(fileURLWithPath: "\(dir)/light-\(style.rawValue)-notch.png"))
        let island = try #require(LightPreview.png(size: CGSize(width: 120, height: 24), shape: NotchShape(flare: 0, bottomRadius: 12, topRadius: 12), style: style, colors: colors))
        try island.write(to: URL(fileURLWithPath: "\(dir)/light-\(style.rawValue)-island.png"))
    }
}

@MainActor @Test func renderShapeFramesWhenAsked() throws {
    guard let dir = ProcessInfo.processInfo.environment["NOTCH_SHAPE_DIR"] else { return }
    for t in [0, 0.3, 0.6, 1.0] as [CGFloat] {
        let f = lerp(t)
        let view = ZStack(alignment: .top) {
            Color(white: 0.85)
            NotchShape(flare: NotchGeometry.flare, bottomRadius: f.bottom).fill(Color.black).frame(width: f.w, height: f.h)
        }
        .frame(width: open.w + 40, height: open.h + 20)
        let r = ImageRenderer(content: view)
        r.scale = 2
        guard let img = r.nsImage, let tiff = img.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff),
              let png = rep.representation(using: .png, properties: [:]) else { continue }
        try png.write(to: URL(fileURLWithPath: "\(dir)/shape-\(Int(t * 100)).png"))
    }
}
