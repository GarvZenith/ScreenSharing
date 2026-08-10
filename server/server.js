const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');

const app = express();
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

// Serve static frontend files from client directory
app.use(express.static(path.join(__dirname, '../client')));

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
    res.json({
        android: {
            versionCode: 2,
            versionName: "1.0.1",
            downloadUrl: process.env.ANDROID_APK_URL || "https://raw.githubusercontent.com/GarvZenith/StreamLink-Android/master/releases/app-release.apk",
            changelog: "Permanent device code & remote mouse control fixes."
        },
        desktop: {
            version: "1.0.0",
            downloadUrl: process.env.DESKTOP_EXE_URL || `https://${req.get('host')}/download/StreamLink-Host-Setup.exe`,
            changelog: "Latest desktop host release."
        }
    });
});

// Downloads static directory
app.use('/download', express.static(path.join(__dirname, '../releases')));


// Active session storage
// Key: roomId, Value: { hostSocketId, viewers: Set<socketId>, roomPin, createdAt }
const rooms = new Map();

function generateRoomId() {
    return Math.floor(100000 + Math.random() * 900000).toString();
}

io.on('connection', (socket) => {
    console.log(`[+] Client connected: ${socket.id}`);

    // Create a new room (Host Laptop or Host Android)
    socket.on('create-room', ({ deviceType, deviceName, roomId: requestedId }, callback) => {
        // Host apna permanent device ID (6-digit) bhej sakta hai taaki code hamesha
        // ek jaisa rahe (unattended access). Warna naya random code banega.
        const roomId = (requestedId && /^\d{6}$/.test(String(requestedId)))
            ? String(requestedId)
            : generateRoomId();

        rooms.set(roomId, {
            hostSocketId: socket.id,
            deviceType: deviceType || 'Laptop',
            deviceName: deviceName || 'Device',
            viewers: new Set(),
            createdAt: new Date()
        });

        socket.join(roomId);
        socket.roomId = roomId;
        socket.isHost = true;

        console.log(`[Room Created] Room ID: ${roomId} by Host: ${socket.id} (${deviceName})`);

        if (typeof callback === 'function') {
            callback({ success: true, roomId });
        }
    });

    // Join an existing room as a Viewer/Remote Controller
    socket.on('join-room', ({ roomId, deviceType }, callback) => {
        const room = rooms.get(roomId);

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
            deviceType: deviceType || 'Remote Controller'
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

    // WebRTC Signaling: Offer
    socket.on('signal-offer', ({ targetId, offer }) => {
        io.to(targetId).emit('signal-offer', {
            senderId: socket.id,
            offer
        });
    });

    // WebRTC Signaling: Answer
    socket.on('signal-answer', ({ targetId, answer }) => {
        io.to(targetId).emit('signal-answer', {
            senderId: socket.id,
            answer
        });
    });

    // WebRTC Signaling: ICE Candidate
    socket.on('signal-ice', ({ targetId, candidate }) => {
        io.to(targetId).emit('signal-ice', {
            senderId: socket.id,
            candidate
        });
    });

const osInput = require('./os-input');
// Set RELAY_ONLY=1 when the server runs on a machine that is NOT the host
// (e.g. cloud/relay). Then run desktop-host/agent.js on the actual host.
const RELAY_ONLY = process.env.RELAY_ONLY === '1';

    // A native host agent registers to receive input events for its room
    socket.on('agent-register', ({ roomId }) => {
        if (roomId) {
            socket.join(roomId);
            console.log(`[Agent Registered] Native host agent joined Room ${roomId}`);
        }
    });

    // Remote Input Events (Mouse / Touch / Scroll / Keyboard)
    socket.on('input-event', ({ targetId, eventData }) => {
        // Relay to everyone else in the room: host browser (cursor overlay)
        // and any native agent listening for OS injection.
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
        if (!RELAY_ONLY && eventData) {
            osInput.handleEvent(eventData);
        }
    });


    // Stream Pause & Resume Events
    socket.on('stream-paused', ({ roomId }) => {
        socket.to(roomId).emit('stream-paused');
    });

    socket.on('stream-resumed', ({ roomId }) => {
        socket.to(roomId).emit('stream-resumed');
    });


    // Connection Quality Ping/Pong
    socket.on('keep-alive-ping', () => {
        socket.emit('keep-alive-pong', { timestamp: Date.now() });
    });

    // Handle Disconnect
    socket.on('disconnect', () => {
        console.log(`[-] Client disconnected: ${socket.id}`);

        if (socket.roomId && rooms.has(socket.roomId)) {
            const room = rooms.get(socket.roomId);

            if (socket.isHost) {
                // Room sirf tab delete karo jab yehi socket ABHI BHI is room ka host ho.
                // Warna: host reconnect karke same code dobara register karta hai (naya
                // socket), aur purane dead socket ka late disconnect us naye room ko
                // galti se delete kar deta tha -> "Room not found". Ye guard usko rokta hai.
                if (room.hostSocketId === socket.id) {
                    io.to(socket.roomId).emit('host-disconnected');
                    rooms.delete(socket.roomId);
                    console.log(`[Room Closed] Host left Room ${socket.roomId}`);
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

startServer(PORT);



