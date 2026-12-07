import Foundation
import PigeonNotch

/// 往 Codex 的 ~/.codex/hooks.json 里装 / 卸 Pigeon 的转发 hook。
///
/// - 只增删命令指向入口目录里 `codex-hook.sh` 的那几条（`~/.config/pigeon/codex-hook.sh`，以及以前的 `~/.pigeon/codex-hook.sh`），
///   用户自己的 hook 原样保留。
/// - 转发脚本放在入口目录下而不是项目里：项目挪位置也不会让 hook 失效，
///   命令字符串不变，Codex 记下的信任也就一直有效（只需要在 Codex 里信任一次）。
/// - 不写 Codex 的信任记录：信任必须由用户在 Codex 里点。
enum CodexHooks {
    static let events = ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse",
                         "PermissionRequest", "Stop", "SubagentStart", "SubagentStop"]

    static var codexHome: URL { Paths.codexHome }
    static var hooksFile: URL { codexHome.appendingPathComponent("hooks.json") }
    static var script: URL { Paths.entryDir.appendingPathComponent("codex-hook.sh") }
    static var legacyScript: URL { Paths.legacyDefaultDir.appendingPathComponent("codex-hook.sh") }

    struct Status: Encodable {
        var installed: Bool
        /// 收到过 Codex 发来的事件，说明用户已经在 Codex 里信任了这些 hook
        var working: Bool
        var detail: String
    }

    /// Codex 的信任记录带内容哈希，没法在这边可靠地算出来，所以用"有没有真的收到事件"判断是否生效。
    static func status(lastEventAt: Date?) -> Status {
        let root = readHooks()
        func any(_ match: ([String: Any]) -> Bool) -> Bool {
            events.contains { event in
                (root[event] as? [[String: Any]] ?? []).contains { group in
                    (group["hooks"] as? [[String: Any]] ?? []).contains(where: match)
                }
            }
        }
        let installed = any { isMine($0) }
        let working = installed && lastEventAt != nil
        let detail = !installed ? tr("about.plugin.none")
            : working ? tr("hooks.working")
            : tr("hooks.installed")
        return Status(installed: installed, working: working, detail: detail)
    }

    enum Failure: Error { case io(String) }

    static func install() throws(Failure) {
        try writeScript()
        var root = readHooks()
        let command = "\"\(script.path)\""
        for event in events {
            var groups = strip(root[event])
            groups.append(["hooks": [["type": "command", "command": command]]])
            root[event] = groups
        }
        try writeHooks(root, effect: "add")
    }

    static func uninstall() throws(Failure) {
        var root = readHooks()
        for event in events {
            let groups = strip(root[event])
            root[event] = groups.isEmpty ? nil : groups
        }
        try writeHooks(root, effect: "remove")
    }

    // MARK: 文件

    private static func isScript(_ hook: [String: Any], _ url: URL) -> Bool {
        (hook["command"] as? String)?.contains(url.path) == true
    }

    /// 指着现在的入口目录、新默认目录、旧默认目录里那份转发脚本的都算 Pigeon 的（和 reset.mjs 的 hookScripts 一样）
    private static func isMine(_ hook: [String: Any]) -> Bool {
        isScript(hook, script) || isScript(hook, legacyScript) || isScript(hook, Paths.defaultDataDir.appendingPathComponent("codex-hook.sh"))
    }

    /// 去掉这个事件下属于 Pigeon 的 hook；去掉后空了的分组也删掉
    private static func strip(_ value: Any?) -> [[String: Any]] {
        (value as? [[String: Any]] ?? []).compactMap { group in
            var g = group
            let hooks = (group["hooks"] as? [[String: Any]] ?? []).filter { !isMine($0) }
            if hooks.isEmpty { return nil }
            g["hooks"] = hooks
            return g
        }
    }

    /// hooks.json 可能是 `{"hooks": {...}}`，也可能是空对象
    private static func readHooks() -> [String: Any] {
        guard let data = try? Data(contentsOf: hooksFile),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return [:] }
        return obj["hooks"] as? [String: Any] ?? [:]
    }

    /// 写之前、写之后都记进台账（数据目录的 changes/），接入页“改过的文件”里能看对比、能还原
    private static func writeHooks(_ hooks: [String: Any], effect: String) throws(Failure) {
        var top: [String: Any] = [:]
        if let data = try? Data(contentsOf: hooksFile),
           let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] { top = obj }
        top["hooks"] = hooks.isEmpty ? nil : hooks
        var failed: String?
        let why = effect == "add" ? tr("hooks.why.add", ["n": events.count])
            : tr("hooks.why.remove")
        do {
            try Ledger.tracked(hooksFile, meta: ["agent": "codex", "place": "hooks", "op": effect, "effect": effect, "kind": "hooks",
                                                 "why": why, "value": ["script": script.path]]) {
                do {
                    let data = try JSONSerialization.data(withJSONObject: top, options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes])
                    try FileManager.default.createDirectory(at: codexHome, withIntermediateDirectories: true)
                    try data.write(to: hooksFile, options: .atomic)
                } catch {
                    failed = tr("common.writeFailed", ["path": hooksFile.path, "error": error.localizedDescription])
                }
            }
        } catch {
            throw .io(error.localizedDescription)
        }
        if let failed { throw .io(failed) }
    }

    /// 转发脚本：把 Codex 的 hook JSON 原样发给 Pigeon，带上包装层设的任务 id。后台发送，不拖慢 Codex。
    private static func writeScript() throws(Failure) {
        let body = """
        #!/bin/sh
        # Pigeon 装的 Codex hook：把事件原样转给 Pigeon 应用。Pigeon 没开时静默失败。
        # 由 Pigeon 设置里的“接收 Codex 自己的事件”开关管理，不要手动改这一行以外的内容。
        body=$(cat)
        task="${PIGEON_TASK_ID:-}"
        port="${PIGEON_PORT:-47321}"
        (printf '%s' "$body" | curl -s -m 1 -o /dev/null -X POST \\
          -H 'content-type: application/json' -H "x-pigeon-task: $task" --data-binary @- \\
          "http://127.0.0.1:$port/ev/codex" >/dev/null 2>&1 &)
        exit 0

        """
        do {
            try FileManager.default.createDirectory(at: script.deletingLastPathComponent(), withIntermediateDirectories: true)
            try Data(body.utf8).write(to: script, options: .atomic)
            try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: script.path)
        } catch {
            throw .io(tr("common.writeFailed", ["path": script.path, "error": error.localizedDescription]))
        }
    }
}
