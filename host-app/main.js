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

app.whenReady().then(() => {
    // Safety: sister ka system cursor hamesha normal/visible rahe (agar kisi purane
    // run me galti se hide hua ho to yahan restore ho jayega).
    osInput.showCursor();

    // Auto-pick the primary screen (no picker dialog) so getDisplayMedia works
    // without a chooser prompt on the sister's machine.
    session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
        desktopCapturer.getSources({ types: ['screen'] })
            // audio: 'loopback' => host ka system audio capture ho, aur host user ko bhi
            // apne speaker/Bluetooth/wired earphones me sunai deta rahe (mute nahi hota).
            .then((sources) => callback({ video: sources[0], audio: 'loopback' }))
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
