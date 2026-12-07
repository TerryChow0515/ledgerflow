import type { DbClient } from '../db/types.js';
import { computeDashboardSummary } from './metrics.js';
import { materializeDueRecurringEntries } from './recurring.js';
import { dispatchPushToAllSubscribers, type VapidConfig } from './web-push.js';

export interface DailyCronResult {
  dateKey: string;
  recurringGeneratedCount: number;
  notificationNeeded: boolean;
  pushSent: number;
  pushFailed: number;
  pushRemoved: number;
}

/**
 * 每日香港時間 09:00 AM (UTC 01:00) 由 Cloudflare Worker Cron Trigger 自動執行：
 * 1. 自動生成已到期的固定帳單／訂閱待確認分錄；
 * 2. 檢查待確認收件匣、AA 待收款與信用卡臨近到期／異常提醒；
 * 3. 若已設定 VAPID 金鑰且有未處理事項，向所有已訂閱裝置發送加密 Web Push（每日每個訂閱最多 1 次）。
 */
export async function runDailyCronJob(
  db: DbClient,
  vapid: VapidConfig | null,
  options?: {
    now?: Date;
    fetchImpl?: typeof fetch;
  },
): Promise<DailyCronResult> {
  const now = options?.now ?? new Date();
  const matResult = await materializeDueRecurringEntries(db, now);
  const summary = await computeDashboardSummary(db, now);

  const parts: string[] = [];
  if (summary.pendingReviewCount > 0) {
    parts.push(`${summary.pendingReviewCount} 筆待確認交易`);
  }
  const aaOpenCount = summary.aaReceivablesSummary?.openCount ?? 0;
  if (aaOpenCount > 0) {
    parts.push(`${aaOpenCount} 筆 AA 待收款`);
  }
  const ccDueAlerts = summary.alerts.filter((a) => a.type === 'CREDIT_CARD_DUE');
  if (ccDueAlerts.length > 0) {
    parts.push(`${ccDueAlerts.length} 張信用卡即將到期`);
  }

  const notificationNeeded = parts.length > 0;
  if (!notificationNeeded || !vapid) {
    return {
      dateKey: summary.asOfHkDate,
      recurringGeneratedCount: matResult.generatedCount,
      notificationNeeded,
      pushSent: 0,
      pushFailed: 0,
      pushRemoved: 0,
    };
  }

  const title =
    ccDueAlerts.length > 0 ? '智帳通提醒：信用卡還款臨近' : '智帳通 LedgerFlow 每日財務提醒';
  const body = `今日尚有：${parts.join('、')}。點擊立即處理。`;
  const url = summary.pendingReviewCount > 0 ? '/?tab=review' : '/';

  const dispatch = await dispatchPushToAllSubscribers(
    db,
    {
      title,
      body,
      tag: `ledgerflow-daily-${summary.asOfHkDate}`,
      url,
      badgeCount: summary.pendingReviewCount + aaOpenCount,
    },
    vapid,
    {
      dedupeDateKey: summary.asOfHkDate,
      fetchImpl: options?.fetchImpl,
    },
  );

  return {
    dateKey: summary.asOfHkDate,
    recurringGeneratedCount: matResult.generatedCount,
    notificationNeeded,
    pushSent: dispatch.sent,
    pushFailed: dispatch.failed,
    pushRemoved: dispatch.removed,
  };
}
