import Foundation
import PigeonNotch
import Testing
@testable import Pigeon

@Suite struct GrokBuildTests {
    private func sandbox(_ test: (URL) throws -> Void) throws {
        let dir = TestEnv.temporaryDirectory.appendingPathComponent("grok-test-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        try test(dir)
    }

    private func executable(_ file: URL) throws {
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data("#!/bin/sh\nexit 1\n".utf8).write(to: file)
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: file.path)
    }

    @Test func recognizesRenamedAndInPlaceUpdatedApps() throws {
        try sandbox { dir in
            let fm = FileManager.default
            try fm.createDirectory(at: dir.appendingPathComponent("Grok Bot.app"), withIntermediateDirectories: true)
            func runningDetail(_ id: String) -> String {
                Detector.detectCursor(runningIDs: [id], acpAvailable: false, appDirs: [dir.path]).detail
            }
            #expect(runningDetail(Detector.cursorBundleID) == tr("detect.running", ["name": "Cursor"]))
            let oldApp = dir.appendingPathComponent("Cursor.app")
            try executable(oldApp.appendingPathComponent("Contents/Resources/app/bin/grok-build"))
            let branded = tr("detect.running", ["name": "Grok Build"])
            #expect(runningDetail(Detector.cursorBundleID) == branded)
            try fm.removeItem(at: oldApp)
            for (app, id) in [("Grok Build.app", Detector.cursorBundleID), ("Grok Build Nightly.app", Detector.cursorNightlyBundleID)] {
                let url = dir.appendingPathComponent(app)
                try fm.createDirectory(at: url, withIntermediateDirectories: true)
                #expect(Detector.detectCursor(runningIDs: [], acpAvailable: false, appDirs: [dir.path]).installed)
                #expect(runningDetail(id) == branded)
                try fm.removeItem(at: url)
            }
        }
    }

    @Test func keepsUnifiedAndLegacyGrokAliasesOutOfCursorACP() throws {
        try sandbox { dir in
            let fm = FileManager.default
            let bin = dir.appendingPathComponent("bin")
            try fm.createDirectory(at: bin, withIntermediateDirectories: true)
            let alias = bin.appendingPathComponent("cursor-agent")
            let env = ["HOME": dir.path, "PIGEON_BIN_DIRS": bin.path]
            for name in ["agent-host-2.0.18-macos-aarch64", "xai-grok-shell", "unrelated-cli", "cursor-agent"] {
                let target = dir.appendingPathComponent("downloads/\(name)")
                try executable(target)
                try fm.createSymbolicLink(at: alias, withDestinationURL: target)
                #expect(ACPAgent.cursor.available(env: env) == (name == "cursor-agent"))
                try fm.removeItem(at: alias)
            }
        }
    }

    @Test func showsUnifiedGrokOnlyForItsExplicitSelection() throws {
        try sandbox { dir in
            let fm = FileManager.default
            let bin = dir.appendingPathComponent("bin")
            let grokHome = dir.appendingPathComponent(".grok")
            let grok = grokHome.appendingPathComponent("downloads/agent-host-2.0.18-macos-aarch64")
            try fm.createDirectory(at: bin, withIntermediateDirectories: true)
            try executable(grok)
            try fm.createSymbolicLink(at: bin.appendingPathComponent("grok"), withDestinationURL: grok)
            let env = ["HOME": dir.path, "PIGEON_BIN_DIRS": bin.path]
            let legacy = ["agents": ["cursor": ["added": ["places": ["acp"]]]]]
            let selected = ["agents": ["cursor": ["added": ["places": ["acp"], "acpProvider": "grok-build"]]]]
            #expect(!ACPAgent.cursor.available(env: env, settings: legacy))
            #expect(ACPAgent.cursor.available(env: env, settings: selected))
            try executable(bin.appendingPathComponent("cursor-agent"))
            #expect(!ACPAgent.cursor.available(env: env, settings: selected))
            #expect(ACPAgent.cursor.available(env: env, settings: legacy))
        }
    }
}
