/**
 * StreamLink Host - Electron main process
 *
 * Ye process: window kholta hai, primary screen ka source deta hai (bina dialog),
 * aur remote se aaye mouse/keyboard events ko host OS pe inject karta hai.
 */

const { app, BrowserWindow, ipcMain, desktopCapturer, session } = require('electron');
const path = require('path');
const osInput = require('./os-input');

let win = null;

function createWindow() {
    win = new BrowserWindow({
        width: 520,
        height: 660,
        resizable: false,
        title: 'StreamLink Host',
        webPreferences: {
            nodeIntegration: true,
            contextIsolation: false
        }
    });
    win.setMenuBarVisibility(false);
    win.loadFile(path.join(__dirname, 'renderer', 'host.html'));
}

// Renderer forwards remote input events here -> inject into the OS
ipcMain.on('inject', (_event, eventData) => {
    osInput.handleEvent(eventData);
});

// Hide the host's own OS cursor while a viewer is controlling, so the teacher
// sees only their own cursor. Always restored on disconnect / quit / reboot.
ipcMain.on('cursor-hide', () => osInput.hideCursor());
ipcMain.on('cursor-show', () => osInput.showCursor());
app.on('before-quit', () => osInput.showCursor());

app.whenReady().then(() => {
    // Auto-pick the primary screen (no picker dialog). This lets the renderer
    // use getDisplayMedia() so we can request cursor:'never' too.
    session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
        desktopCapturer.getSources({ types: ['screen'] })
            .then((sources) => callback({ video: sources[0] }))
            .catch(() => callback({}));
    });
    createWindow();
});

app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
});

app.on('window-all-closed', () => {
    app.quit();
});
