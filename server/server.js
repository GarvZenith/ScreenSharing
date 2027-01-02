const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');

const app = express();
app.set('trust proxy', 1);
const server = http.createServer(app);
const io = new Server(server, {
    cors: {
        origin: '*',
        methods: ['GET', 'POST']
    },
    pingInterval: 10000,
    pingTimeout: 50000
});

const PORT = process.env.PORT || 3000;
const RELAY_ONLY = process.env.RELAY_ONLY === '1';
const osInput = RELAY_ONLY ? null : require('./os-input');

function unwrapPayload(raw) {
    if (Array.isArray(raw)) return (raw[0] && typeof raw[0] === 'object') ? raw[0] : {};
    return (raw && typeof raw === 'object') ? raw : {};
}

// Serve static frontend files from client directory
app.use(express.static(path.join(__dirname, '../client')));
app.get('/favicon.ico', (_req, res) => res.status(204).end());
app.get('/health', (_req, res) => {
    res.json({ ok: true, ts: Date.now(), rooms: rooms.size, fleets: fleets.size });
});

// TURN credentials endpoint. SECRET Render env var me rehta hai (front-end me nahi).
// Client isse fetch karke apne iceServers banata hai.
const METERED_SECRET = process.env.METERED_SECRET || '';
const METERED_DOMAIN = process.env.METERED_DOMAIN || 'streamlink-garv.metered.live';
app.get('/api/turn', (req, res) => {
    const base = [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' }
    ];
    if (!METERED_SECRET) return res.json(base);
    require('https').get(`https://${METERED_DOMAIN}/api/v1/turn/credentials?apiKey=${METERED_SECRET}`, (r) => {
        let data = '';
        r.on('data', (c) => (data += c));
        r.on('end', () => {
            try {
                const turn = JSON.parse(data);
                res.json(Array.isArray(turn) ? base.concat(turn) : base);
            } catch (e) { res.json(base); }
        });
    }).on('error', () => res.json(base));
});

// Version endpoint for Auto-Updater (Android app & Desktop Host app)
app.get('/api/version', (req, res) => {
    const proto = req.protocol || 'http';
    const host = req.get('host');
    res.json({
        android: {
            versionCode: 6,
            versionName: "1.1.2",
            downloadUrl: process.env.ANDROID_APK_URL || `${proto}://${host}/download/app-release.apk`,
            changelog: "v1.1.2: Loud stereo media audio routing, remote Laptop Master Volume & Mute controls in drawer, and Phone playback boost."
        },
        desktop: {
            version: "1.2.2",
            downloadUrl: process.env.DESKTOP_EXE_URL || "https://github.com/GarvZenith/ScreenSharing/releases/latest/download/StreamLink-Host-Setup.exe",
            changelog: "Single remote cursor mode, 3-finger swipe focus recovery, 60 FPS balanced WebRTC, draggable edge-aware dropdown, universal clipboard sync, UAC bridge, and remote power controls."
        },
        windowsService: {
            version: "1.2.2",
            portableUrl: process.env.WIN_SVC_EXE_URL || "https://github.com/GarvZenith/ScreenSharing/releases/latest/download/StreamLink-Bg-Service.exe",
            setupUrl: process.env.WIN_SVC_SETUP_URL || "https://github.com/GarvZenith/ScreenSharing/releases/latest/download/StreamLink-Bg-Service-Setup.exe",
            downloadUrl: process.env.WIN_SVC_EXE_URL || "https://github.com/GarvZenith/ScreenSharing/releases/latest/download/StreamLink-Bg-Service.exe",
            changelog: "Auto-updating portable/NSIS service, Session-0 UAC Secure Desktop bridge, universal clipboard sync, 60 FPS balanced streaming, and remote power actions."
        },
        agent: {
            versionCode: 4,
            versionName: "1.2.0",
            downloadUrl: process.env.ANDROID_AGENT_URL || "https://github.com/GarvZenith/ScreenSharing/releases/latest/download/streamlink-agent.apk",
            changelog: "Added background auto-updater (silent Shizuku pm install or tap-to-install notification) and Fleet reliability improvements."
        }
    });
});

// Downloads static directory
app.use('/download', express.static(path.join(__dirname, '../releases')));


// Active session storage
// Key: roomId, Value: { hostSocketId, viewers: Set<socketId>, roomPin, createdAt }
const rooms = new Map();

// Fleet Device Mesh Registry
// Key: normalized fleetKey, Value: Map<deviceId, DeviceRecord>
const fleets = new Map();

function normalizeFleetKey(rawKey) {
    const cleaned = String(rawKey || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
    return cleaned.slice(0, 48);
}

function serializeFleetDevices(fleetKey) {
    const map = fleets.get(fleetKey);
    if (!map) return [];
    return Array.from(map.values())
        .map((d) => ({
            deviceId: d.deviceId,
            fleetKey: d.fleetKey,
            deviceName: d.deviceName,
            platform: d.platform,
            role: d.role,
            online: d.online,
            sharing: d.sharing,
            roomId: d.roomId,
            capabilities: d.capabilities,
            osVersion: d.osVersion,
            displays: d.displays,
            lastSeen: d.lastSeen
        }))
        .sort((a, b) => Number(b.online) - Number(a.online) || (b.lastSeen - a.lastSeen));
}

function broadcastFleetDevices(fleetKey) {
    if (!fleetKey) return;
    io.to(`fleet:${fleetKey}`).emit('fleet-devices', {
        fleetKey,
        devices: serializeFleetDevices(fleetKey)
    });
}

function generateRoomId() {
    return Math.floor(100000 + Math.random() * 900000).toString();
}

io.on('connection', (socket) => {
    console.log(`[+] Client connected: ${socket.id}`);

    // Create a new room (Host Laptop or Host Android)
    socket.on('create-room', (rawPayload, callback) => {
        const payload = unwrapPayload(rawPayload);
        const { deviceType, deviceName, roomId: requestedId } = payload;

        // Host apna permanent device ID (6-digit) bhej sakta hai taaki code hamesha
        // ek jaisa rahe (unattended access). Warna naya random code banega.
        const roomId = (requestedId && /^\d{6}$/.test(String(requestedId)))
            ? String(requestedId)
            : generateRoomId();

        let wasResumed = false;
        // Agar room pehle se tha aur disconnect grace period chal raha tha -> cancel timer
        if (rooms.has(roomId)) {
            const existingRoom = rooms.get(roomId);
            if (existingRoom.disconnectTimer) {
                clearTimeout(existingRoom.disconnectTimer);
                existingRoom.disconnectTimer = null;
                wasResumed = true;
                console.log(`[Host Resumed] Host resumed Room ${roomId} before grace period expired.`);
            }
        }

        const existingViewers = rooms.get(roomId)?.viewers || new Set();
        rooms.set(roomId, {
            hostSocketId: socket.id,
            deviceType: deviceType || 'Laptop',
            deviceName: deviceName || 'Device',
            viewers: existingViewers,
            createdAt: new Date(),
            disconnectTimer: null
        });

        socket.join(roomId);
        socket.roomId = roomId;
        socket.isHost = true;

        console.log(`[Room Created] Room ID: ${roomId} by Host: ${socket.id} (${deviceName})`);

        if (typeof callback === 'function') {
            callback({ success: true, roomId });
        }

        if (wasResumed && existingViewers.size > 0) {
            io.to(roomId).emit('host-resumed', { roomId });
        }

        // Notify fleet watcher if this room came from a fleet device
        if (socket.fleetKey && socket.fleetDeviceId) {
            const fmap = fleets.get(socket.fleetKey);
            const rec = fmap && fmap.get(socket.fleetDeviceId);
            if (rec) {
                rec.sharing = true;
                rec.roomId = roomId;
                rec.lastSeen = Date.now();
                broadcastFleetDevices(socket.fleetKey);
            }
            io.to(`fleet:${socket.fleetKey}`).emit('fleet-room-ready', {
                deviceId: socket.fleetDeviceId,
                roomId,
                hostSocketId: socket.id
            });
        }
    });

    // ---- Fleet / Mesh Auto-Discovery ----
    socket.on('fleet-register', (rawPayload, callback) => {
        const p = unwrapPayload(rawPayload);
        const fleetKey = normalizeFleetKey(p.fleetKey);
        const deviceId = String(p.deviceId || '').trim();
        if (!fleetKey || !deviceId) {
            if (typeof callback === 'function') callback({ success: false, error: 'fleetKey and deviceId required' });
            return;
        }

        // Leave prior fleet room if switching keys
        if (socket.fleetKey && socket.fleetKey !== fleetKey) {
            socket.leave(`fleet:${socket.fleetKey}`);
        }

        if (!fleets.has(fleetKey)) fleets.set(fleetKey, new Map());
        const fmap = fleets.get(fleetKey);
        const prev = fmap.get(deviceId) || {};
        const record = {
            deviceId,
            fleetKey,
            socketId: socket.id,
            deviceName: String(p.deviceName || prev.deviceName || 'Device').slice(0, 64),
            platform: String(p.platform || prev.platform || 'unknown'),
            role: String(p.role || prev.role || 'main'),
            online: true,
            sharing: Boolean(p.sharing),
            roomId: (p.roomId && /^\d{6}$/.test(String(p.roomId))) ? String(p.roomId) : (prev.roomId || (/^\d{6}$/.test(deviceId) ? deviceId : null)),
            capabilities: Array.isArray(p.capabilities) ? p.capabilities : (prev.capabilities || []),
            osVersion: String(p.osVersion || prev.osVersion || ''),
            displays: Array.isArray(p.displays) ? p.displays : (prev.displays || []),
            lastSeen: Date.now()
        };
        fmap.set(deviceId, record);

        socket.join(`fleet:${fleetKey}`);
        socket.fleetKey = fleetKey;
        socket.fleetDeviceId = deviceId;

        console.log(`[Fleet Registered] ${record.deviceName} (${record.platform}/${record.role}, ID:${deviceId}) -> Fleet:${fleetKey}`);
        const devices = serializeFleetDevices(fleetKey);
        if (typeof callback === 'function') callback({ success: true, fleetKey, devices });
        broadcastFleetDevices(fleetKey);
    });

    socket.on('fleet-update', (rawPayload) => {
        const p = unwrapPayload(rawPayload);
        const fleetKey = normalizeFleetKey(p.fleetKey || socket.fleetKey);
        const deviceId = String(p.deviceId || socket.fleetDeviceId || '').trim();
        if (!fleetKey || !deviceId || !fleets.has(fleetKey)) return;
        const rec = fleets.get(fleetKey).get(deviceId);
        if (!rec) return;
        if (typeof p.sharing === 'boolean') rec.sharing = p.sharing;
        if (p.roomId && /^\d{6}$/.test(String(p.roomId))) rec.roomId = String(p.roomId);
        if (p.deviceName) rec.deviceName = String(p.deviceName).slice(0, 64);
        if (Array.isArray(p.displays)) rec.displays = p.displays;
        if (Array.isArray(p.capabilities)) rec.capabilities = p.capabilities;
        rec.lastSeen = Date.now();
        broadcastFleetDevices(fleetKey);
    });

    socket.on('fleet-list', (rawPayload, callback) => {
        const p = unwrapPayload(rawPayload);
        const fleetKey = normalizeFleetKey(p.fleetKey || socket.fleetKey);
        const devices = fleetKey ? serializeFleetDevices(fleetKey) : [];
        if (typeof callback === 'function') callback({ success: true, fleetKey, devices });
    });

    socket.on('fleet-remove', (rawPayload, callback) => {
        const p = unwrapPayload(rawPayload);
        const fleetKey = normalizeFleetKey(p.fleetKey || socket.fleetKey);
        const targetDeviceId = String(p.deviceId || '').trim();
        if (fleetKey && targetDeviceId && fleets.has(fleetKey)) {
            fleets.get(fleetKey).delete(targetDeviceId);
            broadcastFleetDevices(fleetKey);
        }
        if (typeof callback === 'function') callback({ success: true });
    });

    socket.on('fleet-request-share', (rawPayload, callback) => {
        const p = unwrapPayload(rawPayload);
        const fleetKey = normalizeFleetKey(p.fleetKey || socket.fleetKey);
        const targetDeviceId = String(p.targetDeviceId || '').trim();
        const fmap = fleetKey ? fleets.get(fleetKey) : null;
        const target = fmap ? fmap.get(targetDeviceId) : null;
        if (!target || !target.online || !target.socketId) {
            if (typeof callback === 'function') callback({ success: false, error: 'Target device is offline.' });
            return;
        }
        const targetRoomId = target.roomId || (/^\d{6}$/.test(target.deviceId) ? target.deviceId : null);
        const roomExists = Boolean(targetRoomId && rooms.has(targetRoomId));
        if (!roomExists) {
            io.to(target.socketId).emit('fleet-start-share', {
                requesterId: socket.id,
                requesterName: String(p.requesterName || 'Remote Main App'),
                roomId: targetRoomId,
                quality: p.quality || '720p',
                options: p.options || null
            });
        }
        if (typeof callback === 'function') {
            callback({
                success: true,
                roomId: targetRoomId,
                alreadySharing: roomExists,
                deviceName: target.deviceName,
                platform: target.platform
            });
        }
    });

    // Join an existing room as a Viewer/Remote Controller
    socket.on('join-room', (rawPayload, callback) => {
        const payload = unwrapPayload(rawPayload);
        const { roomId, deviceType, quality, options } = payload;
        let room = rooms.get(roomId);

        // If the room wasn't recreated yet (e.g., server restart) but the permanent device
        // is currently online in Fleet, auto-restore its room so 1-tap connect never requires re-entering a code.
        if (!room && roomId) {
            for (const fmap of fleets.values()) {
                for (const rec of fmap.values()) {
                    if (rec.online && rec.socketId && (rec.roomId === roomId || rec.deviceId === roomId)) {
                        const restored = {
                            hostSocketId: rec.socketId,
                            deviceType: rec.platform === 'windows' ? 'Windows Host' : 'Android Host',
                            deviceName: rec.deviceName || 'Device',
                            viewers: new Set(),
                            createdAt: new Date(),
                            disconnectTimer: null
                        };
                        rooms.set(roomId, restored);
                        rec.sharing = true;
                        rec.roomId = roomId;
                        const hostSock = io.sockets.sockets.get(rec.socketId);
                        if (hostSock) {
                            hostSock.join(roomId);
                            hostSock.roomId = roomId;
                            hostSock.isHost = true;
                        }
                        room = restored;
                        console.log(`[Room Auto-Restored] Room ${roomId} restored for online Fleet host ${rec.deviceName}`);
                        break;
                    }
                }
                if (room) break;
            }
        }

        if (!room) {
            if (typeof callback === 'function') {
                callback({ success: false, error: 'Room ID not found or expired.' });
            }
            return;
        }

        socket.join(roomId);
        socket.roomId = roomId;
        socket.isHost = false;

        room.viewers.add(socket.id);

        console.log(`[Viewer Joined] Viewer ${socket.id} joined Room ${roomId}`);

        // Notify Host that a viewer wants to connect
        io.to(room.hostSocketId).emit('viewer-connected', {
            viewerId: socket.id,
            deviceType: deviceType || 'Remote Controller',
            quality: quality || '720p',
            options: options || null
        });

        if (typeof callback === 'function') {
            callback({
                success: true,
                roomId,
                hostDeviceType: room.deviceType,
                hostDeviceName: room.deviceName
            });
        }
    });

    // Host explicitly stops sharing -> clean teardown immediately (no 30s grace wait)
    function handleHostStop(targetRoomId, reason = 'HOST_STOPPED_SHARING') {
        if (!targetRoomId || !rooms.has(targetRoomId)) return;
        const room = rooms.get(targetRoomId);
        if (room.hostSocketId !== socket.id) return;
        if (room.disconnectTimer) {
            clearTimeout(room.disconnectTimer);
            room.disconnectTimer = null;
        }
        io.to(targetRoomId).emit('host-disconnected', { reason });
        rooms.delete(targetRoomId);
        socket.leave(targetRoomId);
        socket.roomId = null;
        if (socket.fleetKey && socket.fleetDeviceId && fleets.has(socket.fleetKey)) {
            const rec = fleets.get(socket.fleetKey).get(socket.fleetDeviceId);
            if (rec) {
                rec.sharing = false;
                rec.lastSeen = Date.now();
                broadcastFleetDevices(socket.fleetKey);
            }
        }
        console.log(`[Host Stopped] Room ${targetRoomId} closed intentionally (${reason}).`);
    }

    socket.on('stop-hosting', (rawPayload) => {
        const payload = unwrapPayload(rawPayload);
        handleHostStop(payload.roomId || socket.roomId, payload.reason || 'HOST_STOPPED_SHARING');
    });

    // Leave an existing room intentionally (normal disconnect)
    socket.on('leave-room', (rawPayload) => {
        const payload = unwrapPayload(rawPayload);
        const targetRoomId = payload.roomId || socket.roomId;
        if (!targetRoomId || !rooms.has(targetRoomId)) return;
        const room = rooms.get(targetRoomId);
        if (socket.isHost && room.hostSocketId === socket.id) {
            handleHostStop(targetRoomId, payload.reason || 'HOST_STOPPED_SHARING');
            return;
        }
        room.viewers.delete(socket.id);
        socket.leave(targetRoomId);
        socket.roomId = null;
        console.log(`[Viewer Left Room] Viewer ${socket.id} intentionally left Room ${targetRoomId}`);
        io.to(room.hostSocketId).emit('viewer-disconnected', {
            viewerId: socket.id,
            reason: payload.reason || 'LOCAL_USER_DISCONNECT'
        });
    });

    // WebRTC Signaling: Offer
    socket.on('signal-offer', (raw) => {
        const { targetId, offer } = unwrapPayload(raw);
        if (!targetId || !offer) return;
        io.to(targetId).emit('signal-offer', {
            senderId: socket.id,
            offer
        });
    });

    // WebRTC Signaling: Answer
    socket.on('signal-answer', (raw) => {
        const { targetId, answer } = unwrapPayload(raw);
        if (!targetId || !answer) return;
        io.to(targetId).emit('signal-answer', {
            senderId: socket.id,
            answer
        });
    });

    // WebRTC Signaling: ICE Candidate
    socket.on('signal-ice', (raw) => {
        const { targetId, candidate } = unwrapPayload(raw);
        if (!targetId || !candidate) return;
        io.to(targetId).emit('signal-ice', {
            senderId: socket.id,
            candidate
        });
    });

    // A native host agent registers to receive input events for its room
    socket.on('agent-register', (raw) => {
        const { roomId } = unwrapPayload(raw);
        if (roomId) {
            socket.join(roomId);
            console.log(`[Agent Registered] Native host agent joined Room ${roomId}`);
        }
    });

    // Remote Input Events (Mouse / Touch / Scroll / Keyboard)
    socket.on('input-event', (raw) => {
        const { targetId, eventData } = unwrapPayload(raw);
        if (!eventData) return;
        if (socket.roomId) {
            socket.to(socket.roomId).emit('remote-input-event', {
                senderId: socket.id,
                eventData
            });
        } else if (targetId) {
            io.to(targetId).emit('remote-input-event', {
                senderId: socket.id,
                eventData
            });
        }

        // Execute OS-level input on this machine unless it is a pure relay
        if (!RELAY_ONLY && osInput) {
            osInput.handleEvent(eventData);
        }
    });

    // Stream Pause & Resume Events
    socket.on('stream-paused', (raw) => {
        const { roomId } = unwrapPayload(raw);
        const rid = roomId || socket.roomId;
        if (rid) socket.to(rid).emit('stream-paused');
    });

    socket.on('stream-resumed', (raw) => {
        const { roomId } = unwrapPayload(raw);
        const rid = roomId || socket.roomId;
        if (rid) socket.to(rid).emit('stream-resumed');
    });

    // Quality preference change from viewer
    socket.on('quality-preference', (raw) => {
        const payload = unwrapPayload(raw);
        const rid = payload.roomId || socket.roomId;
        if (rid && rooms.has(rid)) {
            io.to(rooms.get(rid).hostSocketId).emit('quality-preference', {
                viewerId: socket.id,
                quality: payload.quality,
                options: payload.options || null
            });
        }
    });


    // Connection Quality Ping/Pong
    socket.on('keep-alive-ping', () => {
        socket.emit('keep-alive-pong', { timestamp: Date.now() });
    });

    // Handle Disconnect
    socket.on('disconnect', () => {
        console.log(`[-] Client disconnected: ${socket.id}`);

        if (socket.fleetKey && socket.fleetDeviceId && fleets.has(socket.fleetKey)) {
            const rec = fleets.get(socket.fleetKey).get(socket.fleetDeviceId);
            if (rec && rec.socketId === socket.id) {
                rec.online = false;
                rec.sharing = false;
                rec.socketId = null;
                rec.lastSeen = Date.now();
                broadcastFleetDevices(socket.fleetKey);
            }
        }

        if (socket.roomId && rooms.has(socket.roomId)) {
            const room = rooms.get(socket.roomId);

            if (socket.isHost) {
                // Room sirf tab delete karo jab yehi socket ABHI BHI is room ka host ho.
                // Mobile networks / app switch par turant room destroy na karo — 30s grace period do.
                if (room.hostSocketId === socket.id) {
                    console.log(`[Host Dropped] Host disconnected from Room ${socket.roomId}. Starting 30s grace period...`);
                    io.to(socket.roomId).emit('host-reconnecting', { timeoutSec: 30 });

                    if (room.disconnectTimer) clearTimeout(room.disconnectTimer);
                    const currentRoomId = socket.roomId;
                    const deadHostSocketId = socket.id;

                    room.disconnectTimer = setTimeout(() => {
                        const targetRoom = rooms.get(currentRoomId);
                        if (targetRoom && targetRoom.hostSocketId === deadHostSocketId) {
                            io.to(currentRoomId).emit('host-disconnected');
                            rooms.delete(currentRoomId);
                            console.log(`[Room Expired] Room ${currentRoomId} deleted after 30s host disconnect grace period.`);
                        }
                    }, 30000);
                } else {
                    console.log(`[Stale disconnect ignored] Room ${socket.roomId} ab naye host ke paas hai`);
                }
            } else {
                // Viewer left
                room.viewers.delete(socket.id);
                io.to(room.hostSocketId).emit('viewer-disconnected', { viewerId: socket.id });
                console.log(`[Viewer Left] Viewer ${socket.id} left Room ${socket.roomId}`);
            }
        }
    });
});

const os = require('os');

function getLocalIpAddresses() {
    const interfaces = os.networkInterfaces();
    const addresses = [];
    for (const devName in interfaces) {
        const iface = interfaces[devName];
        for (let i = 0; i < iface.length; i++) {
            const alias = iface[i];
            if (alias.family === 'IPv4' && !alias.internal) {
                addresses.push(alias.address);
            }
        }
    }
    return addresses;
}

const localtunnel = require('localtunnel');

const https = require('https');

function getPublicIpPassword() {
    return new Promise((resolve) => {
        https.get('https://api.ipify.org', (res) => {
            let data = '';
            res.on('data', chunk => data += chunk);
            res.on('end', () => resolve(data.trim()));
        }).on('error', () => resolve(null));
    });
}

function startServer(portToTry) {
    server.listen(portToTry, '0.0.0.0', async () => {
        const ips = getLocalIpAddresses();
        const publicIpPass = await getPublicIpPassword();

        console.log(`=======================================================`);
        console.log(`🚀 ScreenSharing Server running on port ${portToTry}`);
        console.log(`💻 Local Host Access: http://localhost:${portToTry}`);
        
        if (ips.length > 0) {
            console.log(`📱 Same Wi-Fi Access:`);
            ips.forEach(ip => console.log(`   👉 http://${ip}:${portToTry}`));
        }

        console.log(`=======================================================`);
        // Public tunnel only when explicitly requested (local dev).
        // On cloud (Render/Railway) the platform already gives a public URL.
        if (process.env.ENABLE_TUNNEL === '1') {
            console.log(`🌐 Creating Public Global Internet Link... Please wait...`);
            try {
                const tunnel = await localtunnel({ port: portToTry });
                console.log(`=======================================================`);
                console.log(`🌎 GLOBAL INTERNET LINK (Works Everywhere):`);
                console.log(`   👉 ${tunnel.url}`);
                if (publicIpPass) {
                    console.log(`🔑 TUNNEL PASSWORD (If page asks for password, enter this):`);
                    console.log(`   👉 ${publicIpPass}`);
                } else {
                    console.log(`🔑 Get Password Link: https://loca.lt/mytunnelpassword`);
                }
                console.log(`=======================================================`);
                tunnel.on('close', () => console.log('[-] Public tunnel closed.'));
            } catch (err) {
                console.log('⚠️ Could not open public tunnel automatically.');
            }
        } else {
            console.log(`ℹ️  Cloud/Local mode (no auto tunnel). Set ENABLE_TUNNEL=1 for a public link.`);
        }



    }).on('error', (err) => {
        if (err.code === 'EADDRINUSE') {
            console.log(`⚠️ Port ${portToTry} is currently in use. Trying port ${portToTry + 1}...`);
            startServer(portToTry + 1);
        } else {
            console.error('Server error:', err);
        }
    });
}

if (require.main === module) {
    startServer(PORT);
}

module.exports = { app, server, io, rooms, fleets, startServer, unwrapPayload, normalizeFleetKey };



