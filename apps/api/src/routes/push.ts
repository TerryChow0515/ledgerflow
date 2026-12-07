import { Hono } from 'hono';
import { pushSubscribeSchema, pushUnsubscribeSchema } from '@ledgerflow/shared';
import type { AppRuntimeConfig } from '../middleware/auth.js';
import { createAccessAuthMiddleware } from '../middleware/auth.js';
import {
  countPushSubscriptions,
  deletePushSubscriptionByEndpoint,
  dispatchPushToAllSubscribers,
  upsertPushSubscription,
} from '../services/web-push.js';
import type { RouteEnv } from './transactions.js';

export function createPushRoutes(getConfig: (c: any) => AppRuntimeConfig) {
  const router = new Hono<RouteEnv>();
  const accessAuth = createAccessAuthMiddleware(getConfig);

  // GET /api/push/status — 取得 VAPID 公鑰與目前有效訂閱數
  router.get('/status', accessAuth, async (c) => {
    const db = c.get('db');
    const cfg = getConfig(c);
    const subscriptionCount = await countPushSubscriptions(db);
    const configured = Boolean(cfg.vapid?.publicKey && cfg.vapid?.privateKey);
    return c.json(
      {
        configured,
        publicKey: configured ? cfg.vapid!.publicKey : null,
        subscriptionCount,
      },
      200,
    );
  });

  // POST /api/push/subscribe — 註冊或更新瀏覽器／PWA Web Push 訂閱
  router.post('/subscribe', accessAuth, async (c) => {
    const rawBody = await c.req.json().catch(() => null);
    const parsed = pushSubscribeSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { error: parsed.error.issues[0]?.message ?? '推播訂閱資料格式無效' },
        400,
      );
    }
    const db = c.get('db');
    const row = await upsertPushSubscription(db, parsed.data);
    const subscriptionCount = await countPushSubscriptions(db);
    return c.json({ subscribed: true, id: row.id, subscriptionCount }, 201);
  });

  // DELETE /api/push/subscribe — 取消指定端點的 Web Push 訂閱
  router.delete('/subscribe', accessAuth, async (c) => {
    const rawBody = await c.req.json().catch(() => null);
    const parsed = pushUnsubscribeSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { error: parsed.error.issues[0]?.message ?? '請提供有效的推播端點 URL' },
        400,
      );
    }
    const db = c.get('db');
    const removed = await deletePushSubscriptionByEndpoint(db, parsed.data.endpoint);
    const subscriptionCount = await countPushSubscriptions(db);
    return c.json({ unsubscribed: removed, subscriptionCount }, 200);
  });

  // POST /api/push/test — 立即向所有已訂閱裝置發送測試推播，驗證關掉瀏覽器亦可收通知
  router.post('/test', accessAuth, async (c) => {
    const cfg = getConfig(c);
    if (!cfg.vapid?.publicKey || !cfg.vapid?.privateKey) {
      return c.json(
        { error: '伺服器尚未設定 VAPID_PUBLIC_KEY 與 VAPID_PRIVATE_KEY 推播金鑰' },
        503,
      );
    }
    const db = c.get('db');
    const result = await dispatchPushToAllSubscribers(
      db,
      {
        title: '智帳通 LedgerFlow 推播測試成功 🎉',
        body: '已啟用每日 09:00 背景推播（信用卡還款、固定帳單與待確認交易提醒）。',
        tag: `ledgerflow-test-${Date.now()}`,
        url: '/',
      },
      cfg.vapid,
    );
    return c.json(
      {
        ...result,
        message:
          result.sent > 0
            ? `已成功推播至 ${result.sent} 部裝置`
            : '目前沒有有效的推播訂閱裝置，請先啟用推播通知。',
      },
      200,
    );
  });

  return router;
}
