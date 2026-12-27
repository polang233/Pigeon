using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;
using System.Text.RegularExpressions;
using Microsoft.Win32.SafeHandles;

// 每个任务只有这个进程持有作业句柄。先把自己放入作业，再启动 CLI，避免遗漏先启动的孙进程。
class Job {
    // Windows 的 CommandLineToArgvW 规则。此处不调用命令解释器。
    static string Quote(string s) {
        return "\"" + Regex.Replace(s, @"(\\*)(""|$)", m => {
            var slash = m.Groups[1].Value;
            return slash + slash + (m.Groups[2].Value == "" ? "" : "\\\"");
        }) + "\"";
    }
    // .NET Framework 在没有控制台时不会可靠地把父进程的管道传给子进程。
    // 按字节双向转发，避免改动 JSON、非 ASCII 字符和换行符。
    static Thread Pipe(Stream source, Stream dest) {
        var thread = new Thread(() => {
            try {
                var bytes = new byte[16384];
                int count;
                while ((count = source.Read(bytes, 0, bytes.Length)) > 0) {
                    dest.Write(bytes, 0, count);
                    dest.Flush();
                }
            } catch (IOException) {} catch (ObjectDisposedException) {}
            finally { try { dest.Close(); } catch {} }
        });
        thread.IsBackground = true;
        thread.Start();
        return thread;
    }
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern SafeFileHandle CreateFile(string name, uint access, uint share, IntPtr security, uint mode, uint flags, IntPtr template);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool SetFileInformationByHandle(SafeFileHandle file, int kind, IntPtr info, uint size);

    // 正式文件正被别的进程读着时，普通替换会被拒绝。按 POSIX 规则替换：读着的继续读旧内容，之后打开的读到新内容。
    // 需要 Windows 10 1607 以上和 NTFS；做不到就返回非零，由调用方接着重试。
    static int Replace(string from, string to) {
        const uint Delete = 0x10000, ShareAll = 7, OpenExisting = 3;
        const int RenameInfoEx = 22, ReplaceIfExists = 1, PosixSemantics = 2;
        // FILE_RENAME_INFO：标志、根目录句柄（按指针对齐）、名字的字节数、名字
        int lengthAt = IntPtr.Size * 2, nameAt = lengthAt + 4;
        var name = to.ToCharArray();
        int size = nameAt + name.Length * 2 + 2;
        using (var file = CreateFile(from, Delete, ShareAll, IntPtr.Zero, OpenExisting, 0, IntPtr.Zero)) {
            if (file.IsInvalid) return 4;
            var info = Marshal.AllocHGlobal(size);
            try {
                Marshal.Copy(new byte[size], 0, info, size);
                Marshal.WriteInt32(info, 0, ReplaceIfExists | PosixSemantics);
                Marshal.WriteInt32(info, lengthAt, name.Length * 2);
                Marshal.Copy(name, 0, IntPtr.Add(info, nameAt), name.Length);
                return SetFileInformationByHandle(file, RenameInfoEx, info, (uint)size) ? 0 : 5;
            } finally { Marshal.FreeHGlobal(info); }
        }
    }
    static int Main(string[] args) {
        try {
            if (args.Length == 3 && args[0] == "--replace") return Replace(args[1], args[2]);
            using (var self = Process.GetCurrentProcess()) {
                if (args.Length == 2 && (args[0] == "--inspect" || args[0] == "--stop")) {
                    using (var target = Process.GetProcessById(int.Parse(args[1]))) {
                        var handle = target.Handle;
                        if (target.Id == self.Id || target.MainModule.FileName != self.MainModule.FileName) return 2;
                        var start = new DateTimeOffset(target.StartTime).ToUnixTimeMilliseconds();
                        if (args[0] == "--stop") target.Kill();
                        Console.WriteLine(start);
                        return 0;
                    }
                }
                if (args.Length == 0 || !Path.IsPathRooted(args[0]) ||
                    !args[0].EndsWith(".exe", StringComparison.OrdinalIgnoreCase)) return 2;
                if (!ProcessTree.Bind(self)) return 3;
                using (var cli = Process.Start(new ProcessStartInfo(args[0], string.Join(" ", args.Skip(1).Select(Quote))) {
                    UseShellExecute = false, CreateNoWindow = true,
                    RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true
                })) {
                    Pipe(Console.OpenStandardInput(), cli.StandardInput.BaseStream);
                    var output = Pipe(cli.StandardOutput.BaseStream, Console.OpenStandardOutput());
                    var errors = Pipe(cli.StandardError.BaseStream, Console.OpenStandardError());
                    cli.WaitForExit();
                    output.Join(500);
                    errors.Join(500);
                    return cli.ExitCode;
                }
            }
        } catch { return 1; }
    }
}
