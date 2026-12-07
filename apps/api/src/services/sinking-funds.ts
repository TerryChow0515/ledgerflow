import {
  toSafeCents,
  type CreateSinkingFundInput,
  type SinkingFundDto,
  type SinkingFundEventDto,
  type SinkingFundTransactionInput,
  type UpdateSinkingFundInput,
} from '@ledgerflow/shared';
import { DEFAULT_PAYDAY_OF_MONTH } from '../../db/seed-data.js';
import type { DbClient, DbExecutor } from '../db/types.js';
import { ApiError } from './ledger.js';

interface SinkingFundRow {
  id: string;
  name: string;
  icon: string;
  color: string;
  target_amount_cents: string;
  current_amount_cents: string;
  target_date: string | null;
  is_active: boolean;
  sort_order: number;
  created_at: string | Date;
  updated_at: string | Date;
}

interface SinkingFundEventRow {
  id: string;
  fund_id: string;
  event_type: 'contribution' | 'withdrawal';
  amount_cents: string;
  note: string | null;
  created_at: string | Date;
}

function mapEventRow(row: SinkingFundEventRow): SinkingFundEventDto {
  return {
    id: row.id,
    fundId: row.fund_id,
    eventType: row.event_type,
    amountCents: toSafeCents(row.amount_cents),
    note: row.note ?? null,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

function mapFundRow(row: SinkingFundRow, recentEvents?: SinkingFundEventDto[]): SinkingFundDto {
  const targetAmountCents = toSafeCents(row.target_amount_cents);
  const currentAmountCents = toSafeCents(row.current_amount_cents);
  const remainingAmountCents = Math.max(0, targetAmountCents - currentAmountCents);
  const completionPercent =
    targetAmountCents > 0
      ? Math.round((currentAmountCents / targetAmountCents) * 1000) / 10
      : 0;

  return {
    id: row.id,
    name: row.name,
    icon: row.icon || '🎯',
    color: row.color || '#007AFF',
    targetAmountCents,
    currentAmountCents,
    remainingAmountCents,
    completionPercent,
    targetDate: row.target_date ?? null,
    isActive: Boolean(row.is_active),
    sortOrder: Number(row.sort_order ?? 0),
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
    ...(recentEvents !== undefined ? { recentEvents } : {}),
  };
}

/**
 * 同步活躍儲蓄罐鎖定總額至 budget_settings.reserved_fund_cents（保證 id=1 存在）。
 */
export async function syncReservedFundCentsTx(tx: DbExecutor): Promise<number> {
  await tx.query(
    `INSERT INTO budget_settings (id, payday_of_month, monthly_savings_goal_cents, reserved_fund_cents, updated_at)
     VALUES (1, $1, 0, 0, NOW())
     ON CONFLICT (id) DO NOTHING`,
    [DEFAULT_PAYDAY_OF_MONTH],
  );
  await tx.query(`SELECT id FROM budget_settings WHERE id = 1 FOR UPDATE`);
  const res = await tx.query<{ reserved_fund_cents: string }>(
    `UPDATE budget_settings
     SET reserved_fund_cents = COALESCE((SELECT SUM(current_amount_cents) FROM sinking_funds WHERE is_active = TRUE), 0),
         updated_at = NOW()
     WHERE id = 1
     RETURNING reserved_fund_cents`,
  );
  return toSafeCents(res.rows[0]?.reserved_fund_cents ?? 0);
}

async function fetchFundById(
  db: DbExecutor,
  fundId: string,
  includeRecentEvents = true,
): Promise<SinkingFundDto | null> {
  const fundRes = await db.query<SinkingFundRow>(
    `SELECT id, name, icon, color, target_amount_cents, current_amount_cents,
            TO_CHAR(target_date, 'YYYY-MM-DD') AS target_date,
            is_active, sort_order, created_at, updated_at
     FROM sinking_funds
     WHERE id = $1
     LIMIT 1`,
    [fundId],
  );
  const row = fundRes.rows[0];
  if (!row) return null;

  if (!includeRecentEvents) {
    return mapFundRow(row);
  }

  const eventsRes = await db.query<SinkingFundEventRow>(
    `SELECT id, fund_id, event_type, amount_cents, note, created_at
     FROM sinking_fund_events
     WHERE fund_id = $1
     ORDER BY created_at DESC, id DESC
     LIMIT 10`,
    [fundId],
  );
  return mapFundRow(row, eventsRes.rows.map(mapEventRow));
}

export async function listSinkingFunds(
  db: DbExecutor,
  options?: { includeInactive?: boolean; includeRecentEvents?: boolean },
): Promise<{ funds: SinkingFundDto[]; totalLockedCents: number }> {
  const includeInactive = options?.includeInactive ?? true;
  const includeRecentEvents = options?.includeRecentEvents ?? true;

  const whereClause = includeInactive ? '' : 'WHERE is_active = TRUE';
  const fundsRes = await db.query<SinkingFundRow>(
    `SELECT id, name, icon, color, target_amount_cents, current_amount_cents,
            TO_CHAR(target_date, 'YYYY-MM-DD') AS target_date,
            is_active, sort_order, created_at, updated_at
     FROM sinking_funds
     ${whereClause}
     ORDER BY is_active DESC, sort_order ASC, created_at ASC`,
  );

  const eventsByFund = new Map<string, SinkingFundEventDto[]>();
  if (includeRecentEvents && fundsRes.rows.length > 0) {
    const fundIds = fundsRes.rows.map((r) => r.id);
    const eventsRes = await db.query<SinkingFundEventRow>(
      `SELECT id, fund_id, event_type, amount_cents, note, created_at
       FROM (
         SELECT id, fund_id, event_type, amount_cents, note, created_at,
                ROW_NUMBER() OVER (PARTITION BY fund_id ORDER BY created_at DESC, id DESC) AS rn
         FROM sinking_fund_events
         WHERE fund_id = ANY($1::uuid[])
       ) ranked
       WHERE rn <= 10
       ORDER BY created_at DESC, id DESC`,
      [fundIds],
    );
    for (const ev of eventsRes.rows) {
      const list = eventsByFund.get(ev.fund_id) ?? [];
      list.push(mapEventRow(ev));
      eventsByFund.set(ev.fund_id, list);
    }
  }

  let totalLockedCents = 0;
  const funds = fundsRes.rows.map((row) => {
    const dto = mapFundRow(row, includeRecentEvents ? (eventsByFund.get(row.id) ?? []) : undefined);
    if (dto.isActive) {
      totalLockedCents += dto.currentAmountCents;
    }
    return dto;
  });

  return { funds, totalLockedCents };
}

export async function createSinkingFund(
  db: DbClient,
  input: CreateSinkingFundInput,
): Promise<{ fund: SinkingFundDto; totalLockedCents: number }> {
  const name = input.name.trim();
  const icon = (input.icon ?? '🎯').trim() || '🎯';
  const color = input.color ?? '#007AFF';
  const targetAmountCents = toSafeCents(input.targetAmountCents);
  const initialAmountCents = toSafeCents(input.currentAmountCents ?? 0);
  const targetDate = input.targetDate ?? null;

  return db.transaction(async (tx) => {
    const maxSortRes = await tx.query<{ max_sort: number }>(
      `SELECT COALESCE(MAX(sort_order), 0)::int AS max_sort FROM sinking_funds`,
    );
    const nextSort = Number(maxSortRes.rows[0]?.max_sort ?? 0) + 10;

    const inserted = await tx.query<{ id: string }>(
      `INSERT INTO sinking_funds
         (name, icon, color, target_amount_cents, current_amount_cents, target_date, is_active, sort_order)
       VALUES ($1, $2, $3, $4, $5, $6, TRUE, $7)
       RETURNING id`,
      [name, icon, color, targetAmountCents, initialAmountCents, targetDate, nextSort],
    );
    const fundId = inserted.rows[0]?.id;
    if (!fundId) {
      throw new ApiError(500, '建立儲蓄罐失敗');
    }

    if (initialAmountCents > 0) {
      await tx.query(
        `INSERT INTO sinking_fund_events (fund_id, event_type, amount_cents, note)
         VALUES ($1, 'contribution', $2, '建立儲蓄罐初始金額')`,
        [fundId, initialAmountCents],
      );
    }

    const totalLockedCents = await syncReservedFundCentsTx(tx);
    const fund = await fetchFundById(tx, fundId, true);
    if (!fund) {
      throw new ApiError(500, '讀取新建儲蓄罐失敗');
    }
    return { fund, totalLockedCents };
  });
}

export async function updateSinkingFund(
  db: DbClient,
  id: string,
  input: UpdateSinkingFundInput,
): Promise<{ fund: SinkingFundDto; totalLockedCents: number }> {
  return db.transaction(async (tx) => {
    const existingRes = await tx.query<SinkingFundRow>(
      `SELECT id, name, icon, color, target_amount_cents, current_amount_cents,
              TO_CHAR(target_date, 'YYYY-MM-DD') AS target_date,
              is_active, sort_order, created_at, updated_at
       FROM sinking_funds
       WHERE id = $1
       FOR UPDATE`,
      [id],
    );
    const existing = existingRes.rows[0];
    if (!existing) {
      throw new ApiError(404, '找不到指定儲蓄罐');
    }

    const nextName = input.name !== undefined ? input.name.trim() : existing.name;
    const nextIcon = input.icon !== undefined ? input.icon.trim() || '🎯' : existing.icon;
    const nextColor = input.color !== undefined ? input.color : existing.color;
    const nextTarget =
      input.targetAmountCents !== undefined
        ? toSafeCents(input.targetAmountCents)
        : toSafeCents(existing.target_amount_cents);
    const nextTargetDate =
      input.targetDate !== undefined ? input.targetDate : existing.target_date;
    const nextIsActive = input.isActive !== undefined ? input.isActive : Boolean(existing.is_active);
    const nextSortOrder =
      input.sortOrder !== undefined ? input.sortOrder : Number(existing.sort_order ?? 0);

    await tx.query(
      `UPDATE sinking_funds
       SET name = $1,
           icon = $2,
           color = $3,
           target_amount_cents = $4,
           target_date = $5,
           is_active = $6,
           sort_order = $7,
           updated_at = NOW()
       WHERE id = $8`,
      [
        nextName,
        nextIcon,
        nextColor,
        nextTarget,
        nextTargetDate,
        nextIsActive,
        nextSortOrder,
        id,
      ],
    );

    const totalLockedCents = await syncReservedFundCentsTx(tx);
    const fund = await fetchFundById(tx, id, true);
    if (!fund) {
      throw new ApiError(500, '讀取更新後的儲蓄罐失敗');
    }
    return { fund, totalLockedCents };
  });
}

export async function recordSinkingFundEvent(
  db: DbClient,
  id: string,
  input: SinkingFundTransactionInput,
): Promise<{ fund: SinkingFundDto; event: SinkingFundEventDto; totalLockedCents: number }> {
  const amountCents = toSafeCents(input.amountCents);
  const note = input.note?.trim() ? input.note.trim() : null;

  return db.transaction(async (tx) => {
    const lockedRes = await tx.query<{
      id: string;
      current_amount_cents: string;
      is_active: boolean;
    }>(
      `SELECT id, current_amount_cents, is_active
       FROM sinking_funds
       WHERE id = $1
       FOR UPDATE`,
      [id],
    );
    const existing = lockedRes.rows[0];
    if (!existing) {
      throw new ApiError(404, '找不到指定儲蓄罐');
    }
    if (!existing.is_active) {
      throw new ApiError(400, '此儲蓄罐已停用，無法存入或提取');
    }

    if (input.type === 'withdrawal') {
      const currentAmount = toSafeCents(existing.current_amount_cents);
      if (amountCents > currentAmount) {
        throw new ApiError(400, '提取金額不可超過該儲蓄罐目前累積金額');
      }
      const upd = await tx.query<{ id: string }>(
        `UPDATE sinking_funds
         SET current_amount_cents = current_amount_cents - $1,
             updated_at = NOW()
         WHERE id = $2 AND is_active = TRUE AND current_amount_cents >= $1
         RETURNING id`,
        [amountCents, id],
      );
      if (!upd.rows[0]) {
        throw new ApiError(400, '提取金額不可超過該儲蓄罐目前累積金額');
      }
    } else {
      const upd = await tx.query<{ id: string }>(
        `UPDATE sinking_funds
         SET current_amount_cents = current_amount_cents + $1,
             updated_at = NOW()
         WHERE id = $2 AND is_active = TRUE
         RETURNING id`,
        [amountCents, id],
      );
      if (!upd.rows[0]) {
        throw new ApiError(400, '此儲蓄罐已停用，無法存入或提取');
      }
    }

    const eventRes = await tx.query<SinkingFundEventRow>(
      `INSERT INTO sinking_fund_events (fund_id, event_type, amount_cents, note)
       VALUES ($1, $2, $3, $4)
       RETURNING id, fund_id, event_type, amount_cents, note, created_at`,
      [id, input.type, amountCents, note],
    );
    const eventRow = eventRes.rows[0];
    if (!eventRow) {
      throw new ApiError(500, '建立儲蓄罐異動紀錄失敗');
    }

    const totalLockedCents = await syncReservedFundCentsTx(tx);
    const fund = await fetchFundById(tx, id, true);
    if (!fund) {
      throw new ApiError(500, '讀取儲蓄罐失敗');
    }

    return {
      fund,
      event: mapEventRow(eventRow),
      totalLockedCents,
    };
  });
}

export async function deleteSinkingFund(
  db: DbClient,
  id: string,
): Promise<{ deleted: true; id: string; totalLockedCents: number }> {
  return db.transaction(async (tx) => {
    const del = await tx.query<{ id: string }>(
      `DELETE FROM sinking_funds WHERE id = $1 RETURNING id`,
      [id],
    );
    if (!del.rows[0]) {
      throw new ApiError(404, '找不到指定儲蓄罐');
    }
    const totalLockedCents = await syncReservedFundCentsTx(tx);
    return {
      deleted: true,
      id,
      totalLockedCents,
    };
  });
}
