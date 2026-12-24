import Foundation
import Testing
@testable import PigeonNotch

/// 查密钥的共用用例（仓库里的 tests/fixtures/secrets-cases.json）。网页和命令行跑的是同一个文件。
@Test func secretsSharedCases() throws {
    let file = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()  // mac/Notch
        .deletingLastPathComponent().deletingLastPathComponent()                              // 仓库根目录
        .appendingPathComponent("tests/fixtures/secrets-cases.json")
    let root = try JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any]
    let cases = root?["cases"] as? [[String: Any]] ?? []
    #expect(cases.count >= 8)
    for c in cases {
        let text = c["text"] as? String ?? ""
        var seen = Set<String>()
        let kinds = Secrets.find(in: text).map(Secrets.kind(of:)).filter { seen.insert($0).inserted }
        #expect(kinds == c["kinds"] as? [String] ?? [], "\(text)")
        #expect(Secrets.masked(text) == c["masked"] as? String, "\(text)")
    }
}

/// 悬停总览里谁发起、派给了谁（tests/fixtures/overview-cases.json）。网页的 overviewRows 跑的是同一个文件。
@Test func overviewSharedCases() throws {
    let file = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent().deletingLastPathComponent()
        .appendingPathComponent("tests/fixtures/overview-cases.json")
    let root = try JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any]
    let cases = root?["cases"] as? [[String: Any]] ?? []
    #expect(cases.count >= 10)
    func end(_ id: String) -> Endpoint { id == "you" ? Endpoint(agent: .you) : Endpoint(agent: .codex, session: id) }
    for c in cases {
        let name = c["name"] as? String ?? ""
        let sessions = (c["sessions"] as? [[String: String]] ?? []).map {
            SessionInfo(id: $0["id"] ?? "", agent: .codex, title: $0["id"] ?? "", state: RunState(rawValue: $0["state"] ?? "") ?? .off, parent: $0["parent"] ?? "")
        }
        let handoffs = (c["tasks"] as? [[String: String]] ?? []).map {
            Handoff(band: $0["id"] ?? "", from: end($0["from"] ?? ""), to: end($0["to"] ?? ""),
                    sent: !["asking", "refused"].contains($0["state"] ?? ""), replyTo: $0["reply_to"] ?? "")
        }
        let got = NotchModel(sessions: sessions, handoffs: handoffs).overviewRows.map {
            [$0.session.id, $0.depth, $0.by?.session ?? "", $0.sent, $0.last, $0.rails.map(\.depth)] as NSArray
        }
        #expect(got as NSArray == c["rows"] as? NSArray, "\(name)：\(got)")
    }
}

@Test func overviewKeepsSameSessionIDsApart() {
    // 两台设备、两种工具用了同一个对话号：只挂对的那个
    let s = [SessionInfo(id: "a", agent: .claude, title: "", state: .run), SessionInfo(id: "x", agent: .codex, title: "", state: .run),
             SessionInfo(id: "x", agent: .codex, device: "win", isLocal: false, title: "", state: .run), SessionInfo(id: "x", agent: .cursor, title: "", state: .run)]
    let h = [Handoff(band: "1", from: Endpoint(agent: .claude, session: "a"), to: Endpoint(agent: .codex, device: "win", isLocal: false, session: "x"))]
    let rows = NotchModel(sessions: s, handoffs: h).overviewRows
    #expect(rows.map(\.depth) == [0, 1, 0, 0] && rows[1].session.device == "win")
    #expect(Set(rows.map(\.id)).count == 4)
}
