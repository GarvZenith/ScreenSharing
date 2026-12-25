const assert = require('assert');
const http = require('http');
const { io } = require('../host-app/node_modules/socket.io-client');

process.env.RELAY_ONLY = '1';
const { server, startServer } = require('../server/server');

function httpGet(url) {
    return new Promise((resolve, reject) => {
        http.get(url, (res) => {
            let body = '';
            res.on('data', (c) => body += c);
            res.on('end', () => resolve({ status: res.statusCode, body }));
        }).on('error', reject);
    });
}

function connectClient(baseUrl) {
    return new Promise((resolve, reject) => {
        const s = io(baseUrl, { transports: ['polling', 'websocket'], reconnection: false });
        s.on('connect', () => resolve(s));
        s.on('connect_error', reject);
    });
}

function emitAck(sock, event, payload) {
    return new Promise((resolve) => sock.emit(event, payload, resolve));
}

async function run() {
    console.log('=== FLEET MESH INTEGRATION TEST ===');
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const port = server.address().port;
    const baseUrl = `http://127.0.0.1:${port}`;

    // 1. Verify /health and /api/version endpoints
    const health = await httpGet(`${baseUrl}/health`);
    assert.strictEqual(health.status, 200);
    assert.strictEqual(JSON.parse(health.body).ok, true);

    const ver = await httpGet(`${baseUrl}/api/version`);
    assert.strictEqual(ver.status, 200);
    const verJson = JSON.parse(ver.body);
    assert.ok(verJson.agent && verJson.agent.downloadUrl.endsWith('/download/streamlink-agent.apk'));

    // 2. Register all 4 device roles on FLEET-ALPHA + 1 isolated device on FLEET-BETA
    const winMain = await connectClient(baseUrl);
    const andMain = await connectClient(baseUrl);
    const andAgent = await connectClient(baseUrl);
    const winSvc = await connectClient(baseUrl);
    const otherFleet = await connectClient(baseUrl);

    const r1 = await emitAck(winMain, 'fleet-register', {
        fleetKey: 'fleet-alpha', deviceId: '100001', deviceName: 'Laptop-Main', platform: 'windows', role: 'main'
    });
    assert.strictEqual(r1.success, true);
    assert.strictEqual(r1.fleetKey, 'FLEET-ALPHA');

    await emitAck(andMain, 'fleet-register', {
        fleetKey: 'FLEET-ALPHA', deviceId: '200002', deviceName: 'Phone-Main', platform: 'android', role: 'main'
    });
    await emitAck(andAgent, 'fleet-register', {
        fleetKey: 'FLEET-ALPHA', deviceId: '300003', deviceName: 'DeadScreen-Phone', platform: 'android', role: 'agent', capabilities: ['host', 'accessibility']
    });
    const r4 = await emitAck(winSvc, 'fleet-register', {
        fleetKey: 'FLEET-ALPHA', deviceId: '400004', deviceName: 'Laptop-2-BgService', platform: 'windows', role: 'service', capabilities: ['host', 'os-input']
    });
    assert.strictEqual(r4.devices.length, 4);

    // Isolate FLEET-BETA
    const rBeta = await emitAck(otherFleet, 'fleet-register', {
        fleetKey: 'FLEET-BETA', deviceId: '999999', deviceName: 'Stranger-PC', platform: 'windows', role: 'main'
    });
    assert.strictEqual(rBeta.devices.length, 1);

    // 3. On-demand share request: Phone Main requests Laptop-2 Background Service -> Service spins up room
    const startSharePromise = new Promise((resolve) => winSvc.once('fleet-start-share', resolve));
    const readyPromise = new Promise((resolve) => andMain.once('fleet-room-ready', resolve));

    const reqRes = await emitAck(andMain, 'fleet-request-share', {
        fleetKey: 'FLEET-ALPHA',
        targetDeviceId: '400004',
        requesterName: 'Phone-Main',
        quality: '720p'
    });
    assert.strictEqual(reqRes.success, true);
    assert.strictEqual(reqRes.roomId, '400004');
    assert.strictEqual(reqRes.alreadySharing, false);

    const startPayload = await startSharePromise;
    assert.strictEqual(startPayload.roomId, '400004');

    const createRes = await emitAck(winSvc, 'create-room', {
        deviceType: 'Windows Service',
        deviceName: 'Laptop-2-BgService',
        roomId: '400004'
    });
    assert.strictEqual(createRes.success, true);

    const readyEvt = await readyPromise;
    assert.strictEqual(readyEvt.roomId, '400004');
    assert.strictEqual(readyEvt.deviceId, '400004');

    const joinRes = await emitAck(andMain, 'join-room', { roomId: '400004', deviceType: 'Android Main' });
    assert.strictEqual(joinRes.success, true);

    // 4. Agent offline updates fleet status to online:false without deleting device record
    const offlineBroadcast = new Promise((resolve) => {
        const onDevices = (d) => {
            const dev = d.devices.find((x) => x.deviceId === '300003');
            if (dev && !dev.online) {
                winMain.off('fleet-devices', onDevices);
                resolve(dev);
            }
        };
        winMain.on('fleet-devices', onDevices);
    });
    andAgent.disconnect();
    const deadRec = await offlineBroadcast;
    assert.strictEqual(deadRec.online, false);

    winMain.disconnect();
    andMain.disconnect();
    winSvc.disconnect();
    otherFleet.disconnect();
    server.close();
    console.log('=== ALL FLEET MESH INTEGRATION TESTS PASSED ===');
    process.exit(0);
}

run().catch((err) => {
    console.error('TEST FAILED:', err);
    try { server.close(); } catch (_) {}
    process.exit(1);
});
