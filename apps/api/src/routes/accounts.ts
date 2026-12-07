import { Hono } from 'hono';
import { z } from 'zod';
import {
  createAccountSchema,
  reconcileAccountSchema,
  reorderAccountsSchema,
  updateAccountSchema,
} from '@ledgerflow/shared';
import type { RouteEnv } from './transactions.js';
import type { AppRuntimeConfig } from '../middleware/auth.js';
import { createAccessAuthMiddleware } from '../middleware/auth.js';
import {
  createAccount,
  deleteCategory,
  reconcileAccount,
  reorderAccounts,
  updateAccount,
} from '../services/ledger.js';

const uuidParamSchema = z.string().uuid();

export function createAccountsRoutes(getConfig: (c: any) => AppRuntimeConfig) {
  const router = new Hono<RouteEnv>();
  const accessAuth = createAccessAuthMiddleware(getConfig);

  // POST /api/accounts (新增資產或信用卡負債帳戶)
  router.post('/', accessAuth, async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = createAccountSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: '建立帳戶參數格式錯誤', details: parsed.error.flatten() },
        400,
      );
    }

    const db = c.get('db');
    const account = await createAccount(db, parsed.data);
    return c.json({ account }, 201);
  });

  // PUT /api/accounts/reorder (更新帳戶排序，必須註冊在 /:id 之前)
  router.put('/reorder', accessAuth, async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = reorderAccountsSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: '帳戶排序參數格式錯誤', details: parsed.error.flatten() },
        400,
      );
    }

    const db = c.get('db');
    await reorderAccounts(db, parsed.data.accountIds);
    return c.json({ ok: true }, 200);
  });

  // POST /api/accounts/:id/reconcile (一鍵餘額校準：支援權益調整或直接計入指定支出分類如「交通」)
  router.post('/:id/reconcile', accessAuth, async (c) => {
    const idCheck = uuidParamSchema.safeParse(c.req.param('id'));
    if (!idCheck.success) {
      return c.json({ error: '無效的帳戶識別碼格式 (UUID)' }, 400);
    }
    const accountId = idCheck.data;

    const body = await c.req.json().catch(() => null);
    const parsed = reconcileAccountSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: '餘額校準參數格式錯誤', details: parsed.error.flatten() },
        400,
      );
    }

    const db = c.get('db');
    const result = await reconcileAccount(
      db,
      accountId,
      parsed.data.actualBalanceCents,
      parsed.data.note,
      parsed.data.mode,
      parsed.data.expenseAccountId,
    );

    return c.json(result, 200);
  });

  // PATCH /api/accounts/:id (更新帳戶或分類屬性、圖示、封存/啟用)
  router.patch('/:id', accessAuth, async (c) => {
    const idCheck = uuidParamSchema.safeParse(c.req.param('id'));
    if (!idCheck.success) {
      return c.json({ error: '無效的帳戶識別碼格式 (UUID)' }, 400);
    }
    const accountId = idCheck.data;

    const body = await c.req.json().catch(() => null);
    const parsed = updateAccountSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: '更新帳戶參數格式錯誤', details: parsed.error.flatten() },
        400,
      );
    }

    const db = c.get('db');
    const account = await updateAccount(db, accountId, parsed.data);
    return c.json({ account }, 200);
  });

  // DELETE /api/accounts/:id (安全刪除支出分類：硬刪除、停用、或原子轉移交易紀錄)
  router.delete('/:id', accessAuth, async (c) => {
    const idCheck = uuidParamSchema.safeParse(c.req.param('id'));
    if (!idCheck.success) {
      return c.json({ error: '無效的帳戶識別碼格式 (UUID)' }, 400);
    }
    const accountId = idCheck.data;

    const rawMode = c.req.query('mode');
    if (rawMode !== undefined && rawMode !== 'disable' && rawMode !== 'reassign') {
      return c.json({ error: '無效的刪除模式 (僅支援 disable 或 reassign)' }, 400);
    }

    const rawReassignTo = c.req.query('reassignToAccountId');
    let reassignToAccountId: string | undefined;
    if (rawReassignTo !== undefined && rawReassignTo !== '') {
      const targetCheck = uuidParamSchema.safeParse(rawReassignTo);
      if (!targetCheck.success) {
        return c.json({ error: '無效的目標分類識別碼格式 (UUID)' }, 400);
      }
      reassignToAccountId = targetCheck.data;
    }

    const db = c.get('db');
    const result = await deleteCategory(db, accountId, {
      mode: rawMode,
      reassignToAccountId,
    });

    if ('conflict' in result) {
      return c.json(
        {
          error: result.error,
          usageCount: result.usageCount,
          requiresResolution: true,
        },
        409,
      );
    }

    return c.json(result, 200);
  });

  return router;
}
