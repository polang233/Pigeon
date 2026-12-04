import AppKit

/// 刘海两侧"耳朵"的宽度。收起时按内容算，左右各算各的，没东西的一边不长出来：
/// 耳朵会盖住菜单栏，越窄越不挡菜单和状态栏图标。展开时两边一样宽。
struct EarWidths: Equatable {
    var left: CGFloat
    var right: CGFloat
}

/// 右边那一项的紧凑写法：图标加数字（完整说法放在悬停提示和 VoiceOver 里）
struct EarBadge: Equatable {
    var symbol: String
    var count: Int
    var urgent: Bool
    var help: String
}

enum EarLayout {
    /// 靠外那一边留的空
    static let lead: CGFloat = 10
    /// 靠摄像头那一边留的空
    static let trail: CGFloat = 6
    static let pip: CGFloat = 8
    static let pipGap: CGFloat = 4
    static let badgeFont: CGFloat = 11.5
    static let symbolWidth: CGFloat = 13
    static let symbolGap: CGFloat = 4
    /// 那一排至少这么高，圆点才排两行
    static let twoRowHeight: CGFloat = 22

    static func badge(_ m: NotchModel) -> EarBadge? {
        let r = EarText.right(m)
        guard !r.text.isEmpty else { return nil }
        if m.waitingCount > 0 { return EarBadge(symbol: "hand.raised.fill", count: m.waitingCount, urgent: true, help: r.text) }
        if m.unreadReplies > 0 { return EarBadge(symbol: "envelope.fill", count: m.unreadReplies, urgent: false, help: r.text) }
        let live = m.notes.filter { $0.state != .home }.count
        return EarBadge(symbol: "paperplane.fill", count: live, urgent: false, help: r.text)
    }

    static func textWidth(_ s: String, weight: NSFont.Weight) -> CGFloat {
        let font = NSFont.monospacedDigitSystemFont(ofSize: badgeFont, weight: weight)
        return ceil((s as NSString).size(withAttributes: [.font: font]).width)
    }

    /// 在干活的圆点排几列：三个以上排成两行，省一半宽（那一排不够高时只排一行）
    static func pipColumns(_ n: Int, rowHeight: CGFloat) -> Int {
        n <= 2 || rowHeight < twoRowHeight ? n : (n + 1) / 2
    }

    /// 收起时左边画不画在干活的圆点、右边画不画那个数：照“两侧”的设置
    static func showsPips(_ m: NotchModel, ears: NotchEars) -> Bool { ears == .full && !m.paused && !m.runningAgents.isEmpty }
    static func showsPaused(_ m: NotchModel, ears: NotchEars) -> Bool { m.paused && ears != .off }
    static func idleBadge(_ m: NotchModel, ears: NotchEars) -> EarBadge? {
        guard let b = badge(m) else { return nil }
        switch ears {
        case .full: return b
        case .urgent: return b.urgent ? b : nil
        case .off: return nil
        }
    }

    /// 左边：暂停时是"已暂停"，否则每个在干活的 agent 一个圆点
    static func leftNeed(_ m: NotchModel, ears: NotchEars = .full, rowHeight: CGFloat = 32) -> CGFloat {
        if showsPaused(m, ears: ears) { return lead + symbolWidth + symbolGap + textWidth(tr("ear.paused"), weight: .semibold) + trail }
        guard showsPips(m, ears: ears) else { return 0 }
        let cols = CGFloat(pipColumns(m.runningAgents.count, rowHeight: rowHeight))
        return lead + cols * pip + (cols - 1) * pipGap + trail
    }

    /// 右边：图标加数字
    static func rightNeed(_ m: NotchModel, ears: NotchEars = .full) -> CGFloat {
        guard let b = idleBadge(m, ears: ears) else { return 0 }
        return trail + symbolWidth + symbolGap + textWidth("\(b.count)", weight: b.urgent ? .semibold : .regular) + lead
    }

    /// 收起时两边各多宽；展开时两边平分，凑够面板宽
    static func widths(model m: NotchModel, open: Bool, notchWidth: CGFloat, openWidth: CGFloat,
                       ears: NotchEars = .full, rowHeight: CGFloat = 32) -> EarWidths {
        if open {
            let side = max(0, (openWidth - notchWidth) / 2)
            return EarWidths(left: side, right: side)
        }
        return EarWidths(left: leftNeed(m, ears: ears, rowHeight: rowHeight), right: rightNeed(m, ears: ears))
    }
}
