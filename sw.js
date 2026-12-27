/* فريق النمور الرياضي | ALNMOOR — service worker (PWA 1.1.3).
   Caches the app shell so it opens offline after the first visit.
   User data never passes through here: it lives in IndexedDB.
   Icons/logo are embedded base64 text in icons.js (the publishing
   bundle is text-only) and are served here as real PNG files. */
importScripts('icons.js');

var CACHE = 'alnmoor-pwa-v1.1.3';
var SHELL = [
  './',
  'index.html',
  'app.css',
  'app.js',
  'xlsx.js',
  'icons.js',
  'sql-wasm.js',
  'sql-wasm-b64.js',
  'pwa-bridge.js',
  'manifest.webmanifest',
  'icon-120.png',
  'icon-152.png',
  'icon-167.png',
  'icon-180.png',
  'icon-192.png',
  'icon-512.png',
  'logo.png'
];

function iconResponse(name) {
  var b64 = (self.__ALNMOOR_ICONS || {})[name];
  if (!b64) return null;
  var bin = atob(b64);
  var bytes = new Uint8Array(bin.length);
  for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Response(bytes, {
    headers: {
      'Content-Type': 'image/png',
      'Cache-Control': 'public, max-age=31536000, immutable'
    }
  });
}

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE).then(function (cache) {
      return Promise.all(SHELL.map(function (path) {
        var name = path.split('/').pop();
        var icon = iconResponse(name);
        if (icon) return cache.put(path, icon);
        return cache.add(path);
      }));
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (key) {
        return key === CACHE ? null : caches.delete(key);
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (event) {
  var url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) {
    return;
  }
  var name = url.pathname.split('/').pop();
  event.respondWith(
    caches.match(event.request, { ignoreSearch: true }).then(function (hit) {
      if (hit) return hit;
      var icon = iconResponse(name);
      if (icon) return icon;
      return fetch(event.request).then(function (response) {
        if (response && response.ok) {
          var copy = response.clone();
          caches.open(CACHE).then(function (cache) {
            cache.put(event.request, copy);
          });
        }
        return response;
      }).catch(function () {
        if (event.request.mode === 'navigate') {
          return caches.match('index.html');
        }
        return new Response('', { status: 504, statusText: 'Offline' });
      });
    })
  );
});
