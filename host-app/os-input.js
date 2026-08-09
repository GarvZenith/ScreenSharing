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
                this.key(buildSendKeys(d)); break;
            // 'keyup' ignored: SendKeys performs press + release in one call
        }
    }
}

module.exports = new OSInputController();
