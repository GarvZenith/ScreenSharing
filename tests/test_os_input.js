const assert = require('assert');
const path = require('path');
const osInput = require('../host-app/os-input');
const { tuneSdpForScreenShare, resolveGrabBinary } = require('../host-app/nocursor-capture');
const { OSInputController, mapCoordsToBounds, clampRelativeDelta, buildSendKeys, buildPowerArgs } = osInput;

console.log('=== HOST OS-INPUT UNIT TEST SUITE ===');

// 1. Multi-display coordinate mapping
const boundsPrimary = { x: 0, y: 0, width: 1920, height: 1080 };
assert.deepStrictEqual(mapCoordsToBounds(0, 0, boundsPrimary), { x: 0, y: 0 });
assert.deepStrictEqual(mapCoordsToBounds(1, 1, boundsPrimary), { x: 1919, y: 1079 });
assert.deepStrictEqual(mapCoordsToBounds(0.5, 0.5, boundsPrimary), { x: 960, y: 540 });

// Clamp out-of-range coordinates safely
assert.deepStrictEqual(mapCoordsToBounds(-0.4, 1.5, boundsPrimary), { x: 0, y: 1079 });

// Secondary monitor offset
const boundsSecondary = { x: 1920, y: 100, width: 2560, height: 1440 };
assert.deepStrictEqual(mapCoordsToBounds(0, 0, boundsSecondary), { x: 1920, y: 100 });
assert.deepStrictEqual(mapCoordsToBounds(0.5, 0.5, boundsSecondary), { x: 3200, y: 820 });

// 2. Relative delta clamping
assert.strictEqual(clampRelativeDelta(25.6), 26);
assert.strictEqual(clampRelativeDelta(1200), 500);
assert.strictEqual(clampRelativeDelta(-1200), -500);
assert.strictEqual(clampRelativeDelta('not-a-number'), 0);

// 3. SendKeys formatting
assert.strictEqual(buildSendKeys({ key: 'Enter' }), '{ENTER}');
assert.strictEqual(buildSendKeys({ key: 'c', ctrlKey: true }), '^c');
assert.strictEqual(buildSendKeys({ key: '+', shiftKey: true }), '{+}');
assert.strictEqual(buildSendKeys({ key: 'Control' }), null);

// 4. Pipe serialization verification via subclassed mock writer
const writes = [];
const ctrl = new OSInputController({ noSpawn: true });
ctrl._write = (line) => writes.push(line);

ctrl.setDisplayBounds({ x: 1920, y: 0, width: 1920, height: 1080 });
ctrl.handleEvent({ type: 'mousemove_rel', dx: 15, dy: -8, raw: true });
ctrl.handleEvent({ type: 'text', text: 'Hello!@# 123\n' });
ctrl.handleEvent({ type: 'key_combo', codes: ['ControlLeft', 'AltLeft', 'Delete'] });
ctrl.handleEvent({ type: 'dblclick', xPercent: 0.5, yPercent: 0.5 });
ctrl.handleEvent({ type: 'cursor-visibility', visible: false });
ctrl.handleEvent({ type: 'cursor-visibility', visible: true });
ctrl.handleEvent({ type: 'audio-control', action: 'set-volume', volume: 75 });
ctrl.handleEvent({ type: 'audio-control', action: 'step-up', step: 10 });
ctrl.handleEvent({ type: 'audio-control', action: 'toggle-mute' });

// Disable remote control -> events must be blocked
ctrl.setEnabled(false);
ctrl.handleEvent({ type: 'click', xPercent: 0.2, yPercent: 0.2 });

assert.strictEqual(writes[0], 'bounds;1920;0;1920;1080');
assert.strictEqual(writes[1], 'rel;15;-8;1');
assert.strictEqual(writes[2], 'txt;' + Buffer.from('Hello!@# 123\n', 'utf8').toString('base64'));
assert.strictEqual(writes[3], 'kd;162;0'); // ControlLeft
assert.strictEqual(writes[4], 'kd;164;0'); // AltLeft
assert.strictEqual(writes[5], 'kd;46;1');  // Delete (extended)
assert.strictEqual(writes[6], 'ku;46;1');
assert.strictEqual(writes[7], 'ku;164;0');
assert.strictEqual(writes[8], 'ku;162;0');
assert.strictEqual(writes[9], 'dblclick;0.5;0.5;left');
assert.strictEqual(writes[10], 'showcursor');
assert.strictEqual(writes[11], 'showcursor');
assert.strictEqual(writes[12], 'volset;75');
assert.strictEqual(writes[13], 'volstep;10');
assert.strictEqual(writes[14], 'volmute;toggle');
assert.strictEqual(writes.length, 15, 'Disabled controller must ignore incoming click');

// 4b. Remote power argument builder & cursor position request
assert.deepStrictEqual(buildPowerArgs('shutdown', 5), ['/s', '/f', '/t', '5', '/c', 'Remote shutdown requested from StreamLink Pro']);
assert.deepStrictEqual(buildPowerArgs('restart', 10), ['/r', '/f', '/t', '10', '/c', 'Remote restart requested from StreamLink Pro']);
assert.deepStrictEqual(buildPowerArgs('abort'), ['/a']);
assert.strictEqual(buildPowerArgs('format-c'), null);
ctrl.setEnabled(true);
ctrl.handleEvent({ type: 'request-cursor-pos' });
assert.strictEqual(writes[15], 'getpos');

// 4c. Win/Meta shortcut + release-modifiers
ctrl.handleEvent({ type: 'keydown', code: 'KeyD', metaKey: true, autoRelease: true });
assert.strictEqual(writes[16], 'kd;91;1'); // MetaLeft (extended)
assert.strictEqual(writes[17], 'kd;68;0'); // KeyD
assert.strictEqual(writes[18], 'ku;68;0');
assert.strictEqual(writes[19], 'ku;91;1');
const beforeRel = writes.length;
ctrl.handleEvent({ type: 'release-modifiers' });
assert.strictEqual(writes.length - beforeRel, 8, 'release-modifiers must emit keyup for all 8 modifier keys');

// 5. Cursor-free capture binary & SDP clarity tuning
const grabBin = resolveGrabBinary(path.join(__dirname, '../host-app'));
assert.ok(grabBin && grabBin.endsWith('nocursor-grab.exe'), 'nocursor-grab.exe must exist');
const tuned = tuneSdpForScreenShare('v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=fmtp:96 level-asymmetry-allowed=1\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=fmtp:111 minptime=10\r\n');
assert.ok(tuned.includes('level-asymmetry-allowed=1;x-google-min-bitrate=1500;x-google-start-bitrate=4000;x-google-max-bitrate=8000'));
assert.ok(!tuned.includes('minptime=10;x-google-min-bitrate'), 'Audio fmtp must not get video bitrate overrides');

console.log('=== ALL HOST OS-INPUT UNIT TESTS PASSED ===');
if (osInput.ps) osInput.ps.kill();
