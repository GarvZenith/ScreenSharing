# StreamLink — Apne Project Ka One-Click Setup (Lucknow → Haryana)

Is guide me 3 hisse hain. Sab **ek baar** tumhe (teacher, Lucknow) karna hai.
Uske baad sister ko sirf: **install → open → code bhejo**. Bas.

Flow: Sister ka PC (Host app) aur tumhara PC (browser) — dono ek hi cloud server se
milte hain. Isliye sirf 6-digit **code** exchange karna kaafi hai.

---

## STEP 1 — Cloud Server deploy karo (ek baar, free)

Ye "meeting point" hai jahan dono connect honge. Render.com free tier use karenge.

1. Project ko **GitHub** par push karo (ek naya repo bana ke). Render GitHub se deploy karta hai.
2. https://render.com par free account banao → GitHub connect karo.
3. Dashboard → **New → Blueprint** → apna repo select karo.
   (Repo me `render.yaml` already hai — Render khud settings bhar lega:
   build = `npm install`, start = `node server/server.js`, `RELAY_ONLY=1`.)
4. Deploy hone do (~2-3 min). Deploy hone ke baad ek URL milega, jaise:
   `https://streamlink-server-abcd.onrender.com`
5. **Us URL ko copy karke browser me kholo** — StreamLink ka page khulna chahiye. Matlab server chal raha hai.

> Free tier note: server 15 min inactivity ke baad "so" jaata hai. Pehla connection thoda slow (30-50 sec) ho sakta hai — normal hai. Ek baar chalu, fast rehta hai.

---

## STEP 2 — Host app (.exe) banao aur sister ko bhejo

Ye tumhare laptop par banega (Node/npm chahiye — tumhare paas hai). Sister ko kuch nahi banana.

1. `host-app/config.js` kholo aur `SERVER_URL` me apna Step-1 wala URL daalo:
   ```js
   module.exports = {
       SERVER_URL: 'https://streamlink-server-abcd.onrender.com'
   };
   ```
2. Terminal me:
   ```
   cd host-app
   npm install
   npm run dist
   ```
3. `host-app/dist/` folder me **`StreamLink-Host-Setup.exe`** ban jayega.
4. Wo `.exe` file WhatsApp/Google Drive se sister ko bhej do.

> Ye installer sab kuch (Node, dependencies, Chromium) apne andar rakhta hai.
> Sister ke PC par npm/terminal ki zaroorat **nahi** — bas double-click.

---

## STEP 3 — Sister kya kare (Haryana) + tum kya karo (Lucknow)

**Sister (sirf 3 kaam):**
1. `StreamLink-Host-Setup.exe` par double-click → install ho jayega, app khud khul jayega.
2. App me thodi der me ek bada **6-digit code** dikhega.
3. Wo code tumhe WhatsApp par bhej de. App window **band na kare**.

**Tum (Lucknow):**
1. Apne Chrome me wahi cloud URL kholo (Step 1 wala).
2. "Control Remote Device" card me code daalo → **Connect & Remote Access**.
3. Sister ki screen dikhegi. Mouse chalao, click karo, keyboard type karo — uske PC par asli me hoga.

---

## Roz-marra use (deploy ho jaane ke baad)

- Sister: Desktop par bana **StreamLink Host** icon → open → code bhejo.
- Tum: cloud URL kholo → code daalo → padhana shuru.

## Agar connect na ho / screen na dikhe
- Dono taraf internet on hai? Cloud URL browser me khulta hai?
- Pehli baar slow (server "jaag" raha) — 1 min ruk ke code dobara daalo.
- Screen dikhti hai par control nahi? Sister ki app window open honi chahiye (wahi inject karti hai).
- Alag ISP/strong firewall par WebRTC atak jaye to apna free TURN banao:
  https://www.metered.ca/tools/openrelay/ → credentials `host-app/renderer/host.js` aur
  `client/app.js` ke `iceServers` me daal do.

## Zaroori baat
- Remote **control (mouse/keyboard)** Windows host par chalega (PowerShell) aur Android host par (Shizuku / Accessibility Service).
- **Android App & Auto-Updater**:
  - Android APK build karne ke liye `android/` directory me `.\gradlew.bat assembleDebug` (ya assembleRelease) chalayein.
  - Server `/api/version` endpoint automatically naye release version ko announce karta hai.
  - App launch hote hi automatic check karega aur direct in-app update prompt karega taaki baar-baar manual build ki zarurat na pade.
- Ye tumhare bharose ke logon ke beech ka tool hai — kisi anjaan ko code/app mat bhejo.

