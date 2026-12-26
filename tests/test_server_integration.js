// Integration tests exercising the REAL server/server.js implementation.
const assert = require('assert');
const http = require('http');
const path = require('path');

process.env.RELAY_ONLY = '1';
const { io, server, rooms, unwrapPayload } = require('../server/server');
const ioClient = require(path.join(__dirname, '../host-app/node_modules/socket.io-client'));

function httpGetJson(url) {
    return new Promise((resolve, reject) => {
        http.get(url, (res) => {
            let body = '';
            res.on('data', (c) => (body += c));
            res.on('end', () => {
                try { resolve({ status: res.statusCode, body: JSON.parse(body) }); }
                catch (e) { resolve({ status: res.statusCode, body }); }
            });
        }).on('error', reject);
    });
}

async function run() {
    console.log('=== SERVER INTEGRATION TEST SUITE (REAL server/server.js) ===');

    // Unit test unwrapPayload
    assert.deepStrictEqual(unwrapPayload([{ a: 1 }]), { a: 1 });
    assert.deepStrictEqual(unwrapPayload({ b: 2 }), { b: 2 });
    assert.deepStrictEqual(unwrapPayload(null), {});
    assert.deepStrictEqual(unwrapPayload(undefined), {});
    assert.deepStrictEqual(unwrapPayload([null]), {});

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const baseUrl = `http://127.0.0.1:${port}`;
    console.log(`Server started on ${baseUrl}`);

    try {
        // 1. HTTP endpoints
        const turnRes = await httpGetJson(`${baseUrl}/api/turn`);
        assert.strictEqual(turnRes.status, 200);
        assert.ok(Array.isArray(turnRes.body) && turnRes.body.length >= 2, 'Should return STUN servers');

        const verRes = await httpGetJson(`${baseUrl}/api/version`);
        assert.strictEqual(verRes.status, 200);
        assert.ok(verRes.body.android.versionCode >= 4, 'Version code should be >= 4');
        assert.ok(verRes.body.android.downloadUrl.startsWith('http://127.0.0.1:'), 'Protocol should match HTTP in local dev');

        // 2. Host create-room (Array payload simulating Android io.socket) + Viewer join-room
        const host = ioClient(baseUrl, { transports: ['websocket'], forceNew: true });
        await new Promise((r) => host.on('connect', r));

        const createRes = await new Promise((r) =>
            host.emit('create-room', [{ deviceType: 'Android Host', deviceName: 'Test Phone', roomId: '654321' }], r)
        );
        assert.strictEqual(createRes.success, true);
        assert.strictEqual(createRes.roomId, '654321');
        assert.ok(rooms.has('654321'));

        let viewerJoinedPayload = null;
        host.on('viewer-connected', (d) => { viewerJoinedPayload = d; });

        const viewer = ioClient(baseUrl, { transports: ['websocket'], forceNew: true });
        await new Promise((r) => viewer.on('connect', r));

        const joinRes = await new Promise((r) =>
            viewer.emit('join-room', { roomId: '654321', deviceType: 'Windows Laptop', quality: 'low-latency' }, r)
        );
        assert.strictEqual(joinRes.success, true);
        assert.strictEqual(joinRes.hostDeviceType, 'Android Host');
        await new Promise((r) => setTimeout(r, 40));
        assert.ok(viewerJoinedPayload && viewerJoinedPayload.quality === 'low-latency', 'Host must receive quality preference');

        // 3. Malformed payloads MUST NOT crash server
        viewer.emit('signal-offer', null);
        viewer.emit('signal-answer', undefined);
        viewer.emit('signal-ice', []);
        viewer.emit('input-event', null);
        viewer.emit('stream-paused', null);
        viewer.emit('stream-resumed', undefined);
        await new Promise((r) => setTimeout(r, 40));

        // 4. Signaling forwarding & input relay
        let gotOffer = null;
        viewer.on('signal-offer', (d) => { gotOffer = d; });
        host.emit('signal-offer', { targetId: viewer.id, offer: { type: 'offer', sdp: 'v=0' } });
        await new Promise((r) => setTimeout(r, 40));
        assert.strictEqual(gotOffer.senderId, host.id);

        // 5. Intentional viewer leave-room keeps room alive & notifies host
        let hostSawLeave = null;
        host.on('viewer-disconnected', (d) => { hostSawLeave = d; });
        viewer.emit('leave-room', { roomId: '654321', reason: 'LOCAL_USER_DISCONNECT' });
        await new Promise((r) => setTimeout(r, 40));
        assert.strictEqual(hostSawLeave.reason, 'LOCAL_USER_DISCONNECT');
        assert.strictEqual(rooms.has('654321'), true);
        assert.strictEqual(rooms.get('654321').viewers.size, 0);

        // Rejoin 5 times cleanly
        for (let i = 0; i < 5; i++) {
            const jr = await new Promise((r) => viewer.emit('join-room', { roomId: '654321', deviceType: 'Laptop' }, r));
            assert.strictEqual(jr.success, true);
            viewer.emit('leave-room', { roomId: '654321', reason: 'LOCAL_USER_DISCONNECT' });
            await new Promise((r) => setTimeout(r, 25));
        }
        assert.strictEqual(rooms.get('654321').viewers.size, 0);

        // 6. Intentional host stop-hosting cleans up immediately (no 30s wait)
        await new Promise((r) => viewer.emit('join-room', { roomId: '654321', deviceType: 'Laptop' }, r));
        let viewerSawHostStop = null;
        viewer.on('host-disconnected', (d) => { viewerSawHostStop = d; });
        host.emit('stop-hosting', { roomId: '654321', reason: 'HOST_STOPPED_SHARING' });
        await new Promise((r) => setTimeout(r, 50));
        assert.ok(viewerSawHostStop && viewerSawHostStop.reason === 'HOST_STOPPED_SHARING');
        assert.strictEqual(rooms.has('654321'), false);

        // 7. Abrupt host disconnect enters grace period, host reconnect emits host-resumed
        const host2 = ioClient(baseUrl, { transports: ['websocket'], forceNew: true });
        await new Promise((r) => host2.on('connect', r));
        await new Promise((r) => host2.emit('create-room', { roomId: '777111', deviceName: 'PC' }, r));
        await new Promise((r) => viewer.emit('join-room', { roomId: '777111', deviceType: 'Phone' }, r));

        let sawReconnecting = false;
        let sawResumed = false;
        viewer.on('host-reconnecting', () => { sawReconnecting = true; });
        viewer.on('host-resumed', () => { sawResumed = true; });

        host2.disconnect();
        await new Promise((r) => setTimeout(r, 50));
        assert.strictEqual(sawReconnecting, true);
        assert.strictEqual(rooms.has('777111'), true, 'Room must remain alive during 30s grace period');

        const host3 = ioClient(baseUrl, { transports: ['websocket'], forceNew: true });
        await new Promise((r) => host3.on('connect', r));
        await new Promise((r) => host3.emit('create-room', { roomId: '777111', deviceName: 'PC' }, r));
        await new Promise((r) => setTimeout(r, 50));
        assert.strictEqual(sawResumed, true, 'Viewers must receive host-resumed when host recovers');

        // Clean up room cleanly before closing
        host3.emit('stop-hosting', { roomId: '777111' });
        await new Promise((r) => setTimeout(r, 40));

        // 8. 24x7 Fleet auto-restore on join-room even if room wasn't created yet
        const hostFleet = ioClient(baseUrl, { transports: ['websocket'], forceNew: true });
        await new Promise((r) => hostFleet.on('connect', r));
        await new Promise((r) => hostFleet.emit('fleet-register', {
            fleetKey: 'TEST-24X7', deviceId: '888222', deviceName: 'PC-24x7',
            platform: 'windows', role: 'main', sharing: true, roomId: '888222'
        }, r));
        let autoViewerJoined = false;
        hostFleet.on('viewer-connected', (d) => {
            if (d && d.options && d.options.hideCursor === true) autoViewerJoined = true;
        });
        const autoJoinRes = await new Promise((r) =>
            viewer.emit('join-room', { roomId: '888222', deviceType: 'Android Viewer', quality: '1080p', options: { hideCursor: true } }, r)
        );
        assert.strictEqual(autoJoinRes.success, true, 'Online Fleet host room must auto-restore on join-room');
        await new Promise((r) => setTimeout(r, 40));
        assert.strictEqual(autoViewerJoined, true, 'Host must receive viewer-connected with hideCursor option');
        hostFleet.disconnect();

        host.disconnect();
        host3.disconnect();
        viewer.disconnect();

        console.log('=== ALL SERVER INTEGRATION TESTS PASSED ===');
    } finally {
        io.close();
        server.close();
    }
}

run().catch((err) => {
    console.error('SERVER TEST FAILED:', err);
    process.exit(1);
});
