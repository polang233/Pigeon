import AppKit

/// 从安装包（dmg）里、或者没放进“应用程序”被系统挪到临时位置（AppTranslocation）直接打开时，
/// 一启动就弹一个框，提醒先把 Pigeon 放进“应用程序”：不然推出安装包后它就找不到了，装进 Claude Code 的插件也跟着失效。
/// 从 dmg 里打开的，能一键把自己拷进“应用程序”、从那里重新打开，并推出安装包。
@MainActor
enum InstallPlace {
    enum Place: Equatable { case fine, diskImage(volume: String), translocated }

    /// 看应用在哪：/Volumes/<卷>/… 是安装包里，路径里有 /AppTranslocation/ 是系统临时位置
    nonisolated static func classify(_ bundlePath: String) -> Place {
        let p = URL(fileURLWithPath: bundlePath).resolvingSymlinksInPath().path
        if p.contains("/AppTranslocation/") { return .translocated }
        let parts = p.split(separator: "/", omittingEmptySubsequences: true)
        if parts.count >= 2, parts[0] == "Volumes" { return .diskImage(volume: "/Volumes/" + parts[1]) }
        return .fine
    }

    /// 放到哪：默认 /Applications。测试时用 PIGEON_APPLICATIONS_DIR 指到临时目录，不碰真的“应用程序”
    static var applicationsDir: URL {
        URL(fileURLWithPath: Paths.envValue("PIGEON_APPLICATIONS_DIR") ?? "/Applications", isDirectory: true)
    }

    static func checkOnLaunch() {
        guard Bundle.main.bundleIdentifier != nil, Paths.envValue("PIGEON_SNAPSHOT_DIR") == nil else { return }
        switch classify(Bundle.main.bundlePath) {
        case .fine: return
        case let .diskImage(volume):
            // 外接盘也挂在 /Volumes 下：只有真的是挂着的磁盘映像才提醒、才推出
            guard MCPInstall.diskImageMounts().contains(volume) else { return }
            askToCopy(volume: volume)
        case .translocated: explainTranslocation()
        }
    }

    private static func askToCopy(volume: String) {
        let dest = applicationsDir.appendingPathComponent("Pigeon.app")
        let fm = FileManager.default
        let running = NSWorkspace.shared.runningApplications.contains {
            $0.bundleURL?.resolvingSymlinksInPath().path == dest.resolvingSymlinksInPath().path
        }
        let alert = NSAlert()
        alert.messageText = "先把 Pigeon 放进“应用程序”"
        if running {
            alert.informativeText = "“应用程序”里已经有一个 Pigeon 开着，用那个就好。安装包里的这个会退出，之后可以推出安装包。"
            alert.addButton(withTitle: "退出")
            NSApp.activate(ignoringOtherApps: true)
            alert.runModal()
            NSApp.terminate(nil)
            return
        }
        let replacing = fm.fileExists(atPath: dest.path)
        alert.informativeText = "Pigeon 现在是直接从安装包里打开的。推出安装包后它就找不到了，装进 Claude Code 的插件也会跟着失效。\n\n点“放进应用程序”，Pigeon 会把自己拷进“应用程序”文件夹，从那里重新打开，再推出安装包。"
            + (replacing ? "“应用程序”里原来那个 Pigeon 会先移到废纸篓。" : "")
        alert.addButton(withTitle: "放进应用程序")
        alert.addButton(withTitle: "先这样用")
        NSApp.activate(ignoringOtherApps: true)
        guard alert.runModal() == .alertFirstButtonReturn else { return }
        do {
            // 先拷到旁边的临时名，拷全了才把旧的移到废纸篓、换上新的；中途失败只删临时的，旧的原样留着
            let staged = try copyIn(Bundle.main.bundleURL, to: applicationsDir, name: ".Pigeon-installing.app")
            do {
                if replacing { try fm.trashItem(at: dest, resultingItemURL: nil) }
                try fm.moveItem(at: staged, to: dest)
            } catch {
                try? fm.removeItem(at: staged)
                throw error
            }
        } catch {
            let fail = NSAlert()
            fail.alertStyle = .warning
            fail.messageText = "没能放进“应用程序”"
            fail.informativeText = "\(error.localizedDescription)\n\n可以自己来：退出 Pigeon，在安装包窗口里把 Pigeon 图标拖到旁边的“应用程序”文件夹上，再到“应用程序”里打开它。"
            fail.addButton(withTitle: "好")
            fail.runModal()
            return
        }
        relaunch(dest, eject: volume)
    }

    /// 把应用拷进 dir，并去掉拷出来那份的隔离属性。
    /// 从挂着的安装包里拷出来，系统会重新打上隔离属性（实测），不去掉的话从“应用程序”里重开时又会被拦一次；
    /// 走到这一步，用户已经放行过这个应用一次了
    nonisolated static func copyIn(_ src: URL, to dir: URL, name: String? = nil) throws -> URL {
        let fm = FileManager.default
        let dest = dir.appendingPathComponent(name ?? src.lastPathComponent)
        try fm.createDirectory(at: dir, withIntermediateDirectories: true)
        if name != nil { try? fm.removeItem(at: dest) }
        do { try fm.copyItem(at: src, to: dest) } catch { try? fm.removeItem(at: dest); throw error }
        var paths = [dest.path]
        if let e = fm.enumerator(atPath: dest.path) { for case let rel as String in e { paths.append(dest.appendingPathComponent(rel).path) } }
        for p in paths { removexattr(p, "com.apple.quarantine", XATTR_NOFOLLOW) }
        return dest
    }

    /// 等这个进程退出，再打开拷好的那份、推出安装包（同一时间只能有一个 Pigeon 占着本机端口）。
    /// 小脚本只拿固定的几个参数，不拼接命令；测试时把 HOME、端口这些环境变量带给新开的那份
    private static func relaunch(_ dest: URL, eject volume: String) {
        var openArgs: [String] = []
        for k in ["HOME", "PIGEON_PORT", "PIGEON_HOME", "PIGEON_HEADLESS", "PIGEON_WEB_ROOT", "PIGEON_APPLICATIONS_DIR"] {
            if let v = Paths.envValue(k), k != "HOME" || !DataReset.realHome { openArgs += ["--env", "\(k)=\(v)"] }
        }
        let script = """
        pid="$1"; app="$2"; vol="$3"; shift 3
        i=0; while kill -0 "$pid" 2>/dev/null && [ $i -lt 300 ]; do sleep 0.1; i=$((i+1)); done
        /usr/bin/open "$@" "$app"
        sleep 1
        /usr/bin/hdiutil detach "$vol" -quiet >/dev/null 2>&1 || { sleep 3; /usr/bin/hdiutil detach "$vol" -quiet >/dev/null 2>&1; }
        exit 0
        """
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/bin/sh")
        p.arguments = ["-c", script, "pigeon-relaunch", String(getpid()), dest.path, volume] + openArgs
        p.standardInput = FileHandle.nullDevice
        p.standardOutput = FileHandle.nullDevice
        p.standardError = FileHandle.nullDevice
        try? p.run()
        NSApp.terminate(nil)
    }

    private static func explainTranslocation() {
        let alert = NSAlert()
        alert.messageText = "先把 Pigeon 放进“应用程序”"
        alert.informativeText = "Pigeon 现在是从“下载”这类地方直接打开的，系统把它放在一个临时位置运行，重启后路径就变了，装进 Claude Code 的插件会失效。\n\n请退出 Pigeon，在访达里把它拖进“应用程序”文件夹，再从“应用程序”里打开。"
        alert.addButton(withTitle: "打开“应用程序”文件夹")
        alert.addButton(withTitle: "先这样用")
        NSApp.activate(ignoringOtherApps: true)
        if alert.runModal() == .alertFirstButtonReturn { NSWorkspace.shared.open(applicationsDir) }
    }
}
