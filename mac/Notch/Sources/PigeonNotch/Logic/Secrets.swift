import Foundation

/// Watch 写入错误摘要前遮住密钥。
public enum Secrets {
    private static let pattern = try! NSRegularExpression(
        pattern: #"\b(?:npm_[A-Za-z0-9]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|(?:AKIA|ASIA)[0-9A-Z]{16}\b|xox[abprs]-[A-Za-z0-9-]{10,})|-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)"#)

    /// 是哪一类：npm token、GitHub token、API key、AWS 密钥、Slack token、私钥
    private static func kind(of secret: String) -> String {
        if secret.hasPrefix("npm_") { return "npm token" }
        if secret.hasPrefix("gh") || secret.hasPrefix("github_pat_") { return "GitHub token" }
        if secret.hasPrefix("sk-") { return "API key" }
        if secret.hasPrefix("AKIA") || secret.hasPrefix("ASIA") { return "AWS 密钥" }
        if secret.hasPrefix("-----BEGIN") { return "私钥" }
        return "Slack token"
    }

    public static func masked(_ text: String) -> String {
        let result = NSMutableString(string: text)
        let matches = pattern.matches(in: text, range: NSRange(location: 0, length: result.length))
        for match in matches.reversed() {
            let kind = kind(of: result.substring(with: match.range))
            result.replaceCharacters(in: match.range, with: "‹\(kind) 已打码›")
        }
        return result as String
    }
}
