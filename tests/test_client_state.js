// Unit tests for Web Client coordinate mapping and host-type mousemove filtering
const assert = require('assert');

function getExactVideoCoordinates(clickX, clickY, videoW, videoH, containerW, containerH) {
    const videoRatio = videoW / videoH;
    const containerRatio = containerW / containerH;
    let actualWidth, actualHeight, offsetX, offsetY;
    if (containerRatio > videoRatio) {
        actualHeight = containerH;
        actualWidth = containerH * videoRatio;
        offsetX = (containerW - actualWidth) / 2;
        offsetY = 0;
    } else {
        actualWidth = containerW;
        actualHeight = containerW / videoRatio;
        offsetX = 0;
        offsetY = (containerH - actualHeight) / 2;
    }
    const xPercent = Math.max(0, Math.min(1, (clickX - offsetX) / actualWidth));
    const yPercent = Math.max(0, Math.min(1, (clickY - offsetY) / actualHeight));
    return { xPercent, yPercent };
}

function shouldSendMouseMove(remoteHostType, isCanvasMouseDown) {
    const isAndroidHost = (remoteHostType || '').toLowerCase().includes('android');
    if (isAndroidHost && !isCanvasMouseDown) return false;
    return true;
}

console.log('=== WEB CLIENT GEOMETRY & INPUT TESTS ===');

// Portrait Android (720x1560) inside 1920x1080 browser container (pillarboxed horizontally)
const c = getExactVideoCoordinates(960, 540, 720, 1560, 1920, 1080);
assert.ok(Math.abs(c.xPercent - 0.5) < 0.001);
assert.ok(Math.abs(c.yPercent - 0.5) < 0.001);

// Left pillarbox clamps cleanly to 0
const leftPillar = getExactVideoCoordinates(100, 540, 720, 1560, 1920, 1080);
assert.strictEqual(leftPillar.xPercent, 0);

// Hover mousemove: blocked on Android when not pressed, ALLOWED on Windows Host
assert.strictEqual(shouldSendMouseMove('Android Host', false), false);
assert.strictEqual(shouldSendMouseMove('Android Host', true), true);
assert.strictEqual(shouldSendMouseMove('Windows Host', false), true);
assert.strictEqual(shouldSendMouseMove('Windows Laptop', false), true);

// Regression guard: drainPendingIceCandidates must be declared before initSocket/handleReceiveOffer
// at DOMContentLoaded scope (not trapped inside initSocket) so handleReceiveOffer can flush queued candidates.
const fs = require('fs');
const path = require('path');
const appSrc = fs.readFileSync(path.join(__dirname, '..', 'client', 'app.js'), 'utf8');
const drainIdx = appSrc.indexOf('async function drainPendingIceCandidates');
const initIdx = appSrc.indexOf('async function initSocket');
assert.ok(drainIdx > 0 && initIdx > 0 && drainIdx < initIdx, 'drainPendingIceCandidates must be in outer scope before initSocket');

console.log('=== ALL WEB CLIENT TESTS PASSED ===');
