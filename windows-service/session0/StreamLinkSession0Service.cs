using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.ServiceProcess;
using System.Text;
using System.Threading;
using System.Windows.Forms;

namespace StreamLinkSession0
{
    /// <summary>
    /// Runs permanently in Windows Session 0 (LocalSystem SCM Service).
    /// 1) Monitors WTSGetActiveConsoleSessionId() and keeps StreamLink Host & Background Service alive 24x7.
    /// 2) Spawns a persistent LocalSystem --input-helper inside the active console session on winsta0\default
    ///    listening on \\.\pipe\StreamLinkInputBridge so mouse/keyboard/typing works at SYSTEM integrity
    ///    inside Admin PowerShell, Admin CMD, Task Manager, Regedit, Installers, etc. with ZERO UIPI freeze!
    /// 3) Detects UAC Secure Desktop (consent.exe) and exposes \\.\pipe\StreamLinkUacBridge so the remote
    ///    admin can view the UAC prompt fullscreen and Allow (Alt+Y) / Deny (Alt+N) / click Yes or No.
    /// </summary>
    public class StreamLinkService : ServiceBase
    {
        [DllImport("kernel32.dll")]
        static extern uint WTSGetActiveConsoleSessionId();

        [DllImport("wtsapi32.dll", SetLastError = true)]
        static extern bool WTSQueryUserToken(uint sessionId, out IntPtr token);

        [DllImport("advapi32.dll", SetLastError = true)]
        static extern bool OpenProcessToken(IntPtr processHandle, uint desiredAccess, out IntPtr tokenHandle);

        [DllImport("advapi32.dll", SetLastError = true)]
        static extern bool DuplicateTokenEx(
            IntPtr hExistingToken, uint dwDesiredAccess, IntPtr lpTokenAttributes,
            int impersonationLevel, int tokenType, out IntPtr phNewToken);

        [DllImport("advapi32.dll", SetLastError = true)]
        static extern bool SetTokenInformation(IntPtr tokenHandle, int tokenInformationClass, ref uint tokenInformation, int tokenInformationLength);

        [DllImport("advapi32.dll", SetLastError = true)]
        static extern bool GetTokenInformation(
            IntPtr tokenHandle, int tokenInformationClass,
            IntPtr tokenInformation, int tokenInformationLength, out int returnLength);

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

        [DllImport("kernel32.dll", SetLastError = true)]
        static extern uint WaitForSingleObject(IntPtr hHandle, uint dwMilliseconds);

        [DllImport("user32.dll")]
        static extern bool SetProcessDPIAware();

        [DllImport("user32.dll")]
        static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);

        [DllImport("user32.dll")]
        static extern uint MapVirtualKey(uint uCode, uint uMapType);

        [DllImport("user32.dll")]
        static extern bool SetCursorPos(int X, int Y);

        [DllImport("user32.dll")]
        static extern bool GetCursorPos(out POINT lpPoint);

        [DllImport("user32.dll")]
        static extern int GetSystemMetrics(int nIndex);

        [DllImport("user32.dll")]
        static extern void mouse_event(uint dwFlags, uint dx, uint dy, int dwData, int dwExtraInfo);

        [DllImport("user32.dll")]
        static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

        [DllImport("user32.dll")]
        static extern bool SystemParametersInfo(uint uiAction, uint uiParam, IntPtr pvParam, uint fWinIni);

        [StructLayout(LayoutKind.Sequential)]
        struct POINT { public int X; public int Y; }

        [StructLayout(LayoutKind.Sequential)]
        struct MOUSEINPUT
        {
            public int dx, dy;
            public uint mouseData, dwFlags, time;
            public IntPtr dwExtraInfo;
        }

        [StructLayout(LayoutKind.Sequential)]
        struct KEYBDINPUT
        {
            public ushort wVk, wScan;
            public uint dwFlags, time;
            public IntPtr dwExtraInfo;
        }

        [StructLayout(LayoutKind.Explicit)]
        struct INPUTUNION
        {
            [FieldOffset(0)] public MOUSEINPUT mi;
            [FieldOffset(0)] public KEYBDINPUT ki;
        }

        [StructLayout(LayoutKind.Sequential)]
        struct INPUT
        {
            public uint type;
            public INPUTUNION U;
        }

        [StructLayout(LayoutKind.Sequential)]
        struct TOKEN_LINKED_TOKEN { public IntPtr LinkedToken; }

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        struct STARTUPINFO
        {
            public int cb;
            public string lpReserved, lpDesktop, lpTitle;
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
        const int SecurityImpersonation = 2;
        const int TokenPrimary = 1;
        const int TokenSessionId = 12;
        const int TokenElevationType = 18;
        const int TokenLinkedToken = 19;
        const int TokenElevationTypeLimited = 3;
        const uint CREATE_UNICODE_ENVIRONMENT = 0x00000400;
        const uint CREATE_NO_WINDOW = 0x08000000;
        const int STARTF_USESHOWWINDOW = 0x00000001;
        const short SW_HIDE = 0;
        const uint TOKEN_ALL_ACCESS = 0xF01FF;

        const string UAC_PIPE_NAME = "StreamLinkUacBridge";
        const string INPUT_PIPE_NAME = "StreamLinkInputBridge";
        const string SERVICE_DATA_DIR = @"C:\ProgramData\StreamLink\Service";
        const string UAC_FRAME_PATH = @"C:\ProgramData\StreamLink\Service\uac-frame.jpg";
        const string UAC_STATE_PATH = @"C:\ProgramData\StreamLink\Service\uac-state.json";

        private Thread _worker;
        private Thread _uacPipeThread;
        private volatile bool _running;
        private readonly string _baseDir;
        private readonly string _logPath;
        private readonly string _selfExe;
        private string _lastDesktop = "";
        private int _inputHelperPid = 0;
        private uint _inputHelperSid = 0xFFFFFFFF;

        public StreamLinkService()
        {
            ServiceName = "StreamLinkService";
            CanStop = true;
            CanShutdown = true;
            _baseDir = AppDomain.CurrentDomain.BaseDirectory;
            _logPath = Path.Combine(_baseDir, "session0-service.log");
            _selfExe = Process.GetCurrentProcess().MainModule.FileName;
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
            try { Directory.CreateDirectory(SERVICE_DATA_DIR); } catch { }
            Log("StreamLink Session 0 Service started (SessionId=" + Process.GetCurrentProcess().SessionId + ")");
            _worker = new Thread(WatchLoop) { IsBackground = true };
            _worker.Start();
            _uacPipeThread = new Thread(UacPipeServerLoop) { IsBackground = true };
            _uacPipeThread.Start();
        }

        protected override void OnStop()
        {
            _running = false;
            Log("StreamLink Session 0 Service stopping");
            StopInputHelper();
            try { if (_worker != null) _worker.Join(1200); } catch { }
        }

        private static PipeSecurity BuildPipeSecurity()
        {
            var ps = new PipeSecurity();
            ps.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null), PipeAccessRights.FullControl, AccessControlType.Allow));
            ps.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null), PipeAccessRights.FullControl, AccessControlType.Allow));
            ps.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.AuthenticatedUserSid, null), PipeAccessRights.ReadWrite, AccessControlType.Allow));
            return ps;
        }

        private bool IsUacActiveInSession(uint sessionId)
        {
            if (sessionId == 0xFFFFFFFF) return false;
            try
            {
                foreach (var p in Process.GetProcessesByName("consent"))
                {
                    try { if (p.SessionId == (int)sessionId) return true; }
                    catch { }
                    finally { p.Dispose(); }
                }
            }
            catch { }
            return false;
        }

        private void WriteUacState(bool uacActive, string desktopName)
        {
            try
            {
                string json = "{\"active\":" + (uacActive ? "true" : "false")
                    + ",\"desktop\":\"" + (desktopName ?? "").Replace("\"", "") + "\""
                    + ",\"bridgeAvailable\":true"
                    + ",\"inputBridge\":true"
                    + ",\"ts\":" + DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + "}";
                File.WriteAllText(UAC_STATE_PATH, json);
            }
            catch { }
        }

        private bool RunSystemHelperOnDesktop(uint sessionId, string desktopPath, string helperArgs, uint waitMs, out int spawnedPid)
        {
            spawnedPid = 0;
            IntPtr selfToken = IntPtr.Zero;
            IntPtr primaryToken = IntPtr.Zero;
            try
            {
                if (!OpenProcessToken(Process.GetCurrentProcess().Handle, TOKEN_ALL_ACCESS, out selfToken))
                {
                    Log("OpenProcessToken failed err=" + Marshal.GetLastWin32Error());
                    return false;
                }
                if (!DuplicateTokenEx(selfToken, MAXIMUM_ALLOWED, IntPtr.Zero, SecurityImpersonation, TokenPrimary, out primaryToken))
                {
                    Log("DuplicateTokenEx(SYSTEM) failed err=" + Marshal.GetLastWin32Error());
                    return false;
                }
                if (!SetTokenInformation(primaryToken, TokenSessionId, ref sessionId, Marshal.SizeOf(typeof(uint))))
                {
                    Log("SetTokenInformation(SessionId) failed err=" + Marshal.GetLastWin32Error());
                    return false;
                }

                STARTUPINFO si = new STARTUPINFO();
                si.cb = Marshal.SizeOf(si);
                si.lpDesktop = desktopPath;
                si.dwFlags = STARTF_USESHOWWINDOW;
                si.wShowWindow = SW_HIDE;

                PROCESS_INFORMATION pi;
                string cmdLine = "\"" + _selfExe + "\" " + helperArgs;
                bool ok = CreateProcessAsUser(
                    primaryToken, _selfExe, cmdLine,
                    IntPtr.Zero, IntPtr.Zero, false, CREATE_NO_WINDOW,
                    IntPtr.Zero, _baseDir, ref si, out pi);

                if (!ok)
                {
                    Log("Helper spawn failed on " + desktopPath + " err=" + Marshal.GetLastWin32Error() + " args=" + helperArgs);
                    return false;
                }
                spawnedPid = pi.dwProcessId;
                if (waitMs > 0) WaitForSingleObject(pi.hProcess, waitMs);
                CloseHandle(pi.hProcess);
                CloseHandle(pi.hThread);
                return true;
            }
            catch (Exception ex)
            {
                Log("RunSystemHelperOnDesktop error (" + desktopPath + "): " + ex.Message);
                return false;
            }
            finally
            {
                if (primaryToken != IntPtr.Zero) CloseHandle(primaryToken);
                if (selfToken != IntPtr.Zero) CloseHandle(selfToken);
            }
        }

        private bool RunSystemHelperOnWinlogon(uint sessionId, string helperArgs, uint waitMs)
        {
            int pid;
            bool ok = RunSystemHelperOnDesktop(sessionId, @"winsta0\Winlogon", helperArgs, waitMs, out pid);
            if (!ok) ok = RunSystemHelperOnDesktop(sessionId, @"winsta0\Default", helperArgs, waitMs, out pid);
            return ok;
        }

        private void StopInputHelper()
        {
            if (_inputHelperPid > 0)
            {
                try
                {
                    var p = Process.GetProcessById(_inputHelperPid);
                    if (!p.HasExited) p.Kill();
                }
                catch { }
                _inputHelperPid = 0;
                _inputHelperSid = 0xFFFFFFFF;
            }
        }

        private void EnsureInputHelper(uint activeSid)
        {
            if (activeSid == 0xFFFFFFFF) return;
            bool alive = false;
            if (_inputHelperPid > 0 && _inputHelperSid == activeSid)
            {
                try
                {
                    var p = Process.GetProcessById(_inputHelperPid);
                    alive = !p.HasExited;
                }
                catch { alive = false; }
            }
            if (alive) return;

            StopInputHelper();
            int pid;
            if (RunSystemHelperOnDesktop(activeSid, @"winsta0\default", "--input-helper", 0, out pid) && pid > 0)
            {
                _inputHelperPid = pid;
                _inputHelperSid = activeSid;
                Log("Started SYSTEM input helper PID=" + pid + " in Session " + activeSid);
            }
        }

        private void UacPipeServerLoop()
        {
            while (_running)
            {
                NamedPipeServerStream server = null;
                try
                {
                    server = new NamedPipeServerStream(
                        UAC_PIPE_NAME, PipeDirection.InOut, 4,
                        PipeTransmissionMode.Byte, PipeOptions.None, 1024, 1024, BuildPipeSecurity());

                    server.WaitForConnection();
                    using (var sr = new StreamReader(server, Encoding.UTF8, false, 1024, true))
                    using (var sw = new StreamWriter(server, Encoding.UTF8, 1024, true))
                    {
                        string cmd = (sr.ReadLine() ?? "").Trim().ToUpperInvariant();
                        uint sid = WTSGetActiveConsoleSessionId();
                        bool isUac = IsUacActiveInSession(sid);
                        string desk = isUac ? "Winlogon" : "Default";

                        if (cmd == "STATUS")
                        {
                            sw.WriteLine("OK|" + (isUac ? "1" : "0") + "|" + desk);
                        }
                        else if (!isUac || sid == 0xFFFFFFFF)
                        {
                            sw.WriteLine("NO_UAC|" + desk);
                        }
                        else if (cmd == "CAPTURE")
                        {
                            if (File.Exists(UAC_FRAME_PATH)) { try { File.Delete(UAC_FRAME_PATH); } catch { } }
                            bool ok = RunSystemHelperOnWinlogon(sid, "--uac-helper capture", 4500);
                            if (!ok || !File.Exists(UAC_FRAME_PATH))
                            {
                                int dpid;
                                ok = RunSystemHelperOnDesktop(sid, @"winsta0\Default", "--uac-helper capture", 4500, out dpid);
                            }
                            sw.WriteLine(ok && File.Exists(UAC_FRAME_PATH) ? "OK|" + UAC_FRAME_PATH : "ERR|CAPTURE_FAILED");
                        }
                        else if (cmd == "ALLOW")
                        {
                            bool ok = RunSystemHelperOnWinlogon(sid, "--uac-helper yes", 3000);
                            Log("UAC ALLOW result=" + ok + " sid=" + sid);
                            sw.WriteLine(ok ? "OK|ALLOW_SENT" : "ERR|ALLOW_FAILED");
                        }
                        else if (cmd == "DENY")
                        {
                            bool ok = RunSystemHelperOnWinlogon(sid, "--uac-helper no", 3000);
                            Log("UAC DENY result=" + ok + " sid=" + sid);
                            sw.WriteLine(ok ? "OK|DENY_SENT" : "ERR|DENY_FAILED");
                        }
                        else if (cmd.StartsWith("CLICK|"))
                        {
                            string[] seg = cmd.Split('|');
                            double px, py;
                            if (seg.Length == 3 &&
                                double.TryParse(seg[1], NumberStyles.Float, CultureInfo.InvariantCulture, out px) &&
                                double.TryParse(seg[2], NumberStyles.Float, CultureInfo.InvariantCulture, out py))
                            {
                                string args = string.Format(CultureInfo.InvariantCulture, "--uac-helper click {0:F4} {1:F4}", px, py);
                                bool ok = RunSystemHelperOnWinlogon(sid, args, 3000);
                                sw.WriteLine(ok ? "OK|CLICK_SENT" : "ERR|CLICK_FAILED");
                            }
                            else sw.WriteLine("ERR|BAD_CLICK");
                        }
                        else sw.WriteLine("ERR|UNKNOWN_CMD");
                        sw.Flush();
                    }
                }
                catch (Exception ex)
                {
                    if (_running) Log("UacPipeServer error: " + ex.Message);
                    Thread.Sleep(200);
                }
                finally
                {
                    if (server != null) { try { server.Dispose(); } catch { } }
                }
            }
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
            return list;
        }

        private bool IsProcessRunningInSession(TargetSpec spec, int sessionId)
        {
            string[] names = new[] { spec.ProcessName, Path.GetFileNameWithoutExtension(spec.ExePath) };
            foreach (string name in names)
            {
                if (string.IsNullOrEmpty(name)) continue;
                try
                {
                    foreach (var p in Process.GetProcessesByName(name))
                    {
                        try { if (p.SessionId == sessionId) return true; }
                        catch { }
                        finally { p.Dispose(); }
                    }
                }
                catch { }
            }
            return false;
        }

        private IntPtr GetElevatedPrimaryTokenIfAvailable(IntPtr userToken, out bool isElevated)
        {
            isElevated = false;
            IntPtr elevBuf = Marshal.AllocHGlobal(sizeof(int));
            IntPtr linkedBuf = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(TOKEN_LINKED_TOKEN)));
            IntPtr linkedHandle = IntPtr.Zero;
            IntPtr primaryToken = IntPtr.Zero;
            try
            {
                int retLen;
                if (GetTokenInformation(userToken, TokenElevationType, elevBuf, sizeof(int), out retLen))
                {
                    int elevType = Marshal.ReadInt32(elevBuf);
                    if (elevType == TokenElevationTypeLimited)
                    {
                        if (GetTokenInformation(userToken, TokenLinkedToken, linkedBuf, Marshal.SizeOf(typeof(TOKEN_LINKED_TOKEN)), out retLen))
                        {
                            TOKEN_LINKED_TOKEN lt = (TOKEN_LINKED_TOKEN)Marshal.PtrToStructure(linkedBuf, typeof(TOKEN_LINKED_TOKEN));
                            linkedHandle = lt.LinkedToken;
                            if (linkedHandle != IntPtr.Zero &&
                                DuplicateTokenEx(linkedHandle, MAXIMUM_ALLOWED, IntPtr.Zero, SecurityImpersonation, TokenPrimary, out primaryToken))
                            {
                                isElevated = true;
                                return primaryToken;
                            }
                        }
                    }
                    else if (elevType == 2) isElevated = true;
                }
            }
            catch (Exception ex) { Log("GetElevatedPrimaryToken error: " + ex.Message); }
            finally
            {
                Marshal.FreeHGlobal(elevBuf);
                Marshal.FreeHGlobal(linkedBuf);
                if (linkedHandle != IntPtr.Zero) CloseHandle(linkedHandle);
            }
            if (DuplicateTokenEx(userToken, MAXIMUM_ALLOWED, IntPtr.Zero, SecurityIdentification, TokenPrimary, out primaryToken))
                return primaryToken;
            return IntPtr.Zero;
        }

        private void LaunchInSession(uint sessionId, string exePath, string args)
        {
            IntPtr userToken = IntPtr.Zero;
            IntPtr primaryToken = IntPtr.Zero;
            IntPtr envBlock = IntPtr.Zero;
            try
            {
                if (!WTSQueryUserToken(sessionId, out userToken)) return;
                bool isElevated;
                primaryToken = GetElevatedPrimaryTokenIfAvailable(userToken, out isElevated);
                if (primaryToken == IntPtr.Zero) return;
                CreateEnvironmentBlock(out envBlock, primaryToken, false);

                STARTUPINFO si = new STARTUPINFO();
                si.cb = Marshal.SizeOf(si);
                si.lpDesktop = @"winsta0\default";
                si.dwFlags = STARTF_USESHOWWINDOW;
                si.wShowWindow = SW_HIDE;

                PROCESS_INFORMATION pi;
                string cmdLine = string.IsNullOrEmpty(args) ? ("\"" + exePath + "\"") : ("\"" + exePath + "\" " + args);
                bool ok = CreateProcessAsUser(
                    primaryToken, exePath, cmdLine,
                    IntPtr.Zero, IntPtr.Zero, false, CREATE_UNICODE_ENVIRONMENT | CREATE_NO_WINDOW,
                    envBlock, Path.GetDirectoryName(exePath), ref si, out pi);

                if (ok)
                {
                    Log("Launched PID=" + pi.dwProcessId + " in Session " + sessionId + " (elevated=" + isElevated + "): " + cmdLine);
                    CloseHandle(pi.hProcess);
                    CloseHandle(pi.hThread);
                }
                else
                {
                    Log("CreateProcessAsUser failed err=" + Marshal.GetLastWin32Error() + " cmd=" + cmdLine);
                }
            }
            catch (Exception ex) { Log("LaunchInSession error: " + ex.Message); }
            finally
            {
                if (envBlock != IntPtr.Zero) DestroyEnvironmentBlock(envBlock);
                if (primaryToken != IntPtr.Zero) CloseHandle(primaryToken);
                if (userToken != IntPtr.Zero) CloseHandle(userToken);
            }
        }

        private void WatchLoop()
        {
            int tick = 0;
            while (_running)
            {
                try
                {
                    uint activeSid = WTSGetActiveConsoleSessionId();
                    bool uacActive = IsUacActiveInSession(activeSid);
                    string desk = uacActive ? "Winlogon" : "Default";
                    if (desk != _lastDesktop || (tick % 6 == 0))
                    {
                        if (desk != _lastDesktop) Log("Desktop state changed: " + _lastDesktop + " -> " + desk + " (sid=" + activeSid + ")");
                        _lastDesktop = desk;
                        WriteUacState(uacActive, desk);
                    }

                    if (activeSid != 0xFFFFFFFF)
                    {
                        // Keep persistent SYSTEM input helper alive inside active session (works for ALL Admin windows!)
                        if (tick % 4 == 0) EnsureInputHelper(activeSid);

                        // Fast boot launch check (every 2s)
                        if (tick % 4 == 0)
                        {
                            var targets = LoadTargets();
                            foreach (var t in targets)
                            {
                                if (!IsProcessRunningInSession(t, (int)activeSid))
                                {
                                    LaunchInSession(activeSid, t.ExePath, t.Args);
                                }
                            }
                        }
                    }
                }
                catch (Exception ex) { Log("WatchLoop error: " + ex.Message); }

                tick++;
                for (int i = 0; i < 5 && _running; i++) Thread.Sleep(100);
            }
        }

        // ---- Persistent SYSTEM-integrity Input Helper (runs inside active console session winsta0\default) ----
        static int _hDispX = 0, _hDispY = 0, _hDispW = 0, _hDispH = 0;
        static readonly CultureInfo _inv = CultureInfo.InvariantCulture;

        static void SendMoveAbs(int x, int y)
        {
            SetCursorPos(x, y);
            int vx = GetSystemMetrics(76);
            int vy = GetSystemMetrics(77);
            int vw = Math.Max(1, GetSystemMetrics(78));
            int vh = Math.Max(1, GetSystemMetrics(79));
            int normX = (int)Math.Round(((double)(x - vx) * 65535.0) / Math.Max(1, vw - 1));
            int normY = (int)Math.Round(((double)(y - vy) * 65535.0) / Math.Max(1, vh - 1));
            INPUT[] inputs = new INPUT[1];
            inputs[0].type = 0;
            inputs[0].U.mi.dx = Math.Max(0, Math.Min(65535, normX));
            inputs[0].U.mi.dy = Math.Max(0, Math.Min(65535, normY));
            inputs[0].U.mi.dwFlags = 0x0001 | 0x8000 | 0x4000; // MOVE | ABSOLUTE | VIRTUALDESK
            SendInput(1, inputs, Marshal.SizeOf(typeof(INPUT)));
        }

        static void SendMouseBtn(uint flag)
        {
            INPUT[] inputs = new INPUT[1];
            inputs[0].type = 0;
            inputs[0].U.mi.dwFlags = flag;
            if (SendInput(1, inputs, Marshal.SizeOf(typeof(INPUT))) == 0)
                mouse_event(flag, 0, 0, 0, 0);
        }

        static void SendKeyVk(ushort vk, bool up, bool ext)
        {
            ushort scan = (ushort)MapVirtualKey(vk, 0);
            INPUT[] inputs = new INPUT[1];
            inputs[0].type = 1;
            inputs[0].U.ki.wVk = vk;
            inputs[0].U.ki.wScan = scan;
            inputs[0].U.ki.dwFlags = (up ? 0x0002u : 0x0000u) | (ext ? 0x0001u : 0x0000u);
            if (SendInput(1, inputs, Marshal.SizeOf(typeof(INPUT))) == 0)
                keybd_event((byte)vk, (byte)scan, inputs[0].U.ki.dwFlags, UIntPtr.Zero);
        }

        static void SendUnicode(string s)
        {
            if (string.IsNullOrEmpty(s)) return;
            foreach (char c in s)
            {
                if (c == '\r') continue;
                if (c == '\n') { SendKeyVk(0x0D, false, false); SendKeyVk(0x0D, true, false); continue; }
                INPUT[] inputs = new INPUT[2];
                inputs[0].type = 1; inputs[0].U.ki.wScan = (ushort)c; inputs[0].U.ki.dwFlags = 0x0004;
                inputs[1].type = 1; inputs[1].U.ki.wScan = (ushort)c; inputs[1].U.ki.dwFlags = 0x0006;
                SendInput(2, inputs, Marshal.SizeOf(typeof(INPUT)));
            }
        }

        static void WakeCursor()
        {
            SystemParametersInfo(0x0057, 0, IntPtr.Zero, 0); // SPI_SETCURSORS
            INPUT[] inputs = new INPUT[1];
            inputs[0].type = 0;
            inputs[0].U.mi.dwFlags = 0x0001; // relative move (0,0) wakes Windows cursor overlay
            SendInput(1, inputs, Marshal.SizeOf(typeof(INPUT)));
        }

        static void HandleInputLine(string line, StreamWriter reply)
        {
            if (string.IsNullOrEmpty(line)) return;
            string[] parts = line.Split(';');
            string cmd = parts[0];

            if (cmd == "ping") { reply.WriteLine("PONG"); reply.Flush(); return; }
            if (cmd == "bounds")
            {
                if (parts.Length >= 5 && parts[3] != "" && parts[4] != "")
                {
                    int.TryParse(parts[1], out _hDispX);
                    int.TryParse(parts[2], out _hDispY);
                    int.TryParse(parts[3], out _hDispW);
                    int.TryParse(parts[4], out _hDispH);
                }
                else { _hDispX = _hDispY = _hDispW = _hDispH = 0; }
                return;
            }
            if (cmd == "showcursor") { WakeCursor(); return; }
            if (cmd == "getpos")
            {
                POINT pt;
                if (GetCursorPos(out pt))
                {
                    int w = _hDispW > 0 ? _hDispW : Math.Max(1, GetSystemMetrics(0));
                    int h = _hDispH > 0 ? _hDispH : Math.Max(1, GetSystemMetrics(1));
                    double px = Math.Max(0.0, Math.Min(1.0, (pt.X - _hDispX) / (double)Math.Max(1, w - 1)));
                    double py = Math.Max(0.0, Math.Min(1.0, (pt.Y - _hDispY) / (double)Math.Max(1, h - 1)));
                    reply.WriteLine("POS;" + px.ToString("F4", _inv) + ";" + py.ToString("F4", _inv));
                    reply.Flush();
                }
                return;
            }
            if (cmd == "txt" && parts.Length >= 2)
            {
                try
                {
                    string text = Encoding.UTF8.GetString(Convert.FromBase64String(parts[1]));
                    SendUnicode(text);
                }
                catch { }
                return;
            }
            if (cmd == "kd" && parts.Length >= 2)
            {
                int vk;
                if (int.TryParse(parts[1], out vk)) SendKeyVk((ushort)vk, false, parts.Length > 2 && parts[2] == "1");
                return;
            }
            if (cmd == "ku" && parts.Length >= 2)
            {
                int vk;
                if (int.TryParse(parts[1], out vk)) SendKeyVk((ushort)vk, true, parts.Length > 2 && parts[2] == "1");
                return;
            }
            if (cmd == "scroll" && parts.Length >= 2)
            {
                int amt;
                if (int.TryParse(parts[1], out amt) && amt != 0) mouse_event(0x0800, 0, 0, amt, 0);
                if (parts.Length > 2 && int.TryParse(parts[2], out amt) && amt != 0) mouse_event(0x01000, 0, 0, amt, 0);
                return;
            }
            if (cmd == "rel" && parts.Length >= 3)
            {
                int dx, dy;
                int.TryParse(parts[1], out dx);
                int.TryParse(parts[2], out dy);
                bool raw = parts.Length > 3 && parts[3] == "1";
                if (raw) mouse_event(0x0001, (uint)dx, (uint)dy, 0, 0);
                else
                {
                    POINT pt;
                    if (GetCursorPos(out pt))
                    {
                        int w = _hDispW > 0 ? _hDispW : GetSystemMetrics(0);
                        int h = _hDispH > 0 ? _hDispH : GetSystemMetrics(1);
                        int nx = Math.Max(_hDispX, Math.Min(_hDispX + w - 1, pt.X + dx));
                        int ny = Math.Max(_hDispY, Math.Min(_hDispY + h - 1, pt.Y + dy));
                        SendMoveAbs(nx, ny);
                    }
                }
                return;
            }
            if (parts.Length >= 3 && parts[1] != "" && parts[2] != "")
            {
                double fx, fy;
                if (double.TryParse(parts[1], NumberStyles.Float, _inv, out fx) &&
                    double.TryParse(parts[2], NumberStyles.Float, _inv, out fy))
                {
                    int w = _hDispW > 0 ? _hDispW : Math.Max(1, GetSystemMetrics(0));
                    int h = _hDispH > 0 ? _hDispH : Math.Max(1, GetSystemMetrics(1));
                    fx = Math.Max(0.0, Math.Min(1.0, fx));
                    fy = Math.Max(0.0, Math.Min(1.0, fy));
                    int tx = _hDispX + (int)Math.Round(Math.Max(0, w - 1) * fx);
                    int ty = _hDispY + (int)Math.Round(Math.Max(0, h - 1) * fy);
                    SendMoveAbs(tx, ty);
                }
            }

            string btn = parts.Length > 3 ? parts[3] : "left";
            if (cmd == "click")
            {
                uint dn = btn == "right" ? 0x0008u : (btn == "middle" ? 0x0020u : 0x0002u);
                uint up = btn == "right" ? 0x0010u : (btn == "middle" ? 0x0040u : 0x0004u);
                SendMouseBtn(dn); Thread.Sleep(15); SendMouseBtn(up);
            }
            else if (cmd == "dblclick")
            {
                SendMouseBtn(0x0002); Thread.Sleep(12); SendMouseBtn(0x0004);
                Thread.Sleep(35);
                SendMouseBtn(0x0002); Thread.Sleep(12); SendMouseBtn(0x0004);
            }
            else if (cmd == "down")
            {
                uint dn = btn == "right" ? 0x0008u : (btn == "middle" ? 0x0020u : 0x0002u);
                SendMouseBtn(dn);
            }
            else if (cmd == "up")
            {
                uint up = btn == "right" ? 0x0010u : (btn == "middle" ? 0x0040u : 0x0004u);
                SendMouseBtn(up);
            }
        }

        static void RunInputHelperServer()
        {
            SetProcessDPIAware();
            while (true)
            {
                NamedPipeServerStream server = null;
                try
                {
                    server = new NamedPipeServerStream(
                        INPUT_PIPE_NAME, PipeDirection.InOut, 4,
                        PipeTransmissionMode.Byte, PipeOptions.Asynchronous, 16384, 4096, BuildPipeSecurity());
                    server.WaitForConnection();
                    var clientPipe = server;
                    server = null;
                    ThreadPool.QueueUserWorkItem(_ =>
                    {
                        try
                        {
                            using (clientPipe)
                            using (var sr = new StreamReader(clientPipe, Encoding.UTF8, false, 4096, true))
                            using (var sw = new StreamWriter(clientPipe, Encoding.UTF8, 1024, true))
                            {
                                string line;
                                while ((line = sr.ReadLine()) != null)
                                {
                                    HandleInputLine(line, sw);
                                }
                            }
                        }
                        catch { }
                    });
                }
                catch
                {
                    if (server != null) { try { server.Dispose(); } catch { } }
                    Thread.Sleep(150);
                }
            }
        }

        private static void RunHelperKey(byte vk)
        {
            byte altScan = (byte)MapVirtualKey(0x12, 0);
            byte keyScan = (byte)MapVirtualKey(vk, 0);
            keybd_event(0x12, altScan, 0, UIntPtr.Zero);
            Thread.Sleep(40);
            keybd_event(vk, keyScan, 0, UIntPtr.Zero);
            Thread.Sleep(40);
            keybd_event(vk, keyScan, 2, UIntPtr.Zero);
            Thread.Sleep(30);
            keybd_event(0x12, altScan, 2, UIntPtr.Zero);
        }

        private static void RunHelperCapture()
        {
            SetProcessDPIAware();
            Directory.CreateDirectory(SERVICE_DATA_DIR);
            Rectangle b = Screen.PrimaryScreen.Bounds;
            using (var bmp = new Bitmap(b.Width, b.Height))
            {
                using (var g = Graphics.FromImage(bmp))
                {
                    g.CopyFromScreen(b.X, b.Y, 0, 0, b.Size, CopyPixelOperation.SourceCopy);
                }
                int outW = Math.Min(1280, b.Width);
                int outH = (int)Math.Round((double)b.Height * outW / Math.Max(1, b.Width));
                using (var resized = new Bitmap(bmp, new Size(outW, outH)))
                {
                    var enc = ImageCodecInfo.GetImageEncoders();
                    ImageCodecInfo jpg = null;
                    foreach (var c in enc) { if (c.MimeType == "image/jpeg") { jpg = c; break; } }
                    if (jpg != null)
                    {
                        var ep = new EncoderParameters(1);
                        ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, 68L);
                        string tmp = UAC_FRAME_PATH + ".tmp";
                        resized.Save(tmp, jpg, ep);
                        if (File.Exists(UAC_FRAME_PATH)) File.Delete(UAC_FRAME_PATH);
                        File.Move(tmp, UAC_FRAME_PATH);
                    }
                }
            }
        }

        private static void RunHelperClick(double xPct, double yPct)
        {
            SetProcessDPIAware();
            Rectangle b = Screen.PrimaryScreen.Bounds;
            int tx = b.X + (int)Math.Round(Math.Max(0.0, Math.Min(1.0, xPct)) * Math.Max(1, b.Width - 1));
            int ty = b.Y + (int)Math.Round(Math.Max(0.0, Math.Min(1.0, yPct)) * Math.Max(1, b.Height - 1));
            SetCursorPos(tx, ty);
            Thread.Sleep(25);
            mouse_event(0x0002, 0, 0, 0, 0);
            Thread.Sleep(25);
            mouse_event(0x0004, 0, 0, 0, 0);
        }

        static void Main(string[] args)
        {
            if (args != null && args.Length >= 1 && args[0] == "--input-helper")
            {
                RunInputHelperServer();
                return;
            }
            if (args != null && args.Length >= 2 && args[0] == "--uac-helper")
            {
                try
                {
                    string act = args[1].ToLowerInvariant();
                    if (act == "capture") RunHelperCapture();
                    else if (act == "yes") RunHelperKey(0x59);
                    else if (act == "no") RunHelperKey(0x4E);
                    else if (act == "click" && args.Length >= 4)
                    {
                        double px, py;
                        if (double.TryParse(args[2], NumberStyles.Float, CultureInfo.InvariantCulture, out px) &&
                            double.TryParse(args[3], NumberStyles.Float, CultureInfo.InvariantCulture, out py))
                        {
                            RunHelperClick(px, py);
                        }
                    }
                }
                catch (Exception ex)
                {
                    try { File.AppendAllText(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "session0-service.log"), DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + " | HELPER ERR (" + (args.Length > 1 ? args[1] : "") + "): " + ex.Message + Environment.NewLine); } catch { }
                }
                return;
            }

            if (Environment.UserInteractive)
            {
                Console.WriteLine("StreamLinkSession0Service is a Windows SCM Service (Session 0).");
                Console.WriteLine("Install via scripts\\install-session0-service.ps1 (Run as Administrator).");
                return;
            }
            ServiceBase.Run(new StreamLinkService());
        }
    }
}
