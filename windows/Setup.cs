using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Reflection;
using System.Text;
using System.Windows.Forms;

class Setup {
    static readonly string Local = Environment.GetEnvironmentVariable("LOCALAPPDATA");
    static readonly string Target = Path.Combine(Local, "Programs", "Pigeon");
    static readonly string Shortcut = Path.Combine(Environment.GetEnvironmentVariable("APPDATA"),
        @"Microsoft\Windows\Start Menu\Programs\Pigeon.lnk");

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
        throw new Exception("请先安装 Node.js 22.15 或更新版本。卸载也需要 Node 检查 MCP 接入。");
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
        if (InUse()) return Message(10, "请先结束活动任务并从托盘退出信鸽。", silent);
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
            using (var child = Process.Start(start)) {
                // 安装器若在切换目录时被终止，子进程必须一起退出，保留未提交的恢复记录。
                if (!ProcessTree.Bind(child)) {
                    child.StandardInput.Close();
                    if (!child.WaitForExit(3000)) child.Kill();
                    return Message(13, "不能建立安全的维护进程，未更改安装目录。", silent);
                }
                started = true;
                child.StandardInput.WriteLine("start");
                child.StandardInput.Close();
                string info = child.StandardOutput.ReadToEnd().Trim();
                child.WaitForExit();
                return Message(child.ExitCode, info.Length == 0 ? "操作中断，请重开安装包检查恢复状态。" : info, silent);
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
            string question = recovery ? "检查上一次中断的安装并恢复原状？本次只做恢复。" :
                action == "remove" ? "卸载信鸽？保留个人设置、历史和其他客户端配置。有 MCP 引用时会停止，请先在接入页移除。" :
                Directory.Exists(Target) ? "升级或修复当前用户的信鸽？保留设置和历史。请先结束任务并从托盘退出。" :
                "为当前用户安装信鸽？需要 WebView2 Runtime 和 Node.js 22.15+。";
            if (!silent && MessageBox.Show(question, "Pigeon", MessageBoxButtons.OKCancel) != DialogResult.OK) return 2;
            Directory.CreateDirectory(Path.GetDirectoryName(Target));
            if (InUse() || File.Exists(Target + ".maintenance")) return Message(10, "请先从托盘退出信鸽，并等待正在执行的操作结束。", silent);
            int code;
            using (var guard = new FileStream(Target + ".maintenance", FileMode.CreateNew, FileAccess.ReadWrite,
                FileShare.None, 1, FileOptions.DeleteOnClose)) {
                code = Maintain(action, silent);
            }
            if (code == 0 && !silent) {
                if (recovery) MessageBox.Show("检查已完成。需要升级或卸载时请重新运行安装包。", "Pigeon");
                else if (action == "install") Process.Start(Path.Combine(Target, "Pigeon.exe"));
            }
            return code;
        } catch (IOException) {
            return Message(10, "文件被占用或磁盘不可写。请退出信鸽，检查磁盘后重试。", silent);
        } catch (Exception e) { return Message(1, e.Message, silent); }
    }
}
