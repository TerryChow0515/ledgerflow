/// <reference lib="webworker" />
import { clientsClaim } from 'workbox-core';
import { cleanupOutdatedCaches, matchPrecache, precacheAndRoute } from 'workbox-precaching';

declare const self: ServiceWorkerGlobalScope & {
  __WB_MANIFEST: Array<{ url: string; revision: string | null }>;
};

self.skipWaiting();
clientsClaim();
cleanupOutdatedCaches();

// v3.0 零後端 Local-First：完整快取所有靜態資源與 index.html，地鐵斷網冷啟動亦可 0ms 秒開
precacheAndRoute(self.__WB_MANIFEST);

self.addEventListener('fetch', (event) => {
  if (event.request.mode === 'navigate') {
    event.respondWith(
      (async () => {
        const controller = new AbortController();
        const timer = self.setTimeout(() => controller.abort(), 2500);
        try {
          const response = await fetch(event.request, { signal: controller.signal });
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
