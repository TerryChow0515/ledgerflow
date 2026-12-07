import { Hono } from 'hono';
import { pairDeviceSchema } from '@ledgerflow/shared';
import type { AppRuntimeConfig } from '../middleware/auth.js';
import { createAccessAuthMiddleware } from '../middleware/auth.js';
import {
  listDeviceTokens,
  pairNewDevice,
  revokeDeviceToken,
} from '../services/device-tokens.js';
import type { RouteEnv } from './transactions.js';

const DEFAULT_PUBLIC_API_ORIGIN = 'https://ledgerflow-api.terry-hk-app.workers.dev';

function resolvePublicApiOrigin(reqUrl: string, configuredOrigin?: string): string {
  if (configuredOrigin?.trim()) {
    return configuredOrigin.trim().replace(/\/+$/, '');
  }
  try {
    const parsed = new URL(reqUrl);
    if (
      parsed.hostname === 'localhost' ||
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname.endsWith('.workers.dev')
    ) {
      return parsed.origin;
    }
    // 透過 Pages Service Binding 存取時，原生 App 須直連 Worker API（不受 Cloudflare Access 網頁 302 攔截）
    if (parsed.hostname.endsWith('.pages.dev')) {
      return DEFAULT_PUBLIC_API_ORIGIN;
    }
    return parsed.origin;
  } catch {
    return DEFAULT_PUBLIC_API_ORIGIN;
  }
}

export function createDevicesRoutes(getConfig: (c: any) => AppRuntimeConfig) {
  const router = new Hono<RouteEnv>();
  const accessAuth = createAccessAuthMiddleware(getConfig);

  // GET /api/devices — 列出所有已配對裝置（僅回傳遮罩前綴，永不暴露明文 Token）
  router.get('/', accessAuth, async (c) => {
    const db = c.get('db');
    const devices = await listDeviceTokens(db);
    return c.json({ devices }, 200);
  });

  // POST /api/devices/pair — 產生全新 256-bit 原生 App 配對權杖（僅顯示一次）
  router.post('/pair', accessAuth, async (c) => {
    const rawBody = await c.req.json().catch(() => null);
    const parsed = pairDeviceSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { error: parsed.error.issues[0]?.message ?? '裝置配對資料格式錯誤' },
        400,
      );
    }

    const db = c.get('db');
    const cfg = getConfig(c);
    const apiBaseUrl = resolvePublicApiOrigin(c.req.url, cfg.publicApiBaseUrl);
    const result = await pairNewDevice(
      db,
      { name: parsed.data.name, platform: parsed.data.platform },
      apiBaseUrl,
    );
    return c.json(result, 201);
  });

  // DELETE /api/devices/:id — 立即撤銷遺失或不再使用的裝置權杖
  router.delete('/:id', accessAuth, async (c) => {
    const id = c.req.param('id')?.trim();
    if (!id || !/^[0-9a-fA-F-]{36}$/.test(id)) {
      return c.json({ error: '無效的裝置 ID' }, 400);
    }
    const db = c.get('db');
    const device = await revokeDeviceToken(db, id);
    return c.json({ revoked: true, device }, 200);
  });

  return router;
}
