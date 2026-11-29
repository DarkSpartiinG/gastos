// Service worker: guarda la app en el celular para que abra sin internet.
// Sube el número de versión cada vez que cambies archivos de la app.
const VERSION = "gastos-v1";
const FB = "https://www.gstatic.com/firebasejs/10.14.1/";
const ARCHIVOS = [
  "./",
  "./index.html",
  "./styles.css",
  "./app.js",
  "./config.js",
  "./manifest.json",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/maskable-512.png",
  FB + "firebase-app.js",
  FB + "firebase-auth.js",
  FB + "firebase-firestore.js",
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(ARCHIVOS)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  const propio = url.origin === self.location.origin;
  const sdk = req.url.startsWith(FB);
  if (!propio && !sdk) return; // Firestore y Google Auth van directo a la red

  // Mostrar lo guardado al instante y actualizar en segundo plano
  e.respondWith(
    caches.open(VERSION).then(async (cache) => {
      const guardado = await cache.match(req, { ignoreSearch: propio });
      const red = fetch(req)
        .then((res) => { if (res.ok) cache.put(req, res.clone()); return res; })
        .catch(() => null);
      if (guardado) { e.waitUntil(red); return guardado; }
      const res = await red;
      if (res) return res;
      if (req.mode === "navigate") return cache.match("./index.html");
      return Response.error();
    })
  );
});
