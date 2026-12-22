self.addEventListener('push', (event) => {
  event.waitUntil(self.registration.showNotification('GoForGrow', {
    body: 'New GoForGrow alert',
    icon: '/pwa-192x192.png',
    badge: '/pwa-192x192.png',
  }));
});

self.addEventListener('message', (event) => {
  if (event.data === 'GOFORGROW_PUSH_CHECK' && event.ports[0]) {
    event.ports[0].postMessage('GOFORGROW_PUSH_READY');
  }
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const existing = windows.find((client) => new URL(client.url).origin === self.location.origin);
    if (existing) return existing.focus();
    return self.clients.openWindow('/');
  })());
});
