import Foundation
import Testing
import PigeonNotch
@testable import Pigeon

@Suite struct StopFailureTests {
    @Test func failedTurn() throws {
        var tracker = SessionTracker(), watch = Watch()
        let now = Date()
        func event(_ name: String) -> [String: Any] {
            ["session_id": "s1", "hook_event_name": name]
        }
        let failure = event("StopFailure").merging([
            "error": "rate_limit", "error_details": "private-detail", "last_assistant_message": "private-message"
        ]) { _, value in value }
        let wait = event("Notification").merging(["notification_type": "permission_prompt"]) { _, value in value }
        for p in [event("UserPromptSubmit"), wait, failure] {
            tracker.ingest(p, now: now)
            _ = watch.ingest(p, notify: NotifyPrefs(), watching: true, now: now)
        }
        #expect(watch.snapshot.waiting.isEmpty)
        let data = LoftsComposer.compose(file: nil, tracker: tracker, now: now)
        let root = try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
        let lofts = try #require(root["lofts"] as? [[String: Any]])
        let sessions = try #require(lofts.first?["sessions"] as? [[String: Any]])
        let session = try #require(sessions.first)
        #expect(session["state"] as? String == "error")
        #expect(session["error"] as? String == tr("session.err.rateLimit"))
        #expect(!String(decoding: data, as: UTF8.self).contains("private-"))
        tracker.ingest(event("UserPromptSubmit"), now: now)
        #expect(tracker.entry(agent: "claude", id: "s1")?.state == "run")
        #expect(tracker.entry(agent: "claude", id: "s1")?.error == "")
    }
}
