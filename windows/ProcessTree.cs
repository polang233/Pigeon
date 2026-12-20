using System;
using System.Diagnostics;
using System.Runtime.InteropServices;

// 只有调用进程持有作业句柄，退出时关闭。维护操作在加入作业后才允许开始。
static class ProcessTree {
    [DllImport("kernel32.dll")] static extern IntPtr CreateJobObject(IntPtr attributes, string name);
    [DllImport("kernel32.dll")] static extern bool SetInformationJobObject(IntPtr job, int kind, IntPtr data, uint length);
    [DllImport("kernel32.dll")] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);

    public static bool Bind(Process subject) {
        var job = CreateJobObject(IntPtr.Zero, null);
        // x64 JOBOBJECT_EXTENDED_LIMIT_INFORMATION，LimitFlags 偏移 16。
        byte[] limits = new byte[144];
        limits[17] = 0x20; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000
        var buffer = Marshal.AllocHGlobal(limits.Length);
        try {
            Marshal.Copy(limits, 0, buffer, limits.Length);
            if (job == IntPtr.Zero || !SetInformationJobObject(job, 9, buffer, (uint)limits.Length)
                || !AssignProcessToJobObject(job, subject.Handle)) return false;
        } finally { Marshal.FreeHGlobal(buffer); }
        return true;
    }
}
