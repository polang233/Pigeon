import Foundation
import Testing
import PigeonNotch
@testable import Pigeon

/// 界面语言的接口。别的测试同时在跑、会断言简体的字，所以这里不去改全局的语言，只看接口回的样子和词表读得到。
@Suite(.serialized) struct LangTests {
    @Test func langEndpoint() async throws {
        TestEnv.prepare()
        // 网页目录用仓库里真的 web/，好读到词表
        let web = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../web").standardizedFileURL
        let hub = Hub(webRoot: web, port: 47409)
        try await withCheckedThrowingContinuation { (c: CheckedContinuation<Void, Error>) in
            hub.start(onReady: { c.resume() }, onFailure: { c.resume(throwing: NSError(domain: "hub", code: 1, userInfo: [NSLocalizedDescriptionKey: $0])) })
        }
        defer { hub.stop() }
        let (status, data) = try await Client(port: 47409).get("/api/lang")
        #expect(status == 200)
        let body = json(data)
        #expect(body["setting"] as? String == "system")
        #expect(L10n.languages.contains(body["system"] as? String ?? ""))
        #expect(L10n.languages.contains(body["lang"] as? String ?? ""))
        // 词表跟着网页目录一起发出去，原生和网页读的是同一份
        let (s2, en) = try await Client(port: 47409).get("/i18n/en.json")
        #expect(s2 == 200)
        #expect((try JSONSerialization.jsonObject(with: en) as? [String: Any])?["menu.quit"] as? String == "Quit Pigeon")
    }
}
