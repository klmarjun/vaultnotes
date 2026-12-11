// Service worker: offline app shell.
// App files: network-first (so updates arrive immediately), falling back to cache offline.
// CDN libs: cache-first. GitHub API calls are never cached.
const CACHE = 'vaultnotes-v10';
const SHELL = [
  './', 'index.html', 'css/styles.css', 'css/features.css', 'css/qa.css', 'css/format.css', 'manifest.webmanifest', 'icons/icon.svg',
  'js/app.js', 'js/db.js', 'js/markdown.js', 'js/github.js', 'js/sync.js', 'js/features.js', 'js/graph.js',
  'js/ui.js', 'js/tasks.js', 'js/tasks-view.js', 'js/attachments.js', 'js/extras.js', 'js/format.js', 'js/qa.js', 'js/editor.js', 'js/livepreview.js', 'js/codehl.js', 'css/code.css', 'vendor/cm/index.js', 'css/editor.css', 'auth.html', 'css/office.css',
  'js/office/office.js', 'js/office/store.js', 'js/office/msgraph.js', 'js/office/ics.js', 'js/office/extract.js', 'js/office/calendar-view.js', 'js/office/mail-view.js',
  'vendor/marked.min.js',
  'vendor/purify.min.js',
];

self.addEventListener('install', e => {
  // cache: 'reload' → always download fresh copies (never reuse stale files from the HTTP cache).
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.hostname === 'api.github.com' || url.hostname.endsWith('microsoft.com') || url.hostname.endsWith('microsoftonline.com') || url.pathname.endsWith('/auth.html')) return;
  const sameOrigin = url.origin === self.location.origin;
  e.respondWith(caches.open(CACHE).then(async cache => {
    if (sameOrigin) {
      try {
        const res = await fetch(e.request, { cache: 'no-cache' });
        if (res.ok) cache.put(e.request, res.clone());
        return res;
      } catch {
        return (await cache.match(e.request, { ignoreSearch: true })) || (await cache.match('index.html'));
      }
    }
    const cached = await cache.match(e.request);
    if (cached) return cached;
    const res = await fetch(e.request);
    if (res.ok) cache.put(e.request, res.clone());
    return res;
  }));
});

// Clicking a reminder notification focuses the app.
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then(list => (list[0] ? list[0].focus() : self.clients.openWindow('./'))));
});
