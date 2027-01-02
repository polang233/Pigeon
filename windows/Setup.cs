using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Reflection;
using System.Text;
using System.Text.RegularExpressions;
using System.Windows.Forms;
using Microsoft.Win32;

class Setup {
    static readonly string Local = Environment.GetEnvironmentVariable("LOCALAPPDATA");
    static readonly string Target = Path.Combine(Local, "Programs", "Pigeon");
    static readonly string Shortcut = Path.Combine(Environment.GetEnvironmentVariable("APPDATA"),
        @"Microsoft\Windows\Start Menu\Programs\Pigeon.lnk");

    // 系统“已安装的应用”里的卸载按钮要有程序可运行。安装目录会被整个移走，所以副本放在目录外。
    static readonly string Self = Assembly.GetExecutingAssembly().Location;
    static readonly string Keeper = Path.Combine(Local, "Pigeon", "PigeonSetup.exe");
    const string UninstallRoot = @"Software\Microsoft\Windows\CurrentVersion\Uninstall";

    // 注册表不随 LOCALAPPDATA 隔离。验收脚本用单独的键名，避免改到本机真正安装的那一份。
    static string UninstallKey() {
        string lab = Environment.GetEnvironmentVariable("PIGEON_UNINSTALL_KEY") ?? "";
        return UninstallRoot + "\\" + (Regex.IsMatch(lab, "^Pigeon-lab-[a-f0-9]{8}$") ? lab : "Pigeon");
    }

    static void Register() {
        if (!String.Equals(Self, Keeper, StringComparison.OrdinalIgnoreCase)) {
            Directory.CreateDirectory(Path.GetDirectoryName(Keeper));
            // 先写完整再换上，中途断掉也不会留下半个卸载程序。
            string part = Keeper + ".new";
            File.WriteAllBytes(part, File.ReadAllBytes(Self));
            File.Delete(Keeper);
            File.Move(part, Keeper);
        }
        long bytes = new DirectoryInfo(Target).GetFiles("*", SearchOption.AllDirectories).Sum(f => f.Length);
        using (var key = Registry.CurrentUser.CreateSubKey(UninstallKey())) {
            key.SetValue("DisplayName", "Pigeon");
            key.SetValue("DisplayVersion", FileVersionInfo.GetVersionInfo(Self).ProductVersion);
            key.SetValue("Publisher", "polang233");
            key.SetValue("DisplayIcon", Path.Combine(Target, "Pigeon.exe"));
            key.SetValue("InstallLocation", Target);
            key.SetValue("URLInfoAbout", "https://github.com/polang233/Pigeon");
            key.SetValue("UninstallString", "\"" + Keeper + "\" --remove");
            key.SetValue("QuietUninstallString", "\"" + Keeper + "\" --remove --silent");
            key.SetValue("EstimatedSize", (int)(bytes / 1024), RegistryValueKind.DWord);
            key.SetValue("NoModify", 1, RegistryValueKind.DWord);
            key.SetValue("NoRepair", 1, RegistryValueKind.DWord);
        }
    }

    static void Unregister() {
        Registry.CurrentUser.DeleteSubKeyTree(UninstallKey(), false);
        if (!File.Exists(Keeper)) return;
        // 正在运行的程序不能删除自己，但可以改名。移到临时目录，由系统清理。
        if (String.Equals(Self, Keeper, StringComparison.OrdinalIgnoreCase))
            File.Move(Keeper, Path.Combine(Path.GetTempPath(), "PigeonSetup-" + Guid.NewGuid().ToString("N") + ".exe"));
        else File.Delete(Keeper);
    }

    // 程序文件此时已经装好或移除。这一步失败不回滚，也不改退出码，只告诉用户还差什么。
    static void UpdateAppList(string action, bool silent) {
        try {
            if (action == "install") Register();
            else if (action == "remove") Unregister();
        } catch (Exception) {
            Message(1, action == "install" ?
                L("信鸽已装好，但没能加入系统的应用列表。卸载时请用安装包加 --remove。", "信鴿已裝好，但無法加入系統的應用程式清單。移除時請用安裝程式加上 --remove。", "Pigeon is installed but could not be added to the Windows app list. To uninstall, run the installer with --remove.") :
                L("信鸽已卸载，但系统的应用列表或卸载程序没有清理干净。", "信鴿已移除，但系統的應用程式清單或移除程式未清理完成。", "Pigeon is uninstalled, but its app list entry or uninstaller could not be fully removed."), silent);
        }
    }

    static string L(string simplified, string traditional, string english) {
        return Language.Pick(Language.SystemLanguage, simplified, traditional, english);
    }

    static string LocateNode() {
        string[] roots = { Environment.GetEnvironmentVariable("ProgramFiles"), Local };
        var dirs = roots.Select(r => Path.Combine(r, "nodejs")).Concat(
            (Environment.GetEnvironmentVariable("PATH") ?? "").Split(';'));
        foreach (string dir in dirs) {
            if (dir.Length < 3 || dir[1] != ':' || dir[2] != '\\') continue;
            string path = Path.GetFullPath(Path.Combine(dir, "node.exe"));
            if (!File.Exists(path) || String.Equals(Path.GetDirectoryName(path), Environment.CurrentDirectory,
                StringComparison.OrdinalIgnoreCase) || path.StartsWith(Target + "\\", StringComparison.OrdinalIgnoreCase)) continue;
            var v = FileVersionInfo.GetVersionInfo(path);
            if (v.FileMajorPart > 22 || (v.FileMajorPart == 22 && v.FileMinorPart >= 15)) return path;
        }
        throw new Exception(L("请先安装 Node.js 22.15 或更新版本。卸载也需要它检查 MCP 接入。", "請先安裝 Node.js 22.15 或更新版本。移除時也需要它檢查 MCP 連線。", "Install Node.js 22.15 or later. Uninstalling also requires Node.js to check MCP connections."));
    }

    // 旧预览版不持有维护锁。只检查指向本次安装目录的宿主和作业进程。
    static bool InUse() {
        foreach (string name in new [] { "Pigeon", "Pigeon.Job" }) {
            foreach (var proc in Process.GetProcessesByName(name)) using (proc) {
                try {
                    if (String.Equals(proc.MainModule.FileName, Path.Combine(Target, name + ".exe"),
                        StringComparison.OrdinalIgnoreCase)) return true;
                } catch (InvalidOperationException) {}
                catch (System.ComponentModel.Win32Exception) { if (!proc.HasExited) return true; }
            }
        }
        return false;
    }
    static void Extract(string stage) {
        using (var data = Assembly.GetExecutingAssembly().GetManifestResourceStream("app.zip"))
        using (var zip = new ZipArchive(data, ZipArchiveMode.Read)) {
            foreach (var item in zip.Entries) {
                string file = Path.GetFullPath(Path.Combine(stage, item.FullName));
                if (!file.StartsWith(stage + "\\", StringComparison.OrdinalIgnoreCase)) throw new IOException();
                Directory.CreateDirectory(Path.GetDirectoryName(file));
                if (item.Name.Length == 0) continue;
                using (var input = item.Open())
                using (var output = File.Open(file, FileMode.CreateNew, FileAccess.Write)) input.CopyTo(output);
            }
        }
    }
    static int Maintain(string action, bool silent) {
        if (InUse()) return Message(10, L("请先结束任务并从托盘退出信鸽。", "請先結束任務並從系統匣退出信鴿。", "Finish active tasks and quit Pigeon from the system tray."), silent);
        string node = LocateNode();
        string work = Target + ".work-" + Guid.NewGuid().ToString("N");
        string stage = Path.Combine(work, "new");
        Directory.CreateDirectory(stage);
        bool started = false;
        try {
            Extract(stage);
            File.WriteAllText(Path.Combine(stage, "node.path"), node);
            if (action == "install" && !File.Exists(Shortcut) && !File.Exists(Target + ".pending")) {
                dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
                dynamic link = shell.CreateShortcut(Path.Combine(work, "Pigeon.lnk"));
                link.TargetPath = Path.Combine(Target, "Pigeon.exe");
                link.WorkingDirectory = Target;
                link.Save();
            }

            // 只运行新解包的检查器，不信任待替换的安装目录。进程工作目录在事务外。
            var start = new ProcessStartInfo(node, "\"" + Path.Combine(stage, @"windows\maintenance.mjs") + "\" " + action + " --managed") {
                WorkingDirectory = Path.GetDirectoryName(Target), UseShellExecute = false, CreateNoWindow = true,
                RedirectStandardInput = true, RedirectStandardOutput = true, StandardOutputEncoding = Encoding.UTF8
            };
            start.EnvironmentVariables.Remove("NODE_OPTIONS");
            start.EnvironmentVariables.Remove("NODE_PATH");
            start.EnvironmentVariables["PIGEON_INSTALL_LANG"] = Language.SystemLanguage;
            using (var child = Process.Start(start)) {
                // 安装器若在切换目录时被终止，子进程必须一起退出，保留未提交的恢复记录。
                if (!ProcessTree.Bind(child)) {
                    child.StandardInput.Close();
                    if (!child.WaitForExit(3000)) child.Kill();
                    return Message(13, L("无法启动维护，安装目录未改动。", "無法啟動維護，安裝目錄未變更。", "Maintenance could not start. The install folder is unchanged."), silent);
                }
                started = true;
                child.StandardInput.WriteLine("start");
                child.StandardInput.Close();
                string info = child.StandardOutput.ReadToEnd().Trim();
                child.WaitForExit();
                return Message(child.ExitCode, info.Length == 0 ? L("操作中断，请重新运行安装包。", "操作中斷，請重新執行安裝程式。", "Operation interrupted. Run the installer again.") : info, silent);
            }
        } finally {
            // 检查器开始运行后，work 可能含有回滚用的旧版，只有检查器能清理。
            if (!started && Directory.Exists(work)) Directory.Delete(work, true);
        }
    }
    static int Message(int code, string info, bool silent) {
        if (!silent && code != 0) MessageBox.Show(info, "Pigeon", MessageBoxButtons.OK, MessageBoxIcon.Information);
        return code;
    }
    [STAThread]
    static int Main(string[] args) {
        bool silent = args.Contains("--silent");
        var verbs = args.Where(a => a != "--silent").ToArray();
        if (verbs.Length > 1 || verbs.Any(a => a != "--remove" && a != "--recover")) return 2;
        string action = verbs.Length == 0 ? "install" : verbs[0].Substring(2);
        try {
            bool recovery = File.Exists(Target + ".pending") || action == "recover";
            string question = recovery ? L("恢复上次中断的安装？这次只做恢复。", "要復原上次中斷的安裝嗎？這次只做復原。", "Restore the previous installation? This will only perform recovery.") :
                action == "remove" ? L("卸载信鸽？保留设置、历史和客户端配置。请先移除 MCP 接入。", "要移除信鴿嗎？會保留設定、歷史與用戶端設定。請先移除 MCP 連線。", "Uninstall Pigeon? Settings, history and client configurations will be kept. Remove MCP connections first.") :
                Directory.Exists(Target) ? L("升级或修复信鸽？保留设置和历史。请先结束任务并从托盘退出。", "要升級或修復信鴿嗎？會保留設定與歷史。請先結束任務並從系統匣退出。", "Update or repair Pigeon? Settings and history will be kept. Finish tasks and quit from the system tray first.") :
                L("为当前用户安装信鸽？需要 WebView2 和 Node.js 22.15+。", "要為目前使用者安裝信鴿嗎？需要 WebView2 和 Node.js 22.15+。", "Install Pigeon for this user? Requires WebView2 and Node.js 22.15 or later.");
            if (!silent && MessageBox.Show(question, "Pigeon", MessageBoxButtons.OKCancel) != DialogResult.OK) return 2;
            Directory.CreateDirectory(Path.GetDirectoryName(Target));
            if (InUse() || File.Exists(Target + ".maintenance")) return Message(10, L("请从托盘退出信鸽，等当前操作结束后再试。", "請從系統匣退出信鴿，等目前操作結束再試。", "Quit Pigeon from the tray and wait for the current operation to finish."), silent);
            int code;
            using (var guard = new FileStream(Target + ".maintenance", FileMode.CreateNew, FileAccess.ReadWrite,
                FileShare.None, 1, FileOptions.DeleteOnClose)) {
                code = Maintain(action, silent);
                if (code == 0) UpdateAppList(action, silent);
            }
            if (code == 0 && !silent) {
                if (recovery) MessageBox.Show(L("检查完成。要升级或卸载，请重新运行安装包。", "檢查完成。要升級或移除，請重新執行安裝程式。", "Check complete. Run the installer again to update or uninstall."), "Pigeon");
                else if (action == "install") Process.Start(Path.Combine(Target, "Pigeon.exe"));
            }
            return code;
        } catch (IOException) {
            return Message(10, L("文件被占用或磁盘不可写。请退出信鸽，检查磁盘后重试。", "檔案使用中或磁碟無法寫入。請退出信鴿，檢查磁碟後再試。", "File in use or disk not writable. Quit Pigeon, check the disk and retry."), silent);
        } catch (Exception e) { return Message(1, e.Message, silent); }
    }
}
