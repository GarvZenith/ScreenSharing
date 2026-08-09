/**
 * STREAMLINK PRO - DESKTOP INPUT CONTROL HOST AGENT
 *
 * Run this ONLY when the signaling server is remote (started with RELAY_ONLY=1).
 * It connects to the server, joins the host's room and injects the received
 * mouse / keyboard / scroll events using the shared OS controller.
 *
 * Usage (on the host machine):
 *   set SERVER_URL=https://your-tunnel-url
 *   set ROOM_ID=123456        (the pairing code shown on the host screen)
 *   npm start
 */

const { io } = require('socket.io-client');
const osInput = require('../server/os-input'); // shared, persistent controller

const SERVER_URL = process.env.SERVER_URL || 'http://localhost:3000';
const ROOM_ID = process.env.ROOM_ID; // room pairing code shown on the host UI

console.log('=======================================================');
console.log('⚡ StreamLink Pro Desktop Native Input Agent');
console.log(`🌐 Server: ${SERVER_URL}`);
console.log(`🔑 Room:   ${ROOM_ID || '(set ROOM_ID env to the code shown on host)'}`);
console.log('=======================================================');

const socket = io(SERVER_URL);

socket.on('connect', () => {
    console.log('[+] Agent connected to server with ID:', socket.id);
    if (ROOM_ID) socket.emit('agent-register', { roomId: ROOM_ID });
});

socket.on('disconnect', () => {
    console.log('[-] Agent disconnected. Retrying...');
});

// Inject every remote input event into the host OS
socket.on('remote-input-event', ({ eventData }) => {
    osInput.handleEvent(eventData);
});
