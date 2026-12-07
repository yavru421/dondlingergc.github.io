// Self-destroying kill-switch replacing legacy Blazor offline cache-first worker
self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    try {
      const keys = await caches.keys();
      await Promise.all(keys.filter(k => k.startsWith('offline-cache-')).map(k => caches.delete(k)));
    } catch (_) {}
    await self.registration.unregister();
    const windowClients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of windowClients) {
      if ('navigate' in client) {
        try { client.navigate(client.url); } catch (_) {}
      }
    }
  })());
});
