import Foundation
import PigeonNotch

/// 界面语言：设置文件里的 `language`（`system` 跟随系统，或者 `zh-Hans`、`zh-Hant`、`en`）。
/// 词表是网页目录里的 `i18n/`，和网页共用（取词见 mac/Notch 的 L10n）。菜单、刘海、通知、提示框、接口回给页面的错误都按它说话。
enum Lang {
    /// 启动时：读应用自带的词表，按设置定语言
    static func setUp(webRoot: URL) {
        L10n.load(from: webRoot.appendingPathComponent("i18n"))
        apply()
    }

    /// 设置里写的值；没写或不认识当 system
    static func setting() -> String {
        let v = Settings.object()["language"] as? String ?? "system"
        return L10n.languages.contains(v) ? v : "system"
    }

    /// 系统的语言（照 macOS 的语言列表挑三种里的一种）
    static func system() -> String { L10n.pick(setting: nil, system: Locale.preferredLanguages) }

    /// 设置变了以后调：换了才返回 true
    @discardableResult
    static func apply() -> Bool { L10n.setLanguage(L10n.pick(setting: setting(), system: Locale.preferredLanguages)) }

    /// `GET /api/lang`：网页在设置是“跟随系统”时用 system；lang 是现在实际用的
    static func body() -> [String: Any] { ["setting": setting(), "system": system(), "lang": L10n.language] }
}
