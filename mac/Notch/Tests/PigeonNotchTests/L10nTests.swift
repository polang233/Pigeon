import Foundation
import Testing
@testable import PigeonNotch

/// 多语言：和网页共用词表（web/i18n）和选语言的用例（tests/fixtures/lang-cases.json）
struct L10nTests {
    static let root = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()  // mac/Notch
        .deletingLastPathComponent().deletingLastPathComponent()                              // 仓库根目录

    @Test func pickSharedCases() throws {
        let file = Self.root.appendingPathComponent("tests/fixtures/lang-cases.json")
        let cases = (try JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any])?["cases"] as? [[String: Any]] ?? []
        #expect(cases.count >= 10)
        for c in cases {
            let got = L10n.pick(setting: c["setting"] as? String, system: c["system"] as? [String] ?? [])
            #expect(got == c["want"] as? String, "\(c)")
        }
    }

    @Test func wordsFollowLanguage() {
        L10n.$override.withValue("zh-Hans") {
            #expect(tr("ear.reply", ["n": 3]) == "3 封回信")
            #expect(RunState.run.label == "在干活")
        }
        L10n.$override.withValue("en") {
        #expect(tr("ear.reply", ["n": 1]) == "1 reply")
        #expect(tr("ear.reply", ["n": 3]) == "3 replies")
        #expect(RunState.run.label == "Working")
        #expect(QueueLogic.title(.releaseMasked, kind: .cross) == "Allow masked")
        #expect(L10n.list(["Claude Code", "Codex", "Cursor"]) == "Claude Code, Codex, and Cursor")
        #expect(tr("no.such.key") == "no.such.key")
        }
        L10n.$override.withValue("zh-Hant") {
            #expect(tr("set.title") == "設定")
            #expect(L10n.list(["A", "B"]) == "A和B")
        }
    }

    @Test func time() {
        var c = DateComponents(); c.year = 2026; c.month = 11; c.day = 12; c.hour = 14; c.minute = 5
        let d = Calendar.current.date(from: c)!
        L10n.$override.withValue("zh-Hans") { #expect(L10n.time(d) == "14:05") }
        L10n.$override.withValue("en") { #expect(L10n.time(d).hasPrefix("2:05")) }
    }
}
