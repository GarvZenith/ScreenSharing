/**
 * StreamLink Host - Electron main process
 *
 * Opens the Host control window, manages multi-display desktop + loopback audio capture,
 * injects OS input (mouse, touchpad relative deltas, Unicode text, combos, scroll),
 * syncs clipboard, displays QR pairing code, and runs persistently in the system tray.
 */

const { app, BrowserWindow, ipcMain, desktopCapturer, session, Tray, Menu, nativeImage, dialog, screen, clipboard, powerSaveBlocker } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFile } = require('child_process');
const { promisify } = require('util');
const osInput = require('./os-input');
const clipSync = require('./clipboard-sync');
const uacBridge = require('./uac-bridge');
const defaultConfig = require('./config');
const { autoUpdater } = require('electron-updater');

const execFileAsync = promisify(execFile);

// Small tray icon (embedded so no extra file needed)
const TRAY_ICON = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAApklEQVR4nGNgGOmAEZ+kxd4f/6lhyQlnDpz2YJWglsXEOISJXpbjMpuJkAJaOwIjBOgN4A6gh++x2TV4QmDEOoCFGEVXQrXIMlxn9TWCaoZGCMAAMT5iYCAtxAY8BEYdMOoAknIBueUBPjA0QoDY/E8OGPAQGHAHkJQIYQBfYiQ1uuAhgK/pTG2AbBdZIUDNRImSBugRCuh2YCRCWjoCm9kD3jUbBQAmYjHvkrut8QAAAABJRU5ErkJggg==';

let win = null;
let viewerWin = null;
let tray = null;
let isQuitting = false;
let selectedSourceId = null;
let selectedAudioEnabled = true;

function getDeviceId() {
    const file = path.join(app.getPath('userData'), 'device-id.json');
    try {
        if (fs.existsSync(file)) {
            const d = JSON.parse(fs.readFileSync(file, 'utf-8'));
            if (d && /^\d{6}$/.test(String(d.id))) return String(d.id);
        }
    } catch (e) {}
    const id = String(Math.floor(100000 + Math.random() * 900000));
    try { fs.writeFileSync(file, JSON.stringify({ id })); } catch (e) {}
    return id;
}

function getHostConfigPath() {
    return path.join(app.getPath('userData'), 'host-config.json');
}

function loadHostConfig() {
    const base = {
        serverUrl: process.env.STREAMLINK_SERVER_URL || defaultConfig.SERVER_URL,
        fleetKey: (process.env.STREAMLINK_FLEET_KEY || 'STREAMLINK-HOME').toUpperCase(),
        deviceName: os.hostname() || 'Windows PC',
        remoteControlEnabled: true,
        audioEnabled: true,
        clipboardSyncEnabled: true
    };
    if (process.env.STREAMLINK_SERVER_URL) return base;
    try {
        const p = getHostConfigPath();
        if (fs.existsSync(p)) {
            const saved = JSON.parse(fs.readFileSync(p, 'utf-8'));
            return { ...base, ...saved };
        }
    } catch (e) {}
    return base;
}

function saveHostConfig(partial) {
    const next = { ...loadHostConfig(), ...partial };
    if (next.fleetKey) next.fleetKey = String(next.fleetKey).trim().toUpperCase();
    try {
        fs.writeFileSync(getHostConfigPath(), JSON.stringify(next, null, 2));
    } catch (e) {}
    return next;
}

ipcMain.handle('get-device-id', () => getDeviceId());
ipcMain.handle('get-lan-ip', () => {
    const ifaces = os.networkInterfaces();
    for (const k of Object.keys(ifaces)) {
        for (const a of (ifaces[k] || [])) {
            if (a.family === 'IPv4' && !a.internal) return a.address;
        }
    }
    return null;
});
ipcMain.handle('get-host-config', () => loadHostConfig());
ipcMain.handle('save-host-config', (_e, partial) => {
    const cfg = saveHostConfig(partial || {});
    if (typeof cfg.remoteControlEnabled === 'boolean') osInput.setEnabled(cfg.remoteControlEnabled);
    if (typeof cfg.audioEnabled === 'boolean') selectedAudioEnabled = cfg.audioEnabled;
    return cfg;
});

ipcMain.handle('get-displays', async () => {
    const displays = screen.getAllDisplays();
    const primaryId = screen.getPrimaryDisplay().id;
    let sources = [];
    try {
        sources = await desktopCapturer.getSources({ types: ['screen'] });
    } catch (e) {}

    return displays.map((d, idx) => {
        const match = sources.find((s) => String(s.display_id) === String(d.id)) || sources[idx];
        const scale = d.scaleFactor || 1;
        const physW = Math.round(d.size.width * scale);
        const physH = Math.round(d.size.height * scale);
        const bounds = {
            x: Math.round(d.bounds.x * scale),
            y: Math.round(d.bounds.y * scale),
            width: physW,
            height: physH
        };
        return {
            index: idx,
            displayId: String(d.id),
            sourceId: match ? match.id : null,
            label: `Display ${idx + 1} (${physW}x${physH})${d.id === primaryId ? ' • Primary' : ''}`,
            width: physW,
            height: physH,
            logicalWidth: d.size.width,
            logicalHeight: d.size.height,
            scaleFactor: scale,
            isPrimary: d.id === primaryId,
            bounds
        };
    });
});

ipcMain.handle('set-active-display', (_e, { sourceId, bounds, audioEnabled }) => {
    if (sourceId) selectedSourceId = sourceId;
    if (typeof audioEnabled === 'boolean') selectedAudioEnabled = audioEnabled;
    if (bounds) osInput.setDisplayBounds(bounds);
    return true;
});

ipcMain.handle('set-remote-control-enabled', (_e, enabled) => {
    osInput.setEnabled(Boolean(enabled));
    saveHostConfig({ remoteControlEnabled: Boolean(enabled) });
    return Boolean(enabled);
});

ipcMain.handle('read-clipboard', () => {
    try { return clipboard.readText() || ''; } catch (e) { return ''; }
});

ipcMain.handle('write-clipboard', (_e, text) => {
    try { clipboard.writeText(String(text || '')); return true; } catch (e) { return false; }
});

ipcMain.handle('read-clipboard-snapshot', () => clipSync.readClipboardSnapshot(clipboard));

ipcMain.handle('write-clipboard-image', (_e, pngBase64) => {
    try {
        const buf = Buffer.from(String(pngBase64 || ''), 'base64');
        const img = nativeImage.createFromBuffer(buf);
        if (img.isEmpty()) return false;
        clipboard.writeImage(img);
        return true;
    } catch (_) { return false; }
});

ipcMain.handle('write-clipboard-files', async (_e, filePaths) => {
    return clipSync.writeClipboardFiles(filePaths);
});

ipcMain.handle('uac-status', () => uacBridge.getUacStatus());
ipcMain.handle('uac-capture', () => uacBridge.captureUacFrameDataUrl());
ipcMain.handle('uac-action', (_e, payload) => {
    const p = payload || {};
    return uacBridge.sendUacDecision(p.action, p.xPercent, p.yPercent);
});

ipcMain.handle('open-viewer-window', (_e, url) => {
    const targetUrl = url || loadHostConfig().serverUrl;
    if (viewerWin && !viewerWin.isDestroyed()) {
        viewerWin.loadURL(targetUrl);
        viewerWin.show();
        viewerWin.focus();
        return;
    }
    viewerWin = new BrowserWindow({
        width: 1200,
        height: 820,
        title: 'StreamLink Pro — Remote Viewer',
        webPreferences: {
            nodeIntegration: false,
            contextIsolation: true
        }
    });
    viewerWin.setMenuBarVisibility(false);
    viewerWin.loadURL(targetUrl);
    viewerWin.on('closed', () => { viewerWin = null; });
});

// ---- ADB USB Dead-Screen Provisioner ----
function findAdbBinary() {
    const candidates = [
        path.join(__dirname, '..', 'tools', 'adb.exe'),
        path.join(process.env.LOCALAPPDATA || '', 'Android', 'Sdk', 'platform-tools', 'adb.exe'),
        'C:\\Android\\platform-tools\\adb.exe',
        'adb'
    ];
    for (const c of candidates) {
        if (c === 'adb' || fs.existsSync(c)) return c;
    }
    return 'adb';
}

function findAgentApk() {
    const candidates = [
        path.join(__dirname, '..', 'releases', 'streamlink-agent.apk'),
        path.join(process.resourcesPath || '', 'streamlink-agent.apk'),
        path.join(__dirname, '..', 'releases', 'streamlink-agent-debug.apk')
    ];
    return candidates.find((c) => c && fs.existsSync(c)) || null;
}

async function runAdb(adbBin, args, timeout = 25000) {
    const { stdout, stderr } = await execFileAsync(adbBin, args, { timeout, windowsHide: true });
    return (stdout || '') + (stderr ? `\n${stderr}` : '');
}

ipcMain.handle('adb-scan', async () => {
    const adbBin = findAdbBinary();
    const apkPath = findAgentApk();
    try {
        const raw = await runAdb(adbBin, ['devices', '-l'], 10000);
        const lines = raw.split(/\r?\n/).slice(1).map((l) => l.trim()).filter(Boolean);
        const devices = [];
        for (const line of lines) {
            const parts = line.split(/\s+/);
            const serial = parts[0];
            const state = parts[1];
            if (!serial || !state) continue;
            const info = { serial, state, model: serial, androidVersion: '-', resolution: '-', agentInstalled: false, accessibilityOn: false };
            if (state === 'device') {
                try { info.model = (await runAdb(adbBin, ['-s', serial, 'shell', 'getprop', 'ro.product.model'], 5000)).trim() || serial; } catch (_) {}
                try { info.androidVersion = (await runAdb(adbBin, ['-s', serial, 'shell', 'getprop', 'ro.build.version.release'], 5000)).trim() || '-'; } catch (_) {}
                try { info.resolution = (await runAdb(adbBin, ['-s', serial, 'shell', 'wm', 'size'], 5000)).replace('Physical size:', '').trim() || '-'; } catch (_) {}
                try {
                    const pkg = await runAdb(adbBin, ['-s', serial, 'shell', 'pm', 'path', 'com.streamlink.agent'], 5000);
                    info.agentInstalled = pkg.includes('package:');
                } catch (_) {}
                try {
                    const acc = await runAdb(adbBin, ['-s', serial, 'shell', 'settings', 'get', 'secure', 'enabled_accessibility_services'], 5000);
                    info.accessibilityOn = acc.includes('com.streamlink.agent');
                } catch (_) {}
            }
            devices.push(info);
        }
        return { ok: true, adbFound: true, apkPath, devices };
    } catch (e) {
        return { ok: false, adbFound: false, apkPath, error: e.message || 'ADB not found in PATH or Android SDK.', devices: [] };
    }
});

ipcMain.handle('adb-provision-agent', async (_e, { serial, fleetKey, serverUrl }) => {
    if (!serial || !/^[A-Za-z0-9.:_-]+$/.test(serial)) return { ok: false, log: 'Invalid serial.' };
    const adbBin = findAdbBinary();
    const apkPath = findAgentApk();
    if (!apkPath) return { ok: false, log: 'Agent APK not found in releases/streamlink-agent.apk.' };
    const logs = [];
    try {
        logs.push(`Installing ${path.basename(apkPath)} on ${serial}...`);
        logs.push((await runAdb(adbBin, ['-s', serial, 'install', '-r', '-g', apkPath], 60000)).trim());

        const opCmds = [
            { name: 'PROJECT_MEDIA', args: ['-s', serial, 'shell', 'cmd', 'appops', 'set', 'com.streamlink.agent', 'PROJECT_MEDIA', 'allow'] },
            { name: 'SYSTEM_ALERT_WINDOW', args: ['-s', serial, 'shell', 'cmd', 'appops', 'set', 'com.streamlink.agent', 'SYSTEM_ALERT_WINDOW', 'allow'] },
            { name: 'ACCESS_RESTRICTED_SETTINGS', args: ['-s', serial, 'shell', 'cmd', 'appops', 'set', 'com.streamlink.agent', 'ACCESS_RESTRICTED_SETTINGS', 'allow'] },
            { name: 'MAIN_PROJECT_MEDIA', args: ['-s', serial, 'shell', 'cmd', 'appops', 'set', 'com.streamlink.android', 'PROJECT_MEDIA', 'allow'] },
            { name: 'MAIN_ACCESS_RESTRICTED_SETTINGS', args: ['-s', serial, 'shell', 'cmd', 'appops', 'set', 'com.streamlink.android', 'ACCESS_RESTRICTED_SETTINGS', 'allow'] },
            { name: 'RUN_IN_BACKGROUND', args: ['-s', serial, 'shell', 'cmd', 'appops', 'set', 'com.streamlink.agent', 'RUN_IN_BACKGROUND', 'allow'] },
            { name: 'RUN_ANY_IN_BACKGROUND', args: ['-s', serial, 'shell', 'cmd', 'appops', 'set', 'com.streamlink.agent', 'RUN_ANY_IN_BACKGROUND', 'allow'] },
            { name: 'deviceidle whitelist', args: ['-s', serial, 'shell', 'dumpsys', 'deviceidle', 'whitelist', '+com.streamlink.agent'] }
        ];
        let appOpsRestricted = false;
        for (const cmd of opCmds) {
            try {
                await runAdb(adbBin, cmd.args, 8000);
            } catch (opErr) {
                const msg = (opErr && opErr.message) ? opErr.message : String(opErr);
                if (msg.includes('MANAGE_APP_OPS_MODES') || msg.includes('SecurityException')) {
                    appOpsRestricted = true;
                    logs.push(`Note: ${cmd.name} skipped by Android (${msg.split('\n')[0]}).`);
                } else {
                    logs.push(`Note: ${cmd.name} -> ${msg.split('\n')[0]}`);
                }
            }
        }
        if (appOpsRestricted) {
            logs.push('Android 14/15 hint: Enable "Disable permission monitoring" in Developer Options to allow automated AppOps grants over ADB.');
        }

        // Preserve existing enabled accessibility services and append both StreamLink Agent and Main App Accessibility
        try {
            const cur = (await runAdb(adbBin, ['-s', serial, 'shell', 'settings', 'get', 'secure', 'enabled_accessibility_services'], 5000)).trim();
            const parts = (cur && cur !== 'null') ? cur.split(':').filter(Boolean) : [];
            const agentComp = 'com.streamlink.agent/.AgentAccessibilityService';
            const mainComp = 'com.streamlink.android/.input.RemoteInputAccessibilityService';
            if (!parts.includes(agentComp)) parts.push(agentComp);
            try {
                const mainPkg = await runAdb(adbBin, ['-s', serial, 'shell', 'pm', 'path', 'com.streamlink.android'], 5000);
                if (mainPkg.includes('package:') && !parts.includes(mainComp)) parts.push(mainComp);
            } catch (_) {}
            const nextVal = parts.join(':');
            await runAdb(adbBin, ['-s', serial, 'shell', 'settings', 'put', 'secure', 'enabled_accessibility_services', nextVal], 5000);
            await runAdb(adbBin, ['-s', serial, 'shell', 'settings', 'put', 'secure', 'accessibility_enabled', '1'], 5000);
            logs.push('Accessibility & permissions configured over USB for Agent & Main App.');
        } catch (err) {
            logs.push(`Accessibility note: ${err.message}`);
        }

        const fKey = String(fleetKey || 'STREAMLINK-HOME').trim().toUpperCase();
        const sUrl = String(serverUrl || defaultConfig.SERVER_URL).trim().replace(/\/+$/, '');
        try {
            await runAdb(adbBin, [
                '-s', serial, 'shell', 'am', 'start-foreground-service',
                '-n', 'com.streamlink.agent/.AgentForegroundService',
                '--es', 'fleetKey', fKey,
                '--es', 'serverUrl', sUrl
            ], 8000);
        } catch (_) {
            await runAdb(adbBin, [
                '-s', serial, 'shell', 'am', 'startservice',
                '-n', 'com.streamlink.agent/.AgentForegroundService',
                '--es', 'fleetKey', fKey,
                '--es', 'serverUrl', sUrl
            ], 8000);
        }
        logs.push(`Agent background service started! Fleet Key=${fKey}`);
        return { ok: true, log: logs.join('\n') };
    } catch (e) {
        logs.push(`Error: ${e.message}`);
        return { ok: false, log: logs.join('\n') };
    }
});

ipcMain.handle('adb-screencap', async (_e, serial) => {
    if (!serial || !/^[A-Za-z0-9.:_-]+$/.test(serial)) return { ok: false };
    const adbBin = findAdbBinary();
    try {
        const buf = await new Promise((resolve, reject) => {
            execFile(adbBin, ['-s', serial, 'exec-out', 'screencap', '-p'], { encoding: 'buffer', maxBuffer: 25 * 1024 * 1024, timeout: 10000, windowsHide: true }, (err, stdout) => {
                if (err) reject(err); else resolve(stdout);
            });
        });
        return { ok: true, dataUrl: 'data:image/png;base64,' + buf.toString('base64') };
    } catch (e) {
        return { ok: false, error: e.message };
    }
});

ipcMain.handle('adb-input', async (_e, { serial, type, x, y, keycode, text }) => {
    if (!serial || !/^[A-Za-z0-9.:_-]+$/.test(serial)) return false;
    const adbBin = findAdbBinary();
    try {
        if (type === 'tap') await runAdb(adbBin, ['-s', serial, 'shell', 'input', 'tap', String(Math.round(x)), String(Math.round(y))], 4000);
        else if (type === 'key') await runAdb(adbBin, ['-s', serial, 'shell', 'input', 'keyevent', String(keycode)], 4000);
        else if (type === 'text' && text) await runAdb(adbBin, ['-s', serial, 'shell', 'input', 'text', String(text).replace(/\s/g, '%s')], 5000);
        return true;
    } catch (_) { return false; }
});

function createWindow(startHidden = false) {
    win = new BrowserWindow({
        width: 1120,
        height: 760,
        show: !startHidden,
        resizable: true,
        minWidth: 900,
        minHeight: 620,
        title: 'StreamLink Pro — Desktop Suite',
        webPreferences: {
            nodeIntegration: true,
            contextIsolation: false,
            backgroundThrottling: false
        }
    });
    win.setMenuBarVisibility(false);
    win.loadFile(path.join(__dirname, 'renderer', 'host.html'));

    win.on('close', (e) => {
        if (!isQuitting) {
            e.preventDefault();
            if (win.isFullScreen()) {
                try { win.setFullScreen(false); } catch (_) {}
            }
            win.hide();
        }
    });

    // Guarantee Escape / F11 ALWAYS exits fullscreen (even if a button or video element holds focus)
    // And intercept Electron-swallowed OS/app shortcuts while remote viewer keyboard capture is active.
    win.webContents.on('before-input-event', (event, input) => {
        if (!win || win.isDestroyed()) return;
        const isDown = input.type === 'keyDown';
        const isUp = input.type === 'keyUp';
        if (isDown && win.isFullScreen() && !input.control && !input.alt && !input.shift && !input.meta && (input.key === 'Escape' || input.key === 'F11')) {
            event.preventDefault();
            try { win.setFullScreen(false); } catch (_) {}
            try { win.webContents.send('force-exit-fullscreen'); } catch (_) {}
            return;
        }
        if (win.isFocused() && viewerKeyboardCaptureActive && (isDown || isUp)) {
            const code = input.code || '';
            const key = input.key || '';
            const isInterceptedShortcut =
                (input.alt && (code === 'F4' || code === 'Tab' || code === 'ArrowLeft' || code === 'ArrowRight')) ||
                (input.control && ['KeyW', 'KeyR', 'KeyQ', 'KeyN', 'KeyP', 'KeyH', 'KeyM', 'Digit0', 'Equal', 'Minus', 'Tab', 'KeyI'].includes(code)) ||
                (input.meta) ||
                code === 'MetaLeft' || code === 'MetaRight' ||
                code === 'F5' || code === 'F12' ||
                (code === 'F11' && !win.isFullScreen());

            if (isInterceptedShortcut) {
                event.preventDefault();
                try {
                    win.webContents.send('remote-key-event', {
                        type: isDown ? 'keydown' : 'keyup',
                        key,
                        code,
                        ctrlKey: Boolean(input.control),
                        altKey: Boolean(input.alt),
                        shiftKey: Boolean(input.shift),
                        metaKey: Boolean(input.meta)
                    });
                } catch (_) {}
            }
        }
    });

    win.on('blur', () => {
        viewerKeyboardCaptureActive = false;
        if (win && !win.isDestroyed()) {
            try { win.webContents.send('viewer-window-blur'); } catch (_) {}
        }
    });

    win.on('focus', () => {
        if (win && !win.isDestroyed()) {
            try { win.webContents.send('viewer-window-focus'); } catch (_) {}
        }
    });

    const emitFs = (isFs) => {
        if (win && !win.isDestroyed()) {
            try { win.webContents.send('fullscreen-state', Boolean(isFs)); } catch (_) {}
        }
    };
    win.on('enter-full-screen', () => emitFs(true));
    win.on('leave-full-screen', () => emitFs(false));
    win.on('enter-html-full-screen', () => emitFs(true));
    win.on('leave-html-full-screen', () => emitFs(false));
}

function createTray() {
    try {
        const icon = nativeImage.createFromDataURL(TRAY_ICON);
        tray = new Tray(icon);
        const menu = Menu.buildFromTemplate([
            { label: 'Show StreamLink Host', click: () => { if (win) { win.show(); win.focus(); } } },
            { label: 'Open Remote Viewer', click: () => { if (win) win.webContents.send('open-viewer-request'); } },
            { type: 'separator' },
            {
                label: 'Quit StreamLink Host',
                click: () => {
                    isQuitting = true;
                    if (win && !win.isDestroyed()) {
                        win.webContents.send('host-quitting');
                    }
                    setTimeout(() => app.quit(), 250);
                }
            }
        ]);
        tray.setToolTip('StreamLink Host — Running in background');
        tray.setContextMenu(menu);
        tray.on('click', () => { if (win) { win.show(); win.focus(); } });
    } catch (e) {
        console.error('[Tray error]:', e);
    }
}

let displayBlockerId = null;
let appBlockerId = null;
let viewerKeyboardCaptureActive = false;

ipcMain.on('viewer-keyboard-active', (_e, active) => {
    viewerKeyboardCaptureActive = Boolean(active);
});

ipcMain.handle('get-system-volume', () => osInput.getVolume());

ipcMain.handle('get-input-health', () => ({
    enabled: Boolean(osInput.enabled),
    psAlive: osInput.isAlive(),
    psReady: Boolean(osInput.psReady),
    systemBridge: osInput.isSystemBridgeConnected()
}));

ipcMain.handle('exit-fullscreen', () => {
    if (win && !win.isDestroyed()) {
        try { if (win.isFullScreen()) win.setFullScreen(false); } catch (_) {}
        return false;
    }
    return false;
});

ipcMain.handle('set-fullscreen', (_e, flag) => {
    if (win && !win.isDestroyed()) {
        try { win.setFullScreen(Boolean(flag)); } catch (_) {}
        return win.isFullScreen();
    }
    return false;
});

ipcMain.handle('is-fullscreen', () => Boolean(win && !win.isDestroyed() && win.isFullScreen()));

ipcMain.handle('system-power', async (_e, payload) => {
    if (!osInput.enabled) {
        return { ok: false, error: 'Remote control is disabled on this PC.' };
    }
    const action = String((payload && payload.action) || '').trim().toLowerCase();
    const delaySec = payload && payload.delaySec !== undefined ? payload.delaySec : 5;
    const args = osInput.buildPowerArgs(action, delaySec);
    if (!args) return { ok: false, error: 'Invalid power action.' };
    if (process.platform !== 'win32') return { ok: false, error: 'Power actions only supported on Windows.' };
    try {
        await execFileAsync('shutdown', args, { timeout: 8000, windowsHide: true });
        return { ok: true, action, delaySec: Math.max(0, Math.min(300, Math.round(Number(delaySec) || 0))) };
    } catch (err) {
        return { ok: false, action, error: (err && err.message) ? err.message : String(err) };
    }
});

let lastInjectAckTs = 0;
ipcMain.on('inject', (_event, eventData) => {
    if (!eventData || !osInput.enabled) return;
    osInput.handleEvent(eventData);
    const t = eventData.type;
    if (win && !win.isDestroyed() && (t === 'mousedown' || t === 'touchstart' || t === 'click' || t === 'mousemove' || t === 'touchmove' || t === 'keydown' || t === 'text' || t === 'key_combo')) {
        const now = Date.now();
        if ((t !== 'mousemove' && t !== 'touchmove') || now - lastInjectAckTs > 200) {
            lastInjectAckTs = now;
            try {
                win.webContents.send('input-injected', {
                    type: t,
                    xPercent: eventData.xPercent,
                    yPercent: eventData.yPercent,
                    psAlive: osInput.isAlive(),
                    systemBridge: osInput.isSystemBridgeConnected(),
                    ts: now
                });
            } catch (_) {}
        }
    }
});

ipcMain.on('viewer-active', (_event, active) => {
    if (active) {
        if (displayBlockerId === null || !powerSaveBlocker.isStarted(displayBlockerId)) {
            displayBlockerId = powerSaveBlocker.start('prevent-display-sleep');
        }
    } else if (displayBlockerId !== null) {
        try { powerSaveBlocker.stop(displayBlockerId); } catch (_) {}
        displayBlockerId = null;
    }
});

ipcMain.handle('save-file', async (_event, { name, buffer }) => {
    if (win) { win.show(); win.focus(); }
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
        title: 'Save Received File',
        defaultPath: String(name || 'file')
    });
    if (canceled || !filePath) return null;
    fs.writeFileSync(filePath, Buffer.from(buffer));
    return filePath;
});

ipcMain.on('show-window', () => { if (win) { win.show(); win.focus(); } });
ipcMain.on('hide-window', () => { if (win && !isQuitting) win.hide(); });

const startBackground = process.argv.includes('--background') || process.argv.includes('--hidden');

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
    app.quit();
} else {
    app.on('second-instance', (_event, commandLine) => {
        if (Array.isArray(commandLine) && (commandLine.includes('--background') || commandLine.includes('--hidden'))) {
            return;
        }
        if (win) { win.show(); win.focus(); }
    });

    app.whenReady().then(() => {
        const session0Installed = fs.existsSync('C:\\ProgramData\\StreamLink\\Session0Service\\StreamLinkSession0Service.exe');
        try { app.setLoginItemSettings({ openAtLogin: !session0Installed, args: ['--background'] }); } catch (e) {}
        try { appBlockerId = powerSaveBlocker.start('prevent-app-suspension'); } catch (e) {}
        osInput.showCursor();

        const cfg = loadHostConfig();
        osInput.setEnabled(cfg.remoteControlEnabled);
        osInput.onVolumeState = (vol) => {
            if (win && !win.isDestroyed()) win.webContents.send('host-volume', vol);
        };
        osInput.onCursorPos = (pos) => {
            if (win && !win.isDestroyed()) win.webContents.send('host-cursor-pos', pos);
        };
        selectedAudioEnabled = cfg.audioEnabled;

        session.defaultSession.setDisplayMediaRequestHandler((_request, callback) => {
            desktopCapturer.getSources({ types: ['screen'] })
                .then((sources) => {
                    const picked = (selectedSourceId && sources.find((s) => s.id === selectedSourceId)) || sources[0];
                    callback({
                        video: picked,
                        audio: selectedAudioEnabled ? 'loopback' : undefined
                    });
                })
                .catch(() => callback({}));
        });

        createTray();
        createWindow(startBackground);

        try {
            autoUpdater.autoDownload = true;
            autoUpdater.autoInstallOnAppQuit = true;
            autoUpdater.checkForUpdatesAndNotify();
            setInterval(() => { try { autoUpdater.checkForUpdatesAndNotify(); } catch (e) {} }, 60 * 60 * 1000);
        } catch (e) {
            console.error('[autoUpdater]', e);
        }
    });
}

app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
    else if (win) win.show();
});

app.on('window-all-closed', () => {
    if (isQuitting) app.quit();
});

app.on('before-quit', () => {
    isQuitting = true;
    osInput.showCursor();
});
