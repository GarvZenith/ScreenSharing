/**
 * StreamLink Pro Desktop Suite - Electron Renderer
 *
 * Full desktop client supporting:
 * 1) Fleet Mesh Auto-Discovery (Windows PCs, Second Laptops, Android Apps & Android Agents)
 * 2) Integrated In-App WebRTC Remote Viewer (Video, Hover/Click/Touch, Keyboard, Shortcuts, Clipboard)
 * 3) Persistent PC Hosting (Multi-Display, Loopback Audio, QR Pairing, Balanced Low-Latency WebRTC)
 * 4) USB ADB Dead-Screen Provisioner (Silent Agent APK install, AppOps/Accessibility setup, USB Screencap+Tap)
 */

const { ipcRenderer } = require('electron');
const { io } = require('socket.io-client');
const QRCode = require('qrcode');
const path = require('path');
const { startNoCursorCapture, tuneSdpForScreenShare } = require('../nocursor-capture');

// Navigation & Topbar
const navBtns = document.querySelectorAll('.nav-btn');
const tabPanes = document.querySelectorAll('.tab-pane');
const pageTitleEl = document.getElementById('pageTitle');
const fleetCountBadge = document.getElementById('fleetCountBadge');
const topFleetBadge = document.getElementById('topFleetBadge');
const dotEl = document.getElementById('dot');
const statusEl = document.getElementById('statusText');
const statsEl = document.getElementById('hostStatsText');
const serverLabel = document.getElementById('serverLabel');

// Fleet View
const quickCodeInput = document.getElementById('quickCodeInput');
const viewerQualitySelect = document.getElementById('viewerQualitySelect');
const quickConnectBtn = document.getElementById('quickConnectBtn');
const openViewerBtn = document.getElementById('openViewerBtn');
const refreshFleetBtn = document.getElementById('refreshFleetBtn');
const fleetGrid = document.getElementById('fleetGrid');

// Integrated Viewer
const viewerDot = document.getElementById('viewerDot');
const viewerStatusLabel = document.getElementById('viewerStatusLabel');
const viewerStatsLabel = document.getElementById('viewerStatsLabel');
const viewerVideo = document.getElementById('viewerVideo');
const viewerCanvas = document.getElementById('viewerCanvas');
const viewerStage = document.getElementById('viewerStage');
const viewerEmptyHint = document.getElementById('viewerEmptyHint');
const vToggleTouchBtn = document.getElementById('vToggleTouchBtn');
const vMuteBtn = document.getElementById('vMuteBtn');
const vShortcutSelect = document.getElementById('vShortcutSelect');
const vFullscreenBtn = document.getElementById('vFullscreenBtn');
const vDisconnectBtn = document.getElementById('vDisconnectBtn');
const viewerFsOverlay = document.getElementById('viewerFsOverlay');
const vExitFullscreenBtn = document.getElementById('vExitFullscreenBtn');
const vFsDisconnectBtn = document.getElementById('vFsDisconnectBtn');

// Host View
const codeEl = document.getElementById('code');
const hintEl = document.getElementById('hint');
const qrCanvas = document.getElementById('qrCanvas');
const displaySelect = document.getElementById('displaySelect');
const chkRemoteControl = document.getElementById('chkRemoteControl');
const chkAudio = document.getElementById('chkAudio');
const chkClipboard = document.getElementById('chkClipboard');
const copyCodeBtn = document.getElementById('copyCodeBtn');
const reshareHostBtn = document.getElementById('reshareHostBtn');

// ADB Provisioner View
const adbScanBtn = document.getElementById('adbScanBtn');
const adbDeviceList = document.getElementById('adbDeviceList');
const adbLogBox = document.getElementById('adbLogBox');
const adbShotBtn = document.getElementById('adbShotBtn');
const adbPreviewImg = document.getElementById('adbPreviewImg');
const adbPreviewHint = document.getElementById('adbPreviewHint');

// Settings View
const fleetKeyInput = document.getElementById('fleetKeyInput');
const deviceNameInput = document.getElementById('deviceNameInput');
const serverUrlInput = document.getElementById('serverUrlInput');
const applyServerBtn = document.getElementById('applyServerBtn');
const resetCloudBtn = document.getElementById('resetCloudBtn');
const useLocalBtn = document.getElementById('useLocalBtn');

let hostConfig = {
    serverUrl: 'https://streamlink-server.onrender.com',
    fleetKey: 'STREAMLINK-HOME',
    deviceName: 'Windows PC',
    remoteControlEnabled: true,
    audioEnabled: true,
    clipboardSyncEnabled: true
};

let iceServers = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'turn:openrelay.metered.ca:80', username: 'openrelayproject', credential: 'openrelayproject' },
    { urls: 'turn:openrelay.metered.ca:443', username: 'openrelayproject', credential: 'openrelayproject' }
];

// Host state
let hostSocket = null;
let hostPc = null;
let localStream = null;
let roomId = null;
let deviceId = null;
let activeViewerId = null;
let inputChannel = null;
let fileChannel = null;
let incomingFile = null;
let pendingHostIce = [];
let displays = [];
let activeDisplay = null;
let wantCursorHidden = false;
let noCursorHandle = null;
let currentOfferQuality = '1080p';
let currentOfferOptions = {};
let activeCaptureFps = 30;
let hostKeepaliveTimer = null;
let hostRecoveryTimer = null;
let roomKeepaliveTimer = null;
let hostStatsInterval = null;
let lastBytesSent = 0;
let lastStatsTs = 0;
let lastClipboardText = '';
let lastRemoteClipboardText = '';
let clipboardTimer = null;

// Integrated Viewer state
let viewerSocket = null;
let viewerPc = null;
let viewerInputCh = null;
let pendingViewerIce = [];
let viewerStatsInterval = null;
let vLastBytes = 0;
let vLastTs = 0;
let viewerRoomId = null;
let viewerHostId = null;
let viewerTouchMode = false;
let viewerDragging = false;
let activeSessionToken = 0;
let viewerControlBlocked = false;

// ADB state
let selectedAdbSerial = null;
let adbNaturalW = 1080;
let adbNaturalH = 2400;

function switchTab(tabId) {
    navBtns.forEach((b) => b.classList.toggle('active', b.dataset.tab === tabId));
    tabPanes.forEach((p) => p.classList.toggle('active', p.id === `tab-${tabId}`));
    const titles = {
        fleet: 'My Fleet Devices',
        viewer: 'Remote Screen Viewer',
        host: 'Share This PC (Host)',
        adb: 'Dead-Screen USB ADB Tool',
        settings: 'Fleet & Server Settings'
    };
    pageTitleEl.textContent = titles[tabId] || 'StreamLink Pro';
    if (tabId === 'viewer') syncViewerCanvasSize();
}

navBtns.forEach((btn) => btn.addEventListener('click', () => switchTab(btn.dataset.tab)));

function setStatus(text, state) {
    statusEl.textContent = text;
    dotEl.className = 'dot' + (state ? ' ' + state : '');
}

function setViewerUiStatus(text, state) {
    viewerStatusLabel.textContent = text;
    viewerDot.className = 'dot' + (state ? ' ' + state : '');
}

function fileToast(msg) {
    let t = document.getElementById('fileToast');
    if (!t) {
        t = document.createElement('div');
        t.id = 'fileToast';
        t.style.cssText = 'position:fixed;bottom:16px;right:18px;background:#0f172a;color:#e2e8f0;padding:10px 16px;border-radius:10px;font:12px Segoe UI,sans-serif;z-index:99999;border:1px solid #38bdf8;pointer-events:none;box-shadow:0 8px 25px rgba(0,0,0,0.5);';
        document.body.appendChild(t);
    }
    t.textContent = msg;
    t.style.display = 'block';
    clearTimeout(t._h);
    t._h = setTimeout(() => { t.style.display = 'none'; }, 3500);
}

let lanIpAddress = null;

function renderQrCode(code) {
    if (!qrCanvas || !code) return;
    let qrServer = hostConfig.serverUrl;
    if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?/i.test(qrServer) && lanIpAddress) {
        qrServer = qrServer.replace(/localhost|127\.0\.0\.1/i, lanIpAddress);
    }
    const payload = JSON.stringify({
        app: 'streamlink',
        code: String(code),
        name: hostConfig.deviceName || 'Windows PC',
        server: qrServer
    });
    QRCode.toCanvas(qrCanvas, payload, { width: 180, margin: 2, errorCorrectionLevel: 'M' }, () => {});
}

function showCode(code) {
    codeEl.textContent = code;
    hintEl.textContent = 'Use this permanent ID, Fleet auto-discovery, or QR code to access this PC remotely.';
    renderQrCode(code);
}

async function warmUpAndLoadTurn(baseUrl) {
    try { await fetch(`${baseUrl}/health`, { cache: 'no-store' }); } catch (_) {}
    try {
        const res = await fetch(`${baseUrl}/api/turn`);
        const arr = await res.json();
        if (Array.isArray(arr) && arr.length) iceServers = arr;
    } catch (_) {}
}

// =========================================================================
// 1. FLEET DEVICES RENDERING & ON-DEMAND CONNECT
// =========================================================================
function escapeHtml(s) {
    return String(s || '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
}

function renderFleetDevices(devices) {
    const others = (devices || []).filter((d) => d.deviceId !== deviceId);
    const onlineCount = others.filter((d) => d.online).length;
    fleetCountBadge.textContent = String(onlineCount);

    if (!others.length) {
        fleetGrid.innerHTML = `<div class="muted">No other devices discovered under Fleet <b>${escapeHtml(hostConfig.fleetKey)}</b> yet.<br/>Open StreamLink Android, install StreamLink Agent, or run StreamLink Background Service on another laptop with the same Fleet Key.</div>`;
        return;
    }

    fleetGrid.innerHTML = '';
    others.forEach((dev) => {
        const card = document.createElement('div');
        card.className = 'dev-card' + (dev.online ? '' : ' offline');
        const platformBadge = dev.platform === 'android' ? 'Android' : 'Windows';
        const roleLabel = dev.role === 'agent' ? 'Bg Agent' : (dev.role === 'service' ? 'Bg Service' : 'Main App');
        const statusStr = dev.online ? (dev.sharing ? 'Online • Ready to Stream' : 'Online • Standby (Wake Ready)') : 'Offline';
        const dispText = (dev.displays && dev.displays[0]) ? dev.displays[0].label : (dev.osVersion || platformBadge);

        card.innerHTML = `
          <div class="dev-head">
            <div class="dev-name">${escapeHtml(dev.deviceName)}</div>
            <span class="dev-role">${platformBadge} • ${roleLabel}</span>
          </div>
          <div class="dev-meta">
            <div><span class="dot ${dev.online ? 'ok' : ''}" style="display:inline-block;margin-right:6px;"></span>${escapeHtml(statusStr)}</div>
            <div>ID: <b style="font-family:Consolas,monospace;color:#e2e8f0;">${escapeHtml(dev.deviceId)}</b> &nbsp;|&nbsp; ${escapeHtml(dispText)}</div>
          </div>
          <div class="dev-foot">
            <button class="btn ${dev.online ? 'btn-primary' : 'btn-outline'} btn-sm connect-fleet-btn" style="flex:1;" ${dev.online ? '' : 'disabled'}>Access Screen</button>
            <button class="btn btn-outline btn-sm remove-fleet-btn">Remove</button>
          </div>
        `;
        card.querySelector('.connect-fleet-btn').addEventListener('click', () => connectToFleetDevice(dev));
        card.querySelector('.remove-fleet-btn').addEventListener('click', () => {
            if (hostSocket && hostSocket.connected) {
                hostSocket.emit('fleet-remove', { fleetKey: hostConfig.fleetKey, deviceId: dev.deviceId });
            }
        });
        fleetGrid.appendChild(card);
    });
}

function connectToFleetDevice(dev) {
    const quality = viewerQualitySelect.value || '1080p';
    switchTab('viewer');
    if (dev.sharing && dev.roomId) {
        startIntegratedViewer(dev.roomId, quality, dev.deviceName);
        return;
    }
    setViewerUiStatus(`Waking ${dev.deviceName}...`, '');
    if (hostSocket && hostSocket.connected) {
        let joined = false;
        const onRoomReady = (evt) => {
            if (joined) return;
            if (evt && (evt.deviceId === dev.deviceId || evt.roomId === dev.roomId)) {
                joined = true;
                hostSocket.off('fleet-room-ready', onRoomReady);
                startIntegratedViewer(evt.roomId || dev.roomId, quality, dev.deviceName);
            }
        };
        hostSocket.on('fleet-room-ready', onRoomReady);
        hostSocket.emit('fleet-request-share', {
            fleetKey: hostConfig.fleetKey,
            targetDeviceId: dev.deviceId,
            requesterName: hostConfig.deviceName,
            quality
        }, (res) => {
            if (!res || !res.success) {
                hostSocket.off('fleet-room-ready', onRoomReady);
                setViewerUiStatus(res?.error || 'Target offline', 'err');
                return;
            }
            if (res.alreadySharing && !joined) {
                joined = true;
                hostSocket.off('fleet-room-ready', onRoomReady);
                startIntegratedViewer(res.roomId, quality, dev.deviceName);
            }
        });
        setTimeout(() => {
            if (!joined) {
                hostSocket.off('fleet-room-ready', onRoomReady);
                if (dev.roomId) startIntegratedViewer(dev.roomId, quality, dev.deviceName);
            }
        }, 4500);
    }
}

// =========================================================================
// 2. INTEGRATED REMOTE VIEWER (WITHIN DESKTOP SOFTWARE)
// =========================================================================
function syncViewerCanvasSize() {
    if (!viewerCanvas || !viewerVideo) return;
    const rect = viewerStage.getBoundingClientRect();
    viewerCanvas.width = Math.max(1, Math.round(rect.width));
    viewerCanvas.height = Math.max(1, Math.round(rect.height));
}
window.addEventListener('resize', syncViewerCanvasSize);

function getVideoDisplayRect() {
    const cRect = viewerCanvas.getBoundingClientRect();
    const vw = viewerVideo.videoWidth || 0;
    const vh = viewerVideo.videoHeight || 0;
    if (!vw || !vh || !cRect.width || !cRect.height) return { left: 0, top: 0, width: cRect.width || 1, height: cRect.height || 1 };
    const vidAspect = vw / vh;
    const boxAspect = cRect.width / cRect.height;
    let drawW = cRect.width, drawH = cRect.height, offX = 0, offY = 0;
    if (vidAspect > boxAspect) {
        drawW = cRect.width; drawH = cRect.width / vidAspect; offY = (cRect.height - drawH) / 2;
    } else {
        drawH = cRect.height; drawW = cRect.height * vidAspect; offX = (cRect.width - drawW) / 2;
    }
    return { left: offX, top: offY, width: drawW, height: drawH };
}

function mapMousePercent(clientX, clientY) {
    const cRect = viewerCanvas.getBoundingClientRect();
    const vr = getVideoDisplayRect();
    const x = (clientX - cRect.left - vr.left) / vr.width;
    const y = (clientY - cRect.top - vr.top) / vr.height;
    return { xPercent: Math.max(0, Math.min(1, x)), yPercent: Math.max(0, Math.min(1, y)) };
}

function sendViewerInput(obj) {
    if (viewerInputCh && viewerInputCh.readyState === 'open') {
        try { viewerInputCh.send(JSON.stringify(obj)); return; } catch (_) {}
    }
    if (viewerSocket && viewerSocket.connected && viewerHostId) {
        viewerSocket.emit('input-event', { targetId: viewerHostId, eventData: obj });
    }
}

function teardownViewer(statusText = 'Ready • Session Ended', state = 'ready') {
    activeSessionToken++;
    if (viewerStatsInterval) { clearInterval(viewerStatsInterval); viewerStatsInterval = null; }
    if (viewerInputCh) { try { viewerInputCh.close(); } catch (_) {} viewerInputCh = null; }
    if (viewerPc) {
        try { viewerPc.ontrack = null; viewerPc.onicecandidate = null; viewerPc.onconnectionstatechange = null; viewerPc.close(); } catch (_) {}
        viewerPc = null;
    }
    if (viewerSocket) {
        try {
            if (viewerRoomId) viewerSocket.emit('leave-room', { roomId: viewerRoomId, reason: 'LOCAL_USER_DISCONNECT' });
            viewerSocket.disconnect();
            viewerSocket.off();
        } catch (_) {}
        viewerSocket = null;
    }
    viewerVideo.srcObject = null;
    viewerEmptyHint.style.display = 'block';
    pendingViewerIce = [];
    viewerRoomId = null;
    viewerHostId = null;
    viewerStatsLabel.textContent = '-- FPS | -- ms';
    setViewerUiStatus(statusText, state);
}

function startIntegratedViewer(targetRoomCode, quality = '1080p', label = '') {
    teardownViewer(`Connecting to ${label || targetRoomCode}...`, '');
    const myToken = activeSessionToken;
    viewerRoomId = targetRoomCode;
    viewerControlBlocked = false;

    viewerSocket = io(hostConfig.serverUrl, {
        transports: ['polling', 'websocket'],
        timeout: 45000,
        reconnection: true
    });

    viewerSocket.on('connect', () => {
        if (myToken !== activeSessionToken) return;
        viewerSocket.emit('join-room', {
            roomId: targetRoomCode,
            deviceType: 'Windows Main App',
            quality
        }, (res) => {
            if (myToken !== activeSessionToken) return;
            if (!res || !res.success) {
                teardownViewer(res?.error || 'Room not found or offline', 'err');
                return;
            }
            setViewerUiStatus(`Negotiating with ${res.hostDeviceName || targetRoomCode}...`, '');
        });
    });

    viewerSocket.on('signal-offer', async ({ senderId, offer }) => {
        if (myToken !== activeSessionToken) return;
        viewerHostId = senderId;
        if (viewerPc) { try { viewerPc.close(); } catch (_) {} }
        viewerPc = new RTCPeerConnection({ iceServers });

        viewerPc.ontrack = (ev) => {
            if (myToken !== activeSessionToken) return;
            try {
                if (ev.receiver) {
                    ev.receiver.playoutDelayHint = 0;
                    if ('jitterBufferTarget' in ev.receiver) ev.receiver.jitterBufferTarget = 0;
                }
            } catch (_) {}
            const stream = (ev.streams && ev.streams[0]) || new MediaStream([ev.track]);
            viewerVideo.srcObject = stream;
            viewerVideo.play().catch(() => {});
            viewerEmptyHint.style.display = 'none';
            syncViewerCanvasSize();
        };

        viewerPc.onicecandidate = (ev) => {
            if (ev.candidate && viewerSocket && viewerSocket.connected) {
                viewerSocket.emit('signal-ice', { targetId: senderId, candidate: ev.candidate });
            }
        };

        viewerPc.onconnectionstatechange = () => {
            if (!viewerPc || myToken !== activeSessionToken) return;
            const st = viewerPc.connectionState;
            if (st === 'connected') {
                setViewerUiStatus(
                    viewerControlBlocked ? `View Only • Enable Accessibility on Phone` : `Live • ${label || targetRoomCode}`,
                    viewerControlBlocked ? '' : 'ok'
                );
                sendViewerInput({ type: 'request-host-info' });
                startViewerStatsLoop(myToken);
            } else if (st === 'failed') {
                setViewerUiStatus('Connection failed — retrying...', 'err');
            }
        };

        const handleViewerHostMessage = (msg) => {
            if (!msg || myToken !== activeSessionToken) return;
            if (msg.type === 'host-info') {
                if (msg.platform === 'android' && !viewerTouchMode) {
                    viewerTouchMode = true;
                    vToggleTouchBtn.textContent = 'Mode: Touch';
                }
                if (msg.controlAvailable === false) {
                    viewerControlBlocked = true;
                    setViewerUiStatus('View Only • Enable Accessibility on Phone (or USB ADB Tool)', '');
                } else if (msg.controlAvailable === true) {
                    viewerControlBlocked = false;
                    setViewerUiStatus(`Live • ${label || targetRoomCode}`, 'ok');
                }
            }
        };

        viewerPc.ondatachannel = (ev) => {
            if (ev.channel.label === 'remote-input') {
                viewerInputCh = ev.channel;
                viewerInputCh.onopen = () => sendViewerInput({ type: 'request-host-info' });
                viewerInputCh.onmessage = (msgEv) => {
                    try { handleViewerHostMessage(JSON.parse(msgEv.data)); } catch (_) {}
                };
            }
        };
        viewerSocket.off('remote-input-event');
        viewerSocket.on('remote-input-event', ({ eventData }) => handleViewerHostMessage(eventData));

        await viewerPc.setRemoteDescription(new RTCSessionDescription(offer));
        while (pendingViewerIce.length > 0) {
            const c = pendingViewerIce.shift();
            try { await viewerPc.addIceCandidate(new RTCIceCandidate(c)); } catch (_) {}
        }
        const ans = await viewerPc.createAnswer();
        await viewerPc.setLocalDescription(ans);
        viewerSocket.emit('signal-answer', { targetId: senderId, answer: ans });
    });

    viewerSocket.on('signal-ice', async ({ candidate }) => {
        if (!candidate || myToken !== activeSessionToken) return;
        if (viewerPc && viewerPc.remoteDescription && viewerPc.remoteDescription.type) {
            try { await viewerPc.addIceCandidate(new RTCIceCandidate(candidate)); } catch (_) {}
        } else {
            pendingViewerIce.push(candidate);
        }
    });

    viewerSocket.on('host-reconnecting', ({ timeoutSec }) => {
        if (myToken !== activeSessionToken) return;
        setViewerUiStatus(`Remote host reconnecting (${timeoutSec || 30}s)...`, '');
    });

    viewerSocket.on('host-disconnected', () => {
        if (myToken !== activeSessionToken) return;
        teardownViewer('Ready • Remote Host Ended Session', 'ready');
    });
}

function startViewerStatsLoop(token) {
    if (viewerStatsInterval) clearInterval(viewerStatsInterval);
    vLastBytes = 0; vLastTs = 0;
    viewerStatsInterval = setInterval(async () => {
        if (!viewerPc || token !== activeSessionToken) return;
        try {
            const stats = await viewerPc.getStats();
            let fps = null, rtt = null, mbps = null, w = 0, h = 0, pairId = null;
            stats.forEach((r) => { if (r.type === 'transport' && r.selectedCandidatePairId) pairId = r.selectedCandidatePairId; });
            stats.forEach((r) => {
                if (r.type === 'inbound-rtp' && r.kind === 'video') {
                    if (r.framesPerSecond !== undefined) fps = Math.round(r.framesPerSecond);
                    if (r.frameWidth) w = r.frameWidth;
                    if (r.frameHeight) h = r.frameHeight;
                    if (vLastTs && vLastBytes && r.bytesReceived >= vLastBytes) {
                        const dt = (r.timestamp - vLastTs) / 1000;
                        if (dt > 0) mbps = (((r.bytesReceived - vLastBytes) * 8) / (dt * 1e6)).toFixed(1);
                    }
                    vLastBytes = r.bytesReceived; vLastTs = r.timestamp;
                }
                if (r.type === 'candidate-pair' && r.state === 'succeeded' && (!pairId || r.id === pairId || r.nominated)) {
                    if (r.currentRoundTripTime !== undefined) rtt = Math.round(r.currentRoundTripTime * 1000);
                }
            });
            viewerStatsLabel.textContent = `${w && h ? `${w}x${h} | ` : ''}${fps !== null ? fps : '--'} FPS | ${rtt !== null ? rtt : '--'} ms${mbps !== null ? ` | ${mbps} Mbps` : ''}`;
        } catch (_) {}
    }, 1000);
}

// Mouse, Touch, Wheel & Keyboard events on Integrated Viewer Canvas
let lastMoveTs = 0;
viewerCanvas.addEventListener('mousedown', (e) => {
    viewerCanvas.focus();
    const { xPercent, yPercent } = mapMousePercent(e.clientX, e.clientY);
    viewerDragging = true;
    const btn = e.button === 2 ? 'right' : (e.button === 1 ? 'middle' : 'left');
    sendViewerInput({ type: viewerTouchMode ? 'touchstart' : 'mousedown', xPercent, yPercent, button: btn });
});
viewerCanvas.addEventListener('mousemove', (e) => {
    const now = performance.now();
    if (now - lastMoveTs < 16) return;
    lastMoveTs = now;
    if (viewerTouchMode && !viewerDragging) return;
    const { xPercent, yPercent } = mapMousePercent(e.clientX, e.clientY);
    sendViewerInput({ type: viewerDragging && viewerTouchMode ? 'touchmove' : 'mousemove', xPercent, yPercent });
});
viewerCanvas.addEventListener('mouseup', (e) => {
    viewerDragging = false;
    const { xPercent, yPercent } = mapMousePercent(e.clientX, e.clientY);
    const btn = e.button === 2 ? 'right' : (e.button === 1 ? 'middle' : 'left');
    sendViewerInput({ type: viewerTouchMode ? 'touchend' : 'mouseup', xPercent, yPercent, button: btn });
});
viewerCanvas.addEventListener('dblclick', (e) => {
    const { xPercent, yPercent } = mapMousePercent(e.clientX, e.clientY);
    sendViewerInput({ type: 'dblclick', xPercent, yPercent });
});
viewerCanvas.addEventListener('contextmenu', (e) => e.preventDefault());
viewerCanvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    sendViewerInput({ type: 'scroll', deltaY: e.deltaY, deltaX: e.deltaX });
}, { passive: false });

viewerCanvas.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && document.fullscreenElement === viewerStage) {
        e.preventDefault();
        document.exitFullscreen().catch(() => {});
        return;
    }
    if (!viewerPc) return;
    e.preventDefault();
    if (e.key && e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) {
        sendViewerInput({ type: 'text', text: e.key });
    } else {
        sendViewerInput({ type: 'keydown', key: e.key, code: e.code, ctrlKey: e.ctrlKey, altKey: e.altKey, shiftKey: e.shiftKey, autoRelease: false });
    }
});
viewerCanvas.addEventListener('keyup', (e) => {
    if (!viewerPc) return;
    sendViewerInput({ type: 'keyup', key: e.key, code: e.code });
});

vToggleTouchBtn.addEventListener('click', () => {
    viewerTouchMode = !viewerTouchMode;
    vToggleTouchBtn.textContent = viewerTouchMode ? 'Mode: Touch' : 'Mode: Mouse';
});
vMuteBtn.addEventListener('click', () => {
    viewerVideo.muted = !viewerVideo.muted;
    vMuteBtn.textContent = viewerVideo.muted ? 'Audio: Muted' : 'Audio: On';
});
vFullscreenBtn.addEventListener('click', () => {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else viewerStage.requestFullscreen().catch(() => {});
});
if (vExitFullscreenBtn) {
    vExitFullscreenBtn.addEventListener('click', () => {
        if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    });
}
if (vFsDisconnectBtn) {
    vFsDisconnectBtn.addEventListener('click', () => {
        if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
        teardownViewer('Ready • Session Ended', 'ready');
    });
}
document.addEventListener('fullscreenchange', () => {
    const isFs = document.fullscreenElement === viewerStage;
    if (viewerFsOverlay) viewerFsOverlay.style.display = isFs ? 'flex' : 'none';
    vFullscreenBtn.textContent = isFs ? 'Exit Fullscreen' : 'Fullscreen';
    syncViewerCanvasSize();
});
vDisconnectBtn.addEventListener('click', () => teardownViewer('Ready • Session Ended', 'ready'));
vShortcutSelect.addEventListener('change', () => {
    const v = vShortcutSelect.value;
    vShortcutSelect.value = '';
    if (v === 'win') sendViewerInput({ type: 'key_combo', codes: ['MetaLeft'] });
    else if (v === 'alttab') sendViewerInput({ type: 'key_combo', codes: ['AltLeft', 'Tab'] });
    else if (v === 'taskmgr') sendViewerInput({ type: 'key_combo', codes: ['ControlLeft', 'ShiftLeft', 'Escape'] });
    else if (v === 'android_back') sendViewerInput({ type: 'nav', action: 'back' });
    else if (v === 'android_home') sendViewerInput({ type: 'nav', action: 'home' });
    else if (v === 'android_recents') sendViewerInput({ type: 'nav', action: 'recents' });
});

// =========================================================================
// 3. HOST THIS PC + FLEET SOCKET
// =========================================================================
async function refreshDisplays() {
    displays = await ipcRenderer.invoke('get-displays');
    displaySelect.innerHTML = '';
    displays.forEach((d, i) => {
        const opt = document.createElement('option');
        opt.value = String(i);
        opt.textContent = d.label;
        if (d.isPrimary) opt.selected = true;
        displaySelect.appendChild(opt);
    });
    activeDisplay = displays.find((d) => d.isPrimary) || displays[0] || null;
    if (activeDisplay) {
        await ipcRenderer.invoke('set-active-display', {
            sourceId: activeDisplay.sourceId,
            bounds: activeDisplay.bounds,
            audioEnabled: hostConfig.audioEnabled
        });
    }
}

async function captureScreen(maxW = 1920, maxH = 1080, fps = 30) {
    const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: fps, max: Math.max(fps, 30) }, cursor: 'always', width: { max: maxW }, height: { max: maxH } },
        audio: hostConfig.audioEnabled
    });
    stream.getVideoTracks().forEach((t) => { t.contentHint = 'detail'; });
    return stream;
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
                baseDir: path.join(__dirname, '..'),
                bounds,
                fps: activeCaptureFps,
                onError: (e) => console.warn('[NoCursorCapture]', e && e.message)
            });
        }
        return noCursorHandle.track;
    }
    stopNoCursorHandle();
    const liveTrack = localStream && localStream.getVideoTracks().find((t) => t.readyState === 'live');
    if (liveTrack) return liveTrack;
    if (localStream) { localStream.getTracks().forEach((t) => { try { t.stop(); } catch (_) {} }); localStream = null; }
    localStream = await captureScreen(1920, 1080, activeCaptureFps);
    return localStream.getVideoTracks()[0];
}

async function applyHostVideoSource() {
    if (!hostPc) return;
    try {
        const nextTrack = await getOrCreateVideoTrackForMode();
        if (!nextTrack) return;
        const vs = hostPc.getSenders().find((s) => s.track && s.track.kind === 'video');
        if (vs && vs.track !== nextTrack) {
            await vs.replaceTrack(nextTrack);
            await applyVideoParameters(currentOfferQuality, currentOfferOptions);
        }
    } catch (err) {
        console.warn('[applyHostVideoSource]', err);
    }
}

function sendControlMessage(obj) {
    if (inputChannel && inputChannel.readyState === 'open') {
        try { inputChannel.send(JSON.stringify(obj)); } catch (_) {}
    }
}

async function sendHostInfo() {
    let volState = { volume: 50, muted: false };
    try { volState = await ipcRenderer.invoke('get-system-volume'); } catch (_) {}
    sendControlMessage({
        type: 'host-info',
        platform: 'windows',
        deviceName: hostConfig.deviceName,
        activeDisplayIndex: activeDisplay ? activeDisplay.index : 0,
        width: activeDisplay ? activeDisplay.width : 1920,
        height: activeDisplay ? activeDisplay.height : 1080,
        volume: volState ? volState.volume : 50,
        muted: Boolean(volState && volState.muted),
        displays: displays.map((d) => ({ index: d.index, label: d.label, width: d.width, height: d.height, isPrimary: d.isPrimary }))
    });
}

async function switchCaptureDisplay(displayIdx, fps = 30, maxW = 1920, maxH = 1080) {
    const target = displays[displayIdx] || displays[0];
    if (!target) return;
    activeDisplay = target;
    displaySelect.value = String(target.index);
    await ipcRenderer.invoke('set-active-display', { sourceId: target.sourceId, bounds: target.bounds, audioEnabled: hostConfig.audioEnabled });
    if (!hostPc && !localStream) return;
    stopNoCursorHandle();
    const newStream = await captureScreen(maxW, maxH, fps);
    const oldStream = localStream;
    localStream = newStream;
    if (hostPc) {
        await applyHostVideoSource();
        const na = newStream.getAudioTracks()[0];
        const as = hostPc.getSenders().find((s) => s.track && s.track.kind === 'audio');
        if (as && na) await as.replaceTrack(na);
    }
    if (oldStream) oldStream.getTracks().forEach((t) => { try { t.stop(); } catch (_) {} });
    sendHostInfo();
}

async function applyVideoParameters(quality = '1080p', options = {}) {
    currentOfferQuality = quality || currentOfferQuality || '1080p';
    if (options && typeof options === 'object') currentOfferOptions = { ...currentOfferOptions, ...options };
    if (options && options.maxFps >= 10 && options.maxFps <= 60) activeCaptureFps = options.maxFps;
    if (!hostPc) return;
    const vs = hostPc.getSenders().find((s) => s.track && s.track.kind === 'video');
    if (!vs) return;
    let maxBitrate = currentOfferQuality === 'low-latency' ? 2_500_000 : (currentOfferQuality === '720p' ? 5_500_000 : 8_000_000);
    let minBitrate = currentOfferQuality === 'low-latency' ? 600_000 : 1_200_000;
    if (currentOfferOptions && currentOfferOptions.highQualityColor) maxBitrate = Math.max(maxBitrate, 8_000_000);
    try {
        const p = vs.getParameters();
        p.degradationPreference = 'maintain-resolution';
        if (!p.encodings || !p.encodings.length) p.encodings = [{}];
        p.encodings[0].scaleResolutionDownBy = 1.0;
        p.encodings[0].minBitrate = minBitrate;
        p.encodings[0].maxBitrate = maxBitrate;
        p.encodings[0].maxFramerate = activeCaptureFps;
        await vs.setParameters(p);
    } catch (_) {}
}

function closeHostPeerConnection(stopCapture = false) {
    ipcRenderer.send('viewer-active', false);
    ipcRenderer.send('inject', { type: 'cursor-visibility', visible: true });
    stopNoCursorHandle();
    if (hostKeepaliveTimer) { clearInterval(hostKeepaliveTimer); hostKeepaliveTimer = null; }
    if (hostRecoveryTimer) { clearTimeout(hostRecoveryTimer); hostRecoveryTimer = null; }
    if (hostStatsInterval) { clearInterval(hostStatsInterval); hostStatsInterval = null; }
    if (statsEl) statsEl.textContent = 'Ready • 24x7';
    pendingHostIce = [];
    activeViewerId = null;
    if (inputChannel) { try { inputChannel.close(); } catch (_) {} inputChannel = null; }
    if (fileChannel) { try { fileChannel.close(); } catch (_) {} fileChannel = null; }
    if (hostPc) {
        try { hostPc.onicecandidate = null; hostPc.onconnectionstatechange = null; hostPc.close(); } catch (_) {}
        hostPc = null;
    }
    if (stopCapture && localStream) {
        localStream.getTracks().forEach((t) => { try { t.stop(); } catch (_) {} });
        localStream = null;
    }
}

async function startOfferForViewer(viewerId, quality = '1080p', options = {}, iceRestart = false) {
    if (!viewerId || !hostSocket || !hostSocket.connected) return;
    currentOfferQuality = quality || '1080p';
    currentOfferOptions = options || {};
    if (options && typeof options.hideCursor === 'boolean') {
        wantCursorHidden = options.hideCursor;
    }
    if (options && options.maxFps >= 10 && options.maxFps <= 60) {
        activeCaptureFps = options.maxFps;
    }

    if (iceRestart && hostPc && hostPc.signalingState === 'stable') {
        try {
            const offer = await hostPc.createOffer({ iceRestart: true });
            offer.sdp = tuneSdpForScreenShare(offer.sdp);
            await hostPc.setLocalDescription(offer);
            hostSocket.emit('signal-offer', { targetId: viewerId, offer });
            return;
        } catch (err) {
            console.warn('[ICE restart failed, rebuilding PC]', err);
        }
    }

    const keepCursorPref = wantCursorHidden;
    closeHostPeerConnection(false);
    wantCursorHidden = keepCursorPref;
    activeViewerId = viewerId;

    try {
        const hasLiveGdm = localStream && localStream.getVideoTracks().some((t) => t.readyState === 'live');
        if (!hasLiveGdm) {
            if (localStream) localStream.getTracks().forEach((t) => { try { t.stop(); } catch (_) {} });
            localStream = await captureScreen(1920, 1080, activeCaptureFps);
        }
    } catch (err) {
        setStatus('Capture Error', 'err');
        return;
    }

    hostPc = new RTCPeerConnection({ iceServers });
    hostPc.onicecandidate = (ev) => {
        if (ev.candidate && hostSocket && hostSocket.connected) {
            hostSocket.emit('signal-ice', { targetId: viewerId, candidate: ev.candidate });
        }
    };
    hostPc.onconnectionstatechange = () => {
        if (!hostPc) return;
        const s = hostPc.connectionState;
        if (s === 'connected') {
            if (hostRecoveryTimer) { clearTimeout(hostRecoveryTimer); hostRecoveryTimer = null; }
            setStatus('Viewer Connected', 'ok');
            ipcRenderer.send('viewer-active', true);
            applyVideoParameters(currentOfferQuality, currentOfferOptions);
            startHostStatsMonitor();
        } else if (s === 'disconnected') {
            if (hostRecoveryTimer) clearTimeout(hostRecoveryTimer);
            hostRecoveryTimer = setTimeout(() => {
                if (hostPc && hostPc.connectionState === 'disconnected' && activeViewerId) {
                    setStatus('Healing stream...', 'ready');
                    startOfferForViewer(activeViewerId, currentOfferQuality, currentOfferOptions, true);
                }
            }, 3500);
        } else if (s === 'failed') {
            if (hostRecoveryTimer) clearTimeout(hostRecoveryTimer);
            const target = activeViewerId;
            if (target && hostSocket && hostSocket.connected) {
                setStatus('Reconnecting stream...', 'ready');
                hostRecoveryTimer = setTimeout(() => {
                    if (activeViewerId === target) {
                        startOfferForViewer(target, currentOfferQuality, currentOfferOptions, false);
                    }
                }, 600);
            } else {
                closeHostPeerConnection(true);
            }
        }
    };

    try {
        const videoTrack = await getOrCreateVideoTrackForMode();
        if (videoTrack) hostPc.addTrack(videoTrack, localStream);
        const audioTrack = localStream && localStream.getAudioTracks()[0];
        if (audioTrack) hostPc.addTrack(audioTrack, localStream);
    } catch (err) {
        localStream.getTracks().forEach((t) => hostPc.addTrack(t, localStream));
    }

    inputChannel = hostPc.createDataChannel('remote-input', { ordered: true });
    inputChannel.onopen = () => {
        sendHostInfo();
        if (hostKeepaliveTimer) clearInterval(hostKeepaliveTimer);
        hostKeepaliveTimer = setInterval(() => {
            if (inputChannel && inputChannel.readyState === 'open') {
                sendControlMessage({ type: 'keepalive', ts: Date.now() });
            }
        }, 5000);
    };
    inputChannel.onmessage = (ev) => { try { handleIncomingControlMessage(JSON.parse(ev.data)); } catch (_) {} };
    fileChannel = hostPc.createDataChannel('file', { ordered: true });
    setupFileChannel(fileChannel);

    const offer = await hostPc.createOffer();
    offer.sdp = tuneSdpForScreenShare(offer.sdp);
    await hostPc.setLocalDescription(offer);
    await applyVideoParameters(currentOfferQuality, currentOfferOptions);
    hostSocket.emit('signal-offer', { targetId: viewerId, offer });
}

function startHostStatsMonitor() {
    if (hostStatsInterval) clearInterval(hostStatsInterval);
    lastBytesSent = 0; lastStatsTs = 0;
    hostStatsInterval = setInterval(async () => {
        if (!hostPc || hostPc.connectionState !== 'connected') { clearInterval(hostStatsInterval); return; }
        try {
            const stats = await hostPc.getStats();
            let fps = null, rtt = null, mbps = null, w = 0, h = 0, pairId = null;
            stats.forEach((r) => { if (r.type === 'transport' && r.selectedCandidatePairId) pairId = r.selectedCandidatePairId; });
            stats.forEach((r) => {
                if (r.type === 'outbound-rtp' && r.kind === 'video') {
                    if (r.framesPerSecond !== undefined) fps = Math.round(r.framesPerSecond);
                    if (r.frameWidth) w = r.frameWidth; if (r.frameHeight) h = r.frameHeight;
                    if (lastStatsTs && lastBytesSent && r.bytesSent >= lastBytesSent) {
                        const dt = (r.timestamp - lastStatsTs) / 1000;
                        if (dt > 0) mbps = (((r.bytesSent - lastBytesSent) * 8) / (dt * 1e6)).toFixed(1);
                    }
                    lastBytesSent = r.bytesSent; lastStatsTs = r.timestamp;
                }
                if (r.type === 'candidate-pair' && r.state === 'succeeded' && (!pairId || r.id === pairId || r.nominated)) {
                    if (r.currentRoundTripTime !== undefined) rtt = Math.round(r.currentRoundTripTime * 1000);
                }
            });
            statsEl.textContent = `${w}x${h} | ${fps !== null ? fps : '--'} FPS | ${rtt !== null ? rtt : '--'}ms | ${mbps !== null ? mbps : '0.0'} Mbps`;
        } catch (_) {}
    }, 1000);
}

function setupFileChannel(ch) {
    ch.binaryType = 'arraybuffer';
    ch.onmessage = async (e) => {
        if (typeof e.data === 'string') {
            try {
                const m = JSON.parse(e.data);
                if (m.t === 'meta') { incomingFile = { name: m.name, chunks: [] }; fileToast('Receiving ' + m.name); }
                else if (m.t === 'end' && incomingFile) {
                    const f = incomingFile; incomingFile = null;
                    const arr = new Uint8Array(await new Blob(f.chunks).arrayBuffer());
                    const saved = await ipcRenderer.invoke('save-file', { name: f.name, buffer: arr });
                    fileToast(saved ? ('Saved: ' + saved) : 'Save cancelled');
                }
            } catch (_) {}
        } else if (incomingFile) incomingFile.chunks.push(e.data);
    };
}

function startClipboardWatcher() {
    if (clipboardTimer) clearInterval(clipboardTimer);
    clipboardTimer = setInterval(async () => {
        if (!hostConfig.clipboardSyncEnabled || !inputChannel || inputChannel.readyState !== 'open') return;
        const txt = await ipcRenderer.invoke('read-clipboard');
        if (txt && txt !== lastClipboardText && txt !== lastRemoteClipboardText) {
            lastClipboardText = txt;
            sendControlMessage({ type: 'clipboard', text: txt });
        }
    }, 1200);
}

async function handleIncomingControlMessage(msg) {
    if (!msg || !msg.type) return;
    if (msg.type === 'keepalive') return;
    if (msg.type === 'cursor-visibility') {
        wantCursorHidden = !msg.visible;
        await applyHostVideoSource();
        return;
    }
    if (msg.type === 'switch-display' && typeof msg.displayIndex === 'number') return switchCaptureDisplay(msg.displayIndex);
    if (msg.type === 'stream-options') return applyVideoParameters(msg.quality || currentOfferQuality || '1080p', msg);
    if (msg.type === 'clipboard' && hostConfig.clipboardSyncEnabled && typeof msg.text === 'string') {
        lastRemoteClipboardText = msg.text; lastClipboardText = msg.text;
        await ipcRenderer.invoke('write-clipboard', msg.text);
        return;
    }
    if (msg.type === 'request-host-info') return sendHostInfo();
    ipcRenderer.send('inject', msg);
}

ipcRenderer.on('host-volume', (_e, vol) => {
    if (vol && typeof vol.volume === 'number') {
        sendControlMessage({ type: 'host-volume', volume: vol.volume, muted: Boolean(vol.muted) });
    }
});

async function connectSocket() {
    if (hostSocket) {
        try {
            if (roomId) hostSocket.emit('stop-hosting', { roomId });
            hostSocket.disconnect();
            hostSocket.off();
        } catch (_) {}
    }

    setStatus('Waking server...', 'ready');
    await warmUpAndLoadTurn(hostConfig.serverUrl);

    hostSocket = io(hostConfig.serverUrl, {
        transports: ['polling', 'websocket'],
        timeout: 45000,
        reconnection: true,
        reconnectionAttempts: Infinity,
        reconnectionDelay: 1500
    });

    function ensureHostRoom() {
        if (!hostSocket || !hostSocket.connected) return;
        hostSocket.emit('create-room', {
            deviceType: 'Windows Host',
            deviceName: hostConfig.deviceName,
            roomId: deviceId
        }, (res) => {
            if (res && res.success) {
                roomId = res.roomId;
                showCode(roomId);
                if (!activeViewerId) setStatus('Online • 24x7 Ready', 'ok');
            }
        });
    }

    hostSocket.on('connect', () => {
        hostSocket.emit('fleet-register', {
            fleetKey: hostConfig.fleetKey,
            deviceId,
            deviceName: hostConfig.deviceName,
            platform: 'windows',
            role: 'main',
            sharing: true,
            roomId: deviceId,
            capabilities: ['host', 'viewer', 'os-input', 'adb-provisioner'],
            osVersion: 'Windows Desktop',
            displays: displays.map((d) => ({ index: d.index, label: d.label, width: d.width, height: d.height }))
        }, (res) => {
            if (res && res.success) renderFleetDevices(res.devices);
        });

        ensureHostRoom();
    });

    if (roomKeepaliveTimer) clearInterval(roomKeepaliveTimer);
    roomKeepaliveTimer = setInterval(() => {
        if (hostSocket && hostSocket.connected) {
            hostSocket.emit('keep-alive-ping');
            if (!activeViewerId) ensureHostRoom();
        }
    }, 30000);

    hostSocket.on('connect_error', (err) => {
        setStatus(`Connecting (${err.message || 'retry'})...`, '');
    });
    hostSocket.on('disconnect', () => setStatus('Reconnecting...', 'err'));
    hostSocket.on('fleet-devices', (d) => renderFleetDevices(d.devices));

    hostSocket.on('fleet-start-share', async () => {
        ensureHostRoom();
    });

    hostSocket.on('viewer-connected', async ({ viewerId, quality, options }) => {
        setStatus('Viewer joining...', 'ready');
        wantCursorHidden = Boolean(options && options.hideCursor);
        await startOfferForViewer(viewerId, quality || '1080p', options || {}, false);
    });

    hostSocket.on('signal-answer', async ({ answer }) => {
        if (hostPc && answer) {
            await hostPc.setRemoteDescription(new RTCSessionDescription(answer));
            while (pendingHostIce.length > 0) {
                const c = pendingHostIce.shift();
                try { await hostPc.addIceCandidate(new RTCIceCandidate(c)); } catch (_) {}
            }
            await applyVideoParameters(currentOfferQuality, currentOfferOptions);
        }
    });

    hostSocket.on('signal-ice', async ({ candidate }) => {
        if (!candidate) return;
        if (hostPc && hostPc.remoteDescription && hostPc.remoteDescription.type) {
            try { await hostPc.addIceCandidate(new RTCIceCandidate(candidate)); } catch (_) {}
        } else pendingHostIce.push(candidate);
    });

    hostSocket.on('quality-preference', async ({ quality, options }) => applyVideoParameters(quality, options || {}));
    hostSocket.on('remote-input-event', ({ eventData }) => handleIncomingControlMessage(eventData));
    hostSocket.on('viewer-disconnected', () => {
        wantCursorHidden = false;
        closeHostPeerConnection(true);
        setStatus('Online • 24x7 Ready', 'ok');
    });
}

// =========================================================================
// 4. ADB DEAD-SCREEN PROVISIONER UI
// =========================================================================
function appendAdbLog(text) {
    adbLogBox.textContent = text;
    adbLogBox.scrollTop = adbLogBox.scrollHeight;
}

async function scanAdbDevices() {
    adbDeviceList.textContent = 'Scanning USB ADB devices...';
    const res = await ipcRenderer.invoke('adb-scan');
    if (!res.ok) {
        adbDeviceList.innerHTML = `<span style="color:#f87171;">ADB scan error: ${escapeHtml(res.error)}</span>`;
        return;
    }
    if (!res.devices.length) {
        adbDeviceList.innerHTML = 'No USB Android devices found. Enable <b>USB Debugging</b> on the device (or use a USB OTG mouse if screen works partially) and reconnect cable.';
        return;
    }
    adbDeviceList.innerHTML = '';
    res.devices.forEach((d) => {
        if (!selectedAdbSerial && d.state === 'device') selectedAdbSerial = d.serial;
        const row = document.createElement('div');
        row.style.cssText = 'padding:10px;border:1px solid #23314d;border-radius:10px;margin-bottom:8px;background:#0e1526;';
        row.innerHTML = `
          <div style="display:flex;justify-content:space-between;align-items:center;">
            <b>${escapeHtml(d.model)} (${escapeHtml(d.serial)})</b>
            <span class="dev-role">${escapeHtml(d.state)} • Android ${escapeHtml(d.androidVersion)}</span>
          </div>
          <div class="muted" style="margin:5px 0;">Res: ${escapeHtml(d.resolution)} | Agent APK: ${d.agentInstalled ? 'Installed' : 'Not installed'} | Acc: ${d.accessibilityOn ? 'ON' : 'OFF'}</div>
          <div style="display:flex;gap:8px;margin-top:6px;">
            <button class="btn btn-primary btn-sm prov-btn" ${d.state === 'device' ? '' : 'disabled'}>Install &amp; Start Bg Service</button>
            <button class="btn btn-outline btn-sm sel-btn" ${d.state === 'device' ? '' : 'disabled'}>Preview Screen</button>
          </div>
        `;
        row.querySelector('.prov-btn').addEventListener('click', async () => {
            selectedAdbSerial = d.serial;
            appendAdbLog(`Provisioning ${d.model} (${d.serial})...`);
            const out = await ipcRenderer.invoke('adb-provision-agent', {
                serial: d.serial,
                fleetKey: hostConfig.fleetKey,
                serverUrl: hostConfig.serverUrl
            });
            appendAdbLog(out.log);
            if (out.ok) scanAdbDevices();
        });
        row.querySelector('.sel-btn').addEventListener('click', async () => {
            selectedAdbSerial = d.serial;
            await refreshAdbScreen();
        });
        adbDeviceList.appendChild(row);
    });
}

async function refreshAdbScreen() {
    if (!selectedAdbSerial) return;
    const shot = await ipcRenderer.invoke('adb-screencap', selectedAdbSerial);
    if (shot && shot.ok) {
        adbPreviewImg.src = shot.dataUrl;
        adbPreviewImg.style.display = 'block';
        adbPreviewHint.style.display = 'none';
    }
}

adbPreviewImg.onload = () => {
    adbNaturalW = adbPreviewImg.naturalWidth || 1080;
    adbNaturalH = adbPreviewImg.naturalHeight || 2400;
};
adbPreviewImg.addEventListener('click', async (e) => {
    if (!selectedAdbSerial) return;
    const rect = adbPreviewImg.getBoundingClientRect();
    const rx = ((e.clientX - rect.left) / rect.width) * adbNaturalW;
    const ry = ((e.clientY - rect.top) / rect.height) * adbNaturalH;
    await ipcRenderer.invoke('adb-input', { serial: selectedAdbSerial, type: 'tap', x: rx, y: ry });
    setTimeout(refreshAdbScreen, 450);
});
document.querySelectorAll('.adb-key').forEach((b) => {
    b.addEventListener('click', async () => {
        if (!selectedAdbSerial) return;
        await ipcRenderer.invoke('adb-input', { serial: selectedAdbSerial, type: 'key', keycode: b.dataset.key });
        setTimeout(refreshAdbScreen, 450);
    });
});
adbScanBtn.addEventListener('click', scanAdbDevices);
adbShotBtn.addEventListener('click', refreshAdbScreen);

// =========================================================================
// STARTUP & EVENT WIRING
// =========================================================================
async function start() {
    deviceId = await ipcRenderer.invoke('get-device-id');
    lanIpAddress = await ipcRenderer.invoke('get-lan-ip');
    hostConfig = await ipcRenderer.invoke('get-host-config');

    chkRemoteControl.checked = hostConfig.remoteControlEnabled !== false;
    chkAudio.checked = hostConfig.audioEnabled !== false;
    chkClipboard.checked = hostConfig.clipboardSyncEnabled !== false;

    fleetKeyInput.value = hostConfig.fleetKey || 'STREAMLINK-HOME';
    deviceNameInput.value = hostConfig.deviceName || 'Windows PC';
    serverUrlInput.value = hostConfig.serverUrl;
    topFleetBadge.textContent = `FLEET: ${hostConfig.fleetKey}`;
    serverLabel.textContent = hostConfig.serverUrl;

    await refreshDisplays();
    await warmUpAndLoadTurn(hostConfig.serverUrl);
    showCode(deviceId);

    startClipboardWatcher();
    connectSocket();

    quickConnectBtn.addEventListener('click', () => {
        const code = (quickCodeInput.value || '').trim();
        if (!/^\d{6}$/.test(code)) { fileToast('Enter a valid 6-digit device code'); return; }
        switchTab('viewer');
        startIntegratedViewer(code, viewerQualitySelect.value || '1080p', `Device ${code}`);
    });
    openViewerBtn.addEventListener('click', () => ipcRenderer.invoke('open-viewer-window', hostConfig.serverUrl));
    refreshFleetBtn.addEventListener('click', () => {
        if (hostSocket && hostSocket.connected) {
            hostSocket.emit('fleet-list', { fleetKey: hostConfig.fleetKey }, (r) => { if (r && r.success) renderFleetDevices(r.devices); });
        }
    });

    displaySelect.addEventListener('change', () => switchCaptureDisplay(parseInt(displaySelect.value, 10) || 0));
    chkRemoteControl.addEventListener('change', () => ipcRenderer.invoke('set-remote-control-enabled', chkRemoteControl.checked));
    chkAudio.addEventListener('change', async () => {
        hostConfig.audioEnabled = chkAudio.checked;
        await ipcRenderer.invoke('save-host-config', { audioEnabled: chkAudio.checked });
        if (activeDisplay) await switchCaptureDisplay(activeDisplay.index);
    });
    chkClipboard.addEventListener('change', () => ipcRenderer.invoke('save-host-config', { clipboardSyncEnabled: chkClipboard.checked }));

    reshareHostBtn.addEventListener('click', () => switchCaptureDisplay(activeDisplay ? activeDisplay.index : 0));
    copyCodeBtn.addEventListener('click', () => {
        if (!roomId) return;
        navigator.clipboard.writeText(roomId);
        copyCodeBtn.textContent = 'Copied!';
        setTimeout(() => { copyCodeBtn.textContent = 'Copy Code'; }, 1500);
    });

    applyServerBtn.addEventListener('click', async () => {
        const sUrl = (serverUrlInput.value || '').trim().replace(/\/+$/, '');
        const fKey = (fleetKeyInput.value || 'STREAMLINK-HOME').trim().toUpperCase();
        const dName = (deviceNameInput.value || hostConfig.deviceName).trim();
        if (!/^https?:\/\/.+/.test(sUrl)) { fileToast('Enter valid http:// or https:// URL'); return; }
        hostConfig = await ipcRenderer.invoke('save-host-config', { serverUrl: sUrl, fleetKey: fKey, deviceName: dName });
        topFleetBadge.textContent = `FLEET: ${hostConfig.fleetKey}`;
        serverLabel.textContent = hostConfig.serverUrl;
        renderQrCode(roomId || deviceId);
        connectSocket();
        fileToast('Settings applied & reconnecting...');
    });

    resetCloudBtn.addEventListener('click', () => { serverUrlInput.value = 'https://streamlink-server.onrender.com'; applyServerBtn.click(); });
    useLocalBtn.addEventListener('click', () => { serverUrlInput.value = 'http://localhost:3000'; applyServerBtn.click(); });

    ipcRenderer.on('open-viewer-request', () => switchTab('viewer'));
    ipcRenderer.on('host-quitting', () => {
        teardownViewer();
        if (hostSocket && hostSocket.connected && roomId) hostSocket.emit('stop-hosting', { roomId, reason: 'HOST_QUIT' });
        closeHostPeerConnection();
    });
}

start();
