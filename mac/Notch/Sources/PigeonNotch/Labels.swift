import Foundation

// 界面上的固定说法。照网页 web/src/core/labels.js，字取自同一份词表（L10n）；刘海永远是黑底，用深色配色的那套颜色。

extension AgentKind {
    /// 全名
    public var displayName: String {
        switch self {
        case .claude: "Claude Code"
        case .codex: "Codex"
        case .cursor: "Cursor"
        case .gemini: "Gemini CLI"
        case .copilot: "GitHub Copilot"
        case .opencode: "OpenCode"
        case .cline: "Cline CLI"
        case .qwen: "Qwen Code"
        case .kilo: "Kilo Code CLI"
        case .kimi: "Kimi Code"
        case .qoder: "Qoder CLI"
        case .codebuddy: "CodeBuddy Code"
        case .goose: "Goose"
        case .vibe: "Mistral Vibe"
        case .deepseek: "DeepSeek Harness"
        case .antigravity: "Antigravity"
        case .minimax: "MiniMax"
        case .unknown: tr("agent.unknown")
        case .you: tr("agent.you")
        }
    }

    /// 刘海里放得下的短名
    public var shortName: String {
        switch self {
        case .claude: "Claude"
        case .codex: "Codex"
        case .cursor: "Cursor"
        case .gemini: "Gemini"
        case .copilot: "Copilot"
        case .opencode: "OpenCode"
        case .cline: "Cline"
        case .qwen: "Qwen"
        case .kilo: "Kilo"
        case .kimi: "Kimi"
        case .qoder: "Qoder"
        case .codebuddy: "CodeBuddy"
        case .goose: "Goose"
        case .vibe: "Vibe"
        case .deepseek: "DSH"
        case .antigravity: "AGY"
        case .minimax, .unknown: displayName
        case .you: tr("agent.you")
        }
    }

    /// 身份色（鸽子、光带用），0xRRGGBB。Codex 的标志是蓝紫色，身份色用绿色是为了和 DeepSeek 的蓝分开
    var identityHex: UInt32 {
        switch self {
        case .claude: 0xe07d58
        case .codex: 0x3ec79a
        case .cursor: 0xd9d5cc
        case .gemini: 0x4f8df5
        case .copilot: 0xa371f7
        case .opencode: 0x928bd7
        case .cline: 0xe6b34a
        case .qwen: 0x7856d8
        case .kilo: 0xa5b438
        case .kimi: 0x4a90f7
        case .qoder: 0x2adb5c
        case .codebuddy: 0x7b61ff
        case .goose: 0xb9a58c
        case .vibe: 0xff8205
        case .deepseek: 0x6f8bff
        case .antigravity: 0x8ab4f8
        case .minimax: 0xec5265
        case .unknown: 0xb4b4b8
        case .you: 0xececee
        }
    }
}

extension Effort {
    public var label: String {
        switch self {
        case .low: tr("effort.low")
        case .medium: tr("effort.medium")
        case .high: tr("effort.high")
        case .xhigh: tr("effort.xhigh")
        case .max: tr("effort.max")
        case .ultra: tr("effort.ultra")
        }
    }

    /// 竖条亮几格
    var bars: Int {
        switch self {
        case .low: 1
        case .medium: 2
        case .high: 3
        case .xhigh: 4
        case .max: 5
        case .ultra: 6
        }
    }
}

extension RunState {
    public var label: String {
        switch self {
        case .run: tr("state.run")
        case .wait: tr("state.wait")
        case .error: tr("state.error")
        case .idle: tr("state.idle")
        case .done: tr("state.done")
        case .off: tr("state.off")
        }
    }
}

extension QueueKind {
    public var label: String {
        switch self {
        case .cross: tr("queue.kind.cross")
        case .relay: tr("queue.kind.relay")
        case .split: tr("queue.kind.split")
        case .edit: tr("queue.kind.edit")
        }
    }
}

extension Endpoint {
    var displayName: String {
        if agent == .unknown, let id = otherAgentID, !id.isEmpty { return id }
        return agent.displayName
    }

    /// “Claude Code” 或 “Claude Code @ CHEN”
    var whoText: String { isLocal ? displayName : "\(displayName) @ \(deviceName)" }
}
