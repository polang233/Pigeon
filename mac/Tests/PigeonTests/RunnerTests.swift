import Foundation
import Testing
@testable import Pigeon

@Suite struct RunnerTests {
    private func run(_ script: String, input: Data? = nil, timeout: TimeInterval = 3) -> Runner.Result {
        Runner.run(executable: "/bin/sh", arguments: ["-c", script], stdin: input,
                   environment: ["PATH": "/usr/bin:/bin"], timeout: timeout)
    }

    @Test func drainsFastExit() {
        for _ in 0..<40 {
            let result = run("printf status; printf 'Not logged in' >&2; exit 1")
            #expect(result.status == 1)
            #expect(result.stderrText == "Not logged in")
            #expect(result.stdoutText == "status")
        }
    }

    @Test func drainsBothBeforeWriting() {
        let bytes = Data(repeating: 65, count: 320 * 1024)
        let result = run("head -c 240000 /dev/zero >&2; cat; printf last >&2", input: bytes)
        #expect(!result.timedOut)
        #expect(result.status == 0)
        #expect(result.stdout == bytes)
        #expect(result.stderr.count == 240004)
        #expect(result.stderr.suffix(4) == Data("last".utf8))
    }

    @Test func blockedInputHasDeadline() {
        let start = DispatchTime.now().uptimeNanoseconds
        let result = run("exec /bin/sleep 5", input: Data(repeating: 65, count: 300000), timeout: 0.05)
        #expect(result.timedOut)
        #expect(DispatchTime.now().uptimeNanoseconds - start < 4_000_000_000)
    }

    @Test func grandchildDoesNotHoldOutputOpen() {
        let start = DispatchTime.now().uptimeNanoseconds
        let result = run("/bin/sleep 2 & printf finished")
        #expect(!result.timedOut)
        #expect(result.stdoutText == "finished")
        #expect(DispatchTime.now().uptimeNanoseconds - start < 1_500_000_000)
    }
}
