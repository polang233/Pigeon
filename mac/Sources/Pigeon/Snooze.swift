import Foundation
import PigeonNotch

/// 临时停用某个 agent（“暂时不用”）。设置里的 `snooze`：`{ "<agent>": { at, until, reason } }`，毫秒；until 0 是直到用户恢复。
/// 和接入清单（Dispatch.Roster）分开：到点自己失效，只管新派给它的活，不管它往外派，也不动正在跑的。
/// 判法和网页 `web/src/core/snooze.js`、插件 `plugin/scripts/lib/snooze.mjs` 一样，共用用例 `tests/fixtures/snooze-cases.json`。
struct Snooze: Equatable, Sendable {
    let until: Double
    let reason: String

    init?(_ entry: Any?, now: Date = Date()) {
        guard let o = entry as? [String: Any], let n = o["until"] as? NSNumber,
              CFGetTypeID(n) != CFBooleanGetTypeID() else { return nil }
        let until = n.doubleValue
        guard until.isFinite, until >= 0, until == 0 || until > now.timeIntervalSince1970 * 1000 else { return nil }
        self.until = until
        reason = Self.clean(o["reason"] as? String ?? "")
    }

    /// 空白和控制字符并成一个空格，去掉头尾，最多 40 个字
    static func clean(_ text: String) -> String {
        func blank(_ c: Unicode.Scalar) -> Bool {
            c.properties.isWhitespace || c.properties.generalCategory == .control || c.value == 0xFEFF
        }
        let words = text.unicodeScalars.split(whereSeparator: blank).map { String(String.UnicodeScalarView($0)) }
        return String(String.UnicodeScalarView(words.joined(separator: " ").unicodeScalars.prefix(40)))
    }

    /// 现在停用着的：agent → 到什么时候、为什么
    static func active(_ settings: [String: Any], now: Date = Date()) -> [String: Snooze] {
        (settings["snooze"] as? [String: Any] ?? [:]).compactMapValues { Snooze($0, now: now) }
    }

    /// “到 18:00 · 降智”，和网页的 snoozeText 一样
    func detail(now: Date = Date()) -> String {
        [untilText(now: now), reason].filter { !$0.isEmpty }.joined(separator: " · ")
    }

    private func untilText(now: Date) -> String {
        guard until > 0 else { return tr("snooze.until.manual") }
        let end = Date(timeIntervalSince1970: until / 1000), cal = Calendar.current
        guard let midnight = cal.date(byAdding: .day, value: 1, to: cal.startOfDay(for: now)) else { return "" }
        if end == midnight { return tr("snooze.until.today") }
        let c = cal.dateComponents([.month, .day, .hour, .minute], from: end)
        let clock = String(format: "%02d:%02d", c.hour ?? 0, c.minute ?? 0)
        return tr("snooze.until.time", ["time": end < midnight ? clock : "\(c.month ?? 0)/\(c.day ?? 0) \(clock)"])
    }
}
