import { Hono } from 'hono';
import { z } from 'zod';
import {
  createAaReceivableSchema,
  settleAaReceivableSchema,
  updateAaReceivableSchema,
} from '@ledgerflow/shared';
import type { RouteEnv } from './transactions.js';
import type { AppRuntimeConfig } from '../middleware/auth.js';
import { createAccessAuthMiddleware } from '../middleware/auth.js';
import {
  createAaReceivable,
  deleteAaReceivable,
  listAaReceivables,
  settleAaReceivable,
  updateAaReceivable,
} from '../services/aa-receivables.js';

const uuidParamSchema = z.string().uuid();
const statusQuerySchema = z.enum(['open', 'settled', 'all']).optional().default('all');

export function createAaReceivablesRoutes(getConfig: (c: any) => AppRuntimeConfig) {
  const router = new Hono<RouteEnv>();
  const accessAuth = createAccessAuthMiddleware(getConfig);

  // GET /api/aa-receivables (?status=open|settled|all)
  router.get('/', accessAuth, async (c) => {
    const statusParsed = statusQuerySchema.safeParse(c.req.query('status'));
    if (!statusParsed.success) {
      return c.json({ error: '無效的狀態篩選參數 (僅支援 open、settled、all)' }, 400);
    }

    const db = c.get('db');
    const result = await listAaReceivables(db, statusParsed.data);
    return c.json(result, 200);
  });

  // POST /api/aa-receivables
  router.post('/', accessAuth, async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = createAaReceivableSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        {
          error: parsed.error.issues[0]?.message ?? 'AA 待收款參數格式錯誤',
          details: parsed.error.flatten(),
        },
        400,
      );
    }

    const db = c.get('db');
    const result = await createAaReceivable(db, parsed.data);
    return c.json(result, 201);
  });

  // PATCH /api/aa-receivables/:id
  router.patch('/:id', accessAuth, async (c) => {
    const idCheck = uuidParamSchema.safeParse(c.req.param('id'));
    if (!idCheck.success) {
      return c.json({ error: '無效的 AA 待收款識別碼格式 (UUID)' }, 400);
    }

    const body = await c.req.json().catch(() => null);
    const parsed = updateAaReceivableSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        {
          error: parsed.error.issues[0]?.message ?? 'AA 待收款更新格式錯誤',
          details: parsed.error.flatten(),
        },
        400,
      );
    }

    const db = c.get('db');
    const result = await updateAaReceivable(db, idCheck.data, parsed.data);
    return c.json(result, 200);
  });

  // POST /api/aa-receivables/:id/settle
  router.post('/:id/settle', accessAuth, async (c) => {
    const idCheck = uuidParamSchema.safeParse(c.req.param('id'));
    if (!idCheck.success) {
      return c.json({ error: '無效的 AA 待收款識別碼格式 (UUID)' }, 400);
    }

    const body = await c.req.json().catch(() => null);
    const parsed = settleAaReceivableSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        {
          error: parsed.error.issues[0]?.message ?? 'AA 收款入帳參數格式錯誤',
          details: parsed.error.flatten(),
        },
        400,
      );
    }

    const db = c.get('db');
    const result = await settleAaReceivable(db, idCheck.data, parsed.data);
    return c.json(result, 200);
  });

  // DELETE /api/aa-receivables/:id
  router.delete('/:id', accessAuth, async (c) => {
    const idCheck = uuidParamSchema.safeParse(c.req.param('id'));
    if (!idCheck.success) {
      return c.json({ error: '無效的 AA 待收款識別碼格式 (UUID)' }, 400);
    }

    const db = c.get('db');
    const result = await deleteAaReceivable(db, idCheck.data);
    return c.json(result, 200);
  });

  return router;
}
