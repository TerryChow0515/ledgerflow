import {
  getHkBillingCycle,
  normalizeTags,
  parseHkdStringToCents,
  toSafeCents,
  type AccountDto,
  type AccountKind,
  type AccountSubType,
  type BatchTransactionsInput,
  type ConfirmTransactionInput,
  type CreateAccountInput,
  type JournalEntryDto,
  type JournalLineDto,
  type JournalSide,
  type ManualBatchTransactionsInput,
  type ManualTransactionInput,
  type TransactionKind,
  type TransactionSource,
  type TransactionStatus,
  type UpdateAccountInput,
  type UpdateTransactionInput,
  type WebhookTransactionInput,
} from '@ledgerflow/shared';
import {
  DEFAULT_PAYDAY_OF_MONTH,
  SYSTEM_EQUITY_ADJUSTMENT_NAME,
  SYSTEM_REVENUE_ACCOUNT_NAME,
  SYSTEM_UNCAT_ACCOUNT_NAME,
} from '../../db/seed-data.js';
import type { DbClient, DbExecutor } from '../db/types.js';
import { computeDedupeKey } from './dedupe.js';
import { matchMerchantRule, matchRecurringRule } from './matcher.js';

export class ApiError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

interface AccountRow {
  id: string;
  name: string;
  kind: AccountKind;
  sub_type: AccountSubType;
  currency: string;
  icon: string;
  sort_order: number;
  balance_cents: string;
  is_active: boolean;
  statement_day: number | null;
  payment_due_day: number | null;
  created_at: string | Date;
}

export function mapAccountRow(row: AccountRow): AccountDto {
  const isLiability = row.kind === 'liability';
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    subType: row.sub_type,
    currency: row.currency,
    icon: row.icon ?? '',
    sortOrder: Number(row.sort_order ?? 0),
    balanceCents: toSafeCents(row.balance_cents),
    isActive: Boolean(row.is_active),
    statementDay:
      isLiability && row.statement_day !== null && row.statement_day !== undefined
        ? Number(row.statement_day)
        : null,
    paymentDueDay:
      isLiability && row.payment_due_day !== null && row.payment_due_day !== undefined
        ? Number(row.payment_due_day)
        : null,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

interface PlannedLine {
  accountId: string;
  side: JournalSide;
  deltaCents: number;
  note?: string | null;
}

const SYSTEM_PROTECTED_ACCOUNT_NAMES = new Set<string>([
  SYSTEM_UNCAT_ACCOUNT_NAME,
  SYSTEM_REVENUE_ACCOUNT_NAME,
  SYSTEM_EQUITY_ADJUSTMENT_NAME,
]);

function defaultAccountIcon(kind: AccountKind, subType: string): string {
  if (kind === 'revenue') return '💵';
  if (kind === 'equity') return '⚖️';
  if (kind === 'expense') return '📌';
  switch (subType) {
    case 'bank':
      return '🏦';
    case 'ewallet':
      return '📱';
    case 'octopus':
      return '🐙';
    case 'cash':
      return '💵';
    case 'credit_card':
      return '💳';
    case 'adjustment':
      return '⚖️';
    default:
      return '💰';
  }
}

async function getAccountOrThrow(tx: DbExecutor, accountId: string): Promise<AccountRow> {
  const res = await tx.query<AccountRow>(
    `SELECT id, name, kind, sub_type, currency, icon, sort_order, balance_cents, is_active,
            statement_day, payment_due_day, created_at
     FROM accounts
     WHERE id = $1
     LIMIT 1`,
    [accountId],
  );
  const acc = res.rows[0];
  if (!acc) {
    throw new ApiError(404, `找不到指定帳戶 (${accountId})`);
  }
  return acc;
}

async function getSystemAccount(
  tx: DbExecutor,
  name: string,
  kind: AccountKind,
): Promise<AccountRow> {
  const res = await tx.query<AccountRow>(
    `SELECT id, name, kind, sub_type, currency, icon, sort_order, balance_cents, is_active,
            statement_day, payment_due_day, created_at
     FROM accounts
     WHERE name = $1 AND kind = $2
     LIMIT 1`,
    [name, kind],
  );
  if (res.rows[0]) {
    return res.rows[0];
  }
  const fallback = await tx.query<AccountRow>(
    `SELECT id, name, kind, sub_type, currency, icon, sort_order, balance_cents, is_active,
            statement_day, payment_due_day, created_at
     FROM accounts
     WHERE kind = $1 AND is_active = TRUE
     ORDER BY sort_order ASC, created_at ASC
     LIMIT 1`,
    [kind],
  );
  if (fallback.rows[0]) {
    return fallback.rows[0];
  }
  throw new ApiError(500, `系統缺少必要帳戶類型：${name} (${kind})，請先執行 db:seed`);
}

async function resolveWebhookPaymentAccount(
  tx: DbExecutor,
  accountId?: string,
  accountName?: string,
): Promise<AccountRow> {
  if (accountId) {
    const acc = await getAccountOrThrow(tx, accountId);
    if (acc.kind !== 'asset' && acc.kind !== 'liability') {
      throw new ApiError(400, '付款帳戶必須為資產 (asset) 或信用卡負債 (liability)');
    }
    return acc;
  }

  const trimmedName = accountName?.trim();
  if (trimmedName) {
    const res = await tx.query<AccountRow>(
      `SELECT id, name, kind, sub_type, currency, icon, sort_order, balance_cents, is_active,
              statement_day, payment_due_day, created_at
       FROM accounts
       WHERE kind IN ('asset', 'liability') AND is_active = TRUE
         AND (LOWER(name) = LOWER($1) OR LOWER(name) LIKE LOWER($2))
       ORDER BY CASE WHEN LOWER(name) = LOWER($1) THEN 0 ELSE 1 END, sort_order ASC, created_at ASC
       LIMIT 1`,
      [trimmedName, `%${trimmedName}%`],
    );
    if (res.rows[0]) {
      return res.rows[0];
    }
  }

  // 若 iOS 捷徑未指定帳戶，優先預設使用活躍信用卡（Apple Pay 最常見），否則取第一個資產帳戶
  const defaultRes = await tx.query<AccountRow>(
    `SELECT id, name, kind, sub_type, currency, icon, sort_order, balance_cents, is_active,
            statement_day, payment_due_day, created_at
     FROM accounts
     WHERE kind IN ('liability', 'asset') AND is_active = TRUE
     ORDER BY CASE WHEN sub_type = 'credit_card' THEN 0 WHEN sub_type = 'octopus' THEN 1 ELSE 2 END, sort_order ASC, created_at ASC
     LIMIT 1`,
  );
  if (!defaultRes.rows[0]) {
    throw new ApiError(400, '尚未設定任何付款帳戶，請先執行 db:seed');
  }
  return defaultRes.rows[0];
}

function planDoubleEntryLinesFromAccounts(
  primary: AccountRow,
  counter: AccountRow | undefined,
  expenseAcc: AccountRow | undefined,
  revenueAcc: AccountRow | undefined,
  params: {
    txKind: Exclude<TransactionKind, 'adjustment'>;
    amountCents: number;
  },
): PlannedLine[] {
  const amount = toSafeCents(params.amountCents);
  if (amount <= 0) {
    throw new ApiError(400, '交易金額必須為大於 0 的整數分 (cents)');
  }

  if (params.txKind === 'expense') {
    if (primary.kind !== 'asset' && primary.kind !== 'liability') {
      throw new ApiError(400, '支出的付款帳戶必須為資產或信用卡負債');
    }
    if (!expenseAcc || expenseAcc.kind !== 'expense') {
      throw new ApiError(400, '支出分類帳戶類型必須為 expense');
    }

    return [
      { accountId: expenseAcc.id, side: 'debit', deltaCents: amount },
      {
        accountId: primary.id,
        side: 'credit',
        deltaCents: primary.kind === 'asset' ? -amount : amount,
      },
    ];
  }

  if (params.txKind === 'income') {
    if (primary.kind !== 'asset') {
      throw new ApiError(400, '收入的入帳帳戶必須為資產帳戶 (asset)');
    }
    if (!revenueAcc || revenueAcc.kind !== 'revenue') {
      throw new ApiError(400, '收入來源帳戶類型必須為 revenue');
    }

    return [
      { accountId: primary.id, side: 'debit', deltaCents: amount },
      { accountId: revenueAcc.id, side: 'credit', deltaCents: amount },
    ];
  }

  if (params.txKind === 'transfer') {
    if (primary.kind !== 'asset') {
      throw new ApiError(400, '轉帳／還卡數的轉出帳戶必須為資產帳戶 (asset)');
    }
    if (!counter) {
      throw new ApiError(400, '轉帳必須提供轉入帳戶 (counterAccountId)');
    }
    if (counter.id === primary.id) {
      throw new ApiError(400, '轉出與轉入帳戶不可相同');
    }
    if (counter.kind !== 'asset' && counter.kind !== 'liability') {
      throw new ApiError(400, '轉入帳戶必須為資產 (asset) 或信用卡負債 (liability)');
    }

    return [
      {
        accountId: counter.id,
        side: 'debit',
        deltaCents: counter.kind === 'asset' ? amount : -amount,
      },
      { accountId: primary.id, side: 'credit', deltaCents: -amount },
    ];
  }

  // refund (AA 夾錢收款 / 退款抵銷)
  if (primary.kind !== 'asset' && primary.kind !== 'liability') {
    throw new ApiError(400, 'AA 收款／退款帳戶必須為資產或信用卡負債');
  }
  if (!expenseAcc) {
    throw new ApiError(400, 'AA 夾錢／退款必須關聯支出分類帳戶');
  }
  if (expenseAcc.kind !== 'expense') {
    throw new ApiError(400, '關聯抵銷的分類必須為 expense 帳戶');
  }

  return [
    {
      accountId: primary.id,
      side: 'debit',
      deltaCents: primary.kind === 'asset' ? amount : -amount,
    },
    { accountId: expenseAcc.id, side: 'credit', deltaCents: -amount },
  ];
}

/**
 * 依據複式分錄規則建立分錄行，所有金額為純整數 cents。
 */
export async function buildDoubleEntryLines(
  tx: DbExecutor,
  params: {
    txKind: Exclude<TransactionKind, 'adjustment'>;
    amountCents: number;
    accountId: string;
    counterAccountId?: string;
    expenseAccountId?: string;
    revenueAccountId?: string;
  },
): Promise<PlannedLine[]> {
  const amount = toSafeCents(params.amountCents);
  if (amount <= 0) {
    throw new ApiError(400, '交易金額必須為大於 0 的整數分 (cents)');
  }

  const primary = await getAccountOrThrow(tx, params.accountId);
  let counter: AccountRow | undefined;
  let expenseAcc: AccountRow | undefined;
  let revenueAcc: AccountRow | undefined;

  if (params.txKind === 'expense') {
    expenseAcc = params.expenseAccountId
      ? await getAccountOrThrow(tx, params.expenseAccountId)
      : await getSystemAccount(tx, SYSTEM_UNCAT_ACCOUNT_NAME, 'expense');
  } else if (params.txKind === 'income') {
    revenueAcc = params.revenueAccountId
      ? await getAccountOrThrow(tx, params.revenueAccountId)
      : await getSystemAccount(tx, SYSTEM_REVENUE_ACCOUNT_NAME, 'revenue');
  } else if (params.txKind === 'transfer') {
    if (!params.counterAccountId) {
      throw new ApiError(400, '轉帳必須提供轉入帳戶 (counterAccountId)');
    }
    if (params.counterAccountId === primary.id) {
      throw new ApiError(400, '轉出與轉入帳戶不可相同');
    }
    counter = await getAccountOrThrow(tx, params.counterAccountId);
  } else if (params.txKind === 'refund') {
    if (!params.expenseAccountId) {
      throw new ApiError(400, 'AA 夾錢／退款必須關聯支出分類帳戶');
    }
    expenseAcc = await getAccountOrThrow(tx, params.expenseAccountId);
  }

  return planDoubleEntryLinesFromAccounts(primary, counter, expenseAcc, revenueAcc, {
    txKind: params.txKind,
    amountCents: amount,
  });
}

async function applyAccountBalanceDeltas(
  tx: DbExecutor,
  balanceDeltas: Map<string, number>,
): Promise<void> {
  const nonZero = Array.from(balanceDeltas.entries()).filter(([, delta]) => delta !== 0);
  if (nonZero.length === 0) {
    return;
  }
  await tx.query(
    `UPDATE accounts AS a
     SET balance_cents = a.balance_cents + v.delta
     FROM UNNEST($1::uuid[], $2::bigint[]) AS v(id, delta)
     WHERE a.id = v.id`,
    [nonZero.map(([id]) => id), nonZero.map(([, delta]) => delta)],
  );
}

async function batchInsertJournalLines(
  tx: DbExecutor,
  rows: Array<{ entryId: string; accountId: string; side: JournalSide; deltaCents: number; note?: string | null }>,
): Promise<void> {
  if (rows.length === 0) {
    return;
  }
  const CHUNK_SIZE = 200;
  for (let start = 0; start < rows.length; start += CHUNK_SIZE) {
    const chunk = rows.slice(start, start + CHUNK_SIZE);
    const valuesSql: string[] = [];
    const params: unknown[] = [];
    for (const r of chunk) {
      const base = params.length;
      valuesSql.push(`($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5})`);
      params.push(r.entryId, r.accountId, r.side, r.deltaCents, r.note ?? null);
    }
    await tx.query(
      `INSERT INTO journal_lines (entry_id, account_id, side, delta_cents, note)
       VALUES ${valuesSql.join(', ')}`,
      params,
    );
  }
}

export async function applyJournalLines(
  tx: DbExecutor,
  entryId: string,
  lines: PlannedLine[],
): Promise<void> {
  if (lines.length === 0) return;

  await batchInsertJournalLines(
    tx,
    lines.map((l) => ({
      entryId,
      accountId: l.accountId,
      side: l.side,
      deltaCents: l.deltaCents,
      note: l.note ?? null,
    })),
  );

  const balanceDeltas = new Map<string, number>();
  for (const line of lines) {
    balanceDeltas.set(line.accountId, (balanceDeltas.get(line.accountId) ?? 0) + line.deltaCents);
  }
  await applyAccountBalanceDeltas(tx, balanceDeltas);
}

async function rollbackJournalLines(tx: DbExecutor, entryId: string): Promise<void> {
  const existingLines = await tx.query<{
    account_id: string;
    delta_cents: string;
  }>(
    `SELECT account_id, delta_cents
     FROM journal_lines
     WHERE entry_id = $1`,
    [entryId],
  );

  const rollbackDeltas = new Map<string, number>();
  for (const line of existingLines.rows) {
    const delta = toSafeCents(line.delta_cents);
    rollbackDeltas.set(line.account_id, (rollbackDeltas.get(line.account_id) ?? 0) - delta);
  }

  await applyAccountBalanceDeltas(tx, rollbackDeltas);
  await tx.query(`DELETE FROM journal_lines WHERE entry_id = $1`, [entryId]);
}

export async function syncEntryTagsTx(
  tx: DbExecutor,
  entryId: string,
  tags: ReadonlyArray<string>,
): Promise<void> {
  const normalized = normalizeTags(tags);
  await tx.query(`DELETE FROM entry_tags WHERE entry_id = $1`, [entryId]);
  if (normalized.length === 0) {
    return;
  }
  const valuesSql: string[] = [];
  const params: unknown[] = [entryId];
  for (let i = 0; i < normalized.length; i++) {
    valuesSql.push(`($1, $${i + 2})`);
    params.push(normalized[i]);
  }
  await tx.query(
    `INSERT INTO entry_tags (entry_id, tag)
     VALUES ${valuesSql.join(', ')}
     ON CONFLICT (entry_id, tag) DO NOTHING`,
    params,
  );
}

export async function fetchEntriesWithLines(
  tx: DbExecutor,
  entryIds: string[],
): Promise<JournalEntryDto[]> {
  if (entryIds.length === 0) {
    return [];
  }

  const [entriesRes, linesRes, tagsRes] = await Promise.all([
    tx.query<{
      id: string;
      tx_kind: TransactionKind;
      merchant_name: string;
      amount_cents: string;
      original_currency: string;
      original_amount_cents: string | null;
      fx_rate: string | number;
      receipt_key: string | null;
      note: string | null;
      source: TransactionSource;
      status: TransactionStatus;
      is_recurring: boolean;
      exclude_from_budget: boolean;
      is_user_locked: boolean;
      occurred_at: string | Date;
      created_at: string | Date;
    }>(
      `SELECT id, tx_kind, merchant_name, amount_cents, original_currency,
              original_amount_cents, fx_rate, receipt_key, note, source, status,
              is_recurring, exclude_from_budget, is_user_locked, occurred_at, created_at
       FROM journal_entries
       WHERE id = ANY($1::uuid[])
       ORDER BY occurred_at DESC, created_at DESC`,
      [entryIds],
    ),
    tx.query<{
      id: string;
      entry_id: string;
      account_id: string;
      account_name: string;
      account_kind: AccountKind;
      side: JournalSide;
      delta_cents: string;
      note: string | null;
    }>(
      `SELECT jl.id, jl.entry_id, jl.account_id, a.name AS account_name,
              a.kind AS account_kind, jl.side, jl.delta_cents, jl.note
       FROM journal_lines jl
       JOIN accounts a ON a.id = jl.account_id
       WHERE jl.entry_id = ANY($1::uuid[])
       ORDER BY CASE WHEN jl.side = 'debit' THEN 0 ELSE 1 END, jl.ctid ASC`,
      [entryIds],
    ),
    tx.query<{
      entry_id: string;
      tag: string;
    }>(
      `SELECT entry_id, tag
       FROM entry_tags
       WHERE entry_id = ANY($1::uuid[])
       ORDER BY created_at ASC, tag ASC`,
      [entryIds],
    ),
  ]);

  const linesByEntry = new Map<string, JournalLineDto[]>();
  for (const row of linesRes.rows) {
    const list = linesByEntry.get(row.entry_id) ?? [];
    list.push({
      id: row.id,
      entryId: row.entry_id,
      accountId: row.account_id,
      accountName: row.account_name,
      accountKind: row.account_kind,
      side: row.side,
      deltaCents: toSafeCents(row.delta_cents),
      note: row.note ?? null,
    });
    linesByEntry.set(row.entry_id, list);
  }

  const tagsByEntry = new Map<string, string[]>();
  for (const row of tagsRes.rows) {
    const list = tagsByEntry.get(row.entry_id) ?? [];
    list.push(row.tag);
    tagsByEntry.set(row.entry_id, list);
  }

  return entriesRes.rows.map((row) => {
    const lines = linesByEntry.get(row.id) ?? [];
    const isSplit = lines.filter((l) => l.accountKind === 'expense').length >= 2;
    return {
      id: row.id,
      txKind: row.tx_kind,
      merchantName: row.merchant_name,
      amountCents: toSafeCents(row.amount_cents),
      originalCurrency: row.original_currency,
      originalAmountCents:
        row.original_amount_cents !== null ? toSafeCents(row.original_amount_cents) : null,
      fxRate: Number(row.fx_rate ?? 1),
      receiptKey: row.receipt_key,
      note: row.note ?? null,
      source: row.source,
      status: row.status,
      isRecurring: Boolean(row.is_recurring),
      excludeFromBudget: Boolean(row.exclude_from_budget),
      isUserLocked: Boolean(row.is_user_locked),
      isSplit,
      occurredAt: new Date(row.occurred_at).toISOString(),
      createdAt: new Date(row.created_at).toISOString(),
      tags: tagsByEntry.get(row.id) ?? [],
      lines,
    };
  });
}

export interface WebhookResult {
  deduplicated: boolean;
  entry: JournalEntryDto | null;
  matchedRuleKeyword: string | null;
  merchant: string;
  amountCents: number;
}

/**
 * POST /api/transactions/webhook 與 /api/transactions/ingest-text 共用核心邏輯。
 */
export async function createWebhookTransaction(
  db: DbClient,
  input: WebhookTransactionInput,
  sourceOverride: TransactionSource = 'ios_shortcut',
): Promise<WebhookResult> {
  const amountCents =
    input.amountCents !== undefined
      ? toSafeCents(input.amountCents)
      : parseHkdStringToCents(input.amount ?? '');

  if (amountCents <= 0) {
    throw new ApiError(400, '金額必須大於 HK$0.00');
  }

  const merchant = input.merchantName.trim();
  const occurredAtDate = input.occurredAt ? new Date(input.occurredAt) : new Date();
  if (Number.isNaN(occurredAtDate.getTime())) {
    throw new ApiError(400, '無效的交易時間 (occurredAt)');
  }

  return db.transaction(async (tx) => {
    const paymentAcc = await resolveWebhookPaymentAccount(tx, input.accountId, input.accountName);
    const dedupeKey = await computeDedupeKey({
      accountId: paymentAcc.id,
      amountCents,
      merchantName: merchant,
      occurredAtMs: occurredAtDate.getTime(),
      externalRef: input.externalRef,
    });

    const matchedRule = await matchMerchantRule(tx, merchant);
    const matchedRecurring = await matchRecurringRule(tx, merchant);

    const isRecurring = Boolean(input.isRecurring || matchedRecurring);
    const expenseAccountId =
      matchedRule?.expenseAccountId ??
      matchedRecurring?.expenseAccountId ??
      (await getSystemAccount(tx, SYSTEM_UNCAT_ACCOUNT_NAME, 'expense')).id;

    const status: TransactionStatus =
      matchedRule || matchedRecurring?.expenseAccountId ? 'confirmed' : 'pending_review';

    const insertRes = await tx.query<{ id: string }>(
      `INSERT INTO journal_entries
         (tx_kind, merchant_name, amount_cents, original_currency, original_amount_cents,
          fx_rate, source, status, is_recurring, exclude_from_budget, is_user_locked, dedupe_key, occurred_at)
       VALUES
         ('expense', $1, $2, 'HKD', $2, 1.0, $3, $4, $5, FALSE, FALSE, $6, $7)
       ON CONFLICT (dedupe_key) DO NOTHING
       RETURNING id`,
      [
        merchant,
        amountCents,
        sourceOverride,
        status,
        isRecurring,
        dedupeKey,
        occurredAtDate.toISOString(),
      ],
    );

    const entryId = insertRes.rows[0]?.id;
    if (!entryId) {
      return {
        deduplicated: true,
        entry: null,
        matchedRuleKeyword: null,
        merchant,
        amountCents,
      };
    }

    const lines = await buildDoubleEntryLines(tx, {
      txKind: 'expense',
      amountCents,
      accountId: paymentAcc.id,
      expenseAccountId,
    });
    await applyJournalLines(tx, entryId, lines);

    const entries = await fetchEntriesWithLines(tx, [entryId]);
    return {
      deduplicated: false,
      entry: entries[0] ?? null,
      matchedRuleKeyword: matchedRule?.keyword ?? null,
      merchant,
      amountCents,
    };
  });
}

async function buildSplitEntryLines(
  tx: DbExecutor,
  params: {
    txKind: 'expense' | 'refund';
    accountId: string;
    amountCents: number;
    splits: Array<{ expenseAccountId: string; amountCents: number; note?: string | null }>;
  },
): Promise<PlannedLine[]> {
  const splitSum = params.splits.reduce((sum, s) => sum + toSafeCents(s.amountCents), 0);
  const totalAmount = toSafeCents(params.amountCents);
  if (totalAmount <= 0) {
    throw new ApiError(400, '交易金額必須為大於 0 的整數分 (cents)');
  }
  if (splitSum !== totalAmount) {
    throw new ApiError(400, '拆帳金額總和必須等於交易總金額');
  }

  const payAcc = await getAccountOrThrow(tx, params.accountId);
  if (payAcc.kind !== 'asset' && payAcc.kind !== 'liability') {
    throw new ApiError(400, '付款帳戶必須為資產或信用卡負債');
  }

  const lines: PlannedLine[] = [];
  for (const s of params.splits) {
    const expAcc = await getAccountOrThrow(tx, s.expenseAccountId);
    if (expAcc.kind !== 'expense') {
      throw new ApiError(400, '拆帳分類帳戶類型必須為 expense');
    }
    const splitAmt = toSafeCents(s.amountCents);
    lines.push({
      accountId: expAcc.id,
      side: params.txKind === 'expense' ? 'debit' : 'credit',
      deltaCents: params.txKind === 'expense' ? splitAmt : -splitAmt,
      note: s.note?.trim() ? s.note.trim() : null,
    });
  }

  lines.push({
    accountId: payAcc.id,
    side: params.txKind === 'expense' ? 'credit' : 'debit',
    deltaCents:
      params.txKind === 'expense'
        ? payAcc.kind === 'asset'
          ? -totalAmount
          : totalAmount
        : payAcc.kind === 'asset'
          ? totalAmount
          : -totalAmount,
  });

  return lines;
}

/**
 * 在既有的 SQL Transaction 中寫入單筆手動交易（由 createManualTransaction 與 createManualBatchTransactions 共用）。
 */
export async function insertManualTransactionInTx(
  tx: DbExecutor,
  input: ManualTransactionInput,
): Promise<JournalEntryDto> {
  const occurredAtDate = input.occurredAt ? new Date(input.occurredAt) : new Date();
  if (Number.isNaN(occurredAtDate.getTime())) {
    throw new ApiError(400, '無效的交易時間 (occurredAt)');
  }
  const occurredAtIso = occurredAtDate.toISOString();
  const finalMerchant = input.merchantName.trim();
  const noteVal = input.note?.trim() ? input.note.trim() : null;

  const clientDedupeKey = input.clientDedupeKey?.trim();
  const dedupeKey = clientDedupeKey ? `client:${clientDedupeKey}` : null;

  if (dedupeKey) {
    const existingRes = await tx.query<{ id: string }>(
      `SELECT id FROM journal_entries WHERE dedupe_key = $1 LIMIT 1`,
      [dedupeKey],
    );
    const existingId = existingRes.rows[0]?.id;
    if (existingId) {
      const [existingEntry] = await fetchEntriesWithLines(tx, [existingId]);
      if (existingEntry) {
        return existingEntry;
      }
    }
  }

  if (input.aaReceivables && input.aaReceivables.length > 0) {
    if (input.txKind !== 'expense') {
      throw new ApiError(400, '只有支出交易可同時建立 AA 待收款清單');
    }
    const aaSum = input.aaReceivables.reduce((sum, item) => sum + toSafeCents(item.amountCents), 0);
    if (aaSum > toSafeCents(input.amountCents)) {
      throw new ApiError(400, 'AA 待收款總金額不可超過交易總金額');
    }
  }

  const originalCurrency = (input.originalCurrency ?? 'HKD').trim().toUpperCase();
  const originalAmountCents =
    input.originalAmountCents !== undefined && input.originalAmountCents !== null
      ? toSafeCents(input.originalAmountCents)
      : toSafeCents(input.amountCents);
  const fxRate =
    originalCurrency === 'HKD'
      ? 1.0
      : typeof input.fxRate === 'number' && Number.isFinite(input.fxRate) && input.fxRate > 0
        ? input.fxRate
        : 1.0;
  const receiptKey = input.receiptKey?.trim() ? input.receiptKey.trim() : null;

  let lines: PlannedLine[];
  if (input.splits !== undefined) {
    if (input.txKind !== 'expense' && input.txKind !== 'refund') {
      throw new ApiError(400, '只有支出或 AA 退款支援拆帳');
    }
    lines = await buildSplitEntryLines(tx, {
      txKind: input.txKind,
      accountId: input.accountId,
      amountCents: input.amountCents,
      splits: input.splits,
    });
  } else {
    lines = await buildDoubleEntryLines(tx, {
      txKind: input.txKind,
      amountCents: input.amountCents,
      accountId: input.accountId,
      counterAccountId: input.counterAccountId,
      expenseAccountId: input.expenseAccountId,
      revenueAccountId: input.revenueAccountId,
    });
  }

  const insertRes = await tx.query<{ id: string }>(
    `INSERT INTO journal_entries
       (tx_kind, merchant_name, amount_cents, original_currency, original_amount_cents,
        fx_rate, receipt_key, note, source, status, is_recurring, exclude_from_budget, is_user_locked, dedupe_key, occurred_at)
     VALUES
       ($1, $2, $3, $4, $5, $6, $7, $8, 'manual', 'confirmed', $9, $10, TRUE, $11, $12)
     ON CONFLICT (dedupe_key) DO NOTHING
     RETURNING id`,
    [
      input.txKind,
      finalMerchant,
      input.amountCents,
      originalCurrency,
      originalAmountCents,
      fxRate,
      receiptKey,
      noteVal,
      Boolean(input.isRecurring),
      Boolean(input.excludeFromBudget),
      dedupeKey,
      occurredAtIso,
    ],
  );

  const entryId = insertRes.rows[0]?.id;
  if (!entryId) {
    if (dedupeKey) {
      const existingRes = await tx.query<{ id: string }>(
        `SELECT id FROM journal_entries WHERE dedupe_key = $1 LIMIT 1`,
        [dedupeKey],
      );
      const existingId = existingRes.rows[0]?.id;
      if (existingId) {
        const [existingEntry] = await fetchEntriesWithLines(tx, [existingId]);
        if (existingEntry) {
          return existingEntry;
        }
      }
    }
    throw new ApiError(500, '建立交易主紀錄失敗');
  }

  await applyJournalLines(tx, entryId, lines);

  if (input.tags && input.tags.length > 0) {
    await syncEntryTagsTx(tx, entryId, input.tags);
  }

  if (input.aaReceivables && input.aaReceivables.length > 0 && input.txKind === 'expense') {
    const expenseAccId = input.expenseAccountId ?? input.splits?.[0]?.expenseAccountId ?? null;
    for (const item of input.aaReceivables) {
      const counterparty = item.counterpartyName.trim();
      if (!counterparty) {
        throw new ApiError(400, 'AA 對象名稱不可為空');
      }
      const itemCents = toSafeCents(item.amountCents);
      const itemNote = item.note?.trim() ? item.note.trim() : null;
      await tx.query(
        `INSERT INTO aa_receivables
           (source_entry_id, counterparty_name, merchant_name, total_cents, settled_cents, expense_account_id, status, note)
         VALUES ($1, $2, $3, $4, 0, $5, 'open', $6)`,
        [entryId, counterparty, finalMerchant, itemCents, expenseAccId, itemNote],
      );
    }
  }

  const [entry] = await fetchEntriesWithLines(tx, [entryId]);
  if (!entry) {
    throw new ApiError(500, '讀取新建交易失敗');
  }
  return entry;
}

/**
 * POST /api/transactions/manual 核心邏輯（支援支出、收入、轉帳還卡數、AA 退款抵銷、備註、單筆拆帳與計入收支開關）。
 */
export async function createManualTransaction(
  db: DbClient,
  input: ManualTransactionInput,
): Promise<JournalEntryDto> {
  return db.transaction(async (tx) => insertManualTransactionInTx(tx, input));
}

/**
 * POST /api/transactions/manual-batch 核心邏輯（單一原子 Transaction 一次寫入 1..10 筆交易草稿）。
 */
export async function createManualBatchTransactions(
  db: DbClient,
  input: ManualBatchTransactionsInput,
): Promise<JournalEntryDto[]> {
  return db.transaction(async (tx) => {
    const entries: JournalEntryDto[] = [];
    for (const item of input.entries) {
      const entry = await insertManualTransactionInTx(tx, item);
      entries.push(entry);
    }
    return entries;
  });
}

function resolveExistingLineRoles(existing: JournalEntryDto): {
  paymentAccountId: string | undefined;
  counterAccountId: string | undefined;
  expenseAccountId: string | undefined;
  revenueAccountId: string | undefined;
} {
  if (existing.txKind === 'transfer') {
    const creditLine = existing.lines.find((l) => l.side === 'credit');
    const debitLine = existing.lines.find((l) => l.side === 'debit');
    return {
      paymentAccountId: creditLine?.accountId,
      counterAccountId: debitLine?.accountId,
      expenseAccountId: undefined,
      revenueAccountId: undefined,
    };
  }
  const paymentLine = existing.lines.find(
    (l) => l.accountKind === 'asset' || l.accountKind === 'liability',
  );
  const expenseLine = existing.lines.find((l) => l.accountKind === 'expense');
  const revenueLine = existing.lines.find((l) => l.accountKind === 'revenue');
  return {
    paymentAccountId: paymentLine?.accountId,
    counterAccountId: undefined,
    expenseAccountId: expenseLine?.accountId,
    revenueAccountId: revenueLine?.accountId,
  };
}

/**
 * PATCH /api/transactions/:id 核心邏輯：先原子回滾舊分錄餘額，再寫入新分錄（支援拆帳與全欄位修改）。
 */
export async function updateTransaction(
  db: DbClient,
  entryId: string,
  input: UpdateTransactionInput,
): Promise<JournalEntryDto> {
  return db.transaction(async (tx) => {
    const existingList = await fetchEntriesWithLines(tx, [entryId]);
    const existing = existingList[0];
    if (!existing) {
      throw new ApiError(404, '找不到指定交易');
    }
    if (existing.txKind === 'adjustment') {
      throw new ApiError(400, '餘額校準分錄不可直接修改，請刪除或重新校準');
    }

    const nextTxKind = input.txKind ?? existing.txKind;
    const nextMerchant = input.merchantName?.trim() ?? existing.merchantName;
    if (!nextMerchant) {
      throw new ApiError(400, '商戶或備註不可為空');
    }
    const nextIsRecurring = input.isRecurring ?? existing.isRecurring;
    const nextExcludeFromBudget = input.excludeFromBudget ?? existing.excludeFromBudget;
    const nextNote =
      input.note !== undefined ? (input.note?.trim() ? input.note.trim() : null) : existing.note;

    let nextOccurredAt = existing.occurredAt;
    if (input.occurredAt !== undefined) {
      const d = new Date(input.occurredAt);
      if (Number.isNaN(d.getTime())) {
        throw new ApiError(400, '無效的交易時間 (occurredAt)');
      }
      nextOccurredAt = d.toISOString();
    }

    const roles = resolveExistingLineRoles(existing);
    const accountId = input.accountId ?? roles.paymentAccountId;
    const counterAccountId = input.counterAccountId ?? roles.counterAccountId;
    const expenseAccountId = input.expenseAccountId ?? roles.expenseAccountId;
    const revenueAccountId = input.revenueAccountId ?? roles.revenueAccountId;

    if (!accountId) {
      throw new ApiError(400, '缺少主要帳戶 (accountId)');
    }

    let nextAmountCents: number;
    let newLines: PlannedLine[];

    if (input.splits !== undefined) {
      if (nextTxKind !== 'expense' && nextTxKind !== 'refund') {
        throw new ApiError(400, '只有支出或 AA 退款支援拆帳');
      }
      const splitSum = input.splits.reduce((sum, s) => sum + toSafeCents(s.amountCents), 0);
      nextAmountCents =
        input.amountCents !== undefined ? toSafeCents(input.amountCents) : splitSum;
      newLines = await buildSplitEntryLines(tx, {
        txKind: nextTxKind,
        accountId,
        amountCents: nextAmountCents,
        splits: input.splits,
      });
    } else if (
      existing.isSplit &&
      (nextTxKind === 'expense' || nextTxKind === 'refund') &&
      input.expenseAccountId === undefined
    ) {
      nextAmountCents =
        input.amountCents !== undefined ? toSafeCents(input.amountCents) : existing.amountCents;
      if (nextAmountCents !== existing.amountCents) {
        throw new ApiError(
          400,
          '修改拆帳交易總金額時，請同時提供更新後的拆帳明細或指定單一分類',
        );
      }
      const payAcc = await getAccountOrThrow(tx, accountId);
      if (payAcc.kind !== 'asset' && payAcc.kind !== 'liability') {
        throw new ApiError(400, '付款帳戶必須為資產或信用卡負債');
      }

      const existingSplitLines = existing.lines.filter((l) => l.accountKind === 'expense');
      newLines = existingSplitLines.map((l) => {
        const amt = Math.abs(toSafeCents(l.deltaCents));
        return {
          accountId: l.accountId,
          side: nextTxKind === 'expense' ? 'debit' : 'credit',
          deltaCents: nextTxKind === 'expense' ? amt : -amt,
          note: l.note ?? null,
        };
      });

      newLines.push({
        accountId: payAcc.id,
        side: nextTxKind === 'expense' ? 'credit' : 'debit',
        deltaCents:
          nextTxKind === 'expense'
            ? payAcc.kind === 'asset'
              ? -nextAmountCents
              : nextAmountCents
            : payAcc.kind === 'asset'
              ? nextAmountCents
              : -nextAmountCents,
      });
    } else {
      nextAmountCents =
        input.amountCents !== undefined ? toSafeCents(input.amountCents) : existing.amountCents;
      newLines = await buildDoubleEntryLines(tx, {
        txKind: nextTxKind,
        amountCents: nextAmountCents,
        accountId,
        counterAccountId,
        expenseAccountId,
        revenueAccountId,
      });
    }

    const nextOriginalCurrency =
      input.originalCurrency !== undefined
        ? input.originalCurrency.trim().toUpperCase()
        : existing.originalCurrency;
    const nextOriginalAmountCents =
      input.originalAmountCents !== undefined
        ? input.originalAmountCents !== null
          ? toSafeCents(input.originalAmountCents)
          : nextAmountCents
        : nextOriginalCurrency === 'HKD'
          ? nextAmountCents
          : (existing.originalAmountCents ?? nextAmountCents);
    const nextFxRate =
      nextOriginalCurrency === 'HKD'
        ? 1.0
        : input.fxRate !== undefined
          ? input.fxRate
          : existing.fxRate;
    const nextReceiptKey =
      input.receiptKey !== undefined
        ? input.receiptKey?.trim()
          ? input.receiptKey.trim()
          : null
        : existing.receiptKey;

    await rollbackJournalLines(tx, entryId);

    await tx.query(
      `UPDATE journal_entries
       SET tx_kind = $1,
           merchant_name = $2,
           amount_cents = $3,
           original_currency = $4,
           original_amount_cents = $5,
           fx_rate = $6,
           receipt_key = $7,
           note = $8,
           is_recurring = $9,
           exclude_from_budget = $10,
           is_user_locked = TRUE,
           status = 'confirmed',
           occurred_at = $11
       WHERE id = $12`,
      [
        nextTxKind,
        nextMerchant,
        nextAmountCents,
        nextOriginalCurrency,
        nextOriginalAmountCents,
        nextFxRate,
        nextReceiptKey,
        nextNote,
        nextIsRecurring,
        nextExcludeFromBudget,
        nextOccurredAt,
        entryId,
      ],
    );

    await applyJournalLines(tx, entryId, newLines);

    if (input.tags !== undefined) {
      await syncEntryTagsTx(tx, entryId, input.tags);
    }

    const dedupeRes = await tx.query<{ dedupe_key: string | null }>(
      `SELECT dedupe_key FROM journal_entries WHERE id = $1 LIMIT 1`,
      [entryId],
    );
    const dedupeKey = dedupeRes.rows[0]?.dedupe_key ?? null;
    const recurringMatch = dedupeKey
      ? /^recurring:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):/i.exec(
          dedupeKey,
        )
      : null;
    if (recurringMatch?.[1]) {
      await tx.query(
        `UPDATE recurring_rules SET last_amount_cents = $1 WHERE id = $2`,
        [nextAmountCents, recurringMatch[1]],
      );
    }

    const [updated] = await fetchEntriesWithLines(tx, [entryId]);
    if (!updated) {
      throw new ApiError(500, '讀取更新後交易失敗');
    }
    return updated;
  });
}

/**
 * POST /api/transactions/batch 原子批量刪除或修改交易。
 */
export async function batchTransactions(
  db: DbClient,
  input: BatchTransactionsInput,
): Promise<
  | { deletedCount: number; entryIds: string[] }
  | { updatedCount: number; entries: JournalEntryDto[] }
> {
  return db.transaction(async (tx) => {
    const existingEntries = await fetchEntriesWithLines(tx, input.entryIds);
    if (existingEntries.length !== input.entryIds.length) {
      throw new ApiError(404, '部分選取的交易不存在，已取消整批操作');
    }

    if (input.action === 'delete') {
      const rollbackDeltas = new Map<string, number>();
      for (const entry of existingEntries) {
        for (const line of entry.lines) {
          const delta = toSafeCents(line.deltaCents);
          rollbackDeltas.set(line.accountId, (rollbackDeltas.get(line.accountId) ?? 0) - delta);
        }
      }
      await applyAccountBalanceDeltas(tx, rollbackDeltas);
      await tx.query(`DELETE FROM journal_entries WHERE id = ANY($1::uuid[])`, [input.entryIds]);
      return {
        deletedCount: input.entryIds.length,
        entryIds: input.entryIds,
      };
    }

    const { updates } = input;
    if (existingEntries.some((e) => e.txKind === 'adjustment')) {
      throw new ApiError(400, '餘額校準分錄不可進行批量修改');
    }

    const needsLineRewrite =
      updates.accountId !== undefined || updates.expenseAccountId !== undefined;

    const preloadIds = new Set<string>();
    if (updates.accountId) preloadIds.add(updates.accountId);
    if (updates.expenseAccountId) preloadIds.add(updates.expenseAccountId);

    const rolesByEntryId = new Map<string, ReturnType<typeof resolveExistingLineRoles>>();
    for (const entry of existingEntries) {
      const roles = resolveExistingLineRoles(entry);
      rolesByEntryId.set(entry.id, roles);
      if (needsLineRewrite) {
        if (roles.paymentAccountId) preloadIds.add(roles.paymentAccountId);
        if (roles.counterAccountId) preloadIds.add(roles.counterAccountId);
        if (roles.expenseAccountId) preloadIds.add(roles.expenseAccountId);
        if (roles.revenueAccountId) preloadIds.add(roles.revenueAccountId);
      }
    }

    const accountsById = new Map<string, AccountRow>();
    if (preloadIds.size > 0) {
      const accRes = await tx.query<AccountRow>(
        `SELECT id, name, kind, sub_type, currency, icon, sort_order, balance_cents, is_active,
                statement_day, payment_due_day, created_at
         FROM accounts
         WHERE id = ANY($1::uuid[])`,
        [Array.from(preloadIds)],
      );
      for (const acc of accRes.rows) {
        accountsById.set(acc.id, acc);
      }
    }

    const newAccount = updates.accountId ? accountsById.get(updates.accountId) ?? null : null;
    if (updates.accountId && !newAccount) {
      throw new ApiError(404, `找不到指定帳戶 (${updates.accountId})`);
    }
    const newExpenseAccount = updates.expenseAccountId
      ? accountsById.get(updates.expenseAccountId) ?? null
      : null;
    if (updates.expenseAccountId && !newExpenseAccount) {
      throw new ApiError(404, `找不到指定帳戶 (${updates.expenseAccountId})`);
    }
    if (newExpenseAccount && newExpenseAccount.kind !== 'expense') {
      throw new ApiError(400, '指定分類帳戶類型必須為 expense');
    }

    let fallbackUncatAccount: AccountRow | undefined;
    let fallbackRevenueAccount: AccountRow | undefined;

    const netBalanceDeltas = new Map<string, number>();
    const addBalanceDelta = (accId: string, delta: number) => {
      netBalanceDeltas.set(accId, (netBalanceDeltas.get(accId) ?? 0) + delta);
    };

    const entriesToRewriteIds: string[] = [];
    const newLineRows: Array<{
      entryId: string;
      accountId: string;
      side: JournalSide;
      deltaCents: number;
      note?: string | null;
    }> = [];

    for (const entry of existingEntries) {
      if (updates.expenseAccountId !== undefined) {
        if (entry.txKind !== 'expense' && entry.txKind !== 'refund') {
          throw new ApiError(400, '所選交易包含非支出／退款紀錄，無法批量修改分類');
        }
        if (entry.isSplit) {
          throw new ApiError(400, '批量修改分類不支援已拆帳交易，請單獨編輯');
        }
      }

      if (updates.excludeFromBudget !== undefined) {
        if (entry.txKind !== 'expense' && entry.txKind !== 'refund') {
          throw new ApiError(400, '只有支出或 AA 退款可批量修改計入收支設定');
        }
      }

      if (updates.isRecurring !== undefined && entry.txKind !== 'expense') {
        throw new ApiError(400, '只有支出交易可批量修改固定訂閱標記');
      }

      const roles = rolesByEntryId.get(entry.id)!;

      if (newAccount) {
        if (
          (entry.txKind === 'income' || entry.txKind === 'transfer') &&
          newAccount.kind !== 'asset'
        ) {
          throw new ApiError(400, '收入或轉帳的主要帳戶必須為資產帳戶 (asset)');
        }
        if (
          (entry.txKind === 'expense' || entry.txKind === 'refund') &&
          newAccount.kind !== 'asset' &&
          newAccount.kind !== 'liability'
        ) {
          throw new ApiError(400, '支出或退款的付款帳戶必須為資產或信用卡負債');
        }
        if (entry.txKind === 'transfer' && roles.counterAccountId === newAccount.id) {
          throw new ApiError(400, '轉出與轉入帳戶不可相同');
        }
      }

      if (needsLineRewrite) {
        let plannedLines: PlannedLine[];
        if (entry.isSplit && newAccount) {
          const splitLines = entry.lines
            .filter((l) => l.accountKind === 'expense')
            .map((l) => ({
              accountId: l.accountId,
              side: l.side,
              deltaCents: toSafeCents(l.deltaCents),
              note: l.note ?? null,
            }));
          const paymentDelta =
            entry.txKind === 'expense'
              ? newAccount.kind === 'asset'
                ? -entry.amountCents
                : entry.amountCents
              : newAccount.kind === 'asset'
                ? entry.amountCents
                : -entry.amountCents;
          plannedLines = [
            ...splitLines,
            {
              accountId: newAccount.id,
              side: entry.txKind === 'expense' ? 'credit' : 'debit',
              deltaCents: paymentDelta,
            },
          ];
        } else {
          const targetAccountId = newAccount?.id ?? roles.paymentAccountId;
          if (!targetAccountId) {
            throw new ApiError(400, '無法辨識交易主要帳戶');
          }
          const primaryAcc = accountsById.get(targetAccountId);
          if (!primaryAcc) {
            throw new ApiError(404, `找不到指定帳戶 (${targetAccountId})`);
          }

          let counterAcc: AccountRow | undefined;
          let expenseAcc: AccountRow | undefined;
          let revenueAcc: AccountRow | undefined;

          const effectiveTxKind = entry.txKind as Exclude<TransactionKind, 'adjustment'>;
          if (effectiveTxKind === 'expense') {
            const expId = newExpenseAccount?.id ?? roles.expenseAccountId;
            if (expId) {
              expenseAcc = accountsById.get(expId);
              if (!expenseAcc) {
                throw new ApiError(404, `找不到指定帳戶 (${expId})`);
              }
            } else {
              if (!fallbackUncatAccount) {
                fallbackUncatAccount = await getSystemAccount(
                  tx,
                  SYSTEM_UNCAT_ACCOUNT_NAME,
                  'expense',
                );
              }
              expenseAcc = fallbackUncatAccount;
            }
          } else if (effectiveTxKind === 'income') {
            if (roles.revenueAccountId) {
              revenueAcc = accountsById.get(roles.revenueAccountId);
              if (!revenueAcc) {
                throw new ApiError(404, `找不到指定帳戶 (${roles.revenueAccountId})`);
              }
            } else {
              if (!fallbackRevenueAccount) {
                fallbackRevenueAccount = await getSystemAccount(
                  tx,
                  SYSTEM_REVENUE_ACCOUNT_NAME,
                  'revenue',
                );
              }
              revenueAcc = fallbackRevenueAccount;
            }
          } else if (effectiveTxKind === 'transfer') {
            if (!roles.counterAccountId) {
              throw new ApiError(400, '轉帳必須提供轉入帳戶 (counterAccountId)');
            }
            counterAcc = accountsById.get(roles.counterAccountId);
            if (!counterAcc) {
              throw new ApiError(404, `找不到指定帳戶 (${roles.counterAccountId})`);
            }
          } else if (effectiveTxKind === 'refund') {
            const expId = newExpenseAccount?.id ?? roles.expenseAccountId;
            if (!expId) {
              throw new ApiError(400, 'AA 夾錢／退款必須關聯支出分類帳戶');
            }
            expenseAcc = accountsById.get(expId);
            if (!expenseAcc) {
              throw new ApiError(404, `找不到指定帳戶 (${expId})`);
            }
          }

          plannedLines = planDoubleEntryLinesFromAccounts(
            primaryAcc,
            counterAcc,
            expenseAcc,
            revenueAcc,
            {
              txKind: effectiveTxKind,
              amountCents: entry.amountCents,
            },
          );
        }

        entriesToRewriteIds.push(entry.id);
        for (const oldLine of entry.lines) {
          addBalanceDelta(oldLine.accountId, -toSafeCents(oldLine.deltaCents));
        }
        for (const newLine of plannedLines) {
          addBalanceDelta(newLine.accountId, newLine.deltaCents);
          newLineRows.push({
            entryId: entry.id,
            accountId: newLine.accountId,
            side: newLine.side,
            deltaCents: newLine.deltaCents,
            note: newLine.note ?? null,
          });
        }
      }
    }

    if (entriesToRewriteIds.length > 0) {
      await tx.query(`DELETE FROM journal_lines WHERE entry_id = ANY($1::uuid[])`, [
        entriesToRewriteIds,
      ]);
      await batchInsertJournalLines(tx, newLineRows);
      await applyAccountBalanceDeltas(tx, netBalanceDeltas);
    }

    const updateIds = existingEntries.map((e) => e.id);
    const nextExcludes = existingEntries.map((e) => updates.excludeFromBudget ?? e.excludeFromBudget);
    const nextRecurrings = existingEntries.map((e) => updates.isRecurring ?? e.isRecurring);
    await tx.query(
      `UPDATE journal_entries AS je
       SET exclude_from_budget = v.exclude_from_budget,
           is_recurring = v.is_recurring,
           status = 'confirmed',
           is_user_locked = TRUE
       FROM UNNEST($1::uuid[], $2::boolean[], $3::boolean[]) AS v(id, exclude_from_budget, is_recurring)
       WHERE je.id = v.id`,
      [updateIds, nextExcludes, nextRecurrings],
    );

    const updatedEntries = await fetchEntriesWithLines(tx, input.entryIds);
    return {
      updatedCount: updatedEntries.length,
      entries: updatedEntries,
    };
  });
}

/**
 * DELETE /api/transactions/:id 核心邏輯：原子回滾餘額後刪除交易。
 */
export async function deleteTransaction(db: DbClient, entryId: string): Promise<void> {
  await db.transaction(async (tx) => {
    const check = await tx.query<{ id: string }>(
      `SELECT id FROM journal_entries WHERE id = $1 LIMIT 1`,
      [entryId],
    );
    if (!check.rows[0]) {
      throw new ApiError(404, '找不到指定交易');
    }

    await rollbackJournalLines(tx, entryId);
    await tx.query(`DELETE FROM journal_entries WHERE id = $1`, [entryId]);
  });
}

/**
 * PATCH /api/transactions/:id/confirm 審核 pending_review 交易。
 */
export async function confirmTransaction(
  db: DbClient,
  entryId: string,
  input: ConfirmTransactionInput,
): Promise<{ entry: JournalEntryDto; createdRuleKeyword: string | null }> {
  return db.transaction(async (tx) => {
    const existingList = await fetchEntriesWithLines(tx, [entryId]);
    const existing = existingList[0];
    if (!existing) {
      throw new ApiError(404, '找不到指定交易');
    }

    const paymentLine =
      existing.lines.find((l) => l.accountKind === 'asset' || l.accountKind === 'liability') ??
      existing.lines.find((l) => l.side === 'credit');

    if (!paymentLine) {
      throw new ApiError(400, '無法辨識原交易的付款帳戶');
    }

    const merchantName = input.merchantName?.trim() ?? existing.merchantName;
    await rollbackJournalLines(tx, entryId);

    let nextTxKind: TransactionKind = 'expense';
    let newLines: PlannedLine[];
    let createdRuleKeyword: string | null = null;

    if (input.action === 'transfer') {
      nextTxKind = 'transfer';
      newLines = await buildDoubleEntryLines(tx, {
        txKind: 'transfer',
        amountCents: existing.amountCents,
        accountId: paymentLine.accountId,
        counterAccountId: input.destinationAccountId,
      });
    } else {
      nextTxKind = 'expense';
      newLines = await buildDoubleEntryLines(tx, {
        txKind: 'expense',
        amountCents: existing.amountCents,
        accountId: paymentLine.accountId,
        expenseAccountId: input.expenseAccountId,
      });

      if (input.rememberRule && input.expenseAccountId) {
        const keyword = (input.ruleKeyword?.trim() || merchantName).trim();
        if (keyword.length > 0) {
          const existingRule = await tx.query<{ id: string }>(
            `SELECT id FROM merchant_rules WHERE LOWER(keyword) = LOWER($1) LIMIT 1`,
            [keyword],
          );
          if (existingRule.rows[0]) {
            await tx.query(
              `UPDATE merchant_rules
               SET expense_account_id = $1, is_active = TRUE, priority = LEAST(priority, 10)
               WHERE id = $2`,
              [input.expenseAccountId, existingRule.rows[0].id],
            );
          } else {
            await tx.query(
              `INSERT INTO merchant_rules (keyword, expense_account_id, priority, is_active)
               VALUES ($1, $2, 10, TRUE)`,
              [keyword, input.expenseAccountId],
            );
          }
          createdRuleKeyword = keyword;
        }
      }
    }

    await tx.query(
      `UPDATE journal_entries
       SET tx_kind = $1,
           merchant_name = $2,
           status = 'confirmed',
           is_user_locked = TRUE
       WHERE id = $3`,
      [nextTxKind, merchantName, entryId],
    );

    await applyJournalLines(tx, entryId, newLines);

    const maybeTags = (input as { tags?: ReadonlyArray<string> }).tags;
    if (maybeTags !== undefined) {
      await syncEntryTagsTx(tx, entryId, maybeTags);
    }

    const dedupeRes = await tx.query<{ dedupe_key: string | null }>(
      `SELECT dedupe_key FROM journal_entries WHERE id = $1 LIMIT 1`,
      [entryId],
    );
    const dedupeKey = dedupeRes.rows[0]?.dedupe_key ?? null;
    const recurringMatch = dedupeKey
      ? /^recurring:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):/i.exec(
          dedupeKey,
        )
      : null;
    if (recurringMatch?.[1]) {
      await tx.query(
        `UPDATE recurring_rules SET last_amount_cents = $1 WHERE id = $2`,
        [existing.amountCents, recurringMatch[1]],
      );
    }

    const [updated] = await fetchEntriesWithLines(tx, [entryId]);
    if (!updated) {
      throw new ApiError(500, '讀取確認後交易失敗');
    }

    return {
      entry: updated,
      createdRuleKeyword,
    };
  });
}

/**
 * POST /api/accounts/:id/reconcile 升級版一鍵餘額校準：
 * - mode = 'adjustment'（預設）：寫入 adjustment 分錄對沖 equity:餘額校準（不計支出）
 * - mode = 'expense'（專治 Watch 八達通）：直接將差額計入指定支出分類（例如「交通」）
 */
export async function reconcileAccount(
  db: DbClient,
  accountId: string,
  actualBalanceCents: number,
  note?: string,
  mode: 'adjustment' | 'expense' = 'adjustment',
  expenseAccountId?: string,
): Promise<{
  accountId: string;
  previousBalanceCents: number;
  actualBalanceCents: number;
  diffCents: number;
  mode: 'adjustment' | 'expense';
  entry: JournalEntryDto | null;
}> {
  const targetBalance = toSafeCents(actualBalanceCents);

  return db.transaction(async (tx) => {
    const account = await getAccountOrThrow(tx, accountId);
    if (account.kind !== 'asset' && account.kind !== 'liability') {
      throw new ApiError(400, '僅可針對資產 (asset) 或負債 (liability) 帳戶執行餘額校準');
    }
    if (account.kind === 'liability' && targetBalance < 0) {
      throw new ApiError(400, '信用卡未還欠款不可為負數');
    }

    const currentBalance = toSafeCents(account.balance_cents);
    const diff = targetBalance - currentBalance;

    if (diff === 0) {
      return {
        accountId: account.id,
        previousBalanceCents: currentBalance,
        actualBalanceCents: targetBalance,
        diffCents: 0,
        mode,
        entry: null,
      };
    }

    const absDiff = Math.abs(diff);

    // 模式 1：將差額直接計入指定支出分類（例如八達通每週校準計入交通）
    if (mode === 'expense') {
      if (!expenseAccountId) {
        throw new ApiError(400, '請選擇要計入的支出分類');
      }
      const expenseAcc = await getAccountOrThrow(tx, expenseAccountId);
      if (expenseAcc.kind !== 'expense') {
        throw new ApiError(400, '指定的分類必須為支出分類 (expense)');
      }

      // 資產減少或信用卡欠款增加 -> 支出 (expense)；反之 -> 抵銷退款 (refund)
      const isSpending =
        (account.kind === 'asset' && diff < 0) || (account.kind === 'liability' && diff > 0);
      const txKind: TransactionKind = isSpending ? 'expense' : 'refund';
      const label = note?.trim()
        ? `${account.name} 校準 (${expenseAcc.name}) - ${note.trim()}`
        : `${account.name} 校準 (${expenseAcc.name})`;

      const insertRes = await tx.query<{ id: string }>(
        `INSERT INTO journal_entries
           (tx_kind, merchant_name, amount_cents, original_currency, original_amount_cents,
            fx_rate, source, status, is_recurring, exclude_from_budget, is_user_locked, occurred_at)
         VALUES
           ($1, $2, $3, 'HKD', $3, 1.0, 'reconcile', 'reconciled', FALSE, FALSE, TRUE, NOW())
         RETURNING id`,
        [txKind, label, absDiff],
      );

      const entryId = insertRes.rows[0]?.id;
      if (!entryId) {
        throw new ApiError(500, '建立分類校準分錄失敗');
      }

      const lines = await buildDoubleEntryLines(tx, {
        txKind,
        amountCents: absDiff,
        accountId: account.id,
        expenseAccountId: expenseAcc.id,
      });

      await applyJournalLines(tx, entryId, lines);
      const [entry] = await fetchEntriesWithLines(tx, [entryId]);

      return {
        accountId: account.id,
        previousBalanceCents: currentBalance,
        actualBalanceCents: targetBalance,
        diffCents: diff,
        mode,
        entry: entry ?? null,
      };
    }

    // 模式 2：一般餘額校準（對沖 equity:餘額校準，不計支出）
    const equityAccount = await getSystemAccount(tx, SYSTEM_EQUITY_ADJUSTMENT_NAME, 'equity');

    const targetSide: JournalSide =
      account.kind === 'asset'
        ? diff > 0
          ? 'debit'
          : 'credit'
        : diff > 0
          ? 'credit'
          : 'debit';
    const equitySide: JournalSide = targetSide === 'debit' ? 'credit' : 'debit';

    const label = note?.trim()
      ? `餘額校準 (${account.name}) - ${note.trim()}`
      : `餘額校準 (${account.name})`;

    const insertRes = await tx.query<{ id: string }>(
      `INSERT INTO journal_entries
         (tx_kind, merchant_name, amount_cents, original_currency, original_amount_cents,
          fx_rate, source, status, is_recurring, exclude_from_budget, is_user_locked, occurred_at)
       VALUES
         ('adjustment', $1, $2, 'HKD', $2, 1.0, 'reconcile', 'reconciled', FALSE, FALSE, TRUE, NOW())
       RETURNING id`,
      [label, absDiff],
    );

    const entryId = insertRes.rows[0]?.id;
    if (!entryId) {
      throw new ApiError(500, '建立餘額校準分錄失敗');
    }

    const lines: PlannedLine[] = [
      { accountId: account.id, side: targetSide, deltaCents: diff },
      { accountId: equityAccount.id, side: equitySide, deltaCents: -diff },
    ];

    await applyJournalLines(tx, entryId, lines);
    const [entry] = await fetchEntriesWithLines(tx, [entryId]);

    return {
      accountId: account.id,
      previousBalanceCents: currentBalance,
      actualBalanceCents: targetBalance,
      diffCents: diff,
      mode,
      entry: entry ?? null,
    };
  });
}

/**
 * POST /api/accounts 建立資產或信用卡負債帳戶；若有非零初始餘額，原子寫入開戶校準分錄。
 */
export async function createAccount(
  db: DbClient,
  input: CreateAccountInput,
): Promise<AccountDto> {
  const name = input.name.trim();
  const initialBalanceCents = toSafeCents(input.initialBalanceCents ?? 0);
  if (input.kind === 'liability' && initialBalanceCents < 0) {
    throw new ApiError(400, '信用卡／負債帳戶的初始未還欠款不可為負數');
  }

  return db.transaction(async (tx) => {
    const dup = await tx.query<{ id: string }>(
      `SELECT id FROM accounts
       WHERE kind = $1 AND LOWER(name) = LOWER($2) AND is_active = TRUE
       LIMIT 1`,
      [input.kind, name],
    );
    if (dup.rows[0]) {
      throw new ApiError(409, `已存在相同名稱的活躍帳戶「${name}」`);
    }

    const maxSortRes = await tx.query<{ max_sort: number }>(
      `SELECT COALESCE(MAX(sort_order), 0)::int AS max_sort
       FROM accounts
       WHERE kind IN ('asset', 'liability')`,
    );
    const nextSortOrder = Number(maxSortRes.rows[0]?.max_sort ?? 0) + 1;
    const subType = input.subType ?? 'general';
    const currency = (input.currency ?? 'HKD').trim().toUpperCase();
    const icon = input.icon?.trim() || defaultAccountIcon(input.kind, subType);
    const statementDay =
      input.kind === 'liability' && input.statementDay !== undefined ? input.statementDay : null;
    const paymentDueDay =
      input.kind === 'liability' && input.paymentDueDay !== undefined ? input.paymentDueDay : null;

    const insertAcc = await tx.query<AccountRow>(
      `INSERT INTO accounts (name, kind, sub_type, currency, icon, sort_order, balance_cents, is_active, statement_day, payment_due_day)
       VALUES ($1, $2, $3, $4, $5, $6, 0, TRUE, $7, $8)
       RETURNING id, name, kind, sub_type, currency, icon, sort_order, balance_cents, is_active, statement_day, payment_due_day, created_at`,
      [name, input.kind, subType, currency, icon, nextSortOrder, statementDay, paymentDueDay],
    );
    const createdAcc = insertAcc.rows[0];
    if (!createdAcc) {
      throw new ApiError(500, '建立帳戶失敗');
    }

    if (initialBalanceCents !== 0) {
      const equityAccount = await getSystemAccount(tx, SYSTEM_EQUITY_ADJUSTMENT_NAME, 'equity');
      const absInitial = Math.abs(initialBalanceCents);
      const label = `開戶初始餘額 (${name})`;

      const insertEntry = await tx.query<{ id: string }>(
        `INSERT INTO journal_entries
           (tx_kind, merchant_name, amount_cents, original_currency, original_amount_cents,
            fx_rate, source, status, is_recurring, exclude_from_budget, is_user_locked, occurred_at)
         VALUES
           ('adjustment', $1, $2, 'HKD', $2, 1.0, 'manual', 'reconciled', FALSE, FALSE, TRUE, NOW())
         RETURNING id`,
        [label, absInitial],
      );
      const entryId = insertEntry.rows[0]?.id;
      if (!entryId) {
        throw new ApiError(500, '建立開戶初始餘額分錄失敗');
      }

      const lines: PlannedLine[] =
        input.kind === 'asset'
          ? [
              {
                accountId: createdAcc.id,
                side: initialBalanceCents > 0 ? 'debit' : 'credit',
                deltaCents: initialBalanceCents,
              },
              {
                accountId: equityAccount.id,
                side: initialBalanceCents > 0 ? 'credit' : 'debit',
                deltaCents: -initialBalanceCents,
              },
            ]
          : [
              {
                accountId: createdAcc.id,
                side: 'credit',
                deltaCents: initialBalanceCents,
              },
              {
                accountId: equityAccount.id,
                side: 'debit',
                deltaCents: -initialBalanceCents,
              },
            ];

      await applyJournalLines(tx, entryId, lines);
    }

    const finalAcc = await getAccountOrThrow(tx, createdAcc.id);
    return mapAccountRow(finalAcc);
  });
}

/**
 * PATCH /api/accounts/:id 更新帳戶或分類屬性（名稱、類型、幣種、圖示、封存/啟用）。
 */
export async function updateAccount(
  db: DbClient,
  accountId: string,
  input: UpdateAccountInput,
): Promise<AccountDto> {
  return db.transaction(async (tx) => {
    const existing = await getAccountOrThrow(tx, accountId);

    const nextName = input.name !== undefined ? input.name.trim() : existing.name;
    const nextIsActive = input.isActive !== undefined ? input.isActive : existing.is_active;

    if (SYSTEM_PROTECTED_ACCOUNT_NAMES.has(existing.name)) {
      if (input.name !== undefined && nextName !== existing.name) {
        throw new ApiError(400, `系統預設帳戶「${existing.name}」不可重新命名`);
      }
      if (input.isActive === false) {
        throw new ApiError(400, `系統預設帳戶「${existing.name}」不可停用`);
      }
    }

    if (nextIsActive && (input.name !== undefined || input.isActive === true)) {
      const dup = await tx.query<{ id: string }>(
        `SELECT id FROM accounts
         WHERE kind = $1 AND LOWER(name) = LOWER($2) AND is_active = TRUE AND id <> $3
         LIMIT 1`,
        [existing.kind, nextName, accountId],
      );
      if (dup.rows[0]) {
        throw new ApiError(409, `已存在相同名稱的活躍帳戶「${nextName}」`);
      }
    }

    const nextSubType = input.subType ?? existing.sub_type;
    const nextCurrency =
      input.currency !== undefined ? input.currency.trim().toUpperCase() : existing.currency;
    const nextIcon = input.icon !== undefined ? input.icon.trim() : existing.icon;
    const nextStatementDay =
      existing.kind === 'liability'
        ? input.statementDay !== undefined
          ? input.statementDay
          : existing.statement_day
        : null;
    const nextPaymentDueDay =
      existing.kind === 'liability'
        ? input.paymentDueDay !== undefined
          ? input.paymentDueDay
          : existing.payment_due_day
        : null;

    await tx.query(
      `UPDATE accounts
       SET name = $1,
           sub_type = $2,
           currency = $3,
           icon = $4,
           is_active = $5,
           statement_day = $6,
           payment_due_day = $7
       WHERE id = $8`,
      [
        nextName,
        nextSubType,
        nextCurrency,
        nextIcon,
        nextIsActive,
        nextStatementDay,
        nextPaymentDueDay,
        accountId,
      ],
    );

    if (existing.kind === 'expense' && input.icon !== undefined) {
      const paydayRes = await tx.query<{ payday_of_month: number }>(
        `SELECT payday_of_month FROM budget_settings WHERE id = 1 LIMIT 1`,
      );
      const payday = Number(paydayRes.rows[0]?.payday_of_month ?? DEFAULT_PAYDAY_OF_MONTH);
      const { cycleKey } = getHkBillingCycle(payday);
      await tx.query(
        `UPDATE envelopes
         SET icon = $1
         WHERE expense_account_id = $2 AND month_key = $3`,
        [nextIcon, accountId, cycleKey],
      );
    }

    const updated = await getAccountOrThrow(tx, accountId);
    return mapAccountRow(updated);
  });
}

/**
 * PUT /api/accounts/reorder 原子更新帳戶顯示排序。
 */
export async function reorderAccounts(db: DbClient, accountIds: string[]): Promise<void> {
  await db.transaction(async (tx) => {
    const check = await tx.query<{ id: string }>(
      `SELECT id FROM accounts WHERE id = ANY($1::uuid[])`,
      [accountIds],
    );
    if (check.rows.length !== accountIds.length) {
      throw new ApiError(404, '部分指定帳戶不存在');
    }

    const orders = accountIds.map((_, idx) => idx + 1);
    await tx.query(
      `UPDATE accounts AS a
       SET sort_order = v.ord
       FROM UNNEST($1::uuid[], $2::int[]) AS v(id, ord)
       WHERE a.id = v.id`,
      [accountIds, orders],
    );
  });
}

export type DeleteCategoryResult =
  | { deleted: false; mode: 'disabled'; usageCount: number }
  | { deleted: true; mode: 'hard_delete'; usageCount: 0 }
  | { deleted: true; mode: 'reassigned'; usageCount: number; reassignToAccountId: string }
  | { conflict: true; error: string; usageCount: number; requiresResolution: true };

/**
 * DELETE /api/accounts/:id 安全刪除支出分類（支援未用硬刪除、停用、或原子轉移歷史紀錄至另一分類）。
 */
export async function deleteCategory(
  db: DbClient,
  accountId: string,
  options: { mode?: 'disable' | 'reassign'; reassignToAccountId?: string },
): Promise<DeleteCategoryResult> {
  return db.transaction(async (tx) => {
    const account = await getAccountOrThrow(tx, accountId);
    if (account.kind !== 'expense') {
      throw new ApiError(400, '僅支出分類支援刪除，付款帳戶請使用封存功能');
    }
    if (SYSTEM_PROTECTED_ACCOUNT_NAMES.has(account.name)) {
      throw new ApiError(400, `系統預設分類「${account.name}」不可刪除`);
    }

    const usageRes = await tx.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM journal_lines WHERE account_id = $1`,
      [accountId],
    );
    const usageCount = Number(usageRes.rows[0]?.cnt ?? 0);

    if (options.mode === 'disable') {
      await tx.query(`UPDATE accounts SET is_active = FALSE WHERE id = $1`, [accountId]);
      return {
        deleted: false,
        mode: 'disabled',
        usageCount,
      };
    }

    if (usageCount === 0) {
      await tx.query(
        `UPDATE recurring_rules SET expense_account_id = NULL WHERE expense_account_id = $1`,
        [accountId],
      );
      await tx.query(`DELETE FROM merchant_rules WHERE expense_account_id = $1`, [accountId]);
      await tx.query(`DELETE FROM envelopes WHERE expense_account_id = $1`, [accountId]);
      await tx.query(`DELETE FROM accounts WHERE id = $1`, [accountId]);
      return {
        deleted: true,
        mode: 'hard_delete',
        usageCount: 0,
      };
    }

    if (options.mode === 'reassign') {
      if (!options.reassignToAccountId) {
        throw new ApiError(400, '轉移分類時必須指定目標分類 (reassignToAccountId)');
      }
      if (options.reassignToAccountId === accountId) {
        throw new ApiError(400, '目標分類不可與刪除分類相同');
      }

      const target = await getAccountOrThrow(tx, options.reassignToAccountId);
      if (target.kind !== 'expense' || !target.is_active) {
        throw new ApiError(400, '目標分類必須為啟用中的支出分類');
      }

      await tx.query(
        `UPDATE journal_lines SET account_id = $1 WHERE account_id = $2`,
        [target.id, accountId],
      );
      await tx.query(
        `UPDATE merchant_rules SET expense_account_id = $1 WHERE expense_account_id = $2`,
        [target.id, accountId],
      );
      await tx.query(
        `UPDATE recurring_rules SET expense_account_id = $1 WHERE expense_account_id = $2`,
        [target.id, accountId],
      );
      await tx.query(
        `UPDATE aa_receivables SET expense_account_id = $1 WHERE expense_account_id = $2`,
        [target.id, accountId],
      );
      await tx.query(
        `UPDATE accounts
         SET balance_cents = COALESCE(
           (SELECT SUM(delta_cents) FROM journal_lines WHERE account_id = $1),
           0
         )
         WHERE id = $1`,
        [target.id],
      );
      await tx.query(`DELETE FROM envelopes WHERE expense_account_id = $1`, [accountId]);
      await tx.query(`DELETE FROM accounts WHERE id = $1`, [accountId]);

      return {
        deleted: true,
        mode: 'reassigned',
        usageCount,
        reassignToAccountId: target.id,
      };
    }

    return {
      conflict: true,
      error: '此分類仍有歷史交易紀錄',
      usageCount,
      requiresResolution: true,
    };
  });
}
