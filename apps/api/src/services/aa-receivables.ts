import {
  toSafeCents,
  type AaReceivableDto,
  type AaReceivableStatus,
  type CreateAaReceivableInput,
  type JournalEntryDto,
  type SettleAaReceivableInput,
  type UpdateAaReceivableInput,
} from '@ledgerflow/shared';
import { SYSTEM_UNCAT_ACCOUNT_NAME } from '../../db/seed-data.js';
import type { DbClient, DbExecutor } from '../db/types.js';
import { ApiError, insertManualTransactionInTx } from './ledger.js';

interface AaReceivableRow {
  id: string;
  source_entry_id: string | null;
  counterparty_name: string;
  merchant_name: string;
  total_cents: string;
  settled_cents: string;
  expense_account_id: string | null;
  expense_account_name: string | null;
  status: AaReceivableStatus;
  note: string | null;
  created_at: string | Date;
  updated_at: string | Date;
}

function mapAaReceivableRow(row: AaReceivableRow): AaReceivableDto {
  const totalCents = toSafeCents(row.total_cents);
  const settledCents = toSafeCents(row.settled_cents);
  return {
    id: row.id,
    sourceEntryId: row.source_entry_id ?? null,
    counterpartyName: row.counterparty_name,
    merchantName: row.merchant_name,
    totalCents,
    settledCents,
    remainingCents: Math.max(0, totalCents - settledCents),
    expenseAccountId: row.expense_account_id ?? null,
    expenseAccountName: row.expense_account_name ?? null,
    status: row.status,
    note: row.note ?? null,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

async function fetchAaReceivableById(
  tx: DbExecutor,
  id: string,
): Promise<AaReceivableDto | null> {
  const res = await tx.query<AaReceivableRow>(
    `SELECT r.id, r.source_entry_id, r.counterparty_name, r.merchant_name,
            r.total_cents, r.settled_cents, r.expense_account_id,
            a.name AS expense_account_name, r.status, r.note, r.created_at, r.updated_at
     FROM aa_receivables r
     LEFT JOIN accounts a ON a.id = r.expense_account_id
     WHERE r.id = $1
     LIMIT 1`,
    [id],
  );
  const row = res.rows[0];
  return row ? mapAaReceivableRow(row) : null;
}

export async function listAaReceivables(
  db: DbExecutor,
  status: 'open' | 'settled' | 'all' = 'all',
): Promise<{ receivables: AaReceivableDto[]; totalPendingCents: number; openCount: number }> {
  const whereClause = status === 'all' ? '' : 'WHERE r.status = $1';
  const params = status === 'all' ? [] : [status];

  const [listRes, openAggRes] = await Promise.all([
    db.query<AaReceivableRow>(
      `SELECT r.id, r.source_entry_id, r.counterparty_name, r.merchant_name,
              r.total_cents, r.settled_cents, r.expense_account_id,
              a.name AS expense_account_name, r.status, r.note, r.created_at, r.updated_at
       FROM aa_receivables r
       LEFT JOIN accounts a ON a.id = r.expense_account_id
       ${whereClause}
       ORDER BY CASE WHEN r.status = 'open' THEN 0 ELSE 1 END, r.created_at DESC, r.id DESC`,
      params,
    ),
    status === 'settled'
      ? db.query<{ open_count: number; total_pending_cents: string }>(
          `SELECT COUNT(*)::int AS open_count,
                  COALESCE(SUM(total_cents - settled_cents), 0)::text AS total_pending_cents
           FROM aa_receivables
           WHERE status = 'open'`,
        )
      : Promise.resolve(null),
  ]);

  const receivables = listRes.rows.map(mapAaReceivableRow);

  if (openAggRes) {
    const agg = openAggRes.rows[0];
    return {
      receivables,
      openCount: Number(agg?.open_count ?? 0),
      totalPendingCents: toSafeCents(agg?.total_pending_cents ?? 0),
    };
  }

  let openCount = 0;
  let totalPendingCents = 0;
  for (const item of receivables) {
    if (item.status === 'open') {
      openCount += 1;
      totalPendingCents += item.remainingCents;
    }
  }

  return { receivables, totalPendingCents, openCount };
}

export async function createAaReceivable(
  db: DbClient,
  input: CreateAaReceivableInput,
): Promise<{ receivable: AaReceivableDto }> {
  const counterpartyName = input.counterpartyName.trim();
  const merchantName = input.merchantName.trim();
  const totalCents = toSafeCents(input.totalCents);
  const note = input.note?.trim() ? input.note.trim() : null;

  return db.transaction(async (tx) => {
    if (input.sourceEntryId) {
      const entryRes = await tx.query<{ id: string }>(
        `SELECT id FROM journal_entries WHERE id = $1 LIMIT 1`,
        [input.sourceEntryId],
      );
      if (!entryRes.rows[0]) {
        throw new ApiError(404, '找不到關聯的原始交易');
      }
    }

    if (input.expenseAccountId) {
      const expRes = await tx.query<{ id: string; kind: string }>(
        `SELECT id, kind FROM accounts WHERE id = $1 LIMIT 1`,
        [input.expenseAccountId],
      );
      const expAcc = expRes.rows[0];
      if (!expAcc) {
        throw new ApiError(404, '找不到指定的支出分類');
      }
      if (expAcc.kind !== 'expense') {
        throw new ApiError(400, '關聯分類必須為支出分類 (expense)');
      }
    }

    const insertRes = await tx.query<{ id: string }>(
      `INSERT INTO aa_receivables
         (source_entry_id, counterparty_name, merchant_name, total_cents, settled_cents, expense_account_id, status, note)
       VALUES ($1, $2, $3, $4, 0, $5, 'open', $6)
       RETURNING id`,
      [
        input.sourceEntryId ?? null,
        counterpartyName,
        merchantName,
        totalCents,
        input.expenseAccountId ?? null,
        note,
      ],
    );
    const id = insertRes.rows[0]?.id;
    if (!id) {
      throw new ApiError(500, '建立 AA 待收款失敗');
    }

    const receivable = await fetchAaReceivableById(tx, id);
    if (!receivable) {
      throw new ApiError(500, '讀取新建 AA 待收款失敗');
    }
    return { receivable };
  });
}

export async function updateAaReceivable(
  db: DbClient,
  id: string,
  input: UpdateAaReceivableInput,
): Promise<{ receivable: AaReceivableDto }> {
  return db.transaction(async (tx) => {
    const lockRes = await tx.query<{
      id: string;
      counterparty_name: string;
      merchant_name: string;
      total_cents: string;
      settled_cents: string;
      expense_account_id: string | null;
      status: AaReceivableStatus;
      note: string | null;
    }>(
      `SELECT id, counterparty_name, merchant_name, total_cents, settled_cents,
              expense_account_id, status, note
       FROM aa_receivables
       WHERE id = $1
       FOR UPDATE`,
      [id],
    );
    const existing = lockRes.rows[0];
    if (!existing) {
      throw new ApiError(404, '找不到指定 AA 待收款紀錄');
    }

    const settledCents = toSafeCents(existing.settled_cents);
    const nextTotalCents =
      input.totalCents !== undefined
        ? toSafeCents(input.totalCents)
        : toSafeCents(existing.total_cents);

    if (nextTotalCents < settledCents) {
      throw new ApiError(400, '應收總額不可少於已收金額');
    }

    let nextStatus: AaReceivableStatus;
    if (settledCents >= nextTotalCents) {
      if (input.status === 'open') {
        throw new ApiError(400, '已全額結清之待收款不可設為未結清');
      }
      nextStatus = 'settled';
    } else {
      nextStatus = input.status ?? 'open';
    }

    if (input.expenseAccountId !== undefined && input.expenseAccountId !== null) {
      const expRes = await tx.query<{ id: string; kind: string }>(
        `SELECT id, kind FROM accounts WHERE id = $1 LIMIT 1`,
        [input.expenseAccountId],
      );
      const expAcc = expRes.rows[0];
      if (!expAcc) {
        throw new ApiError(404, '找不到指定的支出分類');
      }
      if (expAcc.kind !== 'expense') {
        throw new ApiError(400, '關聯分類必須為支出分類 (expense)');
      }
    }

    const nextCounterparty =
      input.counterpartyName !== undefined
        ? input.counterpartyName.trim()
        : existing.counterparty_name;
    const nextMerchant =
      input.merchantName !== undefined ? input.merchantName.trim() : existing.merchant_name;
    const nextExpenseAccountId =
      input.expenseAccountId !== undefined
        ? input.expenseAccountId
        : existing.expense_account_id;
    const nextNote =
      input.note !== undefined ? (input.note?.trim() ? input.note.trim() : null) : existing.note;

    await tx.query(
      `UPDATE aa_receivables
       SET counterparty_name = $1,
           merchant_name = $2,
           total_cents = $3,
           expense_account_id = $4,
           status = $5,
           note = $6,
           updated_at = NOW()
       WHERE id = $7`,
      [
        nextCounterparty,
        nextMerchant,
        nextTotalCents,
        nextExpenseAccountId,
        nextStatus,
        nextNote,
        id,
      ],
    );

    const receivable = await fetchAaReceivableById(tx, id);
    if (!receivable) {
      throw new ApiError(500, '讀取更新後 AA 待收款失敗');
    }
    return { receivable };
  });
}

export async function settleAaReceivable(
  db: DbClient,
  id: string,
  input: SettleAaReceivableInput,
): Promise<{ receivable: AaReceivableDto; entry: JournalEntryDto }> {
  return db.transaction(async (tx) => {
    const lockRes = await tx.query<{
      id: string;
      source_entry_id: string | null;
      counterparty_name: string;
      merchant_name: string;
      total_cents: string;
      settled_cents: string;
      expense_account_id: string | null;
      status: AaReceivableStatus;
      note: string | null;
    }>(
      `SELECT id, source_entry_id, counterparty_name, merchant_name, total_cents,
              settled_cents, expense_account_id, status, note
       FROM aa_receivables
       WHERE id = $1
       FOR UPDATE`,
      [id],
    );
    const row = lockRes.rows[0];
    if (!row) {
      throw new ApiError(404, '找不到指定 AA 待收款紀錄');
    }
    if (row.status !== 'open') {
      throw new ApiError(400, '此 AA 待收款已結清');
    }

    const totalCents = toSafeCents(row.total_cents);
    const settledCents = toSafeCents(row.settled_cents);
    const remainingCents = totalCents - settledCents;
    const settleCents =
      input.amountCents !== undefined ? toSafeCents(input.amountCents) : remainingCents;

    if (settleCents <= 0 || settleCents > remainingCents) {
      throw new ApiError(400, '收款金額超過尚欠餘額');
    }

    const accRes = await tx.query<{
      id: string;
      name: string;
      kind: string;
      is_active: boolean;
    }>(
      `SELECT id, name, kind, is_active
       FROM accounts
       WHERE id = $1
       LIMIT 1`,
      [input.accountId],
    );
    const acc = accRes.rows[0];
    if (!acc) {
      throw new ApiError(404, '找不到指定收款帳戶');
    }
    if (!acc.is_active) {
      throw new ApiError(400, '已封存帳戶不可用於收款入帳');
    }
    if (acc.kind !== 'asset' && acc.kind !== 'liability') {
      throw new ApiError(400, '收款帳戶必須為資產 (asset) 或信用卡負債 (liability)');
    }

    let resolvedExpenseAccountId: string | undefined;
    const candidateExpenseId = input.expenseAccountId ?? row.expense_account_id ?? undefined;
    if (candidateExpenseId) {
      const expRes = await tx.query<{ id: string; kind: string }>(
        `SELECT id, kind FROM accounts WHERE id = $1 LIMIT 1`,
        [candidateExpenseId],
      );
      const expAcc = expRes.rows[0];
      if (!expAcc) {
        if (input.expenseAccountId) {
          throw new ApiError(404, '找不到指定的抵銷支出分類');
        }
      } else {
        if (expAcc.kind !== 'expense') {
          throw new ApiError(400, '關聯抵銷的分類必須為 expense 帳戶');
        }
        resolvedExpenseAccountId = expAcc.id;
      }
    }

    if (!resolvedExpenseAccountId) {
      const uncatRes = await tx.query<{ id: string }>(
        `SELECT id FROM accounts
         WHERE kind = 'expense' AND name = $1
         LIMIT 1`,
        [SYSTEM_UNCAT_ACCOUNT_NAME],
      );
      if (uncatRes.rows[0]?.id) {
        resolvedExpenseAccountId = uncatRes.rows[0].id;
      } else {
        const firstExpRes = await tx.query<{ id: string }>(
          `SELECT id FROM accounts
           WHERE kind = 'expense' AND is_active = TRUE
           ORDER BY sort_order ASC, created_at ASC
           LIMIT 1`,
        );
        resolvedExpenseAccountId = firstExpRes.rows[0]?.id;
      }
    }

    if (!resolvedExpenseAccountId) {
      throw new ApiError(500, '系統缺少支出分類帳戶，無法建立 AA 收款分錄');
    }

    let excludeFromBudget = input.excludeFromBudget ?? false;
    let inheritedTags: string[] = [];

    if (row.source_entry_id) {
      const [srcRes, tagRes] = await Promise.all([
        tx.query<{ exclude_from_budget: boolean }>(
          `SELECT exclude_from_budget FROM journal_entries WHERE id = $1 LIMIT 1`,
          [row.source_entry_id],
        ),
        tx.query<{ tag: string }>(
          `SELECT tag FROM entry_tags WHERE entry_id = $1 ORDER BY created_at ASC, tag ASC`,
          [row.source_entry_id],
        ),
      ]);
      if (input.excludeFromBudget === undefined && srcRes.rows[0]) {
        excludeFromBudget = Boolean(srcRes.rows[0].exclude_from_budget);
      }
      inheritedTags = tagRes.rows.map((t) => t.tag);
    }

    const refundMerchant = `AA 收款：${row.counterparty_name} (${row.merchant_name})`.slice(0, 120);
    const refundNoteRaw =
      input.note !== undefined
        ? input.note?.trim() || null
        : row.note?.trim() || `AA 墊支還款 - ${row.counterparty_name}`;
    const refundNote = refundNoteRaw ? refundNoteRaw.slice(0, 240) : null;

    const entry = await insertManualTransactionInTx(tx, {
      txKind: 'refund',
      merchantName: refundMerchant,
      amountCents: settleCents,
      accountId: acc.id,
      expenseAccountId: resolvedExpenseAccountId,
      excludeFromBudget,
      occurredAt: input.occurredAt,
      note: refundNote,
      ...(inheritedTags.length > 0 ? { tags: inheritedTags } : {}),
    });

    const updRes = await tx.query<{ id: string }>(
      `UPDATE aa_receivables
       SET settled_cents = settled_cents + $1,
           status = CASE WHEN settled_cents + $1 >= total_cents THEN 'settled' ELSE 'open' END,
           updated_at = NOW()
       WHERE id = $2
         AND status = 'open'
         AND settled_cents + $1 <= total_cents
       RETURNING id`,
      [settleCents, id],
    );
    if (!updRes.rows[0]) {
      throw new ApiError(400, 'AA 待收款狀態已變更或收款金額超過尚欠餘額');
    }

    const receivable = await fetchAaReceivableById(tx, id);
    if (!receivable) {
      throw new ApiError(500, '讀取結清後 AA 待收款失敗');
    }

    return { receivable, entry };
  });
}

export async function deleteAaReceivable(
  db: DbClient,
  id: string,
): Promise<{ deleted: true; id: string }> {
  const res = await db.query<{ id: string }>(
    `DELETE FROM aa_receivables WHERE id = $1 RETURNING id`,
    [id],
  );
  if (!res.rows[0]) {
    throw new ApiError(404, '找不到指定 AA 待收款紀錄');
  }
  return { deleted: true, id };
}
