const { ipcRenderer } = require('electron');
const { io } = require('socket.io-client');
const fs = require('fs');
const path = require('path');
const { startNoCursorCapture, tuneSdpForScreenShare } = require('./nocursor-capture');
const { getClipboardTempDir, sanitizeFileName } = require('./clipboard-sync');

const deviceIdVal = document.getElementById('deviceIdVal');
const fleetKeyInput = document.getElementById('fleetKeyInput');
const deviceNameInput = document.getElementById('deviceNameInput');
const serverUrlInput = document.getElementById('serverUrlInput');
const autoStartChk = document.getElementById('autoStartChk');
const statusBox = document.getElementById('statusBox');
const saveBtn = document.getElementById('saveBtn');
const hideBtn = document.getElementById('hideBtn');

let cfg = null;
let deviceId = null;
let displays = [];
let activeDisplay = null;
let socket = null;
let peerConnection = null;
let inputChannel = null;
let fileChannel = null;
let localStream = null;
let pendingIceCandidates = [];
let iceServers = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' }
];
let incomingFile = null;
let incomingClipImg = null;
let incomingClipBatch = null;
let clipTimer = null;
let lastClipSig = '';
let lastRemoteClipSig = '';
let lastClip = '';
let lastRemoteClip = '';
let uacPollTimer = null;
let uacWasActive = false;
let uacLastFrameTs = 0;
let wantCursorHidden = false;
let noCursorHandle = null;
let currentQuality = '1080p';
let currentOptions = {};
let activeFps = 60;
let svcKeepaliveTimer = null;
let svcRecoveryTimer = null;
let svcRoomTimer = null;
let activeViewerId = null;

function setStatus(text) {
    statusBox.textContent = text;
    ipcRenderer.send('svc-status', text);
}

async function warmUpAndLoadTurn(baseUrl) {
    try {
        await fetch(`${baseUrl}/health`, { cache: 'no-store' });
    } catch (_) {}
    try {
        const r = await fetch(`${baseUrl}/api/turn`);
        const arr = await r.json();
        if (Array.isArray(arr) && arr.length) iceServers = arr;
    } catch (_) {}
}

async function refreshDisplays() {
    displays = await ipcRenderer.invoke('svc-get-displays');
    if (!displays.length) return;
    if (!activeDisplay) activeDisplay = displays.find((d) => d.isPrimary) || displays[0];
    await ipcRenderer.invoke('svc-set-display', {
        sourceId: activeDisplay.sourceId,
        bounds: activeDisplay.bounds,
        audioEnabled: cfg.audioEnabled !== false
    });
}

async function captureDesktop(maxW = 1920, maxH = 1080, fps = 60) {
    await refreshDisplays();
    const stream = await navigator.mediaDevices.getDisplayMedia({
        video: {
            frameRate: { ideal: 30, max: 60 },
            cursor: 'always',
            width: { max: maxW },
            height: { max: maxH }
        },
        audio: cfg.audioEnabled !== false
    });
    stream.getVideoTracks().forEach((t) => { t.contentHint = 'detail'; });
    return stream;
}

function sendControl(obj) {
    if (inputChannel && inputChannel.readyState === 'open') {
        try { inputChannel.send(JSON.stringify(obj)); return; } catch (_) {}
    }
    if (socket && socket.connected && activeViewerId) {
        try { socket.emit('input-event', { targetId: activeViewerId, eventData: obj }); } catch (_) {}
    }
}

async function sendHostInfo() {
    if (!activeDisplay && displays.length) activeDisplay = displays[0];
    let volState = { volume: 50, muted: false };
    let health = { enabled: true, psAlive: true };
    try { volState = await ipcRenderer.invoke('svc-get-volume'); } catch (_) {}
    try { health = await ipcRenderer.invoke('svc-get-input-health'); } catch (_) {}
    sendControl({
        type: 'host-info',
        platform: 'windows-service',
        deviceName: cfg.deviceName,
        controlAvailable: Boolean(health && health.enabled !== false),
        psAlive: Boolean(health && health.psAlive),
        systemBridge: Boolean(health && health.systemBridge),
        capabilities: ['os-input', 'power-control', 'cursor-sync', 'uac-bridge', 'multi-display', 'audio', 'volume', 'clipboard'],
        activeDisplayIndex: activeDisplay ? activeDisplay.index : 0,
        width: activeDisplay ? activeDisplay.width : 1920,
        height: activeDisplay ? activeDisplay.height : 1080,
        volume: volState ? volState.volume : 50,
        muted: Boolean(volState && volState.muted),
        displays: displays.map((d) => ({
            index: d.index, label: d.label, width: d.width, height: d.height, isPrimary: d.isPrimary
        }))
    });
}

function stopNoCursorHandle() {
    if (noCursorHandle) {
        try { noCursorHandle.stop(); } catch (_) {}
        noCursorHandle = null;
    }
}

async function getOrCreateVideoTrackForMode() {
    if (wantCursorHidden) {
        if (!noCursorHandle || noCursorHandle.track.readyState !== 'live') {
            stopNoCursorHandle();
            const bounds = (activeDisplay && activeDisplay.bounds) || { x: 0, y: 0, width: 1920, height: 1080 };
            noCursorHandle = startNoCursorCapture({
                baseDir: __dirname,
                bounds,
                fps: activeFps,
                onError: (e) => console.warn('[Svc NoCursor]', e && e.message)
            });
        }
        return noCursorHandle.track;
    }
    stopNoCursorHandle();
    const liveTrack = localStream && localStream.getVideoTracks().find((t) => t.readyState === 'live');
    if (liveTrack) return liveTrack;
    if (localStream) { localStream.getTracks().forEach((t) => { try { t.stop(); } catch (_) {} }); localStream = null; }
    localStream = await captureDesktop(1920, 1080, activeFps);
    return localStream.getVideoTracks()[0];
}

async function applySvcVideoSource() {
    if (!peerConnection) return;
    try {
        const nextTrack = await getOrCreateVideoTrackForMode();
        if (!nextTrack) return;
        const vs = peerConnection.getSenders().find((s) => s.track && s.track.kind === 'video');
        if (vs && vs.track !== nextTrack) {
            await vs.replaceTrack(nextTrack);
            await applyVideoParams(currentQuality, currentOptions);
        }
    } catch (_) {}
}

function closePeer(stopStream = true) {
    ipcRenderer.send('svc-viewer-active', false);
    ipcRenderer.send('svc-inject', { type: 'cursor-visibility', visible: true });
    stopNoCursorHandle();
    if (svcKeepaliveTimer) { clearInterval(svcKeepaliveTimer); svcKeepaliveTimer = null; }
    if (svcRecoveryTimer) { clearTimeout(svcRecoveryTimer); svcRecoveryTimer = null; }
    activeViewerId = null;
    if (inputChannel) { try { inputChannel.close(); } catch (_) {} inputChannel = null; }
    if (fileChannel) { try { fileChannel.close(); } catch (_) {} fileChannel = null; }
    if (peerConnection) {
        try {
            peerConnection.onicecandidate = null;
            peerConnection.onconnectionstatechange = null;
            peerConnection.close();
        } catch (_) {}
        peerConnection = null;
    }
    pendingIceCandidates = [];
    if (stopStream && localStream) {
        localStream.getTracks().forEach((t) => { try { t.stop(); } catch (_) {} });
        localStream = null;
    }
}

async function drainIce() {
    if (!peerConnection || !peerConnection.remoteDescription || !peerConnection.remoteDescription.type) return;
    while (pendingIceCandidates.length > 0) {
        const c = pendingIceCandidates.shift();
        try { await peerConnection.addIceCandidate(new RTCIceCandidate(c)); } catch (_) {}
    }
}

async function applyVideoParams(quality = '1080p', options = {}) {
    currentQuality = quality || currentQuality || '1080p';
    if (options && typeof options === 'object') currentOptions = { ...currentOptions, ...options };
    if (options && options.maxFps >= 10 && options.maxFps <= 60) activeFps = options.maxFps;
    if (!peerConnection) return;
    const vs = peerConnection.getSenders().find((s) => s.track && s.track.kind === 'video');
    if (!vs) return;
    let maxBitrate = currentQuality === 'low-latency' ? 3_500_000 : (currentQuality === '720p' ? 8_000_000 : 12_000_000);
    let minBitrate = currentQuality === 'low-latency' ? 800_000 : (currentQuality === '720p' ? 1_800_000 : 2_500_000);
    if (currentOptions && currentOptions.highQualityColor) maxBitrate = Math.max(maxBitrate, 12_000_000);
    try {
        if (vs.track) vs.track.contentHint = currentQuality === 'low-latency' ? 'motion' : 'detail';
        const p = vs.getParameters();
        p.degradationPreference = currentQuality === 'low-latency' ? 'balanced' : 'maintain-resolution';
        if (!p.encodings || !p.encodings.length) p.encodings = [{}];
        p.encodings[0].scaleResolutionDownBy = 1.0;
        p.encodings[0].minBitrate = minBitrate;
        p.encodings[0].maxBitrate = maxBitrate;
        p.encodings[0].maxFramerate = Math.max(activeFps, 30);
        await vs.setParameters(p);
    } catch (_) {}
}

async function switchDisplay(idx) {
    const target = displays[idx] || displays[0];
    if (!target) return;
    activeDisplay = target;
    await ipcRenderer.invoke('svc-set-display', {
        sourceId: target.sourceId, bounds: target.bounds, audioEnabled: cfg.audioEnabled !== false
    });
    if (!peerConnection) return;
    stopNoCursorHandle();
    const newStream = await captureDesktop(1920, 1080, activeFps);
    const oldStream = localStream;
    localStream = newStream;
    await applySvcVideoSource();
    if (peerConnection) {
        try {
            const na = newStream.getAudioTracks()[0];
            const as = peerConnection.getSenders().find((s) => s.track && s.track.kind === 'audio');
            if (as && na) await as.replaceTrack(na);
        } catch (_) {}
    }
    if (oldStream) oldStream.getTracks().forEach((t) => { try { t.stop(); } catch (_) {} });
    sendHostInfo();
}

async function handleControl(msg) {
    if (!msg || !msg.type) return;
    if (msg.type === 'keepalive') return;
    if (msg.type === 'cursor-visibility') {
        wantCursorHidden = !msg.visible;
        if (msg.visible) ipcRenderer.send('svc-inject', { type: 'cursor-visibility', visible: true });
        await applySvcVideoSource();
        return;
    }
    if (msg.type === 'switch-display' && typeof msg.displayIndex === 'number') return switchDisplay(msg.displayIndex);
    if (msg.type === 'stream-options') return applyVideoParams(msg.quality || currentQuality || '1080p', msg);
    if (msg.type === 'clipboard' && typeof msg.text === 'string') {
        lastRemoteClip = msg.text;
        lastClip = msg.text;
        await ipcRenderer.invoke('svc-write-clipboard', msg.text);
        return;
    }
    if (msg.type === 'uac-action') {
        const res = await ipcRenderer.invoke('svc-uac-action', msg);
        if (!res || !res.bridgeAvailable) {
            if (msg.action === 'yes' || msg.action === 'allow') {
                ipcRenderer.send('svc-inject', { type: 'key_combo', codes: ['AltLeft', 'KeyY'] });
            } else if (msg.action === 'no' || msg.action === 'deny') {
                ipcRenderer.send('svc-inject', { type: 'key_combo', codes: ['AltLeft', 'KeyN'] });
            }
            sendControl({
                type: 'uac-ack',
                ok: false,
                action: msg.action,
                bridgeAvailable: false,
                message: 'Session-0 UAC Service not installed on remote laptop. Sent fallback Alt+' + ((msg.action === 'no' || msg.action === 'deny') ? 'N' : 'Y') + '.'
            });
        } else {
            sendControl({ type: 'uac-ack', ok: Boolean(res.ok), action: msg.action, bridgeAvailable: true, message: res.raw || '' });
            if (res.ok) setTimeout(pollUacState, 350);
        }
        return;
    }
    if (msg.type === 'uac-refresh') {
        await pollUacState(true);
        return;
    }
    if (msg.type === 'request-host-info') return sendHostInfo();
    if (msg.type === 'power-control') {
        const res = await ipcRenderer.invoke('svc-system-power', { action: msg.action, delaySec: msg.delaySec });
        sendControl({ type: 'power-ack', ...(res || { ok: false, action: msg.action, error: 'No response' }) });
        return;
    }
    if (msg.type === 'request-cursor-pos') {
        ipcRenderer.send('svc-inject', { type: 'request-cursor-pos' });
        return;
    }
    ipcRenderer.send('svc-inject', msg);
}

ipcRenderer.on('svc-volume', (_e, vol) => {
    if (vol && typeof vol.volume === 'number') {
        sendControl({ type: 'host-volume', volume: vol.volume, muted: Boolean(vol.muted) });
    }
});

ipcRenderer.on('svc-input-injected', (_e, info) => {
    if (info) sendControl({ type: 'input-ack', ...info });
});

ipcRenderer.on('svc-cursor-pos', (_e, pos) => {
    if (pos) sendControl({ type: 'cursor-pos', ...pos });
});

const CLIP_CHUNK_SIZE = 48 * 1024;

async function waitDcDrain(ch) {
    while (ch && ch.readyState === 'open' && ch.bufferedAmount > 4 * 1024 * 1024) {
        await new Promise((r) => setTimeout(r, 15));
    }
}

async function sendClipboardImage(ch, pngBase64, size, sig) {
    if (!ch || ch.readyState !== 'open') return;
    const buf = Buffer.from(pngBase64, 'base64');
    ch.send(JSON.stringify({ t: 'clip-img-meta', size: buf.length, sig }));
    for (let off = 0; off < buf.length; off += CLIP_CHUNK_SIZE) {
        if (ch.readyState !== 'open') return;
        await waitDcDrain(ch);
        const slice = buf.subarray(off, Math.min(buf.length, off + CLIP_CHUNK_SIZE));
        ch.send(slice.buffer.slice(slice.byteOffset, slice.byteOffset + slice.byteLength));
    }
    ch.send(JSON.stringify({ t: 'clip-img-end', sig }));
}

async function sendClipboardFiles(ch, files, totalSize, sig) {
    if (!ch || ch.readyState !== 'open') return;
    const batchId = `svc_${Date.now()}`;
    ch.send(JSON.stringify({ t: 'clip-file-batch', batchId, count: files.length, totalSize, sig }));
    for (let i = 0; i < files.length; i++) {
        const f = files[i];
        ch.send(JSON.stringify({ t: 'clip-file-meta', batchId, index: i, name: f.name, size: f.size }));
        const fd = fs.openSync(f.path, 'r');
        try {
            const buf = Buffer.allocUnsafe(CLIP_CHUNK_SIZE);
            let bytesRead = 0;
            while ((bytesRead = fs.readSync(fd, buf, 0, CLIP_CHUNK_SIZE, null)) > 0) {
                if (ch.readyState !== 'open') return;
                await waitDcDrain(ch);
                ch.send(buf.buffer.slice(buf.byteOffset, buf.byteOffset + bytesRead));
            }
        } finally {
            fs.closeSync(fd);
        }
        ch.send(JSON.stringify({ t: 'clip-file-end', batchId, index: i, name: f.name }));
    }
    ch.send(JSON.stringify({ t: 'clip-file-batch-end', batchId, sig }));
}

function setupFileChannel(ch) {
    ch.binaryType = 'arraybuffer';
    ch.onmessage = async (e) => {
        if (typeof e.data === 'string') {
            try {
                const m = JSON.parse(e.data);
                if (m.t === 'meta') incomingFile = { name: m.name, chunks: [] };
                else if (m.t === 'end' && incomingFile) {
                    const f = incomingFile; incomingFile = null;
                    const arr = new Uint8Array(await new Blob(f.chunks).arrayBuffer());
                    await ipcRenderer.invoke('svc-save-file', { name: f.name, buffer: arr });
                } else if (m.t === 'clip-img-meta') {
                    incomingClipImg = { chunks: [], sig: m.sig || '' };
                } else if (m.t === 'clip-img-end' && incomingClipImg) {
                    const im = incomingClipImg; incomingClipImg = null;
                    const buf = Buffer.concat(im.chunks.map((c) => Buffer.from(c)));
                    lastRemoteClipSig = im.sig || '';
                    lastClipSig = im.sig || '';
                    await ipcRenderer.invoke('svc-write-clipboard-image', buf.toString('base64'));
                } else if (m.t === 'clip-file-batch') {
                    incomingClipBatch = { batchId: m.batchId, dir: getClipboardTempDir(m.batchId), saved: [], cur: null, sig: m.sig || '' };
                } else if (m.t === 'clip-file-meta' && incomingClipBatch && incomingClipBatch.batchId === m.batchId) {
                    const target = path.join(incomingClipBatch.dir, sanitizeFileName(m.name));
                    incomingClipBatch.cur = { target, stream: fs.createWriteStream(target) };
                } else if (m.t === 'clip-file-end' && incomingClipBatch && incomingClipBatch.cur) {
                    const cur = incomingClipBatch.cur; incomingClipBatch.cur = null;
                    await new Promise((res) => cur.stream.end(res));
                    incomingClipBatch.saved.push(cur.target);
                } else if (m.t === 'clip-file-batch-end' && incomingClipBatch) {
                    const b = incomingClipBatch; incomingClipBatch = null;
                    if (b.saved.length > 0) {
                        lastRemoteClipSig = b.sig || '';
                        lastClipSig = b.sig || '';
                        await ipcRenderer.invoke('svc-write-clipboard-files', b.saved);
                    }
                }
            } catch (_) {}
        } else {
            if (incomingClipBatch && incomingClipBatch.cur) {
                incomingClipBatch.cur.stream.write(Buffer.from(e.data));
            } else if (incomingClipImg) {
                incomingClipImg.chunks.push(e.data);
            } else if (incomingFile) {
                incomingFile.chunks.push(e.data);
            }
        }
    };
}

let clipBusy = false;
function startClipWatcher() {
    if (clipTimer) clearInterval(clipTimer);
    clipTimer = setInterval(async () => {
        if (clipBusy || !cfg.clipboardSyncEnabled || !inputChannel || inputChannel.readyState !== 'open') return;
        clipBusy = true;
        try {
            const snap = await ipcRenderer.invoke('svc-read-clipboard-snapshot');
            if (!snap || snap.kind === 'empty' || !snap.sig || snap.sig === lastClipSig || snap.sig === lastRemoteClipSig) return;
            lastClipSig = snap.sig;
            if (snap.kind === 'text') {
                lastClip = snap.text;
                sendControl({ type: 'clipboard', text: snap.text, sig: snap.sig });
            } else if (snap.kind === 'image' && fileChannel && fileChannel.readyState === 'open') {
                await sendClipboardImage(fileChannel, snap.pngBase64, snap.size, snap.sig);
            } else if (snap.kind === 'files' && !snap.oversized && fileChannel && fileChannel.readyState === 'open') {
                await sendClipboardFiles(fileChannel, snap.files, snap.totalSize, snap.sig);
            }
        } catch (_) {
        } finally {
            clipBusy = false;
        }
    }, 1200);
}

function sendUacFrameChunked(dataUrl) {
    const CHUNK = 32 * 1024;
    const id = Date.now().toString(36);
    const total = Math.ceil(dataUrl.length / CHUNK);
    for (let i = 0; i < total; i++) {
        sendControl({ type: 'uac-frame-chunk', id, idx: i, total, data: dataUrl.slice(i * CHUNK, (i + 1) * CHUNK) });
    }
}

async function pollUacState(forceFrame = false) {
    const canSend = (inputChannel && inputChannel.readyState === 'open') || (socket && socket.connected && activeViewerId);
    if (!canSend) return;
    try {
        const st = await ipcRenderer.invoke('svc-uac-status');
        if (!st) return;
        if (st.active !== uacWasActive || forceFrame) {
            uacWasActive = Boolean(st.active);
            sendControl({ type: 'uac-status', active: Boolean(st.active), desktop: st.desktop, bridgeAvailable: Boolean(st.bridgeAvailable) });
        }
        if (st.active && st.bridgeAvailable && (forceFrame || Date.now() - uacLastFrameTs > 650)) {
            uacLastFrameTs = Date.now();
            const cap = await ipcRenderer.invoke('svc-uac-capture');
            if (cap && cap.ok && cap.dataUrl) {
                sendUacFrameChunked(cap.dataUrl);
            }
        }
    } catch (_) {}
}

function startUacWatcher() {
    if (uacPollTimer) clearInterval(uacPollTimer);
    uacPollTimer = setInterval(() => { pollUacState(false); }, 700);
}

async function ensureRoomReady() {
    if (!socket || !socket.connected) return;
    return new Promise((resolve) => {
        socket.emit('create-room', {
            deviceType: 'Windows Service',
            deviceName: cfg.deviceName,
            roomId: deviceId
        }, (res) => resolve(res));
    });
}

async function connectService() {
    if (socket) {
        try {
            socket.emit('stop-hosting', { roomId: deviceId });
            socket.disconnect();
            socket.off();
        } catch (_) {}
    }

    setStatus(`Connecting to ${cfg.serverUrl}...`);
    // Connect immediately without blocking on /health or /api/turn so Fleet shows Online right after boot!
    warmUpAndLoadTurn(cfg.serverUrl).catch(() => {});

    socket = io(cfg.serverUrl, {
        transports: ['polling', 'websocket'],
        timeout: 45000,
        reconnection: true,
        reconnectionAttempts: Infinity,
        reconnectionDelay: 500,
        reconnectionDelayMax: 2500
    });

    socket.on('connect', async () => {
        await refreshDisplays();
        socket.emit('fleet-register', {
            fleetKey: cfg.fleetKey,
            deviceId,
            deviceName: cfg.deviceName,
            platform: 'windows',
            role: 'service',
            sharing: true,
            roomId: deviceId,
            capabilities: ['host', 'os-input', 'power-control', 'cursor-sync', 'multi-display', 'audio', 'volume', 'clipboard', 'file-transfer'],
            osVersion: `Windows (${navigator.platform})`,
            displays: displays.map((d) => ({ index: d.index, label: d.label, width: d.width, height: d.height }))
        });
        await ensureRoomReady();
        setStatus(`Online (Fleet ${cfg.fleetKey} • ID ${deviceId})`);
    });

    socket.on('connect_error', (err) => {
        setStatus(`Connecting/Waking server (${err.message || 'retry'})...`);
    });

    socket.on('disconnect', () => setStatus('Reconnecting to Fleet server...'));

    // If a viewer triggered on-demand access and room wasn't active, spin room immediately
    socket.on('fleet-start-share', async () => {
        await ensureRoomReady();
    });

    async function startSvcOffer(viewerId, quality = '1080p', options = {}, iceRestart = false) {
        if (!viewerId || !socket || !socket.connected) return;
        currentQuality = quality || '1080p';
        currentOptions = options || {};
        if (options && typeof options.hideCursor === 'boolean') wantCursorHidden = options.hideCursor;
        if (options && options.maxFps >= 10 && options.maxFps <= 60) activeFps = options.maxFps;

        if (iceRestart && peerConnection && peerConnection.signalingState === 'stable') {
            try {
                const offer = await peerConnection.createOffer({ iceRestart: true });
                offer.sdp = tuneSdpForScreenShare(offer.sdp);
                await peerConnection.setLocalDescription(offer);
                socket.emit('signal-offer', { targetId: viewerId, offer });
                return;
            } catch (_) {}
        }

        const keepCursor = wantCursorHidden;
        closePeer(false);
        wantCursorHidden = keepCursor;
        activeViewerId = viewerId;
        try {
            const live = localStream && localStream.getVideoTracks().some((t) => t.readyState === 'live');
            if (!live) {
                if (localStream) localStream.getTracks().forEach((t) => { try { t.stop(); } catch (_) {} });
                localStream = await captureDesktop(1920, 1080, activeFps);
            }
        } catch (err) {
            setStatus(`Capture error: ${err.name} ${err.message}`);
            return;
        }
        peerConnection = new RTCPeerConnection({ iceServers });
        peerConnection.onicecandidate = (ev) => {
            if (ev.candidate && socket && socket.connected) {
                socket.emit('signal-ice', { targetId: viewerId, candidate: ev.candidate });
            }
        };
        peerConnection.onconnectionstatechange = () => {
            if (!peerConnection) return;
            const s = peerConnection.connectionState;
            if (s === 'connected') {
                if (svcRecoveryTimer) { clearTimeout(svcRecoveryTimer); svcRecoveryTimer = null; }
                ipcRenderer.send('svc-viewer-active', true);
                applyVideoParams(currentQuality, currentOptions);
                setStatus(`Live Streaming • Fleet ${cfg.fleetKey}`);
            } else if (s === 'disconnected') {
                if (svcRecoveryTimer) clearTimeout(svcRecoveryTimer);
                svcRecoveryTimer = setTimeout(() => {
                    if (peerConnection && peerConnection.connectionState === 'disconnected' && activeViewerId) {
                        startSvcOffer(activeViewerId, currentQuality, currentOptions, true);
                    }
                }, 3500);
            } else if (s === 'failed') {
                const target = activeViewerId;
                if (target && socket && socket.connected) {
                    if (svcRecoveryTimer) clearTimeout(svcRecoveryTimer);
                    svcRecoveryTimer = setTimeout(() => {
                        if (activeViewerId === target) startSvcOffer(target, currentQuality, currentOptions, false);
                    }, 600);
                } else {
                    closePeer(true);
                }
            }
        };

        try {
            const vt = await getOrCreateVideoTrackForMode();
            if (vt) peerConnection.addTrack(vt, localStream);
            const at = localStream && localStream.getAudioTracks()[0];
            if (at) peerConnection.addTrack(at, localStream);
        } catch (_) {
            localStream.getTracks().forEach((t) => peerConnection.addTrack(t, localStream));
        }

        inputChannel = peerConnection.createDataChannel('remote-input', { ordered: true });
        inputChannel.onopen = () => {
            sendHostInfo();
            if (svcKeepaliveTimer) clearInterval(svcKeepaliveTimer);
            svcKeepaliveTimer = setInterval(() => {
                if (inputChannel && inputChannel.readyState === 'open') {
                    sendControl({ type: 'keepalive', ts: Date.now() });
                }
            }, 5000);
        };
        inputChannel.onmessage = (ev) => {
            try { handleControl(JSON.parse(ev.data)); } catch (_) {}
        };
        fileChannel = peerConnection.createDataChannel('file', { ordered: true });
        setupFileChannel(fileChannel);

        const offer = await peerConnection.createOffer();
        offer.sdp = tuneSdpForScreenShare(offer.sdp);
        await peerConnection.setLocalDescription(offer);
        await applyVideoParams(currentQuality, currentOptions);
        socket.emit('signal-offer', { targetId: viewerId, offer });
    }

    if (svcRoomTimer) clearInterval(svcRoomTimer);
    svcRoomTimer = setInterval(() => {
        if (socket && socket.connected) {
            socket.emit('keep-alive-ping');
            if (!activeViewerId) ensureRoomReady();
        }
    }, 30000);

    socket.on('viewer-connected', async ({ viewerId, quality, options }) => {
        setStatus(`Viewer ${viewerId} joined — capturing desktop...`);
        wantCursorHidden = Boolean(options && options.hideCursor);
        await startSvcOffer(viewerId, quality || '1080p', options || {}, false);
    });

    socket.on('signal-answer', async ({ answer }) => {
        if (peerConnection && answer) {
            await peerConnection.setRemoteDescription(new RTCSessionDescription(answer));
            await drainIce();
            await applyVideoParams(currentQuality, currentOptions);
        }
    });

    socket.on('signal-ice', async ({ candidate }) => {
        if (!candidate) return;
        if (peerConnection && peerConnection.remoteDescription && peerConnection.remoteDescription.type) {
            try { await peerConnection.addIceCandidate(new RTCIceCandidate(candidate)); } catch (_) {}
        } else {
            pendingIceCandidates.push(candidate);
        }
    });

    socket.on('quality-preference', async ({ quality, options }) => applyVideoParams(quality, options || {}));
    socket.on('remote-input-event', ({ eventData }) => handleControl(eventData));
    socket.on('viewer-disconnected', () => {
        wantCursorHidden = false;
        closePeer(true);
        setStatus(`Online • Idle (Fleet ${cfg.fleetKey} • ID ${deviceId})`);
    });
}

ipcRenderer.on('svc-quitting', () => {
    closePeer(true);
    if (socket) {
        try { socket.emit('stop-hosting', { roomId: deviceId }); socket.disconnect(); } catch (_) {}
    }
});

saveBtn.addEventListener('click', async () => {
    cfg = await ipcRenderer.invoke('svc-save-config', {
        fleetKey: fleetKeyInput.value.trim(),
        deviceName: deviceNameInput.value.trim() || cfg.deviceName,
        serverUrl: serverUrlInput.value.trim().replace(/\/+$/, ''),
        autoStart: autoStartChk.checked
    });
    await connectService();
});

hideBtn.addEventListener('click', () => ipcRenderer.send('svc-hide'));

(async function init() {
    deviceId = await ipcRenderer.invoke('svc-get-device-id');
    cfg = await ipcRenderer.invoke('svc-get-config');
    deviceIdVal.textContent = deviceId;
    fleetKeyInput.value = cfg.fleetKey;
    deviceNameInput.value = cfg.deviceName;
    serverUrlInput.value = cfg.serverUrl;
    autoStartChk.checked = cfg.autoStart !== false;
    startClipWatcher();
    startUacWatcher();
    await connectService();
})();
