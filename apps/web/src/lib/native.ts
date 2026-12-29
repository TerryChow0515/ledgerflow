import { Capacitor, registerPlugin } from '@capacitor/core';
import { App as CapApp } from '@capacitor/app';
import { Camera, CameraResultType, CameraSource } from '@capacitor/camera';
import { Haptics, ImpactStyle, NotificationType } from '@capacitor/haptics';
import { LocalNotifications } from '@capacitor/local-notifications';
import { Network } from '@capacitor/network';
import { Preferences } from '@capacitor/preferences';
import { StatusBar, Style } from '@capacitor/status-bar';
import { NativeBiometric } from '@capgo/capacitor-native-biometric';
import type { DashboardSummaryDto } from '@ledgerflow/shared';

export type NativePlatform = 'ios' | 'android' | 'web';

export function isNativeApp(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

export function getNativePlatform(): NativePlatform {
  try {
    const p = Capacitor.getPlatform();
    if (p === 'ios' || p === 'android') return p;
  } catch {
    // ignore
  }
  return 'web';
}

/**
 * 敏感字串（如 AI API Key）的原生安全儲存：iOS 使用 Keychain、Android 使用 Keystore 加密，
 * 不會進入 UserDefaults / localStorage。僅在原生 App 可用。
 */
const NATIVE_SECRET_SERVER_PREFIX = 'hk.ledgerflow.app.secret.';

export const nativeSecrets = {
  isAvailable(): boolean {
    return isNativeApp();
  },

  async get(name: string): Promise<string | null> {
    if (!isNativeApp()) return null;
    try {
      const res = await NativeBiometric.getCredentials({ server: `${NATIVE_SECRET_SERVER_PREFIX}${name}` });
      return res.password || null;
    } catch {
      return null;
    }
  },

  async set(name: string, value: string): Promise<boolean> {
    if (!isNativeApp()) return false;
    try {
      await NativeBiometric.setCredentials({
        username: name,
        password: value,
        server: `${NATIVE_SECRET_SERVER_PREFIX}${name}`,
      });
      return true;
    } catch {
      return false;
    }
  },

  async remove(name: string): Promise<void> {
    if (!isNativeApp()) return;
    try {
      await NativeBiometric.deleteCredentials({ server: `${NATIVE_SECRET_SERVER_PREFIX}${name}` });
    } catch {
      // 不存在時忽略
    }
  },
};

export const nativePrefs = {
  async get(key: string): Promise<string | null> {
    if (isNativeApp()) {
      try {
        const res = await Preferences.get({ key });
        if (res.value !== null) return res.value;
      } catch {
        // fallback to localStorage
      }
    }
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  },

  async set(key: string, value: string): Promise<void> {
    try {
      window.localStorage.setItem(key, value);
    } catch {
      // ignore storage quota errors
    }
    if (isNativeApp()) {
      try {
        await Preferences.set({ key, value });
      } catch {
        // ignore
      }
    }
  },

  async remove(key: string): Promise<void> {
    try {
      window.localStorage.removeItem(key);
    } catch {
      // ignore
    }
    if (isNativeApp()) {
      try {
        await Preferences.remove({ key });
      } catch {
        // ignore
      }
    }
  },
};

export function triggerHaptic(kind: 'light' | 'medium' | 'success' | 'warning' = 'light'): void {
  if (!isNativeApp()) return;
  if (kind === 'success') {
    void Haptics.notification({ type: NotificationType.Success }).catch(() => {});
  } else if (kind === 'warning') {
    void Haptics.notification({ type: NotificationType.Warning }).catch(() => {});
  } else if (kind === 'medium') {
    void Haptics.impact({ style: ImpactStyle.Medium }).catch(() => {});
  } else {
    void Haptics.impact({ style: ImpactStyle.Light }).catch(() => {});
  }
}

export function syncNativeStatusBar(isDark: boolean): void {
  if (!isNativeApp()) return;
  void StatusBar.setStyle({ style: isDark ? Style.Dark : Style.Light }).catch(() => {});
}

/**
 * 原生 iOS／Android 相機與相簿收據拍攝（自動轉為 JPEG，避開 iOS HEIC 相容性問題）。
 * 於瀏覽器環境下回傳 null，讓呼叫端退回標準 <input type="file">。
 */
export async function captureReceiptNativeFile(): Promise<File | null> {
  if (!isNativeApp()) return null;

  const photo = await Camera.getPhoto({
    quality: 85,
    width: 1600,
    allowEditing: false,
    resultType: CameraResultType.Base64,
    source: CameraSource.Prompt,
    promptLabelHeader: '加入收據圖片',
    promptLabelPhoto: '從相簿選擇',
    promptLabelPicture: '立即拍照',
    promptLabelCancel: '取消',
  });

  if (!photo.base64String) return null;
  const binary = atob(photo.base64String);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const ext = (photo.format || 'jpeg').toLowerCase();
  const mime = ext === 'png' ? 'image/png' : 'image/jpeg';
  return new File([bytes], `receipt-${Date.now()}.${ext === 'png' ? 'png' : 'jpg'}`, {
    type: mime,
  });
}

export async function checkNativeBiometricAvailability(): Promise<{
  available: boolean;
  label: string;
}> {
  if (!isNativeApp()) {
    return { available: false, label: '密碼鎖' };
  }
  try {
    const res = await NativeBiometric.isAvailable();
    if (!res.isAvailable) {
      return { available: false, label: '裝置密碼' };
    }
    const bt = String(res.biometryType ?? '');
    if (bt === '2' || bt.toLowerCase().includes('face')) {
      return { available: true, label: 'Face ID' };
    }
    if (bt === '1' || bt.toLowerCase().includes('touch') || bt.toLowerCase().includes('finger')) {
      return { available: true, label: 'Touch ID' };
    }
    return { available: true, label: '生物識別' };
  } catch {
    return { available: false, label: '密碼鎖' };
  }
}

export async function verifyNativeBiometric(reason = '解鎖智帳通 LedgerFlow'): Promise<boolean> {
  if (!isNativeApp()) return false;
  try {
    await NativeBiometric.verifyIdentity({
      reason,
      title: '智帳通安全解鎖',
      subtitle: '驗證身份以檢視個人帳務',
      useFallback: true,
    });
    triggerHaptic('success');
    return true;
  } catch {
    return false;
  }
}

const DAILY_LOCAL_NOTIF_ID = 9001;
const CC_DUE_LOCAL_NOTIF_ID = 9002;

export async function requestNativeLocalNotificationPermission(): Promise<boolean> {
  if (!isNativeApp()) return false;
  try {
    const status = await LocalNotifications.checkPermissions();
    if (status.display === 'granted') return true;
    const req = await LocalNotifications.requestPermissions();
    return req.display === 'granted';
  } catch {
    return false;
  }
}

/**
 * 原生 iOS 本地排程通知：即使 iPhone 完全離線或關閉 App，仍於每日香港時間 09:00 準時提醒。
 */
export async function syncNativeLocalReminders(
  summary: DashboardSummaryDto | null,
  enabled: boolean,
): Promise<void> {
  if (!isNativeApp()) return;
  try {
    await LocalNotifications.cancel({
      notifications: [{ id: DAILY_LOCAL_NOTIF_ID }, { id: CC_DUE_LOCAL_NOTIF_ID }],
    });

    if (!enabled) return;
    const perm = await LocalNotifications.checkPermissions();
    if (perm.display !== 'granted') return;

    const notifications: Array<{
      id: number;
      title: string;
      body: string;
      schedule: { on?: { hour: number; minute: number }; at?: Date; repeats?: boolean };
    }> = [
      {
        id: DAILY_LOCAL_NOTIF_ID,
        title: '智帳通 LedgerFlow 每日檢視',
        body: '花 10 秒核對今日消費同 Safe-to-Spend 額度，理財更輕鬆。',
        schedule: { on: { hour: 9, minute: 0 }, repeats: true },
      },
    ];

    const ccDueAlerts = (summary?.alerts ?? []).filter((a) => a.type === 'CREDIT_CARD_DUE');
    if (ccDueAlerts.length > 0) {
      const nextRemind = new Date();
      nextRemind.setHours(9, 15, 0, 0);
      if (nextRemind.getTime() <= Date.now()) {
        nextRemind.setDate(nextRemind.getDate() + 1);
      }
      notifications.push({
        id: CC_DUE_LOCAL_NOTIF_ID,
        title: '信用卡還款到期提醒',
        body: ccDueAlerts.map((a) => a.title).join('；'),
        schedule: { at: nextRemind },
      });
    }

    await LocalNotifications.schedule({ notifications });
  } catch {
    // ignore local notification scheduling errors
  }
}

export function subscribeNativeLifecycle(callbacks: {
  onResume?: () => void;
  onBackground?: () => void;
  onNetworkChange?: (connected: boolean) => void;
}): () => void {
  // UX-10: Web / PWA 瀏覽器亦支援 visibilitychange 生命週期，確保離開背景逾 60 秒自動上鎖與返回同步
  if (!isNativeApp()) {
    const cleanups: Array<() => void> = [];
    if (typeof document !== 'undefined' && (callbacks.onResume || callbacks.onBackground)) {
      const onVis = () => {
        if (document.visibilityState === 'hidden') {
          callbacks.onBackground?.();
        } else if (document.visibilityState === 'visible') {
          callbacks.onResume?.();
        }
      };
      document.addEventListener('visibilitychange', onVis);
      cleanups.push(() => document.removeEventListener('visibilitychange', onVis));
    }
    if (typeof window !== 'undefined' && callbacks.onNetworkChange) {
      const onOnline = () => callbacks.onNetworkChange?.(true);
      const onOffline = () => callbacks.onNetworkChange?.(false);
      window.addEventListener('online', onOnline);
      window.addEventListener('offline', onOffline);
      cleanups.push(() => {
        window.removeEventListener('online', onOnline);
        window.removeEventListener('offline', onOffline);
      });
    }
    return () => {
      for (const fn of cleanups) fn();
    };
  }
  const removers: Array<Promise<{ remove: () => Promise<void> }>> = [];

  if (callbacks.onResume || callbacks.onBackground) {
    removers.push(
      CapApp.addListener('appStateChange', (state) => {
        if (state.isActive) {
          callbacks.onResume?.();
        } else {
          callbacks.onBackground?.();
        }
      }),
    );
  }

  if (callbacks.onNetworkChange) {
    removers.push(
      Network.addListener('networkStatusChange', (status) => {
        callbacks.onNetworkChange?.(status.connected);
      }),
    );
  }

  return () => {
    for (const p of removers) {
      void p.then((h) => h.remove()).catch(() => {});
    }
  };
}

/**
 * UX-10: 監聽 Capacitor 原生自訂 URL Scheme（如 ledgerflow://?auto=1&...）喚醒事件。
 */
export function subscribeNativeAppUrlOpen(onUrlOpen: (url: string) => void): () => void {
  if (!isNativeApp()) return () => {};
  const handlePromise = CapApp.addListener('appUrlOpen', (event) => {
    if (event?.url) onUrlOpen(event.url);
  });
  return () => {
    void handlePromise.then((h) => h.remove()).catch(() => {});
  };
}

interface VisionOcrPluginInterface {
  recognizeText(options: { base64: string }): Promise<{ text: string }>;
}

let cachedVisionOcrPlugin: VisionOcrPluginInterface | null = null;
function getVisionOcrPlugin(): VisionOcrPluginInterface | null {
  if (cachedVisionOcrPlugin) return cachedVisionOcrPlugin;
  try {
    if (typeof registerPlugin === 'function') {
      cachedVisionOcrPlugin = registerPlugin<VisionOcrPluginInterface>('VisionOcr');
    }
  } catch {
    return null;
  }
  return cachedVisionOcrPlugin;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    parts.push(String.fromCharCode(...slice));
  }
  return btoa(parts.join(''));
}

/**
 * 呼叫 iOS 原生 Apple Vision（VNRecognizeTextRequest）進行 100% 本機離線高精度繁中/英文 OCR。
 * 非 iOS 原生環境或呼叫失敗時安全回傳 null，由呼叫端無縫退回 Tesseract WASM。
 */
export async function recognizeImageTextWithNativeVision(blob: Blob): Promise<string | null> {
  if (!isNativeApp() || getNativePlatform() !== 'ios') return null;
  const plugin = getVisionOcrPlugin();
  if (!plugin) return null;
  try {
    const buffer = await blob.arrayBuffer();
    const base64 = arrayBufferToBase64(buffer);
    if (!base64) return null;
    const res = await plugin.recognizeText({ base64 });
    const text = res?.text?.trim();
    return text || null;
  } catch {
    return null;
  }
}
