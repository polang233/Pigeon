import CryptoKit
import Foundation

/// 配置助手只增删自己的一条本机规则。不接受任意脚本、提示词、目标、模型或路径。
enum ImageRoute {
    static let path = "/api/assistant/images"
    static let id = "pigeon-image"
    static let keywords = Dispatch.imageIntent
    static let legacyKeywords = "生图 生圖 生成图片 生成圖片 生成一张图 生成一張圖 画一张 畫一張 配图 配圖 插画 插畫 illustration wallpaper \"generate an image\" \"generate images\" \"create an image\" \"draw a picture\" \"make an image\""
    static var rule: [String: Any] {
        ["id": id, "when": "生成图片或插画", "kw": keywords, "to": "codex@local",
         "fb": "", "on": true, "ask": false, "mode": "must"]
    }

    struct Plan {
        let operation: String
        let token: String
        let settings: Data
    }

    // 仅在末尾补充关键词，保留已有优先级。用户编辑过这条后交还规则页管理。
    static func plan(_ source: Data) -> Plan? {
        guard var root = (try? JSONSerialization.jsonObject(with: source)) as? [String: Any],
              root["dispatch"] == nil || root["dispatch"] is [String: Any] else { return nil }
        var dispatch = root["dispatch"] as? [String: Any] ?? [:]
        guard dispatch["rules"] == nil || dispatch["rules"] is [[String: Any]] else { return nil }
        var rules = dispatch["rules"] as? [[String: Any]] ?? []
        let matches = rules.indices.filter { rules[$0]["id"] as? String == id }
        let operation: String
        if let i = matches.first {
            var existing = rules[i]
            existing["kw"] = Dispatch.imageRuleKeywords(existing)
            guard matches.count == 1, NSDictionary(dictionary: rule).isEqual(to: existing) else { return nil }
            operation = "remove"
            rules.remove(at: i)
        } else {
            guard Dispatch.Roster(root).canReceiveKey("codex@local"),
                  Dispatch.leadsJSON(settings: root).contains(where: {
                      $0["agent"] == "claude" && $0["loft"] == "local" && ["", "plugin"].contains($0["place"] ?? "")
                  }) else { return nil }
            operation = "add"
            rules.append(rule)
        }
        dispatch["rules"] = rules
        root["dispatch"] = dispatch
        guard let next = try? JSONSerialization.data(withJSONObject: root, options: [.sortedKeys, .withoutEscapingSlashes]) else { return nil }
        let token = Data(SHA256.hash(data: source + next)).base64EncodedString()
        return Plan(operation: operation, token: token, settings: next)
    }
}

extension Hub {
    func handleImageRoute(_ req: HTTPRequest, conn: HTTPConnection, keepAlive: Bool) {
        func reply(_ status: Int, _ obj: [String: Any]) {
            respondStatus(conn, status, Self.jsonData(obj), keepAlive: keepAlive)
        }
        guard let host = req.header("host")?.lowercased(), let origin = req.header("origin")?.lowercased(),
              origin == "http://" + host, Self.allowedOrigins(port: port).contains(origin) else {
            return reply(403, ["ok":false, "code":"origin"])
        }
        guard req.body.count <= 512, req.target == ImageRoute.path,
              req.header("content-type")?.split(separator: ";").first?.lowercased() == "application/json",
              let args = (try? JSONSerialization.jsonObject(with: req.body)) as? [String: String],
              let action = args["action"], ["preview", "add", "remove"].contains(action),
              Set(args.keys) == (action == "preview" ? ["action"] : ["action", "token"]) else {
            return reply(400, ["ok":false, "code":"invalid"])
        }
        let before = Settings.load()
        guard let plan = ImageRoute.plan(before) else { return reply(409, ["ok":false, "code":"unavailable"]) }
        if action == "preview" {
            return reply(200, ["ok":true, "operation":plan.operation, "token":plan.token, "keywords":ImageRoute.keywords])
        }
        do {
            guard action == plan.operation, args["token"] == plan.token,
                  try Settings.save(plan.settings, ifUnchanged: before) else {
                return reply(409, ["ok":false, "code":"stale"])
            }
            settingsChanged(plan.settings)
            reply(200, ["ok":true, "operation":action])
        } catch {
            reply(500, ["ok":false, "code":"failed"])
        }
    }
}
