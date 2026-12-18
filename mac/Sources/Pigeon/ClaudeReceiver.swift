import Foundation

/// 每个 Hub 只记住插件最近一次确认的结果，不从应用、hook、MCP 或网页推断登录。
struct ClaudeReceiver: Sendable {
    private struct Status: Decodable {
        let enabled: Bool
        let available: Bool
        let login: String
    }

    private struct Response: Decodable {
        struct Family: Decodable {
            let id: String
            let receive: String?
            let claudeCode: Status?
        }
        let agents: [Family]?
        let agent: String?
        let claudeCode: Status?
    }

    // 两次请求可以在时钟的同一刻发出。时间只用于判断过期，回包用独立编号匹配。
    struct Check: Equatable, Sendable {
        let id = UUID()
        let at: ContinuousClock.Instant
    }

    private var latest: Check?
    private var confirmed: ContinuousClock.Instant?
    /// 只有插件明确回复已启用、有程序且未登录，主窗口才能询问。用户确认后 CLI 还会重查。
    private(set) var canLogin = false

    // 规则不会触发探测。两分钟未刷新就撤下建议，实际发送仍由插件逐次核验。
    var canSuggest: Bool { confirmed.map { $0.duration(to: .now) < .seconds(120) } ?? false }
    var ready: Bool { confirmed != nil }

    mutating func beginCheck(at start: ContinuousClock.Instant = .now) -> Check {
        let check = Check(at: start)
        latest = check
        return check
    }

    mutating func update(_ data: Data, started: Check) {
        guard started == latest else { return }
        latest = nil
        let result = try? JSONDecoder().decode(Response.self, from: data)
        let family = result?.agents?.first { $0.id == "claude" && $0.receive == "claude-code" }
        let state = result?.agent == "claude" ? result?.claudeCode : family?.claudeCode
        canLogin = state?.enabled == true && state?.available == true && state?.login == "loggedOut"
        confirmed = state?.enabled == true && state?.available == true && state?.login == "ok" ? started.at : nil
    }
}
