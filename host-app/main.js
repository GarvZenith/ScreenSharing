/**
 * StreamLink Host - Electron main process
 *
 * Ye process: window kholta hai, primary screen ka source deta hai (bina dialog),
 * aur remote se aaye mouse/keyboard events ko host OS pe inject karta hai.
 */

const { app, BrowserWindow, ipcMain, desktopCapturer } = require('electron');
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

// Renderer asks for the primary screen source id (no user prompt on Windows)
ipcMain.handle('get-screen-source', async () => {
    const sources = await desktopCapturer.getSources({ types: ['screen'] });
    return sources.length ? sources[0].id : null;
});

// Renderer forwards remote input events here -> inject into the OS
ipcMain.on('inject', (_event, eventData) => {
    osInput.handleEvent(eventData);
});

app.whenReady().then(createWindow);

app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
});

app.on('window-all-closed', () => {
    app.quit();
});
