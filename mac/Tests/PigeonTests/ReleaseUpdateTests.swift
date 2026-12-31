import CryptoKit
import Foundation
import os
import Testing
@testable import Pigeon

struct ReleaseUpdateTests {
    private let fm = FileManager.default

    private func temp(in directory: URL = TestEnv.temporaryDirectory) throws -> URL {
        let root = directory.resolvingSymlinksInPath().appendingPathComponent(UUID().uuidString, isDirectory: true)
        try fm.createDirectory(at: root, withIntermediateDirectories: true)
        return root
    }

    private static func bundle(_ url: URL, id: String = ReleasePackage.bundleID, version: String, short: String? = nil) throws {
        try FileManager.default.createDirectory(at: url.appendingPathComponent("Contents"), withIntermediateDirectories: true)
        let plist = ["CFBundleIdentifier": id, "PigeonVersion": version, "CFBundleShortVersionString": short ?? version]
        try PropertyListSerialization.data(fromPropertyList: plist, format: .xml, options: 0)
            .write(to: url.appendingPathComponent("Contents/Info.plist"))
    }

    private func transaction(_ root: URL) throws -> ReleaseTransaction {
        let app = root.appendingPathComponent("Pigeon.app", isDirectory: true)
        try Self.bundle(app, version: "1.1.3")
        return try ReleaseTransaction.create(app: app, version: "1.1.4", previous: "1.1.3")
    }

    @Test func explicitRedirectHosts() throws {
        for host in ["objects.githubusercontent.com", "release-assets.githubusercontent.com", "github-releases.githubusercontent.com"] {
            #expect(ReleaseDownload.allowsRedirect(try #require(URL(string: "https://\(host)/file?expires=3&sig=x"))))
        }
        for url in ["http://release-assets.githubusercontent.com/file", "https://example.com/file",
                    "file:///tmp/sample", "https://release-assets.githubusercontent.com.evil.test/file",
                    "https://release-assets.githubusercontent.com@evil.test/file",
                    "https://user@release-assets.githubusercontent.com/file",
                    "https://release-assets.githubusercontent.com:443/file",
                    "https://release-assets.githubusercontent.com./file",
                    "https://release-assets.githubusercontent.com/file#fragment",
                    "https://github.com/polang233/Pigeon/releases/download/another/file"] {
            #expect(!ReleaseDownload.allowsRedirect(try #require(URL(string: url))))
        }
    }

    @Test func streamingDigestAndLength() async throws {
        let root = try temp()
        defer { try? fm.removeItem(at: root) }
        let sample = Data((0..<70_000).map { UInt8($0 & 255) })
        let sha = SHA256.hash(data: sample).map { String(format: "%02x", $0) }.joined()
        func bytes() -> AsyncStream<UInt8> {
            AsyncStream { stream in
                for byte in sample { stream.yield(byte) }
                stream.finish()
            }
        }
        let file = root.appendingPathComponent("test.dmg")
        try await ReleaseDownload.write(bytes(), to: file, expected: Int64(sample.count), sha256: sha) { received, total in
            #expect(received <= sample.count && total == sample.count)
        }
        #expect(try Data(contentsOf: file) == sample)
        await #expect(throws: ReleaseUpdateError.checksum) {
            try await ReleaseDownload.write(bytes(), to: file, expected: -1, sha256: String(repeating: "f", count: 64)) { _, _ in }
        }
        for (length, limit) in [(70_002, 100_000), (70_000, 69_999), (-1, 69_999)] {
            await #expect(throws: ReleaseUpdateError.download) {
                try await ReleaseDownload.write(bytes(), to: file, expected: Int64(length), sha256: sha, limit: limit) { _, _ in }
            }
        }
    }

    @Test func checksBundleIDExactNewVersionAndSigningTeam() throws {
        // 这里专测系统临时目录。macOS 上 Foundation 返回的目录可能与验证脚本传给 TestEnv 的 TMPDIR 不同。
        let root = try temp(in: fm.temporaryDirectory)
        defer { try? fm.removeItem(at: root) }
        let tx = try transaction(root)
        let commands = OSAllocatedUnfairLock(initialState: [[String]]())
        let package = ReleasePackage { tool, args, _ in
            #expect(tool == "/usr/bin/codesign")
            commands.withLock { $0.append(args) }
            return .init(status: 0, stdout: Data(), stderr: Data("Executable=Pigeon\nTeamIdentifier=TEAM\n".utf8), timedOut: false)
        }
        for (id, version) in [("dev.invalid.app", "1.1.4"), (ReleasePackage.bundleID, "1.1.3"),
                              (ReleasePackage.bundleID, "1.1.5"), (ReleasePackage.bundleID, "1.1.4-beta")] {
            try Self.bundle(tx.staged, id: id, version: version)
            #expect(throws: ReleaseUpdateError.bundle) { try package.verify(tx.staged, transaction: tx, team: nil) }
        }
        try Self.bundle(tx.staged, version: "1.1.4", short: "1.1.3")
        #expect(throws: ReleaseUpdateError.bundle) { try package.verify(tx.staged, transaction: tx, team: nil) }
        #expect(commands.withLock { $0.isEmpty })
        try Self.bundle(tx.staged, version: "1.1.4")
        try package.verify(tx.staged, transaction: tx, team: "TEAM")
        try package.verify(tx.staged, transaction: tx, team: nil)
        #expect(commands.withLock { $0.first } == ["--verify", "--deep", "--strict", tx.staged.path])
        #expect(throws: ReleaseUpdateError.signature) { try package.verify(tx.staged, transaction: tx, team: "OTHER") }
        let invalidSignature = ReleasePackage { _, _, _ in .init(status: 1, stdout: Data(), stderr: Data(), timedOut: false) }
        #expect(throws: ReleaseUpdateError.signature) { try invalidSignature.verify(tx.staged, transaction: tx, team: nil) }
        #expect(!package.location(tx.app))
        #expect(!package.location(tx.staged))
    }

    @Test func preparationMountsReadOnlyAndRechecksStagedCopy() throws {
        let root = try temp()
        defer { try? fm.removeItem(at: root) }
        let tx = try transaction(root)
        let image = tx.directory.appendingPathComponent("fixture.dmg")
        try Data("fake image".utf8).write(to: image)
        let mount = tx.directory.appendingPathComponent("image/volume", isDirectory: true)
        let volumeApp = mount.appendingPathComponent("Pigeon.app", isDirectory: true)
        let metadata = try PropertyListSerialization.data(fromPropertyList: ["system-entities": [["mount-point": mount.path]]],
                                                          format: .xml, options: 0)
        let signed = OSAllocatedUnfairLock(initialState: [String]())
        let detached = OSAllocatedUnfairLock(initialState: false)
        let package = ReleasePackage { tool, args, _ in
            var result = Runner.Result(status: 0, stdout: Data(), stderr: Data(), timedOut: false)
            do {
                switch (tool, args.first) {
                case ("/usr/bin/hdiutil", "attach"):
                    #expect(args.contains("-readonly") && args.contains("-nobrowse") && args.contains("-noautoopen"))
                    #expect(args[1] == image.path)
                    try Self.bundle(volumeApp, version: "1.1.4")
                    result.stdout = metadata
                case ("/usr/bin/hdiutil", "detach"):
                    #expect(args[1] == mount.path)
                    detached.withLock { $0 = true }
                case ("/usr/bin/codesign", "--verify"):
                    signed.withLock { $0.append(args.last ?? "") }
                    result.status = args.last == tx.staged.path ? 1 : 0
                case ("/usr/bin/codesign", "-d"):
                    result.stderr = Data("TeamIdentifier=not set\n".utf8)
                case ("/usr/bin/ditto", "--qtn"):
                    try FileManager.default.copyItem(at: volumeApp, to: tx.staged)
                default:
                    Issue.record("意外的命令")
                    result.status = 1
                }
            } catch {
                Issue.record(error)
                result.status = 1
            }
            return result
        }
        #expect(throws: ReleaseUpdateError.signature) { try package.prepare(image, transaction: tx) }
        #expect(signed.withLock { $0 } == [volumeApp.path, tx.staged.path])
        #expect(detached.withLock { $0 })
        #expect(ReleasePackage.identity(tx.app) == "1.1.3")
    }

    @Test func atomicReplacementAndRollbackWithFakeApps() async throws {
        let root = try temp()
        defer { try? fm.removeItem(at: root) }
        let tx = try transaction(root)
        try Self.bundle(tx.staged, version: "1.1.4")
        let failure = await tx.replace(start: {
            #expect(ReleasePackage.identity(tx.app) == "1.1.4")
            #expect(ReleasePackage.identity(tx.staged) == "1.1.3")
            return false
        }, restore: { error in
            #expect(error == .rollback)
            #expect(ReleasePackage.identity(tx.app) == "1.1.3")
        })
        #expect(failure == .rollback)
        #expect(ReleasePackage.identity(tx.staged) == "1.1.4")
        let preserved = await tx.replace(swap: { _, _ in throw POSIXError(.EACCES) }, start: {
            Issue.record("交换失败后不应尝试启动新版")
            return false
        }, restore: { _ in #expect(ReleasePackage.identity(tx.app) == "1.1.3") })
        #expect(preserved == .copy)
        let success = await tx.replace(start: { true }, restore: { _ in Issue.record("成功不能回滚") })
        #expect(success == nil && ReleasePackage.identity(tx.staged) == "1.1.3")
    }

    private func target() throws -> ReleaseCheck.Candidate {
        let root = "https://github.com/polang233/Pigeon/releases"
        let data = jsonBytes(["tag_name": "v1.1.4", "html_url": root + "/tag/v1.1.4", "draft": false, "prerelease": false,
                             "assets": [["name": "Pigeon-1.1.4.dmg", "state": "uploaded",
                                         "browser_download_url": root + "/download/v1.1.4/Pigeon-1.1.4.dmg",
                                         "digest": "sha256:" + String(repeating: "a", count: 64)]]])
        return try #require(ReleaseCheck.summary(data, currentVersion: "1.1.3").1)
    }

    private func until(_ condition: () async -> Bool) async -> Bool {
        for _ in 0..<150 {
            if await condition() { return true }
            try? await Task.sleep(for: .milliseconds(10))
        }
        return false
    }

    @Test func waitCancelAndCheckAgainBeforeQuit() async throws {
        let root = try temp()
        defer { try? fm.removeItem(at: root) }
        let tx = try transaction(root)
        let busy = OSAllocatedUnfairLock(initialState: 2)
        let calls = OSAllocatedUnfairLock(initialState: [String]())
        let candidate = try target()
        let updater = ReleaseUpdate(operations: .init(candidate: { candidate }, activity: { busy.withLock { $0 } },
            prepare: { _, progress, installing in
                calls.withLock { $0.append("download") }
                await progress(9, 9)
                await installing()
                return tx
            },
            assess: { _ in },
            restart: { _ in
                let n = calls.withLock { history in history.append("restart"); return history.count }
                return n == 2 ? 1 : 0
            },
            pause: { try await Task.sleep(for: .milliseconds(100)) }))

        #expect(await updater.status().phase == "idle")
        _ = await updater.start()
        #expect(await until { await updater.status().count == 2 })
        #expect(calls.withLock { $0.isEmpty })
        _ = await updater.cancelWait()
        #expect(await until { await updater.status().phase == "available" })
        busy.withLock { $0 = 0 }
        _ = await updater.start()
        #expect(await until { await updater.status().count == 1 })
        #expect(calls.withLock { $0 } == ["download", "restart"])
        #expect(await until { calls.withLock { $0.count } == 3 })
        #expect(await updater.status().phase == "restarting")
    }

    @Test func gatekeeperDenialKeepsOldAppAndNeverStartsWorker() async throws {
        let root = try temp()
        defer { try? fm.removeItem(at: root) }
        let tx = try transaction(root)
        let candidate = try target()
        try Self.bundle(tx.staged, version: "1.1.4")
        let rejection = ReleasePackage { tool, args, timeout in
            #expect(tool == "/usr/sbin/spctl" && timeout > 0)
            #expect(args == ["--assess", "--type", "execute", "--ignore-cache", "--no-cache", tx.staged.path])
            return .init(status: 3, stdout: Data(), stderr: Data(), timedOut: false)
        }
        let updater = ReleaseUpdate(operations: .init(candidate: { candidate }, activity: { 0 },
            prepare: { _, _, _ in tx },
            assess: { try rejection.assess($0) },
            restart: { _ in Issue.record("预检拒绝后不能启动 worker"); return 0 }))
        _ = await updater.start()
        #expect(await until { await updater.status().code == "gatekeeper" })
        #expect(ReleasePackage.identity(tx.app) == "1.1.3")
        #expect(!fm.fileExists(atPath: tx.directory.path))
        for (status, timedOut) in [(Int32(1), false), (Int32(0), true)] {
            let unavailable = ReleasePackage { _, _, _ in
                .init(status: status, stdout: Data(), stderr: Data(), timedOut: timedOut)
            }
            #expect(throws: ReleaseUpdateError.gatekeeperUnavailable) { try unavailable.assess(tx.staged) }
        }
        let accepted = ReleasePackage { _, _, _ in .init(status: 0, stdout: Data(), stderr: Data(), timedOut: false) }
        try accepted.assess(tx.staged)
    }

    @Test func releaseWaitCountsQuietNotesWithLiveWatcher() {
        let note: [String: Any] = ["band": "b-quiet", "state": "delivered", "updated": 1_000_000, "track": ["watcher": 42]]
        func ids(_ change: [String: Any] = [:], alive: Bool = true, start: Double? = 999_000) -> [String] {
            Hub.releaseWatchedIDs([note.merging(change) { $1 }], alive: { _ in alive }, processStart: { _ in start })
        }
        #expect(ids() == ["b-quiet"])
        #expect(ids(start: nil) == ["b-quiet"])
        #expect(ids(alive: false).isEmpty)
        #expect(ids(start: 1_100_000).isEmpty)
        #expect(ids(["state": "home"]).isEmpty)
        #expect(ids(["track": [String: Any]()]).isEmpty)
    }

    @Test func releaseWaitIgnoresStaleNotesAndLostLocalRuns() throws {
        let now = Date()
        let stale = now.addingTimeInterval(-Watch.noteStaleAfter - 1)
        var watch = Watch()
        _ = watch.ingest(["hook_event_name": "PigeonNote", "band": "b-stale", "state": "delivered"],
                         notify: .init(), watching: false, now: stale)
        _ = watch.ingest(["hook_event_name": "PigeonNote", "band": "b-fresh", "state": "flying"],
                         notify: .init(), watching: false, now: now)
        _ = watch.ingest(["hook_event_name": "PigeonRun", "task_id": "pg-ended-by-crash", "phase": "start"],
                         notify: .init(), watching: false, now: now)
        #expect(Set(watch.snapshot.inFlight.map(\.band)).contains("pg-ended-by-crash"))
        #expect(Hub.releaseNoteIDs(watch.snapshot, now: now) == ["b-fresh"])

        let dir = try temp()
        defer { try? fm.removeItem(at: dir) }
        let lock = dir.appendingPathComponent("42.pg-fixture")
        try Data("waiting:1000000".utf8).write(to: lock)
        #expect(!Hub.releaseRunActive(42, slot: lock, meta: [:], alive: { _ in false }, processStart: { _ in nil }))
        #expect(!Hub.releaseRunActive(42, slot: lock, meta: [:], alive: { _ in true }, processStart: { _ in 1_100_000 }))
        #expect(!Hub.releaseRunActive(42, slot: lock, meta: ["status": "stopped"], alive: { _ in true }, processStart: { _ in 999_000 }))
        #expect(Hub.releaseRunActive(42, slot: lock, meta: ["status": "running"], alive: { _ in true }, processStart: { _ in 999_000 }))
        #expect(Hub.releaseRunActive(42, slot: lock, meta: ["status": "running"], alive: { _ in true }, processStart: { _ in nil }))
        #expect(fm.fileExists(atPath: lock.path))
    }

    @Test func nativeTokenAndEmptyRequest() async throws {
        let root = try temp()
        defer { try? fm.removeItem(at: root) }
        _ = TestEnv.root
        let hub = Hub(webRoot: root, port: 47482)
        let origin = "http://127.0.0.1:\(hub.port)"
        let headers = ["origin": origin, "host": "127.0.0.1:\(hub.port)", "x-pigeon-snooze": hub.snoozeUIToken,
                       "content-type": "application/json; charset=utf-8"]
        var req = HTTPRequest(method: "POST", target: "/api/version/update/start", version: "HTTP/1.1", headers: headers, body: jsonBytes([:]))
        #expect(hub.canManageSnooze(req) && Hub.emptyReleaseRequest(req))
        req.body = jsonBytes(["version": "1.1.4"])
        #expect(!Hub.emptyReleaseRequest(req))
        req.body = jsonBytes([:])
        req.target += "?version=1.1.4"
        #expect(!Hub.emptyReleaseRequest(req))
        req.headers["x-pigeon-snooze"] = nil
        #expect(!hub.canManageSnooze(req))
        req.headers = headers
        req.headers["origin"] = "http://localhost:\(hub.port)"
        #expect(!hub.canManageSnooze(req))
    }

    @Test func claudePluginUpdateUsesUserInstallation() {
        let json = """
        {"plugins":{"pigeon@other":[{"version":"0.2.1"}],"pigeon@pigeon":[
          {"version":"0.2.1","scope":"project"},{"version":"1.1.3","scope":"user"}]}}
        """
        #expect(ClaudePluginUpdate.userVersion(json) == "1.1.3")
        #expect(ClaudePluginUpdate.needsUpdate(version: ["plugin": "1.1.4", "claudeUserPlugin": "1.1.3"]))
        #expect(!ClaudePluginUpdate.needsUpdate(version: ["plugin": "1.1.4", "claudeUserPlugin": "1.1.5"]))
    }
}
