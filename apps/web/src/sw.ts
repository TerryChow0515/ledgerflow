/// <reference lib="webworker" />
import { clientsClaim } from 'workbox-core';
import { cleanupOutdatedCaches, matchPrecache, precacheAndRoute } from 'workbox-precaching';

declare const self: ServiceWorkerGlobalScope & {
  __WB_MANIFEST: Array<{ url: string; revision: string | null }>;
};

clientsClaim();
cleanupOutdatedCaches();

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    void self.skipWaiting();
  }
});

// v3.0 零後端 Local-First：完整快取所有靜態資源與 index.html，地鐵斷網冷啟動亦可 0ms 秒開
precacheAndRoute(self.__WB_MANIFEST);

const SHARE_IDB_NAME = 'ledgerflow-share-inbox-v1';
const SHARE_STORE = 'items';

function saveSharedPayloadInSw(payload: {
  id: string;
  createdAtMs: number;
  text: string;
  files: Array<{ name: string; type: string; blob: Blob }>;
}): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = self.indexedDB.open(SHARE_IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(SHARE_STORE)) {
        db.createObjectStore(SHARE_STORE, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction(SHARE_STORE, 'readwrite');
      tx.objectStore(SHARE_STORE).put(payload);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error);
      };
    };
    req.onerror = () => reject(req.error);
  });
}

self.addEventListener('fetch', (event) => {
  // v8.0 PWA Web Share Target：接收手機系統「分享 → 智帳通」傳入的 PDF 月結單／收據截圖／CSV，純本機寫入 IndexedDB 後導向主畫面
  if (event.request.method === 'POST' && typeof event.request.url === 'string') {
    let isShareTarget = false;
    try {
      const reqUrl = new URL(event.request.url, self.registration?.scope || 'https://localhost/');
      isShareTarget = reqUrl.searchParams.get('share-target') === '1';
    } catch {
      isShareTarget = false;
    }
    if (isShareTarget) {
      event.respondWith(
        (async () => {
          try {
            const formData = await event.request.formData();
            const rawFiles = formData.getAll('files');
            const files: Array<{ name: string; type: string; blob: Blob }> = [];
            for (const entry of rawFiles) {
              if (entry instanceof Blob) {
                const fileName =
                  'name' in entry && typeof entry.name === 'string' ? entry.name : 'shared-file';
                files.push({
                  name: fileName,
                  type: entry.type || 'application/octet-stream',
                  blob: entry,
                });
              }
            }
            const title = String(formData.get('title') ?? '').trim();
            const text = String(formData.get('text') ?? '').trim();
            const sharedUrl = String(formData.get('url') ?? '').trim();
            const combinedText = [title, text, sharedUrl].filter(Boolean).join(' ');

            if (files.length > 0 || combinedText) {
              await saveSharedPayloadInSw({
                id: `share_${Date.now()}`,
                createdAtMs: Date.now(),
                text: combinedText,
                files,
              });
              const clients = await self.clients.matchAll({
                type: 'window',
                includeUncontrolled: true,
              });
              for (const client of clients) {
                client.postMessage({ type: 'LEDGERFLOW_SHARED_FILES_READY' });
              }
            }
          } catch {
            // ignore malformed share payload
          }
          return Response.redirect(new URL('?shared=1', self.registration.scope).href, 303);
        })(),
      );
      return;
    }
  }

  // v9.0: version.json 永遠直連伺服器檢查更新，不進入任何快取
  if (event.request.method === 'GET') {
    try {
      const reqUrl = new URL(event.request.url);
      if (reqUrl.origin === self.location.origin && reqUrl.pathname.endsWith('/version.json')) {
        return;
      }
      const isSameOriginAsset =
        reqUrl.origin === self.location.origin &&
        /\/assets\/.*\.(?:js|mjs|wasm|png|woff2)$/i.test(reqUrl.pathname);
      if (isSameOriginAsset) {
        event.respondWith(
          (async () => {
            const cache = await caches.open('ledgerflow-runtime-assets-v1');
            const cached = await cache.match(event.request);
            if (cached) return cached;
            const res = await fetch(event.request);
            if (res.ok) {
              void cache.put(event.request, res.clone());
            }
            return res;
          })(),
        );
        return;
      }
    } catch {
      // fall through
    }
  }

  if (event.request.mode === 'navigate') {
    event.respondWith(
      (async () => {
        const controller = new AbortController();
        const timer = self.setTimeout(() => controller.abort(), 2500);
        try {
          // v9.0: 使用 cache: 'no-cache' 讓普通 reload 亦會向伺服器驗證 ETag，避免卡在 GitHub Pages 10 分鐘 HTTP 快取
          const response = await fetch(event.request, {
            signal: controller.signal,
            cache: 'no-cache',
          });
          if (response.ok) return response;
        } catch {
          // 逾時或斷網，改回傳離線預快取
        } finally {
          self.clearTimeout(timer);
        }
        const scopeIndexPath = new URL('index.html', self.registration.scope).pathname;
        const cached =
          (await matchPrecache(scopeIndexPath)) ??
          (await matchPrecache('index.html')) ??
          (await matchPrecache('/index.html'));
        if (cached) return cached;
        return new Response('離線載入失敗，請恢復連線後重試', { status: 503 });
      })(),
    );
  }
});

interface IncomingPushData {
  title?: string;
  body?: string;
  tag?: string;
  url?: string;
  badgeCount?: number;
}

self.addEventListener('push', (event) => {
  let payload: IncomingPushData = {};
  if (event.data) {
    try {
      payload = event.data.json() as IncomingPushData;
    } catch {
      payload = { body: event.data.text() };
    }
  }

  const title = payload.title || '智帳通 LedgerFlow 提醒';
  const body = payload.body || '你有新的帳務待辦事項需要檢視。';
  const tag = payload.tag || 'ledgerflow-push';
  const url = payload.url || self.registration.scope || '/';

  const showTask = (async () => {
    try {
      const nav = self.navigator as unknown as {
        setAppBadge?: (count?: number) => Promise<void>;
      };
      if (typeof payload.badgeCount === 'number' && typeof nav.setAppBadge === 'function') {
        await nav.setAppBadge(Math.max(0, Math.trunc(payload.badgeCount)));
      }
    } catch {
      // ignore unsupported badge API
    }

    const iconUrl = new URL('icon-192.png', self.registration.scope).href;
    await self.registration.showNotification(title, {
      body,
      icon: iconUrl,
      badge: iconUrl,
      tag,
      data: { url },
    });
  })();

  event.waitUntil(showTask);
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const rawData = event.notification.data as { url?: string } | undefined;
  const scope = self.registration.scope || '/';
  let targetUrl = scope;
  try {
    const candidate = new URL(rawData?.url || scope, scope);
    if (candidate.origin === new URL(scope).origin) targetUrl = candidate.href;
  } catch {
    // keep scope
  }

  const focusOrOpen = (async () => {
    const windowClients = await self.clients.matchAll({
      type: 'window',
      includeUncontrolled: true,
    });
    for (const client of windowClients) {
      if ('focus' in client) {
        await client.focus();
        if ('navigate' in client && targetUrl !== '/') {
          await client.navigate(targetUrl).catch(() => {});
        }
        return;
      }
    }
    if (self.clients.openWindow) {
      await self.clients.openWindow(targetUrl);
    }
  })();

  event.waitUntil(focusOrOpen);
});

self.addEventListener('sync', (event: Event) => {
  const syncEvent = event as Event & { tag?: string; waitUntil?: (p: Promise<unknown>) => void };
  if (syncEvent.tag !== 'ledgerflow-sync-queue' || !syncEvent.waitUntil) return;

  const notifyClients = (async () => {
    const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of clients) {
      client.postMessage({ type: 'LEDGERFLOW_TRIGGER_SYNC' });
    }
  })();

  syncEvent.waitUntil(notifyClients);
});
