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

const rtcConfig = {
    iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' },
        // Free public TURN so it works across different cities / ISPs.
        { urls: 'turn:openrelay.metered.ca:80', username: 'openrelayproject', credential: 'openrelayproject' },
        { urls: 'turn:openrelay.metered.ca:443', username: 'openrelayproject', credential: 'openrelayproject' },
        { urls: 'turn:openrelay.metered.ca:443?transport=tcp', username: 'openrelayproject', credential: 'openrelayproject' }
    ]
};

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
    peerConnection = new RTCPeerConnection(rtcConfig);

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

async function start() {
    deviceId = await ipcRenderer.invoke('get-device-id'); // permanent code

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
