import { Hono } from 'hono';
import { getHkBillingCycleByOffset } from '@ledgerflow/shared';
import { DEFAULT_PAYDAY_OF_MONTH } from '../../db/seed-data.js';
import type { RouteEnv } from './transactions.js';
import type { AppRuntimeConfig } from '../middleware/auth.js';
import { createAccessAuthMiddleware } from '../middleware/auth.js';
import { computeDashboardSummary } from '../services/metrics.js';
import {
  computeAnnualSummary,
  computeDashboardAnalytics,
  computeTagBreakdownInRange,
} from '../services/analytics.js';

export function createDashboardRoutes(getConfig: (c: any) => AppRuntimeConfig) {
  const router = new Hono<RouteEnv>();
  const accessAuth = createAccessAuthMiddleware(getConfig);

  // GET /api/dashboard/summary
  router.get('/summary', accessAuth, async (c) => {
    const db = c.get('db');
    const summary = await computeDashboardSummary(db);
    return c.json(summary, 200);
  });

  // GET /api/dashboard/analytics?cycleOffset=0
  router.get('/analytics', accessAuth, async (c) => {
    const db = c.get('db');
    const rawOffset = c.req.query('cycleOffset');
    let cycleOffset = 0;
    if (rawOffset !== undefined && rawOffset.trim() !== '') {
      const parsed = Number(rawOffset);
      if (!Number.isInteger(parsed)) {
        return c.json({ error: 'cycleOffset 必須為整數（例如 0、-1、-2）' }, 400);
      }
      cycleOffset = parsed;
    }
    const analytics = await computeDashboardAnalytics(db, cycleOffset);
    return c.json(analytics, 200);
  });

  // GET /api/dashboard/annual?endOffset=0
  router.get('/annual', accessAuth, async (c) => {
    const db = c.get('db');
    const rawOffset = c.req.query('endOffset');
    let endOffset = 0;
    if (rawOffset !== undefined && rawOffset.trim() !== '') {
      const parsed = Number(rawOffset);
      if (!Number.isInteger(parsed)) {
        return c.json({ error: 'endOffset 必須為整數（例如 0、-1、-12）' }, 400);
      }
      endOffset = parsed;
    }
    const annual = await computeAnnualSummary(db, endOffset);
    return c.json(annual, 200);
  });

  // GET /api/dashboard/tags?cycleOffset=0 (cycleOffset 省略時回傳全部歷史累計)
  router.get('/tags', accessAuth, async (c) => {
    const db = c.get('db');
    const rawOffset = c.req.query('cycleOffset');
    if (rawOffset !== undefined && rawOffset.trim() !== '') {
      const parsed = Number(rawOffset);
      if (!Number.isInteger(parsed)) {
        return c.json({ error: 'cycleOffset 必須為整數（例如 0、-1、-2）' }, 400);
      }
      const safeOffset = Math.max(-24, Math.min(0, Math.trunc(parsed)));
      const settingsRes = await db.query<{ payday_of_month: number }>(
        `SELECT payday_of_month FROM budget_settings WHERE id = 1 LIMIT 1`,
      );
      const paydayOfMonth = Number(settingsRes.rows[0]?.payday_of_month ?? DEFAULT_PAYDAY_OF_MONTH);
      const cycle = getHkBillingCycleByOffset(paydayOfMonth, safeOffset);
      const tags = await computeTagBreakdownInRange(db, cycle.startIso, cycle.endExclusiveIso);
      return c.json({ tags }, 200);
    }

    const tags = await computeTagBreakdownInRange(db);
    return c.json({ tags }, 200);
  });

  return router;
}
