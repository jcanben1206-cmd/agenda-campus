self.addEventListener('push', event => {
  let body = 'Hay novedades en Moodle.';
  try { body = event.data?.json().body || body; } catch {}
  event.waitUntil(self.registration.showNotification('Agenda Campus', { body, tag: 'agenda-campus-moodle' }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil((async () => {
    const url = self.registration.scope;
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const agenda = windows.find(client => client.url === url || client.url.startsWith(url + '?'));
    if (agenda) await agenda.focus();
    else await self.clients.openWindow(url);
  })());
});

// Cache only the public application files. Never store API requests or account data here.
const shellName = 'agenda-campus-shell-v1';
const shellFiles = ['./', './index.html', './planner.js', './manifest.webmanifest',
  './icons/agenda-campus-192.png', './icons/agenda-campus-512.png', './icons/agenda-campus-32.png',
  './icons/agenda-campus-180.png', './privacidad.html', './condiciones.html'];
const allowed = new Set(shellFiles.map(path => new URL(path, self.registration.scope).href));

self.addEventListener('install', event => {
  event.waitUntil(caches.open(shellName).then(cache => cache.addAll(shellFiles)));
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || !allowed.has(request.url)) return;
  event.respondWith((async () => {
    const cache = await caches.open(shellName);
    try {
      const response = await fetch(request);
      if (response.ok && !response.redirected) await cache.put(request, response.clone()).catch(() => {});
      if (response.status < 500) return response;
      return (await cache.match(request)) || response;
    } catch {
      return (await cache.match(request)) || Response.error();
    }
  })());
});
