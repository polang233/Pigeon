import Foundation

/// 多语言。词表和网页是同一份：`web/i18n/<语言>.json`（应用里在 Resources/web/i18n），所以同一个词两边只有一种译法。
/// 键、变量 `{名字}`、单复数（值写成 `{"one": …, "other": …}`，按变量 `n` 选）的规矩和网页的 `web/src/i18n.js` 一样。
/// 简体中文是源语言：别的语言缺了哪句退回简体，简体也没有就原样返回键。
///
/// 应用启动时 `load(from:)` 读应用自带的词表，设置里的 `language` 变了就 `setLanguage(_:)`，
/// 然后让菜单、刘海重画。没调过 `load` 时（刘海的演示程序、测试）第一次取词会从源码旁边的 `web/i18n` 读。
public enum L10n {
    public static let languages = ["zh-Hans", "zh-Hant", "en"]
    public static let source = "zh-Hans"
    /// 三种语言用自己的话写的名字（语言选单里总这样写）
    public static let nativeName = ["zh-Hans": "简体中文", "zh-Hant": "繁體中文", "en": "English"]

    private static let lock = NSLock()
    nonisolated(unsafe) private static var tables: [String: [String: Any]] = [:]
    nonisolated(unsafe) private static var loaded = false
    nonisolated(unsafe) private static var current = source

    /// 源码里的词表目录：mac/Notch/Sources/PigeonNotch/ → 仓库的 web/i18n
    static var sourceTreeDir: URL {
        #if PIGEON_PACKAGED
        // 安装包用自带的词表，不把打包电脑的路径编进程序
        (Bundle.main.resourceURL ?? Bundle.main.bundleURL).appendingPathComponent("web/i18n", isDirectory: true)
        #else
        URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../web/i18n").standardizedFileURL
        #endif
    }

    /// 读一个目录里的三份词表。读不到的那份当空的
    public static func load(from dir: URL) {
        var t: [String: [String: Any]] = [:]
        for l in languages {
            if let data = try? Data(contentsOf: dir.appendingPathComponent("\(l).json")),
               let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
                t[l] = obj
            }
        }
        lock.lock(); tables = t; loaded = true; lock.unlock()
    }

    private static func ensureLoaded() {
        lock.lock(); let ok = loaded; lock.unlock()
        if !ok { load(from: sourceTreeDir) }
    }

    /// 测试里临时换语言，只影响这个任务（别的测试同时在跑，不能动全局的）
    @TaskLocal public static var override: String?

    /// 现在用的语言
    public static var language: String {
        if let o = override, languages.contains(o) { return o }
        lock.lock(); defer { lock.unlock() }; return current
    }

    /// 换语言，真的换了才返回 true
    @discardableResult
    public static func setLanguage(_ l: String) -> Bool {
        let next = languages.contains(l) ? l : source
        lock.lock(); defer { lock.unlock() }
        if next == current { return false }
        current = next
        return true
    }

    /// 设置里的值 + 系统的语言列表（最想要的在前）→ 用哪种。和网页的 pickLang、命令行同一套规矩，
    /// 三处跑同一份用例 tests/fixtures/lang-cases.json：
    /// 设置是三种之一就用它；否则按系统列表找第一个认得的（zh-Hant / zh-TW / zh-HK / zh-MO 是繁体，别的 zh 是简体，en 开头是英文）；
    /// 一个都不认得用英文。
    public static func pick(setting: String?, system: [String] = Locale.preferredLanguages) -> String {
        if let s = setting, languages.contains(s) { return s }
        for raw in system {
            let tag = raw.replacingOccurrences(of: "_", with: "-").lowercased()
            if tag == "zh" || tag.hasPrefix("zh-") {
                let rest = tag.dropFirst(3)
                for p in ["hant", "tw", "hk", "mo"] where rest == p || rest.hasPrefix(p + "-") { return "zh-Hant" }
                return "zh-Hans"
            }
            if tag == "en" || tag.hasPrefix("en-") { return "en" }
        }
        return "en"
    }

    /// 日期、数字照这个地区写：繁体按台湾
    public static var locale: Locale {
        switch language {
        case "zh-Hant": Locale(identifier: "zh_TW")
        case "en": Locale(identifier: "en_US")
        default: Locale(identifier: "zh_CN")
        }
    }

    /// 一句话：key 是词表里的键，vars 是句子里的变量
    public static func t(_ key: String, _ vars: [String: Any] = [:]) -> String {
        ensureLoaded()
        let lang = language
        lock.lock()
        var v = tables[lang]?[key]
        if v == nil { v = tables[source]?[key] }
        lock.unlock()
        guard let v else { return key }
        var s: String
        if let str = v as? String { s = str }
        else if let forms = v as? [String: Any] {
            let form = vars["n"].map { plural(number($0), lang: lang) } ?? "other"
            s = (forms[form] as? String) ?? (forms["other"] as? String) ?? key
        } else { return key }
        if vars.isEmpty || !s.contains("{") { return s }
        for (k, x) in vars {
            let text: String
            if let i = x as? Int { text = formatInt(i) } else { text = "\(x)" }
            s = s.replacingOccurrences(of: "{\(k)}", with: text)
        }
        return s
    }

    private static func number(_ x: Any) -> Double {
        if let i = x as? Int { return Double(i) }
        if let d = x as? Double { return d }
        return Double("\(x)") ?? 0
    }

    /// 单复数：这三种语言里只有英文分，1 是 one，别的都是 other（和 Intl.PluralRules 的结果一样）
    static func plural(_ n: Double, lang: String) -> String {
        lang == "en" && n == 1 ? "one" : "other"
    }

    private static func formatInt(_ i: Int) -> String {
        abs(i) < 1000 ? String(i) : i.formatted(.number.locale(locale))
    }

    /// 并列的几项：A、B和C / A, B, and C（照当地的写法，和网页的 Intl.ListFormat 一样）
    public static func list(_ items: [String]) -> String {
        let f = ListFormatter()
        f.locale = locale
        return f.string(from: items) ?? items.joined(separator: "、")
    }

    /// 几点几分：简体 10:42，繁体 上午10:42，英文 10:42 AM
    public static func time(_ date: Date) -> String {
        let f = DateFormatter()
        f.locale = locale
        f.setLocalizedDateFormatFromTemplate(language == "zh-Hans" ? "Hm" : "jm")
        return f.string(from: date)
    }
}

/// 取词的简写
public func tr(_ key: String, _ vars: [String: Any] = [:]) -> String { L10n.t(key, vars) }
