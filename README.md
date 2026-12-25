# StreamLink Pro

**Persistent remote desktop, screen sharing & remote control — built with WebRTC.**

StreamLink Pro lets you securely view and control another Windows PC in real time,
from any browser. It's designed for helping non‑technical people (e.g. teaching a
family member) without them having to set up anything each session — the host app
installs once, runs in the background, shows a permanent pairing code, and you
connect from anywhere with one click.

---

## ✨ Features

- **Real‑time screen sharing** over WebRTC (low‑latency P2P, TURN fallback).
- **Full remote control** — mouse, real key‑press keyboard (Alt+Tab, Win, Ctrl+Shift+Esc, etc.), and scroll on the host.
- **Permanent device ID** — the host's 6‑digit code never changes; save it once and reconnect anytime.
- **1‑click reconnect** — the viewer remembers devices you've connected to.
- **Runs in background** — host app lives in the system tray, auto‑starts on boot; closing the window doesn't stop sharing.
- **System audio** — hear media playing on the host (HD "music" quality), with an independent volume control on the viewer.
- **File transfer** — drag & drop files both ways; the app asks where to save.
- **Auto‑update** — the host app updates itself from GitHub Releases (no manual re‑install).
- **PWA** — install the viewer as an app from the browser.
- **Reliable connectivity** — STUN + managed TURN (metered) for cross‑network connections.

---

## 🏗️ Architecture

```
   Viewer (any browser / PWA)                Host PC (Windows)
   ┌───────────────────────┐                 ┌────────────────────────┐
   │  client/  (web app)    │                 │  host-app/ (Electron)  │
   │  - enter pairing code  │                 │  - screen + audio      │
   │  - see & control host  │                 │    capture             │
   │  - file drop / volume  │                 │  - OS input injection  │
   └───────────┬───────────┘                 │  - tray + auto-update  │
               │                              └───────────┬────────────┘
               │        WebRTC (P2P media + input + files) │
               │  ┌─────────────────────────────────────┐ │
               └──►      server/  (Node.js on Render)     ◄─┘
                  │  - Socket.io signaling / rooms        │
                  │  - /api/turn (managed TURN creds)     │
                  │  - serves the web viewer              │
                  └─────────────────────────────────────┘
```

- **`server/`** — Node.js + Express + Socket.io signaling server (deployed on Render). Pairs devices by code, relays WebRTC signaling, serves the viewer, and hands out TURN credentials via `/api/turn`.
- **`client/`** — the web viewer (also an installable PWA). Served by the cloud server.
- **`host-app/`** — the Electron desktop app that runs on the PC being controlled.
- **`desktop-host/`** — optional standalone input agent (for relay‑only server setups).

---

## 🚀 Setup

### 1. Deploy the signaling server (once)
Deploy this repo to [Render](https://render.com) (a `render.yaml` blueprint is included).
Set the environment variable `METERED_SECRET` (from your [metered.ca](https://metered.ca)
account) to enable TURN. You get a public URL like `https://your-app.onrender.com`.

### 2. Build the host app
```bash
cd host-app
npm install
# put your server URL in host-app/config.js first
npm run dist -- --publish always     # requires GH_TOKEN for auto-update releases
```
This produces `host-app/dist/StreamLink-Host-Setup.exe`. Send it to the PC you want to control.

### 3. Use it
- **Host PC:** run the installer once. The app shows a 6‑digit code and stays in the tray.
- **You:** open the server URL in Chrome, enter the code (or click a saved device) → view & control.

---

## 🔄 Auto‑update
The host app checks GitHub Releases on launch and installs updates on restart.
To ship an update: bump the version in `host-app/package.json`, then run
`npm run dist -- --publish always`. Releases must be publicly downloadable.

---

## 🔐 Security notes
- No secrets are stored in this repo (the TURN secret lives in the server's env vars, the publish token stays on your build machine).
- Access is gated by a 6‑digit pairing code — suitable for people you trust. For stronger security, add a per‑device password.
- Only share the host app with people you trust; it grants full control of the host PC.

---

## 🛠️ Tech stack
WebRTC · Socket.io · Node.js / Express · Electron · electron‑builder · Render · metered TURN

## 📄 License
[MIT](LICENSE) © 2026 Garv (GarvZenith)
