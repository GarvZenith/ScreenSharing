const { execFile } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const MAX_CLIPBOARD_FILE_BYTES = 200 * 1024 * 1024; // 200 MB per file/batch safety limit

function runPsSta(script, timeout = 12000) {
    return new Promise((resolve, reject) => {
        execFile(
            'powershell',
            ['-STA', '-NoProfile', '-NonInteractive', '-Command', script],
            { timeout, windowsHide: true, maxBuffer: 10 * 1024 * 1024 },
            (err, stdout, stderr) => {
                if (err) reject(new Error((stderr || err.message || '').trim()));
                else resolve((stdout || '').trim());
            }
        );
    });
}

function hashBuffer(buf) {
    return crypto.createHash('sha1').update(buf).digest('hex').slice(0, 16);
}

function hasFileDropFormat(electronClipboard) {
    try {
        const fmts = electronClipboard.availableFormats() || [];
        return fmts.some((f) => /filename|cf_hdrop|filedrop|uri-list/i.test(String(f)));
    } catch (_) {
        return false;
    }
}

async function readClipboardFiles() {
    if (process.platform !== 'win32') return [];
    const script = `
Add-Type -AssemblyName System.Windows.Forms
if ([System.Windows.Forms.Clipboard]::ContainsFileDropList()) {
    $list = [System.Windows.Forms.Clipboard]::GetFileDropList()
    $out = @()
    foreach ($p in $list) { if ($p) { $out += [string]$p } }
    if ($out.Count -gt 0) {
        [Console]::Out.WriteLine((ConvertTo-Json -InputObject $out -Compress))
    }
}
`;
    try {
        const raw = await runPsSta(script, 6000);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        const arr = Array.isArray(parsed) ? parsed : [parsed];
        return arr.filter((p) => typeof p === 'string' && p.length > 0 && fs.existsSync(p));
    } catch (_) {
        return [];
    }
}

async function writeClipboardFiles(filePaths) {
    if (process.platform !== 'win32' || !Array.isArray(filePaths) || !filePaths.length) return false;
    const valid = filePaths.filter((p) => typeof p === 'string' && fs.existsSync(p));
    if (!valid.length) return false;
    const jsonB64 = Buffer.from(JSON.stringify(valid), 'utf8').toString('base64');
    const script = `
Add-Type -AssemblyName System.Windows.Forms
$json = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${jsonB64}'))
$items = ConvertFrom-Json -InputObject $json
if ($items -is [string]) { $items = @($items) }
$col = New-Object System.Collections.Specialized.StringCollection
foreach ($p in $items) {
    if ($p -and (Test-Path -LiteralPath $p)) { [void]$col.Add([string]$p) }
}
if ($col.Count -gt 0) {
    [System.Windows.Forms.Clipboard]::SetFileDropList($col)
    Write-Output "OK"
}
`;
    try {
        const out = await runPsSta(script, 8000);
        return out.includes('OK');
    } catch (_) {
        return false;
    }
}

async function readClipboardSnapshot(electronClipboard) {
    try {
        // 1. Files / documents / media copied in Explorer (CF_HDROP)
        if (process.platform === 'win32' && hasFileDropFormat(electronClipboard)) {
            const paths = await readClipboardFiles();
            if (paths.length > 0) {
                const files = [];
                let totalSize = 0;
                for (const p of paths) {
                    try {
                        const st = fs.statSync(p);
                        if (st.isFile()) {
                            totalSize += st.size;
                            files.push({ path: p, name: path.basename(p), size: st.size });
                        }
                    } catch (_) {}
                }
                if (files.length > 0) {
                    const sigRaw = files.map((f) => `${f.path}:${f.size}`).join('|');
                    return {
                        kind: 'files',
                        files,
                        totalSize,
                        oversized: totalSize > MAX_CLIPBOARD_FILE_BYTES,
                        sig: 'F:' + hashBuffer(Buffer.from(sigRaw, 'utf8'))
                    };
                }
            }
        }

        // 2. Copied image (screenshots, photos, browser copy image)
        const img = electronClipboard.readImage();
        if (img && !img.isEmpty()) {
            const png = img.toPNG();
            if (png && png.length > 0 && png.length <= MAX_CLIPBOARD_FILE_BYTES) {
                return {
                    kind: 'image',
                    size: png.length,
                    pngBase64: png.toString('base64'),
                    sig: 'I:' + png.length + ':' + hashBuffer(png)
                };
            }
        }

        // 3. Plain text
        const text = electronClipboard.readText() || '';
        if (text.length > 0) {
            return {
                kind: 'text',
                text,
                sig: 'T:' + text.length + ':' + hashBuffer(Buffer.from(text, 'utf8'))
            };
        }
    } catch (_) {}
    return { kind: 'empty', sig: '' };
}

function getClipboardTempDir(batchId) {
    const safeBatch = String(batchId || Date.now()).replace(/[^A-Za-z0-9_-]/g, '');
    const dir = path.join(os.tmpdir(), 'StreamLinkClipboard', safeBatch);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
}

function sanitizeFileName(name) {
    const base = path.basename(String(name || 'file.bin'));
    const cleaned = base.replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').trim();
    return cleaned || 'file.bin';
}

module.exports = {
    MAX_CLIPBOARD_FILE_BYTES,
    readClipboardSnapshot,
    readClipboardFiles,
    writeClipboardFiles,
    getClipboardTempDir,
    sanitizeFileName,
    hashBuffer
};
