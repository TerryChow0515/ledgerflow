/// <reference lib="webworker" />
import { clientsClaim } from 'workbox-core';
import { cleanupOutdatedCaches, precacheAndRoute } from 'workbox-precaching';

declare const self: ServiceWorkerGlobalScope & {
  __WB_MANIFEST: Array<{ url: string; revision: string | null }>;
};

self.skipWaiting();
clientsClaim();
cleanupOutdatedCaches();

// 只快取靜態 JS/CSS/圖示（排除 index.html，避免 Cloudflare Access 302 登入重導向被攔截）
precacheAndRoute(self.__WB_MANIFEST);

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
  const url = payload.url || '/';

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

    await self.registration.showNotification(title, {
      body,
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      tag,
      data: { url },
    });
  })();

  event.waitUntil(showTask);
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const rawData = event.notification.data as { url?: string } | undefined;
  const targetUrl = rawData?.url || '/';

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
