/**
 * StreamLink Host - renderer
 *
 * Auto-captures the primary screen, connects to the cloud signaling server,
 * creates a room, shows the pairing code, and streams to the viewer via WebRTC.
 * Remote input events (from the viewer) are forwarded to the main process,
 * which injects them into the OS.
 */

const { ipcRenderer } = require('electron');
const { io } = require('socket.io-client');
const { SERVER_URL } = require('../config');

// ICE servers: server (/api/turn) se metered TURN load hote hain. Fallback: STUN + public TURN.
let iceServers = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'turn:openrelay.metered.ca:80', username: 'openrelayproject', credential: 'openrelayproject' },
    { urls: 'turn:openrelay.metered.ca:443', username: 'openrelayproject', credential: 'openrelayproject' }
];
async function loadIceServers() {
    try {
        const res = await fetch(SERVER_URL + '/api/turn');
        const arr = await res.json();
        if (Array.isArray(arr) && arr.length) iceServers = arr;
    } catch (e) {}
}

const codeEl = document.getElementById('code');
const hintEl = document.getElementById('hint');
const dotEl = document.getElementById('dot');
const statusEl = document.getElementById('statusText');
document.getElementById('serverLabel').textContent = SERVER_URL;

let socket = null;
let peerConnection = null;
let localStream = null;
let roomId = null;
let deviceId = null; // permanent 6-digit ID -> code hamesha same rehta hai
let fileChannel = null;
let incomingFile = null;

function setStatus(text, state) {
    statusEl.textContent = text;
    dotEl.className = 'dot' + (state ? ' ' + state : '');
}

function showCode(code) {
    codeEl.textContent = code;
    codeEl.classList.remove('waiting');
    hintEl.textContent = 'Yeh 6-digit code teacher ko bhejein. Wo apne laptop par ise daal kar aapki screen dekh aur control kar payenge. Window band mat karein.';
}

async function captureScreen() {
    // cursor:'always' => host ka cursor video me aaye. Viewer usi ek cursor ko dekhta
    // aur control karta hai (Chrome Remote Desktop jaisa). Host pe cursor normal rehta hai.
    return navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: 30, cursor: 'always', width: { max: 1920 }, height: { max: 1080 } },
        audio: true
    });
}

function createPeerConnection(targetId) {
    peerConnection = new RTCPeerConnection({ iceServers });

    peerConnection.onicecandidate = (event) => {
        if (event.candidate) {
            socket.emit('signal-ice', { targetId, candidate: event.candidate });
        }
    };

    peerConnection.onconnectionstatechange = () => {
        const s = peerConnection.connectionState;
        if (s === 'connected') setStatus('Teacher connected — live', 'ok');
        else if (s === 'failed' || s === 'disconnected') setStatus('Reconnecting…', 'err');
        else setStatus('Link: ' + s);
    };
}

// ---- File transfer (host <-> viewer) over 'file' datachannel ----
function fileToast(msg) {
    let t = document.getElementById('fileToast');
    if (!t) {
        t = document.createElement('div');
        t.id = 'fileToast';
        t.style.cssText = 'position:fixed;bottom:20px;left:50%;transform:translateX(-50%);background:rgba(12,18,34,0.95);color:#e2e8f0;padding:10px 16px;border-radius:10px;font:13px system-ui,sans-serif;z-index:99999;border:1px solid rgba(255,255,255,0.15);pointer-events:none;';
        document.body.appendChild(t);
    }
    t.textContent = msg;
    t.style.display = 'block';
    clearTimeout(t._h);
    t._h = setTimeout(() => { t.style.display = 'none'; }, 3500);
}
function setupFileChannel(ch) {
    ch.binaryType = 'arraybuffer';
    ch.onmessage = (e) => {
        if (typeof e.data === 'string') {
            let m; try { m = JSON.parse(e.data); } catch (_) { return; }
            if (m.t === 'meta') { incomingFile = { name: m.name, chunks: [] }; ipcRenderer.send('show-window'); fileToast('Receiving ' + m.name + '…'); }
            else if (m.t === 'end') { finishIncomingFile(); }
        } else if (incomingFile) {
            incomingFile.chunks.push(e.data);
        }
    };
}
async function finishIncomingFile() {
    if (!incomingFile) return;
    const f = incomingFile; incomingFile = null;
    try {
        const arr = new Uint8Array(await new Blob(f.chunks).arrayBuffer());
        const p = await ipcRenderer.invoke('save-file', { name: f.name, buffer: arr });
        fileToast(p ? ('Saved: ' + p) : 'Save cancelled');
    } catch (e) { fileToast('Save failed'); }
    ipcRenderer.send('hide-window'); // transfer done -> wapas tray me
}
async function sendFilesOverChannel(files) {
    if (!fileChannel || fileChannel.readyState !== 'open') { fileToast('Teacher connected nahi hai'); return; }
    ipcRenderer.send('show-window');
    for (const file of files) {
        fileToast('Sending ' + file.name + '…');
        fileChannel.send(JSON.stringify({ t: 'meta', name: file.name, size: file.size }));
        const CHUNK = 16 * 1024;
        let offset = 0;
        while (offset < file.size) {
            while (fileChannel.bufferedAmount > 8 * 1024 * 1024) { await new Promise((r) => setTimeout(r, 40)); }
            const buf = await file.slice(offset, offset + CHUNK).arrayBuffer();
            fileChannel.send(buf);
            offset += CHUNK;
        }
        fileChannel.send(JSON.stringify({ t: 'end', name: file.name }));
        fileToast('Sent: ' + file.name);
    }
    ipcRenderer.send('hide-window');
}
// Host window par file drop -> teacher (viewer) ko bhejo
['dragenter', 'dragover'].forEach((ev) => document.addEventListener(ev, (e) => { e.preventDefault(); }));
document.addEventListener('drop', (e) => {
    e.preventDefault();
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) sendFilesOverChannel(e.dataTransfer.files);
});

async function start() {
    deviceId = await ipcRenderer.invoke('get-device-id'); // permanent code
    await loadIceServers(); // TURN load before connecting

    try {
        localStream = await captureScreen();
    } catch (err) {
        setStatus('Screen capture failed', 'err');
        hintEl.textContent = 'Screen capture nahi ho payi. App ko band karke dobara kholein.';
        return;
    }

    socket = io(SERVER_URL, {
        transports: ['websocket', 'polling'],
        reconnection: true,
        reconnectionAttempts: Infinity,
        reconnectionDelay: 1500
    });

    // 'connect' reconnect par bhi chalta hai -> same deviceId se dobara register hota
    // hai, isliye code hamesha same rehta hai (network drop ke baad bhi).
    socket.on('connect', () => {
        setStatus('Server connected', 'ok');
        socket.emit('create-room', { deviceType: 'Windows Host', deviceName: 'Student PC', roomId: deviceId }, (res) => {
            if (res && res.success) {
                roomId = res.roomId;
                showCode(roomId);
                setStatus('Ready — waiting for teacher', 'ok');
            } else {
                setStatus('Room create failed', 'err');
            }
        });
    });

    socket.on('disconnect', () => setStatus('Server disconnected — retrying', 'err'));

    // A viewer (teacher) joined: we are the offerer
    socket.on('viewer-connected', async ({ viewerId }) => {
        setStatus('Teacher joining…');
        if (peerConnection) { try { peerConnection.close(); } catch (e) {} } // purana connection band -> reconnect clean rahe
        createPeerConnection(viewerId);
        localStream.getTracks().forEach((track) => peerConnection.addTrack(track, localStream));

        // Screen sharing = sharpness zaroori. 'detail' + maintain-resolution => text
        // sharp rahe (blur na ho); zaroorat pade to fps thoda girega, resolution nahi.
        // Higher bitrate cap taaki jaldi sharp ho jaye.
        localStream.getVideoTracks().forEach((t) => { t.contentHint = 'detail'; });
        try {
            const vs = peerConnection.getSenders().find((s) => s.track && s.track.kind === 'video');
            if (vs) {
                const p = vs.getParameters();
                p.degradationPreference = 'maintain-resolution';
                if (!p.encodings || !p.encodings.length) p.encodings = [{}];
                p.encodings[0].maxBitrate = 10000000;
                await vs.setParameters(p);
            }
        } catch (e) {}

        // Audio ko HIGH-QUALITY (music) rakho: voice-processing (noise/echo/AGC) band ho
        // jaye jo media ki quality bigaadta tha, aur zyada bitrate se saaf sunai de.
        localStream.getAudioTracks().forEach((t) => { t.contentHint = 'music'; });
        try {
            const as = peerConnection.getSenders().find((s) => s.track && s.track.kind === 'audio');
            if (as) {
                const ap = as.getParameters();
                if (!ap.encodings || !ap.encodings.length) ap.encodings = [{}];
                ap.encodings[0].maxBitrate = 256000;
                await as.setParameters(ap);
            }
        } catch (e) {}

        // Direct P2P channel for remote input (low latency, no cloud round-trip)
        const inputChannel = peerConnection.createDataChannel('remote-input', { ordered: true });
        inputChannel.onmessage = (ev) => {
            try { ipcRenderer.send('inject', JSON.parse(ev.data)); } catch (e) {}
        };

        // Dedicated channel for file transfer (dono taraf)
        fileChannel = peerConnection.createDataChannel('file', { ordered: true });
        setupFileChannel(fileChannel);

        const offer = await peerConnection.createOffer();
        await peerConnection.setLocalDescription(offer);
        socket.emit('signal-offer', { targetId: viewerId, offer });
    });

    socket.on('signal-answer', async ({ answer }) => {
        if (peerConnection) {
            await peerConnection.setRemoteDescription(new RTCSessionDescription(answer));
        }
    });

    socket.on('signal-ice', async ({ candidate }) => {
        if (peerConnection && candidate) {
            try { await peerConnection.addIceCandidate(new RTCIceCandidate(candidate)); } catch (e) {}
        }
    });

    // Remote mouse / keyboard / scroll from viewer -> inject into OS (via main)
    socket.on('remote-input-event', ({ eventData }) => {
        ipcRenderer.send('inject', eventData);
    });

    socket.on('viewer-disconnected', () => setStatus('Teacher left — waiting again', 'ok'));
}

start();
