import { Hono } from 'hono';
import { z } from 'zod';
import {
  createSinkingFundSchema,
  sinkingFundTransactionSchema,
  updateSinkingFundSchema,
} from '@ledgerflow/shared';
import type { RouteEnv } from './transactions.js';
import type { AppRuntimeConfig } from '../middleware/auth.js';
import { createAccessAuthMiddleware } from '../middleware/auth.js';
import {
  createSinkingFund,
  deleteSinkingFund,
  listSinkingFunds,
  recordSinkingFundEvent,
  updateSinkingFund,
} from '../services/sinking-funds.js';

const uuidParamSchema = z.string().uuid();

export function createSinkingFundsRoutes(getConfig: (c: any) => AppRuntimeConfig) {
  const router = new Hono<RouteEnv>();
  const accessAuth = createAccessAuthMiddleware(getConfig);

  // GET /api/sinking-funds
  router.get('/', accessAuth, async (c) => {
    const db = c.get('db');
    const result = await listSinkingFunds(db, {
      includeInactive: true,
      includeRecentEvents: true,
    });
    return c.json(result, 200);
  });

  // POST /api/sinking-funds
  router.post('/', accessAuth, async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = createSinkingFundSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        {
          error: parsed.error.issues[0]?.message ?? '儲蓄罐參數格式錯誤',
          details: parsed.error.flatten(),
        },
        400,
      );
    }

    const db = c.get('db');
    const result = await createSinkingFund(db, parsed.data);
    return c.json(result, 201);
  });

  // PATCH /api/sinking-funds/:id
  router.patch('/:id', accessAuth, async (c) => {
    const idCheck = uuidParamSchema.safeParse(c.req.param('id'));
    if (!idCheck.success) {
      return c.json({ error: '無效的儲蓄罐識別碼格式 (UUID)' }, 400);
    }

    const body = await c.req.json().catch(() => null);
    const parsed = updateSinkingFundSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        {
          error: parsed.error.issues[0]?.message ?? '儲蓄罐更新格式錯誤',
          details: parsed.error.flatten(),
        },
        400,
      );
    }

    const db = c.get('db');
    const result = await updateSinkingFund(db, idCheck.data, parsed.data);
    return c.json(result, 200);
  });

  // POST /api/sinking-funds/:id/events
  router.post('/:id/events', accessAuth, async (c) => {
    const idCheck = uuidParamSchema.safeParse(c.req.param('id'));
    if (!idCheck.success) {
      return c.json({ error: '無效的儲蓄罐識別碼格式 (UUID)' }, 400);
    }

    const body = await c.req.json().catch(() => null);
    const parsed = sinkingFundTransactionSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        {
          error: parsed.error.issues[0]?.message ?? '儲蓄罐存入／提取參數格式錯誤',
          details: parsed.error.flatten(),
        },
        400,
      );
    }

    const db = c.get('db');
    const result = await recordSinkingFundEvent(db, idCheck.data, parsed.data);
    return c.json(result, 201);
  });

  // DELETE /api/sinking-funds/:id
  router.delete('/:id', accessAuth, async (c) => {
    const idCheck = uuidParamSchema.safeParse(c.req.param('id'));
    if (!idCheck.success) {
      return c.json({ error: '無效的儲蓄罐識別碼格式 (UUID)' }, 400);
    }

    const db = c.get('db');
    const result = await deleteSinkingFund(db, idCheck.data);
    return c.json(result, 200);
  });

  return router;
}
