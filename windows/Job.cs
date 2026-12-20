using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Threading;
using System.Text.RegularExpressions;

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
    static int Main(string[] args) {
        try {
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
