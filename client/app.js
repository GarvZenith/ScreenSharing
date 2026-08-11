/* ==========================================================================
   STREAMLINK PRO - WEBRTC ENGINE & REMOTE CONTROL APPLICATION LOGIC
   ========================================================================== */

document.addEventListener('DOMContentLoaded', () => {
    // DOM Elements
    const globalStatusPill = document.getElementById('globalStatusPill');
    const statusDot = document.getElementById('statusDot');
    const statusText = document.getElementById('statusText');

    const dashboardView = document.getElementById('dashboardView');
    const streamView = document.getElementById('streamView');

    // Host UI Elements
    const deviceNameInput = document.getElementById('deviceName');
    const enableAudioCheck = document.getElementById('enableAudio');
    const startHostBtn = document.getElementById('startHostBtn');
    const hostActivePanel = document.getElementById('hostActivePanel');
    const generatedRoomCode = document.getElementById('generatedRoomCode');
    const copyCodeBtn = document.getElementById('copyCodeBtn');
    const reshareHostBtn = document.getElementById('reshareHostBtn');
    const stopHostBtn = document.getElementById('stopHostBtn');


    // Viewer UI Elements
    const roomCodeInput = document.getElementById('roomCodeInput');
    const connectViewerBtn = document.getElementById('connectViewerBtn');
    const errorMessage = document.getElementById('errorMessage');
    const qualityPills = document.querySelectorAll('.pill-btn');

    // Stream & Canvas Elements
    const streamContainer = document.getElementById('streamContainer');
    const remoteVideo = document.getElementById('remoteVideo');
    const interactionCanvas = document.getElementById('interactionCanvas');
    const remoteCursor = document.getElementById('remoteCursor');
    const remoteCursorLabel = document.getElementById('remoteCursorLabel');
    const streamStatsText = document.getElementById('streamStatsText');

    // Stream Toolbar Buttons
    const toggleAudioBtn = document.getElementById('toggleAudioBtn');
    const toggleFullscreenBtn = document.getElementById('toggleFullscreenBtn');
    const toggleTouchModeBtn = document.getElementById('toggleTouchModeBtn');
    const sendKeyComboBtn = document.getElementById('sendKeyComboBtn');
    const disconnectStreamBtn = document.getElementById('disconnectStreamBtn');

    // Application State Variables
    let socket = null;
    let peerConnection = null;
    let dataChannel = null;
    let localStream = null;
    let isHost = false;
    let currentRoomId = null;
    let activeTargetId = null;
    let selectedQuality = '1080p';
    let isTouchMode = false;
    let keepAliveInterval = null;
    let reconnectTimer = null;
    let fileChannel = null;
    let incomingFile = null;

    // ICE servers: server (/api/turn) se metered TURN load hote hain (reliable relay).
    // Fallback: STUN + public TURN.
    let iceServers = [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' },
        { urls: 'turn:openrelay.metered.ca:80', username: 'openrelayproject', credential: 'openrelayproject' },
        { urls: 'turn:openrelay.metered.ca:443', username: 'openrelayproject', credential: 'openrelayproject' }
    ];
    async function loadIceServers() {
        try {
            const res = await fetch('/api/turn');
            const arr = await res.json();
            if (Array.isArray(arr) && arr.length) iceServers = arr;
        } catch (e) {}
    }

    // Initialize Socket.io Connection
    function initSocket() {
        updateStatus('Connecting...', 'connecting');

        socket = io({
            transports: ['websocket', 'polling'],
            reconnection: true,
            reconnectionAttempts: Infinity,
            reconnectionDelay: 1000
        });

        if (socket.connected) {
            updateStatus('Connected to Server', 'connected');
            startKeepAlive();
        }

        socket.on('connect', () => {
            updateStatus('Connected to Server', 'connected');
            startKeepAlive();
        });

        socket.on('disconnect', () => {
            updateStatus('Disconnected from Server', 'disconnected');
            stopKeepAlive();
        });


        // WebRTC Signaling Handlers
        socket.on('signal-offer', async ({ senderId, offer }) => {
            console.log('[WebRTC] Received Offer from', senderId);
            activeTargetId = senderId;
            await handleReceiveOffer(offer, senderId);
        });

        socket.on('signal-answer', async ({ senderId, answer }) => {
            console.log('[WebRTC] Received Answer from', senderId);
            if (peerConnection) {
                await peerConnection.setRemoteDescription(new RTCSessionDescription(answer));
            }
        });

        socket.on('signal-ice', async ({ senderId, candidate }) => {
            if (peerConnection && candidate) {
                try {
                    await peerConnection.addIceCandidate(new RTCIceCandidate(candidate));
                } catch (e) {
                    console.error('[WebRTC] Error adding ICE candidate:', e);
                }
            }
        });

        socket.on('viewer-connected', async ({ viewerId, deviceType }) => {
            console.log(`[Host] Remote Controller ${viewerId} (${deviceType}) connected.`);
            activeTargetId = viewerId;
            createPeerConnection(viewerId);
            
            // Add local screen stream tracks to WebRTC
            if (localStream) {
                localStream.getTracks().forEach(track => {
                    peerConnection.addTrack(track, localStream);
                });
            }

            // Create DataChannel for Remote Control Input
            dataChannel = peerConnection.createDataChannel('remote-input', { ordered: true });
            setupDataChannelListeners(dataChannel);

            // Create WebRTC Offer
            const offer = await peerConnection.createOffer();
            await peerConnection.setLocalDescription(offer);

            socket.emit('signal-offer', {
                targetId: viewerId,
                offer
            });
        });

        socket.on('host-disconnected', () => {
            showError('Host device has ended the screen sharing session.');
            resetToDashboard();
        });

        socket.on('stream-paused', () => {
            updateStatus('Host Paused Screen Sharing (Waiting for re-share...)', 'connecting');
        });

        socket.on('stream-resumed', () => {
            updateStatus('P2P WebRTC Connected', 'connected');
        });

        socket.on('viewer-disconnected', ({ viewerId }) => {
            console.log(`[Host] Remote controller ${viewerId} disconnected.`);
        });


        socket.on('remote-input-event', ({ senderId, eventData }) => {
            handleRemoteInputReceived(eventData);
        });
    }

    // Keep-alive Heartbeat to prevent session disconnections
    function startKeepAlive() {
        if (keepAliveInterval) clearInterval(keepAliveInterval);
        keepAliveInterval = setInterval(() => {
            if (socket && socket.connected) {
                socket.emit('keep-alive-ping');
            }
        }, 15000);
    }

    function stopKeepAlive() {
        if (keepAliveInterval) clearInterval(keepAliveInterval);
    }

    function updateStatus(text, stateClass) {
        statusText.textContent = text;
        statusDot.className = `status-dot ${stateClass}`;
    }

    function showError(msg) {
        errorMessage.textContent = msg;
        errorMessage.classList.remove('hidden');
        setTimeout(() => {
            errorMessage.classList.add('hidden');
        }, 6000);
    }

    // Quality Pill Selection
    qualityPills.forEach(pill => {
        pill.addEventListener('click', () => {
            qualityPills.forEach(p => p.classList.remove('active'));
            pill.classList.add('active');
            selectedQuality = pill.dataset.quality;
        });
    });

    // =========================================================================
    // HOST MODE: SHARE SCREEN & START ROOM
    // =========================================================================
    startHostBtn.addEventListener('click', async () => {
        try {
            const audioEnabled = enableAudioCheck.checked;
            startHostBtn.textContent = 'Select Screen to Share...';

            // Capture Screen (Laptop Desktop or Android Screen)
            try {
                localStream = await navigator.mediaDevices.getDisplayMedia({
                    video: { frameRate: { ideal: 60, max: 60 } },
                    audio: audioEnabled
                });
            } catch (mediaErr) {
                // Retry without audio if system audio capture failed
                localStream = await navigator.mediaDevices.getDisplayMedia({
                    video: { frameRate: { ideal: 60, max: 60 } }
                });
            }

            isHost = true;
            const deviceName = deviceNameInput.value.trim() || 'My Laptop / Device';

            // Create Room on Signaling Server
            socket.emit('create-room', { deviceType: getDeviceOS(), deviceName }, (response) => {
                startHostBtn.textContent = 'Start Hosting Screen';
                if (response.success) {
                    currentRoomId = response.roomId;
                    generatedRoomCode.textContent = currentRoomId;

                    startHostBtn.classList.add('hidden');
                    hostActivePanel.classList.remove('hidden');

                    updateStatus(`Hosting Room ${currentRoomId}`, 'connected');

                    // Handle user stopping screen share via browser floating bar
                    attachStreamEndListener(localStream);
                }
            });

        } catch (err) {
            console.error('Error starting screen capture:', err);
            startHostBtn.textContent = 'Start Hosting Screen';
            showError('Screen sharing selection was cancelled. Please select a screen and click Share.');
        }

    });

    function attachStreamEndListener(stream) {
        if (!stream || !stream.getVideoTracks()[0]) return;
        stream.getVideoTracks()[0].onended = () => {
            console.log('[Host] Screen sharing stream ended/paused by browser.');
            reshareHostBtn.classList.remove('hidden');
            updateStatus(`Screen Paused (Room ${currentRoomId})`, 'connecting');
            if (socket && currentRoomId) {
                socket.emit('stream-paused', { roomId: currentRoomId });
            }
        };
    }

    // Re-share Screen Button Handler (Change window or resume without losing PIN)
    reshareHostBtn.addEventListener('click', async () => {
        try {
            const audioEnabled = enableAudioCheck.checked;
            let newStream;
            try {
                newStream = await navigator.mediaDevices.getDisplayMedia({
                    video: { frameRate: { ideal: 60, max: 60 } },
                    audio: audioEnabled
                });
            } catch (mediaErr) {
                newStream = await navigator.mediaDevices.getDisplayMedia({
                    video: { frameRate: { ideal: 60, max: 60 } }
                });
            }

            localStream = newStream;

            // Dynamically replace video track in existing WebRTC Peer Connection
            if (peerConnection) {
                const videoSender = peerConnection.getSenders().find(s => s.track && s.track.kind === 'video');
                if (videoSender) {
                    await videoSender.replaceTrack(newStream.getVideoTracks()[0]);
                }
            }

            reshareHostBtn.classList.add('hidden');
            updateStatus(`Hosting Room ${currentRoomId}`, 'connected');
            if (socket && currentRoomId) {
                socket.emit('stream-resumed', { roomId: currentRoomId });
            }

            attachStreamEndListener(localStream);
        } catch (err) {
            console.error('Error re-sharing screen:', err);
        }
    });

    stopHostBtn.addEventListener('click', () => {
        stopHostSession();
    });


    function stopHostSession() {
        if (localStream) {
            localStream.getTracks().forEach(track => track.stop());
            localStream = null;
        }
        if (peerConnection) {
            peerConnection.close();
            peerConnection = null;
        }
        startHostBtn.classList.remove('hidden');
        hostActivePanel.classList.add('hidden');
        resetToDashboard();
    }

    // Copy Code Button
    copyCodeBtn.addEventListener('click', () => {
        navigator.clipboard.writeText(generatedRoomCode.textContent);
        copyCodeBtn.textContent = 'Copied!';
        setTimeout(() => {
            copyCodeBtn.innerHTML = `
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
                    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
                </svg> Copy Code`;
        }, 2000);
    });

    // =========================================================================
    // VIEWER MODE: CONNECT TO REMOTE ROOM
    // =========================================================================
    function connectToRoom(code, attempt = 0) {
        code = (code || '').trim();
        if (!/^\d{6}$/.test(code)) {
            showError('Please enter a valid 6-digit Room Code.');
            return;
        }

        isHost = false;
        connectViewerBtn.disabled = true;
        connectViewerBtn.textContent = attempt > 0 ? 'Retrying...' : 'Connecting...';

        socket.emit('join-room', { roomId: code, deviceType: getDeviceOS() }, (response) => {
            if (response && response.success) {
                connectViewerBtn.disabled = false;
                connectViewerBtn.textContent = 'Connect & Remote Access';
                currentRoomId = response.roomId;
                saveDevice(response.roomId, response.hostDeviceName || 'Device');
                dashboardView.classList.add('hidden');
                streamView.classList.remove('hidden');
                updateStatus(`Connected to Remote Screen (${currentRoomId})`, 'connected');
                return;
            }
            // Server abhi jaag raha ho / host re-register kar raha ho -> thoda retry
            if (attempt < 3) {
                setTimeout(() => connectToRoom(code, attempt + 1), 2500);
                return;
            }
            connectViewerBtn.disabled = false;
            connectViewerBtn.textContent = 'Connect & Remote Access';
            showError((response && response.error) || 'Failed to join room.');
        });
    }

    connectViewerBtn.addEventListener('click', () => connectToRoom(roomCodeInput.value));

    // --- Saved devices (permanent IDs) -> 1-click reconnect ---
    function loadSavedDevices() {
        try { return JSON.parse(localStorage.getItem('streamlink_devices') || '[]'); } catch (e) { return []; }
    }
    function saveDevice(id, name) {
        let list = loadSavedDevices().filter((d) => d.id !== id);
        list.unshift({ id, name: name || 'Device', ts: Date.now() });
        list = list.slice(0, 6);
        try { localStorage.setItem('streamlink_devices', JSON.stringify(list)); } catch (e) {}
        renderSavedDevices();
    }
    function renderSavedDevices() {
        const wrap = document.getElementById('savedDevices');
        if (!wrap) return;
        const list = loadSavedDevices();
        if (!list.length) { wrap.innerHTML = ''; return; }
        wrap.innerHTML = '<div class="saved-title">Saved devices — 1-click reconnect</div>';
        list.forEach((d) => {
            const chip = document.createElement('button');
            chip.className = 'saved-chip';
            chip.type = 'button';
            const nameSpan = document.createElement('span');
            nameSpan.textContent = d.name;
            const idSmall = document.createElement('small');
            idSmall.textContent = d.id;
            chip.appendChild(nameSpan);
            chip.appendChild(idSmall);
            chip.addEventListener('click', () => { roomCodeInput.value = d.id; connectToRoom(d.id); });
            wrap.appendChild(chip);
        });
    }
    renderSavedDevices();

    // =========================================================================
    // WEBRTC PEER CONNECTION PIPELINE
    // =========================================================================
    function createPeerConnection(targetId) {
        peerConnection = new RTCPeerConnection({ iceServers });

        peerConnection.onicecandidate = (event) => {
            if (event.candidate) {
                socket.emit('signal-ice', {
                    targetId,
                    candidate: event.candidate
                });
            }
        };

        peerConnection.onconnectionstatechange = () => {
            const state = peerConnection.connectionState;
            console.log('[WebRTC State]', state);
            if (state === 'connected') {
                updateStatus('P2P WebRTC Connected', 'connected');
                if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
            } else if (state === 'failed') {
                updateStatus('Connection Reconnecting...', 'connecting');
                scheduleReconnect(2000);
            } else if (state === 'disconnected') {
                // 'disconnected' aksar khud recover ho jata hai -> zyada time do.
                // Turant rejoin mat karo warna reconnect loop banta hai (video black).
                updateStatus('Network unstable…', 'connecting');
                scheduleReconnect(9000);
            }
        };

        peerConnection.ontrack = (event) => {
            console.log('[WebRTC] Remote track received:', event.track.kind);
            // Low-latency playback: jitter/playout buffer ~0 -> video turant dikhe
            try {
                if (event.receiver) {
                    event.receiver.playoutDelayHint = 0;
                    if ('jitterBufferTarget' in event.receiver) event.receiver.jitterBufferTarget = 0;
                }
            } catch (e) {}
            if (remoteVideo.srcObject !== event.streams[0]) {
                remoteVideo.srcObject = event.streams[0];
                // Video hamesha chale isliye MUTED autoplay (browser rule: bina click ke
                // sound wala video block ho jata hai). Audio sunne ke liye speaker button
                // ek baar dabao -> wo click gesture se unmute + play kar dega.
                remoteVideo.muted = true;
                remoteVideo.volume = 1;
                remoteVideo.play().catch(() => {});
                if (toggleAudioBtn) toggleAudioBtn.classList.remove('active');
            }
        };

        peerConnection.ondatachannel = (event) => {
            const ch = event.channel;
            if (ch.label === 'file') {
                fileChannel = ch;
                setupFileChannel(ch);
            } else {
                dataChannel = ch;
                setupDataChannelListeners(ch);
            }
        };
    }

    // Agar P2P connection drop ho jaye (network hichki), 2.5s baad room dobara join
    // karke fresh connection banane ki koshish -> freeze na rahe.
    function scheduleReconnect(delay) {
        if (isHost || !currentRoomId || reconnectTimer) return;
        reconnectTimer = setTimeout(() => {
            reconnectTimer = null;
            // Agar tab tak connect ho gaya to kuch mat karo (loop se bacho)
            if (peerConnection && peerConnection.connectionState === 'connected') return;
            if (peerConnection) { try { peerConnection.close(); } catch (e) {} peerConnection = null; }
            if (socket && socket.connected) {
                socket.emit('join-room', { roomId: currentRoomId, deviceType: getDeviceOS() }, () => {});
            }
        }, delay || 3000);
    }

    async function handleReceiveOffer(offer, senderId) {
        createPeerConnection(senderId);
        await peerConnection.setRemoteDescription(new RTCSessionDescription(offer));
        
        const answer = await peerConnection.createAnswer();
        await peerConnection.setLocalDescription(answer);

        socket.emit('signal-answer', {
            targetId: senderId,
            answer
        });
    }

    function setupDataChannelListeners(channel) {
        channel.onopen = () => {
            console.log('[DataChannel] Data channel ready for real-time remote input transmission.');
        };

        channel.onmessage = (event) => {
            try {
                const eventData = JSON.parse(event.data);
                handleRemoteInputReceived(eventData);
            } catch (e) {
                console.error('Error parsing input channel data:', e);
            }
        };
    }

    // =========================================================================
    // REMOTE CONTROL INTERACTION & INPUT TRANSMISSION
    // =========================================================================
    // Listen for viewer mouse & touch actions on interactionCanvas
    
    // Calculate exact video content coordinates taking video aspect ratio into account
    function getExactVideoCoordinates(e) {
        const rect = interactionCanvas.getBoundingClientRect();
        const clickX = e.clientX - rect.left;
        const clickY = e.clientY - rect.top;

        const videoWidth = remoteVideo.videoWidth || 1920;
        const videoHeight = remoteVideo.videoHeight || 1080;
        const containerWidth = rect.width || 1;
        const containerHeight = rect.height || 1;

        const videoRatio = videoWidth / videoHeight;
        const containerRatio = containerWidth / containerHeight;

        let actualWidth, actualHeight, offsetX, offsetY;

        if (containerRatio > videoRatio) {
            actualHeight = containerHeight;
            actualWidth = containerHeight * videoRatio;
            offsetX = (containerWidth - actualWidth) / 2;
            offsetY = 0;
        } else {
            actualWidth = containerWidth;
            actualHeight = containerWidth / videoRatio;
            offsetX = 0;
            offsetY = (containerHeight - actualHeight) / 2;
        }

        const xPercent = Math.max(0, Math.min(1, (clickX - offsetX) / actualWidth));
        const yPercent = Math.max(0, Math.min(1, (clickY - offsetY) / actualHeight));

        return { xPercent, yPercent };
    }

    function sendInputEvent(type, data) {
        const payload = { type, ...data };

        // Prefer the direct P2P data channel (low latency). Only fall back to the
        // cloud socket relay if the channel isn't open yet.
        if (dataChannel && dataChannel.readyState === 'open') {
            try {
                dataChannel.send(JSON.stringify(payload));
                return;
            } catch (e) {}
        }

        if (socket) {
            socket.emit('input-event', { targetId: activeTargetId, eventData: payload });
        }
    }

    // Mouse movement: har animation frame par LATEST position bhejo (throttle-drop
    // nahi). Isse host cursor precise track karta hai aur final position kabhi miss
    // nahi hoti -> overshoot/undershoot kaafi kam.
    // Virtual Canvas Cursor & Touch Ripple Overlay
    const canvasCtx = interactionCanvas ? interactionCanvas.getContext('2d') : null;
    let mouseCanvasX = -100, mouseCanvasY = -100, isMouseInside = false;
    const ripples = [];

    function resizeCanvas() {
        if (!interactionCanvas) return;
        const rect = interactionCanvas.getBoundingClientRect();
        interactionCanvas.width = rect.width;
        interactionCanvas.height = rect.height;
    }
    window.addEventListener('resize', resizeCanvas);
    resizeCanvas();

    function renderCanvasOverlay() {
        if (!canvasCtx || !interactionCanvas) return;
        canvasCtx.clearRect(0, 0, interactionCanvas.width, interactionCanvas.height);

        // Draw Click Ripples
        for (let i = ripples.length - 1; i >= 0; i--) {
            const r = ripples[i];
            r.r += 2.5;
            r.a -= 0.05;
            if (r.a <= 0) { ripples.splice(i, 1); continue; }
            canvasCtx.beginPath();
            canvasCtx.arc(r.x, r.y, r.r, 0, Math.PI * 2);
            canvasCtx.strokeStyle = `rgba(0, 242, 254, ${r.a})`;
            canvasCtx.lineWidth = 3;
            canvasCtx.stroke();
        }

        // Draw Glowing Laser Pointer Dot
        if (isMouseInside && mouseCanvasX >= 0 && mouseCanvasY >= 0) {
            canvasCtx.beginPath();
            canvasCtx.arc(mouseCanvasX, mouseCanvasY, 10, 0, Math.PI * 2);
            canvasCtx.fillStyle = 'rgba(0, 242, 254, 0.3)';
            canvasCtx.fill();
            canvasCtx.strokeStyle = '#00f2fe';
            canvasCtx.lineWidth = 2;
            canvasCtx.stroke();

            canvasCtx.beginPath();
            canvasCtx.arc(mouseCanvasX, mouseCanvasY, 3, 0, Math.PI * 2);
            canvasCtx.fillStyle = '#ffffff';
            canvasCtx.fill();
        }

        requestAnimationFrame(renderCanvasOverlay);
    }
    requestAnimationFrame(renderCanvasOverlay);

    let pendingMove = null;
    let moveScheduled = false;
    function flushMouseMove() {
        moveScheduled = false;
        if (pendingMove) {
            sendInputEvent('mousemove', pendingMove);
            pendingMove = null;
        }
    }
    interactionCanvas.addEventListener('mousemove', (e) => {
        if (isHost) return;
        const rect = interactionCanvas.getBoundingClientRect();
        mouseCanvasX = e.clientX - rect.left;
        mouseCanvasY = e.clientY - rect.top;
        isMouseInside = true;

        pendingMove = getExactVideoCoordinates(e);
        if (!moveScheduled) {
            moveScheduled = true;
            requestAnimationFrame(flushMouseMove);
        }
    });

    interactionCanvas.addEventListener('mouseenter', () => { isMouseInside = true; resizeCanvas(); });
    interactionCanvas.addEventListener('mouseleave', () => { isMouseInside = false; });

    // Send press + release separately so single clicks AND drags work
    interactionCanvas.addEventListener('mousedown', (e) => {
        if (isHost) return;
        const rect = interactionCanvas.getBoundingClientRect();
        ripples.push({ x: e.clientX - rect.left, y: e.clientY - rect.top, r: 4, a: 1.0 });

        const coords = getExactVideoCoordinates(e);
        const button = e.button === 0 ? 'left' : (e.button === 2 ? 'right' : 'middle');
        sendInputEvent('mousedown', { ...coords, button });
    });

    interactionCanvas.addEventListener('mouseup', (e) => {
        if (isHost) return;
        const coords = getExactVideoCoordinates(e);
        const button = e.button === 0 ? 'left' : (e.button === 2 ? 'right' : 'middle');
        sendInputEvent('mouseup', { ...coords, button });
    });

    interactionCanvas.addEventListener('contextmenu', (e) => {
        e.preventDefault(); // Prevent default browser context menu
    });


    interactionCanvas.addEventListener('contextmenu', (e) => {
        e.preventDefault(); // Prevent default browser context menu
    });


    interactionCanvas.addEventListener('wheel', (e) => {
        if (isHost) return;
        sendInputEvent('scroll', { deltaX: e.deltaX, deltaY: e.deltaY });
    });

    // Touch Event Handling for Android Controllers
    interactionCanvas.addEventListener('touchstart', (e) => {
        if (isHost || !isTouchMode) return;
        e.preventDefault();
        const touch = e.touches[0];
        const rect = interactionCanvas.getBoundingClientRect();
        const xPercent = (touch.clientX - rect.left) / rect.width;
        const yPercent = (touch.clientY - rect.top) / rect.height;

        sendInputEvent('touchstart', { xPercent, yPercent });
    });

    interactionCanvas.addEventListener('touchmove', (e) => {
        if (isHost || !isTouchMode) return;
        e.preventDefault();
        const touch = e.touches[0];
        const rect = interactionCanvas.getBoundingClientRect();
        const xPercent = (touch.clientX - rect.left) / rect.width;
        const yPercent = (touch.clientY - rect.top) / rect.height;

        sendInputEvent('touchmove', { xPercent, yPercent });
    });

    interactionCanvas.addEventListener('touchend', (e) => {
        if (isHost || !isTouchMode) return;
        sendInputEvent('touchend', {});
    });

    // Keyboard: sirf FULLSCREEN me host ko bhejo. Fullscreen ke bahar keyboard local
    // laptop ko control karega. Fullscreen me Keyboard Lock ki wajah se Alt+Tab, Win
    // jaise system shortcuts bhi capture hoke host par jaayenge.
    window.addEventListener('keydown', (e) => {
        if (isHost || !document.fullscreenElement) return;
        e.preventDefault();
        sendInputEvent('keydown', { key: e.key, code: e.code, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey });
    });

    window.addEventListener('keyup', (e) => {
        if (isHost || !document.fullscreenElement) return;
        e.preventDefault();
        sendInputEvent('keyup', { key: e.key, code: e.code });
    });

    // Fullscreen me system keys (Alt+Tab, Win, etc.) ko browser ke andar lock karo.
    // Robust: focus pakad ke rakho, aur focus wapas aane / stream pe click karne par
    // dobara lock karo -> keyboard beech me "band" na ho.
    async function ensureKeyboardCapture() {
        if (!document.fullscreenElement) return;
        try { streamContainer.focus(); } catch (e) {}
        try {
            if (navigator.keyboard && navigator.keyboard.lock) await navigator.keyboard.lock();
        } catch (e) {}
    }
    function releaseKeyboardCapture() {
        try {
            if (navigator.keyboard && navigator.keyboard.unlock) navigator.keyboard.unlock();
        } catch (e) {}
    }
    document.addEventListener('fullscreenchange', () => {
        if (document.fullscreenElement) ensureKeyboardCapture();
        else releaseKeyboardCapture();
    });
    window.addEventListener('focus', ensureKeyboardCapture);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) ensureKeyboardCapture(); });
    if (interactionCanvas) interactionCanvas.addEventListener('pointerdown', ensureKeyboardCapture);

    // Handle Received Remote Input on Host Device
    function handleRemoteInputReceived(eventData) {
        if (!isHost) return;

        // Render remote cursor pointer visual feedback on Host screen
        if (eventData.xPercent !== undefined && eventData.yPercent !== undefined) {
            remoteCursor.classList.remove('hidden');
            const posX = eventData.xPercent * window.innerWidth;
            const posY = eventData.yPercent * window.innerHeight;
            remoteCursor.style.transform = `translate(${posX}px, ${posY}px)`;
        }

        console.log(`[Host Input Action] ${eventData.type}:`, eventData);
    }

    // =========================================================================
    // TOOLBAR CONTROL HANDLERS
    // =========================================================================
    // Viewer ke apne audio controls (host se independent):
    //  - Speaker button = viewer-side mute/unmute
    //  - Volume slider  = viewer-side volume (host ke volume ko affect nahi karta)
    const volSlider = document.getElementById('volSlider');
    const volValue = document.getElementById('volValue');
    function applyViewerVolume() {
        if (!remoteVideo) return;
        const pct = volSlider ? parseInt(volSlider.value, 10) : 100;
        remoteVideo.volume = pct / 100;
        if (volValue) volValue.textContent = String(pct);
    }
    toggleAudioBtn.addEventListener('click', () => {
        if (!remoteVideo) return;
        remoteVideo.muted = !remoteVideo.muted;
        toggleAudioBtn.classList.toggle('active', !remoteVideo.muted);
        if (!remoteVideo.muted) {
            applyViewerVolume();
            remoteVideo.play().catch(() => {}); // click gesture -> audio pakka chale
        }
    });
    if (volSlider) {
        volSlider.addEventListener('input', () => {
            applyViewerVolume();
            if (remoteVideo && parseInt(volSlider.value, 10) > 0 && remoteVideo.muted) {
                remoteVideo.muted = false;
                toggleAudioBtn.classList.add('active');
                remoteVideo.play().catch(() => {});
            }
        });
    }

    toggleFullscreenBtn.addEventListener('click', () => {
        if (!document.fullscreenElement) {
            streamContainer.requestFullscreen().catch(err => console.error(err));
        } else {
            document.exitFullscreen();
        }
    });

    toggleTouchModeBtn.addEventListener('click', () => {
        isTouchMode = !isTouchMode;
        toggleTouchModeBtn.classList.toggle('active', isTouchMode);
        showError(isTouchMode ? 'Android Touch Mode Enabled' : 'Mouse Precision Mode Enabled');
    });

    // Toolbar show/hide toggle (top center arrow)
    const toolbarToggle = document.getElementById('toolbarToggle');
    const streamToolbar = document.getElementById('streamToolbar');
    if (toolbarToggle && streamToolbar) {
        toolbarToggle.addEventListener('click', () => {
            streamToolbar.classList.toggle('collapsed');
            toolbarToggle.classList.toggle('open', !streamToolbar.classList.contains('collapsed'));
        });
    }

    // Special keys menu (keyboard button) — host ko useful shortcuts bhejta hai
    const keyComboMenu = document.getElementById('keyComboMenu');
    const COMBOS = {
        win: ['MetaLeft'],
        alttab: ['AltLeft', 'Tab'],
        taskmgr: ['ControlLeft', 'ShiftLeft', 'Escape'],
        altf4: ['AltLeft', 'F4'],
        esc: ['Escape'],
        prtsc: ['PrintScreen']
    };
    function pressCombo(codes) {
        codes.forEach((code) => sendInputEvent('keydown', { code, key: code }));
        [...codes].reverse().forEach((code) => sendInputEvent('keyup', { code, key: code }));
    }
    if (sendKeyComboBtn && keyComboMenu) {
        sendKeyComboBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            keyComboMenu.classList.toggle('hidden');
        });
        keyComboMenu.querySelectorAll('button').forEach((btn) => {
            btn.addEventListener('click', () => {
                const combo = COMBOS[btn.dataset.combo];
                if (combo) pressCombo(combo);
                keyComboMenu.classList.add('hidden');
            });
        });
        document.addEventListener('click', () => keyComboMenu.classList.add('hidden'));
    }

    disconnectStreamBtn.addEventListener('click', () => {
        resetToDashboard();
    });

    function resetToDashboard() {
        if (peerConnection) {
            peerConnection.close();
            peerConnection = null;
        }
        streamView.classList.add('hidden');
        dashboardView.classList.remove('hidden');
        if (remoteVideo) remoteVideo.srcObject = null;
        updateStatus('Disconnected', 'disconnected');
    }

    function getDeviceOS() {
        const ua = navigator.userAgent;
        if (/Android/i.test(ua)) return 'Android Device';
        if (/iPhone|iPad|iPod/i.test(ua)) return 'iOS Device';
        if (/Windows/i.test(ua)) return 'Windows Laptop';
        if (/Macintosh/i.test(ua)) return 'Mac Laptop';
        if (/Linux/i.test(ua)) return 'Linux Laptop';
        return 'Remote Device';
    }

    // Chrome Remote Desktop jaisa: viewer ka apna local cursor stream (video) ke upar
    // HIDE, taaki sirf host ki screen ka cursor (video me) dikhe — dono usi ek cursor
    // ko control karte hain. Toolbar par cursor visible rahe isliye container 'default'.
    if (interactionCanvas) interactionCanvas.style.cursor = 'crosshair';
    if (streamContainer) streamContainer.style.cursor = 'default';

    // ---- File transfer (viewer <-> host) over 'file' datachannel ----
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
                if (m.t === 'meta') { incomingFile = { name: m.name, chunks: [] }; fileToast('Receiving ' + m.name + '…'); }
                else if (m.t === 'end') { finishIncomingFile(); }
            } else if (incomingFile) {
                incomingFile.chunks.push(e.data);
            }
        };
    }
    function finishIncomingFile() {
        if (!incomingFile) return;
        const f = incomingFile; incomingFile = null;
        const blob = new Blob(f.chunks);
        // Browser save-path poochne ke liye user click chahiye -> ek "Save…" prompt dikhao
        const bar = document.createElement('div');
        bar.style.cssText = 'position:fixed;bottom:20px;left:50%;transform:translateX(-50%);background:#1e293b;color:#e2e8f0;padding:12px 18px;border-radius:12px;z-index:99999;border:1px solid #334155;font:13px system-ui,sans-serif;display:flex;gap:12px;align-items:center;';
        const label = document.createElement('span');
        label.textContent = 'File aayi: ' + f.name;
        const btn = document.createElement('button');
        btn.textContent = 'Save…';
        btn.style.cssText = 'background:#38bdf8;color:#000;border:none;border-radius:8px;padding:6px 14px;cursor:pointer;font-weight:600;';
        btn.onclick = async () => {
            try {
                if (window.showSaveFilePicker) {
                    const handle = await window.showSaveFilePicker({ suggestedName: f.name });
                    const w = await handle.createWritable();
                    await w.write(blob);
                    await w.close();
                } else {
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url; a.download = f.name;
                    document.body.appendChild(a); a.click(); a.remove();
                    setTimeout(() => URL.revokeObjectURL(url), 15000);
                }
                bar.remove();
            } catch (e) {
                if (e && e.name === 'AbortError') return; // cancel -> bar rehne do
                fileToast('Save failed');
            }
        };
        bar.appendChild(label);
        bar.appendChild(btn);
        document.body.appendChild(bar);
        setTimeout(() => { if (bar.parentNode) bar.remove(); }, 60000);
    }
    async function sendFilesOverChannel(files) {
        if (!fileChannel || fileChannel.readyState !== 'open') { fileToast('File transfer ready nahi (connect karo)'); return; }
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
    }
    // Stream par file drop -> host ko bhejo
    ['dragenter', 'dragover'].forEach((ev) => {
        interactionCanvas.addEventListener(ev, (e) => { e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'; });
    });
    interactionCanvas.addEventListener('drop', (e) => {
        e.preventDefault();
        if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) sendFilesOverChannel(e.dataTransfer.files);
    });
    // Galti se bahar drop ho to browser file na khole (sirf stream view me)
    window.addEventListener('dragover', (e) => { if (!streamView.classList.contains('hidden')) e.preventDefault(); });
    window.addEventListener('drop', (e) => { if (!streamView.classList.contains('hidden')) e.preventDefault(); });

    // Initialize Socket Connection on Load
    loadIceServers();
    initSocket();
});
