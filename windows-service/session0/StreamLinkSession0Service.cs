using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.ServiceProcess;
using System.Text;
using System.Threading;

namespace StreamLinkSession0
{
    /// <summary>
    /// Runs permanently in Windows Session 0 (LocalSystem SCM Service).
    /// Because Windows Session 0 isolates graphics/input from the user's display,
    /// this service monitors WTSGetActiveConsoleSessionId() and ensures the
    /// StreamLink desktop host (--background) and background service stay alive
    /// inside the active interactive console session 24x7.
    /// </summary>
    public class StreamLinkService : ServiceBase
    {
        [DllImport("kernel32.dll")]
        static extern uint WTSGetActiveConsoleSessionId();

        [DllImport("wtsapi32.dll", SetLastError = true)]
        static extern bool WTSQueryUserToken(uint sessionId, out IntPtr token);

        [DllImport("advapi32.dll", SetLastError = true)]
        static extern bool DuplicateTokenEx(
            IntPtr hExistingToken, uint dwDesiredAccess, IntPtr lpTokenAttributes,
            int impersonationLevel, int tokenType, out IntPtr phNewToken);

        [DllImport("userenv.dll", SetLastError = true)]
        static extern bool CreateEnvironmentBlock(out IntPtr lpEnvironment, IntPtr hToken, bool bInherit);

        [DllImport("userenv.dll", SetLastError = true)]
        static extern bool DestroyEnvironmentBlock(IntPtr lpEnvironment);

        [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        static extern bool CreateProcessAsUser(
            IntPtr hToken, string lpApplicationName, string lpCommandLine,
            IntPtr lpProcessAttributes, IntPtr lpThreadAttributes, bool bInheritHandles,
            uint dwCreationFlags, IntPtr lpEnvironment, string lpCurrentDirectory,
            ref STARTUPINFO lpStartupInfo, out PROCESS_INFORMATION lpProcessInformation);

        [DllImport("kernel32.dll", SetLastError = true)]
        static extern bool CloseHandle(IntPtr hObject);

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        struct STARTUPINFO
        {
            public int cb;
            public string lpReserved;
            public string lpDesktop;
            public string lpTitle;
            public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
            public short wShowWindow, cbReserved2;
            public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
        }

        [StructLayout(LayoutKind.Sequential)]
        struct PROCESS_INFORMATION
        {
            public IntPtr hProcess, hThread;
            public int dwProcessId, dwThreadId;
        }

        const uint MAXIMUM_ALLOWED = 0x02000000;
        const int SecurityIdentification = 1;
        const int TokenPrimary = 1;
        const uint CREATE_UNICODE_ENVIRONMENT = 0x00000400;
        const uint CREATE_NO_WINDOW = 0x08000000;
        const int STARTF_USESHOWWINDOW = 0x00000001;
        const short SW_HIDE = 0;

        private Thread _worker;
        private volatile bool _running;
        private readonly string _baseDir;
        private readonly string _logPath;

        public StreamLinkService()
        {
            ServiceName = "StreamLinkService";
            CanStop = true;
            CanShutdown = true;
            _baseDir = AppDomain.CurrentDomain.BaseDirectory;
            _logPath = Path.Combine(_baseDir, "session0-service.log");
        }

        private void Log(string msg)
        {
            try
            {
                string line = DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + " | " + msg + Environment.NewLine;
                File.AppendAllText(_logPath, line);
            }
            catch { }
        }

        protected override void OnStart(string[] args)
        {
            _running = true;
            Log("StreamLink Session 0 Service started (SessionId=" + Process.GetCurrentProcess().SessionId + ")");
            _worker = new Thread(WatchLoop) { IsBackground = true };
            _worker.Start();
        }

        protected override void OnStop()
        {
            _running = false;
            Log("StreamLink Session 0 Service stopping");
            try { if (_worker != null) _worker.Join(2000); } catch { }
        }

        private class TargetSpec
        {
            public string ProcessName;
            public string ExePath;
            public string Args;
        }

        private List<TargetSpec> LoadTargets()
        {
            var list = new List<TargetSpec>();
            string cfgFile = Path.Combine(_baseDir, "session0-targets.txt");
            if (File.Exists(cfgFile))
            {
                foreach (string raw in File.ReadAllLines(cfgFile))
                {
                    string line = raw.Trim();
                    if (line.Length == 0 || line.StartsWith("#")) continue;
                    string[] parts = line.Split('|');
                    if (parts.Length >= 2 && File.Exists(parts[1].Trim()))
                    {
                        list.Add(new TargetSpec
                        {
                            ProcessName = parts[0].Trim(),
                            ExePath = parts[1].Trim(),
                            Args = parts.Length >= 3 ? parts[2].Trim() : ""
                        });
                    }
                }
            }
            if (list.Count == 0)
            {
                string[] fallbackPaths = new[]
                {
                    @"C:\ProgramData\StreamLink\Service\StreamLink Background Service.exe",
                    @"C:\Program Files\StreamLink Background Service\StreamLink Background Service.exe"
                };
                foreach (string p in fallbackPaths)
                {
                    if (File.Exists(p))
                    {
                        list.Add(new TargetSpec { ProcessName = "StreamLink Background Service", ExePath = p, Args = "--service" });
                        break;
                    }
                }
            }
            return list;
        }

        private bool IsProcessRunningInSession(string procName, int sessionId)
        {
            try
            {
                foreach (var p in Process.GetProcessesByName(procName))
                {
                    try { if (p.SessionId == sessionId) return true; }
                    catch { }
                    finally { p.Dispose(); }
                }
            }
            catch { }
            return false;
        }

        private void LaunchInSession(uint sessionId, string exePath, string args)
        {
            IntPtr userToken = IntPtr.Zero;
            IntPtr primaryToken = IntPtr.Zero;
            IntPtr envBlock = IntPtr.Zero;
            try
            {
                if (!WTSQueryUserToken(sessionId, out userToken))
                {
                    Log("WTSQueryUserToken failed err=" + Marshal.GetLastWin32Error());
                    return;
                }
                if (!DuplicateTokenEx(userToken, MAXIMUM_ALLOWED, IntPtr.Zero, SecurityIdentification, TokenPrimary, out primaryToken))
                {
                    Log("DuplicateTokenEx failed err=" + Marshal.GetLastWin32Error());
                    return;
                }
                CreateEnvironmentBlock(out envBlock, primaryToken, false);

                STARTUPINFO si = new STARTUPINFO();
                si.cb = Marshal.SizeOf(si);
                si.lpDesktop = @"winsta0\default";
                si.dwFlags = STARTF_USESHOWWINDOW;
                si.wShowWindow = SW_HIDE;

                PROCESS_INFORMATION pi;
                string cmdLine = string.IsNullOrEmpty(args)
                    ? ("\"" + exePath + "\"")
                    : ("\"" + exePath + "\" " + args);

                uint flags = CREATE_UNICODE_ENVIRONMENT | CREATE_NO_WINDOW;
                bool ok = CreateProcessAsUser(
                    primaryToken, exePath, cmdLine,
                    IntPtr.Zero, IntPtr.Zero, false, flags,
                    envBlock, Path.GetDirectoryName(exePath),
                    ref si, out pi);

                if (ok)
                {
                    Log("Launched PID=" + pi.dwProcessId + " in Session " + sessionId + ": " + cmdLine);
                    CloseHandle(pi.hProcess);
                    CloseHandle(pi.hThread);
                }
                else
                {
                    Log("CreateProcessAsUser failed err=" + Marshal.GetLastWin32Error() + " cmd=" + cmdLine);
                }
            }
            catch (Exception ex)
            {
                Log("LaunchInSession error: " + ex.Message);
            }
            finally
            {
                if (envBlock != IntPtr.Zero) DestroyEnvironmentBlock(envBlock);
                if (primaryToken != IntPtr.Zero) CloseHandle(primaryToken);
                if (userToken != IntPtr.Zero) CloseHandle(userToken);
            }
        }

        private void WatchLoop()
        {
            while (_running)
            {
                try
                {
                    uint activeSid = WTSGetActiveConsoleSessionId();
                    if (activeSid != 0xFFFFFFFF)
                    {
                        var targets = LoadTargets();
                        foreach (var t in targets)
                        {
                            if (!IsProcessRunningInSession(t.ProcessName, (int)activeSid))
                            {
                                LaunchInSession(activeSid, t.ExePath, t.Args);
                            }
                        }
                    }
                }
                catch (Exception ex)
                {
                    Log("WatchLoop error: " + ex.Message);
                }

                for (int i = 0; i < 50 && _running; i++) Thread.Sleep(100);
            }
        }

        static void Main(string[] args)
        {
            if (Environment.UserInteractive)
            {
                Console.WriteLine("StreamLinkSession0Service is a Windows SCM Service (Session 0).");
                Console.WriteLine("Install via releases\\Install-Session0-Service.bat (Run as Administrator).");
                return;
            }
            ServiceBase.Run(new StreamLinkService());
        }
    }
}
