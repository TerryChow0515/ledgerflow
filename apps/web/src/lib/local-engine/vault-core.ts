import {
  aaReceivableInlineInputSchema,
  createAaReceivableSchema,
  createAccountSchema,
  createQuickTemplateSchema,
  createSinkingFundSchema,
  formatHkd,
  getHkBillingCycle,
  getHkDateParts,
  manualBatchTransactionsSchema,
  manualTransactionSchema,
  normalizeMerchantName,
  normalizeTags,
  reconcileAccountSchema,
  resolveBillingCycleDueDateKey,
  resolveCategoryIcon,
  settleAaReceivableSchema,
  sinkingFundTransactionSchema,
  updateAaReceivableSchema,
  updateAccountSchema,
  updateQuickTemplateSchema,
  updateSettingsSchema,
  updateSinkingFundSchema,
  updateTransactionSchema,
  type AaReceivableDto,
  type AccountDto,
  type BatchTransactionsInput,
  type ConfirmTransactionInput,
  type CreateAaReceivableInput,
  type CreateAccountInput,
  type CreateQuickTemplateInput,
  type CreateSinkingFundInput,
  type JournalEntryDto,
  type JournalLineDto,
  type ManualBatchTransactionsInput,
  type ManualTransactionInput,
  type QuickTemplateDto,
  type ReconcileAccountInput,
  type SettingsResponseDto,
  type SettleAaReceivableInput,
  type SinkingFundDto,
  type SinkingFundEventDto,
  type SinkingFundTransactionInput,
  type UpdateAaReceivableInput,
  type UpdateAccountInput,
  type UpdateQuickTemplateInput,
  type UpdateSettingsInput,
  type UpdateSinkingFundInput,
  type UpdateTransactionInput,
} from '@ledgerflow/shared';
import { computeLocalDashboardSummary } from './vault-analytics';
import {
  buildEnvelopeDtos,
  ensureEnvelopesForMonth,
  loadVault,
  mapAaReceivableDto,
  mapSinkingFundDto,
  nextUuid,
  recomputeAllAccountBalances,
  recomputeReservedFundFromSinkingFunds,
  saveVault,
  SYSTEM_EQUITY_NAME,
  SYSTEM_REVENUE_NAME,
  SYSTEM_UNCAT_NAME,
  type LedgerVaultData,
  type StoredAaReceivable,
  type StoredSinkingFund,
  type TrashedEntryRecord,
  type WarrantyRecord,
} from './vault-store';

export class LocalEngineError extends Error {
  status: number;
  data: Record<string, unknown>;

  constructor(message: string, status = 400, data: Record<string, unknown> = {}) {
    super(message);
    this.name = 'LocalEngineError';
    this.status = status;
    this.data = data;
  }
}

function getSystemAccount(
  vault: LedgerVaultData,
  kind: AccountDto['kind'],
  name: string,
): AccountDto {
  const existing = vault.accounts.find((a) => a.kind === kind && a.name === name);
  if (existing) return existing;
  const fallback = vault.accounts.find((a) => a.kind === kind);
  if (fallback) return fallback;
  const created: AccountDto = {
    id: nextUuid(),
    name,
    kind,
    subType: kind === 'equity' ? 'adjustment' : 'general',
    currency: 'HKD',
    icon: kind === 'equity' ? '⚖️' : kind === 'revenue' ? '💰' : '❓',
    sortOrder: 999,
    balanceCents: 0,
    isActive: true,
    statementDay: null,
    paymentDueDay: null,
    createdAt: new Date().toISOString(),
  };
  vault.accounts.push(created);
  return created;
}

function buildEntryLines(
  vault: LedgerVaultData,
  entryId: string,
  params: {
    txKind: 'expense' | 'income' | 'transfer' | 'refund';
    amountCents: number;
    accountId: string;
    counterAccountId?: string | null;
    expenseAccountId?: string | null;
    revenueAccountId?: string | null;
    splits?: Array<{ expenseAccountId: string; amountCents: number; note?: string | null }>;
  },
): { lines: JournalLineDto[]; isSplit: boolean } {
  const byId = new Map(vault.accounts.map((a) => [a.id, a]));
  const payAcc = byId.get(params.accountId);
  if (!payAcc) throw new LocalEngineError('找不到指定的付款／收款帳戶', 404);

  const mkLine = (
    acc: AccountDto,
    side: 'debit' | 'credit',
    deltaCents: number,
    note: string | null = null,
  ): JournalLineDto => ({
    id: nextUuid(),
    entryId,
    accountId: acc.id,
    accountName: acc.name,
    accountKind: acc.kind,
    side,
    deltaCents,
    note,
  });

  if (params.txKind === 'expense') {
    const payDelta = payAcc.kind === 'liability' ? params.amountCents : -params.amountCents;
    const payLine = mkLine(payAcc, 'credit', payDelta);

    if (params.splits && params.splits.length >= 2) {
      const splitLines = params.splits.map((sp) => {
        const expAcc = byId.get(sp.expenseAccountId);
        if (!expAcc || expAcc.kind !== 'expense') {
          throw new LocalEngineError('拆帳項目包含無效的支出分類', 400);
        }
        return mkLine(expAcc, 'debit', sp.amountCents, sp.note ?? null);
      });
      return { lines: [...splitLines, payLine], isSplit: true };
    }

    const expAcc =
      (params.expenseAccountId ? byId.get(params.expenseAccountId) : null) ??
      getSystemAccount(vault, 'expense', SYSTEM_UNCAT_NAME);
    return { lines: [mkLine(expAcc, 'debit', params.amountCents), payLine], isSplit: false };
  }

  if (params.txKind === 'refund') {
    const payDelta = payAcc.kind === 'liability' ? -params.amountCents : params.amountCents;
    const payLine = mkLine(payAcc, 'debit', payDelta);

    if (params.splits && params.splits.length >= 2) {
      const splitLines = params.splits.map((sp) => {
        const expAcc = byId.get(sp.expenseAccountId);
        if (!expAcc || expAcc.kind !== 'expense') {
          throw new LocalEngineError('拆帳項目包含無效的支出分類', 400);
        }
        return mkLine(expAcc, 'credit', -sp.amountCents, sp.note ?? null);
      });
      return { lines: [payLine, ...splitLines], isSplit: true };
    }

    const expAcc =
      (params.expenseAccountId ? byId.get(params.expenseAccountId) : null) ??
      getSystemAccount(vault, 'expense', SYSTEM_UNCAT_NAME);
    return { lines: [payLine, mkLine(expAcc, 'credit', -params.amountCents)], isSplit: false };
  }

  if (params.txKind === 'income') {
    if (payAcc.kind !== 'asset') {
      throw new LocalEngineError('收入必須記入資產帳戶（銀行／PayMe／現金）', 400);
    }
    const revAcc =
      (params.revenueAccountId ? byId.get(params.revenueAccountId) : null) ??
      getSystemAccount(vault, 'revenue', SYSTEM_REVENUE_NAME);
    return {
      lines: [mkLine(payAcc, 'debit', params.amountCents), mkLine(revAcc, 'credit', params.amountCents)],
      isSplit: false,
    };
  }

  // transfer (包含內部轉帳及還卡數)
  if (!params.counterAccountId || params.counterAccountId === params.accountId) {
    throw new LocalEngineError('轉帳目標帳戶不可為空或與來源帳戶相同', 400);
  }
  const destAcc = byId.get(params.counterAccountId);
  if (!destAcc) throw new LocalEngineError('找不到指定的轉帳目標帳戶', 404);

  const srcDelta = payAcc.kind === 'liability' ? params.amountCents : -params.amountCents;
  const destDelta = destAcc.kind === 'liability' ? -params.amountCents : params.amountCents;
  return {
    lines: [mkLine(destAcc, 'debit', destDelta), mkLine(payAcc, 'credit', srcDelta)],
    isSplit: false,
  };
}

function insertManualIntoVault(
  vault: LedgerVaultData,
  input: ManualTransactionInput,
): JournalEntryDto {
  const parsed = manualTransactionSchema.safeParse(input);
  if (!parsed.success) {
    throw new LocalEngineError(parsed.error.issues[0]?.message ?? '交易資料格式無效', 400);
  }
  const data = parsed.data;

  // 冪等防重鍵檢查（離線隊列重複重送保護）
  if (data.clientDedupeKey && vault.dedupeKeys[data.clientDedupeKey]) {
    const existingId = vault.dedupeKeys[data.clientDedupeKey];
    const existing = vault.entries.find((e) => e.id === existingId);
    if (existing) return existing;
  }

  const nowIso = new Date().toISOString();
  const entryId = nextUuid();
  const { lines, isSplit } = buildEntryLines(vault, entryId, {
    txKind: data.txKind,
    amountCents: data.amountCents,
    accountId: data.accountId,
    counterAccountId: data.counterAccountId ?? null,
    expenseAccountId: data.expenseAccountId ?? null,
    revenueAccountId: data.revenueAccountId ?? null,
    splits: data.splits,
  });

  const tags = normalizeTags(data.tags ?? []);
  const entry: JournalEntryDto = {
    id: entryId,
    txKind: data.txKind,
    merchantName: data.merchantName,
    amountCents: data.amountCents,
    originalCurrency: data.originalCurrency ?? 'HKD',
    originalAmountCents:
      data.originalCurrency && data.originalCurrency !== 'HKD'
        ? (data.originalAmountCents ?? data.amountCents)
        : null,
    fxRate: data.originalCurrency && data.originalCurrency !== 'HKD' ? (data.fxRate ?? 1) : 1,
    receiptKey: data.receiptKey ?? null,
    note: data.note ?? null,
    source: 'manual',
    status: 'confirmed',
    isRecurring: data.isRecurring ?? false,
    excludeFromBudget: data.excludeFromBudget ?? false,
    isUserLocked: true,
    isSplit,
    occurredAt: data.occurredAt ?? nowIso,
    createdAt: nowIso,
    tags,
    lines,
  };

  vault.entries.unshift(entry);
  if (data.clientDedupeKey) {
    vault.dedupeKeys[data.clientDedupeKey] = entryId;
  }

  // 隨支出建立 AA 墊支待收款項目
  if (data.txKind === 'expense' && data.aaReceivables && data.aaReceivables.length > 0) {
    const firstExpId =
      data.expenseAccountId ??
      lines.find((l) => l.accountKind === 'expense')?.accountId ??
      null;
    for (const aa of data.aaReceivables) {
      const checked = aaReceivableInlineInputSchema.safeParse(aa);
      if (!checked.success) continue;
      vault.aaReceivables.unshift({
        id: nextUuid(),
        sourceEntryId: entryId,
        counterpartyName: checked.data.counterpartyName,
        merchantName: entry.merchantName,
        totalCents: checked.data.amountCents,
        settledCents: 0,
        expenseAccountId: firstExpId,
        status: 'open',
        note: checked.data.note ?? null,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
    }
  }

  recomputeAllAccountBalances(vault);
  return entry;
}

export async function localCreateManualTransaction(
  payload: ManualTransactionInput,
): Promise<{ entry: JournalEntryDto; dailyAllowanceCents: number }> {
  const vault = await loadVault();
  const entry = insertManualIntoVault(vault, payload);
  await saveVault(vault);
  const summary = await computeLocalDashboardSummary();
  return { entry, dailyAllowanceCents: summary.safeToSpend.dailyAllowanceCents };
}

export async function localCreateManualBatch(
  payload: ManualBatchTransactionsInput,
): Promise<{
  entries: JournalEntryDto[];
  dailyAllowanceCents: number;
  dailyAllowanceDisplay: string;
}> {
  const parsed = manualBatchTransactionsSchema.safeParse(payload);
  if (!parsed.success) {
    throw new LocalEngineError(parsed.error.issues[0]?.message ?? '批量交易資料無效', 400);
  }
  const vault = await loadVault();
  const entries = parsed.data.entries.map((item) => insertManualIntoVault(vault, item));
  await saveVault(vault);
  const summary = await computeLocalDashboardSummary();
  return {
    entries,
    dailyAllowanceCents: summary.safeToSpend.dailyAllowanceCents,
    dailyAllowanceDisplay: formatHkd(summary.safeToSpend.dailyAllowanceCents),
  };
}

export async function localUpdateTransaction(
  id: string,
  payload: UpdateTransactionInput,
): Promise<{ entry: JournalEntryDto }> {
  const parsed = updateTransactionSchema.safeParse(payload);
  if (!parsed.success) {
    throw new LocalEngineError(parsed.error.issues[0]?.message ?? '更新交易資料無效', 400);
  }
  const vault = await loadVault();
  const idx = vault.entries.findIndex((e) => e.id === id);
  if (idx < 0) throw new LocalEngineError('找不到指定的交易紀錄', 404);
  const current = vault.entries[idx]!;
  if (current.txKind === 'adjustment') {
    throw new LocalEngineError('校準分錄僅支援刪除，不可直接編輯', 400);
  }

  const d = parsed.data;
  const nextKind = (d.txKind ?? current.txKind) as 'expense' | 'income' | 'transfer' | 'refund';
  const nextAmount = d.amountCents ?? current.amountCents;

  const existingPayLine = current.lines.find(
    (l) => l.accountKind === 'asset' || l.accountKind === 'liability',
  );
  const existingExpLine = current.lines.find((l) => l.accountKind === 'expense');
  const existingRevLine = current.lines.find((l) => l.accountKind === 'revenue');

  let accountId = d.accountId ?? existingPayLine?.accountId ?? '';
  let counterAccountId = d.counterAccountId ?? null;
  if (nextKind === 'transfer' && !d.accountId && !d.counterAccountId) {
    const srcLine = current.lines.find((l) => l.side === 'credit');
    const dstLine = current.lines.find((l) => l.side === 'debit');
    accountId = srcLine?.accountId ?? accountId;
    counterAccountId = dstLine?.accountId ?? null;
  }

  const existingSplits =
    current.isSplit && !d.splits && !d.expenseAccountId
      ? current.lines
          .filter((l) => l.accountKind === 'expense')
          .map((l) => ({
            expenseAccountId: l.accountId,
            amountCents: Math.abs(l.deltaCents),
            note: l.note,
          }))
      : undefined;

  const { lines, isSplit } = buildEntryLines(vault, current.id, {
    txKind: nextKind,
    amountCents: nextAmount,
    accountId,
    counterAccountId,
    expenseAccountId: d.expenseAccountId ?? existingExpLine?.accountId ?? null,
    revenueAccountId: d.revenueAccountId ?? existingRevLine?.accountId ?? null,
    splits: d.splits ?? (nextAmount === current.amountCents ? existingSplits : undefined),
  });

  const nextCurrency = d.originalCurrency ?? current.originalCurrency;
  const updated: JournalEntryDto = {
    ...current,
    txKind: nextKind,
    merchantName: d.merchantName ?? current.merchantName,
    amountCents: nextAmount,
    originalCurrency: nextCurrency,
    originalAmountCents:
      nextCurrency === 'HKD'
        ? null
        : d.originalAmountCents !== undefined
          ? d.originalAmountCents
          : current.originalAmountCents,
    fxRate: nextCurrency === 'HKD' ? 1 : (d.fxRate ?? current.fxRate),
    receiptKey: d.receiptKey !== undefined ? d.receiptKey : current.receiptKey,
    note: d.note !== undefined ? d.note : current.note,
    occurredAt: d.occurredAt ?? current.occurredAt,
    excludeFromBudget: d.excludeFromBudget ?? current.excludeFromBudget,
    isRecurring: d.isRecurring ?? current.isRecurring,
    tags: d.tags !== undefined ? normalizeTags(d.tags) : (current.tags ?? []),
    isSplit,
    lines,
  };

  vault.entries[idx] = updated;
  recomputeAllAccountBalances(vault);
  await saveVault(vault);
  return { entry: updated };
}

const TRASH_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

function pruneExpiredTrash(vault: LedgerVaultData, nowMs = Date.now()): void {
  if (!Array.isArray(vault.trashedEntries)) {
    vault.trashedEntries = [];
    return;
  }
  vault.trashedEntries = vault.trashedEntries.filter((rec) => {
    const t = new Date(rec.deletedAt).getTime();
    return Number.isFinite(t) && nowMs - t <= TRASH_RETENTION_MS;
  });
}

export async function localDeleteTransaction(id: string): Promise<{ deleted: boolean; id: string }> {
  const vault = await loadVault();
  const idx = vault.entries.findIndex((e) => e.id === id);
  if (idx < 0) throw new LocalEngineError('找不到指定的交易紀錄', 404);
  const [removed] = vault.entries.splice(idx, 1);
  pruneExpiredTrash(vault);
  if (removed) {
    vault.trashedEntries!.unshift({
      entry: removed,
      deletedAt: new Date().toISOString(),
    });
  }
  recomputeAllAccountBalances(vault);
  await saveVault(vault);
  return { deleted: true, id };
}

export async function localListTrashedEntries(): Promise<TrashedEntryRecord[]> {
  const vault = await loadVault();
  const before = vault.trashedEntries?.length ?? 0;
  pruneExpiredTrash(vault);
  if ((vault.trashedEntries?.length ?? 0) !== before) {
    await saveVault(vault, { silentSync: true, bumpRevision: false });
  }
  return (vault.trashedEntries ?? []).slice();
}

export async function localRestoreTrashedEntry(
  entryId: string,
): Promise<{ restored: boolean; entry: JournalEntryDto }> {
  const vault = await loadVault();
  pruneExpiredTrash(vault);
  const trash = vault.trashedEntries ?? [];
  const idx = trash.findIndex((r) => r.entry.id === entryId);
  if (idx < 0) throw new LocalEngineError('垃圾桶中找不到此交易紀錄', 404);
  const [rec] = trash.splice(idx, 1);
  if (!vault.entries.some((e) => e.id === rec!.entry.id)) {
    vault.entries.unshift(rec!.entry);
    vault.entries.sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));
  }
  recomputeAllAccountBalances(vault);
  await saveVault(vault);
  return { restored: true, entry: rec!.entry };
}

export async function localPermanentDeleteTrashedEntry(
  entryId: string,
): Promise<{ deleted: boolean }> {
  const vault = await loadVault();
  vault.trashedEntries = (vault.trashedEntries ?? []).filter((r) => r.entry.id !== entryId);
  if (vault.warranties && entryId in vault.warranties) {
    delete vault.warranties[entryId];
  }
  await saveVault(vault);
  return { deleted: true };
}

export async function localEmptyTrash(): Promise<{ deletedCount: number }> {
  const vault = await loadVault();
  const count = vault.trashedEntries?.length ?? 0;
  for (const r of vault.trashedEntries ?? []) {
    if (vault.warranties && r.entry.id in vault.warranties) {
      delete vault.warranties[r.entry.id];
    }
  }
  vault.trashedEntries = [];
  await saveVault(vault);
  return { deletedCount: count };
}

function addMonthsToDateKey(isoOrDate: string, months: number): string {
  const base = new Date(isoOrDate);
  const safe = Number.isNaN(base.getTime()) ? new Date() : base;
  const d = new Date(Date.UTC(safe.getUTCFullYear(), safe.getUTCMonth() + months, safe.getUTCDate()));
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export async function localSetEntryWarranty(
  entryId: string,
  months: number | null,
  occurredAtIso?: string,
): Promise<WarrantyRecord | null> {
  const vault = await loadVault();
  if (!vault.warranties) vault.warranties = {};
  if (!months || months <= 0) {
    delete vault.warranties[entryId];
    await saveVault(vault);
    return null;
  }
  const entry = vault.entries.find((e) => e.id === entryId);
  const baseDate = occurredAtIso ?? entry?.occurredAt ?? new Date().toISOString();
  const record: WarrantyRecord = {
    months: Math.trunc(months),
    expiresAt: addMonthsToDateKey(baseDate, Math.trunc(months)),
  };
  vault.warranties[entryId] = record;
  await saveVault(vault);
  return record;
}

export async function localGetEntryWarranty(entryId: string): Promise<WarrantyRecord | null> {
  const vault = await loadVault();
  return vault.warranties?.[entryId] ?? null;
}

export async function localListActiveWarranties(): Promise<
  Array<{ entryId: string; merchantName: string; amountCents: number; occurredAt: string; warranty: WarrantyRecord }>
> {
  const vault = await loadVault();
  const warranties = vault.warranties ?? {};
  const entryMap = new Map(vault.entries.map((e) => [e.id, e]));
  const result: Array<{
    entryId: string;
    merchantName: string;
    amountCents: number;
    occurredAt: string;
    warranty: WarrantyRecord;
  }> = [];
  for (const [entryId, warranty] of Object.entries(warranties)) {
    const e = entryMap.get(entryId);
    if (!e) continue;
    result.push({
      entryId,
      merchantName: e.merchantName,
      amountCents: e.amountCents,
      occurredAt: e.occurredAt,
      warranty,
    });
  }
  return result.sort((a, b) => a.warranty.expiresAt.localeCompare(b.warranty.expiresAt));
}

export async function localBatchTransactions(payload: BatchTransactionsInput): Promise<{
  deletedCount?: number;
  updatedCount?: number;
  entryIds?: string[];
  entries?: JournalEntryDto[];
}> {
  const vault = await loadVault();
  const idSet = new Set(payload.entryIds);

  if (payload.action === 'delete') {
    const nowIso = new Date().toISOString();
    pruneExpiredTrash(vault);
    const removedEntries = vault.entries.filter((e) => idSet.has(e.id));
    vault.entries = vault.entries.filter((e) => !idSet.has(e.id));
    for (const removed of removedEntries) {
      vault.trashedEntries!.unshift({ entry: removed, deletedAt: nowIso });
    }
    recomputeAllAccountBalances(vault);
    await saveVault(vault);
    return { deletedCount: removedEntries.length, entryIds: payload.entryIds };
  }

  const updatedEntries: JournalEntryDto[] = [];
  for (const id of payload.entryIds) {
    const idx = vault.entries.findIndex((e) => e.id === id);
    if (idx < 0) continue;
    const cur = vault.entries[idx]!;
    if (cur.txKind === 'adjustment') continue;

    const u = payload.updates;
    if (u.excludeFromBudget !== undefined) cur.excludeFromBudget = u.excludeFromBudget;
    if (u.isRecurring !== undefined) cur.isRecurring = u.isRecurring;

    if (u.expenseAccountId && (cur.txKind === 'expense' || cur.txKind === 'refund') && !cur.isSplit) {
      const targetCat = vault.accounts.find((a) => a.id === u.expenseAccountId && a.kind === 'expense');
      if (targetCat) {
        cur.lines = cur.lines.map((l) =>
          l.accountKind === 'expense'
            ? { ...l, accountId: targetCat.id, accountName: targetCat.name }
            : l,
        );
      }
    }

    if (u.accountId) {
      const targetAcc = vault.accounts.find((a) => a.id === u.accountId);
      if (targetAcc) {
        const payIdx = cur.lines.findIndex(
          (l) => l.accountKind === 'asset' || l.accountKind === 'liability',
        );
        if (payIdx >= 0) {
          const line = cur.lines[payIdx]!;
          const absAmt = Math.abs(line.deltaCents);
          const nextDelta =
            cur.txKind === 'expense'
              ? targetAcc.kind === 'liability'
                ? absAmt
                : -absAmt
              : cur.txKind === 'refund'
                ? targetAcc.kind === 'liability'
                  ? -absAmt
                  : absAmt
                : line.deltaCents;
          cur.lines[payIdx] = {
            ...line,
            accountId: targetAcc.id,
            accountName: targetAcc.name,
            accountKind: targetAcc.kind,
            deltaCents: nextDelta,
          };
        }
      }
    }
    updatedEntries.push(cur);
  }

  recomputeAllAccountBalances(vault);
  await saveVault(vault);
  return { updatedCount: updatedEntries.length, entries: updatedEntries };
}

export async function localConfirmTransaction(
  id: string,
  payload: ConfirmTransactionInput,
): Promise<{ entry: JournalEntryDto; createdRuleKeyword: string | null }> {
  const vault = await loadVault();
  const idx = vault.entries.findIndex((e) => e.id === id);
  if (idx < 0) throw new LocalEngineError('找不到指定的待確認交易', 404);
  const cur = vault.entries[idx]!;
  let createdRuleKeyword: string | null = null;

  const payLine = cur.lines.find((l) => l.accountKind === 'asset' || l.accountKind === 'liability');
  const payAccountId = payLine?.accountId ?? vault.accounts.find((a) => a.kind === 'asset')?.id ?? '';

  if (payload.action === 'transfer' && payload.destinationAccountId) {
    const { lines } = buildEntryLines(vault, cur.id, {
      txKind: 'transfer',
      amountCents: cur.amountCents,
      accountId: payAccountId,
      counterAccountId: payload.destinationAccountId,
    });
    cur.txKind = 'transfer';
    cur.lines = lines;
    cur.isSplit = false;
  } else if (payload.expenseAccountId) {
    const cat = vault.accounts.find((a) => a.id === payload.expenseAccountId && a.kind === 'expense');
    if (!cat) throw new LocalEngineError('找不到指定的支出分類', 404);
    const { lines } = buildEntryLines(vault, cur.id, {
      txKind: cur.txKind === 'refund' ? 'refund' : 'expense',
      amountCents: cur.amountCents,
      accountId: payAccountId,
      expenseAccountId: cat.id,
    });
    cur.lines = lines;
    cur.isSplit = false;

    if (payload.rememberRule) {
      const kw = (payload.ruleKeyword?.trim() || payload.merchantName?.trim() || cur.merchantName).slice(0, 80);
      if (kw) {
        const existingRule = vault.merchantRules.find(
          (r) => r.keyword.toLowerCase() === kw.toLowerCase(),
        );
        if (existingRule) {
          existingRule.expenseAccountId = cat.id;
          existingRule.expenseAccountName = cat.name;
          existingRule.isActive = true;
        } else {
          vault.merchantRules.push({
            id: nextUuid(),
            keyword: kw,
            expenseAccountId: cat.id,
            expenseAccountName: cat.name,
            priority: 10,
            isActive: true,
          });
        }
        createdRuleKeyword = kw;
      }
    }
  }

  if (payload.merchantName?.trim()) {
    cur.merchantName = payload.merchantName.trim();
  }
  cur.status = 'confirmed';
  cur.isUserLocked = true;
  recomputeAllAccountBalances(vault);
  await saveVault(vault);
  return { entry: cur, createdRuleKeyword };
}

// --- Accounts & Reconciliation ---

export async function localCreateAccount(
  payload: CreateAccountInput,
): Promise<{ account: AccountDto }> {
  const parsed = createAccountSchema.safeParse(payload);
  if (!parsed.success) {
    throw new LocalEngineError(parsed.error.issues[0]?.message ?? '帳戶資料無效', 400);
  }
  const d = parsed.data;
  const vault = await loadVault();
  if (vault.accounts.some((a) => a.name.toLowerCase() === d.name.toLowerCase())) {
    throw new LocalEngineError(`帳戶名稱「${d.name}」已存在`, 409);
  }

  const nowIso = new Date().toISOString();
  const maxSort = vault.accounts.reduce((m, a) => Math.max(m, a.sortOrder), 0);
  const acc: AccountDto = {
    id: nextUuid(),
    name: d.name,
    kind: d.kind,
    subType: d.subType,
    currency: d.currency,
    icon: d.icon || (d.kind === 'liability' ? '💳' : '🏦'),
    sortOrder: maxSort + 10,
    balanceCents: 0,
    isActive: true,
    statementDay: d.kind === 'liability' ? (d.statementDay ?? null) : null,
    paymentDueDay: d.kind === 'liability' ? (d.paymentDueDay ?? null) : null,
    createdAt: nowIso,
  };
  vault.accounts.push(acc);

  if (d.initialBalanceCents && d.initialBalanceCents !== 0) {
    const eq = getSystemAccount(vault, 'equity', SYSTEM_EQUITY_NAME);
    const entryId = nextUuid();
    vault.entries.unshift({
      id: entryId,
      txKind: 'adjustment',
      merchantName: `開帳餘額 (${acc.name})`,
      amountCents: Math.abs(d.initialBalanceCents),
      originalCurrency: acc.currency,
      originalAmountCents: acc.currency === 'HKD' ? null : Math.abs(d.initialBalanceCents),
      fxRate: 1,
      receiptKey: null,
      note: '建立帳戶初始餘額',
      source: 'reconcile',
      status: 'reconciled',
      isRecurring: false,
      excludeFromBudget: true,
      isUserLocked: true,
      isSplit: false,
      occurredAt: nowIso,
      createdAt: nowIso,
      tags: [],
      lines: [
        {
          id: nextUuid(),
          entryId,
          accountId: acc.id,
          accountName: acc.name,
          accountKind: acc.kind,
          side: d.initialBalanceCents > 0 ? 'debit' : 'credit',
          deltaCents: d.initialBalanceCents,
          note: null,
        },
        {
          id: nextUuid(),
          entryId,
          accountId: eq.id,
          accountName: eq.name,
          accountKind: 'equity',
          side: d.initialBalanceCents > 0 ? 'credit' : 'debit',
          deltaCents: -d.initialBalanceCents,
          note: null,
        },
      ],
    });
  }

  recomputeAllAccountBalances(vault);
  await saveVault(vault);
  return { account: acc };
}

export async function localUpdateAccount(
  id: string,
  payload: UpdateAccountInput,
): Promise<{ account: AccountDto }> {
  const parsed = updateAccountSchema.safeParse(payload);
  if (!parsed.success) {
    throw new LocalEngineError(parsed.error.issues[0]?.message ?? '更新帳戶資料無效', 400);
  }
  const vault = await loadVault();
  const acc = vault.accounts.find((a) => a.id === id);
  if (!acc) throw new LocalEngineError('找不到指定的帳戶', 404);

  const d = parsed.data;
  if (d.name !== undefined) {
    acc.name = d.name;
    for (const e of vault.entries) {
      for (const l of e.lines) {
        if (l.accountId === acc.id) l.accountName = d.name;
      }
    }
  }
  if (d.subType !== undefined) acc.subType = d.subType;
  if (d.currency !== undefined) acc.currency = d.currency;
  if (d.icon !== undefined) acc.icon = d.icon;
  if (d.isActive !== undefined) acc.isActive = d.isActive;
  if (acc.kind === 'liability') {
    if (d.statementDay !== undefined) acc.statementDay = d.statementDay;
    if (d.paymentDueDay !== undefined) acc.paymentDueDay = d.paymentDueDay;
  } else {
    acc.statementDay = null;
    acc.paymentDueDay = null;
  }

  await saveVault(vault);
  return { account: acc };
}

export async function localReorderAccounts(accountIds: string[]): Promise<{ ok: boolean }> {
  const vault = await loadVault();
  accountIds.forEach((id, idx) => {
    const acc = vault.accounts.find((a) => a.id === id);
    if (acc) acc.sortOrder = (idx + 1) * 10;
  });
  await saveVault(vault);
  return { ok: true };
}

export async function localDeleteCategoryAccount(
  id: string,
  opts?: { mode?: 'disable' | 'reassign'; reassignToAccountId?: string },
): Promise<{
  deleted: boolean;
  mode: 'hard_delete' | 'disabled' | 'reassigned';
  usageCount: number;
  reassignToAccountId?: string;
}> {
  const vault = await loadVault();
  const acc = vault.accounts.find((a) => a.id === id && a.kind === 'expense');
  if (!acc) throw new LocalEngineError('找不到指定的支出分類', 404);
  if (acc.name === SYSTEM_UNCAT_NAME) {
    throw new LocalEngineError('系統預設「待分類」不可刪除', 400);
  }

  const usageCount = vault.entries.filter((e) => e.lines.some((l) => l.accountId === id)).length;

  if (usageCount === 0) {
    vault.accounts = vault.accounts.filter((a) => a.id !== id);
    vault.envelopes = vault.envelopes.filter((e) => e.expenseAccountId !== id);
    vault.merchantRules = vault.merchantRules.filter((r) => r.expenseAccountId !== id);
    await saveVault(vault);
    return { deleted: true, mode: 'hard_delete', usageCount: 0 };
  }

  if (!opts?.mode) {
    throw new LocalEngineError(`此分類已有 ${usageCount} 筆歷史交易使用，請選擇停用或轉移分類`, 409, {
      usageCount,
      requiresResolution: true,
    });
  }

  if (opts.mode === 'disable') {
    acc.isActive = false;
    await saveVault(vault);
    return { deleted: false, mode: 'disabled', usageCount };
  }

  const target = vault.accounts.find(
    (a) => a.id === opts.reassignToAccountId && a.kind === 'expense' && a.id !== id,
  );
  if (!target) throw new LocalEngineError('請選擇有效的目標分類', 400);

  for (const e of vault.entries) {
    for (const l of e.lines) {
      if (l.accountId === id) {
        l.accountId = target.id;
        l.accountName = target.name;
      }
    }
  }
  for (const r of vault.merchantRules) {
    if (r.expenseAccountId === id) {
      r.expenseAccountId = target.id;
      r.expenseAccountName = target.name;
    }
  }
  for (const rr of vault.recurringRules) {
    if (rr.expenseAccountId === id) rr.expenseAccountId = target.id;
  }
  for (const aa of vault.aaReceivables) {
    if (aa.expenseAccountId === id) aa.expenseAccountId = target.id;
  }
  vault.accounts = vault.accounts.filter((a) => a.id !== id);
  vault.envelopes = vault.envelopes.filter((e) => e.expenseAccountId !== id);
  recomputeAllAccountBalances(vault);
  await saveVault(vault);
  return { deleted: true, mode: 'reassigned', usageCount, reassignToAccountId: target.id };
}

export async function localReconcileAccount(
  id: string,
  payload: ReconcileAccountInput,
): Promise<{
  reconciled: boolean;
  diffCents: number;
  account: AccountDto;
  entry: JournalEntryDto | null;
}> {
  const parsed = reconcileAccountSchema.safeParse(payload);
  if (!parsed.success) {
    throw new LocalEngineError(parsed.error.issues[0]?.message ?? '校準金額無效', 400);
  }
  const vault = await loadVault();
  const acc = vault.accounts.find((a) => a.id === id);
  if (!acc) throw new LocalEngineError('找不到指定的帳戶', 404);

  const diffCents = parsed.data.actualBalanceCents - acc.balanceCents;
  if (diffCents === 0) {
    return { reconciled: true, diffCents: 0, account: acc, entry: null };
  }

  const nowIso = new Date().toISOString();
  const entryId = nextUuid();

  if (parsed.data.mode === 'expense' && parsed.data.expenseAccountId) {
    const expAcc = vault.accounts.find((a) => a.id === parsed.data.expenseAccountId);
    if (!expAcc) throw new LocalEngineError('找不到指定的補記分類', 404);
    const isSpend = (acc.kind === 'asset' && diffCents < 0) || (acc.kind === 'liability' && diffCents > 0);
    const entry: JournalEntryDto = {
      id: entryId,
      txKind: isSpend ? 'expense' : 'refund',
      merchantName: `餘額校準差額 (${acc.name})`,
      amountCents: Math.abs(diffCents),
      originalCurrency: 'HKD',
      originalAmountCents: null,
      fxRate: 1,
      receiptKey: null,
      note: parsed.data.note ?? '對帳差額計入支出分類',
      source: 'reconcile',
      status: 'reconciled',
      isRecurring: false,
      excludeFromBudget: false,
      isUserLocked: true,
      isSplit: false,
      occurredAt: nowIso,
      createdAt: nowIso,
      tags: [],
      lines: [
        {
          id: nextUuid(),
          entryId,
          accountId: acc.id,
          accountName: acc.name,
          accountKind: acc.kind,
          side: diffCents > 0 ? 'debit' : 'credit',
          deltaCents: diffCents,
          note: null,
        },
        {
          id: nextUuid(),
          entryId,
          accountId: expAcc.id,
          accountName: expAcc.name,
          accountKind: 'expense',
          side: isSpend ? 'debit' : 'credit',
          deltaCents: isSpend ? Math.abs(diffCents) : -Math.abs(diffCents),
          note: null,
        },
      ],
    };
    vault.entries.unshift(entry);
    recomputeAllAccountBalances(vault);
    await saveVault(vault);
    return { reconciled: true, diffCents, account: acc, entry };
  }

  const eq = getSystemAccount(vault, 'equity', SYSTEM_EQUITY_NAME);
  const entry: JournalEntryDto = {
    id: entryId,
    txKind: 'adjustment',
    merchantName: `餘額校準 (${acc.name})`,
    amountCents: Math.abs(diffCents),
    originalCurrency: 'HKD',
    originalAmountCents: null,
    fxRate: 1,
    receiptKey: null,
    note: parsed.data.note ?? '手動校準帳戶餘額',
    source: 'reconcile',
    status: 'reconciled',
    isRecurring: false,
    excludeFromBudget: true,
    isUserLocked: true,
    isSplit: false,
    occurredAt: nowIso,
    createdAt: nowIso,
    tags: [],
    lines: [
      {
        id: nextUuid(),
        entryId,
        accountId: acc.id,
        accountName: acc.name,
        accountKind: acc.kind,
        side: diffCents > 0 ? 'debit' : 'credit',
        deltaCents: diffCents,
        note: null,
      },
      {
        id: nextUuid(),
        entryId,
        accountId: eq.id,
        accountName: eq.name,
        accountKind: 'equity',
        side: diffCents > 0 ? 'credit' : 'debit',
        deltaCents: -diffCents,
        note: null,
      },
    ],
  };
  vault.entries.unshift(entry);
  recomputeAllAccountBalances(vault);
  await saveVault(vault);
  return { reconciled: true, diffCents, account: acc, entry };
}

// --- Settings ---

export async function localGetSettings(now = new Date()): Promise<SettingsResponseDto> {
  const vault = await loadVault();
  const cycle = getHkBillingCycle(vault.budgetSettings.paydayOfMonth, now);
  const accountsById = new Map(vault.accounts.map((a) => [a.id, a]));
  const envelopes = buildEnvelopeDtos(vault, cycle.cycleKey, cycle.startIso, cycle.endExclusiveIso);

  const allExpenseAccounts = vault.accounts
    .filter((a) => a.kind === 'expense')
    .sort((a, b) => a.sortOrder - b.sortOrder);
  const allPaymentAccounts = vault.accounts
    .filter((a) => a.kind === 'asset' || a.kind === 'liability')
    .sort((a, b) => a.sortOrder - b.sortOrder);

  return {
    budgetSettings: { ...vault.budgetSettings },
    monthKey: cycle.cycleKey,
    cycleLabel: cycle.cycleLabel,
    envelopes,
    merchantRules: vault.merchantRules.map((r) => ({
      ...r,
      expenseAccountName: accountsById.get(r.expenseAccountId)?.name ?? r.expenseAccountName,
    })),
    recurringRules: vault.recurringRules.map((r) => ({
      ...r,
      expenseAccountName: r.expenseAccountId ? (accountsById.get(r.expenseAccountId)?.name ?? null) : null,
      accountName: r.accountId ? (accountsById.get(r.accountId)?.name ?? null) : null,
    })),
    expenseAccounts: allExpenseAccounts.filter((a) => a.isActive),
    allExpenseAccounts,
    paymentAccounts: allPaymentAccounts.filter((a) => a.isActive),
    allPaymentAccounts,
    sinkingFunds: vault.sinkingFunds
      .slice()
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((f) => mapSinkingFundDto(f, vault.sinkingFundEvents)),
  };
}

export async function localUpdateSettings(
  payload: UpdateSettingsInput,
): Promise<SettingsResponseDto> {
  const parsed = updateSettingsSchema.safeParse(payload);
  if (!parsed.success) {
    throw new LocalEngineError(parsed.error.issues[0]?.message ?? '設定資料格式無效', 400);
  }
  const d = parsed.data;
  const vault = await loadVault();
  const nowIso = new Date().toISOString();

  if (d.budgetSettings) {
    vault.budgetSettings = {
      paydayOfMonth: d.budgetSettings.paydayOfMonth,
      monthlySavingsGoalCents: d.budgetSettings.monthlySavingsGoalCents,
      reservedFundCents:
        vault.sinkingFunds.length > 0
          ? vault.budgetSettings.reservedFundCents
          : d.budgetSettings.reservedFundCents,
      updatedAt: nowIso,
    };
  }

  if (d.envelopes) {
    for (const env of d.envelopes) {
      ensureEnvelopesForMonth(vault, env.monthKey);
      const existing = vault.envelopes.find(
        (e) => e.expenseAccountId === env.expenseAccountId && e.monthKey === env.monthKey,
      );
      if (existing) {
        existing.allocatedCents = env.allocatedCents;
        if (env.icon) existing.icon = env.icon;
        if (env.isEssential !== undefined) existing.isEssential = env.isEssential;
      } else {
        const cat = vault.accounts.find((a) => a.id === env.expenseAccountId);
        vault.envelopes.push({
          id: nextUuid(),
          expenseAccountId: env.expenseAccountId,
          monthKey: env.monthKey,
          icon: env.icon ?? cat?.icon ?? '📌',
          allocatedCents: env.allocatedCents,
          isEssential: env.isEssential ?? true,
        });
      }
    }
  }

  if (d.createExpenseCategory) {
    const c = d.createExpenseCategory;
    if (vault.accounts.some((a) => a.kind === 'expense' && a.name.toLowerCase() === c.name.toLowerCase())) {
      throw new LocalEngineError(`分類「${c.name}」已存在`, 409);
    }
    const maxSort = vault.accounts
      .filter((a) => a.kind === 'expense' && a.name !== SYSTEM_UNCAT_NAME)
      .reduce((m, a) => Math.max(m, a.sortOrder), 0);
    const newCat: AccountDto = {
      id: nextUuid(),
      name: c.name,
      kind: 'expense',
      subType: 'general',
      currency: 'HKD',
      icon: c.icon || resolveCategoryIcon(c.name),
      sortOrder: maxSort + 10,
      balanceCents: 0,
      isActive: true,
      createdAt: nowIso,
    };
    vault.accounts.push(newCat);
    const cycle = getHkBillingCycle(vault.budgetSettings.paydayOfMonth);
    vault.envelopes.push({
      id: nextUuid(),
      expenseAccountId: newCat.id,
      monthKey: cycle.cycleKey,
      icon: newCat.icon,
      allocatedCents: c.allocatedCents ?? 0,
      isEssential: c.isEssential ?? true,
    });
  }

  if (d.upsertMerchantRule) {
    const r = d.upsertMerchantRule;
    const cat = vault.accounts.find((a) => a.id === r.expenseAccountId);
    if (r.id) {
      const existing = vault.merchantRules.find((x) => x.id === r.id);
      if (existing) {
        existing.keyword = r.keyword;
        existing.expenseAccountId = r.expenseAccountId;
        existing.expenseAccountName = cat?.name;
        existing.priority = r.priority ?? existing.priority;
        existing.isActive = r.isActive ?? existing.isActive;
      }
    } else {
      vault.merchantRules.push({
        id: nextUuid(),
        keyword: r.keyword,
        expenseAccountId: r.expenseAccountId,
        expenseAccountName: cat?.name,
        priority: r.priority ?? 10,
        isActive: r.isActive ?? true,
      });
    }
  }

  if (d.deleteMerchantRuleId) {
    vault.merchantRules = vault.merchantRules.filter((r) => r.id !== d.deleteMerchantRuleId);
  }

  if (d.upsertRecurringRule) {
    const rr = d.upsertRecurringRule;
    if (rr.id) {
      const existing = vault.recurringRules.find((x) => x.id === rr.id);
      if (existing) {
        existing.title = rr.title;
        existing.merchantPattern = rr.merchantPattern ?? null;
        existing.amountCents = rr.amountCents;
        existing.dayOfMonth = rr.dayOfMonth;
        existing.expenseAccountId = rr.expenseAccountId ?? null;
        existing.accountId = rr.accountId ?? null;
        existing.isActive = rr.isActive ?? existing.isActive;
      }
    } else {
      vault.recurringRules.push({
        id: nextUuid(),
        title: rr.title,
        merchantPattern: rr.merchantPattern ?? null,
        amountCents: rr.amountCents,
        lastAmountCents: null,
        dayOfMonth: rr.dayOfMonth,
        expenseAccountId: rr.expenseAccountId ?? null,
        accountId: rr.accountId ?? null,
        lastGeneratedCycle: null,
        isActive: rr.isActive ?? true,
      });
    }
  }

  if (d.deleteRecurringRuleId) {
    vault.recurringRules = vault.recurringRules.filter((r) => r.id !== d.deleteRecurringRuleId);
  }

  await saveVault(vault);
  return localGetSettings();
}

// --- Quick Templates ---

function enrichTemplates(vault: LedgerVaultData): QuickTemplateDto[] {
  const byId = new Map(vault.accounts.map((a) => [a.id, a]));
  return vault.quickTemplates
    .slice()
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((t) => ({
      ...t,
      accountName: t.accountId ? (byId.get(t.accountId)?.name ?? null) : null,
      counterAccountName: t.counterAccountId ? (byId.get(t.counterAccountId)?.name ?? null) : null,
      expenseAccountName: t.expenseAccountId ? (byId.get(t.expenseAccountId)?.name ?? null) : null,
    }));
}

export async function localGetTemplates(): Promise<{ templates: QuickTemplateDto[] }> {
  const vault = await loadVault();
  return { templates: enrichTemplates(vault) };
}

export async function localCreateTemplate(
  payload: CreateQuickTemplateInput,
): Promise<{ template: QuickTemplateDto; templates: QuickTemplateDto[] }> {
  const parsed = createQuickTemplateSchema.safeParse(payload);
  if (!parsed.success) {
    throw new LocalEngineError(parsed.error.issues[0]?.message ?? '快捷範本格式無效', 400);
  }
  const d = parsed.data;
  const vault = await loadVault();
  const tpl: QuickTemplateDto = {
    id: nextUuid(),
    title: d.title,
    icon: d.icon ?? '⚡',
    txKind: d.txKind ?? 'expense',
    merchantName: d.merchantName,
    amountCents: d.amountCents ?? null,
    accountId: d.accountId ?? null,
    counterAccountId: d.counterAccountId ?? null,
    expenseAccountId: d.expenseAccountId ?? null,
    note: d.note ?? null,
    excludeFromBudget: d.excludeFromBudget ?? false,
    sortOrder: (vault.quickTemplates.length + 1) * 10,
    createdAt: new Date().toISOString(),
  };
  vault.quickTemplates.push(tpl);
  await saveVault(vault);
  const templates = enrichTemplates(vault);
  return { template: templates.find((t) => t.id === tpl.id) ?? tpl, templates };
}

export async function localUpdateTemplate(
  id: string,
  payload: UpdateQuickTemplateInput,
): Promise<{ template: QuickTemplateDto; templates: QuickTemplateDto[] }> {
  const parsed = updateQuickTemplateSchema.safeParse(payload);
  if (!parsed.success) {
    throw new LocalEngineError(parsed.error.issues[0]?.message ?? '更新範本無效', 400);
  }
  const vault = await loadVault();
  const tpl = vault.quickTemplates.find((t) => t.id === id);
  if (!tpl) throw new LocalEngineError('找不到快捷範本', 404);
  Object.assign(tpl, parsed.data);
  await saveVault(vault);
  const templates = enrichTemplates(vault);
  return { template: templates.find((t) => t.id === id) ?? tpl, templates };
}

export async function localDeleteTemplate(
  id: string,
): Promise<{ deleted: boolean; id: string; templates: QuickTemplateDto[] }> {
  const vault = await loadVault();
  vault.quickTemplates = vault.quickTemplates.filter((t) => t.id !== id);
  await saveVault(vault);
  return { deleted: true, id, templates: enrichTemplates(vault) };
}

// --- Sinking Funds ---

export async function localGetSinkingFunds(): Promise<{
  funds: SinkingFundDto[];
  totalLockedCents: number;
}> {
  const vault = await loadVault();
  const funds = vault.sinkingFunds
    .slice()
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((f) => mapSinkingFundDto(f, vault.sinkingFundEvents));
  const totalLockedCents = vault.sinkingFunds
    .filter((f) => f.isActive)
    .reduce((s, f) => s + f.currentAmountCents, 0);
  return { funds, totalLockedCents };
}

export async function localCreateSinkingFund(
  payload: CreateSinkingFundInput,
): Promise<{ fund: SinkingFundDto; totalLockedCents: number }> {
  const parsed = createSinkingFundSchema.safeParse(payload);
  if (!parsed.success) {
    throw new LocalEngineError(parsed.error.issues[0]?.message ?? '儲蓄罐資料無效', 400);
  }
  const d = parsed.data;
  const vault = await loadVault();
  const nowIso = new Date().toISOString();
  const fund: StoredSinkingFund = {
    id: nextUuid(),
    name: d.name,
    icon: d.icon ?? '🎯',
    color: d.color ?? '#007AFF',
    targetAmountCents: d.targetAmountCents,
    currentAmountCents: d.currentAmountCents ?? 0,
    targetDate: d.targetDate ?? null,
    isActive: true,
    sortOrder: (vault.sinkingFunds.length + 1) * 10,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  vault.sinkingFunds.push(fund);
  if (fund.currentAmountCents > 0) {
    vault.sinkingFundEvents.unshift({
      id: nextUuid(),
      fundId: fund.id,
      eventType: 'contribution',
      amountCents: fund.currentAmountCents,
      note: '初始存入',
      createdAt: nowIso,
    });
  }
  recomputeReservedFundFromSinkingFunds(vault);
  await saveVault(vault);
  return {
    fund: mapSinkingFundDto(fund, vault.sinkingFundEvents),
    totalLockedCents: vault.budgetSettings.reservedFundCents,
  };
}

export async function localUpdateSinkingFund(
  id: string,
  payload: UpdateSinkingFundInput,
): Promise<{ fund: SinkingFundDto; totalLockedCents: number }> {
  const parsed = updateSinkingFundSchema.safeParse(payload);
  if (!parsed.success) {
    throw new LocalEngineError(parsed.error.issues[0]?.message ?? '更新儲蓄罐資料無效', 400);
  }
  const vault = await loadVault();
  const fund = vault.sinkingFunds.find((f) => f.id === id);
  if (!fund) throw new LocalEngineError('找不到指定的儲蓄罐', 404);
  Object.assign(fund, parsed.data, { updatedAt: new Date().toISOString() });
  recomputeReservedFundFromSinkingFunds(vault);
  await saveVault(vault);
  return {
    fund: mapSinkingFundDto(fund, vault.sinkingFundEvents),
    totalLockedCents: vault.budgetSettings.reservedFundCents,
  };
}

export async function localRecordSinkingFundEvent(
  id: string,
  payload: SinkingFundTransactionInput,
): Promise<{ fund: SinkingFundDto; event: SinkingFundEventDto; totalLockedCents: number }> {
  const parsed = sinkingFundTransactionSchema.safeParse(payload);
  if (!parsed.success) {
    throw new LocalEngineError(parsed.error.issues[0]?.message ?? '存入／提取金額無效', 400);
  }
  const d = parsed.data;
  const vault = await loadVault();
  const fund = vault.sinkingFunds.find((f) => f.id === id);
  if (!fund) throw new LocalEngineError('找不到指定的儲蓄罐', 404);
  if (d.type === 'withdrawal' && d.amountCents > fund.currentAmountCents) {
    throw new LocalEngineError('提取金額不可超過目前已儲金額', 400);
  }
  const nowIso = new Date().toISOString();
  fund.currentAmountCents += d.type === 'contribution' ? d.amountCents : -d.amountCents;
  fund.updatedAt = nowIso;
  const event: SinkingFundEventDto = {
    id: nextUuid(),
    fundId: fund.id,
    eventType: d.type,
    amountCents: d.amountCents,
    note: d.note ?? null,
    createdAt: nowIso,
  };
  vault.sinkingFundEvents.unshift(event);
  recomputeReservedFundFromSinkingFunds(vault);
  await saveVault(vault);
  return {
    fund: mapSinkingFundDto(fund, vault.sinkingFundEvents),
    event,
    totalLockedCents: vault.budgetSettings.reservedFundCents,
  };
}

export async function localDeleteSinkingFund(
  id: string,
): Promise<{ deleted: true; id: string; totalLockedCents: number }> {
  const vault = await loadVault();
  vault.sinkingFunds = vault.sinkingFunds.filter((f) => f.id !== id);
  vault.sinkingFundEvents = vault.sinkingFundEvents.filter((e) => e.fundId !== id);
  recomputeReservedFundFromSinkingFunds(vault);
  await saveVault(vault);
  return { deleted: true, id, totalLockedCents: vault.budgetSettings.reservedFundCents };
}

// --- AA Receivables ---

export async function localGetAaReceivables(status?: 'open' | 'settled' | 'all'): Promise<{
  receivables: AaReceivableDto[];
  totalPendingCents: number;
  openCount: number;
}> {
  const vault = await loadVault();
  const accountsById = new Map(vault.accounts.map((a) => [a.id, a]));
  const filtered = vault.aaReceivables
    .filter((r) => (!status || status === 'all' ? true : r.status === status))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map((r) => mapAaReceivableDto(r, accountsById));

  const openItems = vault.aaReceivables.filter((r) => r.status === 'open');
  return {
    receivables: filtered,
    totalPendingCents: openItems.reduce((s, r) => s + Math.max(0, r.totalCents - r.settledCents), 0),
    openCount: openItems.length,
  };
}

export async function localCreateAaReceivable(
  payload: CreateAaReceivableInput,
): Promise<{ receivable: AaReceivableDto }> {
  const parsed = createAaReceivableSchema.safeParse(payload);
  if (!parsed.success) {
    throw new LocalEngineError(parsed.error.issues[0]?.message ?? 'AA 待收款資料無效', 400);
  }
  const d = parsed.data;
  const vault = await loadVault();
  const nowIso = new Date().toISOString();
  const item: StoredAaReceivable = {
    id: nextUuid(),
    sourceEntryId: d.sourceEntryId ?? null,
    counterpartyName: d.counterpartyName,
    merchantName: d.merchantName,
    totalCents: d.totalCents,
    settledCents: 0,
    expenseAccountId: d.expenseAccountId ?? null,
    status: 'open',
    note: d.note ?? null,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  vault.aaReceivables.unshift(item);
  await saveVault(vault);
  return { receivable: mapAaReceivableDto(item, new Map(vault.accounts.map((a) => [a.id, a]))) };
}

export async function localUpdateAaReceivable(
  id: string,
  payload: UpdateAaReceivableInput,
): Promise<{ receivable: AaReceivableDto }> {
  const parsed = updateAaReceivableSchema.safeParse(payload);
  if (!parsed.success) {
    throw new LocalEngineError(parsed.error.issues[0]?.message ?? '更新 AA 資料無效', 400);
  }
  const vault = await loadVault();
  const item = vault.aaReceivables.find((r) => r.id === id);
  if (!item) throw new LocalEngineError('找不到指定的 AA 待收款項目', 404);
  const d = parsed.data;
  if (d.counterpartyName !== undefined) item.counterpartyName = d.counterpartyName;
  if (d.note !== undefined) item.note = d.note;
  if (d.status !== undefined) {
    item.status = d.status;
    if (d.status === 'settled') item.settledCents = item.totalCents;
  }
  item.updatedAt = new Date().toISOString();
  await saveVault(vault);
  return { receivable: mapAaReceivableDto(item, new Map(vault.accounts.map((a) => [a.id, a]))) };
}

export async function localSettleAaReceivable(
  id: string,
  payload: SettleAaReceivableInput,
): Promise<{ receivable: AaReceivableDto; entry: JournalEntryDto }> {
  const parsed = settleAaReceivableSchema.safeParse(payload);
  if (!parsed.success) {
    throw new LocalEngineError(parsed.error.issues[0]?.message ?? '結算收款資料無效', 400);
  }
  const d = parsed.data;
  const vault = await loadVault();
  const item = vault.aaReceivables.find((r) => r.id === id);
  if (!item) throw new LocalEngineError('找不到指定的 AA 待收款項目', 404);
  const remaining = item.totalCents - item.settledCents;
  const settleAmt = d.amountCents ?? remaining;
  if (settleAmt <= 0 || settleAmt > remaining) {
    throw new LocalEngineError('收款金額須大於 0 且不可超過尚欠餘額', 400);
  }

  const sourceEntry = item.sourceEntryId
    ? vault.entries.find((e) => e.id === item.sourceEntryId)
    : undefined;

  const entry = insertManualIntoVault(vault, {
    txKind: 'refund',
    merchantName: `AA 收款：${item.counterpartyName}（${item.merchantName}）`,
    amountCents: settleAmt,
    accountId: d.accountId,
    expenseAccountId:
      item.expenseAccountId ??
      getSystemAccount(vault, 'expense', SYSTEM_UNCAT_NAME).id,
    excludeFromBudget: sourceEntry?.excludeFromBudget ?? false,
    note: d.note ?? `AA 墊支回款 (${item.counterpartyName})`,
    occurredAt: d.occurredAt ?? new Date().toISOString(),
    tags: sourceEntry?.tags ?? [],
  });

  item.settledCents += settleAmt;
  if (item.settledCents >= item.totalCents) {
    item.status = 'settled';
  }
  item.updatedAt = new Date().toISOString();
  await saveVault(vault);
  return {
    receivable: mapAaReceivableDto(item, new Map(vault.accounts.map((a) => [a.id, a]))),
    entry,
  };
}

export async function localDeleteAaReceivable(id: string): Promise<{ deleted: boolean; id: string }> {
  const vault = await loadVault();
  vault.aaReceivables = vault.aaReceivables.filter((r) => r.id !== id);
  await saveVault(vault);
  return { deleted: true, id };
}

// --- Recurring Auto-Materialization ---

export async function localMaterializeRecurringEntries(now = new Date()): Promise<{
  generatedCount: number;
  entries: JournalEntryDto[];
  cycleKey: string;
}> {
  const vault = await loadVault();
  const payday = vault.budgetSettings.paydayOfMonth;
  const cycle = getHkBillingCycle(payday, now);
  const hk = getHkDateParts(now);

  const generated: JournalEntryDto[] = [];
  const defaultAsset = vault.accounts.find((a) => a.kind === 'asset' && a.isActive);
  const defaultPay = defaultAsset ?? vault.accounts.find((a) => a.kind === 'liability' && a.isActive);
  if (!defaultPay) {
    return { generatedCount: 0, entries: [], cycleKey: cycle.cycleKey };
  }

  for (const rule of vault.recurringRules) {
    if (!rule.isActive) continue;
    if (rule.lastGeneratedCycle === cycle.cycleKey) continue;

    const dueDateKey = resolveBillingCycleDueDateKey(rule.dayOfMonth, cycle);
    if (!dueDateKey || dueDateKey > hk.dateKey) continue;

    const pattern = normalizeMerchantName(rule.merchantPattern || rule.title);
    const alreadyPaid = vault.entries.some(
      (e) =>
        e.txKind === 'expense' &&
        e.occurredAt >= cycle.startIso &&
        e.occurredAt < cycle.endExclusiveIso &&
        pattern.length > 0 &&
        normalizeMerchantName(e.merchantName).includes(pattern),
    );
    if (alreadyPaid) {
      rule.lastGeneratedCycle = cycle.cycleKey;
      continue;
    }

    const payAcc =
      (rule.accountId ? vault.accounts.find((a) => a.id === rule.accountId && a.isActive) : null) ??
      defaultPay;
    const expAcc =
      (rule.expenseAccountId ? vault.accounts.find((a) => a.id === rule.expenseAccountId) : null) ??
      getSystemAccount(vault, 'expense', SYSTEM_UNCAT_NAME);

    const entryId = nextUuid();
    const nowIso = now.toISOString();
    const { lines } = buildEntryLines(vault, entryId, {
      txKind: 'expense',
      amountCents: rule.amountCents,
      accountId: payAcc.id,
      expenseAccountId: expAcc.id,
    });

    const entry: JournalEntryDto = {
      id: entryId,
      txKind: 'expense',
      merchantName: rule.title,
      amountCents: rule.amountCents,
      originalCurrency: 'HKD',
      originalAmountCents: null,
      fxRate: 1,
      receiptKey: null,
      note: `固定帳單自動生成（每月 ${rule.dayOfMonth} 日）`,
      source: 'manual',
      status: 'pending_review',
      isRecurring: true,
      excludeFromBudget: false,
      isUserLocked: false,
      isSplit: false,
      occurredAt: `${dueDateKey}T09:00:00+08:00`,
      createdAt: nowIso,
      tags: [],
      lines,
    };

    vault.entries.unshift(entry);
    rule.lastGeneratedCycle = cycle.cycleKey;
    generated.push(entry);
  }

  if (generated.length > 0) {
    recomputeAllAccountBalances(vault);
    await saveVault(vault);
  }

  return { generatedCount: generated.length, entries: generated, cycleKey: cycle.cycleKey };
}
