const { app, BrowserWindow, ipcMain, desktopCapturer, session, Tray, Menu, nativeImage, screen, clipboard, dialog, powerSaveBlocker } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFile } = require('child_process');
const { promisify } = require('util');
const osInput = require('./os-input');
const clipSync = require('./clipboard-sync');
const uacBridge = require('./uac-bridge');
const { startSelfUpdater } = require('./self-updater');
const defaults = require('./config');

const execFileAsync = promisify(execFile);

const TRAY_ICON = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAApklEQVR4nGNgGOmAEZ+kxd4f/6lhyQlnDpz2YJWglsXEOISJXpbjMpuJkAJaOwIjBOgN4A6gh++x2TV4QmDEOoCFGEVXQrXIMlxn9TWCaoZGCMAAMT5iYCAtxAY8BEYdMOoAknIBueUBPjA0QoDY/E8OGPAQGHAHkJQIYQBfYiQ1uuAhgK/pTG2AbBdZIUDNRImSBugRCuh2YCRCWjoCm9kD3jUbBQAmYjHvkrut8QAAAABJRU5ErkJggg==';

let workerWin = null;
let tray = null;
let isQuitting = false;
let activeSourceId = null;
let activeAudioEnabled = true;

function parseArg(prefix) {
    const found = process.argv.find((a) => a.startsWith(prefix));
    return found ? found.slice(prefix.length).trim() : null;
}

const cliShowConfig = process.argv.includes('--configure');
const cliNoTray = process.argv.includes('--no-tray') || process.argv.includes('--service');
const cliFleetKey = parseArg('--fleet=');
const cliServerUrl = parseArg('--server=');
const cliName = parseArg('--name=');

function getSharedDataDir() {
    const progData = path.join(process.env.ProgramData || 'C:\\ProgramData', 'StreamLink', 'Service');
    try {
        fs.mkdirSync(progData, { recursive: true });
        const probe = path.join(progData, '.write-probe');
        fs.writeFileSync(probe, '1');
        fs.unlinkSync(probe);
        return progData;
    } catch (_) {
        return app.getPath('userData');
    }
}

function getDataFile(name) {
    const dir = getSharedDataDir();
    const target = path.join(dir, name);
    if (dir !== app.getPath('userData') && !fs.existsSync(target)) {
        const legacy = path.join(app.getPath('userData'), name);
        try {
            if (fs.existsSync(legacy)) fs.copyFileSync(legacy, target);
        } catch (_) {}
    }
    return target;
}

function getDeviceId() {
    const file = getDataFile('service-device-id.json');
    try {
        if (fs.existsSync(file)) {
            const d = JSON.parse(fs.readFileSync(file, 'utf-8'));
            if (d && /^\d{6}$/.test(String(d.id))) return String(d.id);
        }
    } catch (_) {}
    const id = String(Math.floor(100000 + Math.random() * 900000));
    try { fs.writeFileSync(file, JSON.stringify({ id })); } catch (_) {}
    return id;
}

function loadConfig() {
    const base = {
        serverUrl: cliServerUrl || process.env.STREAMLINK_SERVER_URL || defaults.SERVER_URL,
        fleetKey: (cliFleetKey || process.env.STREAMLINK_FLEET_KEY || defaults.DEFAULT_FLEET_KEY).toUpperCase(),
        deviceName: cliName || `${os.hostname() || 'Windows'} Service`,
        audioEnabled: true,
        clipboardSyncEnabled: true,
        autoStart: true
    };
    try {
        const p = getDataFile('service-config.json');
        if (fs.existsSync(p)) {
            const saved = JSON.parse(fs.readFileSync(p, 'utf-8'));
            const merged = { ...base, ...saved };
            if (cliServerUrl || process.env.STREAMLINK_SERVER_URL) merged.serverUrl = base.serverUrl;
            if (cliFleetKey || process.env.STREAMLINK_FLEET_KEY) merged.fleetKey = base.fleetKey;
            if (cliName) merged.deviceName = cliName;
            return merged;
        }
    } catch (_) {}
    return base;
}

function saveConfig(partial) {
    const next = { ...loadConfig(), ...partial };
    if (next.fleetKey) next.fleetKey = String(next.fleetKey).trim().toUpperCase();
    try {
        fs.writeFileSync(getDataFile('service-config.json'), JSON.stringify(next, null, 2));
    } catch (_) {}
    if (typeof next.autoStart === 'boolean') {
        const launchExe = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
        try { app.setLoginItemSettings({ openAtLogin: next.autoStart, path: launchExe, args: ['--service'] }); } catch (_) {}
    }
    return next;
}

ipcMain.handle('svc-get-device-id', () => getDeviceId());
ipcMain.handle('svc-get-lan-ip', () => {
    const ifaces = os.networkInterfaces();
    for (const k of Object.keys(ifaces)) {
        for (const a of (ifaces[k] || [])) {
            if (a.family === 'IPv4' && !a.internal) return a.address;
        }
    }
    return null;
});
ipcMain.handle('svc-get-config', () => loadConfig());
ipcMain.handle('svc-save-config', (_e, partial) => saveConfig(partial || {}));

ipcMain.handle('svc-get-displays', async () => {
    const displays = screen.getAllDisplays();
    const primaryId = screen.getPrimaryDisplay().id;
    let sources = [];
    try { sources = await desktopCapturer.getSources({ types: ['screen'] }); } catch (_) {}
    return displays.map((d, idx) => {
        const match = sources.find((s) => String(s.display_id) === String(d.id)) || sources[idx];
        const scale = d.scaleFactor || 1;
        const physW = Math.round(d.size.width * scale);
        const physH = Math.round(d.size.height * scale);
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
            bounds: { x: Math.round(d.bounds.x * scale), y: Math.round(d.bounds.y * scale), width: physW, height: physH }
        };
    });
});

ipcMain.handle('svc-set-display', (_e, { sourceId, bounds, audioEnabled }) => {
    if (sourceId) activeSourceId = sourceId;
    if (typeof audioEnabled === 'boolean') activeAudioEnabled = audioEnabled;
    if (bounds) osInput.setDisplayBounds(bounds);
    return true;
});

ipcMain.handle('svc-read-clipboard', () => {
    try { return clipboard.readText() || ''; } catch (_) { return ''; }
});
ipcMain.handle('svc-write-clipboard', (_e, t) => {
    try { clipboard.writeText(String(t || '')); return true; } catch (_) { return false; }
});
ipcMain.handle('svc-read-clipboard-snapshot', () => clipSync.readClipboardSnapshot(clipboard));
ipcMain.handle('svc-write-clipboard-image', (_e, pngBase64) => {
    try {
        const buf = Buffer.from(String(pngBase64 || ''), 'base64');
        const img = nativeImage.createFromBuffer(buf);
        if (img.isEmpty()) return false;
        clipboard.writeImage(img);
        return true;
    } catch (_) { return false; }
});
ipcMain.handle('svc-write-clipboard-files', (_e, filePaths) => clipSync.writeClipboardFiles(filePaths));
ipcMain.handle('svc-uac-status', () => uacBridge.getUacStatus());
ipcMain.handle('svc-uac-capture', () => uacBridge.captureUacFrameDataUrl());
ipcMain.handle('svc-uac-action', (_e, payload) => {
    const p = payload || {};
    return uacBridge.sendUacDecision(p.action, p.xPercent, p.yPercent);
});
ipcMain.handle('svc-save-file', async (_e, { name, buffer }) => {
    try {
        const safeName = path.basename(name || 'received.bin');
        const outDir = app.getPath('downloads');
        const dest = path.join(outDir, `${Date.now()}_${safeName}`);
        fs.writeFileSync(dest, Buffer.from(buffer));
        return dest;
    } catch (_) { return null; }
});

let svcDisplayBlockerId = null;
ipcMain.handle('svc-get-volume', () => osInput.getVolume());
ipcMain.handle('svc-get-input-health', () => ({
    enabled: Boolean(osInput.enabled),
    psAlive: osInput.isAlive(),
    psReady: Boolean(osInput.psReady),
    systemBridge: osInput.isSystemBridgeConnected()
}));
ipcMain.handle('svc-system-power', async (_e, payload) => {
    if (!osInput.enabled) return { ok: false, error: 'Remote control is disabled.' };
    const action = String((payload && payload.action) || '').trim().toLowerCase();
    const delaySec = payload && payload.delaySec !== undefined ? payload.delaySec : 5;
    const args = osInput.buildPowerArgs(action, delaySec);
    if (!args) return { ok: false, error: 'Invalid power action.' };
    if (process.platform !== 'win32') return { ok: false, error: 'Windows only.' };
    try {
        await execFileAsync('shutdown', args, { timeout: 8000, windowsHide: true });
        return { ok: true, action, delaySec: Math.max(0, Math.min(300, Math.round(Number(delaySec) || 0))) };
    } catch (err) {
        return { ok: false, action, error: (err && err.message) ? err.message : String(err) };
    }
});

let svcLastAckTs = 0;
ipcMain.on('svc-inject', (_e, eventData) => {
    if (!eventData || !osInput.enabled) return;
    osInput.handleEvent(eventData);
    const t = eventData.type;
    if (workerWin && !workerWin.isDestroyed() && (t === 'mousedown' || t === 'touchstart' || t === 'click' || t === 'mousemove' || t === 'touchmove' || t === 'keydown' || t === 'text' || t === 'key_combo')) {
        const now = Date.now();
        if ((t !== 'mousemove' && t !== 'touchmove') || now - svcLastAckTs > 200) {
            svcLastAckTs = now;
            try {
                workerWin.webContents.send('svc-input-injected', {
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
ipcMain.on('svc-viewer-active', (_e, active) => {
    if (active) {
        if (svcDisplayBlockerId === null || !powerSaveBlocker.isStarted(svcDisplayBlockerId)) {
            svcDisplayBlockerId = powerSaveBlocker.start('prevent-display-sleep');
        }
    } else if (svcDisplayBlockerId !== null) {
        try { powerSaveBlocker.stop(svcDisplayBlockerId); } catch (_) {}
        svcDisplayBlockerId = null;
    }
});
ipcMain.on('svc-hide', () => { if (workerWin && !workerWin.isDestroyed()) workerWin.hide(); });
ipcMain.on('svc-status', (_e, statusText) => {
    console.log('[SVC]', statusText);
    if (tray) tray.setToolTip(`StreamLink Service — ${statusText}`);
});

function createWorkerWindow() {
    workerWin = new BrowserWindow({
        width: 440,
        height: 540,
        show: cliShowConfig,
        skipTaskbar: !cliShowConfig,
        title: 'StreamLink Background Service',
        webPreferences: {
            nodeIntegration: true,
            contextIsolation: false,
            backgroundThrottling: false
        }
    });
    workerWin.setMenuBarVisibility(false);
    workerWin.loadFile(path.join(__dirname, 'worker.html'));
    workerWin.on('close', (e) => {
        if (!isQuitting) {
            e.preventDefault();
            workerWin.hide();
        }
    });
}

function createTray() {
    const icon = nativeImage.createFromDataURL(TRAY_ICON);
    tray = new Tray(icon);
    tray.setToolTip('StreamLink Background Service (Running)');
    tray.setContextMenu(Menu.buildFromTemplate([
        { label: `Service ID: ${getDeviceId()}`, enabled: false },
        { label: `Fleet Key: ${loadConfig().fleetKey}`, enabled: false },
        { type: 'separator' },
        { label: 'Service Settings...', click: () => { if (workerWin) { workerWin.show(); workerWin.focus(); } } },
        { label: 'Quit Background Service', click: () => {
            isQuitting = true;
            if (workerWin && !workerWin.isDestroyed()) workerWin.webContents.send('svc-quitting');
            setTimeout(() => { try { osInput.destroy(); } catch (_) {} app.quit(); }, 300);
        }}
    ]));
    tray.on('double-click', () => { if (workerWin) { workerWin.show(); workerWin.focus(); } });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
    app.quit();
} else {
    app.on('second-instance', (_event, commandLine) => {
        if (Array.isArray(commandLine) && commandLine.includes('--configure')) {
            if (workerWin) { workerWin.show(); workerWin.focus(); }
        }
    });

    app.whenReady().then(() => {
        try { powerSaveBlocker.start('prevent-app-suspension'); } catch (_) {}
        osInput.showCursor();
        osInput.onVolumeState = (vol) => {
            if (workerWin && !workerWin.isDestroyed()) workerWin.webContents.send('svc-volume', vol);
        };
        osInput.onCursorPos = (pos) => {
            if (workerWin && !workerWin.isDestroyed()) workerWin.webContents.send('svc-cursor-pos', pos);
        };
        // Apply auto-start by default on first run
        const cfg = loadConfig();
        const session0Installed = fs.existsSync('C:\\ProgramData\\StreamLink\\Session0Service\\StreamLinkSession0Service.exe');
        if (app.isPackaged) {
            const launchExe = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
            try { app.setLoginItemSettings({ openAtLogin: Boolean(cfg.autoStart && !session0Installed), path: launchExe, args: ['--service'] }); } catch (_) {}
        }

        session.defaultSession.setDisplayMediaRequestHandler(async (_req, cb) => {
            try {
                const sources = await desktopCapturer.getSources({ types: ['screen'] });
                const chosen = (activeSourceId && sources.find((s) => s.id === activeSourceId)) || sources[0];
                if (!chosen) return cb({});
                const resp = { video: chosen };
                if (activeAudioEnabled) resp.audio = 'loopback';
                cb(resp);
            } catch (_) { cb({}); }
        });

        createWorkerWindow();
        if (!cliNoTray || cliShowConfig) createTray();

        // Self-update for both portable StreamLink-Bg-Service.exe and NSIS setup installs
        startSelfUpdater({
            app,
            getServerUrl: () => loadConfig().serverUrl,
            onStatus: (msg) => {
                console.log('[SvcUpdater]', msg);
                if (tray) tray.setToolTip(`StreamLink Service — ${msg}`);
                if (workerWin && !workerWin.isDestroyed()) {
                    try { workerWin.webContents.send('svc-update-status', msg); } catch (_) {}
                }
            },
            onBeforeQuit: () => {
                isQuitting = true;
                if (workerWin && !workerWin.isDestroyed()) {
                    try { workerWin.webContents.send('svc-quitting'); } catch (_) {}
                }
                try { osInput.destroy(); } catch (_) {}
            }
        });
    });
}

app.on('window-all-closed', () => {});
