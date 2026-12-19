import Foundation
import Testing
@testable import Pigeon

@Suite struct AdvisorAPITests {
    private let port: UInt16 = 53787

    private func request() -> HTTPRequest {
        HTTPRequest(method: "POST", target: AdvisorAPI.path, version: "HTTP/1.1",
                    headers: ["host": "127.0.0.1:\(port)", "origin": "http://127.0.0.1:\(port)",
                              "content-type": "application/json; charset=utf-8"],
                    body: Data("{}".utf8))
    }

    @Test func rejectsOtherOriginsAndMethods() {
        var req = request()
        #expect(AdvisorAPI.rejection(req, port: port) == nil)
        for origin in [nil, "null", "https://example.test", "http://localhost:\(port)"] {
            req.headers["origin"] = origin
            #expect(AdvisorAPI.rejection(req, port: port) == 403)
        }
        req = request()
        req.headers["host"] = nil
        #expect(AdvisorAPI.rejection(req, port: port) == 403)
        for method in ["GET", "PUT", "OPTIONS"] {
            req = request()
            req.method = method
            #expect(AdvisorAPI.rejection(req, port: port) == 405)
        }
    }

    @Test func boundsBodyAndRequiresJSON() {
        var req = request()
        req.body = Data(repeating: 0, count: AdvisorAPI.maxBody + 1)
        #expect(AdvisorAPI.rejection(req, port: port) == 413)
        req = request()
        req.headers["content-type"] = "text/plain"
        #expect(AdvisorAPI.rejection(req, port: port) == 400)
        req = request()
        req.headers["content-encoding"] = "gzip"
        #expect(AdvisorAPI.rejection(req, port: port) == 400)
        req = request()
        req.target += "?agent=claude"
        #expect(AdvisorAPI.rejection(req, port: port) == 400)
    }

    @Test func reconstructsRepliesAndUsesGenericErrors() {
        let (ok, body) = AdvisorAPI.response(Data(#"""
            {"ok":true,"agent":"claude","text":"Try connecting.","intent":"connect","other":"/private/example"}
            """#.utf8))
        #expect(ok == 200)
        #expect(body == Hub.jsonData(["ok": true, "agent": "claude", "text": "Try connecting.", "intent": "connect"]))
        let (timeout, error) = AdvisorAPI.response(Data(#"""
            {"ok":false,"code":"timeout","error":"/private/example"}
            """#.utf8))
        #expect(timeout == 504)
        #expect(error == AdvisorAPI.Failure.timeout.body)
        let (bad, badBody) = AdvisorAPI.response(Data(#"""
            {"ok":true,"agent":"claude","text":"Try connecting.","intent":"execute"}
            """#.utf8))
        #expect(bad == 502)
        #expect(badBody == AdvisorAPI.Failure.failed.body)
    }
}
