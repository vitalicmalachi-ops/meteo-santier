/* Service worker: aplicația se deschide și fără semnal (pe șantier internetul cade des).
   Fișierele aplicației: întâi rețeaua (ca actualizările să ajungă imediat), iar fără rețea copia salvată.
   Fonturile: din copie, reîmprospătate în fundal. Datele meteo NU trec pe aici: aplicația își păstrează
   singură ultima prognoză (localStorage) și o arată, cu vârsta ei, când nu e conexiune. */
const CACHE = "ms-shell-v1";
const SHELL = ["./", "index.html", "app.js", "i18n.js", "manifest.json", "favicon.png", "apple-touch-icon.png", "icon-192.png", "icon-512.png"];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

const NO_CACHE = /\/(version|accuracy|leadtime)\.json$/;   // trebuie să fie mereu proaspete
const FONTS = /^https:\/\/fonts\.(googleapis|gstatic)\.com\//;

self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (FONTS.test(req.url)) {
    e.respondWith(caches.open(CACHE).then(async c => {
      const hit = await c.match(req);
      const net = fetch(req).then(r => { if (r.ok || r.type === "opaque") c.put(req, r.clone()); return r; }).catch(() => hit);
      return hit || net;
    }));
    return;
  }
  if (url.origin !== self.location.origin || NO_CACHE.test(url.pathname)) return;
  e.respondWith(fetch(req).then(r => {
    if (r.ok) {
      const copy = r.clone();
      // cheia fără ?v=…, ca o versiune nouă să o înlocuiască pe cea veche
      caches.open(CACHE).then(c => c.put(url.origin + url.pathname, copy));
    }
    return r;
  }).catch(async () => {
    const c = await caches.open(CACHE);
    return (await c.match(url.origin + url.pathname)) || (await c.match(req, { ignoreSearch: true })) ||
      (req.mode === "navigate" ? (await c.match(new URL("index.html", self.registration.scope).href)) || (await c.match(self.registration.scope)) : undefined) ||
      Response.error();
  }));
});
