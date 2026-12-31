import AppKit
import SwiftUI

// 各家 agent 的标志和信鸽。标志读网页那份 web/assets/agent-logos.svg，信鸽照 web/art/brand.js 的网格原样搬过来。字符对应调色板，'.' 是透明。

enum PixelArt {
    // 信鸽：朝右飞，脖子一圈绿紫的光泽，嘴上一点白，脚下挂一封封了红蜡的信。身子用发信那个 agent 的颜色
    static let pigeonBody = [
        "......................", "..............BBB.....", ".............BBBBBc...", ".............BBBkBYY..",
        ".............NNPBB....", "TT.........BBNPNBB....", "TTTT..BBBBBBBBBBBB....", "DTTTBBBBBBBBBBBBB.....",
        "DDTTBBBBBBBBBBBBB.....", "...DBBBBBBBBBBBB......", ".....LLLLLLLLLL.......", "......LLLLLLLL........",
    ]
    static let pigeonWing = [
        "......................", "......................", "......................", "......................",
        "......WWWWWW..........", "...WWWWWWWWWW.........", ".DDWbbbWbbbWW.........", "DDDWWWWWWWWW..........",
        ".DDDDWWWW.............",
    ]
    static let pigeonLetter = [
        ".........F..F.........", ".......EEEEEEEE.......", ".......EeEEEEeE.......", ".......EEeSSeEe.......",
        ".......eeeeeeee.......",
    ]

    static func pigeonPalette(_ base: UInt32) -> [Character: UInt32] {
        let dark = mix(base, 0x1a1714, 0.42)
        return ["B": base, "L": mix(base, 0xffffff, 0.5), "W": mix(base, 0xffffff, 0.28), "b": dark, "D": dark,
                "T": mix(base, 0x1a1714, 0.18), "N": 0x4fc3b0, "P": 0x9a7bd0, "k": 0x17140f, "Y": 0xf2b84b,
                "c": 0xf6f1e7, "F": 0xe8918f, "E": 0xfffaf0, "e": 0xcbb894, "S": 0xd94a3d]
    }

    static func mix(_ a: UInt32, _ b: UInt32, _ t: Double) -> UInt32 {
        func ch(_ v: UInt32, _ s: UInt32) -> Double { Double((v >> s) & 0xff) }
        func m(_ s: UInt32) -> UInt32 { UInt32((ch(a, s) * (1 - t) + ch(b, s) * t).rounded()) << s }
        return m(16) | m(8) | m(0)
    }

    /// 把网格画进 ctx，原点在 (ox, oy)，一格 cell 大
    static func draw(_ grid: [String], palette: [Character: UInt32], in ctx: inout GraphicsContext, ox: CGFloat = 0, oy: CGFloat = 0, cell: CGFloat) {
        for (y, row) in grid.enumerated() {
            let chars = Array(row)
            var x = 0
            while x < chars.count {
                let c = chars[x]
                var e = x
                while e < chars.count && chars[e] == c { e += 1 }
                if let hex = palette[c] {
                    let r = CGRect(x: ox + CGFloat(x) * cell, y: oy + CGFloat(y) * cell, width: CGFloat(e - x) * cell, height: cell)
                    ctx.fill(Path(r), with: .color(Color(hex: hex)))
                }
                x = e
            }
        }
    }
}

/// 各家实际的标志，和网页同一份图。刘海是黑底，没指定颜色的画成浅色
@MainActor
enum AgentMark {
    private static var cache: [AgentKind: NSImage] = [:]
    private static let assets = L10n.sourceTreeDir.deletingLastPathComponent().appendingPathComponent("assets", isDirectory: true)
    private static let symbols: [String: String] = {
        let file = assets.appendingPathComponent("agent-logos.svg")
        guard let text = try? String(contentsOf: file, encoding: .utf8) else { return [:] }
        return Dictionary(text.split(separator: "\n").compactMap { line -> (String, String)? in
            guard line.hasPrefix("<symbol id=\"") else { return nil }
            let id = String(line.dropFirst(12).prefix { $0 != "\"" })
            let svg = line.replacingOccurrences(of: "<symbol ", with: "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"256\" height=\"256\" ")
                .replacingOccurrences(of: "</symbol>", with: "</svg>").replacingOccurrences(of: "currentColor", with: "#e9e6df")
            return (id, svg)
        }, uniquingKeysWith: { first, _ in first })
    }()

    static func image(_ agent: AgentKind) -> NSImage? {
        if let hit = cache[agent] { return hit }
        // Antigravity 的标志靠模糊和蒙版，系统画出来有锯齿，用预先渲染好的
        let image = agent == .antigravity ? NSImage(contentsOf: assets.appendingPathComponent("antigravity.png"))
            : symbols[agent == .deepseek ? "dsh" : agent.rawValue].flatMap { NSImage(data: Data($0.utf8)) }
        guard let image else { return nil }
        cache[agent] = image
        return image
    }
}

/// 一家 agent 的标志。没有图时用圆形字标。
struct AgentLogo: View {
    var agent: AgentKind
    var size: CGFloat = 16

    var body: some View {
        Group {
            if let mark = AgentMark.image(agent) {
                Image(nsImage: mark).resizable().interpolation(.high)
            } else {
                let letter = agent == .you ? tr("avatar.you") : agent == .unknown ? "?" : String(agent.shortName.prefix(1))
                Circle().fill(Theme.chipOn)
                    .overlay(Text(letter).font(.system(size: size * (letter.count > 1 ? 0.4 : 0.55), weight: .semibold)).foregroundStyle(Theme.text))
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

/// 飞着的信鸽。phase 0…1 是扇翅膀的进度（翅膀绕肩膀上下转，身子跟着一起一伏）
struct PigeonSprite: View {
    var color: UInt32
    var phase: Double
    var letter = true

    var body: some View {
        Canvas { ctx, size in
            let cell = size.width / 23
            let pal = PixelArt.pigeonPalette(color)
            let bob = (0.5 - 0.5 * cos(phase * 2 * .pi)) * 0.7 * cell
            var body = ctx
            body.translateBy(x: cell, y: 5 * cell + bob)
            if letter { PixelArt.draw(PixelArt.pigeonLetter, palette: pal, in: &body, oy: 12 * cell, cell: cell) }
            PixelArt.draw(PixelArt.pigeonBody, palette: pal, in: &body, cell: cell)
            // 翅膀：从 44° 扇到 -26°，绕肩膀 (12, 6.5)
            let angle = 44 - 70 * (0.5 - 0.5 * cos(phase * 2 * .pi))
            var wing = body
            wing.translateBy(x: 12 * cell, y: 6.5 * cell)
            wing.rotate(by: .degrees(angle))
            wing.translateBy(x: -12 * cell, y: -6.5 * cell)
            PixelArt.draw(PixelArt.pigeonWing, palette: pal, in: &wing, cell: cell)
        }
        .aspectRatio(23.0 / 22.0, contentMode: .fit)
        .accessibilityHidden(true)
    }
}
