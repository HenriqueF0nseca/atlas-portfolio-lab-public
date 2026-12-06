const routes = new Map([
  ['dividend', '/notifications'],
  ['price', '/watchlist'],
  ['import', '/transactions'],
]);

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const path = routes.get(event.notification.data);
  if (path) event.waitUntil(self.clients.openWindow(path));
});
