import Foundation
import Testing
@testable import Pigeon

@Test func agentListColdStartBudget() {
    let killed = Runner.Result(status: SIGTERM, stdout: Data(), stderr: Data(), timedOut: true)
    let data = Data(#"{"agents":[]}"#.utf8)
    let success = Runner.Result(status: 0, stdout: data, stderr: Data(), timedOut: false)
    var budgets: [Double] = []
    let actual = Hub.runAgentCommand(listing: true, timeout: 60) { time in
        budgets.append(time)
        return budgets.count == 1 ? killed : success
    }
    #expect(actual.stdout == data)
    #expect(budgets.count == 2)
    #expect(budgets.first == 40)
    #expect(budgets.allSatisfy { $0 > 0 && $0 <= 60 })
    for (listing, response) in [(false, killed), (true, success),
        (true, Runner.Result(status: 1, stdout: Data(), stderr: Data(), timedOut: false)),
        (true, Runner.Result(status: SIGTERM, stdout: data, stderr: Data(), timedOut: false))] {
        var calls = 0
        _ = Hub.runAgentCommand(listing: listing, timeout: 60) { _ in calls += 1; return response }
        #expect(calls == 1)
    }
}

extension HubHTTPTests {
    @Test(.enabled(if: TestEnv.hasNode)) func agentListRecoversAfterTerminatedProcess() async throws {
        let hub = try await startHub()
        defer { hub.stop() }
        let scripts = try fakePlugin(script: """
        import fs from 'node:fs';
        const counter = new URL('./launches', import.meta.url);
        fs.appendFileSync(counter, process.argv.slice(2).join(' ') + '\\n');
        if (fs.readFileSync(counter, 'utf8').trim().split('\\n').length === 1) {
          process.kill(process.pid, 'SIGTERM');
        } else {
          console.log(JSON.stringify({ agents: [{ id: 'codex', detected: false }] }));
        }
        """)
        hub.pluginScriptsOverride = scripts
        let c = Client(port: hub.port)
        let (status, data) = try await c.get("/api/agents")
        #expect(status == 200)
        let agents = try #require(json(data)["agents"] as? [[String: Any]])
        #expect(agents.first?["detected"] as? Bool == false)
        let history = try String(contentsOf: scripts.appendingPathComponent("launches"), encoding: .utf8)
        #expect(history == "agents list --json\nagents list --json\n")
    }
}
