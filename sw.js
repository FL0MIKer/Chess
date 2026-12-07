const CACHE_NAME = "chesslab-static-v26";
const CORE_ASSETS = [
  "./",
  "./index.html",
  "./styles.css",
  "./app.js",
  "./board.js",
  "./engine.js",
  "./coach.js",
  "./openings.js",
  "./sound.js",
  "./lib/chess-loader.js",
  "./manifest.json",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(CORE_ASSETS.map((u) => new Request(u, { cache: "reload" }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;

  const url = new URL(event.request.url);

  // Never intercept or cache external origins (Chess.com API, Gemini API, Custom Base URL proxies)
  if (url.origin !== self.location.origin) {
    return;
  }

  const isHeavyStatic =
    url.pathname.includes("/pieces/") ||
    url.pathname.includes("/sounds/") ||
    url.pathname.includes("/lib/stockfish") ||
    url.pathname.endsWith(".wasm") ||
    url.pathname.endsWith(".mp3") ||
    url.pathname.endsWith(".svg");

  // Cache-first ONLY for heavy binary/media assets
  if (isHeavyStatic) {
    event.respondWith(
      caches.match(event.request).then((cached) => {
        if (cached) return cached;
        return fetch(event.request).then((resp) => {
          if (resp && resp.status === 200) {
            const clone = resp.clone();
            caches.open(CACHE_NAME).then((c) => c.put(event.request, clone));
          }
          return resp;
        });
      })
    );
    return;
  }

  // Network-first for HTML/JS/CSS/JSON so every refresh immediately gets the latest GitHub Pages deploy
  event.respondWith(
    fetch(event.request, { cache: "no-cache" })
      .then((resp) => {
        if (resp && resp.status === 200) {
          const clone = resp.clone();
          caches.open(CACHE_NAME).then((c) => c.put(event.request, clone));
        }
        return resp;
      })
      .catch(() => caches.match(event.request))
  );
});
