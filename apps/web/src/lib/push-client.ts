import { api } from './api';
import { isNativeApp } from './native';

function base64UrlToUint8Array(base64Url: string): Uint8Array {
  const cleaned = base64Url.trim().replace(/-/g, '+').replace(/_/g, '/');
  const padded = cleaned.padEnd(Math.ceil(cleaned.length / 4) * 4, '=');
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function isWebPushSupported(): boolean {
  if (typeof window === 'undefined' || isNativeApp()) return false;
  return (
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window &&
    window.isSecureContext
  );
}

export async function getActivePushSubscription(): Promise<PushSubscription | null> {
  if (!isWebPushSupported()) return null;
  try {
    const reg = await navigator.serviceWorker.ready;
    return await reg.pushManager.getSubscription();
  } catch {
    return null;
  }
}

export async function subscribeWebPush(vapidPublicKey: string): Promise<PushSubscription> {
  if (!isWebPushSupported()) {
    throw new Error('此瀏覽器不支援 Web Push（iPhone 請先透過 Safari 加入主畫面再開啟）');
  }

  const permission =
    Notification.permission === 'granted'
      ? 'granted'
      : await Notification.requestPermission();
  if (permission !== 'granted') {
    throw new Error('未授與系統通知權限，請於裝置設定開啟通知');
  }

  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    const keyBytes = base64UrlToUint8Array(vapidPublicKey);
    const appServerKey = new Uint8Array(keyBytes.byteLength);
    appServerKey.set(keyBytes);
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: appServerKey.buffer,
    });
  }

  const json = sub.toJSON();
  const p256dh = json.keys?.p256dh;
  const auth = json.keys?.auth;
  if (!sub.endpoint || !p256dh || !auth) {
    throw new Error('瀏覽器未回傳完整的推播加密金鑰');
  }

  await api.subscribePush({
    endpoint: sub.endpoint,
    keys: { p256dh, auth },
    userAgent: navigator.userAgent.slice(0, 250),
  });

  return sub;
}

export async function unsubscribeWebPush(): Promise<void> {
  const sub = await getActivePushSubscription();
  if (!sub) return;
  const endpoint = sub.endpoint;
  await sub.unsubscribe().catch(() => {});
  await api.unsubscribePush({ endpoint }).catch(() => {});
}
