// Winear.me service worker: makes the site installable and opens it fast.
// Pages and data: network first (always fresh), saved copy when offline.
// Map library and icons: saved copy first. Map tiles are not stored.
const CACHE = "winear-v10";
const CORE = ["/", "/offline.html", "/leaflet.js", "/leaflet.css", "/topojson-client.min.js", "/icons/icon-192.png"];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(CORE)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener("fetch", e => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== location.origin) return;
  if (/leaflet|topojson|\/icons\//.test(url.pathname)) {
    e.respondWith(caches.match(req).then(r => r || fetch(req).then(res => {
      const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); return res;
    })));
    return;
  }
  e.respondWith(fetch(req).then(res => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
    return res;
  }).catch(() => caches.match(req, { ignoreSearch: true }).then(r =>
    r || (req.mode === "navigate" ? caches.match("/offline.html") : Response.error()))));
});

// Push notifications from Gold wineries (the push itself is empty; the text comes from the server)
self.addEventListener("push", e => {
  e.waitUntil((async () => {
    let items = [];
    try {
      const sub = await self.registration.pushManager.getSubscription();
      const r = await fetch("/api/push/inbox", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ endpoint: sub && sub.endpoint }) });
      items = (await r.json()).items || [];
    } catch (err) {}
    if (!items.length) items = [null];
    for (const n of items.slice(-3)) {
      await self.registration.showNotification(n ? n.title : "Winear.me", {
        body: n ? (n.wineryName ? n.wineryName + ": " : "") + n.text : "News from a winery near you",
        icon: "/icons/icon-192.png", badge: "/icons/icon-192.png", tag: n ? "news-" + n.id : "winear-news",
        data: { url: n ? "/?w=" + encodeURIComponent(n.wineryId) + "&news=" + encodeURIComponent(n.id) : "/" }
      });
    }
  })());
});
self.addEventListener("notificationclick", e => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || "/";
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(cs => {
    for (const c of cs) if (new URL(c.url).origin === location.origin && "navigate" in c) return c.focus().then(() => c.navigate(url));
    return self.clients.openWindow(url);
  }));
});
