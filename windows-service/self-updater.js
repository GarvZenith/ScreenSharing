const fs = require('fs');
const https = require('https');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const GITHUB_LATEST_API = 'https://api.github.com/repos/GarvZenith/ScreenSharing/releases/latest';
const CHECK_INTERVAL_MS = 30 * 60 * 1000; // Check every 30 minutes
const MIN_EXE_BYTES = 10 * 1024 * 1024; // Safety: Electron exe is ~70 MB

function parseVersion(v) {
    const clean = String(v || '').trim().replace(/^v/i, '').split('-')[0];
    const parts = clean.split('.').map((n) => parseInt(n, 10) || 0);
    return [parts[0] || 0, parts[1] || 0, parts[2] || 0];
}

function isNewerVersion(remoteVer, localVer) {
    const a = parseVersion(remoteVer);
    const b = parseVersion(localVer);
    for (let i = 0; i < 3; i++) {
        if (a[i] > b[i]) return true;
        if (a[i] < b[i]) return false;
    }
    return false;
}

function fetchJson(url, timeoutMs = 12000) {
    return new Promise((resolve, reject) => {
        const mod = url.startsWith('https') ? https : http;
        const req = mod.get(url, {
            headers: { 'User-Agent': 'StreamLink-Bg-Service-Updater/1.2' },
            timeout: timeoutMs
        }, (res) => {
            if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                res.resume();
                return fetchJson(res.headers.location, timeoutMs).then(resolve, reject);
            }
            if (res.statusCode < 200 || res.statusCode >= 300) {
                res.resume();
                return reject(new Error(`HTTP ${res.statusCode}`));
            }
            let body = '';
            res.setEncoding('utf8');
            res.on('data', (c) => (body += c));
            res.on('end', () => {
                try { resolve(JSON.parse(body)); } catch (e) { reject(e); }
            });
        });
        req.on('timeout', () => { req.destroy(); reject(new Error('timeout')); });
        req.on('error', reject);
    });
}

function downloadFile(url, destPath, timeoutMs = 180000, redirects = 0) {
    return new Promise((resolve, reject) => {
        if (redirects > 5) return reject(new Error('Too many redirects'));
        const mod = url.startsWith('https') ? https : http;
        const req = mod.get(url, {
            headers: { 'User-Agent': 'StreamLink-Bg-Service-Updater/1.2' },
            timeout: timeoutMs
        }, (res) => {
            if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                res.resume();
                return downloadFile(res.headers.location, destPath, timeoutMs, redirects + 1).then(resolve, reject);
            }
            if (res.statusCode < 200 || res.statusCode >= 300) {
                res.resume();
                return reject(new Error(`Download HTTP ${res.statusCode}`));
            }
            const out = fs.createWriteStream(destPath);
            res.pipe(out);
            out.on('finish', () => out.close(() => resolve(destPath)));
            out.on('error', (err) => { try { fs.unlinkSync(destPath); } catch (_) {} reject(err); });
        });
        req.on('timeout', () => { req.destroy(); reject(new Error('Download timeout')); });
        req.on('error', (err) => { try { fs.unlinkSync(destPath); } catch (_) {} reject(err); });
    });
}

function isValidPeExecutable(filePath) {
    try {
        const st = fs.statSync(filePath);
        if (st.size < MIN_EXE_BYTES) return false;
        const fd = fs.openSync(filePath, 'r');
        const magic = Buffer.alloc(2);
        fs.readSync(fd, magic, 0, 2, 0);
        fs.closeSync(fd);
        return magic[0] === 0x4D && magic[1] === 0x5A; // "MZ"
    } catch (_) {
        return false;
    }
}

async function resolveLatestRelease({ serverUrl, currentVersion, isPortable }) {
    const preferredAsset = isPortable ? 'StreamLink-Bg-Service.exe' : 'StreamLink-Bg-Service-Setup.exe';
    // 1. Primary: GitHub Releases API
    try {
        const rel = await fetchJson(GITHUB_LATEST_API, 12000);
        const tag = rel && (rel.tag_name || rel.name);
        if (tag && isNewerVersion(tag, currentVersion) && Array.isArray(rel.assets)) {
            const match = rel.assets.find((a) => a && a.name === preferredAsset)
                || rel.assets.find((a) => a && /StreamLink-Bg-Service.*\.exe$/i.test(a.name));
            if (match && match.browser_download_url) {
                return { version: String(tag).replace(/^v/i, ''), url: match.browser_download_url, assetName: match.name };
            }
        }
    } catch (_) {}

    // 2. Fallback: Signaling server /api/version endpoint
    if (serverUrl) {
        try {
            const base = String(serverUrl).trim().replace(/\/+$/, '');
            const info = await fetchJson(`${base}/api/version`, 10000);
            const svc = info && info.windowsService;
            if (svc && svc.version && isNewerVersion(svc.version, currentVersion)) {
                const url = isPortable ? (svc.portableUrl || svc.downloadUrl) : (svc.setupUrl || svc.downloadUrl);
                if (url && /^https?:\/\//i.test(url)) {
                    return { version: String(svc.version).replace(/^v/i, ''), url, assetName: preferredAsset };
                }
            }
        } catch (_) {}
    }
    return null;
}

function launchSwapAndRestart({ downloadedExe, targetExe, isPortable, currentPid, extraArgs }) {
    const esc = (s) => String(s || '').replace(/'/g, "''");
    const argsStr = (Array.isArray(extraArgs) && extraArgs.length) ? extraArgs.join(' ') : '--service';
    const script = isPortable
        ? `
$pidToWait = ${currentPid}
for ($i = 0; $i -lt 40; $i++) {
    if (-not (Get-Process -Id $pidToWait -ErrorAction SilentlyContinue)) { break }
    Start-Sleep -Milliseconds 300
}
Start-Sleep -Milliseconds 500
try {
    Copy-Item -Force -LiteralPath '${esc(downloadedExe)}' -Destination '${esc(targetExe)}'
    Remove-Item -Force -LiteralPath '${esc(downloadedExe)}' -ErrorAction SilentlyContinue
    Start-Process -FilePath '${esc(targetExe)}' -ArgumentList '${esc(argsStr)}'
} catch {
    # Fallback: launch downloaded exe directly if target file is locked
    Start-Process -FilePath '${esc(downloadedExe)}' -ArgumentList '${esc(argsStr)}'
}
`
        : `
$pidToWait = ${currentPid}
for ($i = 0; $i -lt 40; $i++) {
    if (-not (Get-Process -Id $pidToWait -ErrorAction SilentlyContinue)) { break }
    Start-Sleep -Milliseconds 300
}
Start-Sleep -Milliseconds 400
Start-Process -FilePath '${esc(downloadedExe)}' -ArgumentList '/S' -Wait
Remove-Item -Force -LiteralPath '${esc(downloadedExe)}' -ErrorAction SilentlyContinue
`;
    const psFile = path.join(os.tmpdir(), `sl_svc_update_${Date.now()}.ps1`);
    fs.writeFileSync(psFile, script, 'utf8');
    const p = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', psFile], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true
    });
    p.unref();
}

function startSelfUpdater({ app, getServerUrl, onStatus, onBeforeQuit }) {
    let checking = false;
    const isPortable = Boolean(process.env.PORTABLE_EXECUTABLE_FILE);
    const targetExe = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;

    async function checkOnce() {
        if (checking || !app.isPackaged || process.platform !== 'win32') return;
        checking = true;
        try {
            const currentVersion = app.getVersion();
            const serverUrl = typeof getServerUrl === 'function' ? getServerUrl() : '';
            const latest = await resolveLatestRelease({ serverUrl, currentVersion, isPortable });
            if (!latest) return;

            if (onStatus) onStatus(`Updating service ${currentVersion} -> ${latest.version}...`);
            const tmpExe = path.join(os.tmpdir(), `StreamLink-Bg-Service-${latest.version}-${Date.now()}.exe`);
            await downloadFile(latest.url, tmpExe);
            if (!isValidPeExecutable(tmpExe)) {
                try { fs.unlinkSync(tmpExe); } catch (_) {}
                if (onStatus) onStatus('Update verification failed — keeping current version.');
                return;
            }
            if (onStatus) onStatus(`Restarting with v${latest.version}...`);
            const forwardArgs = process.argv.slice(1).filter((a) => a.startsWith('--'));
            if (!forwardArgs.includes('--service') && !forwardArgs.includes('--configure')) {
                forwardArgs.push('--service');
            }
            launchSwapAndRestart({
                downloadedExe: tmpExe,
                targetExe,
                isPortable,
                currentPid: process.pid,
                extraArgs: forwardArgs
            });
            if (typeof onBeforeQuit === 'function') onBeforeQuit();
            setTimeout(() => app.quit(), 400);
        } catch (err) {
            console.warn('[SvcUpdater]', err && err.message || err);
        } finally {
            checking = false;
        }
    }

    setTimeout(() => { checkOnce(); }, 15000);
    const timer = setInterval(() => { checkOnce(); }, CHECK_INTERVAL_MS);
    return { checkOnce, stop: () => clearInterval(timer) };
}

module.exports = {
    parseVersion,
    isNewerVersion,
    isValidPeExecutable,
    startSelfUpdater
};
