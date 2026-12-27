import Foundation
import PigeonNotch
import Testing
@testable import Pigeon

/// 总览里的派活关系：任务记录、纸条和 pigeon run 的事件一路到刘海的行
@MainActor @Suite struct HandoffTests {
    let prefs = NotifyPrefs()
    let now = Date(timeIntervalSince1970: 1_800_000_000)

    func party(_ agent: String, _ session: String, origin: [String: String] = [:]) -> [String: Any] {
        ["loft": "local", "agent": agent, "session": session].merging(origin.isEmpty ? [:] : ["origin": origin]) { $1 }
    }

    func rows(_ w: Watch, _ sessions: [[String: Any]]) -> [OverviewRow] {
        NotchBridge.build(settings: [:], lofts: [["id": "local", "sessions": sessions]], queue: [], snapshot: w.snapshot,
                          agents: nil, codexModels: [], readBands: []).overviewRows
    }

    let sessions: [[String: Any]] = [
        ["id": "worker", "agent": "codex", "title": "画主图", "state": "done"],
        ["id": "agy", "agent": "antigravity", "title": "写文案", "state": "run"],
        ["id": "lead", "agent": "claude", "title": "新品页", "state": "run"],
    ]

    @Test func 纸条和生图任务都连到发起的对话() {
        var w = Watch()
        _ = w.ingest(["hook_event_name": "PigeonNote", "band": "b-1", "state": "flying", "from": party("claude", "lead"), "to": party("antigravity", "agy")],
                     notify: prefs, watching: true, now: now)
        // 新线程的编号后来才有，做完以后关系还在
        for p in [["phase": "start", "title": "画主图", "from": party("claude", "lead")], ["phase": "thread", "thread_id": "worker"], ["phase": "end", "status": "done"]] as [[String: Any]] {
            _ = w.ingest(p.merging(["hook_event_name": "PigeonRun", "task_id": "pg-1"]) { $1 }, notify: prefs, watching: true, now: now.addingTimeInterval(1))
        }
        #expect(w.snapshot.inFlight.count == 1 && w.snapshot.handoffs.map(\.band) == ["pg-1", "b-1"])
        let r = rows(w, sessions)
        #expect(r.map(\.session.id) == ["lead", "worker", "agy"] && r.map(\.depth) == [0, 1, 1])
        #expect(r[0].sent == 2 && r[1].by?.sessionTitle == "新品页")
    }

    @Test func 失败收起在飞状态并保留原派活关系() {
        var w = Watch()
        let event: [String: Any] = ["hook_event_name": "PigeonNote", "band": "b-1",
                                   "from": party("claude", "lead"), "to": party("antigravity", "agy")]
        _ = w.ingest(event.merging(["state": "delivered"]) { $1 }, notify: prefs, watching: false, now: now)
        #expect(w.snapshot.inFlight.count == 1)
        let failed = event.merging(["state": "failed", "failure": ["code": "quota"]]) { $1 }
        let alert = w.ingest(failed, notify: prefs, watching: false, now: now)
        #expect(alert?.title == tr("task.failed"))
        #expect(alert?.body.contains(tr("task.failure.quota")) == true)
        #expect(w.snapshot.inFlight.isEmpty && w.snapshot.replies.isEmpty)
        #expect(rows(w, sessions).first { $0.session.id == "agy" }?.by?.session == "lead")
        #expect(w.ingest(failed, notify: prefs, watching: false, now: now) == nil)
    }

    @Test func 额度重置时间使用指定时区与短格式() throws {
        let reset = try #require(ISO8601DateFormatter().date(from: "2026-12-27T08:00:00Z")).timeIntervalSince1970 * 1000
        let taipei = try #require(TimeZone(identifier: "Asia/Taipei"))
        let utc = try #require(TimeZone(secondsFromGMT: 0))
        let local = TaskFailure.resetTime(reset, language: "en", timeZone: taipei)
        #expect(local.contains("4:00"))
        #expect(!local.contains("T08:00"))
        #expect(local != TaskFailure.resetTime(reset, language: "en", timeZone: utc))
        #expect(local != TaskFailure.resetTime(reset, language: "zh-Hant", timeZone: taipei))
    }

    @Test func 等放行和拦下的不连() {
        for state in ["asking", "refused"] {
            var w = Watch()
            _ = w.ingest(["hook_event_name": "PigeonNote", "band": "b-1", "state": state, "from": party("claude", "lead"), "to": party("antigravity", "agy")],
                         notify: prefs, watching: true, now: now)
            #expect(rows(w, sessions).allSatisfy { $0.depth == 0 && $0.by == nil })
        }
    }

    @Test func 会话号只记在来源里时也认得出() {
        var w = Watch()
        _ = w.ingest(["hook_event_name": "PigeonNote", "band": "b-1", "state": "delivered",
                      "from": party("claude", "", origin: ["session": "sub", "root": "lead", "title": "新品页"]), "to": party("antigravity", "agy")],
                     notify: prefs, watching: true, now: now)
        #expect(rows(w, sessions).map(\.depth) == [0, 0, 1])
        // 你在对话频道里派的活，来源记着那条对话，但发起的是你
        var mine = Watch()
        _ = mine.ingest(["hook_event_name": "PigeonNote", "band": "b-2", "state": "delivered",
                         "from": party("you", "", origin: ["session": "lead"]), "to": party("antigravity", "agy")],
                        notify: prefs, watching: true, now: now)
        #expect(rows(mine, sessions).allSatisfy { $0.depth == 0 && $0.by == nil })
    }

    @Test func 重启后从任务记录接上关系() {
        let old = Int64(now.addingTimeInterval(-4 * 3600).timeIntervalSince1970 * 1000)
        var w = Watch()
        w.seed(journal: [["band": "b-1", "state": "home", "created": old, "updated": old, "from": party("claude", "lead"), "to": party("antigravity", "agy")]], now: now)
        // 做完的只留关系，不算在路上，也不冒出新回信
        #expect(w.snapshot.inFlight.isEmpty && w.snapshot.replies.isEmpty)
        #expect(rows(w, sessions).first { $0.session.id == "agy" }?.by?.session == "lead")
    }

    @Test func 重启后收到旧活的回信不丢发起方() {
        let old = Int64(now.addingTimeInterval(-4 * 3600).timeIntervalSince1970 * 1000)
        var w = Watch()
        w.seed(journal: [["band": "b-1", "state": "delivered", "created": old, "updated": old, "from": party("claude", "lead"), "to": party("antigravity", "agy")]], now: now)
        _ = w.ingest(["hook_event_name": "PigeonNote", "band": "b-1", "state": "home"], notify: prefs, watching: true, now: now)
        #expect(rows(w, sessions).first { $0.session.id == "agy" }?.by?.session == "lead")
    }

    @Test func 重启后已经跑完的生图任务也接得上() {
        var w = Watch()
        w.seed(journal: [], pastRuns: [["id": "pg-1", "status": "done", "title": "画主图", "started": Int64(now.timeIntervalSince1970 * 1000), "thread": "worker", "from": party("claude", "lead")]], now: now)
        #expect(w.snapshot.running.isEmpty && w.snapshot.inFlight.isEmpty)
        #expect(rows(w, sessions).first { $0.session.id == "worker" }?.by?.session == "lead")
    }

    @Test func 只留最近两百件() {
        var w = Watch()
        w.seed(journal: (0..<230).map { i in
            let at = Int64(now.timeIntervalSince1970 * 1000) + Int64(i)
            return ["band": "b-\(i)", "state": "home", "created": at, "updated": at, "from": party("claude", "lead"), "to": party("antigravity", "agy")]
        }, now: now)
        #expect(w.snapshot.handoffs.count == 200 && w.snapshot.handoffs.first?.band == "b-229")
    }
}
