// Minimal service worker — sirf PWA "Install" ke liye. Koi caching nahi (taaki app
// hamesha latest rahe, stale na ho). Fetch ko seedha network pe jaane dete hain.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => { /* network passthrough */ });
