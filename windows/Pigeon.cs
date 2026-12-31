using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

// 系统自带的 csc 不写目标版本，运行时会按 4.0 的旧行为走，Pigeon.exe.config 里的高分屏设置就不生效
[assembly: System.Runtime.Versioning.TargetFramework(".NETFramework,Version=v4.7.2")]

class Pigeon : Form {
    readonly WebView2 web = new WebView2 { Dock = DockStyle.Fill };
    readonly NotifyIcon tray = new NotifyIcon();
    readonly Process service = new Process();
    readonly TaskCompletionSource<string> ready = new TaskCompletionSource<string>();
    readonly string root = AppDomain.CurrentDomain.BaseDirectory;
    bool leaving, login, choosing;
    int navigation;
    string home, snoozeUIToken;
    static string Local { get { return Path.Combine(Environment.GetEnvironmentVariable("LOCALAPPDATA"), "Pigeon"); } }

    static string DisplayLanguage() {
        try {
            string file = Environment.GetEnvironmentVariable("PIGEON_SETTINGS_FILE");
            if (String.IsNullOrEmpty(file))
                file = Path.Combine(Environment.GetEnvironmentVariable("APPDATA"), "Pigeon", "settings.json");
            var json = new System.Web.Script.Serialization.JavaScriptSerializer();
            var settings = json.DeserializeObject(File.ReadAllText(file)) as System.Collections.Generic.Dictionary<string, object>;
            object value;
            if (settings != null && settings.TryGetValue("language", out value)) {
                string lang = value as string;
                if (lang == "zh-Hans" || lang == "zh-Hant" || lang == "en") return lang;
            }
        } catch (Exception) { /* 首次启动或设置暂时不可读，沿用系统语言。 */ }
        return Language.SystemLanguage;
    }

    static string L(string simplified, string traditional, string english) {
        return Language.Pick(DisplayLanguage(), simplified, traditional, english);
    }

    [STAThread]
    static void Main() {
        bool first;
        using (var mutex = new Mutex(true, @"Local\Pigeon.Windows." + Environment.GetEnvironmentVariable("PIGEON_PORT"), out first)) {
            if (!first) { MessageBox.Show(L("信鸽已在运行。请从托盘打开。", "信鴿已在執行。請從系統匣開啟。", "Pigeon is running. Open it from the system tray."), "Pigeon"); return; }
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            var root = AppDomain.CurrentDomain.BaseDirectory.TrimEnd(Path.DirectorySeparatorChar);
            FileStream guard;
            try {
                guard = new FileStream(root + ".maintenance", FileMode.CreateNew, FileAccess.ReadWrite,
                    FileShare.None, 1, FileOptions.DeleteOnClose);
            } catch (IOException) { MessageBox.Show(L("安装目录正被占用，请稍后再试。", "安裝目錄使用中，請稍後再試。", "The install folder is in use. Try again later."), "Pigeon"); return; }
            using (guard) {
                if (File.Exists(root + ".pending")) {
                    MessageBox.Show(L("上次安装未完成，请重新运行安装包。", "上次安裝未完成，請重新執行安裝程式。", "Installation was interrupted. Run the installer again to recover."), "Pigeon");
                    return;
                }
                Application.Run(new Pigeon());
            }
        }
    }

    Pigeon() {
        Text = L("Pigeon · 信鸽", "Pigeon · 信鴿", "Pigeon");
        AutoScaleMode = AutoScaleMode.None; // 大小在 OnLoad 里按屏幕缩放算
        Width = 1240; Height = 820;
        StartPosition = FormStartPosition.CenterScreen;
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        Controls.Add(web);
        var menu = new ContextMenuStrip();
        var open = menu.Items.Add("", null, delegate { Reveal(); });
        var quit = menu.Items.Add("", null, delegate { Quit(); });
        menu.Opening += delegate {
            string lang = DisplayLanguage();
            open.Text = Language.Pick(lang, "打开信鸽", "開啟信鴿", "Open Pigeon");
            quit.Text = Language.Pick(lang, "退出", "結束", "Quit");
        };
        tray.ContextMenuStrip = menu; tray.Text = "Pigeon"; tray.Icon = Icon; tray.Visible = true;
        tray.DoubleClick += delegate { Reveal(); };
        tray.BalloonTipClicked += delegate { Reveal(); };
        Shown += async delegate { await Start(); };
    }

    // 声明了高分屏感知后，窗口大小是实际像素。按屏幕缩放换算，页面看到的宽度才和 100% 缩放时一样
    static Size Scaled(int width, int height, int dpi, Rectangle area) {
        return new Size(Math.Min(width * dpi / 96, area.Width), Math.Min(height * dpi / 96, area.Height));
    }
    protected override void OnLoad(EventArgs e) {
        var area = Screen.FromControl(this).WorkingArea;
        MinimumSize = Scaled(880, 600, DeviceDpi, area);
        var size = Scaled(1240, 820, DeviceDpi, area);
        Bounds = new Rectangle(area.X + (area.Width - size.Width) / 2, area.Y + (area.Height - size.Height) / 2, size.Width, size.Height);
        base.OnLoad(e);
    }
    protected override void OnDpiChanged(DpiChangedEventArgs e) {
        MinimumSize = Scaled(880, 600, e.DeviceDpiNew, Screen.FromRectangle(e.SuggestedRectangle).WorkingArea);
        base.OnDpiChanged(e);
    }

    void Reveal() { Show(); WindowState = FormWindowState.Normal; Activate(); }
    void Quit() { leaving = true; Close(); }
    protected override void OnFormClosing(FormClosingEventArgs e) {
        if (!leaving && e.CloseReason == CloseReason.UserClosing) { e.Cancel = true; Hide(); return; }
        leaving = true;
        tray.Visible = false;
        tray.Dispose();
        try { service.StandardInput.Close(); if (!service.WaitForExit(3000)) service.Kill(); } catch {}
        service.Dispose();
        base.OnFormClosing(e);
    }
    void ControlLine(string line) {
        if (leaving || line == null) return;
        int port;
        Guid token;
        if (line.StartsWith("snooze-ui ") && Guid.TryParseExact(line.Substring(10), "D", out token))
            snoozeUIToken = token.ToString("D");
        else if (line.StartsWith("ready ") && int.TryParse(line.Substring(6), out port) && port > 0 && port < 65536)
            ready.TrySetResult("http://127.0.0.1:" + port + "/");
        else if (line.StartsWith("queue ")) {
            tray.Text = L("Pigeon · 待确认 ", "Pigeon · 待確認 ", "Pigeon · Pending: ") + line.Substring(6);
            if (line != "queue 0") tray.ShowBalloonTip(3000, "Pigeon", L("有任务等你确认", "有任務等你確認", "A task needs your approval"), ToolTipIcon.Info);
        } else if (login && line.StartsWith("login ")) {
            login = false;
            // 系统编译器只支持 C# 5，不能用 ?.
            if (web.Source != null && web.Source.AbsoluteUri == home) web.CoreWebView2.PostWebMessageAsString(line.Substring(6));
        }
    }
    async Task Start() {
        try {
            string node = File.ReadAllText(Path.Combine(root, "node.path")).Trim();
            if (!Path.IsPathRooted(node) || !File.Exists(node)) throw new FileNotFoundException();
            service.StartInfo = new ProcessStartInfo(node, "\"windows\\server.mjs\" --host") {
                WorkingDirectory = root, UseShellExecute = false, CreateNoWindow = true,
                RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true
            };
            service.StartInfo.EnvironmentVariables.Remove("NODE_OPTIONS");
            service.StartInfo.EnvironmentVariables.Remove("NODE_PATH");
            service.OutputDataReceived += (s, e) => { if (!leaving) BeginInvoke(new Action(() => ControlLine(e.Data))); };
            service.ErrorDataReceived += delegate {};
            service.EnableRaisingEvents = true;
            service.Exited += delegate {
                if (!leaving) BeginInvoke(new Action(() => {
                    if (!ready.TrySetException(new Exception())) {
                        web.Visible = false;
                        MessageBox.Show(L("本机服务已停止，请重新打开信鸽。", "本機服務已停止，請重新開啟信鴿。", "The local service stopped. Reopen Pigeon."), "Pigeon");
                        Quit();
                    }
                }));
            };
            service.Start();
            service.BeginOutputReadLine(); service.BeginErrorReadLine();
            if (await Task.WhenAny(ready.Task, Task.Delay(15000)) != ready.Task) throw new TimeoutException();
            home = await ready.Task;
            var env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(Local, "WebView2"));
            await web.EnsureCoreWebView2Async(env);
            var core = web.CoreWebView2;
            core.Settings.AreHostObjectsAllowed = false;
            core.Settings.AreDevToolsEnabled = false;
            core.Settings.AreDefaultContextMenusEnabled = false;
            core.Settings.IsStatusBarEnabled = false;
            // 这是应用窗口，不是浏览器：Ctrl+滚轮、触控板捏合、Ctrl+加减号都不缩放，F5 不刷新。复制粘贴不受影响
            core.Settings.IsZoomControlEnabled = false;
            core.Settings.IsPinchZoomEnabled = false;
            core.Settings.AreBrowserAcceleratorKeysEnabled = false;
            web.ZoomFactor = 1;
            core.PermissionRequested += (s, e) => e.State = CoreWebView2PermissionState.Deny;
            core.NewWindowRequested += (s, e) => {
                e.Handled = true;
                if (leaving || !e.IsUserInitiated || core.Source != home) return;
                if (!System.Text.RegularExpressions.Regex.IsMatch(e.Uri,
                    @"\Ahttps://github\.com/polang233/Pigeon(?:/releases(?:/tag/v\d+\.\d+\.\d+)?|/issues/new|/blob/main/(?:LICENSE|CHANGELOG\.md))?\z",
                    System.Text.RegularExpressions.RegexOptions.IgnoreCase)) return; // 网页里仓库名用小写，GitHub 不分大小写
                try { Process.Start(new ProcessStartInfo(e.Uri) { UseShellExecute = true }); } catch {}
            };
            core.DownloadStarting += (s, e) => e.Cancel = true;
            core.NavigationStarting += (s, e) => {
                navigation++;
                if (login) { login = false; service.StandardInput.WriteLine("cancel"); }
                if (e.Uri != home) e.Cancel = true;
            };
            core.WebMessageReceived += (s, e) => {
                if (leaving || e.Source != home || core.Source != home) return;
                int version = navigation;
                var project = System.Text.RegularExpressions.Regex.Match(e.WebMessageAsJson,
                    "\\A\"choose-project:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\"\\z");
                if (project.Success) {
                    string prefix = "project:" + project.Groups[1].Value + ":";
                    if (login || choosing) { core.PostWebMessageAsString(prefix + "busy"); return; }
                    choosing = true;
                    BeginInvoke(new Action(() => {
                        try {
                            if (leaving || navigation != version || core.Source != home) return;
                            string folder;
                            try { folder = ProjectFolder.Choose(Handle); }
                            catch (Exception) { folder = "manual"; }
                            if (!leaving && navigation == version && core.Source == home)
                                core.PostWebMessageAsString(prefix + folder);
                        } finally { choosing = false; }
                    }));
                    return;
                }
                if (e.WebMessageAsJson != "\"login\"" || login) return;
                if (choosing) { core.PostWebMessageAsString("busy"); return; }
                login = true;
                var answer = MessageBox.Show(this, L("允许本机 Claude Code 通过浏览器登录？", "允許本機 Claude Code 透過瀏覽器登入嗎？", "Allow Claude Code on this computer to sign in through the browser?"), "Pigeon",
                    MessageBoxButtons.YesNo, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2);
                if (leaving || version != navigation || core.Source != home || !login) return;
                if (answer != DialogResult.Yes) { login = false; core.PostWebMessageAsString("cancelled"); return; }
                service.StandardInput.WriteLine("login");
            };
            await core.AddScriptToExecuteOnDocumentCreatedAsync(
                "if(top===self && location.href==='" + home + "') window.pigeonSnoozeToken='" + snoozeUIToken + "';" +
                "if(top===self && location.href==='" + home + "') window.webkit={messageHandlers:{pigeonClaudeLogin:{" +
                "postMessage(action){return new Promise(resolve=>{if(action!=='login')return resolve({ok:false});" +
                "chrome.webview.addEventListener('message',function receive(e){if(String(e.data).startsWith('project:'))return;chrome.webview.removeEventListener('message',receive);" +
                "resolve({ok:e.data==='ok',code:e.data})});chrome.webview.postMessage('login')})}}}};");
            core.NavigationCompleted += async (s, e) => {
                if (!e.IsSuccess || leaving || core.Source != home) return;
                try {
                    for (int i = 0; i < 60 && !leaving && core.Source == home; i++) {
                        if (await core.ExecuteScriptAsync("document.documentElement.dataset.mode === 'live' && typeof window.PigeonApp?.open === 'function'") == "true") {
                            Text = L("Pigeon · 信鸽 · Windows", "Pigeon · 信鴿 · Windows", "Pigeon · Windows");
                            return;
                        }
                        await Task.Delay(250);
                    }
                } catch (InvalidOperationException) { }
            };
            core.Navigate(home);
        } catch (WebView2RuntimeNotFoundException) {
            if (leaving) return;
            if (MessageBox.Show(L("缺少 WebView2。安装后请重新打开信鸽。\n现在打开微软下载页？", "缺少 WebView2。安裝後請重新開啟信鴿。\n現在開啟微軟下載頁嗎？", "WebView2 is missing. Reopen Pigeon after installing it.\nOpen the Microsoft download page?"), "Pigeon",
                MessageBoxButtons.YesNo, MessageBoxIcon.Information) == DialogResult.Yes)
                try { Process.Start(new ProcessStartInfo("https://go.microsoft.com/fwlink/p/?LinkId=2124703") { UseShellExecute = true }); } catch {}
            Quit();
        } catch (Exception e) {
            if (leaving) return;
            MessageBox.Show(L("启动失败，请检查 Node.js、WebView2 和本机端口。\n", "啟動失敗，請檢查 Node.js、WebView2 和本機連接埠。\n", "Could not start Pigeon. Check Node.js, WebView2 and the local port.\n") + e.GetType().Name, "Pigeon");
            Quit();
        }
    }
}

// 系统文件夹选择器不依赖旧式目录树的桌面根节点，隔离用户也能直接键入路径。
// 接口声明顺序与 Windows SDK 的 IFileDialog、IShellItem 一致，只声明用到的前缀。
static class ProjectFolder {
    [ComImport, Guid("DC1C5A9C-E88A-4DDE-A5A1-60F82A20AEF7")]
    class FileOpenDialog {}

    [ComImport, Guid("42F85136-DB7E-439C-85F1-E4075D135FC8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IFileDialog {
        [PreserveSig] int Show(IntPtr parent);
        void SetFileTypes(uint count, IntPtr types);
        void SetFileTypeIndex(uint index);
        void GetFileTypeIndex(out uint index);
        void Advise(IntPtr events, out uint cookie);
        void Unadvise(uint cookie);
        void SetOptions(uint options);
        void GetOptions(out uint options);
        void SetDefaultFolder(IShellItem item);
        void SetFolder(IShellItem item);
        void GetFolder(out IShellItem item);
        void GetCurrentSelection(out IShellItem item);
        void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string name);
        void GetFileName(out IntPtr name);
        void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string title);
        void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string label);
        void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string label);
        void GetResult(out IShellItem item);
    }

    [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IShellItem {
        void BindToHandler(IntPtr context, ref Guid handler, ref Guid iid, out IntPtr result);
        void GetParent(out IShellItem parent);
        void GetDisplayName(uint format, out IntPtr name);
    }

    public static string Choose(IntPtr parent) {
        const uint noChangeDir = 8, pickFolders = 0x20, fileSystem = 0x40, pathExists = 0x800;
        const uint noRecent = 0x02000000, fileSystemPath = 0x80058000;
        var dialog = (IFileDialog)new FileOpenDialog();
        IShellItem item = null;
        IntPtr name = IntPtr.Zero;
        try {
            uint options;
            dialog.GetOptions(out options);
            dialog.SetOptions(options | noChangeDir | pickFolders | fileSystem | pathExists | noRecent);
            dialog.SetTitle("Pigeon");
            int hr = dialog.Show(parent);
            if (hr == unchecked((int)0x800704C7)) return ""; // 用户取消
            Marshal.ThrowExceptionForHR(hr);
            dialog.GetResult(out item);
            item.GetDisplayName(fileSystemPath, out name);
            return Marshal.PtrToStringUni(name) ?? "";
        } finally {
            if (name != IntPtr.Zero) Marshal.FreeCoTaskMem(name);
            if (item != null) Marshal.ReleaseComObject(item);
            Marshal.ReleaseComObject(dialog);
        }
    }
}
