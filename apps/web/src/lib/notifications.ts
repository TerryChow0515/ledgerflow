import { getHkDateParts, type DashboardSummaryDto } from '@ledgerflow/shared';
import {
  isNativeApp,
  nativePrefs,
  requestNativeLocalNotificationPermission,
  syncNativeLocalReminders,
} from './native';

const DAILY_REMINDER_KEY = 'ledgerflow-daily-reminder-v1';
const LAST_NOTIFIED_DATE_KEY = 'ledgerflow-last-notified-date-v1';

interface NavigatorBadgeApi {
  setAppBadge?: (contents?: number) => Promise<void>;
  clearAppBadge?: () => Promise<void>;
}

export function syncAppBadgeCount(count: number): void {
  if (typeof navigator === 'undefined') return;
  try {
    const nav = navigator as unknown as NavigatorBadgeApi;
    const safeCount = Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : 0;
    if (safeCount <= 0) {
      if (typeof nav.clearAppBadge === 'function') {
        void nav.clearAppBadge().catch(() => {});
      }
    } else if (typeof nav.setAppBadge === 'function') {
      void nav.setAppBadge(safeCount).catch(() => {});
    }
  } catch {
    // 忽略不支援 App Badge API 的瀏覽器環境
  }
}

export function getDailyReminderEnabled(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(DAILY_REMINDER_KEY) === '1';
  } catch {
    return false;
  }
}

export function setDailyReminderEnabled(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  if (enabled) {
    void nativePrefs.set(DAILY_REMINDER_KEY, '1');
  } else {
    void nativePrefs.remove(DAILY_REMINDER_KEY);
  }
}

export async function requestNotificationPermissionIfNeeded(): Promise<
  NotificationPermission | 'unsupported'
> {
  if (isNativeApp()) {
    const granted = await requestNativeLocalNotificationPermission();
    return granted ? 'granted' : 'denied';
  }
  if (typeof window === 'undefined' || typeof Notification === 'undefined') {
    return 'unsupported';
  }
  if (Notification.permission === 'granted' || Notification.permission === 'denied') {
    return Notification.permission;
  }
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
}

export function notifyPendingSummaryOnce(summary: DashboardSummaryDto): void {
  const enabled = getDailyReminderEnabled();

  // 原生 Capacitor iOS App：永遠將最新提醒同步至本機排程通知（離線亦準時響鈴）
  if (isNativeApp()) {
    void syncNativeLocalReminders(summary, enabled);
    return;
  }

  if (typeof window === 'undefined' || typeof Notification === 'undefined') return;
  if (!enabled) return;
  if (Notification.permission !== 'granted') return;

  const todayKey = getHkDateParts().dateKey;
  try {
    if (window.localStorage.getItem(LAST_NOTIFIED_DATE_KEY) === todayKey) {
      return;
    }
  } catch {
    return;
  }

  const parts: string[] = [];
  if (summary.pendingReviewCount > 0) {
    parts.push(`${summary.pendingReviewCount} 筆待確認交易`);
  }
  const aaOpenCount = summary.aaReceivablesSummary?.openCount ?? 0;
  if (aaOpenCount > 0) {
    parts.push(`${aaOpenCount} 筆 AA 待收款`);
  }
  const ccDueCount = summary.alerts.filter((a) => a.type === 'CREDIT_CARD_DUE').length;
  if (ccDueCount > 0) {
    parts.push(`${ccDueCount} 張信用卡即將到期`);
  }

  if (parts.length === 0) {
    return;
  }

  try {
    window.localStorage.setItem(LAST_NOTIFIED_DATE_KEY, todayKey);
  } catch {
    return;
  }

  const title = '智帳通 LedgerFlow 每日提醒';
  const options: NotificationOptions = {
    body: `今日尚有：${parts.join('、')}`,
    icon: `${import.meta.env.BASE_URL}icon-192.png`,
    tag: `ledgerflow-daily-${todayKey}`,
  };

  // 優先透過 Service Worker 顯示（相容 iOS 16.4+ PWA，不會因主執行緒禁止 new Notification() 失敗）
  if ('serviceWorker' in navigator) {
    void navigator.serviceWorker.ready
      .then((reg) => reg.showNotification(title, options))
      .catch(() => {
        try {
          new Notification(title, options);
        } catch {
          // ignore
        }
      });
    return;
  }

  try {
    new Notification(title, options);
  } catch {
    // ignore
  }
}
