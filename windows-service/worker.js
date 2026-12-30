const { ipcRenderer } = require('electron');
const { io } = require('socket.io-client');
const path = require('path');
const { startNoCursorCapture, tuneSdpForScreenShare } = require('./nocursor-capture');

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
let clipTimer = null;
let lastClip = '';
let lastRemoteClip = '';
let wantCursorHidden = false;
let noCursorHandle = null;
let currentQuality = '1080p';
let currentOptions = {};
let activeFps = 30;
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

async function captureDesktop(maxW = 1920, maxH = 1080, fps = 30) {
    await refreshDisplays();
    const stream = await navigator.mediaDevices.getDisplayMedia({
        video: {
            frameRate: { ideal: fps, max: Math.max(fps, 30) },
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
        try { inputChannel.send(JSON.stringify(obj)); } catch (_) {}
    }
}

async function sendHostInfo() {
    if (!activeDisplay && displays.length) activeDisplay = displays[0];
    let volState = { volume: 50, muted: false };
    try { volState = await ipcRenderer.invoke('svc-get-volume'); } catch (_) {}
    sendControl({
        type: 'host-info',
        platform: 'windows-service',
        deviceName: cfg.deviceName,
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
    let maxBitrate = currentQuality === 'low-latency' ? 2_500_000 : (currentQuality === '720p' ? 5_500_000 : 8_000_000);
    let minBitrate = currentQuality === 'low-latency' ? 600_000 : 1_200_000;
    if (currentOptions && currentOptions.highQualityColor) maxBitrate = Math.max(maxBitrate, 8_000_000);
    try {
        const p = vs.getParameters();
        p.degradationPreference = 'maintain-resolution';
        if (!p.encodings || !p.encodings.length) p.encodings = [{}];
        p.encodings[0].scaleResolutionDownBy = 1.0;
        p.encodings[0].minBitrate = minBitrate;
        p.encodings[0].maxBitrate = maxBitrate;
        p.encodings[0].maxFramerate = activeFps;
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
    if (msg.type === 'request-host-info') return sendHostInfo();
    ipcRenderer.send('svc-inject', msg);
}

ipcRenderer.on('svc-volume', (_e, vol) => {
    if (vol && typeof vol.volume === 'number') {
        sendControl({ type: 'host-volume', volume: vol.volume, muted: Boolean(vol.muted) });
    }
});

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
                }
            } catch (_) {}
        } else if (incomingFile) {
            incomingFile.chunks.push(e.data);
        }
    };
}

function startClipWatcher() {
    if (clipTimer) clearInterval(clipTimer);
    clipTimer = setInterval(async () => {
        if (!cfg.clipboardSyncEnabled || !inputChannel || inputChannel.readyState !== 'open') return;
        const txt = await ipcRenderer.invoke('svc-read-clipboard');
        if (txt && txt !== lastClip && txt !== lastRemoteClip) {
            lastClip = txt;
            sendControl({ type: 'clipboard', text: txt });
        }
    }, 1200);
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

    setStatus(`Waking server ${cfg.serverUrl}...`);
    await warmUpAndLoadTurn(cfg.serverUrl);

    socket = io(cfg.serverUrl, {
        transports: ['polling', 'websocket'],
        timeout: 45000,
        reconnection: true,
        reconnectionAttempts: Infinity,
        reconnectionDelay: 1500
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
            capabilities: ['host', 'os-input', 'multi-display', 'audio', 'volume', 'clipboard', 'file-transfer'],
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
    await connectService();
})();
