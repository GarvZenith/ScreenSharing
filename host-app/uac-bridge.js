const fs = require('fs');
const net = require('net');

const PIPE_PATH = '\\\\.\\pipe\\StreamLinkUacBridge';
const UAC_STATE_PATH = 'C:\\ProgramData\\StreamLink\\Service\\uac-state.json';

function sendPipeCmd(cmd, timeoutMs = 3500) {
    return new Promise((resolve) => {
        if (process.platform !== 'win32') return resolve({ ok: false, bridgeAvailable: false, error: 'Windows only' });
        let done = false;
        let buf = '';
        const finish = (res) => {
            if (done) return;
            done = true;
            try { sock.destroy(); } catch (_) {}
            resolve(res);
        };
        const sock = net.createConnection(PIPE_PATH);
        sock.setTimeout(timeoutMs);
        sock.on('connect', () => {
            try { sock.write(String(cmd || '') + '\n'); } catch (e) { finish({ ok: false, bridgeAvailable: false, error: e.message }); }
        });
        sock.on('data', (chunk) => {
            buf += chunk.toString('utf8');
            const nl = buf.indexOf('\n');
            if (nl >= 0) {
                const line = buf.slice(0, nl).trim();
                const parts = line.split('|');
                if (parts[0] === 'OK') finish({ ok: true, bridgeAvailable: true, parts: parts.slice(1), raw: line });
                else finish({ ok: false, bridgeAvailable: true, code: parts[0], parts: parts.slice(1), raw: line });
            }
        });
        sock.on('timeout', () => finish({ ok: false, bridgeAvailable: false, error: 'Bridge timeout' }));
        sock.on('error', (err) => finish({ ok: false, bridgeAvailable: false, error: err && err.message || 'Bridge unavailable' }));
    });
}

async function getUacStatus() {
    const res = await sendPipeCmd('STATUS', 1000);
    if (res.ok && res.parts && res.parts.length >= 2) {
        return {
            bridgeAvailable: true,
            active: res.parts[0] === '1',
            desktop: res.parts[1] || 'Unknown'
        };
    }
    try {
        if (fs.existsSync(UAC_STATE_PATH)) {
            const st = JSON.parse(fs.readFileSync(UAC_STATE_PATH, 'utf8'));
            if (st && (Date.now() - (st.ts || 0) < 5000)) {
                return { bridgeAvailable: Boolean(st.bridgeAvailable), active: Boolean(st.active), desktop: st.desktop || 'Unknown' };
            }
        }
    } catch (_) {}
    return { bridgeAvailable: false, active: false, desktop: 'Default' };
}

async function captureUacFrameDataUrl() {
    const res = await sendPipeCmd('CAPTURE', 4500);
    if (res.ok && res.parts && res.parts[0] && fs.existsSync(res.parts[0])) {
        try {
            const b64 = fs.readFileSync(res.parts[0]).toString('base64');
            return { ok: true, dataUrl: 'data:image/jpeg;base64,' + b64 };
        } catch (e) {
            return { ok: false, error: e.message };
        }
    }
    return { ok: false, bridgeAvailable: res.bridgeAvailable, error: res.raw || res.error || 'Capture failed' };
}

async function sendUacDecision(action, xPercent, yPercent) {
    const act = String(action || '').toLowerCase();
    if (act === 'yes' || act === 'allow') return sendPipeCmd('ALLOW', 3500);
    if (act === 'no' || act === 'deny') return sendPipeCmd('DENY', 3500);
    if (act === 'click' && typeof xPercent === 'number' && typeof yPercent === 'number') {
        return sendPipeCmd(`CLICK|${xPercent.toFixed(4)}|${yPercent.toFixed(4)}`, 3500);
    }
    return { ok: false, bridgeAvailable: false, error: 'Invalid UAC action' };
}

module.exports = { getUacStatus, captureUacFrameDataUrl, sendUacDecision };
