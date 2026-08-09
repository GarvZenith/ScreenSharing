const { spawn } = require('child_process');

// Map non-printable browser keys to Windows SendKeys tokens
const KEY_MAP = {
    Enter: '{ENTER}', Backspace: '{BACKSPACE}', Tab: '{TAB}', Escape: '{ESC}',
    Delete: '{DELETE}', Insert: '{INSERT}', Home: '{HOME}', End: '{END}',
    PageUp: '{PGUP}', PageDown: '{PGDN}',
    ArrowUp: '{UP}', ArrowDown: '{DOWN}', ArrowLeft: '{LEFT}', ArrowRight: '{RIGHT}',
    F1: '{F1}', F2: '{F2}', F3: '{F3}', F4: '{F4}', F5: '{F5}', F6: '{F6}',
    F7: '{F7}', F8: '{F8}', F9: '{F9}', F10: '{F10}', F11: '{F11}', F12: '{F12}'
};
const MODIFIER_KEYS = new Set(['Control', 'Shift', 'Alt', 'Meta', 'CapsLock', 'ContextMenu']);

// Browser KeyboardEvent.code -> Windows Virtual-Key code (real key press injection)
const VK = {
    KeyA:0x41,KeyB:0x42,KeyC:0x43,KeyD:0x44,KeyE:0x45,KeyF:0x46,KeyG:0x47,KeyH:0x48,
    KeyI:0x49,KeyJ:0x4A,KeyK:0x4B,KeyL:0x4C,KeyM:0x4D,KeyN:0x4E,KeyO:0x4F,KeyP:0x50,
    KeyQ:0x51,KeyR:0x52,KeyS:0x53,KeyT:0x54,KeyU:0x55,KeyV:0x56,KeyW:0x57,KeyX:0x58,
    KeyY:0x59,KeyZ:0x5A,
    Digit0:0x30,Digit1:0x31,Digit2:0x32,Digit3:0x33,Digit4:0x34,Digit5:0x35,Digit6:0x36,
    Digit7:0x37,Digit8:0x38,Digit9:0x39,
    Enter:0x0D,NumpadEnter:0x0D,Escape:0x1B,Backspace:0x08,Tab:0x09,Space:0x20,
    Minus:0xBD,Equal:0xBB,BracketLeft:0xDB,BracketRight:0xDD,Backslash:0xDC,
    Semicolon:0xBA,Quote:0xDE,Backquote:0xC0,Comma:0xBC,Period:0xBE,Slash:0xBF,
    CapsLock:0x14,
    F1:0x70,F2:0x71,F3:0x72,F4:0x73,F5:0x74,F6:0x75,F7:0x76,F8:0x77,F9:0x78,F10:0x79,F11:0x7A,F12:0x7B,
    ShiftLeft:0xA0,ShiftRight:0xA1,ControlLeft:0xA2,ControlRight:0xA3,
    AltLeft:0xA4,AltRight:0xA5,MetaLeft:0x5B,MetaRight:0x5C,
    ArrowLeft:0x25,ArrowUp:0x26,ArrowRight:0x27,ArrowDown:0x28,
    Insert:0x2D,Delete:0x2E,Home:0x24,End:0x23,PageUp:0x21,PageDown:0x22,
    Numpad0:0x60,Numpad1:0x61,Numpad2:0x62,Numpad3:0x63,Numpad4:0x64,Numpad5:0x65,
    Numpad6:0x66,Numpad7:0x67,Numpad8:0x68,Numpad9:0x69,
    NumpadAdd:0x6B,NumpadSubtract:0x6D,NumpadMultiply:0x6A,NumpadDivide:0x6F,NumpadDecimal:0x6E,
    PrintScreen:0x2C,ContextMenu:0x5D
};
// Keys that need the EXTENDEDKEY flag for correct behaviour
const EXTENDED = new Set([
    'ControlRight','AltRight','ArrowLeft','ArrowUp','ArrowRight','ArrowDown',
    'Insert','Delete','Home','End','PageUp','PageDown','MetaLeft','MetaRight',
    'NumpadDivide','NumpadEnter','PrintScreen','ContextMenu'
]);

// Convert a browser keydown event into a SendKeys string (or null to skip)
function buildSendKeys(d) {
    if (!d || !d.key || MODIFIER_KEYS.has(d.key)) return null;
    let base;
    if (d.key.length === 1) {
        base = d.key.replace(/([+^%~(){}\[\]])/g, '{$1}'); // escape SendKeys specials
    } else if (KEY_MAP[d.key]) {
        base = KEY_MAP[d.key];
    } else {
        return null;
    }
    let prefix = '';
    if (d.ctrlKey) prefix += '^';
    if (d.altKey) prefix += '%';
    if (d.shiftKey && d.key.length !== 1) prefix += '+'; // single chars already carry shift
    return prefix + base;
}

function num(v) {
    return (typeof v === 'number' && isFinite(v)) ? v : '';
}

class OSInputController {
    constructor() {
        this.ps = null;
        if (process.platform === 'win32') this.initPowerShell();
    }

    initPowerShell() {
        const psScript = `
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class WinInput {
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
    [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, int data, int extra);
    [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
    [DllImport("user32.dll")] public static extern int GetSystemMetrics(int nIndex);
}
"@
[WinInput]::SetProcessDPIAware()

while ($true) {
    $line = [Console]::ReadLine()
    if ($null -eq $line) { break }
    if ($line -eq '') { continue }
    $parts = $line.Split(';')
    $cmd = $parts[0]

    if ($cmd -eq 'key') {
        $txt = [string]::Join(';', $parts[1..($parts.Length - 1)])
        try { [System.Windows.Forms.SendKeys]::SendWait($txt) } catch {}
        continue
    }
    if ($cmd -eq 'scroll') {
        $amt = [int]$parts[1]
        [WinInput]::mouse_event(0x0800, 0, 0, $amt, 0)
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

    # Optional cursor move (empty coords = act at current position, e.g. touchend)
    if ($parts[1] -ne '' -and $parts[2] -ne '') {
        $w = [WinInput]::GetSystemMetrics(0)
        $h = [WinInput]::GetSystemMetrics(1)
        $targetX = [int]($w * [double]$parts[1])
        $targetY = [int]($h * [double]$parts[2])
        [WinInput]::SetCursorPos($targetX, $targetY)
    }

    $btn = if ($parts.Length -gt 3) { $parts[3] } else { 'left' }

    if ($cmd -eq 'click') {
        if ($btn -eq 'right') { [WinInput]::mouse_event(0x0008, 0, 0, 0, 0); Start-Sleep -Milliseconds 20; [WinInput]::mouse_event(0x0010, 0, 0, 0, 0) }
        else { [WinInput]::mouse_event(0x0002, 0, 0, 0, 0); Start-Sleep -Milliseconds 20; [WinInput]::mouse_event(0x0004, 0, 0, 0, 0) }
    } elseif ($cmd -eq 'down') {
        if ($btn -eq 'right') { [WinInput]::mouse_event(0x0008, 0, 0, 0, 0) } else { [WinInput]::mouse_event(0x0002, 0, 0, 0, 0) }
    } elseif ($cmd -eq 'up') {
        if ($btn -eq 'right') { [WinInput]::mouse_event(0x0010, 0, 0, 0, 0) } else { [WinInput]::mouse_event(0x0004, 0, 0, 0, 0) }
    }
}
`;

        try {
            this.ps = spawn('powershell', ['-NoProfile', '-NonInteractive', '-Command', psScript]);
            this.ps.stderr.on('data', (d) => console.error('[OSInput PowerShell Warning]:', d.toString()));
            this.ps.on('exit', () => {
                console.log('[-] OSInput PowerShell process closed.');
                this.ps = null;
            });
        } catch (e) {
            console.error('[OSInput Init Error]:', e);
        }
    }

    _write(line) {
        if (this.ps && this.ps.stdin.writable) this.ps.stdin.write(line + '\n');
    }

    move(x, y) { this._write(`move;${num(x)};${num(y)}`); }
    click(x, y, button = 'left') { this._write(`click;${num(x)};${num(y)};${button}`); }
    down(x, y, button = 'left') { this._write(`down;${num(x)};${num(y)};${button}`); }
    up(x, y, button = 'left') { this._write(`up;${num(x)};${num(y)};${button}`); }
    scroll(amount) { this._write(`scroll;${Math.round(amount)}`); }
    key(sendKeysStr) { if (sendKeysStr) this._write(`key;${sendKeysStr}`); }

    keyDown(code) { const vk = VK[code]; if (vk === undefined) return; this._write(`kd;${vk};${EXTENDED.has(code) ? 1 : 0}`); }
    keyUp(code) { const vk = VK[code]; if (vk === undefined) return; this._write(`ku;${vk};${EXTENDED.has(code) ? 1 : 0}`); }

    // Run a one-off PowerShell command (used for cursor hide/show)
    _runPS(script) {
        if (process.platform !== 'win32') return;
        try {
            const p = spawn('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true });
            p.stderr.on('data', (d) => console.error('[OSInput cursor]:', d.toString()));
        } catch (e) {
            console.error('[OSInput cursor error]:', e);
        }
    }

    // Make the host's system cursor invisible (all standard cursor types).
    hideCursor() {
        this._runPS(`
Add-Type -Name CurH -Namespace Win -MemberDefinition @"
[DllImport("user32.dll")] public static extern IntPtr CreateCursor(IntPtr hInst, int xHot, int yHot, int nWidth, int nHeight, byte[] pvANDPlane, byte[] pvXORPlane);
[DllImport("user32.dll")] public static extern bool SetSystemCursor(IntPtr hcur, uint id);
"@
$ids = 32512,32513,32514,32515,32516,32640,32641,32642,32643,32644,32645,32646,32648,32649,32650,32651
$w=32; $h=32; $n=[int]($w*$h/8)
$and = New-Object byte[] $n
$xor = New-Object byte[] $n
for($i=0;$i -lt $n;$i++){ $and[$i]=0xFF; $xor[$i]=0x00 }
foreach($id in $ids){
  $c=[Win.CurH]::CreateCursor([IntPtr]::Zero,0,0,$w,$h,$and,$xor)
  if($c -ne [IntPtr]::Zero){ [void][Win.CurH]::SetSystemCursor($c,[uint32]$id) }
}
`);
    }

    // Restore all default system cursors (reloads them from Windows settings).
    showCursor() {
        this._runPS(`
Add-Type -Name CurS -Namespace Win2 -MemberDefinition @"
[DllImport("user32.dll")] public static extern bool SystemParametersInfo(uint uiAction, uint uiParam, IntPtr pvParam, uint fWinIni);
"@
[void][Win2.CurS]::SystemParametersInfo(0x0057,0,[IntPtr]::Zero,0)
`);
    }

    // Single entry point: routes any remote input event to the host OS
    handleEvent(d) {
        if (!d || !d.type) return;
        switch (d.type) {
            case 'mousemove':
            case 'touchmove':
                this.move(d.xPercent, d.yPercent); break;
            case 'click':
                this.click(d.xPercent, d.yPercent, d.button || 'left'); break;
            case 'mousedown':
            case 'touchstart':
                this.down(d.xPercent, d.yPercent, d.button || 'left'); break;
            case 'mouseup':
            case 'touchend':
                this.up(d.xPercent, d.yPercent, d.button || 'left'); break;
            case 'scroll':
                this.scroll(Math.max(-600, Math.min(600, -(d.deltaY || 0)))); break;
            case 'keydown':
                this.keyDown(d.code); break;
            case 'keyup':
                this.keyUp(d.code); break;
        }
    }
}

module.exports = new OSInputController();
