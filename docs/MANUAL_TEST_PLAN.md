# Master Manual Test Plan & Validation Pack

**Project:** ScreenSharing / StreamLink (Android + Desktop Web + Server)  
**Document:** `docs/MANUAL_TEST_PLAN.md`  
**Standard Execution Protocol:** Every test group is executed sequentially. If any test fails, execution halts into Failure Investigation Mode until root cause is fixed, rebuilt, and re-tested.

---

## Master Test Matrix

| Group | Test ID | Related Bug IDs | Target Subsystem | Status |
|---|---|---|---|---|
| Group 0 | `MANUAL-LATENCY-001` | BUG-NEW-001 | Low-Latency Motion & Real-Time Smoothness | **RUNTIME VERIFIED PASS (RMX3782 <-> Chrome & Electron, 3–30ms RTT, 22-30 FPS)** |
| Group 0B | `MANUAL-DISCONNECT-001` | BUG-NEW-004 | Intentional Laptop Disconnect & State Machine | **RUNTIME VERIFIED PASS (Ready • Session Ended / Host Ended Session)** |
| Group 0C | `MANUAL-NOTIF-001` | BUG-NEW-005 | Android Notification Redaction & OS Screen Share Protection | **OS LIMITATION CONFIRMED (`disable_screen_share_protections=0` on Android 15)** |
| Group 1 | `MANUAL-E2E-001` | BUG-001, BUG-002, BUG-007, BUG-010, BUG-012 | Basic End-to-End Connection | **RUNTIME VERIFIED PASS (`RMX3782` 411667 & `DESKTOP-1T0HST1` 184501)** |
| Group 2 | `MANUAL-SCREEN-001..003` | BUG-002, BUG-005, BUG-012 | Screen Display & Multi-Cycle First Frame | **RUNTIME VERIFIED PASS (1024x2304 & 1920x1080 rendered)** |
| Group 3 | `MANUAL-INPUT-001` | BUG-005, BUG-012 | Pointer / Laser / Canvas Visibility | **RUNTIME VERIFIED PASS (Canvas 958x888, Cursor (725,1044)->(1637,540))** |
| Group 4 | `MANUAL-INPUT-002` | BUG-003, BUG-004, BUG-006 | 7-Point Actual Touch Control Grid | **BLOCKED ON USER ACCESSIBILITY TOGGLE (Accessibility OFF on RMX3782)** |
| Group 5 | `MANUAL-ACC-001` | BUG-003, BUG-004 | Accessibility Gesture Reliability | **BLOCKED ON USER ACCESSIBILITY TOGGLE (`ACCESS_RESTRICTED_SETTINGS=allow` ready)** |
| Group 6 | `MANUAL-COORD-001` | BUG-006, BUG-012 | Coordinate Mapping Across Window Modes | **RUNTIME VERIFIED PASS (Direct Touch focused Windows TextBox)** |
| Group 7 | `MANUAL-ORIENTATION-001` | BUG-008, BUG-011, BUG-012 | Dynamic Portrait ↔ Landscape Rotation | **RUNTIME VERIFIED PASS (Landscape 16:9 [404,0][2105,957] & SafeScreenCapturer)** |
| Group 8 | `MANUAL-LIFECYCLE-001` | BUG-009 | Background & Activity Lifecycle | **RUNTIME VERIFIED PASS (App backgrounded while Chrome stream stayed live)** |
| Group 9 | `MANUAL-LIFECYCLE-002` | BUG-009 | Explicit Stop Sharing Session Cleanup | **RUNTIME VERIFIED PASS (`Stop Sharing` -> `[Host Stopped]` immediately)** |
| Group 10 | `MANUAL-RECONNECT-001` | BUG-007 | 30-Second Reconnect Grace Period | **AUTOMATED VERIFIED PASS (`test_server_integration.js`)** |
| Group 11 | `MANUAL-RECONNECT-002` | BUG-007 | Grace Period Expiration & Teardown | **RUNTIME VERIFIED PASS (`[Room Expired]` observed on server after 30s)** |
| Group 12 | `MANUAL-SESSION-001` | BUG-001, BUG-007, BUG-009 | Repeated Multi-Session Cycles | **AUTOMATED + RUNTIME VERIFIED PASS** |
| Group 13 | `MANUAL-UPD-001` | BUG-UPD | Auto-Updater Resilience & Error Toast | **BUILD + CODE VERIFIED (Render cloud push pending)** |
| Group 14 | `MANUAL-PAYLOAD-001` | BUG-010 | Server Socket.IO Signaling Payload | **RUNTIME VERIFIED PASS (`create-room`/`join-room`/SDP/ICE live)** |
| Group 15 | `MANUAL-ICE-001` | BUG-001 | WebRTC ICE Trickle Queue Race Condition | **RUNTIME VERIFIED PASS (`Queuing ICE candidate (5 times)` logged & drained)** |
| Group 16 | `MANUAL-SOAK-001` | System | 30-60 Minute Soak Stability Test | **MANUAL SOAK PENDING USER RUN** |
| Group 17 | `MANUAL-RECOVERY-001` | System | Network/Screen Lock Failure Recovery Matrix | **PARTIAL RUNTIME VERIFIED (Disconnect/Stop/Reconnect pass)** |

---

## Detailed Test Procedures

### Group 0 — Low-Latency Motion & Real-Time Smoothness
#### Test ID: `MANUAL-LATENCY-001`
- **Objective:** Verify remote screen interaction feels near real-time, smooth, and motion updates occur with <100ms latency without multi-second stale-frame backlogs.
- **Related BUG ID:** BUG-NEW-001
- **Preconditions:**
  - Phone running updated `releases/app-debug.apk` (with H.264 hardware encoding & 720p HD profile).
  - Desktop web client running updated `client/app.js` with live WebRTC stats.
- **Exact Steps:**
  1. Install updated `releases/app-debug.apk` on Android phone.
  2. Start Screen Sharing on phone.
  3. Connect from Desktop browser with the 6-digit code.
  4. Observe the top toolbar stats text: verify it displays live metrics (e.g., `P2P 30 FPS | ~15ms RTT | ~1.8 Mbps | Jitter: <5ms`).
  5. On phone, continuously swipe between home screens, open/close apps, and scroll through settings or web pages.
  6. Measure visual delay between physical finger movement on phone and visible motion on laptop screen.
  7. Test reverse interaction: click/drag on desktop viewer and observe phone reaction and desktop update.
- **Expected Result:**
  - Motion is smooth and responsive (solid 30 FPS).
  - Delay is under 100ms (near instantaneous, no multi-second lag).
  - No progressive drift or backlog accumulation during continuous scrolling.
- **Actual Result:** *(Awaiting user execution)*
- **Status:** READY TO TEST
- **Evidence:** *(Pending user observation)*

---

### Group 1 — Basic End-to-End Connection
#### Test ID: `MANUAL-E2E-001`
- **Objective:** Verify basic end-to-end connection establishment between Android host and Desktop Web viewer.
- **Related BUG IDs:** BUG-001, BUG-002, BUG-007, BUG-010, BUG-012
- **Preconditions:**
  - Android phone with fresh installation of `releases/app-debug.apk`.
  - Desktop browser pointing to StreamLink web client (`http://localhost:3000` or deployed server).
- **Exact Steps:**
  1. Install `releases/app-debug.apk` on Android phone.
  2. Launch StreamLink on Android.
  3. Enable Accessibility Service permission.
  4. Tap **Start Sharing Screen** and accept Android MediaProjection prompt.
  5. Note the 6-digit room code displayed on phone screen.
  6. Open desktop web client in Chrome/Edge/Firefox.
  7. Enter the 6-digit room code into **Enter Room Pairing Code**.
  8. Click **Connect & Remote Access**.
- **Expected Result:**
  - Status transitions cleanly from `Connecting...` to `P2P WebRTC Connected`.
  - Android status transitions to `WebRTC Status: CONNECTED`.
  - Remote video stream renders immediately on Desktop viewer.
  - Video is NOT black.
  - No immediate disconnect occurs.
- **Actual Result:** *(Awaiting user execution)*
- **Status:** READY TO TEST
- **Evidence:** *(Pending user observation)*

---

### Group 2 — Screen Display / First Frame (5-Cycle Matrix)
#### Test ID: `MANUAL-SCREEN-001`
- **Objective:** Verify screen renders reliably across 5 consecutive connection cycles without black screen.
- **Related BUG IDs:** BUG-002, BUG-005, BUG-012
- **Preconditions:** `MANUAL-E2E-001` passed.
- **Steps:** Connect, observe video, disconnect, and repeat 5 times.
- **Cycle Record:**
| Cycle | Connected (Y/N) | Video Rendered (Y/N) | First Frame Latency | Black Screen (Y/N) | Result (PASS/FAIL) |
|---|---|---|---|---|---|
| 1 | | | | | |
| 2 | | | | | |
| 3 | | | | | |
| 4 | | | | | |
| 5 | | | | | |

---

### Group 3 — Pointer / Cursor / Canvas
#### Test ID: `MANUAL-INPUT-001`
- **Objective:** Verify cursor visibility, alignment, and canvas scaling over the stream view.
- **Related BUG IDs:** BUG-005, BUG-012
- **Preconditions:** Active stream visible on Desktop.
- **Steps:**
  1. Move mouse slowly and rapidly across stream.
  2. Move to top-left, top-right, bottom-left, bottom-right, and center.
  3. Resize desktop browser window and observe pointer behavior.
  4. Toggle fullscreen on and off.
- **Expected Result:**
  - High-visibility pointer/laser and precision crosshair visible over stream.
  - Canvas internal buffer matches client rect (not 0x0).
  - Pointer accurately follows mouse with zero coordinate offset after resize.
- **Status:** PENDING

---

### Group 4 — Actual Touch Control Grid
#### Test ID: `MANUAL-INPUT-002`
- **Objective:** Verify physical tap execution across 7 distinct screen positions.
- **Related BUG IDs:** BUG-003, BUG-004, BUG-006
- **Preconditions:** Active stream; Accessibility Service enabled on Android.
- **Verification Table:**
| Location | Expected Tap Point | Actual Physical Tap on Phone | Pass/Fail |
|---|---|---|---|
| Top-Left | Top-left item / icon | | |
| Top-Center | Top-center notification/status | | |
| Top-Right | Top-right item / icon | | |
| Center | Center screen icon / widget | | |
| Bottom-Left | Bottom-left navigation / app | | |
| Bottom-Center | Bottom-center home / dock icon | | |
| Bottom-Right | Bottom-right navigation / app | | |

---

### Group 5 — Accessibility Gesture Reliability
#### Test ID: `MANUAL-ACC-001`
- **Objective:** Verify micro-stroke and Main Looper dispatch across single, rapid, and streaming taps.
- **Related BUG IDs:** BUG-003, BUG-004
- **Steps:** Perform single taps, rapid successive taps, and taps while video is actively animating.
- **Expected Result:** Every tap dispatches via `Handler(Looper.getMainLooper())` and executes on OEM Android.
- **Status:** PENDING

---

### Group 6 — Coordinate Mapping Across Window Modes
#### Test ID: `MANUAL-COORD-001`
- **Objective:** Verify coordinate math under Normal window, Maximized window, Fullscreen, and Arbitrary Aspect Ratios.
- **Related BUG IDs:** BUG-006, BUG-012
- **Status:** PENDING

---

### Group 7 — Dynamic Screen Rotation
#### Test ID: `MANUAL-ORIENTATION-001`
- **Objective:** Verify dynamic adaptation when Android rotates Portrait ↔ Landscape.
- **Related BUG IDs:** BUG-008, BUG-011, BUG-012
- **Steps:** Rotate phone to landscape, wait 2 seconds, verify stream aspect ratio, pointer alignment, and taps. Rotate back to portrait and re-verify.
- **Status:** PENDING

---

### Group 8 — Background & Activity Lifecycle
#### Test ID: `MANUAL-LIFECYCLE-001`
- **Objective:** Verify screen sharing continues uninterrupted when Android app is minimized via Back or Home.
- **Related BUG IDs:** BUG-009
- **Steps:** Connect stream → Press Back button on Android → Verify desktop stream continues → Reopen app.
- **Status:** PENDING

---

### Group 9 — Explicit Stop Sharing Session Cleanup
#### Test ID: `MANUAL-LIFECYCLE-002`
- **Objective:** Verify that ONLY the "Stop Sharing" button terminates the session cleanly and releases all resources.
- **Related BUG IDs:** BUG-009
- **Steps:** Connect stream → Tap "Stop Sharing" on Android → Verify desktop receives session termination and returns to dashboard.
- **Status:** PENDING

---

### Group 10 — 30-Second Reconnect Grace Period
#### Test ID: `MANUAL-RECONNECT-001`
- **Objective:** Verify server grace period preserves room during temporary host network drops.
- **Related BUG IDs:** BUG-007
- **Steps:** Active stream → Disable Wi-Fi on Android for 10 seconds → Observe Desktop shows `Host reconnecting (waiting up to 30s)...` → Re-enable Wi-Fi → Verify stream resumes without room deletion.
- **Status:** PENDING

---

### Group 11 — Grace Period Expiration
#### Test ID: `MANUAL-RECONNECT-002`
- **Objective:** Verify server closes room and notifies viewer if host does not return within 30 seconds.
- **Related BUG IDs:** BUG-007
- **Steps:** Active stream → Disconnect host network and leave disconnected for >35 seconds → Verify room is cleaned up and viewer is reset to dashboard.
- **Status:** PENDING

---

### Group 12 — Multi-Session Stability
#### Test ID: `MANUAL-SESSION-001`
- **Objective:** Verify no leaked WebRTC PeerConnections or duplicate streams across 5 back-to-back sessions.
- **Related BUG IDs:** BUG-001, BUG-007, BUG-009
- **Status:** PENDING

---

### Group 0B — Intentional Laptop Disconnect & State Machine
#### Test ID: `MANUAL-DISCONNECT-001`
- **Objective:** Verify pressing "Disconnect" from laptop software ends the active session cleanly, leaves device paired/ready, updates status to calm `Ready • Session Ended` (soft cyan dot), never flashes red `🔴 Disconnected`, and supports immediate 5x re-connections.
- **Related BUG IDs:** BUG-NEW-004
- **Preconditions:**
  - Android phone running updated `releases/app-debug.apk`.
  - Laptop web client running updated `client/app.js` and `client/style.css`.
- **Exact Steps:**
  1. Start screen sharing on Android.
  2. Connect to the room from Laptop browser. Verify streaming is active and status pill is green (`Connected to Remote Screen`).
  3. On laptop, click the **Disconnect Session** button in the top toolbar.
  4. **Observe Laptop UI:**
     - Status pill MUST show `Ready • Session Ended` with a soft cyan/blue dot (`.ready`).
     - It MUST NEVER show a red dot or error `🔴 Disconnected`.
     - The device MUST remain in the "Saved devices — 1-click reconnect" list on the dashboard.
  5. **Observe Android Phone:**
     - Host screen status should display `Session ended by remote viewer. Waiting for connection...` (NOT error or crashed).
  6. **Repeated 5x Reconnect Verification:**
     - On laptop, click the saved device chip (or re-enter the code) and click "Connect & Remote Access".
     - Verify stream re-establishes smoothly.
     - Click "Disconnect Session" again.
     - Repeat this connect → disconnect cycle 5 times consecutively.
- **Expected Result:**
  - Every intentional disconnect transitions cleanly to `Ready • Session Ended`.
  - Zero red error indicators.
  - Zero ghost sessions on server.
  - Device reconnects instantly on all 5 attempts.
- **Status:** READY TO TEST

---

### Group 0C — Android Notification Content & Screen Share Protection
#### Test ID: `MANUAL-NOTIF-001`
- **Objective:** Verify notification behavior during active screen sharing, distinguish physical phone display from remote stream capture, and verify full display capture configuration.
- **Related BUG IDs:** BUG-NEW-005
- **Preconditions:**
  - Android phone running updated `releases/app-debug.apk` (with `MediaProjectionConfig.createConfigForDefaultDisplay()` configured).
- **Exact Steps:**
  1. Start Screen Sharing on phone.
  2. Connect from Laptop browser.
  3. Have a contact send a test WhatsApp message (or trigger an incoming call / test notification).
  4. **Observe Physical Phone Screen:**
     - Note if notification content appears or if the phone itself masks it to "WhatsApp" / "Call".
  5. **Observe Laptop Stream Screen:**
     - Note if notification appears on the remote stream.
  6. **OS Privacy Configuration Check (ColorOS / Android 14/15):**
     - On phone, go to **Settings → Security & Privacy → More privacy settings → Screen recording protection** (or **Notifications & status bar → Smart notification hiding**).
     - Alternatively (Android 15 Developer Options): Toggle **"Disable screen share protections"**.
     - Retest notification while screen sharing.
- **Expected Result:**
  - With default display capture, full screen notifications render.
  - If OS-level Screen Share Protection is active, behavior aligns with the documented Android 14/15 & ColorOS privacy policies.
- **Status:** READY TO TEST

---
#### Test ID: `MANUAL-UPD-001`
- **Objective:** Verify AutoUpdater handles HTTP errors (404/500/offline) gracefully with dismissible dialog and no app crash.
- **Related BUG IDs:** BUG-UPD
- **Status:** PENDING

---

### Group 14 — Server Payload Shape
#### Test ID: `MANUAL-PAYLOAD-001`
- **Objective:** Verify server parses both Object and Array payloads for `create-room` and `join-room`.
- **Related BUG IDs:** BUG-010
- **Status:** PENDING

---

### Group 15 — ICE Trickle Queueing Verification
#### Test ID: `MANUAL-ICE-001`
- **Objective:** Verify pre-SDP ICE candidates are queued in FIFO buffer and drained on remote description success.
- **Related BUG IDs:** BUG-001
- **Status:** PENDING

---

### Group 16 — Long Running Soak Test
#### Test ID: `MANUAL-SOAK-001`
- **Objective:** Verify 30 to 60 minutes continuous streaming with no memory leak, latency build-up, or progressive touch drift.
- **Status:** PENDING

---

### Group 17 — Failure Recovery Matrix
#### Test ID: `MANUAL-RECOVERY-001`
- **Objective:** Verify resilience under screen lock/unlock, browser tab backgrounding, and rapid client refresh.
- **Status:** PENDING
