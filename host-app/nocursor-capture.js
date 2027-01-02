const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

function resolveGrabBinary(baseDir) {
    const candidates = [
        path.join(process.resourcesPath || '', 'bin', 'nocursor-grab.exe'),
        path.join(baseDir, 'bin', 'nocursor-grab.exe'),
        path.join(baseDir, '..', 'host-app', 'bin', 'nocursor-grab.exe')
    ];
    return candidates.find((p) => p && fs.existsSync(p)) || null;
}

/**
 * Creates a WebRTC-ready MediaStreamTrack that captures the specified desktop display
 * WITHOUT rendering the mouse cursor in the video stream (real cursor remains visible
 * on the physical laptop monitor).
 */
function startNoCursorCapture({ baseDir, bounds, fps = 30, onError }) {
    const binPath = resolveGrabBinary(baseDir);
    if (!binPath) {
        throw new Error('nocursor-grab.exe binary not found');
    }
    const sx = Math.round((bounds && bounds.x) || 0);
    const sy = Math.round((bounds && bounds.y) || 0);
    const rawW = Math.round((bounds && bounds.width) || 1920);
    const rawH = Math.round((bounds && bounds.height) || 1080);
    const w = Math.max(64, rawW & ~1);
    const h = Math.max(64, rawH & ~1);
    const targetFps = Math.max(10, Math.min(60, Math.round(fps || 30)));

    const generator = new MediaStreamTrackGenerator({ kind: 'video' });
    generator.contentHint = 'detail';
    const writer = generator.writable.getWriter();

    const proc = spawn(binPath, [String(sx), String(sy), String(w), String(h), String(targetFps)], {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe']
    });

    const frameBytes = w * h * 4;
    let pending = Buffer.alloc(0);
    let writing = false;
    let stopped = false;
    let timestampUs = 0;
    const stepUs = Math.round(1_000_000 / targetFps);

    proc.stdout.on('data', async (chunk) => {
        if (stopped) return;
        pending = pending.length === 0 ? chunk : Buffer.concat([pending, chunk]);
        while (pending.length >= frameBytes && !stopped) {
            const frameSlice = pending.subarray(0, frameBytes);
            pending = pending.subarray(frameBytes);
            // Drop stale intermediate frame if encoder/writer is busy to keep near-zero latency
            if (writing) continue;
            writing = true;
            let vf = null;
            try {
                vf = new VideoFrame(frameSlice, {
                    format: 'BGRX',
                    codedWidth: w,
                    codedHeight: h,
                    timestamp: timestampUs
                });
                timestampUs += stepUs;
                await writer.write(vf);
            } catch (e) {
                if (!stopped && onError) onError(e);
            } finally {
                if (vf) { try { vf.close(); } catch (_) {} }
                writing = false;
            }
        }
    });

    proc.stderr.on('data', (d) => {
        if (!stopped && onError) onError(new Error(d.toString()));
    });

    const stop = () => {
        if (stopped) return;
        stopped = true;
        pending = Buffer.alloc(0);
        try { proc.stdin.end(); } catch (_) {}
        try { proc.kill(); } catch (_) {}
        try { writer.close().catch(() => {}); } catch (_) {}
        try { generator.stop(); } catch (_) {}
    };

    proc.on('exit', () => {
        if (!stopped) stop();
    });

    return { track: generator, stop, width: w, height: h };
}

/**
 * Adds WebRTC bandwidth hints to video & Opus audio SDP so screen text stays crisp
 * and desktop stereo audio plays loud and clear instead of low-bitrate mono voice.
 */
function tuneSdpForScreenShare(sdp, minKbps = 2500, startKbps = 5000, maxKbps = 12000) {
    if (!sdp || typeof sdp !== 'string') return sdp;
    const lines = sdp.split(/\r\n/);
    let mediaKind = '';
    const out = [];
    for (let i = 0; i < lines.length; i++) {
        let line = lines[i];
        if (line.startsWith('m=')) {
            mediaKind = line.startsWith('m=video') ? 'video' : (line.startsWith('m=audio') ? 'audio' : '');
        }
        if (mediaKind === 'video' && line.startsWith('a=fmtp:')) {
            if (!line.includes('x-google-min-bitrate')) line += `;x-google-min-bitrate=${minKbps}`;
            if (!line.includes('x-google-start-bitrate')) line += `;x-google-start-bitrate=${startKbps}`;
            if (!line.includes('x-google-max-bitrate')) line += `;x-google-max-bitrate=${maxKbps}`;
        } else if (mediaKind === 'audio' && line.startsWith('a=fmtp:')) {
            if (!line.includes('stereo=')) line += ';stereo=1';
            if (!line.includes('sprop-stereo=')) line += ';sprop-stereo=1';
            if (!line.includes('maxaveragebitrate=')) line += ';maxaveragebitrate=128000';
        }
        out.push(line);
    }
    return out.join('\r\n');
}

module.exports = { startNoCursorCapture, tuneSdpForScreenShare, resolveGrabBinary };
