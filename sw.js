const CACHE_NAME = 'ciftlik-pro-v12';
const APP_SHELL = [
  './',
  './index.html',
  './style.css',
  './script.js',
  './manifest.json',
  './cow.png',
  'https://unpkg.com/peerjs@1.5.2/dist/peerjs.min.js',
  'https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js',
  'https://unpkg.com/html5-qrcode',
  'https://cdn.jsdelivr.net/npm/sweetalert2@11'
];

function getNotificationIconUrl(overrideIcon) {
  if (overrideIcon && /^https?:\/\//i.test(overrideIcon)) {
    return overrideIcon;
  }
  return new URL('./cow.png', self.registration.scope).href;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL))
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)))
    )
  );
  self.clients.claim();
});

self.addEventListener('message', (event) => {
  if (!event.data) return;

  if (event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
    return;
  }

  // Arka planda / ekran kapalıyken test edebilmek için kısa gecikmeli bildirim
  if (event.data.type === 'TEST_NOTIFICATION_DELAYED') {
    const delayMs = Math.min(Math.max(Number(event.data.delayMs) || 5000, 1000), 30000);
    const title = event.data.title || '🐄 Günaydın! Kayıt & Süt Hatırlatması';
    const body = event.data.body || 'Bugünkü süt sağım ve hayvan kayıtlarını güncellemeyi unutmayın.';
    const url = event.data.url || './index.html#milk';
    const iconUrl = getNotificationIconUrl(event.data.icon);

    const task = new Promise((resolve) => setTimeout(resolve, delayMs)).then(() =>
      self.registration.showNotification(title, {
        body,
        icon: iconUrl,
        tag: `farm-test-${Date.now()}`,
        renotify: true,
        vibrate: [200, 100, 200],
        data: { url, type: 'test' }
      })
    );

    if (typeof event.waitUntil === 'function') {
      event.waitUntil(task);
    }
  }
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;

  event.respondWith(
    caches.match(event.request, { ignoreSearch: true }).then((cachedResponse) => {
      if (cachedResponse) {
        return cachedResponse;
      }

      return fetch(event.request)
        .then((networkResponse) => {
          if (networkResponse && (networkResponse.ok || networkResponse.type === 'opaque')) {
            const copy = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
          }
          return networkResponse;
        })
        .catch(() => {
          if (event.request.mode === 'navigate') {
            return caches.match('./index.html');
          }
          return new Response('', { status: 503, statusText: 'Offline' });
        });
    })
  );
});

/* --- BİLDİRİME TIKLANINCA UYGULAMAYI VE İLGİLİ EKRANI AÇ --- */
self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  const rawTarget = event.notification.data?.url || './index.html#milk';
  const resolvedUrl = new URL(rawTarget, self.registration.scope);

  event.waitUntil((async () => {
    if (typeof self.registration.clearAppBadge === 'function') {
      self.registration.clearAppBadge().catch(() => {});
    }

    const windowClients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of windowClients) {
      try {
        const clientUrl = new URL(client.url);
        if (clientUrl.origin === resolvedUrl.origin) {
          await client.focus();
          client.postMessage({
            type: 'NOTIFICATION_NAVIGATE',
            hash: resolvedUrl.hash || '#milk',
            url: resolvedUrl.href
          });
          return;
        }
      } catch (_) {}
    }

    if (self.clients.openWindow) {
      await self.clients.openWindow(resolvedUrl.href);
    }
  })());
});

/* --- INDEXEDDB YARDIMCILARI (SABAH HATIRLATMA AYARI) --- */
function openFarmSettingsDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('CiftlikPro', 2);
    req.onupgradeneeded = (e) => {
      const database = e.target.result;
      if (!database.objectStoreNames.contains('kayitlar')) {
        database.createObjectStore('kayitlar', { keyPath: 'id', autoIncrement: true });
      }
      if (!database.objectStoreNames.contains('finans')) {
        database.createObjectStore('finans', { keyPath: 'id', autoIncrement: true });
      }
      if (!database.objectStoreNames.contains('ayarlar')) {
        database.createObjectStore('ayarlar', { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function readFarmSetting(key) {
  const database = await openFarmSettingsDb();
  return new Promise((resolve) => {
    try {
      const tx = database.transaction('ayarlar', 'readonly');
      const req = tx.objectStore('ayarlar').get(key);
      req.onsuccess = () => resolve(req.result ? req.result.value : null);
      req.onerror = () => resolve(null);
      tx.oncomplete = () => database.close();
    } catch (_) {
      database.close();
      resolve(null);
    }
  });
}

async function writeFarmSetting(key, value) {
  const database = await openFarmSettingsDb();
  return new Promise((resolve) => {
    try {
      const tx = database.transaction('ayarlar', 'readwrite');
      tx.objectStore('ayarlar').put({ key, value });
      tx.oncomplete = () => { database.close(); resolve(true); };
      tx.onerror = () => { database.close(); resolve(false); };
    } catch (_) {
      database.close();
      resolve(false);
    }
  });
}

/* --- ANDROID ARKA PLAN PERİYODİK SABAH HATIRLATMASI --- */
self.addEventListener('periodicsync', (event) => {
  if (event.tag !== 'farm-morning-reminder') return;

  event.waitUntil((async () => {
    const cfg = await readFarmSetting('morningReminder');
    if (!cfg || !cfg.enabled) return;

    const now = new Date();
    const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    if (cfg.lastSentDate === todayStr) return;

    const [h, m] = String(cfg.time || '08:00').split(':').map(Number);
    const targetMinutes = (h || 8) * 60 + (m || 0);
    const nowMinutes = now.getHours() * 60 + now.getMinutes();
    if (nowMinutes < targetMinutes) return;

    await self.registration.showNotification(
      cfg.title || '🐄 Günaydın! Kayıt & Süt Hatırlatması',
      {
        body: cfg.body || 'Bugünkü süt sağım ve hayvan kayıtlarını güncellemeyi unutmayın.',
        icon: getNotificationIconUrl(),
        tag: `farm-morning-${todayStr}`,
        renotify: true,
        vibrate: [200, 100, 200],
        data: { url: cfg.url || './index.html#milk', type: 'morning' }
      }
    );

    if (typeof self.registration.setAppBadge === 'function') {
      self.registration.setAppBadge(1).catch(() => {});
    }

    await writeFarmSetting('morningReminder', { ...cfg, lastSentDate: todayStr });
  })());
});
