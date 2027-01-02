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
const fs = require('fs');
const path = require('path');
const { startNoCursorCapture, tuneSdpForScreenShare } = require('../nocursor-capture');
const { getClipboardTempDir, sanitizeFileName } = require('../clipboard-sync');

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
const viewerInputBadge = document.getElementById('viewerInputBadge');
const viewerStatsLabel = document.getElementById('viewerStatsLabel');
const viewerVideo = document.getElementById('viewerVideo');
const viewerCanvas = document.getElementById('viewerCanvas');
const viewerStage = document.getElementById('viewerStage');
const viewerEmptyHint = document.getElementById('viewerEmptyHint');
const vToggleTouchBtn = document.getElementById('vToggleTouchBtn');
const vSyncCursorBtn = document.getElementById('vSyncCursorBtn');
const vMuteBtn = document.getElementById('vMuteBtn');
const vShortcutSelect = document.getElementById('vShortcutSelect');
const vRestartBtn = document.getElementById('vRestartBtn');
const vShutdownBtn = document.getElementById('vShutdownBtn');
const vFullscreenBtn = document.getElementById('vFullscreenBtn');
const vDisconnectBtn = document.getElementById('vDisconnectBtn');
const viewerFsOverlay = document.getElementById('viewerFsOverlay');
const fsMenuHandle = document.getElementById('fsMenuHandle');
const fsMenuArrow = document.getElementById('fsMenuArrow');
const fsDropdownMenu = document.getElementById('fsDropdownMenu');
const vFsUacYesBtn = document.getElementById('vFsUacYesBtn');
const vFsUacNoBtn = document.getElementById('vFsUacNoBtn');
const vFsAltTabBtn = document.getElementById('vFsAltTabBtn');
const vFsWinBtn = document.getElementById('vFsWinBtn');
const vFsTaskMgrBtn = document.getElementById('vFsTaskMgrBtn');
const vFsCursorToggleBtn = document.getElementById('vFsCursorToggleBtn');
const vFsRestartBtn = document.getElementById('vFsRestartBtn');
const vFsShutdownBtn = document.getElementById('vFsShutdownBtn');
const vExitFullscreenBtn = document.getElementById('vExitFullscreenBtn');
const vFsDisconnectBtn = document.getElementById('vFsDisconnectBtn');
const uacOverlay = document.getElementById('uacOverlay');
const uacFrameImg = document.getElementById('uacFrameImg');
const uacAllowBtn = document.getElementById('uacAllowBtn');
const uacDenyBtn = document.getElementById('uacDenyBtn');
const uacRefreshBtn = document.getElementById('uacRefreshBtn');
const uacHideBtn = document.getElementById('uacHideBtn');
const powerModal = document.getElementById('powerModal');
const powerModalTitle = document.getElementById('powerModalTitle');
const powerModalDesc = document.getElementById('powerModalDesc');
const powerCancelBtn = document.getElementById('powerCancelBtn');
const powerConfirmBtn = document.getElementById('powerConfirmBtn');
const powerBanner = document.getElementById('powerBanner');
const powerBannerText = document.getElementById('powerBannerText');
const powerAbortBtn = document.getElementById('powerAbortBtn');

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
let activeCaptureFps = 60;
let hostKeepaliveTimer = null;
let hostRecoveryTimer = null;
let roomKeepaliveTimer = null;
let hostStatsInterval = null;
let lastBytesSent = 0;
let lastStatsTs = 0;
let lastClipboardText = '';
let lastRemoteClipboardText = '';
let lastClipSig = '';
let lastRemoteClipSig = '';
let clipboardTimer = null;
let viewerFileCh = null;
let viewerClipTimer = null;
let hostUacTimer = null;
let hostUacWasActive = false;
let hostUacLastFrameTs = 0;
let uacUserHidden = false;
let incomingClipImg = null;
let incomingClipBatch = null;
let vIncomingFile = null;
let vIncomingClipImg = null;
let vIncomingClipBatch = null;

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
let viewerCursorMode = 'remote-only'; // 'remote-only' (hide primary cursor in viewport) | 'dot' (show cyan guide dot)
let viewerKeyboardArmed = false;
let viewerKeyboardLocked = false;
let viewerCanvasDirty = false;
let viewerMoveTimer = null;
let viewerTabActive = false;
let viewerDragging = false;
let viewerActivePointerId = null;
let activeSessionToken = 0;
let viewerControlBlocked = false;
let viewerActiveLabel = '';
let viewerPlatform = '';
let viewerLastAckTs = 0;
let viewerRemoteSysBridge = false;
let viewerLastSentMoveTs = 0;
let viewerLastMovePerfTs = 0;
let viewerLastTransport = 'idle';
let viewerPendingMove = null;
let viewerMoveScheduled = false;
let viewerMouseX = -100;
let viewerMouseY = -100;
let viewerMousePctX = -1;
let viewerMousePctY = -1;
let viewerMouseInside = false;
let viewerRemoteCursor = null; // { xPercent, yPercent, ts }
const viewerRipples = [];
let pendingPowerAction = null;
let powerBannerTimer = null;
let electronIsFullScreen = false;
let isPseudoFullScreen = false;

// ADB state
let selectedAdbSerial = null;
let adbNaturalW = 1080;
let adbNaturalH = 2400;

function switchTab(tabId) {
    navBtns.forEach((b) => b.classList.toggle('active', b.dataset.tab === tabId));
    tabPanes.forEach((p) => p.classList.toggle('active', p.id === `tab-${tabId}`));
    viewerTabActive = (tabId === 'viewer');
    const titles = {
        fleet: 'My Fleet Devices',
        viewer: 'Remote Screen Viewer',
        host: 'Share This PC (Host)',
        adb: 'Dead-Screen USB ADB Tool',
        settings: 'Fleet & Server Settings'
    };
    pageTitleEl.textContent = titles[tabId] || 'StreamLink Pro';
    if (tabId === 'viewer') syncViewerCanvasSize();
    else {
        setLocalCursorHidden(false);
        releaseRemoteModifiers();
        syncKeyboardCaptureState();
    }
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
const viewerCtx = viewerCanvas ? viewerCanvas.getContext('2d') : null;

function setViewerInputBadge(text, state = '') {
    if (!viewerInputBadge) return;
    viewerInputBadge.textContent = text;
    viewerInputBadge.className = 'btn-sm-chip' + (state ? ' ' + state : '');
}

function updateViewerTransportBadge() {
    if (!viewerPc) {
        setViewerInputBadge('Input: Idle', '');
        return;
    }
    if (viewerControlBlocked) {
        setViewerInputBadge('Input: Blocked', 'err');
        return;
    }
    const chOpen = viewerInputCh && viewerInputCh.readyState === 'open';
    const ackFresh = viewerLastAckTs > 0 && (Date.now() - viewerLastAckTs < 4000);
    const sysTag = viewerRemoteSysBridge ? ' • SYS' : (ackFresh ? ' • Live' : '');
    if (chOpen) {
        setViewerInputBadge(`Input: DC${sysTag}`, 'ok');
    } else if (viewerSocket && viewerSocket.connected && viewerRoomId) {
        setViewerInputBadge(`Input: Relay${sysTag}`, 'warn');
    } else {
        setViewerInputBadge('Input: Offline', 'err');
    }
}

function syncViewerCanvasSize() {
    if (!viewerCanvas || !viewerStage) return;
    const rect = viewerStage.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    if (viewerCanvas.width !== w || viewerCanvas.height !== h) {
        viewerCanvas.width = w;
        viewerCanvas.height = h;
    }
}
window.addEventListener('resize', syncViewerCanvasSize);
if (typeof ResizeObserver === 'function' && viewerStage) {
    new ResizeObserver(() => syncViewerCanvasSize()).observe(viewerStage);
}
if (viewerVideo) {
    viewerVideo.addEventListener('loadedmetadata', () => { syncViewerCanvasSize(); setTimeout(syncViewerCanvasSize, 80); });
    viewerVideo.addEventListener('resize', syncViewerCanvasSize);
}

function setLocalCursorHidden(hidden) {
    if (!viewerCanvas) return;
    const shouldHide = Boolean(hidden && viewerPc && viewerCursorMode === 'remote-only' && !isLocalUiModalOpen());
    viewerCanvas.classList.toggle('hide-local-cursor', shouldHide);
}

function isLocalUiModalOpen() {
    return Boolean((powerModal && powerModal.classList.contains('open')) || (uacOverlay && uacOverlay.classList.contains('open')));
}

function isEditableFocused() {
    const el = document.activeElement;
    if (!el) return false;
    const tag = (el.tagName || '').toUpperCase();
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}

function shouldCaptureKeyboard() {
    return Boolean(
        viewerPc &&
        viewerTabActive &&
        !isLocalUiModalOpen() &&
        !isEditableFocused() &&
        (isViewerFullscreen() || viewerMouseInside || document.activeElement === viewerCanvas)
    );
}

function syncKeyboardCaptureState() {
    const active = shouldCaptureKeyboard();
    if (active !== viewerKeyboardArmed) {
        viewerKeyboardArmed = active;
        try { ipcRenderer.send('viewer-keyboard-active', active); } catch (_) {}
    }
}

function releaseRemoteModifiers() {
    if (viewerPc) {
        sendViewerInput({ type: 'release-modifiers' });
    }
}

async function lockViewerKeyboard() {
    if (!isViewerFullscreen() || viewerKeyboardLocked || isLocalUiModalOpen() || isEditableFocused()) return;
    try {
        if (navigator.keyboard && navigator.keyboard.lock) {
            // Do NOT lock Escape or F11 so exiting fullscreen is always instant!
            await navigator.keyboard.lock([
                'Tab', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight',
                'ControlLeft', 'ControlRight', 'ShiftLeft', 'ShiftRight',
                'KeyD', 'KeyE', 'KeyR', 'KeyS', 'KeyX', 'KeyV', 'KeyL', 'KeyW', 'KeyQ',
                'F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F12'
            ]);
            viewerKeyboardLocked = true;
        }
    } catch (_) {
        viewerKeyboardLocked = false;
    }
}

function unlockViewerKeyboard() {
    viewerKeyboardLocked = false;
    try {
        if (navigator.keyboard && navigator.keyboard.unlock) navigator.keyboard.unlock();
    } catch (_) {}
}

function rearmViewerSessionOnFocus() {
    if (!viewerPc || !viewerTabActive || isLocalUiModalOpen() || isEditableFocused()) return;
    if (isViewerFullscreen()) {
        try { viewerCanvas.focus({ preventScroll: true }); } catch (_) {}
        lockViewerKeyboard();
    } else if (viewerMouseInside) {
        try { viewerCanvas.focus({ preventScroll: true }); } catch (_) {}
    }
    syncKeyboardCaptureState();
}

function forwardKeyboardEvent(kind, payload) {
    if (!viewerPc) return;
    if (kind === 'keydown') {
        const hasModifierShortcut = Boolean(payload.ctrlKey || payload.altKey || payload.metaKey);
        if (payload.key && payload.key.length === 1 && !hasModifierShortcut) {
            sendViewerInput({ type: 'text', text: payload.key });
        } else {
            sendViewerInput({
                type: 'keydown',
                key: payload.key,
                code: payload.code,
                ctrlKey: Boolean(payload.ctrlKey),
                altKey: Boolean(payload.altKey),
                shiftKey: Boolean(payload.shiftKey),
                metaKey: Boolean(payload.metaKey),
                autoRelease: false
            });
        }
    } else if (kind === 'keyup') {
        sendViewerInput({
            type: 'keyup',
            key: payload.key,
            code: payload.code
        });
    }
}

function renderViewerOverlay() {
    if (viewerCtx && viewerCanvas && viewerCanvas.width > 0 && viewerCanvas.height > 0) {
        const hasDot = Boolean(viewerPc && viewerCursorMode === 'dot' && (viewerMouseInside || (viewerRemoteCursor && (Date.now() - viewerRemoteCursor.ts < 5000))));
        const needsDraw = viewerRipples.length > 0 || hasDot || viewerCanvasDirty;
        if (needsDraw) {
            viewerCtx.clearRect(0, 0, viewerCanvas.width, viewerCanvas.height);
            viewerCanvasDirty = viewerRipples.length > 0 || hasDot;

            // Draw subtle click / touch ripples (no persistent local cursor ring in remote-only mode)
            for (let i = viewerRipples.length - 1; i >= 0; i--) {
                const r = viewerRipples[i];
                r.r += 2.8;
                r.a -= 0.08;
                if (r.a <= 0) { viewerRipples.splice(i, 1); continue; }
                viewerCtx.beginPath();
                viewerCtx.arc(r.x, r.y, r.r, 0, Math.PI * 2);
                viewerCtx.strokeStyle = r.right ? `rgba(245, 158, 11, ${r.a * 0.7})` : `rgba(56, 189, 248, ${r.a * 0.65})`;
                viewerCtx.lineWidth = 2;
                viewerCtx.stroke();
                viewerCanvasDirty = true;
            }

            // Only draw cyan guide dot / remote drift ring when user explicitly picks 'dot' mode
            if (viewerPc && viewerCursorMode === 'dot') {
                const vr = getVideoDisplayRect();
                if (viewerRemoteCursor && (Date.now() - viewerRemoteCursor.ts < 5000)) {
                    const idleMs = Date.now() - viewerLastSentMoveTs;
                    const dist = viewerMousePctX >= 0
                        ? Math.hypot(viewerRemoteCursor.xPercent - viewerMousePctX, viewerRemoteCursor.yPercent - viewerMousePctY)
                        : 1;
                    if (idleMs > 300 && dist > 0.025) {
                        const rx = vr.left + viewerRemoteCursor.xPercent * vr.width;
                        const ry = vr.top + viewerRemoteCursor.yPercent * vr.height;
                        viewerCtx.beginPath();
                        viewerCtx.arc(rx, ry, 7, 0, Math.PI * 2);
                        viewerCtx.strokeStyle = 'rgba(245, 158, 11, 0.9)';
                        viewerCtx.lineWidth = 2;
                        viewerCtx.stroke();
                    }
                }

                if (viewerMouseInside && viewerMouseX >= 0 && viewerMouseY >= 0) {
                    viewerCtx.beginPath();
                    viewerCtx.arc(viewerMouseX, viewerMouseY, viewerDragging ? 11 : 9, 0, Math.PI * 2);
                    viewerCtx.fillStyle = viewerDragging ? 'rgba(56, 189, 248, 0.28)' : 'rgba(56, 189, 248, 0.14)';
                    viewerCtx.fill();
                    viewerCtx.strokeStyle = viewerControlBlocked ? '#ef4444' : '#38bdf8';
                    viewerCtx.lineWidth = 1.6;
                    viewerCtx.stroke();

                    viewerCtx.beginPath();
                    viewerCtx.arc(viewerMouseX, viewerMouseY, 2.2, 0, Math.PI * 2);
                    viewerCtx.fillStyle = '#ffffff';
                    viewerCtx.fill();
                }
            }
        }
    }
    requestAnimationFrame(renderViewerOverlay);
}
requestAnimationFrame(renderViewerOverlay);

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
    const localX = clientX - cRect.left;
    const localY = clientY - cRect.top;
    const rawX = (localX - vr.left) / vr.width;
    const rawY = (localY - vr.top) / vr.height;
    const insideVideo = rawX >= 0 && rawX <= 1 && rawY >= 0 && rawY <= 1;
    const xPercent = Math.max(0, Math.min(1, rawX));
    const yPercent = Math.max(0, Math.min(1, rawY));
    return {
        xPercent,
        yPercent,
        insideVideo,
        canvasX: vr.left + xPercent * vr.width,
        canvasY: vr.top + yPercent * vr.height
    };
}

function sendViewerInput(obj) {
    if (viewerInputCh && viewerInputCh.readyState === 'open') {
        try {
            viewerInputCh.send(JSON.stringify(obj));
            viewerLastTransport = 'dc';
            return 'dc';
        } catch (_) {}
    }
    if (viewerSocket && viewerSocket.connected && viewerRoomId) {
        viewerSocket.emit('input-event', { targetId: viewerHostId, roomId: viewerRoomId, eventData: obj });
        viewerLastTransport = 'relay';
        return 'relay';
    }
    viewerLastTransport = 'none';
    return 'none';
}

function flushViewerMove() {
    viewerMoveScheduled = false;
    if (!viewerPendingMove || !viewerPc) return;
    const mv = viewerPendingMove;
    viewerPendingMove = null;
    viewerLastSentMoveTs = Date.now();
    sendViewerInput(mv);
}

// ---- Fullscreen Helpers (HTML Fullscreen + Electron BrowserWindow Sync) ----
function isViewerFullscreen() {
    return Boolean(document.fullscreenElement === viewerStage || electronIsFullScreen || isPseudoFullScreen);
}

function applyFullscreenUi(isFs) {
    if (viewerFsOverlay) {
        viewerFsOverlay.style.display = isFs ? 'block' : 'none';
        if (!isFs) viewerFsOverlay.classList.remove('open');
        else setTimeout(() => { clampFsMenuPosition(); positionFsDropdown(); }, 40);
    }
    if (vFullscreenBtn) vFullscreenBtn.textContent = isFs ? 'Exit Fullscreen' : 'Fullscreen';
    syncViewerCanvasSize();
    setTimeout(syncViewerCanvasSize, 80);
    if (isFs) lockViewerKeyboard();
    else unlockViewerKeyboard();
    syncKeyboardCaptureState();
}

// ---- Draggable Floating Fullscreen Dropdown Menu (Boundary-Aware Arrow!) ----
const FS_MENU_POS_KEY = 'sl_fs_menu_pos_v1';
let fsMenuDragging = false;
let fsMenuMoved = false;
let fsDragStartX = 0;
let fsDragStartY = 0;
let fsDragOrigLeft = 0;
let fsDragOrigTop = 0;

function positionFsDropdown() {
    if (!viewerFsOverlay || !fsMenuHandle || !fsDropdownMenu || !fsMenuArrow || !viewerStage) return;
    const sw = viewerStage.clientWidth || window.innerWidth;
    const sh = viewerStage.clientHeight || window.innerHeight;
    const rect = viewerFsOverlay.getBoundingClientRect();
    const sRect = viewerStage.getBoundingClientRect();
    const x = rect.left - sRect.left;
    const y = rect.top - sRect.top;
    const w = fsMenuHandle.offsetWidth || 68;
    const h = fsMenuHandle.offsetHeight || 30;
    const menuW = 220;
    const menuH = Math.max(250, fsDropdownMenu.offsetHeight || 250);

    const nearLeft = x < 30;
    const nearRight = (sw - (x + w)) < 30;
    const nearBottom = (sh - (y + h)) < Math.min(menuH + 12, sh * 0.42);

    fsDropdownMenu.style.top = '';
    fsDropdownMenu.style.bottom = '';
    fsDropdownMenu.style.left = '';
    fsDropdownMenu.style.right = '';

    if (nearLeft) {
        fsMenuArrow.textContent = '▸';
        fsDropdownMenu.style.left = `${w + 8}px`;
        fsDropdownMenu.style.top = nearBottom ? 'auto' : '0px';
        fsDropdownMenu.style.bottom = nearBottom ? '0px' : 'auto';
    } else if (nearRight) {
        fsMenuArrow.textContent = '◂';
        fsDropdownMenu.style.right = `${w + 8}px`;
        fsDropdownMenu.style.top = nearBottom ? 'auto' : '0px';
        fsDropdownMenu.style.bottom = nearBottom ? '0px' : 'auto';
    } else if (nearBottom) {
        fsMenuArrow.textContent = '▴';
        fsDropdownMenu.style.bottom = `${h + 8}px`;
        if (x + menuW > sw - 12) fsDropdownMenu.style.right = '0px';
        else fsDropdownMenu.style.left = '0px';
    } else {
        fsMenuArrow.textContent = '▾';
        fsDropdownMenu.style.top = `${h + 8}px`;
        if (x + menuW > sw - 12) fsDropdownMenu.style.right = '0px';
        else fsDropdownMenu.style.left = '0px';
    }
}

function clampFsMenuPosition() {
    if (!viewerFsOverlay || !fsMenuHandle || !viewerStage) return;
    const sw = viewerStage.clientWidth || window.innerWidth;
    const sh = viewerStage.clientHeight || window.innerHeight;
    const w = fsMenuHandle.offsetWidth || 68;
    const h = fsMenuHandle.offsetHeight || 30;
    const sRect = viewerStage.getBoundingClientRect();
    const r = viewerFsOverlay.getBoundingClientRect();
    let nx = r.left - sRect.left;
    let ny = r.top - sRect.top;
    if (!Number.isFinite(nx) || !Number.isFinite(ny) || (nx === 0 && ny === 0 && !viewerFsOverlay.style.left)) {
        nx = Math.max(10, sw - w - 16);
        ny = 14;
    }
    nx = Math.max(6, Math.min(Math.max(6, sw - w - 6), nx));
    ny = Math.max(6, Math.min(Math.max(6, sh - h - 6), ny));
    viewerFsOverlay.style.right = 'auto';
    viewerFsOverlay.style.bottom = 'auto';
    viewerFsOverlay.style.left = `${Math.round(nx)}px`;
    viewerFsOverlay.style.top = `${Math.round(ny)}px`;
    positionFsDropdown();
}

function initDraggableFsMenu() {
    if (!viewerFsOverlay || !fsMenuHandle) return;
    try {
        const saved = JSON.parse(localStorage.getItem(FS_MENU_POS_KEY) || 'null');
        if (saved && typeof saved.left === 'number' && typeof saved.top === 'number') {
            viewerFsOverlay.style.right = 'auto';
            viewerFsOverlay.style.bottom = 'auto';
            viewerFsOverlay.style.left = `${saved.left}px`;
            viewerFsOverlay.style.top = `${saved.top}px`;
        }
    } catch (_) {}

    fsMenuHandle.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        e.stopPropagation();
        fsMenuDragging = true;
        fsMenuMoved = false;
        fsMenuHandle.classList.add('dragging');
        const sRect = viewerStage.getBoundingClientRect();
        const r = viewerFsOverlay.getBoundingClientRect();
        fsDragStartX = e.clientX;
        fsDragStartY = e.clientY;
        fsDragOrigLeft = r.left - sRect.left;
        fsDragOrigTop = r.top - sRect.top;
        try { fsMenuHandle.setPointerCapture(e.pointerId); } catch (_) {}
    });

    fsMenuHandle.addEventListener('pointermove', (e) => {
        if (!fsMenuDragging) return;
        e.stopPropagation();
        const dx = e.clientX - fsDragStartX;
        const dy = e.clientY - fsDragStartY;
        if (!fsMenuMoved && Math.hypot(dx, dy) < 5) return;
        fsMenuMoved = true;
        const sw = viewerStage.clientWidth || window.innerWidth;
        const sh = viewerStage.clientHeight || window.innerHeight;
        const w = fsMenuHandle.offsetWidth || 68;
        const h = fsMenuHandle.offsetHeight || 30;
        const nx = Math.max(6, Math.min(Math.max(6, sw - w - 6), fsDragOrigLeft + dx));
        const ny = Math.max(6, Math.min(Math.max(6, sh - h - 6), fsDragOrigTop + dy));
        viewerFsOverlay.style.right = 'auto';
        viewerFsOverlay.style.bottom = 'auto';
        viewerFsOverlay.style.left = `${Math.round(nx)}px`;
        viewerFsOverlay.style.top = `${Math.round(ny)}px`;
        positionFsDropdown();
    });

    const endDrag = (e) => {
        if (!fsMenuDragging) return;
        e.stopPropagation();
        fsMenuDragging = false;
        fsMenuHandle.classList.remove('dragging');
        try { fsMenuHandle.releasePointerCapture(e.pointerId); } catch (_) {}
        if (fsMenuMoved) {
            try {
                localStorage.setItem(FS_MENU_POS_KEY, JSON.stringify({
                    left: parseInt(viewerFsOverlay.style.left, 10) || 12,
                    top: parseInt(viewerFsOverlay.style.top, 10) || 12
                }));
            } catch (_) {}
        } else {
            viewerFsOverlay.classList.toggle('open');
            positionFsDropdown();
        }
    };
    fsMenuHandle.addEventListener('pointerup', endDrag);
    fsMenuHandle.addEventListener('pointercancel', endDrag);
    window.addEventListener('resize', () => {
        if (isViewerFullscreen()) clampFsMenuPosition();
    });
    viewerCanvas.addEventListener('pointerdown', () => {
        if (viewerFsOverlay.classList.contains('open')) viewerFsOverlay.classList.remove('open');
    });
}
initDraggableFsMenu();

function sendUacAction(action, xPercent, yPercent) {
    if (!viewerPc) return;
    const msg = { type: 'uac-action', action };
    if (typeof xPercent === 'number' && typeof yPercent === 'number') {
        msg.xPercent = xPercent;
        msg.yPercent = yPercent;
    }
    sendViewerInput(msg);
}

function hideUacOverlay(userDismissed = false) {
    if (userDismissed) uacUserHidden = true;
    if (uacOverlay) uacOverlay.classList.remove('open');
    syncKeyboardCaptureState();
}

async function enterViewerFullscreen() {
    if (!viewerStage) return;
    try {
        await viewerStage.requestFullscreen();
    } catch (_) {
        isPseudoFullScreen = true;
        viewerStage.classList.add('pseudo-fs');
        try { await ipcRenderer.invoke('set-fullscreen', true); } catch (__) {}
    }
    applyFullscreenUi(true);
    setTimeout(() => { try { viewerCanvas.focus(); } catch (_) {} }, 60);
}

async function exitViewerFullscreen() {
    closePowerModal();
    isPseudoFullScreen = false;
    if (viewerStage) viewerStage.classList.remove('pseudo-fs');
    if (document.fullscreenElement) {
        try { await document.exitFullscreen(); } catch (_) {}
    }
    try { await ipcRenderer.invoke('exit-fullscreen'); } catch (_) {}
    electronIsFullScreen = false;
    applyFullscreenUi(false);
}

async function toggleViewerFullscreen() {
    if (isViewerFullscreen()) await exitViewerFullscreen();
    else await enterViewerFullscreen();
}

// ---- Remote Power Controls (Shutdown / Restart / Abort) ----
function closePowerModal() {
    pendingPowerAction = null;
    if (powerModal) powerModal.classList.remove('open');
    syncKeyboardCaptureState();
}

function showPowerBanner(text, showAbort = true, durationMs = 7000) {
    if (!powerBanner) return;
    powerBannerText.textContent = text;
    if (powerAbortBtn) powerAbortBtn.style.display = showAbort ? 'inline-flex' : 'none';
    powerBanner.classList.add('open');
    if (powerBannerTimer) clearTimeout(powerBannerTimer);
    powerBannerTimer = setTimeout(() => {
        powerBanner.classList.remove('open');
    }, durationMs);
}

function openPowerModal(action) {
    if (!viewerPc || !viewerRoomId) {
        fileToast('Pehle kisi remote laptop se connect karo.');
        return;
    }
    if (viewerPlatform === 'android') {
        fileToast('Shutdown/Restart Windows laptops ke liye hai.');
        return;
    }
    pendingPowerAction = action;
    const targetName = viewerActiveLabel || viewerRoomId || 'remote laptop';
    const isShutdown = action === 'shutdown';
    powerModalTitle.textContent = isShutdown ? `Shutdown ${targetName}?` : `Restart ${targetName}?`;
    powerModalDesc.textContent = isShutdown
        ? `Ye command "${targetName}" ko 5 seconds me shut down kar degi. Cancel window ke andar aap abort kar sakte ho.`
        : `Ye command "${targetName}" ko 5 seconds me restart kar degi. Cancel window ke andar aap abort kar sakte ho.`;
    powerConfirmBtn.textContent = isShutdown ? 'Shutdown Now' : 'Restart Now';
    powerConfirmBtn.className = `btn ${isShutdown ? 'btn-danger' : 'btn-warn'} btn-sm`;
    powerModal.classList.add('open');
    setLocalCursorHidden(false);
    releaseRemoteModifiers();
    syncKeyboardCaptureState();
}

function sendPowerAction(action) {
    const transport = sendViewerInput({ type: 'power-control', action, delaySec: 5 });
    if (transport === 'none') {
        fileToast('Remote device connected nahi hai.');
        return;
    }
    if (action === 'abort') {
        showPowerBanner('Abort command bhej di gayi hai (shutdown /a).', false, 3500);
        return;
    }
    const label = action === 'shutdown' ? 'Shutdown' : 'Restart';
    showPowerBanner(`${label} command bheji gayi (${viewerActiveLabel || viewerRoomId}) — 5s timer...`, true, 6500);
}

function teardownViewer(statusText = 'Ready • Session Ended', state = 'ready') {
    activeSessionToken++;
    closePowerModal();
    setLocalCursorHidden(false);
    unlockViewerKeyboard();
    if (isViewerFullscreen()) exitViewerFullscreen();
    if (viewerStatsInterval) { clearInterval(viewerStatsInterval); viewerStatsInterval = null; }
    if (viewerClipTimer) { clearInterval(viewerClipTimer); viewerClipTimer = null; }
    if (viewerFileCh) { try { viewerFileCh.close(); } catch (_) {} viewerFileCh = null; }
    if (viewerInputCh) { try { viewerInputCh.close(); } catch (_) {} viewerInputCh = null; }
    hideUacOverlay(false);
    uacUserHidden = false;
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
    viewerActiveLabel = '';
    viewerPlatform = '';
    viewerLastAckTs = 0;
    viewerRemoteSysBridge = false;
    viewerRemoteCursor = null;
    viewerPendingMove = null;
    viewerDragging = false;
    viewerMouseInside = false;
    viewerActivePointerId = null;
    viewerControlBlocked = false;
    viewerStatsLabel.textContent = '-- FPS | -- ms';
    setViewerInputBadge('Input: Idle', '');
    setViewerUiStatus(statusText, state);
    syncKeyboardCaptureState();
}

function startIntegratedViewer(targetRoomCode, quality = '1080p', label = '') {
    teardownViewer(`Connecting to ${label || targetRoomCode}...`, '');
    const myToken = activeSessionToken;
    viewerRoomId = targetRoomCode;
    viewerActiveLabel = label || targetRoomCode;
    viewerControlBlocked = false;
    // Always reset to Mouse mode for new connections; Android host-info auto-switches to Touch
    viewerTouchMode = false;
    if (vToggleTouchBtn) vToggleTouchBtn.textContent = 'Mode: Mouse';
    setViewerInputBadge('Input: Connecting', '');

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
                    viewerControlBlocked ? `View Only • Remote control blocked` : `Live • ${label || targetRoomCode}`,
                    viewerControlBlocked ? '' : 'ok'
                );
                updateViewerTransportBadge();
                sendViewerInput({ type: 'request-host-info' });
                startViewerStatsLoop(myToken);
            } else if (st === 'failed') {
                setViewerUiStatus('Connection failed — retrying...', 'err');
                updateViewerTransportBadge();
            }
        };

        const handleViewerHostMessage = (msg) => {
            if (!msg || myToken !== activeSessionToken) return;
            if (msg.type === 'host-info') {
                viewerPlatform = String(msg.platform || '').toLowerCase();
                if (msg.deviceName) viewerActiveLabel = msg.deviceName;
                if (typeof msg.systemBridge === 'boolean') viewerRemoteSysBridge = msg.systemBridge;
                if (viewerPlatform === 'android') {
                    viewerTouchMode = true;
                    vToggleTouchBtn.textContent = 'Mode: Touch';
                } else if (viewerPlatform.startsWith('windows')) {
                    viewerTouchMode = false;
                    vToggleTouchBtn.textContent = 'Mode: Mouse';
                }
                if (msg.controlAvailable === false) {
                    viewerControlBlocked = true;
                    setViewerUiStatus(
                        viewerPlatform === 'android'
                            ? 'View Only • Enable Accessibility on Phone (or USB ADB Tool)'
                            : 'View Only • Remote Control disabled on Host PC',
                        ''
                    );
                } else {
                    viewerControlBlocked = false;
                    setViewerUiStatus(`Live • ${viewerActiveLabel || label || targetRoomCode}`, 'ok');
                }
                updateViewerTransportBadge();
                return;
            }
            if (msg.type === 'input-ack') {
                viewerLastAckTs = Date.now();
                if (typeof msg.systemBridge === 'boolean') viewerRemoteSysBridge = msg.systemBridge;
                if (typeof msg.xPercent === 'number' && typeof msg.yPercent === 'number') {
                    viewerRemoteCursor = { xPercent: msg.xPercent, yPercent: msg.yPercent, ts: Date.now() };
                }
                if (msg.psAlive === false) {
                    setViewerInputBadge('Input: PS Restarting', 'warn');
                } else {
                    updateViewerTransportBadge();
                }
                return;
            }
            if (msg.type === 'cursor-pos' && typeof msg.xPercent === 'number' && typeof msg.yPercent === 'number') {
                viewerRemoteCursor = { xPercent: msg.xPercent, yPercent: msg.yPercent, ts: Date.now() };
                return;
            }
            if (msg.type === 'power-ack') {
                if (msg.ok) {
                    if (msg.action === 'abort') {
                        showPowerBanner('Remote power action cancelled.', false, 3500);
                    } else {
                        const verb = msg.action === 'shutdown' ? 'Shutting down' : 'Restarting';
                        showPowerBanner(`${verb} ${viewerActiveLabel || targetRoomCode} in ${msg.delaySec || 5}s...`, true, 6500);
                    }
                } else {
                    showPowerBanner(`Power error: ${msg.error || 'Not supported on remote host'}`, false, 5000);
                }
                return;
            }
            if (msg.type === 'clipboard' && hostConfig.clipboardSyncEnabled && typeof msg.text === 'string') {
                lastRemoteClipSig = msg.sig || ('T:' + msg.text.length);
                lastClipSig = lastRemoteClipSig;
                lastRemoteClipboardText = msg.text;
                lastClipboardText = msg.text;
                ipcRenderer.invoke('write-clipboard', msg.text);
                fileToast('Clipboard synced (text) — Ctrl+V to paste');
                return;
            }
            if (msg.type === 'uac-status') {
                if (msg.active) {
                    uacUserHidden = false;
                    if (uacOverlay) uacOverlay.classList.add('open');
                    setLocalCursorHidden(false);
                    syncKeyboardCaptureState();
                    if (!msg.bridgeAvailable) {
                        fileToast('UAC prompt detected — install Session-0 Service on remote PC to view/click');
                    }
                } else {
                    hideUacOverlay(false);
                }
                return;
            }
            if (msg.type === 'uac-frame-chunk' && msg.id && typeof msg.idx === 'number' && typeof msg.total === 'number') {
                if (!window._uacChunks || window._uacChunks.id !== msg.id) {
                    window._uacChunks = { id: msg.id, parts: new Array(msg.total), got: 0, total: msg.total };
                }
                if (!window._uacChunks.parts[msg.idx]) {
                    window._uacChunks.parts[msg.idx] = msg.data;
                    window._uacChunks.got++;
                }
                if (window._uacChunks.got >= window._uacChunks.total) {
                    const dataUrl = window._uacChunks.parts.join('');
                    window._uacChunks = null;
                    if (!uacUserHidden && uacOverlay) {
                        uacOverlay.classList.add('open');
                        setLocalCursorHidden(false);
                        syncKeyboardCaptureState();
                    }
                    if (uacFrameImg) uacFrameImg.src = dataUrl;
                }
                return;
            }
            if (msg.type === 'uac-frame' && msg.dataUrl) {
                if (!uacUserHidden && uacOverlay) {
                    uacOverlay.classList.add('open');
                    setLocalCursorHidden(false);
                    syncKeyboardCaptureState();
                }
                if (uacFrameImg) uacFrameImg.src = msg.dataUrl;
                return;
            }
            if (msg.type === 'uac-ack') {
                if (msg.ok) {
                    fileToast(`UAC ${msg.action === 'no' || msg.action === 'deny' ? 'Denied' : 'Allowed'} on remote laptop`);
                } else {
                    fileToast(msg.message || 'UAC bridge not active on remote laptop');
                }
                return;
            }
        };

        viewerPc.ondatachannel = (ev) => {
            if (ev.channel.label === 'remote-input') {
                viewerInputCh = ev.channel;
                viewerInputCh.onopen = () => {
                    updateViewerTransportBadge();
                    sendViewerInput({ type: 'request-host-info' });
                    // Wake up Windows cursor overlay immediately so cursor is visible without touching remote touchpad
                    sendViewerInput({ type: 'cursor-visibility', visible: true });
                    startViewerClipboardWatcher();
                };
                viewerInputCh.onclose = () => updateViewerTransportBadge();
                viewerInputCh.onerror = () => updateViewerTransportBadge();
                viewerInputCh.onmessage = (msgEv) => {
                    try { handleViewerHostMessage(JSON.parse(msgEv.data)); } catch (_) {}
                };
            } else if (ev.channel.label === 'file') {
                viewerFileCh = ev.channel;
                setupViewerFileChannel(viewerFileCh);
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
            updateViewerTransportBadge();
        } catch (_) {}
    }, 1000);
}

// Fast ~125Hz direct cursor dispatch (zero rAF double-lag!) with trailing flush
function queueMoveAt(xPercent, yPercent, asTouch = false) {
    const mv = { type: asTouch ? 'touchmove' : 'mousemove', xPercent, yPercent };
    const perfNow = performance.now();
    if (perfNow - viewerLastMovePerfTs >= 8) {
        viewerPendingMove = null;
        if (viewerMoveTimer) { clearTimeout(viewerMoveTimer); viewerMoveTimer = null; }
        viewerLastMovePerfTs = perfNow;
        viewerLastSentMoveTs = Date.now();
        sendViewerInput(mv);
        return;
    }
    viewerPendingMove = mv;
    if (!viewerMoveTimer) {
        viewerMoveTimer = setTimeout(() => {
            viewerMoveTimer = null;
            if (viewerPendingMove && viewerPc) {
                const next = viewerPendingMove;
                viewerPendingMove = null;
                viewerLastMovePerfTs = performance.now();
                viewerLastSentMoveTs = Date.now();
                sendViewerInput(next);
            }
        }, 8);
    }
}

viewerCanvas.addEventListener('pointerdown', (e) => {
    if (!viewerPc) return;
    e.preventDefault();
    try { viewerCanvas.focus({ preventScroll: true }); } catch (_) { viewerCanvas.focus(); }
    const mapped = mapMousePercent(e.clientX, e.clientY);
    viewerMouseX = mapped.canvasX;
    viewerMouseY = mapped.canvasY;
    viewerMousePctX = mapped.xPercent;
    viewerMousePctY = mapped.yPercent;
    viewerMouseInside = true;
    setLocalCursorHidden(true);
    if (isViewerFullscreen() && !viewerKeyboardLocked) lockViewerKeyboard();
    syncKeyboardCaptureState();
    viewerDragging = true;
    viewerActivePointerId = e.pointerId;
    try { viewerCanvas.setPointerCapture(e.pointerId); } catch (_) {}

    const isTouch = viewerTouchMode || e.pointerType === 'touch';
    const btn = e.button === 2 ? 'right' : (e.button === 1 ? 'middle' : 'left');
    if (viewerCursorMode === 'dot' || isTouch) {
        viewerRipples.push({ x: mapped.canvasX, y: mapped.canvasY, r: 4, a: 0.9, right: btn === 'right' });
    }

    // Cancel stale queued move and lock remote cursor onto exact click coordinate first
    viewerPendingMove = null;
    viewerLastSentMoveTs = Date.now();
    if (!isTouch) sendViewerInput({ type: 'mousemove', xPercent: mapped.xPercent, yPercent: mapped.yPercent });
    sendViewerInput({ type: isTouch ? 'touchstart' : 'mousedown', xPercent: mapped.xPercent, yPercent: mapped.yPercent, button: btn });
});

viewerCanvas.addEventListener('pointermove', (e) => {
    const mapped = mapMousePercent(e.clientX, e.clientY);
    viewerMouseX = mapped.canvasX;
    viewerMouseY = mapped.canvasY;
    viewerMousePctX = mapped.xPercent;
    viewerMousePctY = mapped.yPercent;
    const wasInside = viewerMouseInside;
    viewerMouseInside = mapped.insideVideo || viewerDragging;
    setLocalCursorHidden(viewerMouseInside);
    if (!viewerPc) return;

    // Auto-arm keyboard & re-lock after 3-finger swipe / focus return without exiting fullscreen!
    if (!wasInside && viewerMouseInside && !isEditableFocused() && !isLocalUiModalOpen()) {
        try { viewerCanvas.focus({ preventScroll: true }); } catch (_) {}
    }
    if (isViewerFullscreen() && !viewerKeyboardLocked && document.hasFocus()) {
        lockViewerKeyboard();
    }
    syncKeyboardCaptureState();

    const isTouch = viewerTouchMode || e.pointerType === 'touch';
    if (isTouch && !viewerDragging) return;
    // Don't snap remote cursor into black letterbox margins while just hovering
    if (!viewerDragging && !mapped.insideVideo) return;
    queueMoveAt(mapped.xPercent, mapped.yPercent, viewerDragging && isTouch);
});

function handlePointerFinish(e) {
    if (!viewerDragging) return;
    const isPrimaryDrag = viewerActivePointerId === null || e.pointerId === viewerActivePointerId;
    if (!isPrimaryDrag) return;
    viewerDragging = false;
    try { if (viewerActivePointerId !== null) viewerCanvas.releasePointerCapture(viewerActivePointerId); } catch (_) {}
    viewerActivePointerId = null;
    if (!viewerPc) return;

    const mapped = mapMousePercent(e.clientX, e.clientY);
    viewerPendingMove = null;
    const isTouch = viewerTouchMode || e.pointerType === 'touch';
    const btn = e.button === 2 ? 'right' : (e.button === 1 ? 'middle' : 'left');
    sendViewerInput({ type: isTouch ? 'touchend' : 'mouseup', xPercent: mapped.xPercent, yPercent: mapped.yPercent, button: btn });
}

viewerCanvas.addEventListener('pointerup', handlePointerFinish);
viewerCanvas.addEventListener('pointercancel', handlePointerFinish);
viewerCanvas.addEventListener('pointerleave', () => {
    if (!viewerDragging) {
        viewerMouseInside = false;
        setLocalCursorHidden(false);
        releaseRemoteModifiers();
        syncKeyboardCaptureState();
    }
});
// Restore normal pointer whenever hovering floating fullscreen buttons / banners / modals
[viewerFsOverlay, powerModal, powerBanner].forEach((el) => {
    if (!el) return;
    el.addEventListener('pointerenter', () => {
        setLocalCursorHidden(false);
        viewerMouseInside = false;
        syncKeyboardCaptureState();
    });
});
viewerCanvas.addEventListener('dblclick', (e) => {
    if (!viewerPc) return;
    const mapped = mapMousePercent(e.clientX, e.clientY);
    viewerPendingMove = null;
    sendViewerInput({ type: 'dblclick', xPercent: mapped.xPercent, yPercent: mapped.yPercent });
});
viewerCanvas.addEventListener('contextmenu', (e) => e.preventDefault());
viewerCanvas.addEventListener('wheel', (e) => {
    if (!viewerPc) return;
    e.preventDefault();
    flushViewerMove();
    sendViewerInput({ type: 'scroll', deltaY: e.deltaY, deltaX: e.deltaX });
}, { passive: false });

// Global capture-phase keyboard forwarding & Escape/F11 fullscreen exit
window.addEventListener('keydown', (e) => {
    const plainExitKey = !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey && (e.key === 'Escape' || e.key === 'F11');
    if (isViewerFullscreen() && plainExitKey) {
        e.preventDefault();
        e.stopPropagation();
        if (isLocalUiModalOpen()) {
            if (powerModal && powerModal.classList.contains('open')) closePowerModal();
            else hideUacOverlay(true);
        } else {
            exitViewerFullscreen();
        }
        return;
    }
    // Route Alt+Y / Alt+N directly to UAC bridge when Remote UAC overlay is visible
    if (uacOverlay && uacOverlay.classList.contains('open') && e.altKey && !e.ctrlKey && !e.metaKey) {
        if (e.code === 'KeyY') { e.preventDefault(); e.stopPropagation(); sendUacAction('yes'); return; }
        if (e.code === 'KeyN') { e.preventDefault(); e.stopPropagation(); sendUacAction('no'); return; }
    }
    if (!shouldCaptureKeyboard()) return;
    // Let local UI controls keep focus when typing in Settings/Quick Code
    e.preventDefault();
    e.stopPropagation();
    forwardKeyboardEvent('keydown', {
        key: e.key,
        code: e.code,
        ctrlKey: e.ctrlKey,
        altKey: e.altKey,
        shiftKey: e.shiftKey,
        metaKey: e.metaKey
    });
}, true);

window.addEventListener('keyup', (e) => {
    const plainExitKey = !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey && (e.key === 'Escape' || e.key === 'F11');
    if (isViewerFullscreen() && plainExitKey) return;
    if (!viewerPc || !viewerTabActive || isLocalUiModalOpen() || isEditableFocused()) return;
    if (shouldCaptureKeyboard()) {
        e.preventDefault();
        e.stopPropagation();
    }
    forwardKeyboardEvent('keyup', { key: e.key, code: e.code });
}, true);

ipcRenderer.on('remote-key-event', (_e, ev) => {
    if (!shouldCaptureKeyboard() || !ev) return;
    forwardKeyboardEvent(ev.type, ev);
});

ipcRenderer.on('viewer-window-blur', () => {
    viewerMouseInside = false;
    setLocalCursorHidden(false);
    unlockViewerKeyboard();
    releaseRemoteModifiers();
    syncKeyboardCaptureState();
});

ipcRenderer.on('viewer-window-focus', () => {
    rearmViewerSessionOnFocus();
});

window.addEventListener('blur', () => {
    viewerMouseInside = false;
    setLocalCursorHidden(false);
    unlockViewerKeyboard();
    releaseRemoteModifiers();
    syncKeyboardCaptureState();
});

window.addEventListener('focus', () => {
    rearmViewerSessionOnFocus();
});

document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
        unlockViewerKeyboard();
        releaseRemoteModifiers();
        syncKeyboardCaptureState();
    } else {
        rearmViewerSessionOnFocus();
    }
});

vToggleTouchBtn.addEventListener('click', () => {
    viewerTouchMode = !viewerTouchMode;
    vToggleTouchBtn.textContent = viewerTouchMode ? 'Mode: Touch' : 'Mode: Mouse';
});
if (vSyncCursorBtn) {
    vSyncCursorBtn.addEventListener('click', () => {
        viewerCursorMode = viewerCursorMode === 'remote-only' ? 'dot' : 'remote-only';
        const label = viewerCursorMode === 'remote-only' ? 'Cursor: Remote' : 'Cursor: Dot';
        vSyncCursorBtn.textContent = label;
        if (vFsCursorToggleBtn) vFsCursorToggleBtn.textContent = viewerCursorMode === 'remote-only' ? 'Cursor: Remote Only' : 'Cursor: Guide Dot';
        setLocalCursorHidden(viewerMouseInside);
    });
}
if (vFsCursorToggleBtn) {
    vFsCursorToggleBtn.addEventListener('click', () => {
        if (vSyncCursorBtn) vSyncCursorBtn.click();
        viewerFsOverlay.classList.remove('open');
    });
}
if (vFsUacYesBtn) vFsUacYesBtn.addEventListener('click', () => { sendUacAction('yes'); viewerFsOverlay.classList.remove('open'); });
if (vFsUacNoBtn) vFsUacNoBtn.addEventListener('click', () => { sendUacAction('no'); viewerFsOverlay.classList.remove('open'); });
if (vFsAltTabBtn) vFsAltTabBtn.addEventListener('click', () => { sendViewerInput({ type: 'key_combo', codes: ['AltLeft', 'Tab'] }); viewerFsOverlay.classList.remove('open'); });
if (vFsWinBtn) vFsWinBtn.addEventListener('click', () => { sendViewerInput({ type: 'key_combo', codes: ['MetaLeft'] }); viewerFsOverlay.classList.remove('open'); });
if (vFsTaskMgrBtn) vFsTaskMgrBtn.addEventListener('click', () => { sendViewerInput({ type: 'key_combo', codes: ['ControlLeft', 'ShiftLeft', 'Escape'] }); viewerFsOverlay.classList.remove('open'); });
if (uacAllowBtn) uacAllowBtn.addEventListener('click', () => sendUacAction('yes'));
if (uacDenyBtn) uacDenyBtn.addEventListener('click', () => sendUacAction('no'));
if (uacRefreshBtn) uacRefreshBtn.addEventListener('click', () => sendViewerInput({ type: 'uac-refresh' }));
if (uacHideBtn) uacHideBtn.addEventListener('click', () => hideUacOverlay(true));
if (uacFrameImg) {
    uacFrameImg.addEventListener('click', (e) => {
        const r = uacFrameImg.getBoundingClientRect();
        if (!r.width || !r.height) return;
        const xPercent = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
        const yPercent = Math.max(0, Math.min(1, (e.clientY - r.top) / r.height));
        sendUacAction('click', xPercent, yPercent);
    });
}
vMuteBtn.addEventListener('click', () => {
    viewerVideo.muted = !viewerVideo.muted;
    vMuteBtn.textContent = viewerVideo.muted ? 'Audio: Muted' : 'Audio: On';
});
vFullscreenBtn.addEventListener('click', () => { toggleViewerFullscreen(); });
if (vExitFullscreenBtn) {
    vExitFullscreenBtn.addEventListener('click', () => { exitViewerFullscreen(); });
}
if (vFsDisconnectBtn) {
    vFsDisconnectBtn.addEventListener('click', async () => {
        await exitViewerFullscreen();
        teardownViewer('Ready • Session Ended', 'ready');
    });
}
if (vRestartBtn) vRestartBtn.addEventListener('click', () => openPowerModal('restart'));
if (vShutdownBtn) vShutdownBtn.addEventListener('click', () => openPowerModal('shutdown'));
if (vFsRestartBtn) vFsRestartBtn.addEventListener('click', () => openPowerModal('restart'));
if (vFsShutdownBtn) vFsShutdownBtn.addEventListener('click', () => openPowerModal('shutdown'));
if (powerCancelBtn) powerCancelBtn.addEventListener('click', closePowerModal);
if (powerConfirmBtn) {
    powerConfirmBtn.addEventListener('click', () => {
        const act = pendingPowerAction;
        closePowerModal();
        if (act) sendPowerAction(act);
    });
}
if (powerAbortBtn) powerAbortBtn.addEventListener('click', () => sendPowerAction('abort'));

document.addEventListener('fullscreenchange', () => {
    const isFs = isViewerFullscreen();
    applyFullscreenUi(isFs);
});
ipcRenderer.on('force-exit-fullscreen', () => {
    exitViewerFullscreen();
});
ipcRenderer.on('fullscreen-state', (_e, isFs) => {
    electronIsFullScreen = Boolean(isFs);
    if (!electronIsFullScreen && !document.fullscreenElement && !isPseudoFullScreen) {
        applyFullscreenUi(false);
    } else if (electronIsFullScreen) {
        applyFullscreenUi(true);
    }
});
vDisconnectBtn.addEventListener('click', () => teardownViewer('Ready • Session Ended', 'ready'));
vShortcutSelect.addEventListener('change', () => {
    const v = vShortcutSelect.value;
    vShortcutSelect.value = '';
    if (v === 'win') sendViewerInput({ type: 'key_combo', codes: ['MetaLeft'] });
    else if (v === 'wind') sendViewerInput({ type: 'key_combo', codes: ['MetaLeft', 'KeyD'] });
    else if (v === 'wine') sendViewerInput({ type: 'key_combo', codes: ['MetaLeft', 'KeyE'] });
    else if (v === 'winr') sendViewerInput({ type: 'key_combo', codes: ['MetaLeft', 'KeyR'] });
    else if (v === 'alttab') sendViewerInput({ type: 'key_combo', codes: ['AltLeft', 'Tab'] });
    else if (v === 'altf4') sendViewerInput({ type: 'key_combo', codes: ['AltLeft', 'F4'] });
    else if (v === 'taskmgr') sendViewerInput({ type: 'key_combo', codes: ['ControlLeft', 'ShiftLeft', 'Escape'] });
    else if (v === 'esc') sendViewerInput({ type: 'key_combo', codes: ['Escape'] });
    else if (v === 'ctrlaltdel') sendViewerInput({ type: 'key_combo', codes: ['ControlLeft', 'AltLeft', 'Delete'] });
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

async function captureScreen(maxW = 1920, maxH = 1080, fps = 60) {
    const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: 30, max: 60 }, cursor: 'always', width: { max: maxW }, height: { max: maxH } },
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
        try { inputChannel.send(JSON.stringify(obj)); return; } catch (_) {}
    }
    if (hostSocket && hostSocket.connected && activeViewerId) {
        try { hostSocket.emit('input-event', { targetId: activeViewerId, eventData: obj }); } catch (_) {}
    }
}

async function sendHostInfo() {
    let volState = { volume: 50, muted: false };
    let health = { enabled: hostConfig.remoteControlEnabled !== false, psAlive: true };
    try { volState = await ipcRenderer.invoke('get-system-volume'); } catch (_) {}
    try { health = await ipcRenderer.invoke('get-input-health'); } catch (_) {}
    sendControlMessage({
        type: 'host-info',
        platform: 'windows',
        deviceName: hostConfig.deviceName,
        controlAvailable: Boolean(health && health.enabled !== false),
        psAlive: Boolean(health && health.psAlive),
        systemBridge: Boolean(health && health.systemBridge),
        capabilities: ['os-input', 'power-control', 'cursor-sync', 'uac-bridge', 'multi-display', 'audio', 'volume', 'clipboard'],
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
    let maxBitrate = currentOfferQuality === 'low-latency' ? 3_500_000 : (currentOfferQuality === '720p' ? 8_000_000 : 12_000_000);
    let minBitrate = currentOfferQuality === 'low-latency' ? 800_000 : (currentOfferQuality === '720p' ? 1_800_000 : 2_500_000);
    if (currentOfferOptions && currentOfferOptions.highQualityColor) maxBitrate = Math.max(maxBitrate, 12_000_000);
    try {
        if (vs.track) vs.track.contentHint = currentOfferQuality === 'low-latency' ? 'motion' : 'detail';
        const p = vs.getParameters();
        p.degradationPreference = currentOfferQuality === 'low-latency' ? 'balanced' : 'maintain-resolution';
        if (!p.encodings || !p.encodings.length) p.encodings = [{}];
        p.encodings[0].scaleResolutionDownBy = 1.0;
        p.encodings[0].minBitrate = minBitrate;
        p.encodings[0].maxBitrate = maxBitrate;
        p.encodings[0].maxFramerate = Math.max(activeCaptureFps, 30);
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

const CLIP_CHUNK_SIZE = 48 * 1024;

async function waitDcDrain(ch) {
    while (ch && ch.readyState === 'open' && ch.bufferedAmount > 4 * 1024 * 1024) {
        await new Promise((r) => setTimeout(r, 15));
    }
}

async function sendClipboardImageOverDc(ch, pngBase64, sig) {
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

async function sendClipboardFilesOverDc(ch, files, totalSize, sig, prefix = 'host') {
    if (!ch || ch.readyState !== 'open') return;
    const batchId = `${prefix}_${Date.now()}`;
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

function setupViewerFileChannel(ch) {
    ch.binaryType = 'arraybuffer';
    ch.onmessage = async (e) => {
        if (typeof e.data === 'string') {
            try {
                const m = JSON.parse(e.data);
                if (m.t === 'clip-img-meta') {
                    vIncomingClipImg = { chunks: [], sig: m.sig || '' };
                } else if (m.t === 'clip-img-end' && vIncomingClipImg) {
                    const im = vIncomingClipImg; vIncomingClipImg = null;
                    const buf = Buffer.concat(im.chunks.map((c) => Buffer.from(c)));
                    lastRemoteClipSig = im.sig || '';
                    lastClipSig = im.sig || '';
                    const ok = await ipcRenderer.invoke('write-clipboard-image', buf.toString('base64'));
                    if (ok) fileToast('Clipboard image synced from remote — Ctrl+V to paste!');
                } else if (m.t === 'clip-file-batch') {
                    vIncomingClipBatch = { batchId: m.batchId, dir: getClipboardTempDir(m.batchId), saved: [], cur: null, sig: m.sig || '' };
                    fileToast(`Syncing ${m.count || 1} copied file(s) from remote...`);
                } else if (m.t === 'clip-file-meta' && vIncomingClipBatch && vIncomingClipBatch.batchId === m.batchId) {
                    const target = path.join(vIncomingClipBatch.dir, sanitizeFileName(m.name));
                    vIncomingClipBatch.cur = { target, stream: fs.createWriteStream(target) };
                } else if (m.t === 'clip-file-end' && vIncomingClipBatch && vIncomingClipBatch.cur) {
                    const cur = vIncomingClipBatch.cur; vIncomingClipBatch.cur = null;
                    await new Promise((res) => cur.stream.end(res));
                    vIncomingClipBatch.saved.push(cur.target);
                } else if (m.t === 'clip-file-batch-end' && vIncomingClipBatch) {
                    const b = vIncomingClipBatch; vIncomingClipBatch = null;
                    if (b.saved.length > 0) {
                        lastRemoteClipSig = b.sig || '';
                        lastClipSig = b.sig || '';
                        const ok = await ipcRenderer.invoke('write-clipboard-files', b.saved);
                        if (ok) fileToast(`Copied ${b.saved.length} file(s): ${path.basename(b.saved[0])} — Ctrl+V to paste!`);
                    }
                }
            } catch (_) {}
        } else {
            if (vIncomingClipBatch && vIncomingClipBatch.cur) {
                vIncomingClipBatch.cur.stream.write(Buffer.from(e.data));
            } else if (vIncomingClipImg) {
                vIncomingClipImg.chunks.push(e.data);
            } else if (vIncomingFile) {
                vIncomingFile.chunks.push(e.data);
            }
        }
    };
}

let vClipBusy = false;
function startViewerClipboardWatcher() {
    if (viewerClipTimer) clearInterval(viewerClipTimer);
    viewerClipTimer = setInterval(async () => {
        if (vClipBusy || !hostConfig.clipboardSyncEnabled || !viewerPc || !viewerInputCh || viewerInputCh.readyState !== 'open') return;
        vClipBusy = true;
        try {
            const snap = await ipcRenderer.invoke('read-clipboard-snapshot');
            if (!snap || snap.kind === 'empty' || !snap.sig || snap.sig === lastClipSig || snap.sig === lastRemoteClipSig) return;
            lastClipSig = snap.sig;
            if (snap.kind === 'text') {
                lastClipboardText = snap.text;
                sendViewerInput({ type: 'clipboard', text: snap.text, sig: snap.sig });
            } else if (snap.kind === 'image' && viewerFileCh && viewerFileCh.readyState === 'open') {
                await sendClipboardImageOverDc(viewerFileCh, snap.pngBase64, snap.sig);
            } else if (snap.kind === 'files' && !snap.oversized && viewerFileCh && viewerFileCh.readyState === 'open') {
                await sendClipboardFilesOverDc(viewerFileCh, snap.files, snap.totalSize, snap.sig, 'viewer');
            }
        } catch (_) {
        } finally {
            vClipBusy = false;
        }
    }, 1200);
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
                } else if (m.t === 'clip-img-meta') {
                    incomingClipImg = { chunks: [], sig: m.sig || '' };
                } else if (m.t === 'clip-img-end' && incomingClipImg) {
                    const im = incomingClipImg; incomingClipImg = null;
                    const buf = Buffer.concat(im.chunks.map((c) => Buffer.from(c)));
                    lastRemoteClipSig = im.sig || '';
                    lastClipSig = im.sig || '';
                    await ipcRenderer.invoke('write-clipboard-image', buf.toString('base64'));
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
                        await ipcRenderer.invoke('write-clipboard-files', b.saved);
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

let hClipBusy = false;
function startClipboardWatcher() {
    if (clipboardTimer) clearInterval(clipboardTimer);
    clipboardTimer = setInterval(async () => {
        if (hClipBusy || !hostConfig.clipboardSyncEnabled || !inputChannel || inputChannel.readyState !== 'open') return;
        hClipBusy = true;
        try {
            const snap = await ipcRenderer.invoke('read-clipboard-snapshot');
            if (!snap || snap.kind === 'empty' || !snap.sig || snap.sig === lastClipSig || snap.sig === lastRemoteClipSig) return;
            lastClipSig = snap.sig;
            if (snap.kind === 'text') {
                lastClipboardText = snap.text;
                sendControlMessage({ type: 'clipboard', text: snap.text, sig: snap.sig });
            } else if (snap.kind === 'image' && fileChannel && fileChannel.readyState === 'open') {
                await sendClipboardImageOverDc(fileChannel, snap.pngBase64, snap.sig);
            } else if (snap.kind === 'files' && !snap.oversized && fileChannel && fileChannel.readyState === 'open') {
                await sendClipboardFilesOverDc(fileChannel, snap.files, snap.totalSize, snap.sig, 'host');
            }
        } catch (_) {
        } finally {
            hClipBusy = false;
        }
    }, 1200);
}

function sendHostUacFrameChunked(dataUrl) {
    const CHUNK = 32 * 1024;
    const id = Date.now().toString(36);
    const total = Math.ceil(dataUrl.length / CHUNK);
    for (let i = 0; i < total; i++) {
        sendControlMessage({ type: 'uac-frame-chunk', id, idx: i, total, data: dataUrl.slice(i * CHUNK, (i + 1) * CHUNK) });
    }
}

async function pollHostUacState(forceFrame = false) {
    const canSend = (inputChannel && inputChannel.readyState === 'open') || (hostSocket && hostSocket.connected && activeViewerId);
    if (!canSend) return;
    try {
        const st = await ipcRenderer.invoke('uac-status');
        if (!st) return;
        if (st.active !== hostUacWasActive || forceFrame) {
            hostUacWasActive = Boolean(st.active);
            sendControlMessage({ type: 'uac-status', active: Boolean(st.active), desktop: st.desktop, bridgeAvailable: Boolean(st.bridgeAvailable) });
        }
        if (st.active && st.bridgeAvailable && (forceFrame || Date.now() - hostUacLastFrameTs > 650)) {
            hostUacLastFrameTs = Date.now();
            const cap = await ipcRenderer.invoke('uac-capture');
            if (cap && cap.ok && cap.dataUrl) {
                sendHostUacFrameChunked(cap.dataUrl);
            }
        }
    } catch (_) {}
}

function startHostUacWatcher() {
    if (hostUacTimer) clearInterval(hostUacTimer);
    hostUacTimer = setInterval(() => { pollHostUacState(false); }, 700);
}

async function handleIncomingControlMessage(msg) {
    if (!msg || !msg.type) return;
    if (msg.type === 'keepalive') return;
    if (msg.type === 'cursor-visibility') {
        wantCursorHidden = !msg.visible;
        if (msg.visible) ipcRenderer.send('inject', { type: 'cursor-visibility', visible: true });
        await applyHostVideoSource();
        return;
    }
    if (msg.type === 'switch-display' && typeof msg.displayIndex === 'number') return switchCaptureDisplay(msg.displayIndex);
    if (msg.type === 'stream-options') return applyVideoParameters(msg.quality || currentOfferQuality || '1080p', msg);
    if (msg.type === 'clipboard' && hostConfig.clipboardSyncEnabled && typeof msg.text === 'string') {
        lastRemoteClipSig = msg.sig || ('T:' + msg.text.length);
        lastClipSig = lastRemoteClipSig;
        lastRemoteClipboardText = msg.text; lastClipboardText = msg.text;
        await ipcRenderer.invoke('write-clipboard', msg.text);
        return;
    }
    if (msg.type === 'uac-action') {
        const res = await ipcRenderer.invoke('uac-action', msg);
        if (!res || !res.bridgeAvailable) {
            if (msg.action === 'yes' || msg.action === 'allow') {
                ipcRenderer.send('inject', { type: 'key_combo', codes: ['AltLeft', 'KeyY'] });
            } else if (msg.action === 'no' || msg.action === 'deny') {
                ipcRenderer.send('inject', { type: 'key_combo', codes: ['AltLeft', 'KeyN'] });
            }
            sendControlMessage({
                type: 'uac-ack',
                ok: false,
                action: msg.action,
                bridgeAvailable: false,
                message: 'Session-0 UAC Service not installed on remote PC. Sent fallback Alt+' + ((msg.action === 'no' || msg.action === 'deny') ? 'N' : 'Y') + '.'
            });
        } else {
            sendControlMessage({ type: 'uac-ack', ok: Boolean(res.ok), action: msg.action, bridgeAvailable: true, message: res.raw || '' });
            if (res.ok) setTimeout(() => pollHostUacState(true), 350);
        }
        return;
    }
    if (msg.type === 'uac-refresh') {
        await pollHostUacState(true);
        return;
    }
    if (msg.type === 'request-host-info') return sendHostInfo();
    if (msg.type === 'power-control') {
        const res = await ipcRenderer.invoke('system-power', { action: msg.action, delaySec: msg.delaySec });
        sendControlMessage({ type: 'power-ack', ...(res || { ok: false, action: msg.action, error: 'No response' }) });
        return;
    }
    if (msg.type === 'request-cursor-pos') {
        ipcRenderer.send('inject', { type: 'request-cursor-pos' });
        return;
    }
    ipcRenderer.send('inject', msg);
}

ipcRenderer.on('host-volume', (_e, vol) => {
    if (vol && typeof vol.volume === 'number') {
        sendControlMessage({ type: 'host-volume', volume: vol.volume, muted: Boolean(vol.muted) });
    }
});

ipcRenderer.on('input-injected', (_e, info) => {
    if (info) sendControlMessage({ type: 'input-ack', ...info });
});

ipcRenderer.on('host-cursor-pos', (_e, pos) => {
    if (pos) sendControlMessage({ type: 'cursor-pos', ...pos });
});

async function connectSocket() {
    if (hostSocket) {
        try {
            if (roomId) hostSocket.emit('stop-hosting', { roomId });
            hostSocket.disconnect();
            hostSocket.off();
        } catch (_) {}
    }

    setStatus('Connecting...', 'ready');
    // Connect immediately without blocking on /health or /api/turn so Fleet shows Online right after boot!
    warmUpAndLoadTurn(hostConfig.serverUrl).catch(() => {});

    hostSocket = io(hostConfig.serverUrl, {
        transports: ['polling', 'websocket'],
        timeout: 45000,
        reconnection: true,
        reconnectionAttempts: Infinity,
        reconnectionDelay: 500,
        reconnectionDelayMax: 2500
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
    startHostUacWatcher();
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
