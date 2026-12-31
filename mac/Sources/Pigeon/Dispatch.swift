import Foundation

/// 分派规则的匹配。纯函数，和网页 `web/src/core/route.js` 跑同一份用例 `tests/fixtures/dispatch-cases.json`。
/// 交给的正好是指挥自己：这条的意思是“指挥自己做”，不管在不在能接活的名单里都算数，不问用户，提示里写成“你自己做”。
enum Dispatch {
    // 与 connect.mjs 的 placeStatus 对齐。轮询只读对应位置的文件，不启动 CLI。
    private enum ClaudeEvidence {
        typealias Object = [String: Any]

        static func read(_ file: URL, json5: Bool = false) -> Object {
            guard let data = try? Data(contentsOf: file),
                  let obj = try? JSONSerialization.jsonObject(with: data, options: json5 ? [.json5Allowed] : []) as? Object
            else { return [:] }
            return obj
        }

        static func plugin(home: URL, inferred: Bool) -> Bool {
            let root = home.appendingPathComponent(".claude")
            let settings = ["settings.json", "settings.local.json"].map { read(root.appendingPathComponent($0)) }
            func pigeon(_ key: String) -> Bool {
                key.range(of: #"^pigeon(?:@[^@\s]+)?$"#, options: .regularExpression) != nil
            }
            for item in settings {
                let flags = item["enabledPlugins"] as? Object ?? [:]
                if flags.contains(where: { pigeon($0.key) && $0.value as? Bool == false }) { return false }
            }
            guard inferred else { return true }
            let registry = read(root.appendingPathComponent("plugins/installed_plugins.json"))
            for (key, value) in registry["plugins"] as? Object ?? registry where pigeon(key) {
                for case let item as Object in value as? [Any] ?? [value] {
                    if ["version", "installPath"].contains(where: {
                        (item[$0] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false
                    }) { return true }
                }
            }
            let forward = #"(?i)(?:/pigeon(?:\.app)?(?:/[^\n]*)?|\$\{CLAUDE_PLUGIN_ROOT\})/scripts/forward\.sh(?:["'\s]|$)"#
            for item in settings {
                for case let groups as [Any] in (item["hooks"] as? Object ?? [:]).values {
                    for case let group as Object in groups {
                        for case let hook as Object in group["hooks"] as? [Any] ?? [] {
                            if hook["type"] as? String == "command", let command = hook["command"] as? String,
                               command.range(of: forward, options: .regularExpression) != nil { return true }
                        }
                    }
                }
            }
            return false
        }

        static func desktop(home: URL, wrapper: URL?, inferred: Bool) -> Bool {
            let config = read(home.appendingPathComponent("Library/Application Support/Claude/claude_desktop_config.json"), json5: true)
            guard let entry = (config["mcpServers"] as? Object)?["pigeon"] as? Object else { return !inferred }
            if let enabled = entry["enabled"], enabled as? Bool != true { return false }
            if let disabled = entry["disabled"], disabled as? Bool != false { return false }
            guard inferred else { return true }
            let file = wrapper ?? MCPInstall.wrapperURL
            guard entry["command"] as? String == file.path, FileManager.default.isExecutableFile(atPath: file.path),
                  (try? file.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true,
                  entry["url"] == nil, entry["serverUrl"] == nil, entry["type"] == nil || entry["type"] as? String == "stdio",
                  let args = entry["args"] as? [String] else { return false }
            return args == ["--client", "claude", "--place", "desktop"] || args == ["--place", "desktop", "--client", "claude"]
        }
    }

    /// 接入清单和安装检测是两件事。插件迁移完成后只认已添加的项，移除时 added 会变成 null。
    struct Roster: Equatable, Sendable {
        private let migrated: Bool
        private let added: Set<String>
        private let removed: Set<String>
        private let places: [String: Set<String>]
        private let off: [String: [String]]
        private let hidden: Set<String>

        init(_ settings: [String: Any], home: URL = Paths.home, wrapper: URL? = nil) {
            migrated = ((settings["connect"] as? [String: Any])?["v"] as? Int ?? 0) >= 1
            let agents = settings["agents"] as? [String: Any] ?? [:]
            let entries = agents.compactMapValues { ($0 as? [String: Any])?["added"] }
            added = Set(entries.filter { $0.value is [String: Any] }.keys)
            removed = Set(entries.keys).subtracting(added)
            // 同一家可以只增删一个位置。把位置也记进快照，轮询才能发现这类变化。
            var locations = entries.filter { $0.key == "claude" || ACPAgent(rawValue: $0.key) != nil }.compactMapValues { entry -> Set<String>? in
                guard let places = (entry as? [String: Any])?["places"] as? [Any] else { return nil }
                return Set(places.compactMap { $0 as? String })
            }
            if let claude = entries["claude"] as? [String: Any] {
                let changed = claude["changedAt"] as? NSNumber
                let revised = changed.map { CFGetTypeID($0) != CFBooleanGetTypeID() && $0.doubleValue > 0 } ?? false
                let inferred = claude["by"] as? String == "migrated" && !revised
                var selected = locations["claude"] ?? ["plugin", "desktop"]
                if selected.contains("plugin"), !ClaudeEvidence.plugin(home: home, inferred: inferred) { selected.remove("plugin") }
                if selected.contains("desktop"), !ClaudeEvidence.desktop(home: home, wrapper: wrapper, inferred: inferred) { selected.remove("desktop") }
                locations["claude"] = selected
            }
            places = locations
            let devices = settings["devices"] as? [String: Any] ?? [:]
            off = devices["off"] as? [String: [String]] ?? [:]
            hidden = Set(devices["hidden"] as? [String] ?? [])
        }

        func allows(_ agent: String, loft: String = "local") -> Bool {
            guard !hidden.contains(loft), off[loft]?.contains(agent) != true else { return false }
            if loft != "local" { return agent != "minimax" && ACPAgent(rawValue: agent) == nil }
            if migrated || agent == "minimax" { return added.contains(agent) }
            return !removed.contains(agent)
        }

        /// 这里只判断位置和设备。Claude Code 的登录状态由插件另行确认。
        func canReceive(_ agent: String, loft: String = "local") -> Bool {
            guard allows(agent, loft: loft) else { return false }
            if agent == "claude" { return loft == "local" && places[agent]?.contains("cli") == true }
            return ACPAgent(rawValue: agent) == nil || places[agent]?.contains("acp") == true
        }

        func canReceiveKey(_ key: String) -> Bool {
            guard let (agent, loft) = Dispatch.splitKey(key) else { return false }
            return canReceive(agent, loft: loft)
        }

        func canLeadKey(_ key: String, place: String? = nil) -> Bool {
            guard let (agent, loft) = Dispatch.splitKey(key), agent != "minimax", !ACPAgent.receiveOnly.contains(agent) else { return false }
            guard allows(agent, loft: loft) else { return false }
            if agent == "claude" {
                guard place == nil || place == "plugin" || place == "desktop" else { return false }
                if loft != "local" { return true }
                guard let added = places[agent] else { return true } // 旧设置没有位置
                if let place { return added.contains(place) }
                return added.contains("plugin") || added.contains("desktop")
            }
            if agent == "copilot" {
                guard place == nil || place == "config" || place == "cli-mcp" else { return false }
                guard let added = places[agent] else { return true }
                if let place { return added.contains(place) }
                return added.contains("config") || added.contains("cli-mcp")
            }
            return places[agent]?.contains("config") ?? true
        }
    }

    static func splitKey(_ key: String) -> (agent: String, loft: String)? {
        let parts = key.split(separator: "@", maxSplits: 1, omittingEmptySubsequences: false)
        guard parts.count == 2, !parts[0].isEmpty, !parts[1].isEmpty else { return nil }
        return (String(parts[0]), String(parts[1]))
    }

    /// 单次接活依赖本机专用命令，不能在缺少在线名单时默认可用。
    private static func needsLocalCLI(_ agent: String) -> Bool {
        agent == "claude" || agent == "minimax" || ACPAgent(rawValue: agent) != nil
    }

    struct Rule: Sendable, Equatable {
        var id: String
        var when = ""
        var kw = ""
        var to = ""
        var fb = ""
        var ask = false
        var on = true
        var mode = "suggest"
    }

    struct Context: Sendable {
        var rules: [Rule] = []
        /// 额度低于这个数就改派
        var low: Double = 20
        /// "agent@设备" → 剩余额度百分比
        var quota: [String: Double] = [:]
        /// 在线的 "agent@设备"；nil 表示不限
        var alive: Set<String>?
        var confirmRemote = true
        /// 当前指挥列表（"agent@设备"）；用户直接派活时可为空
        var leads: Set<String> = []
        /// 用户暂时停用、不接新活的 agent（线上的名字，每台设备上的都算）
        var snoozed: Set<String> = []
        /// 兼容旧的单指挥字段
        var lead: String? {
            get { leads.first }
            set { leads = newValue.map { [$0] } ?? [] }
        }
    }

    struct Suggestion: Sendable, Equatable {
        var rule = ""
        var suggested = ""
        var fb = false
        var ask = false
        /// 给了 `to` 才有：`rule`、`quota`、`snooze`、`override`、`lead`
        var kind: String?
        /// 命中的那家暂时停用中。没有备用时 suggested 是空串
        var snoozed: String?

        var json: [String: Any] {
            var d: [String: Any] = ["rule": rule, "suggested": suggested, "fb": fb, "ask": ask]
            if let kind { d["kind"] = kind }
            if let snoozed { d["snoozed"] = snoozed }
            return d
        }
    }

    /// 双引号保留完整短语，避免将 generate an image 拆成三个独立触发词。
    static func keywords(_ kw: String) -> [String] {
        let sep = CharacterSet.whitespacesAndNewlines.union(CharacterSet(charactersIn: "、，,；;"))
        let chunks = kw.lowercased().components(separatedBy: "\"")
        return chunks.enumerated().flatMap { i, chunk -> [String] in
            if i % 2 == 1 && i < chunks.count - 1 { return [chunk.trimmingCharacters(in: .whitespacesAndNewlines)] }
            return chunk.components(separatedBy: sep)
        }.filter { !$0.isEmpty }
    }

    static func matches(_ text: String, _ kw: String) -> Bool {
        let t = text.lowercased()
        return keywords(kw).contains { t.contains($0) }
    }

    // 与 Web、插件共用图片分派用例。标记和自定义关键词并列匹配。
    static let imageIntent = "@image"
    private static let previousImageKeywords = #"生图 生圖 改图 改圖 抠图 摳圖 生成图片 生成圖片 绘制插画 繪製插畫 制作图标 製作圖示 "generate an image" "create a logo" "edit this image""#
    private static let oldSeedImage = "画图 画一张 画个 图片 插画 插图 配图 头图 图标 头像 海报 壁纸 封面 贴图 素材 像素图 抠图 去背景 logo icon image illustration sprite"

    static func matches(_ text: String, _ rule: Rule) -> Bool {
        let body = text.lowercased()
        return keywords(rule.kw).contains { word in
            if word == imageIntent && ["seed-image", ImageRoute.id].contains(rule.id) {
                return ImageIntent.matches(text)
            }
            return body.contains(word)
        }
    }

    static func imageRuleKeywords(_ r: [String: Any]) -> String {
        let kw = r["kw"] as? String ?? ""
        let id = r["id"] as? String ?? ""
        if ["seed-image", ImageRoute.id].contains(id), kw == previousImageKeywords { return imageIntent }
        guard Set(r.keys) == ["id", "when", "kw", "to", "fb", "ask", "on", "mode"],
              r["to"] as? String == "codex@local", r["fb"] as? String == "", r["ask"] as? Bool == false,
              let on = r["on"] as? Bool, r["mode"] as? String == "must" else { return kw }
        if id == "seed-image", r["when"] as? String == "生图、改图（插画、图标、头图、像素图、抠图）",
           [oldSeedImage, oldSeedImage.replacingOccurrences(of: "画图 画一张 画个", with: "画")].contains(kw) {
            return imageIntent
        }
        if id == ImageRoute.id, r["when"] as? String == "生成图片或插画", kw == ImageRoute.legacyKeywords, on {
            return imageIntent
        }
        return kw
    }

    private enum ImageIntent {
        static let zhActions = words("重新生成 重绘 重繪 重画 重畫 绘制 繪製 绘製 繪制 生成 制作 製作 设计 設計 修改 编辑 編輯 替换 替換 更换 更換 裁剪 画 畫 做 出 换 換")
        static let zhObjects = words("场景背景 場景背景 背景图 背景圖 像素图 像素圖 像素画 像素畫 插画 插畫 插图 插圖 配图 配圖 图片 圖片 图像 圖像 图标 圖標 圖示 头像 頭像 海报 海報 横幅 橫幅 壁纸 壁紙 封面 贴图 貼圖 头图 頭圖 立绘 立繪 照片 背景 图 圖")
        static let zhSoftware = words("上传 上傳 下载 下載 列表 接口 介面 组件 組件 元件 按钮 按鈕 字段 欄位 功能 样式 樣式 路径 路徑 文件名 檔名 加载 載入 处理器 處理器 开关 開關 模块 模組 渲染器 配置 管理器 预览器 預覽器 接入 流程 文案 教程 文件 檔案 清单 清單")
        static let enActions = words("generate create draw design make produce edit retouch crop redesign replace paint render")
        static let enObjects = words("image picture logo icon illustration sprite poster wallpaper banner portrait background drawing avatar cover thumbnail favicon")
        static let enSoftware = words("upload download list loader button form handler component field style path api pipeline tests file-name filename previewer renderer setting settings config gallery export cache")
        static let zhRequest = #"^(?:请帮我|請幫我|麻烦你|麻煩你|我想让你|我想讓你|我需要你|请你|請你|帮我|幫我|给我|給我|替我|现在开始|現在開始|麻烦|麻煩|请|請|现在|現在|开始|開始|重新|再|先|直接)\s*"#
        static let agent = #"^(?:用|交给|交給|让|讓)\s*(?:(?:codex|claude(?: code)?|antigravity|agy|minimax|cursor|deepseek|dsh)(?![a-z0-9_])|反重力)\s*"#
        static let title = #"^(?:任务|任務|要求|目标|目標|task|request)(?:\s*:\s*|\s+)"#
        static let nonImage = #"流程[图圖]|(?<![a-z0-9_])er\s*[图圖]|架[构構][图圖]|路[线線][图圖]|思[维維][导導][图圖]|[计計][划畫][图圖]|(?:mermaid|graphviz|plantuml|svg|css)(?![a-z0-9_])"#
        static let editZH = #"^\s*(?:(?:的\s*)?(?:背景(?:颜色|顏色)?|色调|色調|颜色|顏色|亮度|尺寸|比例|对比度|對比度|饱和度|飽和度|透明度)\s*)?(?:改成|修成|換成|换成|更换|更換|替换|替換|换一|換一|去[掉除]|[抠摳][图圖]|裁剪|调色|調色|修[图圖])"#
        static let directZH = #"^(?:生[图圖]|改[图圖]|[抠摳][图圖]|去背景|去背|配[图圖])(?:\s*$|\s*:|\s*(?:一下|一[张張幅]|用|要|风格|風格|尺寸|参考|參考))"#
        static let assetZH = zhObjects.joined(separator: "|") + #"|(?<![a-z0-9_])(?:logos?|icons?|pictures?|images?)(?![a-z0-9_])"#
        static let assetEN = #"(?<![a-z0-9_])(?:"# + enObjects.joined(separator: "|") + #")s?(?![a-z0-9_])"#
        static let contextZH = #"^[给給为為].{1,18}?(?=(?:"# + zhActions.joined(separator: "|") + #"|配[图圖]))"#

        static func words(_ value: String) -> [String] { value.split(separator: " ").map(String.init) }
        static func without(_ pattern: String, in value: String) -> String {
            value.replacingOccurrences(of: pattern, with: "", options: .regularExpression)
        }
        static func has(_ pattern: String, in value: String) -> Bool {
            value.range(of: pattern, options: .regularExpression) != nil
        }
        static func softwareObject(_ tail: String, _ words: [String]) -> Bool {
            let next = without(#"^\s*(?:的\s*)?"#, in: tail)
            return words.contains(where: next.hasPrefix)
        }

        static func chinese(_ value: String) -> Bool {
            let text = without(contextZH, in: value)
            if has(directZH, in: text) { return true }
            if let action = zhActions.first(where: text.hasPrefix) {
                let subject = text.dropFirst(action.count).trimmingCharacters(in: .whitespaces)
                if let range = subject.range(of: assetZH, options: .regularExpression, range: subject.startIndex..<subject.index(subject.startIndex, offsetBy: min(38, subject.count))) {
                    let tail = String(subject[range.upperBound...])
                    if softwareObject(tail, zhSoftware) || softwareObject(tail, enSoftware) { return false }
                    if !["图", "圖"].contains(String(subject[range])) ||
                        has(#"^\s*(?:$|用|要|作[为為]|格式|尺寸|png\b)"#, in: tail) { return true }
                }
                return has(#"^[画畫]|^[绘繪][制製]"#, in: action) &&
                    has(#"^(?:[一两兩几幾]|\d+)[只隻朵匹条條棵座艘]\S"#, in: subject) &&
                    !zhSoftware.contains(where: subject.contains)
            }
            let target = without(#"^(?:把|将|將|这[张張]|這[张張])\s*"#, in: text)
            guard let range = target.range(of: assetZH, options: .regularExpression, range: target.startIndex..<target.index(target.startIndex, offsetBy: min(38, target.count))),
                  range.lowerBound == target.startIndex || target != text else { return false }
            let tail = String(target[range.upperBound...])
            return !softwareObject(tail, zhSoftware) && has(editZH, in: String(tail.prefix(24)))
        }

        static func english(_ text: String) -> Bool {
            let request = without(#"^(?:(?:please|can you|could you|help me|i need you to)\s+)+"#, in: text)
            guard let action = enActions.first(where: { request.hasPrefix($0 + " ") }) else { return false }
            let subject = without(#"^(?:me|us)\s+"#, in: request.dropFirst(action.count).trimmingCharacters(in: .whitespaces))
            guard let range = subject.range(of: assetEN, options: .regularExpression, range: subject.startIndex..<subject.index(subject.startIndex, offsetBy: min(76, subject.count))) else { return false }
            let prefix = subject[..<range.lowerBound].trimmingCharacters(in: .whitespaces)
            if !prefix.isEmpty && !has(#"^(?:a|an|the|this|these|some|one|two|three|four|five|six|seven|eight|nine|ten|\d+)(?:\s+(?!(?:on|about|for|in|of|with)\s)[a-z-]+){0,4}$"#, in: prefix) { return false }
            let tail = String(subject[range.upperBound...])
            return !softwareObject(tail, enSoftware) && !has(#"^[-.][a-z0-9]"#, in: tail)
        }

        static func matches(_ text: String) -> Bool {
            let normalized = text.precomposedStringWithCompatibilityMapping.lowercased()
            return normalized.components(separatedBy: CharacterSet(charactersIn: "，。；！？,;!?\n")).contains { part in
                var s = without(title, in: without(#"^[\s"'“”‘’「」『』#>*-]+|[\s"'“”‘’「」『』]+$"#, in: part))
                for _ in 0..<5 { s = without(agent, in: without(zhRequest, in: s)) }
                return !s.isEmpty && !has(nonImage, in: s) && (chinese(s) || english(s))
            }
        }
    }

    static func isLocal(_ key: String) -> Bool {
        guard let at = key.firstIndex(of: "@") else { return true }
        return key[key.index(after: at)...] == "local"
    }

    static func suggest(text: String, to: String?, from: String? = nil, _ ctx: Context) -> Suggestion {
        // 只有发件人就是这个指挥自己、交给自己做时才免确认；
        // 给了 from 时只认 from 自己（前提是它在指挥列表里）；没给 from 时只有唯一指挥才按它自己算，多个指挥时不代为免确认
        let selfKey: String? = {
            if let from, !from.isEmpty {
                return ctx.leads.contains(from) ? from : nil
            }
            return ctx.leads.count == 1 ? ctx.leads.first : nil
        }()
        func isAlive(_ key: String) -> Bool {
            if let (agent, loft) = splitKey(key), needsLocalCLI(agent) {
                // 旧的单指挥请求可以省略 from。自己做不经过 Claude Code 收件位置。
                if agent == "claude", key == selfKey { return true }
                guard loft == "local" else { return false }
                // 经 MCP 派活的指挥仍能自己做，这不需要启动 ACP。
                if key == from && key == selfKey && knownLeadAgents.contains(agent) { return true }
                return ctx.alive?.contains(key) == true
            }
            if let from, !from.isEmpty {
                return key == selfKey || (ctx.alive?.contains(key) ?? true)
            }
            return ctx.leads.contains(key) || (ctx.alive?.contains(key) ?? true)
        }
        // 指挥自己做不是派活，不受停用影响
        func resting(_ key: String) -> Bool {
            key != selfKey && splitKey(key).map { ctx.snoozed.contains($0.agent) } == true
        }
        var result = Suggestion(), target = ""
        for rule in ctx.rules where rule.on && matches(text, rule) && isAlive(rule.to) {
            result.rule = rule.id
            result.suggested = rule.to
            target = rule.to
            let rest = resting(rule.to), low = ctx.quota[rule.to].map { $0 < ctx.low } ?? false
            if rest { result.snoozed = rule.to }
            if rest || low, !rule.fb.isEmpty, isAlive(rule.fb), !resting(rule.fb) {
                result.suggested = rule.fb
                result.fb = true
            } else if rest {
                // 没有备用：到此为止，由指挥自己做或另选，不往下找别的规则
                result.suggested = ""
                break
            }
            result.ask = (selfKey != result.suggested) && (rule.ask || (!isLocal(result.suggested) && ctx.confirmRemote))
            break
        }
        if let to, !to.isEmpty {
            if result.rule.isEmpty { result.kind = "lead" }
            else if result.snoozed != nil {
                result.kind = to == target ? "rule" : result.suggested.isEmpty || to == result.suggested ? "snooze" : "override"
            } else if to == result.suggested { result.kind = result.fb ? "quota" : "rule" }
            else { result.kind = "override" }
            if from == "you", result.kind == "override" { result.kind = "lead" }
        }
        return result
    }

    private static let knownLeadAgents: Set<String> = [
        "claude", "codex", "deepseek", "antigravity", "cursor", "gemini", "windsurf", "copilot", "cline", "qwen", "kilo",
        "kimi", "qoder", "codebuddy", "kiro", "droid",
    ]

    private static let leadAgentAliases: [String: String] = [
        "dsh": "deepseek",
        "deepseek-harness": "deepseek",
        "agy": "antigravity",
        "claude-code": "claude",
        "claude-desktop": "claude",
        "vscode": "copilot",
    ]

    private static func normalizeLeadAgent(_ raw: String) -> String? {
        let s = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !s.isEmpty, s != "you" else { return nil }
        if knownLeadAgents.contains(s) { return s }
        if let alias = leadAgentAliases[s] { return alias }
        if s.range(of: #"^x-[a-z0-9-]{1,24}$"#, options: .regularExpression) != nil { return s }
        return nil
    }

    private static func extractLeadLoft(_ item: [String: Any]) -> String {
        if let l = (item["loft"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !l.isEmpty { return l }
        if let d = (item["dev"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !d.isEmpty { return d }
        return "local"
    }

    /// 设置里的 `leads`（数组，兼容旧的单 `lead`）换成 "agent@设备" 列表；
    /// 只要 `leads` 这个键存在就以它为准（非数组返回空、格式不对的项丢掉），不再退回旧的 `lead`；
    /// 没写指挥就留空。即使检测到 Claude Code 或已经接入插件，也不代表用户选了它。
    static func leadKeys(settings: [String: Any], roster: Roster? = nil) -> [String] {
        var seen = Set<String>()
        return leadsJSON(settings: settings, roster: roster).compactMap { lead in
            guard let agent = lead["agent"], let loft = lead["loft"] else { return nil }
            let key = "\(agent)@\(loft)"
            return seen.insert(key).inserted ? key : nil
        }
    }

    /// 兼容旧的单指挥查询：返回第一个指挥
    static func leadKey(settings: [String: Any]) -> String? {
        leadKeys(settings: settings).first
    }

    /// 设置里明确写出的指挥数组（写进 dispatch.json 用，保留 place；只要 `leads` 键存在就以它为准，不再退回旧的 `lead`；
    /// 既没写 leads 也没写 lead 时为空，不给 MCP 凭空多出免确认指挥）
    static func leadsJSON(settings: [String: Any], roster: Roster? = nil) -> [[String: String]] {
        let roster = roster ?? Roster(settings)
        return configuredLeadsJSON(settings: settings).filter { lead in
            guard let agent = lead["agent"], let loft = lead["loft"], lead["place"] != "acp" else { return false }
            // 旧版没写 place 的 Claude 指挥专指插件。桌面 MCP 需要显式选 desktop。
            let place = lead["place"] ?? (agent == "claude" ? "plugin" : nil)
            return roster.canLeadKey("\(agent)@\(loft)", place: place)
        }
    }

    private static func configuredLeadsJSON(settings: [String: Any]) -> [[String: String]] {
        if let rawLeads = settings["leads"] {
            guard let list = rawLeads as? [Any] else { return [] }
            var seen = Set<String>()
            var out: [[String: String]] = []
            for elem in list {
                guard let item = elem as? [String: Any],
                      let raw = item["agent"] as? String,
                      let a = normalizeLeadAgent(raw) else { continue }
                let loft = extractLeadLoft(item)
                let place = (item["place"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                let k = "\(a)@\(loft):\(place)"
                if seen.insert(k).inserted {
                    var d = ["agent": a, "loft": loft]
                    if !place.isEmpty { d["place"] = place }
                    out.append(d)
                }
            }
            return out
        }
        if let lead = settings["lead"] as? [String: Any] {
            if (lead["kind"] as? String) == "you" { return [] }
            guard let raw = lead["agent"] as? String, let a = normalizeLeadAgent(raw) else { return [] }
            let loft = extractLeadLoft(lead)
            let place = (lead["place"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            var d = ["agent": a, "loft": loft]
            if !place.isEmpty { d["place"] = place }
            return [d]
        }
        return []
    }

    /// 读设置里的 `dispatch.rules`
    static func rules(from settings: [String: Any]) -> [Rule] {
        let list = (settings["dispatch"] as? [String: Any])?["rules"] as? [[String: Any]] ?? []
        return list.map { r in
            Rule(id: r["id"] as? String ?? "", when: r["when"] as? String ?? "", kw: imageRuleKeywords(r),
                 to: r["to"] as? String ?? "", fb: r["fb"] as? String ?? "",
                 ask: r["ask"] as? Bool ?? false, on: r["on"] as? Bool ?? true,
                 mode: r["mode"] as? String ?? "suggest")
        }
    }

    /// 生成写进数据目录的 `dispatch.json` 供指定指挥读取的派活建议文本，脱离主窗口 WebView 也能独立计算。
    static func promptText(settings: [String: Any], alive: Set<String>, quota: [String: Double] = [:],
                           low: Double? = nil, loftNames: [String: String] = [:], forLead: String? = nil,
                           roster: Roster? = nil) -> String {
        let roster = roster ?? Roster(settings)
        let keys = leadKeys(settings: settings, roster: roster)
        guard let me = forLead ?? keys.first, keys.contains(me) else { return "" }
        let devices = settings["devices"] as? [String: Any] ?? [:]
        let customNames = devices["names"] as? [String: String] ?? [:]
        let post = settings["post"] as? [String: Any] ?? [:]
        let confirmRemote = (post["confirmRemote"] as? Bool) != false
        let rawTimeout = (post["crossTimeoutSec"] as? NSNumber)?.intValue ?? 90
        let crossTimeout = rawTimeout > 0 ? rawTimeout : 90
        let snoozed = Snooze.active(settings)
        let lowThreshold = low ?? ((settings["quota"] as? [String: Any])?["low"] as? NSNumber)?.doubleValue ?? 20

        func agentName(_ a: String) -> String {
            switch a {
            case "claude": "Claude Code"
            case "codex": "Codex"
            case "cursor": "Cursor"
            case "deepseek", "dsh": "DeepSeek Harness"
            case "antigravity": "Antigravity"
            default: AgentNames.name(a) ?? a
            }
        }
        func nameOf(_ key: String) -> String {
            if key == "you" { return "Pigeon" }
            let parts = key.split(separator: "@", maxSplits: 1).map(String.init)
            let a = parts.first ?? key
            let d = parts.count > 1 ? parts[1] : "local"
            let devLabel: String
            if let n = customNames[d], !n.isEmpty { devLabel = n }
            else if d == "local" { devLabel = "本机" }
            else { devLabel = loftNames[d] ?? d }
            return "\(agentName(a))（\(devLabel)）"
        }
        func fmtQuota(_ v: Double) -> String {
            v.truncatingRemainder(dividingBy: 1) == 0 ? String(Int(v)) : String(v)
        }

        // 指挥自己也算数（自己做）
        func ok(_ key: String) -> Bool { key == me || (roster.canReceiveKey(key) && alive.contains(key)) }
        func resting(_ key: String) -> Snooze? { key == me ? nil : splitKey(key).flatMap { snoozed[$0.agent] } }
        let active = rules(from: settings).filter { $0.on && !$0.when.isEmpty && ok($0.to) }
        if active.isEmpty { return "" }

        let lines = active.map { r in
            let isSelf = r.to == me
            var v = "- \(r.when) → \(isSelf ? "你自己做，不用交出去" : nameOf(r.to))"
            let spare = ok(r.fb) && resting(r.fb) == nil
            if let rest = resting(r.to) {
                v += "。它暂时停用中\(rest.reason.isEmpty ? "" : "（\(rest.reason)）")，"
                v += !spare ? "先你自己做，或者另选一家" : r.fb == me ? "先你自己做" : "先交给 \(nameOf(r.fb))"
            } else if let q = quota[r.to], q < lowThreshold {
                let who = isSelf ? "你" : "它"
                if spare {
                    v += "。\(who)的额度现在只剩 \(fmtQuota(q))%，先\(r.fb == me ? "你自己做" : "交给 \(nameOf(r.fb))")"
                } else {
                    v += "。\(who)的额度现在只剩 \(fmtQuota(q))%"
                }
            } else if r.fb == me {
                v += "。它额度不够时你自己做"
            }
            let target = resting(r.to) != nil ? (spare ? r.fb : "") : r.to
            if !target.isEmpty, target != me, r.ask || (!isLocal(target) && confirmRemote) { v += "。发之前要用户确认" }
            if r.mode == "must" {
                if resting(r.to) != nil {
                    if spare { v += "。照做：停用期间按上述备用处理，用户明确指示优先" }
                } else {
                    v += isSelf ? "。照做：这类活你自己做，除非用户明确说要交出去" : "。照做：用户的话里出现这类活就交给它，除非用户明确说不要"
                }
            }
            return v
        }
        let askLine = confirmRemote ? "\n- 往别的电脑派活，Pigeon 会先问用户，\(crossTimeout) 秒没人点就不发" : ""
        let hasMust = active.contains { $0.mode == "must" }
        let header = "派活建议（Pigeon 写进来的\(hasMust ? "。标了“照做”的要照做，其余只是建议，由你判断" : "，只是建议，最后由你判断")）："
        return "\(header)\n\(lines.joined(separator: "\n"))\n- 其他的你自己做，或者自己决定交给谁\(askLine)\n派活时附一句理由；没照上面的建议做，也说明为什么。"
    }

    /// 网页用 `PUT /api/dispatch` 推来的东西，放在内存里
    struct Input: Sendable {
        // 只从插件的清单和自测结果更新，网页提交的 alive 不能证明登录。
        var claude = ClaudeReceiver()
        /// 插件直接改了接入清单时，下一次轮询用它判断是否需要重算。
        var roster: Roster?
        /// 上次写提示时停用着的。到期和恢复都要重算
        var snoozed: [String: Snooze] = [:]
        var text = ""
        var texts: [String: String] = [:]
        var low: Double?
        var quota: [String: Double] = [:]
        var alive: Set<String>?

        init() {}
        init?(_ obj: [String: Any]) {
            text = obj["text"] as? String ?? ""
            if let ts = obj["texts"] as? [String: Any] {
                for (k, v) in ts { if let s = v as? String { texts[k] = s } }
            }
            low = (obj["low"] as? NSNumber)?.doubleValue
            if let q = obj["quota"] as? [String: Any] {
                for (k, v) in q { if let n = v as? NSNumber { quota[k] = n.doubleValue } }
            }
            if let a = obj["alive"] as? [Any] { alive = Set(a.compactMap { $0 as? String }) }
        }

        mutating func rebuildPrompts(settings: [String: Any], loftNames: [String: String] = [:]) {
            let roster = Roster(settings)
            let keys = Dispatch.leadKeys(settings: settings, roster: roster)
            texts = Dictionary(uniqueKeysWithValues: keys.map { key in
                (key, Dispatch.promptText(settings: settings, alive: alive ?? [], quota: quota,
                                          low: low, loftNames: loftNames, forLead: key, roster: roster))
            })
            text = keys.first.flatMap { texts[$0] } ?? ""
        }

        // 旧网页可能只发提示正文，没发 alive。涉及 Claude 的建议仍要按本机状态重算。
        func needsClaudeRebuild(settings: [String: Any]) -> Bool {
            guard alive == nil, !text.isEmpty || !texts.isEmpty else { return false }
            return Dispatch.rules(from: settings).contains { $0.to.hasPrefix("claude@") || $0.fb.hasPrefix("claude@") }
        }
    }

    static func context(settings: [String: Any], input: Input) -> Context {
        let lowSetting = ((settings["quota"] as? [String: Any])?["low"] as? NSNumber)?.doubleValue
        let confirm = (settings["post"] as? [String: Any])?["confirmRemote"] as? Bool
        let roster = Roster(settings)
        let rules = rules(from: settings)
        let candidates = input.alive ?? Set(rules.flatMap { [$0.to, $0.fb] }.filter { key in
            guard let (agent, _) = splitKey(key) else { return false }
            return Hub.receivers.contains(agent) && !needsLocalCLI(agent)
        })
        return Context(rules: rules, low: input.low ?? lowSetting ?? 20, quota: input.quota,
                       alive: candidates.filter { roster.canReceiveKey($0) && ($0 != "claude@local" || input.claude.canSuggest) },
                       confirmRemote: confirm != false, leads: Set(leadKeys(settings: settings, roster: roster)),
                       snoozed: Set(Snooze.active(settings).keys))
    }
}
