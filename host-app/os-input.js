const { spawn } = require('child_process');

// Map non-printable browser/mobile keys to Windows SendKeys tokens
const KEY_MAP = {
    Enter: '{ENTER}', Backspace: '{BACKSPACE}', Tab: '{TAB}', Escape: '{ESC}',
    Delete: '{DELETE}', Insert: '{INSERT}', Home: '{HOME}', End: '{END}',
    PageUp: '{PGUP}', PageDown: '{PGDN}',
    ArrowUp: '{UP}', ArrowDown: '{DOWN}', ArrowLeft: '{LEFT}', ArrowRight: '{RIGHT}',
    F1: '{F1}', F2: '{F2}', F3: '{F3}', F4: '{F4}', F5: '{F5}', F6: '{F6}',
    F7: '{F7}', F8: '{F8}', F9: '{F9}', F10: '{F10}', F11: '{F11}', F12: '{F12}'
};
const MODIFIER_KEYS = new Set(['Control', 'Shift', 'Alt', 'Meta', 'CapsLock', 'ContextMenu']);

// Browser KeyboardEvent.code / Mobile key names -> Windows Virtual-Key code
const VK = {
    KeyA:0x41,KeyB:0x42,KeyC:0x43,KeyD:0x44,KeyE:0x45,KeyF:0x46,KeyG:0x47,KeyH:0x48,
    KeyI:0x49,KeyJ:0x4A,KeyK:0x4B,KeyL:0x4C,KeyM:0x4D,KeyN:0x4E,KeyO:0x4F,KeyP:0x50,
    KeyQ:0x51,KeyR:0x52,KeyS:0x53,KeyT:0x54,KeyU:0x55,KeyV:0x56,KeyW:0x57,KeyX:0x58,
    KeyY:0x59,KeyZ:0x5A,
    Digit0:0x30,Digit1:0x31,Digit2:0x32,Digit3:0x33,Digit4:0x34,Digit5:0x35,
    Digit6:0x36,Digit7:0x37,Digit8:0x38,Digit9:0x39,
    Enter:0x0D,NumpadEnter:0x0D,Escape:0x1B,Backspace:0x08,Tab:0x09,Space:0x20,
    Minus:0xBD,Equal:0xBB,BracketLeft:0xDB,BracketRight:0xDD,Backslash:0xDC,
    Semicolon:0xBA,Quote:0xDE,Backquote:0xC0,Comma:0xBC,Period:0xBE,Slash:0xBF,
    CapsLock:0x14,
    F1:0x70,F2:0x71,F3:0x72,F4:0x73,F5:0x74,F6:0x75,F7:0x76,F8:0x77,F9:0x78,F10:0x79,F11:0x7A,F12:0x7B,
    ShiftLeft:0xA0,ShiftRight:0xA1,ControlLeft:0xA2,ControlRight:0xA3,
    AltLeft:0xA4,AltRight:0xA5,MetaLeft:0x5B,MetaRight:0x5C,
    ArrowLeft:0x25,ArrowUp:0x26,ArrowRight:0x27,ArrowDown:0x28,
    Insert:0x2D,Delete:0x2E,Home:0x24,End:0x23,PageUp:0x21,PageDown:0x22,
    Numpad0:0x60,Numpad1:0x61,Numpad2:0x62,Numpad3:0x63,Numpad4:0x64,
    Numpad5:0x65,Numpad6:0x66,Numpad7:0x67,Numpad8:0x68,Numpad9:0x69,
    NumpadAdd:0x6B,NumpadSubtract:0x6D,NumpadMultiply:0x6A,NumpadDivide:0x6F,NumpadDecimal:0x6E,
    PrintScreen:0x2C,ContextMenu:0x5D
};

const EXTENDED = new Set([
    'ControlRight','AltRight','ArrowLeft','ArrowUp','ArrowRight','ArrowDown',
    'Insert','Delete','Home','End','PageUp','PageDown','MetaLeft','MetaRight',
    'NumpadDivide','NumpadEnter','PrintScreen','ContextMenu'
]);

function buildSendKeys(d) {
    if (!d || !d.key || MODIFIER_KEYS.has(d.key)) return null;
    let base;
    if (d.key.length === 1) {
        base = d.key.replace(/([+^%~(){}\[\]])/g, '{$1}');
    } else if (KEY_MAP[d.key]) {
        base = KEY_MAP[d.key];
    } else {
        return null;
    }
    let prefix = '';
    if (d.ctrlKey) prefix += '^';
    if (d.altKey) prefix += '%';
    if (d.shiftKey && d.key.length !== 1) prefix += '+';
    return prefix + base;
}

function num(v) {
    return (typeof v === 'number' && isFinite(v)) ? v : '';
}

function mapCoordsToBounds(xPercent, yPercent, bounds) {
    const xPct = Math.max(0, Math.min(1, Number(xPercent) || 0));
    const yPct = Math.max(0, Math.min(1, Number(yPercent) || 0));
    const b = bounds || { x: 0, y: 0, width: 1920, height: 1080 };
    return {
        x: Math.round(b.x + xPct * Math.max(1, b.width - 1)),
        y: Math.round(b.y + yPct * Math.max(1, b.height - 1))
    };
}

function clampRelativeDelta(v, limit = 500) {
    const n = Math.round(Number(v) || 0);
    return Math.max(-limit, Math.min(limit, n));
}

class OSInputController {
    constructor(options = {}) {
        this.ps = null;
        this.displayBounds = null; // { x, y, width, height } in physical pixels
        this.enabled = true;
        this.lastVolume = { volume: 50, muted: false };
        this.onVolumeState = null;
        if (process.platform === 'win32' && !options.noSpawn) {
            this.initPowerShell();
        }
    }

    setEnabled(flag) {
        this.enabled = Boolean(flag);
    }

    setDisplayBounds(bounds) {
        if (bounds && bounds.width > 0 && bounds.height > 0) {
            this.displayBounds = {
                x: Math.round(bounds.x || 0),
                y: Math.round(bounds.y || 0),
                width: Math.round(bounds.width),
                height: Math.round(bounds.height)
            };
            this._write(`bounds;${this.displayBounds.x};${this.displayBounds.y};${this.displayBounds.width};${this.displayBounds.height}`);
        } else {
            this.displayBounds = null;
            this._write('bounds;;;;');
        }
    }

    initPowerShell() {
        const psScript = `
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

[StructLayout(LayoutKind.Sequential)]
public struct POINT { public int X; public int Y; }

[StructLayout(LayoutKind.Sequential)]
public struct MOUSEINPUT {
    public int dx;
    public int dy;
    public uint mouseData;
    public uint dwFlags;
    public uint time;
    public IntPtr dwExtraInfo;
}

[StructLayout(LayoutKind.Sequential)]
public struct KEYBDINPUT {
    public ushort wVk;
    public ushort wScan;
    public uint dwFlags;
    public uint time;
    public IntPtr dwExtraInfo;
}

[StructLayout(LayoutKind.Explicit)]
public struct INPUTUNION {
    [FieldOffset(0)] public MOUSEINPUT mi;
    [FieldOffset(0)] public KEYBDINPUT ki;
}

[StructLayout(LayoutKind.Sequential)]
public struct INPUT {
    public uint type;
    public INPUTUNION U;
    public static int Size { get { return Marshal.SizeOf(typeof(INPUT)); } }
}

public class WinInput {
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
    [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT lpPoint);
    [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, int data, int extra);
    [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
    [DllImport("user32.dll")] public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);
    [DllImport("user32.dll")] public static extern int GetSystemMetrics(int nIndex);
    [DllImport("user32.dll")] public static extern IntPtr CreateCursor(IntPtr hInst, int xHot, int yHot, int nWidth, int nHeight, byte[] pvANDPlane, byte[] pvXORPlane);
    [DllImport("user32.dll")] public static extern bool SetSystemCursor(IntPtr hcur, uint id);
    [DllImport("user32.dll")] public static extern bool SystemParametersInfo(uint uiAction, uint uiParam, IntPtr pvParam, uint fWinIni);

    private static readonly uint[] CursorIds = new uint[] {
        32512,32513,32514,32515,32516,32640,32641,32642,32643,32644,32645,32646,32648,32649,32650,32651
    };

    public static void HideCursor() {
        int w = 32; int h = 32; int n = (w * h) / 8;
        byte[] andPlane = new byte[n];
        byte[] xorPlane = new byte[n];
        for (int i = 0; i < n; i++) { andPlane[i] = 0xFF; xorPlane[i] = 0x00; }
        foreach (uint id in CursorIds) {
            IntPtr c = CreateCursor(IntPtr.Zero, 0, 0, w, h, andPlane, xorPlane);
            if (c != IntPtr.Zero) SetSystemCursor(c, id);
        }
    }

    public static void ShowCursor() {
        SystemParametersInfo(0x0057, 0, IntPtr.Zero, 0);
    }

    public static void SendUnicodeString(string s) {
        if (string.IsNullOrEmpty(s)) return;
        foreach (char c in s) {
            if (c == '\\r') continue;
            if (c == '\\n') {
                keybd_event(0x0D, 0, 0, UIntPtr.Zero);
                keybd_event(0x0D, 0, 2, UIntPtr.Zero);
                continue;
            }
            INPUT[] inputs = new INPUT[2];
            inputs[0].type = 1; // INPUT_KEYBOARD
            inputs[0].U.ki.wVk = 0;
            inputs[0].U.ki.wScan = (ushort)c;
            inputs[0].U.ki.dwFlags = 0x0004; // KEYEVENTF_UNICODE

            inputs[1].type = 1;
            inputs[1].U.ki.wVk = 0;
            inputs[1].U.ki.wScan = (ushort)c;
            inputs[1].U.ki.dwFlags = 0x0004 | 0x0002; // KEYEVENTF_UNICODE | KEYEVENTF_KEYUP

            SendInput(2, inputs, Marshal.SizeOf(typeof(INPUT)));
        }
    }
}
[Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IAudioEndpointVolume {
    int RegisterControlChangeNotify(IntPtr pNotify);
    int UnregisterControlChangeNotify(IntPtr pNotify);
    int GetChannelCount(out uint pnChannelCount);
    int SetMasterVolumeLevel(float fLevelDB, Guid pguidEventContext);
    int SetMasterVolumeLevelScalar(float fLevel, Guid pguidEventContext);
    int GetMasterVolumeLevel(out float pfLevelDB);
    int GetMasterVolumeLevelScalar(out float pfLevel);
    int SetChannelVolumeLevel(uint nChannel, float fLevelDB, Guid pguidEventContext);
    int SetChannelVolumeLevelScalar(uint nChannel, float fLevel, Guid pguidEventContext);
    int GetChannelVolumeLevel(uint nChannel, out float pfLevelDB);
    int GetChannelVolumeLevelScalar(uint nChannel, out float pfLevel);
    int SetMute([MarshalAs(UnmanagedType.Bool)] bool bMute, Guid pguidEventContext);
    int GetMute(out bool pbMute);
}

[Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IMMDevice {
    int Activate(ref Guid iid, int dwClsCtx, IntPtr pActivationParams, [MarshalAs(UnmanagedType.IUnknown)] out object ppInterface);
}

[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IMMDeviceEnumerator {
    int EnumAudioEndpoints(int dataFlow, int dwStateMask, out IntPtr ppDevices);
    int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice ppEndpoint);
}

[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
public class MMDeviceEnumeratorCom {}

public class WinAudio {
    private static IAudioEndpointVolume GetVol() {
        var enumerator = (IMMDeviceEnumerator)(new MMDeviceEnumeratorCom());
        IMMDevice dev;
        Marshal.ThrowExceptionForHR(enumerator.GetDefaultAudioEndpoint(0, 1, out dev));
        object obj;
        Guid iid = typeof(IAudioEndpointVolume).GUID;
        Marshal.ThrowExceptionForHR(dev.Activate(ref iid, 23, IntPtr.Zero, out obj));
        return (IAudioEndpointVolume)obj;
    }
    public static string StateLine() {
        float f; Marshal.ThrowExceptionForHR(GetVol().GetMasterVolumeLevelScalar(out f));
        bool m; Marshal.ThrowExceptionForHR(GetVol().GetMute(out m));
        int pct = (int)Math.Round(f * 100f);
        return "VOL;" + pct + ";" + (m ? "1" : "0");
    }
    public static string SetPercent(int pct) {
        float f = Math.Max(0f, Math.Min(1f, pct / 100f));
        var v = GetVol();
        Marshal.ThrowExceptionForHR(v.SetMasterVolumeLevelScalar(f, Guid.Empty));
        if (pct > 0) { try { v.SetMute(false, Guid.Empty); } catch {} }
        return StateLine();
    }
    public static string StepPercent(int delta) {
        float f; Marshal.ThrowExceptionForHR(GetVol().GetMasterVolumeLevelScalar(out f));
        int next = Math.Max(0, Math.Min(100, (int)Math.Round(f * 100f) + delta));
        return SetPercent(next);
    }
    public static string SetMute(bool m) {
        Marshal.ThrowExceptionForHR(GetVol().SetMute(m, Guid.Empty));
        return StateLine();
    }
    public static string ToggleMute() {
        var v = GetVol();
        bool m; Marshal.ThrowExceptionForHR(v.GetMute(out m));
        Marshal.ThrowExceptionForHR(v.SetMute(!m, Guid.Empty));
        return StateLine();
    }
}
"@
[WinInput]::SetProcessDPIAware()

$dispX = 0; $dispY = 0; $dispW = 0; $dispH = 0

while ($true) {
    $line = [Console]::ReadLine()
    if ($null -eq $line) { break }
    if ($line -eq '') { continue }
    $parts = $line.Split(';')
    $cmd = $parts[0]

    if ($cmd -eq 'bounds') {
        if ($parts.Length -ge 5 -and $parts[3] -ne '' -and $parts[4] -ne '') {
            $dispX = [int]$parts[1]; $dispY = [int]$parts[2]
            $dispW = [int]$parts[3]; $dispH = [int]$parts[4]
        } else {
            $dispX = 0; $dispY = 0; $dispW = 0; $dispH = 0
        }
        continue
    }
    if ($cmd -eq 'txt') {
        try {
            $bytes = [Convert]::FromBase64String($parts[1])
            $text = [System.Text.Encoding]::UTF8.GetString($bytes)
            [WinInput]::SendUnicodeString($text)
        } catch {}
        continue
    }
    if ($cmd -eq 'key') {
        $txt = [string]::Join(';', $parts[1..($parts.Length - 1)])
        try { [System.Windows.Forms.SendKeys]::SendWait($txt) } catch {}
        continue
    }
    if ($cmd -eq 'scroll') {
        $amt = [int]$parts[1]
        if ($amt -ne 0) { [WinInput]::mouse_event(0x0800, 0, 0, $amt, 0) }
        if ($parts.Length -gt 2 -and $parts[2] -ne '') {
            $hamt = [int]$parts[2]
            if ($hamt -ne 0) { [WinInput]::mouse_event(0x01000, 0, 0, $hamt, 0) }
        }
        continue
    }
    if ($cmd -eq 'hidecursor') { [WinInput]::HideCursor(); continue }
    if ($cmd -eq 'showcursor') { [WinInput]::ShowCursor(); continue }
    if ($cmd -eq 'volget') { try { [Console]::Out.WriteLine([WinAudio]::StateLine()); [Console]::Out.Flush() } catch {}; continue }
    if ($cmd -eq 'volset') { try { [Console]::Out.WriteLine([WinAudio]::SetPercent([int]$parts[1])); [Console]::Out.Flush() } catch {}; continue }
    if ($cmd -eq 'volstep') { try { [Console]::Out.WriteLine([WinAudio]::StepPercent([int]$parts[1])); [Console]::Out.Flush() } catch {}; continue }
    if ($cmd -eq 'volmute') {
        try {
            if ($parts[1] -eq 'toggle') { [Console]::Out.WriteLine([WinAudio]::ToggleMute()) }
            else { [Console]::Out.WriteLine([WinAudio]::SetMute($parts[1] -eq '1')) }
            [Console]::Out.Flush()
        } catch {}
        continue
    }
    if ($cmd -eq 'rel') {
        $dx = [int]$parts[1]; $dy = [int]$parts[2]
        $rawMode = ($parts.Length -gt 3 -and $parts[3] -eq '1')
        if ($rawMode) {
            [WinInput]::mouse_event(0x0001, [uint32]$dx, [uint32]$dy, 0, 0)
        } else {
            $pt = New-Object POINT
            if ([WinInput]::GetCursorPos([ref]$pt)) {
                $w = if ($dispW -gt 0) { $dispW } else { [WinInput]::GetSystemMetrics(0) }
                $h = if ($dispH -gt 0) { $dispH } else { [WinInput]::GetSystemMetrics(1) }
                $nx = [Math]::Max($dispX, [Math]::Min($dispX + $w - 1, $pt.X + $dx))
                $ny = [Math]::Max($dispY, [Math]::Min($dispY + $h - 1, $pt.Y + $dy))
                [WinInput]::SetCursorPos($nx, $ny)
            }
        }
        continue
    }
    if ($cmd -eq 'kd') {
        $vk = [byte][int]$parts[1]; $f = 0; if ($parts.Length -gt 2 -and $parts[2] -eq '1') { $f = 1 }
        [WinInput]::keybd_event($vk, 0, $f, [UIntPtr]::Zero); continue
    }
    if ($cmd -eq 'ku') {
        $vk = [byte][int]$parts[1]; $f = 2; if ($parts.Length -gt 2 -and $parts[2] -eq '1') { $f = 3 }
        [WinInput]::keybd_event($vk, 0, $f, [UIntPtr]::Zero); continue
    }
    if ($parts.Length -lt 3) { continue }

    if ($parts[1] -ne '' -and $parts[2] -ne '') {
        $w = if ($dispW -gt 0) { $dispW } else { [WinInput]::GetSystemMetrics(0) }
        $h = if ($dispH -gt 0) { $dispH } else { [WinInput]::GetSystemMetrics(1) }
        $targetX = $dispX + [int]($w * [double]$parts[1])
        $targetY = $dispY + [int]($h * [double]$parts[2])
        [WinInput]::SetCursorPos($targetX, $targetY)
    }

    $btn = if ($parts.Length -gt 3) { $parts[3] } else { 'left' }

    if ($cmd -eq 'click') {
        if ($btn -eq 'right') { [WinInput]::mouse_event(0x0008, 0, 0, 0, 0); Start-Sleep -Milliseconds 15; [WinInput]::mouse_event(0x0010, 0, 0, 0, 0) }
        elseif ($btn -eq 'middle') { [WinInput]::mouse_event(0x0020, 0, 0, 0, 0); Start-Sleep -Milliseconds 15; [WinInput]::mouse_event(0x0040, 0, 0, 0, 0) }
        else { [WinInput]::mouse_event(0x0002, 0, 0, 0, 0); Start-Sleep -Milliseconds 15; [WinInput]::mouse_event(0x0004, 0, 0, 0, 0) }
    } elseif ($cmd -eq 'dblclick') {
        [WinInput]::mouse_event(0x0002, 0, 0, 0, 0); Start-Sleep -Milliseconds 12; [WinInput]::mouse_event(0x0004, 0, 0, 0, 0)
        Start-Sleep -Milliseconds 35
        [WinInput]::mouse_event(0x0002, 0, 0, 0, 0); Start-Sleep -Milliseconds 12; [WinInput]::mouse_event(0x0004, 0, 0, 0, 0)
    } elseif ($cmd -eq 'down') {
        if ($btn -eq 'right') { [WinInput]::mouse_event(0x0008, 0, 0, 0, 0) }
        elseif ($btn -eq 'middle') { [WinInput]::mouse_event(0x0020, 0, 0, 0, 0) }
        else { [WinInput]::mouse_event(0x0002, 0, 0, 0, 0) }
    } elseif ($cmd -eq 'up') {
        if ($btn -eq 'right') { [WinInput]::mouse_event(0x0010, 0, 0, 0, 0) }
        elseif ($btn -eq 'middle') { [WinInput]::mouse_event(0x0040, 0, 0, 0, 0) }
        else { [WinInput]::mouse_event(0x0004, 0, 0, 0, 0) }
    }
}
`;
        try {
            this.ps = spawn('powershell', ['-NoProfile', '-NonInteractive', '-Command', psScript], { windowsHide: true });
            this._stdoutBuf = '';
            this.ps.stdout.on('data', (chunk) => {
                this._stdoutBuf += chunk.toString();
                let nl;
                while ((nl = this._stdoutBuf.indexOf('\n')) >= 0) {
                    const line = this._stdoutBuf.slice(0, nl).trim();
                    this._stdoutBuf = this._stdoutBuf.slice(nl + 1);
                    if (line.startsWith('VOL;')) {
                        const seg = line.split(';');
                        const pct = Math.max(0, Math.min(100, parseInt(seg[1], 10) || 0));
                        const muted = seg[2] === '1';
                        this.lastVolume = { volume: pct, muted };
                        if (typeof this.onVolumeState === 'function') this.onVolumeState(this.lastVolume);
                    }
                }
            });
            this.ps.stderr.on('data', (d) => console.error('[OSInput PowerShell Warning]:', d.toString()));
            this.ps.on('exit', () => {
                console.log('[-] OSInput PowerShell process closed.');
                this.ps = null;
            });
            this.getVolume();
        } catch (e) {
            console.error('[OSInput Init Error]:', e);
        }
    }

    _write(line) {
        if (this.ps && this.ps.stdin.writable) this.ps.stdin.write(line + '\n');
    }

    destroy() {
        try {
            if (this.ps) {
                try { this.ps.stdin.end(); } catch (_) {}
                try { this.ps.kill(); } catch (_) {}
                this.ps = null;
            }
        } catch (_) {}
    }

    move(x, y) { this._write(`move;${num(x)};${num(y)}`); }
    moveRelative(dx, dy, raw = false) {
        const cx = clampRelativeDelta(dx);
        const cy = clampRelativeDelta(dy);
        if (cx !== 0 || cy !== 0) this._write(`rel;${cx};${cy};${raw ? 1 : 0}`);
    }
    click(x, y, button = 'left') { this._write(`click;${num(x)};${num(y)};${button}`); }
    dblclick(x, y) { this._write(`dblclick;${num(x)};${num(y)};left`); }
    down(x, y, button = 'left') { this._write(`down;${num(x)};${num(y)};${button}`); }
    up(x, y, button = 'left') { this._write(`up;${num(x)};${num(y)};${button}`); }
    scroll(amountY, amountX = 0) { this._write(`scroll;${Math.round(amountY)};${Math.round(amountX)}`); }
    key(sendKeysStr) { if (sendKeysStr) this._write(`key;${sendKeysStr}`); }
    typeText(text) {
        if (typeof text !== 'string' || !text.length) return;
        const b64 = Buffer.from(text, 'utf8').toString('base64');
        this._write(`txt;${b64}`);
    }

    keyDown(code) { const vk = VK[code]; if (vk === undefined) return; this._write(`kd;${vk};${EXTENDED.has(code) ? 1 : 0}`); }
    keyUp(code) { const vk = VK[code]; if (vk === undefined) return; this._write(`ku;${vk};${EXTENDED.has(code) ? 1 : 0}`); }

    keyCombo(codes) {
        if (!Array.isArray(codes) || !codes.length) return;
        codes.forEach((c) => this.keyDown(c));
        [...codes].reverse().forEach((c) => this.keyUp(c));
    }

    _runPS(script) {
        if (process.platform !== 'win32') return;
        try {
            const p = spawn('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true });
            p.stderr.on('data', (d) => console.error('[OSInput cursor]:', d.toString()));
        } catch (e) {
            console.error('[OSInput cursor error]:', e);
        }
    }

    hideCursor() {
        this._write('hidecursor');
    }

    showCursor() {
        this._write('showcursor');
    }

    getVolume() { this._write('volget'); return this.lastVolume; }
    setVolume(pct) {
        const clamped = Math.max(0, Math.min(100, Math.round(Number(pct) || 0)));
        this._write(`volset;${clamped}`);
    }
    stepVolume(delta) {
        const step = Math.max(-50, Math.min(50, Math.round(Number(delta) || 0)));
        this._write(`volstep;${step}`);
    }
    setMute(muted) { this._write(`volmute;${muted ? 1 : 0}`); }
    toggleMute() { this._write('volmute;toggle'); }

    handleEvent(d) {
        if (!this.enabled || !d || !d.type) return;
        switch (d.type) {
            case 'cursor-visibility':
                // Stream cursor hiding is handled by capture layer so the physical laptop cursor stays visible.
                this.showCursor();
                break;
            case 'audio-control':
                if (d.action === 'set-volume') this.setVolume(d.volume);
                else if (d.action === 'step-up') this.stepVolume(d.step || 5);
                else if (d.action === 'step-down') this.stepVolume(-(d.step || 5));
                else if (d.action === 'toggle-mute') this.toggleMute();
                else if (d.action === 'set-mute') this.setMute(Boolean(d.muted));
                else if (d.action === 'get-volume') this.getVolume();
                break;
            case 'mousemove':
            case 'touchmove':
                this.move(d.xPercent, d.yPercent); break;
            case 'mousemove_rel':
                this.moveRelative(d.dx, d.dy, Boolean(d.raw)); break;
            case 'click':
                this.click(d.xPercent, d.yPercent, d.button || 'left'); break;
            case 'dblclick':
                this.dblclick(d.xPercent, d.yPercent); break;
            case 'mousedown':
            case 'touchstart':
                this.down(d.xPercent, d.yPercent, d.button || 'left'); break;
            case 'mouseup':
            case 'touchend':
                this.up(d.xPercent, d.yPercent, d.button || 'left'); break;
            case 'scroll':
                this.scroll(
                    Math.max(-600, Math.min(600, -(d.deltaY || 0))),
                    Math.max(-600, Math.min(600, (d.deltaX || 0)))
                ); break;
            case 'text':
                this.typeText(d.text); break;
            case 'key_combo':
                this.keyCombo(d.codes); break;
            case 'keydown':
                if (d.code && VK[d.code] !== undefined) {
                    if (d.ctrlKey && !d.code.startsWith('Control')) this.keyDown('ControlLeft');
                    if (d.altKey && !d.code.startsWith('Alt')) this.keyDown('AltLeft');
                    if (d.shiftKey && !d.code.startsWith('Shift')) this.keyDown('ShiftLeft');
                    this.keyDown(d.code);
                    if (d.autoRelease) {
                        this.keyUp(d.code);
                        if (d.shiftKey && !d.code.startsWith('Shift')) this.keyUp('ShiftLeft');
                        if (d.altKey && !d.code.startsWith('Alt')) this.keyUp('AltLeft');
                        if (d.ctrlKey && !d.code.startsWith('Control')) this.keyUp('ControlLeft');
                    }
                } else if (d.key && d.key.length === 1 && !d.ctrlKey && !d.altKey) {
                    this.typeText(d.key);
                } else {
                    const sk = buildSendKeys(d);
                    if (sk) this.key(sk);
                }
                break;
            case 'keyup':
                if (d.code && VK[d.code] !== undefined) {
                    this.keyUp(d.code);
                }
                break;
        }
    }
}

const instance = new OSInputController();
instance.OSInputController = OSInputController;
instance.VK = VK;
instance.buildSendKeys = buildSendKeys;
instance.mapCoordsToBounds = mapCoordsToBounds;
instance.clampRelativeDelta = clampRelativeDelta;
module.exports = instance;
