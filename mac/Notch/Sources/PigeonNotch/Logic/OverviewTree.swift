import Foundation

/// 悬停总览里的一行：发起的对话在前，它派出去的紧跟在下面并缩进。
public struct OverviewRow: Sendable, Hashable, Identifiable {
    /// 从旁边穿过去的上层连线：上一层后面还有别的对话
    public struct Rail: Sendable, Hashable {
        public var depth: Int
        public var agent: AgentKind
    }

    public var session: SessionInfo
    /// 缩进几层，最多两层
    public var depth: Int
    /// 谁派的。发起方不在进行中时 depth 是 0，这里仍有值
    public var by: Endpoint?
    /// 派出去、正在进行的有几件
    public var sent: Int
    /// 同一层的最后一个
    public var last: Bool
    public var rails: [Rail]

    /// 不同设备、不同工具可能用同一个对话号
    public var id: String { OverviewTree.key(session.device, session.agent, session.id) }
}

/// 谁发起、派给了谁。规矩和网页的 `web/src/core/notch.js` 的 `overviewRows` 一样，两边跑同一份用例
/// （`tests/fixtures/overview-cases.json`）。
public enum OverviewTree {
    static let maxDepth = 2

    static func key(_ device: String, _ agent: AgentKind, _ session: String) -> String {
        "\(agent.rawValue)@\(device)#\(session)"
    }

    static func key(_ e: Endpoint) -> String { key(e.device, e.agent, e.session) }

    /// `handoffs` 从新到旧
    public static func rows(sessions: [SessionInfo], live: [SessionInfo], handoffs: [Handoff]) -> [OverviewRow] {
        func id(_ s: SessionInfo) -> String { key(s.device, s.agent, s.id) }
        let known = Dictionary(sessions.map { (id($0), $0) }, uniquingKeysWith: { a, _ in a })
        let byBand = Dictionary(handoffs.map { ($0.band, $0) }, uniquingKeysWith: { a, _ in a })

        // 送回给对方的是回信；接着派、转派给别家时也带 replyTo，仍算派活
        func answers(_ h: Handoff) -> Bool {
            guard let y = byBand[h.replyTo] else { return false }
            return key(y.from) == key(h.to) && key(y.to) == key(h.from)
        }

        // 从最早派的那件连起：互相派过活时先派的算发起，后来绕回去的不连
        var from: [String: Endpoint] = [:]
        let links = live.compactMap { s -> (SessionInfo, Int)? in
            let me = id(s)
            return handoffs.firstIndex { key($0.to) == me && key($0.from) != me && $0.sent && !answers($0) }.map { (s, $0) }
        }.sorted { $0.1 > $1.1 }
        for (s, i) in links {
            var src = handoffs[i].from
            guard src.agent != .you else { continue }
            if let one = known[key(src)] {
                // 子代理派的算到它的主对话头上
                src = (one.parent.isEmpty ? nil : known[key(one.device, one.agent, one.parent)])?.endpoint ?? one.endpoint
            }
            var up: String? = key(src)
            while let k = up, k != id(s) { up = from[k].map(key) }
            if up == nil { from[id(s)] = src }
        }

        let shown = Set(live.map(id))
        var rows: [OverviewRow] = []
        func put(_ s: SessionInfo, _ depth: Int, _ last: Bool, _ rails: [OverviewRow.Rail]) {
            let me = id(s), by = from[me]
            let kids = live.filter { from[id($0)].map(key) == me }
            rows.append(OverviewRow(session: s, depth: min(depth, maxDepth), by: by, sent: kids.count, last: last, rails: rails))
            var on = rails
            if let by, depth > 0, depth < maxDepth, !last { on.append(.init(depth: depth, agent: by.agent)) }
            for (i, k) in kids.enumerated() { put(k, depth + 1, i == kids.count - 1, on) }
        }
        for s in live where !(from[id(s)].map { shown.contains(key($0)) } ?? false) { put(s, 0, true, []) }
        return rows
    }
}
