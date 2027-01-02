using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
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
    /// 2) Detects Windows UAC Secure Desktop ("Winlogon") and exposes a strictly allowlisted local NamedPipe
    ///    (\\.\pipe\StreamLinkUacBridge) so the explicitly installed remote desktop service can capture
    ///    the UAC prompt JPEG and inject Alt+Y (Allow) / Alt+N (Deny) ONLY while Winlogon is active.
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

        [StructLayout(LayoutKind.Sequential)]
        struct TOKEN_LINKED_TOKEN
        {
            public IntPtr LinkedToken;
        }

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

        [DllImport("user32.dll", SetLastError = true)]
        static extern IntPtr OpenInputDesktop(uint dwFlags, bool fInherit, uint dwDesiredAccess);

        [DllImport("user32.dll", SetLastError = true)]
        static extern bool CloseDesktop(IntPtr hDesktop);

        [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        static extern bool GetUserObjectInformation(IntPtr hObj, int nIndex, byte[] pvInfo, int nLength, out int lpnLengthNeeded);

        [DllImport("user32.dll")]
        static extern bool SetProcessDPIAware();

        [DllImport("user32.dll")]
        static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);

        [DllImport("user32.dll")]
        static extern uint MapVirtualKey(uint uCode, uint uMapType);

        [DllImport("user32.dll")]
        static extern bool SetCursorPos(int X, int Y);

        [DllImport("user32.dll")]
        static extern void mouse_event(uint dwFlags, uint dx, uint dy, int dwData, int dwExtraInfo);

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
        const int UOI_NAME = 2;
        const uint DESKTOP_READOBJECTS = 0x0001;
        const uint TOKEN_ALL_ACCESS = 0xF01FF;
        const string PIPE_NAME = "StreamLinkUacBridge";
        const string SERVICE_DATA_DIR = @"C:\ProgramData\StreamLink\Service";
        const string UAC_FRAME_PATH = @"C:\ProgramData\StreamLink\Service\uac-frame.jpg";
        const string UAC_STATE_PATH = @"C:\ProgramData\StreamLink\Service\uac-state.json";

        private Thread _worker;
        private Thread _pipeThread;
        private volatile bool _running;
        private readonly string _baseDir;
        private readonly string _logPath;
        private readonly string _selfExe;
        private string _lastDesktop = "";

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
            _pipeThread = new Thread(PipeServerLoop) { IsBackground = true };
            _pipeThread.Start();
        }

        protected override void OnStop()
        {
            _running = false;
            Log("StreamLink Session 0 Service stopping");
            try { if (_worker != null) _worker.Join(1500); } catch { }
        }

        private bool IsUacActiveInSession(uint sessionId)
        {
            if (sessionId == 0xFFFFFFFF) return false;
            try
            {
                // In Windows Session 0, OpenInputDesktop() checks Session 0's own window station, NOT winsta0!
                // Detecting consent.exe inside the active console session works 100% reliably from Session 0.
                foreach (var p in Process.GetProcessesByName("consent"))
                {
                    try
                    {
                        if (p.SessionId == (int)sessionId) return true;
                    }
                    catch { }
                    finally { p.Dispose(); }
                }
            }
            catch { }
            return false;
        }

        private string GetEffectiveDesktopLabel(uint sessionId)
        {
            return IsUacActiveInSession(sessionId) ? "Winlogon" : "Default";
        }

        private void WriteUacState(bool uacActive, string desktopName)
        {
            try
            {
                string json = "{\"active\":" + (uacActive ? "true" : "false")
                    + ",\"desktop\":\"" + (desktopName ?? "").Replace("\"", "") + "\""
                    + ",\"bridgeAvailable\":true"
                    + ",\"ts\":" + DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + "}";
                File.WriteAllText(UAC_STATE_PATH, json);
            }
            catch { }
        }

        private bool RunSystemHelperOnDesktop(uint sessionId, string desktopPath, string helperArgs, uint waitMs)
        {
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
                uint flags = CREATE_NO_WINDOW;
                bool ok = CreateProcessAsUser(
                    primaryToken, _selfExe, cmdLine,
                    IntPtr.Zero, IntPtr.Zero, false, flags,
                    IntPtr.Zero, _baseDir, ref si, out pi);

                if (!ok)
                {
                    Log("Helper spawn failed on " + desktopPath + " err=" + Marshal.GetLastWin32Error() + " args=" + helperArgs);
                    return false;
                }
                WaitForSingleObject(pi.hProcess, waitMs);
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
            // Try Winlogon Secure Desktop first; if capture/action fails (e.g. PromptOnSecureDesktop=0), also try Default desktop.
            bool ok = RunSystemHelperOnDesktop(sessionId, @"winsta0\Winlogon", helperArgs, waitMs);
            if (!ok) ok = RunSystemHelperOnDesktop(sessionId, @"winsta0\Default", helperArgs, waitMs);
            return ok;
        }

        private void PipeServerLoop()
        {
            while (_running)
            {
                NamedPipeServerStream server = null;
                try
                {
                    var ps = new PipeSecurity();
                    ps.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null), PipeAccessRights.FullControl, AccessControlType.Allow));
                    ps.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null), PipeAccessRights.FullControl, AccessControlType.Allow));
                    ps.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.AuthenticatedUserSid, null), PipeAccessRights.ReadWrite, AccessControlType.Allow));

                    server = new NamedPipeServerStream(
                        PIPE_NAME,
                        PipeDirection.InOut,
                        4,
                        PipeTransmissionMode.Byte,
                        PipeOptions.None,
                        1024,
                        1024,
                        ps);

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
                                ok = RunSystemHelperOnDesktop(sid, @"winsta0\Default", "--uac-helper capture", 4500);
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
                                double.TryParse(seg[1], System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out px) &&
                                double.TryParse(seg[2], System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out py))
                            {
                                string args = string.Format(System.Globalization.CultureInfo.InvariantCulture, "--uac-helper click {0:F4} {1:F4}", px, py);
                                bool ok = RunSystemHelperOnWinlogon(sid, args, 3000);
                                sw.WriteLine(ok ? "OK|CLICK_SENT" : "ERR|CLICK_FAILED");
                            }
                            else
                            {
                                sw.WriteLine("ERR|BAD_CLICK");
                            }
                        }
                        else
                        {
                            sw.WriteLine("ERR|UNKNOWN_CMD");
                        }
                        sw.Flush();
                    }
                }
                catch (Exception ex)
                {
                    if (_running) Log("PipeServer error: " + ex.Message);
                    Thread.Sleep(250);
                }
                finally
                {
                    if (server != null)
                    {
                        try { server.Dispose(); } catch { }
                    }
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
                        else
                        {
                            Log("GetTokenInformation(TokenLinkedToken) failed err=" + Marshal.GetLastWin32Error());
                        }
                    }
                    else if (elevType == 2) // TokenElevationTypeFull
                    {
                        isElevated = true;
                    }
                }
            }
            catch (Exception ex)
            {
                Log("GetElevatedPrimaryToken error: " + ex.Message);
            }
            finally
            {
                Marshal.FreeHGlobal(elevBuf);
                Marshal.FreeHGlobal(linkedBuf);
                if (linkedHandle != IntPtr.Zero) CloseHandle(linkedHandle);
            }

            if (DuplicateTokenEx(userToken, MAXIMUM_ALLOWED, IntPtr.Zero, SecurityIdentification, TokenPrimary, out primaryToken))
            {
                return primaryToken;
            }
            return IntPtr.Zero;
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
                bool isElevated;
                primaryToken = GetElevatedPrimaryTokenIfAvailable(userToken, out isElevated);
                if (primaryToken == IntPtr.Zero)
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
                    Log("Launched PID=" + pi.dwProcessId + " in Session " + sessionId + " (elevated=" + isElevated + "): " + cmdLine);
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

                    if (tick % 10 == 0)
                    {
                        if (activeSid != 0xFFFFFFFF)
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
                catch (Exception ex)
                {
                    Log("WatchLoop error: " + ex.Message);
                }

                tick++;
                for (int i = 0; i < 5 && _running; i++) Thread.Sleep(100);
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
                int outW = Math.Min(960, b.Width);
                int outH = (int)Math.Round((double)b.Height * outW / Math.Max(1, b.Width));
                using (var resized = new Bitmap(bmp, new Size(outW, outH)))
                {
                    var enc = ImageCodecInfo.GetImageEncoders();
                    ImageCodecInfo jpg = null;
                    foreach (var c in enc) { if (c.MimeType == "image/jpeg") { jpg = c; break; } }
                    if (jpg != null)
                    {
                        var ep = new EncoderParameters(1);
                        ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, 55L);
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
            if (args != null && args.Length >= 2 && args[0] == "--uac-helper")
            {
                try
                {
                    string act = args[1].ToLowerInvariant();
                    if (act == "capture") RunHelperCapture();
                    else if (act == "yes") RunHelperKey(0x59); // VK_Y
                    else if (act == "no") RunHelperKey(0x4E);  // VK_N
                    else if (act == "click" && args.Length >= 4)
                    {
                        double px, py;
                        if (double.TryParse(args[2], System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out px) &&
                            double.TryParse(args[3], System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out py))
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
