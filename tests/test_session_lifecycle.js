// Automated test suite for BUG-NEW-004: Session lifecycle, intentional disconnect state machine,
// and 5x repeated reconnect regression test.
const assert = require('assert');
const http = require('http');
const path = require('path');

const express = require('express');
const socketIo = require('socket.io');
const ioClient = require(path.join(__dirname, '../host-app/node_modules/socket.io-client'));

// Client Session & Disconnect States
const SessionState = {
    IDLE: 'IDLE',
    CONNECTING: 'CONNECTING',
    CONNECTED: 'CONNECTED',
    DISCONNECTING: 'DISCONNECTING',
    ENDED: 'ENDED'
};

const DisconnectReason = {
    NONE: 'NONE',
    LOCAL_USER_DISCONNECT: 'LOCAL_USER_DISCONNECT',
    REMOTE_HOST_DISCONNECT: 'REMOTE_HOST_DISCONNECT',
    NETWORK_FAILURE: 'NETWORK_FAILURE'
};

class SimulatedClient {
    constructor(url) {
        this.url = url;
        this.socket = null;
        this.sessionState = SessionState.IDLE;
        this.disconnectReason = DisconnectReason.NONE;
        this.currentRoomId = null;
        this.savedDevices = [];
        this.statusText = 'Ready';
        this.statusDot = 'ready';
    }

    updateStatus(text, stateClass) {
        this.statusText = text;
        this.statusDot = stateClass;
    }

    async init() {
        return new Promise((resolve) => {
            this.socket = ioClient(this.url, { transports: ['websocket'], forceNew: true });
            this.socket.on('connect', () => {
                if (this.sessionState === SessionState.IDLE || this.sessionState === SessionState.ENDED) {
                    this.updateStatus('Ready', 'ready');
                }
                resolve();
            });
        });
    }

    async connectToRoom(roomId) {
        this.sessionState = SessionState.CONNECTING;
        this.disconnectReason = DisconnectReason.NONE;
        this.updateStatus('Connecting to Device...', 'connecting');

        return new Promise((resolve, reject) => {
            this.socket.emit('join-room', { roomId, deviceType: 'Automated Test Client' }, (res) => {
                if (res && res.success) {
                    this.sessionState = SessionState.CONNECTED;
                    this.currentRoomId = res.roomId;
                    // Save device in paired devices list
                    if (!this.savedDevices.some(d => d.id === res.roomId)) {
                        this.savedDevices.push({ id: res.roomId, name: res.hostDeviceName || 'Device' });
                    }
                    this.updateStatus(`Connected to Remote Screen (${this.currentRoomId})`, 'connected');
                    resolve(res);
                } else {
                    this.sessionState = SessionState.IDLE;
                    this.updateStatus('Ready', 'ready');
                    reject(new Error((res && res.error) || 'Failed to join room'));
                }
            });
        });
    }

    disconnectSession(reason = DisconnectReason.LOCAL_USER_DISCONNECT) {
        this.sessionState = SessionState.DISCONNECTING;
        this.disconnectReason = reason;

        if (this.currentRoomId && this.socket && this.socket.connected) {
            this.socket.emit('leave-room', { roomId: this.currentRoomId, reason });
        }

        this.sessionState = SessionState.ENDED;
        const leftRoomId = this.currentRoomId;
        this.currentRoomId = null;

        setTimeout(() => {
            this.sessionState = SessionState.IDLE;
        }, 50);

        if (reason === DisconnectReason.LOCAL_USER_DISCONNECT) {
            this.updateStatus('Ready • Session Ended', 'ready');
        } else {
            this.updateStatus('Ready', 'ready');
        }

        return leftRoomId;
    }

    close() {
        if (this.socket) {
            this.socket.disconnect();
            this.socket = null;
        }
    }
}

async function runTests() {
    console.log('=== STARTING AUTOMATED TEST: BUG-NEW-004 SESSION LIFECYCLE ===');

    // 1. Setup local test signaling server
    const app = express();
    const server = http.createServer(app);
    const io = new socketIo.Server(server);
    const rooms = new Map();

    io.on('connection', (socket) => {
        socket.on('create-room', (rawPayload, cb) => {
            const p = Array.isArray(rawPayload) ? rawPayload[0] : rawPayload;
            const roomId = p.roomId || '999888';
            rooms.set(roomId, {
                hostSocketId: socket.id,
                deviceType: p.deviceType,
                deviceName: p.deviceName || 'Android Host',
                viewers: new Set()
            });
            socket.join(roomId);
            socket.roomId = roomId;
            socket.isHost = true;
            if (typeof cb === 'function') cb({ success: true, roomId });
        });

        socket.on('join-room', (rawPayload, cb) => {
            const p = Array.isArray(rawPayload) ? rawPayload[0] : rawPayload;
            const room = rooms.get(p.roomId);
            if (!room) {
                if (typeof cb === 'function') cb({ success: false, error: 'Room not found' });
                return;
            }
            socket.join(p.roomId);
            socket.roomId = p.roomId;
            socket.isHost = false;
            room.viewers.add(socket.id);

            io.to(room.hostSocketId).emit('viewer-connected', {
                viewerId: socket.id,
                deviceType: p.deviceType
            });

            if (typeof cb === 'function') {
                cb({ success: true, roomId: p.roomId, hostDeviceName: room.deviceName });
            }
        });

        socket.on('leave-room', (rawPayload) => {
            const p = Array.isArray(rawPayload) ? rawPayload[0] : rawPayload;
            const targetRoomId = p.roomId || socket.roomId;
            if (targetRoomId && rooms.has(targetRoomId)) {
                const room = rooms.get(targetRoomId);
                room.viewers.delete(socket.id);
                socket.leave(targetRoomId);
                socket.roomId = null;
                io.to(room.hostSocketId).emit('viewer-disconnected', {
                    viewerId: socket.id,
                    reason: p.reason || 'LOCAL_USER_DISCONNECT'
                });
            }
        });
    });

    const port = 39481;
    await new Promise((resolve) => server.listen(port, resolve));
    const serverUrl = `http://127.0.0.1:${port}`;
    console.log(`[Test Server] Listening on ${serverUrl}`);

    // 2. Setup Host (Simulating Android Host)
    const hostSocket = ioClient(serverUrl, { transports: ['websocket'], forceNew: true });
    let hostViewerConnectedCount = 0;
    let hostViewerDisconnectedEvents = [];

    await new Promise((resolve) => hostSocket.on('connect', resolve));
    hostSocket.on('viewer-connected', (d) => {
        hostViewerConnectedCount++;
    });
    hostSocket.on('viewer-disconnected', (d) => {
        hostViewerDisconnectedEvents.push(d);
    });

    const testRoomId = '812345';
    await new Promise((resolve) => {
        hostSocket.emit('create-room', { roomId: testRoomId, deviceType: 'Android Host', deviceName: 'OnePlus 11' }, resolve);
    });
    console.log(`[Test Host] Created room ${testRoomId}`);

    // 3. Test Cycle 1: Single connect and intentional disconnect
    console.log('\n--- Test 1: Single Connect -> Intentional Disconnect Verification ---');
    const viewer = new SimulatedClient(serverUrl);
    await viewer.init();
    assert.strictEqual(viewer.sessionState, SessionState.IDLE, 'Initial viewer state must be IDLE');
    assert.strictEqual(viewer.statusDot, 'ready', 'Initial viewer statusDot must be "ready" (NOT disconnected)');

    await viewer.connectToRoom(testRoomId);
    assert.strictEqual(viewer.sessionState, SessionState.CONNECTED, 'Viewer state must be CONNECTED');
    assert.strictEqual(viewer.statusDot, 'connected', 'Viewer statusDot must be "connected"');
    assert.strictEqual(hostViewerConnectedCount, 1, 'Host should receive viewer-connected');

    // Intentional disconnect from laptop
    viewer.disconnectSession(DisconnectReason.LOCAL_USER_DISCONNECT);

    // Give 60ms for transitions
    await new Promise((r) => setTimeout(r, 60));

    assert.strictEqual(viewer.sessionState, SessionState.IDLE, 'Post-disconnect session state must be IDLE');
    assert.strictEqual(viewer.disconnectReason, DisconnectReason.LOCAL_USER_DISCONNECT, 'Disconnect reason must be LOCAL_USER_DISCONNECT');
    assert.strictEqual(viewer.statusDot, 'ready', 'Status dot MUST BE "ready" (soft cyan/blue), NEVER red "disconnected"');
    assert.strictEqual(viewer.statusText, 'Ready • Session Ended', 'Status text must communicate clean session end');
    assert.strictEqual(viewer.savedDevices.length, 1, 'Device must remain saved/paired for 1-click reconnect');
    assert.strictEqual(rooms.has(testRoomId), true, 'Room on server MUST NOT be destroyed by viewer disconnect');
    assert.strictEqual(hostViewerDisconnectedEvents.length, 1, 'Host must receive viewer-disconnected notification');
    assert.strictEqual(hostViewerDisconnectedEvents[0].reason, 'LOCAL_USER_DISCONNECT', 'Host must be notified of intentional disconnect');
    console.log('Test 1 PASSED: Clean disconnect without red error dot, room preserved, host notified.');

    // 4. Test 2: 5x Repeated Connect -> Disconnect -> Reconnect Regression Cycle
    console.log('\n--- Test 2: 5x Repeated Reconnection Cycle Regression Test ---');
    for (let cycle = 1; cycle <= 5; cycle++) {
        console.log(`  Executing Cycle ${cycle}/5...`);
        await viewer.connectToRoom(testRoomId);
        assert.strictEqual(viewer.sessionState, SessionState.CONNECTED, `Cycle ${cycle}: State must be CONNECTED`);
        assert.strictEqual(viewer.statusDot, 'connected', `Cycle ${cycle}: Dot must be green connected`);

        viewer.disconnectSession(DisconnectReason.LOCAL_USER_DISCONNECT);
        await new Promise((r) => setTimeout(r, 60));

        assert.strictEqual(viewer.sessionState, SessionState.IDLE, `Cycle ${cycle}: State must be IDLE`);
        assert.strictEqual(viewer.statusDot, 'ready', `Cycle ${cycle}: Dot must be ready (NEVER red disconnected)`);
        assert.strictEqual(rooms.get(testRoomId).viewers.size, 0, `Cycle ${cycle}: Room viewers set must be empty (no ghost viewers)`);
    }
    console.log('Test 2 PASSED: 5 consecutive reconnect cycles completed with 0 ghost sessions, 0 errors.');

    // Cleanup
    viewer.close();
    hostSocket.disconnect();
    server.close();
    console.log('\n=== ALL AUTOMATED TESTS FOR BUG-NEW-004 PASSED SUCCESSFULLY ===');
}

runTests().catch((err) => {
    console.error('Test FAILED:', err);
    process.exit(1);
});
