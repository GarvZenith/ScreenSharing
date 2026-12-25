# StreamLink Suite — Complete 4-Component Build & Validation Report

**Date:** 2026-12-25  
**Repository:** `e:\Project\ScreenSharing`

---

## 1. Root Cause Fixed for `"Server Error"` (Mobile <-> Laptop)

1. **`SignalingClient.kt` Nested Array Bug + Unpushed Server:**
   - `SignalingClient.createRoom` and `SignalingClient.joinRoom` emitted `arrayOf(payload)` instead of `payload` (`JSONObject`). Against the deployed Render server (`commit 68adf0b`, pre-`unwrapPayload`), `{ deviceType, roomId }` destructured `undefined` fields, causing permanent room IDs to randomize and `joinRoom` to fail (`Room not found`). Fixed by switching to direct `JSONObject` emits with explicit `Ack` callbacks in both `android/` and `android-agent/`.
2. **Cold-Start Cloud Timeouts / WebSocket Handshake Races:**
   - Render free-tier servers take 20–45s to wake from sleep, and Socket.IO `websocket`-first attempts triggered immediate `EVENT_CONNECT_ERROR` before `polling` fallback completed. Updated `SignalingClient.kt`, `AgentSignaling.kt`, `client/app.js`, `host-app/renderer/host.js`, and `windows-service/worker.js` to pre-ping `GET /health`, use `polling` -> `websocket` upgrade with `45000ms` timeout, and display `"Waking / connecting to server... retrying"` instead of aborting on transient cold-start retries.

---

## 2. All 4 Components Built & Verified

| # | Component | Directory / Artifacts | Verified Functionality & Runtime Status |
|---|---|---|---|
| **1** | **Windows Main Software (`StreamLink Pro — Desktop Suite`)** | `host-app/` -> [host-app/dist/StreamLink-Host-Setup.exe](file:///e:/Project/ScreenSharing/host-app/dist/StreamLink-Host-Setup.exe) (`79,132,583` bytes, NSIS) / legacy running copy [releases/StreamLink-Host-Setup.exe](file:///e:/Project/ScreenSharing/releases/StreamLink-Host-Setup.exe) (`72,006,312` bytes) | Modern sidebar suite: **My Fleet Devices**, **Integrated WebRTC Remote Viewer** (video + mouse/touch + keyboard + shortcuts + `playoutDelayHint=0`), **Share This PC** (QR + multi-display + audio + clipboard), **Dead-Screen USB ADB Provisioner & Mirror** (with explicit Android 14/15 `MANAGE_APP_OPS_MODES` logging), and **Fleet/Server Settings**. Live verified Desktop -> Android (`DESKTOP-1T0HST1 / 184501`, `1920x1080` @ `29.2` render FPS on `RMX3782`). |
| **2** | **Android Main Application (`com.streamlink.android`)** | `android/` -> [releases/app-debug.apk](file:///e:/Project/ScreenSharing/releases/app-debug.apk) (`50,390,222` bytes), [releases/app-release-unsigned.apk](file:///e:/Project/ScreenSharing/releases/app-release-unsigned.apk) (`48,984,389` bytes) | Upgraded with **My Fleet Devices (Auto-Sync)** live list, shared `Fleet Key` sync, 1-tap `Access` / `Paired Devices` reconnect (verified across disconnect/reconnect cycles on `RMX3782`), QR dialog (`411667`) + orientation-unlocked QR scanner, silent notification channel `screen_capture_silent`, and `ViewerActivity` (Direct Touch + Touchpad cursor + `Stats for nerds`). `testDebugUnitTest`, `assembleDebug`, and `assembleRelease` PASS. |
| **3** | **Android Background Agent Service (`com.streamlink.agent`)** | `android-agent/` -> [releases/streamlink-agent.apk](file:///e:/Project/ScreenSharing/releases/streamlink-agent.apk) (`49,546,043` bytes) | Dedicated lightweight headless APK (API 24–34+ / Android 7–15): starts in `FOREGROUND_SERVICE_TYPE_DATA_SYNC`, promotes to `MEDIA_PROJECTION` upon consent, boots via `BOOT_COMPLETED` / `LOCKED_BOOT_COMPLETED`, uses `SafeScreenCapturer` (`VirtualDisplay.resize`), silent channel `streamlink_agent_silent`, and `AgentAccessibilityService`. Live verified registered in Render Fleet as `RMX3782 (Service) (908519)`. `testDebugUnitTest` & `assembleDebug` PASS. |
| **4** | **Windows Background Service (`StreamLink Background Service`)** | `windows-service/` -> [releases/StreamLink-Bg-Service.exe](file:///e:/Project/ScreenSharing/releases/StreamLink-Bg-Service.exe) (`install-autostart.ps1` / `uninstall-autostart.ps1`) | Headless tray daemon with Windows logon Task Scheduler installer. Registers in shared Fleet (`windows/service`), stays idle until a viewer connects (`getDisplayMedia` capture on demand), and supports full Win32 `SendInput`/mouse/clipboard control. Verified live (`SecondLaptop-BgSvc / 619332` streamed `1920x1080` `readyState: 4` to Chrome). |

---

## 3. Automated Validation Results (Latest Run)

- `node --check`: `server/server.js`, `client/app.js`, `host-app/main.js`, `host-app/renderer/host.js`, `host-app/os-input.js`, `windows-service/main.js`, `windows-service/worker.js`, `windows-service/os-input.js` — **PASS**
- `node tests/test_session_lifecycle.js` — **PASS**
- `node tests/test_os_input.js` — **PASS**
- `node tests/test_client_state.js` — **PASS**
- `node tests/test_server_integration.js` — **PASS**
- `node tests/test_fleet_integration.js` — **PASS**
- `cd android-agent; .\gradlew.bat testDebugUnitTest assembleDebug` — **PASS**
- `cd android; .\gradlew.bat testDebugUnitTest assembleDebug assembleRelease` — **PASS**
- `cd host-app; npm run dist` — **PASS** (`dist/StreamLink-Host-Setup.exe`)

---

## 4. Live Wireless ADB Hardware Verification (`RMX3782`, Android 15)

- **Fleet Sync & Paired Device Reconnect:**
  - Verified Render Fleet `STREAMLINK-HOME` online on `RMX3782` listing `RMX3782 (Service) (908519)`, `RMX3231 (Service) (704774)`, and `DESKTOP-1T0HST1 (184501)`.
  - Verified 2 consecutive `Paired Devices -> Connect` -> `Disconnect` -> `Connect` cycles to `DESKTOP-1T0HST1 (184501)` without deleting the saved device.
  - Verified `ViewerActivity` received `29.2` render FPS with `0` dropped frames (`surfaceView [0,889][1080,1497]`), Direct Touch mapped `(690, 1090)` -> Windows cursor `(1227, 356)`, Touchpad drag moved cursor cleanly to `(1826, 432)`, and `Stats for nerds` overlay rendered live.
  - Note: Physical multi-touch (`sendevent /dev/input/event2`) requires root/system permissions (`crw-rw---- root input`), so 2-finger pinch-zoom and 2-finger scroll in `ViewerActivity` remain to be verified by manual finger gesture on the phone.
- **Mobile -> Chrome WebRTC Latency & `client/app.js` ICE Fix:**
  - Live testing `RMX3782` (`411667`) against Render (`client/app.js`) caught an outer-closure scoping bug: `drainPendingIceCandidates()` was defined inside `initSocket()` while `handleReceiveOffer()` checked `typeof drainPendingIceCandidates === 'function'`, causing 5 early ICE candidates to remain queued un-drained (`remoteCandidates: []`, `connectionState: "new"`).
  - Moved `drainPendingIceCandidates()` to `DOMContentLoaded` scope (and added a regression guard in `tests/test_client_state.js`).
  - Re-tested `RMX3782 -> http://localhost:3000/` live in Chrome: `connectionState: "connected"`, `iceState: "connected"`, `videoReady: 4`, hardware `video/H264` (`c2.mtk.avc.encoder`), `rttMs: 6ms`, `avgDecodeMs: 1ms`, `framesDropped: 0`, `packetsLost: 0`, clean viewer disconnect (`Ready • Session Ended`) while preserving room, and clean `Stop Sharing` termination (`HOST_STOPPED_SHARING`, service stopped).
- **Android 15 OS Behavior Verified on Device:**
  - **Screen Recording Privacy Warning (`com.android.systemui`):** Android 15 SystemUI explicitly warns and enforces during any active `MediaProjection` capture: *"For privacy protection, sensitive notifications will be hidden during screen recording and will be shown again after the recording ends."*
  - **Foreground Service Notification Channel:** Switched both apps to fresh silent channels (`screen_capture_silent` / `streamlink_agent_silent`, `IMPORTANCE_MIN`, `setShowBadge(false)`). ColorOS / Android 15 promotes active FGS channels from `mOriginalImp=1` to `mImportance=2` (`LOW`) while marking `mUnimportant=true`, `mShowBanner=false`, `mSound=null`.
  - **ADB Auto-Permissions (`AppOps`):** On stock Android 15 (`RMX3782`), `adb shell cmd appops set ... PROJECT_MEDIA/ACCESS_RESTRICTED_SETTINGS allow` throws `SecurityException: uid 2000 does not have android.permission.MANAGE_APP_OPS_MODES` unless **"Disable permission monitoring"** is toggled ON in Developer Options. `host-app/main.js` now logs this explicitly.
  - **Cloud Update Needed:** Push updated `server/server.js` and `client/app.js` to your Git remote so `https://streamlink-server.onrender.com` picks up the `drainPendingIceCandidates` scoping fix in the hosted web viewer.

---

## 5. Dead-Screen Android Device Installation Reality & Tooling

- **If USB Debugging (ADB) was previously enabled (or enabled via USB OTG mouse + external display):**
  Plug the phone into your Windows PC and open the **Dead-Screen USB Tool** tab in **StreamLink Pro Desktop**:
  1. Click **Scan USB Devices**.
  2. Click **Install & Start Bg Service** — silently runs `adb install -r -g`, attempts `PROJECT_MEDIA` / `SYSTEM_ALERT_WINDOW` / `ACCESS_RESTRICTED_SETTINGS` (requires "Disable permission monitoring" in Developer Options on Android 14/15; logs explicitly if restricted), adds battery-optimization exemption, registers `com.streamlink.agent/.AgentAccessibilityService`, and starts `AgentForegroundService` with your PC's `Fleet Key` and `Server URL`.
  3. On Android 10–15, if `MediaProjection` still prompts a system `"Cast your screen?"` dialog, use **USB Screen Mirror & Clicker** in that same tab to see the prompt and click `Start` from your PC mouse.
- **If a phone has BOTH a dead screen/touch AND USB Debugging was NEVER authorized before breaking:**
  Android security blocks silent third-party APK/ADB installs without user authorization (unless a USB OTG mouse + HDMI/external monitor lets you unlock and enable USB Debugging).
- **Running Updated Desktop Build:** Close the older running `releases/StreamLink-Host-Setup.exe` (`72,006,312` bytes) and run/install [host-app/dist/StreamLink-Host-Setup.exe](file:///e:/Project/ScreenSharing/host-app/dist/StreamLink-Host-Setup.exe) (`79,132,583` bytes) so Windows uses the latest viewer + ADB tool fixes.
