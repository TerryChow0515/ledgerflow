import { Hono } from 'hono';
import {
  DEFAULT_FX_RATES_TO_HKD,
  SUPPORTED_CURRENCIES,
  type FxRatesResponseDto,
} from '@ledgerflow/shared';
import type { RouteEnv } from './transactions.js';
import type { AppRuntimeConfig } from '../middleware/auth.js';
import { createAccessAuthMiddleware } from '../middleware/auth.js';

const CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 小時記憶體快取
let cachedRates: { expiresAt: number; payload: FxRatesResponseDto } | null = null;

export async function fetchLiveRatesToHkd(): Promise<FxRatesResponseDto> {
  const now = Date.now();
  if (cachedRates && now < cachedRates.expiresAt) {
    return cachedRates.payload;
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    try {
      const res = await fetch('https://open.er-api.com/v6/latest/HKD', {
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as {
        result?: string;
        rates?: Record<string, number>;
        time_last_update_utc?: string;
      };

      if (json.result === 'success' && json.rates) {
        const ratesToHkd: Record<string, number> = { HKD: 1 };
        for (const cur of SUPPORTED_CURRENCIES) {
          if (cur.code === 'HKD') continue;
          const hkdToForeign = json.rates[cur.code];
          if (typeof hkdToForeign === 'number' && Number.isFinite(hkdToForeign) && hkdToForeign > 0) {
            // 1 外幣 = (1 / hkdToForeign) HKD，保留 6 位有效小數
            ratesToHkd[cur.code] = Math.round((1 / hkdToForeign) * 1_000_000) / 1_000_000;
          } else {
            ratesToHkd[cur.code] = cur.defaultRateToHkd;
          }
        }
        const payload: FxRatesResponseDto = {
          base: 'HKD',
          source: 'live',
          updatedAt: json.time_last_update_utc
            ? new Date(json.time_last_update_utc).toISOString()
            : new Date().toISOString(),
          ratesToHkd,
        };
        cachedRates = { expiresAt: now + CACHE_TTL_MS, payload };
        return payload;
      }
    } finally {
      clearTimeout(timer);
    }
  } catch {
    // 離線或限流時無痛降級至內建香港參考匯率
  }

  return {
    base: 'HKD',
    source: 'fallback',
    updatedAt: new Date().toISOString(),
    ratesToHkd: { ...DEFAULT_FX_RATES_TO_HKD },
  };
}

export function createFxRoutes(getConfig: (c: any) => AppRuntimeConfig) {
  const router = new Hono<RouteEnv>();
  const accessAuth = createAccessAuthMiddleware(getConfig);

  // GET /api/fx/rates
  router.get('/rates', accessAuth, async (c) => {
    const payload = await fetchLiveRatesToHkd();
    c.header('Cache-Control', 'private, max-age=3600');
    return c.json(payload, 200);
  });

  return router;
}
