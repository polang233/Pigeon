import CoreFoundation
import Foundation

// 刘海长什么样，由设置定（应用读 `perch.light`、`perch.lightWhen`、`perch.ears`、`perch.shape`、`perch.expandedWidth`、`perch.bars` 喂进来）。
// 这里只有选项和“该亮成什么样”的纯逻辑，画在 Views/LightRing.swift 和 GlowLayers.swift。

/// 灯效：刘海周围那一圈（或下沿那一条）光
public enum NotchLight: String, Sendable, Hashable, CaseIterable, Codable {
    /// 下沿分段的横条，每个 agent 一段
    case bars
    /// 一圈会流动的渐变光
    case aurora
    /// 一圈像素块拼的渐变光，一格一格地走
    case pixel
    case off
}

/// 灯效什么时候亮
public enum NotchLightWhen: String, Sendable, Hashable, CaseIterable, Codable {
    /// 一直亮着，都闲着时压暗、不动
    case always
    /// 只在有 agent 在干活、出错或有事等你时亮
    case active
}

/// 收起时刘海两侧长不长出来
public enum NotchEars: String, Sendable, Hashable, CaseIterable, Codable {
    /// 左边在干活的 agent，右边等你、回信、在路上的数量
    case full
    /// 只在有事等你（或暂停了）时才长出来，平时刘海就是刘海那么宽
    case urgent
    /// 收起时永远不长，状态只看灯效
    case off
}

/// 外形
public enum NotchForm: String, Sendable, Hashable, CaseIterable, Codable {
    /// 有刘海的屏幕贴着刘海画，没有的在顶上正中画一小段
    case auto
    /// 贴着屏幕上沿的刘海
    case notch
    /// 悬在菜单栏里的胶囊，四角都圆，不贴屏幕上沿：给屏幕里开孔的机型和外接屏用
    case island
}

/// 刘海和菜单栏面板共用的展开宽度
public enum NotchExpandedWidth: String, Sendable, Hashable, CaseIterable, Codable {
    case compact, standard
}

/// 灯效里的一家 agent：排在哪、开不开、要不要换颜色
public struct NotchBar: Sendable, Hashable, Codable {
    public var agent: AgentKind
    public var on: Bool
    public var hex: UInt32?

    public init(agent: AgentKind, on: Bool = true, hex: UInt32? = nil) {
        self.agent = agent
        self.on = on
        self.hex = hex
    }

    public static let defaults = AgentKind.allCases.filter(\.supportsSessions).map { NotchBar(agent: $0) }

    /// 照设置里的顺序取每家第一次出现的项，没写的按默认顺序接上
    public static func list(from raw: Any?) -> [NotchBar] {
        var seen: Set<AgentKind> = []
        var bars: [NotchBar] = []
        for value in raw as? [Any] ?? [] {
            guard let item = value as? [String: Any], let name = item["a"] as? String,
                  let agent = AgentKind(rawValue: name), agent.supportsSessions, seen.insert(agent).inserted else { continue }

            // JSON 的数字 0 也能桥接成 false，先确认它真的是布尔值
            let off = (item["on"] as? NSNumber).map { CFGetTypeID($0) == CFBooleanGetTypeID() && !$0.boolValue } ?? false
            let hex = (item["c"] as? String).flatMap { text -> UInt32? in
                guard text.wholeMatch(of: /#[0-9a-fA-F]{6}/) != nil else { return nil }
                return UInt32(text.dropFirst(), radix: 16)
            }
            bars.append(NotchBar(agent: agent, on: !off, hex: hex))
        }
        return bars + defaults.filter { !seen.contains($0.agent) }
    }
}

public struct NotchAppearance: Sendable, Hashable, Codable {
    public var light: NotchLight
    public var lightWhen: NotchLightWhen
    public var ears: NotchEars
    public var form: NotchForm
    public var expandedWidth: NotchExpandedWidth
    public var bars: [NotchBar]

    public init(light: NotchLight = .bars, lightWhen: NotchLightWhen = .always, ears: NotchEars = .full, form: NotchForm = .auto,
                expandedWidth: NotchExpandedWidth = .standard, bars: [NotchBar] = NotchBar.defaults) {
        self.light = light
        self.lightWhen = lightWhen
        self.ears = ears
        self.form = form
        self.expandedWidth = expandedWidth
        self.bars = bars
    }

    public init(from decoder: any Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        light = try values.decode(NotchLight.self, forKey: .light)
        lightWhen = try values.decode(NotchLightWhen.self, forKey: .lightWhen)
        ears = try values.decode(NotchEars.self, forKey: .ears)
        form = try values.decode(NotchForm.self, forKey: .form)
        expandedWidth = try values.decodeIfPresent(NotchExpandedWidth.self, forKey: .expandedWidth) ?? .standard
        bars = try values.decodeIfPresent([NotchBar].self, forKey: .bars) ?? NotchBar.defaults
    }

    public static let standard = NotchAppearance()

    public func color(of agent: AgentKind) -> UInt32 {
        bars.first { $0.agent == agent }?.hex ?? agent.identityHex
    }

    public func sorted(_ agents: [LocalAgent]) -> [LocalAgent] { sorted(agents, by: \.agent) }
    public func sorted(_ agents: [AgentKind]) -> [AgentKind] { sorted(agents, by: \.self) }

    private func sorted<T>(_ agents: [T], by kind: KeyPath<T, AgentKind>) -> [T] {
        func rank(_ agent: T) -> Int {
            bars.firstIndex { $0.agent == agent[keyPath: kind] } ?? bars.count
        }
        // 同一顺位的 agent 保持原来的顺序
        return agents.sorted { rank($0) < rank($1) }
    }

    public func lit(_ agents: [LocalAgent], keepUrgent: Bool) -> [LocalAgent] {
        sorted(agents).filter { agent in
            if keepUrgent && agent.state.needsAttention { return true }
            return bars.first { $0.agent == agent.agent }?.on ?? true
        }
    }
}

private extension RunState {
    var needsAttention: Bool { self == .wait || self == .error }
    var lightsUp: Bool { self == .run || needsAttention }
}

/// 那一圈光此刻的样子
struct LightPlan: Equatable {
    /// 依次流过的颜色（至少两个）
    var colors: [UInt32]
    /// 在不在流动
    var moving: Bool
    /// 有事等你时流得快一些
    var fast: Bool
    /// 都闲着时压暗
    var dim: Bool
}

enum LightLogic {
    /// 等你、出错时混进去的红
    static let urgentHex: UInt32 = 0xff6b5e

    /// 分段横条画不画
    static func barsVisible(_ m: NotchModel, appearance: NotchAppearance) -> Bool {
        let lit = appearance.lit(m.agents, keepUrgent: true)
        guard !lit.isEmpty else { return false }
        return appearance.lightWhen == .always || m.waitingCount > 0 || lit.contains { $0.state.lightsUp }
    }

    /// 环绕的光该怎么亮；不该亮时是 nil。still：减少动态效果，不流动
    static func ring(_ m: NotchModel, appearance: NotchAppearance, still: Bool) -> LightPlan? {
        let lit = appearance.lit(m.agents, keepUrgent: false)
        let active = lit.filter { $0.state.lightsUp }
        let urgent = m.waitingCount > 0 || m.agents.contains { $0.state.needsAttention }
        if m.paused || (active.isEmpty && !urgent) {
            // 都闲着（或全部暂停）：一直亮的设置下留一圈暗的、不动的
            guard appearance.lightWhen == .always else { return nil }
            let colors = lit.filter { $0.state != .off }.map { appearance.color(of: $0.agent) }
            guard !colors.isEmpty else { return nil }
            return LightPlan(colors: spread(colors), moving: false, fast: false, dim: true)
        }
        var colors = active.map { appearance.color(of: $0.agent) }
        if urgent { colors.append(urgentHex) }
        guard !colors.isEmpty else { return nil }
        return LightPlan(colors: spread(colors), moving: !still, fast: urgent, dim: false)
    }

    /// 只有一种颜色时配一个它的浅色，流动起来才看得出
    static func spread(_ colors: [UInt32]) -> [UInt32] {
        guard colors.count == 1, let c = colors.first else { return colors }
        return [c, tint(c, 0.45)]
    }

    /// 往白里掺 t（0 到 1）
    static func tint(_ hex: UInt32, _ t: Double) -> UInt32 {
        func ch(_ shift: UInt32) -> UInt32 {
            let v = Double((hex >> shift) & 0xff)
            return UInt32((v + (255 - v) * min(1, max(0, t))).rounded())
        }
        return ch(16) << 16 | ch(8) << 8 | ch(0)
    }
}
