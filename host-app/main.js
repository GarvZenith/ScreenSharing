/**
 * StreamLink Host - Electron main process
 *
 * Window kholta hai, primary screen + system audio capture ko allow karta hai,
 * remote input inject karta hai, aur ek PERMANENT device ID rakhta hai taaki har
 * baar same code se connect ho sake. Window band karne par app tray me chalta rehta
 * hai (connection nahi tootta), aur login par auto-start hota hai.
 */

const { app, BrowserWindow, ipcMain, desktopCapturer, session, Tray, Menu, nativeImage, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const osInput = require('./os-input');
const { autoUpdater } = require('electron-updater');

// Small tray icon (embedded so no extra file needed)
const TRAY_ICON = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAApklEQVR4nGNgGOmAEZ+kxd4f/6lhyQlnDpz2YJWglsXEOISJXpbjMpuJkAJaOwIjBOgN4A6gh++x2TV4QmDEOoCFGEVXQrXIMlxn9TWCaoZGCMAAMT5iYCAtxAY8BEYdMOoAknIBueUBPjA0QoDY/E8OGPAQGHAHkJQIYQBfYiQ1uuAhgK/pTG2AbBdZIUDNRImSBugRCuh2YCRCWjoCm9kD3jUbBQAmYjHvkrut8QAAAABJRU5ErkJggg==';

let win = null;
let tray = null;
let isQuitting = false;

// --- Permanent device ID (persist in userData) ---
function getDeviceId() {
    const file = path.join(app.getPath('userData'), 'device-id.json');
    try {
        if (fs.existsSync(file)) {
            const d = JSON.parse(fs.readFileSync(file, 'utf-8'));
            if (d && d.id) return d.id;
        }
    } catch (e) {}
    const id = String(Math.floor(100000 + Math.random() * 900000));
    try { fs.writeFileSync(file, JSON.stringify({ id })); } catch (e) {}
    return id;
}
ipcMain.handle('get-device-id', () => getDeviceId());

function createWindow() {
    win = new BrowserWindow({
        width: 520,
        height: 660,
        resizable: false,
        title: 'StreamLink Host',
        webPreferences: {
            nodeIntegration: true,
            contextIsolation: false,
            backgroundThrottling: false // tray/hidden hone par bhi stream smooth chale
        }
    });
    win.setMenuBarVisibility(false);
    win.loadFile(path.join(__dirname, 'renderer', 'host.html'));

    // Window band karne par app quit nahi hoga -> tray me chalta rahega
    // (screen sharing + connection alive). Quit sirf tray menu se.
    win.on('close', (e) => {
        if (!isQuitting) {
            e.preventDefault();
            win.hide();
        }
    });
}

function createTray() {
    try {
        const icon = nativeImage.createFromDataURL(TRAY_ICON);
        tray = new Tray(icon);
        const menu = Menu.buildFromTemplate([
            { label: 'Show StreamLink Host', click: () => { if (win) { win.show(); win.focus(); } } },
            { type: 'separator' },
            { label: 'Quit (stop sharing)', click: () => { isQuitting = true; app.quit(); } }
        ]);
        tray.setToolTip('StreamLink Host — background me chal raha hai');
        tray.setContextMenu(menu);
        tray.on('click', () => { if (win) { win.show(); win.focus(); } });
    } catch (e) {
        console.error('[Tray error]:', e);
    }
}

// Renderer forwards remote input events here -> inject into the OS
ipcMain.on('inject', (_event, eventData) => {
    osInput.handleEvent(eventData);
});

// Viewer se aayi file save karo -> pehle path poocho (Save dialog)
ipcMain.handle('save-file', async (_event, { name, buffer }) => {
    if (win) { win.show(); win.focus(); }
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
        title: 'File kahan save karni hai?',
        defaultPath: String(name || 'file')
    });
    if (canceled || !filePath) return null;
    fs.writeFileSync(filePath, Buffer.from(buffer));
    return filePath;
});

// File transfer ke waqt host window auto show/hide
ipcMain.on('show-window', () => { if (win) { win.show(); win.focus(); } });
ipcMain.on('hide-window', () => { if (win && !isQuitting) win.hide(); });

// Ek hi instance chale (dobara launch par existing window dikhe)
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
    app.quit();
} else {
    app.on('second-instance', () => {
        if (win) { win.show(); win.focus(); }
    });

    app.whenReady().then(() => {
        // Login par auto-start (laptop on hote hi app taiyaar)
        try { app.setLoginItemSettings({ openAtLogin: true }); } catch (e) {}

        // Safety: system cursor normal/visible rahe
        osInput.showCursor();

        // Auto-pick primary screen + system audio loopback (no dialog)
        session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
            desktopCapturer.getSources({ types: ['screen'] })
                .then((sources) => callback({ video: sources[0], audio: 'loopback' }))
                .catch(() => callback({}));
        });

        createTray();
        createWindow();

        // Auto-update: GitHub Releases se naya version khud download hoga aur app
        // quit/restart (ya reboot) par install ho jayega. (Sirf built app me chalta hai.)
        try {
            autoUpdater.autoInstallOnAppQuit = true;
            autoUpdater.checkForUpdatesAndNotify();
            setInterval(() => { try { autoUpdater.checkForUpdates(); } catch (e) {} }, 6 * 60 * 60 * 1000);
        } catch (e) {
            console.error('[autoUpdater]', e);
        }
    });
}

app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
    else if (win) win.show();
});

// Window hide hone se window-all-closed nahi chalta; phir bhi quit tabhi jab explicitly bola ho
app.on('window-all-closed', () => {
    if (isQuitting) app.quit();
});

app.on('before-quit', () => { isQuitting = true; });
