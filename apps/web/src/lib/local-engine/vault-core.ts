import {
  aaReceivableInlineInputSchema,
  batchTransactionsSchema,
  confirmTransactionSchema,
  createAaReceivableSchema,
  createAccountSchema,
  createQuickTemplateSchema,
  createSinkingFundSchema,
  formatHkd,
  getHkBillingCycle,
  getHkDateParts,
  inferInstitutionKeyFromText,
  learningFeedbackInputSchema,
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
  type LearningFeedbackInput,
  type LocalLearningMemoryDto,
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
import { deleteReceiptFromGoogleDrive } from '../google-drive';
import { getInstallmentAmountCents } from '../installment-plans';
import { enrichRecurringRulesWithPaidStatus } from '../subscription-radar';
import {
  createEmptyLearningMemory,
  deleteLearningRule,
  normalizeLearningMemory,
  pruneDeletedAccountFromLearningMemory,
  recordLearningFeedbackInMemory,
  resetLearningMemory,
  toggleLearningRuleActive,
} from '../learning-memory';
import { computeLocalDashboardSummary } from './vault-analytics';
import {
  buildEnvelopeDtos,
  canonicalizeIsoTimestamp,
  collectAllReferencedReceiptKeysAcrossAllLedgers,
  deleteLocalReceipt,
  ensureEnvelopesForMonth,
  loadVault,
  lockAccountBalanceAnchorInMemory,
  mapAaReceivableDto,
  mapSinkingFundDto,
  nextMonotonicNowIso,
  nextUuid,
  recomputeAllAccountBalances,
  recomputeReservedFundFromSinkingFunds,
  runVaultTransaction,
  saveVault,
  SYSTEM_EQUITY_NAME,
  SYSTEM_REVENUE_NAME,
  SYSTEM_UNCAT_NAME,
  toEpochMs,
  type AssetPortfolioMeta,
  type CreditCardRewardConfig,
  type InstallmentPlanRecord,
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

export function insertManualIntoVault(
  vault: LedgerVaultData,
  input: ManualTransactionInput,
  options?: { source?: JournalEntryDto['source']; skipRecompute?: boolean },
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

  const nowIso = nextMonotonicNowIso();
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
    source: options?.source ?? 'manual',
    status: 'confirmed',
    isRecurring: data.isRecurring ?? false,
    excludeFromBudget: data.excludeFromBudget ?? false,
    isUserLocked: true,
    isSplit,
    occurredAt: canonicalizeIsoTimestamp(data.occurredAt ?? nowIso),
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

  if (!options?.skipRecompute) {
    recomputeAllAccountBalances(vault);
  }
  return entry;
}

function applyWarrantyInVault(
  vault: LedgerVaultData,
  entryId: string,
  months: number | null,
  occurredAtIso?: string,
): WarrantyRecord | null {
  if (!vault.warranties) vault.warranties = {};
  if (!months || months <= 0) {
    delete vault.warranties[entryId];
    return null;
  }
  const entry = vault.entries.find((e) => e.id === entryId);
  const baseDate = occurredAtIso ?? entry?.occurredAt ?? new Date().toISOString();
  const record: WarrantyRecord = {
    months: Math.trunc(months),
    expiresAt: addMonthsToDateKey(baseDate, Math.trunc(months)),
  };
  vault.warranties[entryId] = record;
  return record;
}

export async function localCreateManualTransaction(
  payload: ManualTransactionInput,
  options?: { warrantyMonths?: number | null; preserveCurrentBalance?: boolean },
): Promise<{ entry: JournalEntryDto; dailyAllowanceCents: number }> {
  const entry = await runVaultTransaction(async () => {
    const vault = await loadVault();
    const preserve = Boolean(options?.preserveCurrentBalance);
    const affectedIds: string[] = [];
    const preBalances = new Map<string, number>();

    if (preserve) {
      for (const id of [payload.accountId, payload.counterAccountId]) {
        if (!id || preBalances.has(id)) continue;
        const acc = vault.accounts.find(
          (a) => a.id === id && (a.kind === 'asset' || a.kind === 'liability'),
        );
        if (acc) {
          affectedIds.push(acc.id);
          preBalances.set(acc.id, acc.balanceCents);
        }
      }
    }

    const created = insertManualIntoVault(vault, payload, { skipRecompute: preserve });
    if (preserve && affectedIds.length > 0) {
      const anchorIso = nextMonotonicNowIso(toEpochMs(created.occurredAt) + 1);
      for (const accId of affectedIds) {
        lockAccountBalanceAnchorInMemory(vault, accId, preBalances.get(accId) ?? 0, anchorIso);
      }
      recomputeAllAccountBalances(vault);
    }
    if (options && options.warrantyMonths !== undefined) {
      applyWarrantyInVault(vault, created.id, options.warrantyMonths, created.occurredAt);
    }
    await saveVault(vault);
    return created;
  });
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
  const entries = await runVaultTransaction(async () => {
    const vault = await loadVault();
    const list = parsed.data.entries.map((item) =>
      insertManualIntoVault(vault, item, { skipRecompute: true }),
    );
    recomputeAllAccountBalances(vault);
    await saveVault(vault);
    return list;
  });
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
  options?: { warrantyMonths?: number | null },
): Promise<{ entry: JournalEntryDto }> {
  const parsed = updateTransactionSchema.safeParse(payload);
  if (!parsed.success) {
    throw new LocalEngineError(parsed.error.issues[0]?.message ?? '更新交易資料無效', 400);
  }
  return runVaultTransaction(async () => {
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

    // DE-04: 拆帳交易變更金額時必須提供對應的新 splits 或明確改為單一分類
    if (
      current.isSplit &&
      d.amountCents !== undefined &&
      d.amountCents !== current.amountCents &&
      !d.splits &&
      !d.expenseAccountId &&
      (nextKind === 'expense' || nextKind === 'refund')
    ) {
      throw new LocalEngineError('拆帳交易更改金額時，請同步更新拆帳明細金額', 400);
    }
    if (d.splits) {
      const splitSum = d.splits.reduce((s, sp) => s + sp.amountCents, 0);
      if (splitSum !== nextAmount) {
        throw new LocalEngineError('拆帳金額總和必須等於交易總金額', 400);
      }
    }

    const existingPayLine = current.lines.find(
      (l) => l.accountKind === 'asset' || l.accountKind === 'liability',
    );
    const existingExpLine = current.lines.find((l) => l.accountKind === 'expense');
    const existingRevLine = current.lines.find((l) => l.accountKind === 'revenue');

    // DE-04: 轉帳編輯時獨立保留未修改的一側帳戶（避免只改轉出帳戶卻清空轉入帳戶）
    let accountId = d.accountId ?? existingPayLine?.accountId ?? '';
    let counterAccountId = d.counterAccountId ?? null;
    if (nextKind === 'transfer') {
      const srcLine = current.lines.find((l) => l.side === 'credit');
      const dstLine = current.lines.find((l) => l.side === 'debit');
      accountId = d.accountId ?? srcLine?.accountId ?? accountId;
      counterAccountId = d.counterAccountId ?? dstLine?.accountId ?? null;
    }

    const existingSplits =
      current.isSplit &&
      !d.splits &&
      !d.expenseAccountId &&
      (nextKind === 'expense' || nextKind === 'refund')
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
      splits: d.splits ?? existingSplits,
    });

    const nextCurrency = d.originalCurrency ?? current.originalCurrency;
    const nextOccurredAt = d.occurredAt
      ? canonicalizeIsoTimestamp(d.occurredAt)
      : current.occurredAt;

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
      occurredAt: nextOccurredAt,
      excludeFromBudget: d.excludeFromBudget ?? current.excludeFromBudget,
      isRecurring: d.isRecurring ?? current.isRecurring,
      tags: d.tags !== undefined ? normalizeTags(d.tags) : (current.tags ?? []),
      isSplit,
      lines,
    };

    const prevMerchant = current.merchantName;
    const prevKind = current.txKind;
    const prevExpId = existingExpLine?.accountId ?? null;
    const prevPayId =
      current.txKind === 'transfer'
        ? (current.lines.find((l) => l.side === 'credit')?.accountId ?? existingPayLine?.accountId ?? null)
        : (existingPayLine?.accountId ?? null);
    const prevCounterId =
      current.txKind === 'transfer'
        ? (current.lines.find((l) => l.side === 'debit')?.accountId ?? null)
        : null;

    vault.entries[idx] = updated;
    if (options && options.warrantyMonths !== undefined) {
      applyWarrantyInVault(vault, updated.id, options.warrantyMonths, updated.occurredAt);
    } else if (d.occurredAt && vault.warranties?.[updated.id]) {
      // 日期變更時自動重算保養到期日
      const existingW = vault.warranties[updated.id]!;
      applyWarrantyInVault(vault, updated.id, existingW.months, updated.occurredAt);
    }

    const nextExpId = updated.lines.find((l) => l.accountKind === 'expense')?.accountId ?? null;
    const nextPayId =
      nextKind === 'transfer'
        ? (updated.lines.find((l) => l.side === 'credit')?.accountId ?? null)
        : (updated.lines.find((l) => l.accountKind === 'asset' || l.accountKind === 'liability')?.accountId ?? null);
    const nextCounterId =
      nextKind === 'transfer'
        ? (updated.lines.find((l) => l.side === 'debit')?.accountId ?? null)
        : null;

    const merchantChanged =
      d.merchantName !== undefined && d.merchantName.trim() !== prevMerchant.trim();
    const kindChanged = nextKind !== prevKind;
    const expChanged =
      (nextKind === 'expense' || nextKind === 'refund') && nextExpId !== prevExpId;
    const payChanged = nextPayId !== prevPayId;
    const counterChanged = nextKind === 'transfer' && nextCounterId !== prevCounterId;

    if (merchantChanged || kindChanged || expChanged || payChanged || counterChanged) {
      vault.learningMemory = recordLearningFeedbackInMemory(
        vault.learningMemory,
        {
          rawMerchantName: prevMerchant,
          correctedMerchantName: merchantChanged ? updated.merchantName : null,
          txKind: nextKind,
          accountId: nextPayId,
          counterAccountId: nextCounterId,
          expenseAccountId: nextExpId,
          wasCorrected: true,
          source: 'edit_entry',
        },
        vault.accounts,
      );
    }

    recomputeAllAccountBalances(vault);
    await saveVault(vault);
    return { entry: updated };
  });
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

async function cleanupUnreferencedReceipts(candidateKeys: string[]): Promise<void> {
  const unique = Array.from(new Set(candidateKeys.filter(Boolean)));
  if (unique.length === 0) return;
  const stillReferenced = await collectAllReferencedReceiptKeysAcrossAllLedgers();
  for (const key of unique) {
    if (!stillReferenced.has(key)) {
      await deleteLocalReceipt(key).catch(() => false);
      void deleteReceiptFromGoogleDrive(key).catch(() => false);
    }
  }
}

export async function localDeleteTransaction(id: string): Promise<{ deleted: boolean; id: string }> {
  return runVaultTransaction(async () => {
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
  });
}

export async function localListTrashedEntries(): Promise<TrashedEntryRecord[]> {
  const vault = await loadVault();
  const before = vault.trashedEntries?.length ?? 0;
  const expiredReceiptKeys: string[] = [];
  const nowMs = Date.now();
  for (const rec of vault.trashedEntries ?? []) {
    const t = new Date(rec.deletedAt).getTime();
    if (!Number.isFinite(t) || nowMs - t > TRASH_RETENTION_MS) {
      if (rec.entry.receiptKey) expiredReceiptKeys.push(rec.entry.receiptKey);
    }
  }
  pruneExpiredTrash(vault, nowMs);
  if ((vault.trashedEntries?.length ?? 0) !== before) {
    await saveVault(vault, { silentSync: true, bumpRevision: false });
    if (expiredReceiptKeys.length > 0) {
      void cleanupUnreferencedReceipts(expiredReceiptKeys);
    }
  }
  return (vault.trashedEntries ?? []).slice();
}

export async function localRestoreTrashedEntry(
  entryId: string,
): Promise<{ restored: boolean; entry: JournalEntryDto }> {
  return runVaultTransaction(async () => {
    const vault = await loadVault();
    pruneExpiredTrash(vault);
    const trash = vault.trashedEntries ?? [];
    const idx = trash.findIndex((r) => r.entry.id === entryId);
    if (idx < 0) throw new LocalEngineError('垃圾桶中找不到此交易紀錄', 404);
    const [rec] = trash.splice(idx, 1);
    if (!vault.entries.some((e) => e.id === rec!.entry.id)) {
      vault.entries.unshift(rec!.entry);
      vault.entries.sort((a, b) => toEpochMs(b.occurredAt) - toEpochMs(a.occurredAt));
    }
    recomputeAllAccountBalances(vault);
    await saveVault(vault);
    return { restored: true, entry: rec!.entry };
  });
}

export async function localPermanentDeleteTrashedEntry(
  entryId: string,
): Promise<{ deleted: boolean }> {
  const removedReceipts: string[] = [];
  await runVaultTransaction(async () => {
    const vault = await loadVault();
    const target = (vault.trashedEntries ?? []).find((r) => r.entry.id === entryId);
    if (target?.entry.receiptKey) {
      removedReceipts.push(target.entry.receiptKey);
    }
    vault.trashedEntries = (vault.trashedEntries ?? []).filter((r) => r.entry.id !== entryId);
    if (vault.warranties && entryId in vault.warranties) {
      delete vault.warranties[entryId];
    }
    // 解除已永久刪除交易的 AA 來源關聯
    for (const aa of vault.aaReceivables) {
      if (aa.sourceEntryId === entryId) {
        aa.sourceEntryId = null;
      }
    }
    await saveVault(vault);
  });
  await cleanupUnreferencedReceipts(removedReceipts);
  return { deleted: true };
}

export async function localEmptyTrash(): Promise<{ deletedCount: number }> {
  const removedReceipts: string[] = [];
  const count = await runVaultTransaction(async () => {
    const vault = await loadVault();
    const trashed = vault.trashedEntries ?? [];
    const trashedIds = new Set<string>();
    for (const r of trashed) {
      trashedIds.add(r.entry.id);
      if (r.entry.receiptKey) removedReceipts.push(r.entry.receiptKey);
      if (vault.warranties && r.entry.id in vault.warranties) {
        delete vault.warranties[r.entry.id];
      }
    }
    for (const aa of vault.aaReceivables) {
      if (aa.sourceEntryId && trashedIds.has(aa.sourceEntryId)) {
        aa.sourceEntryId = null;
      }
    }
    vault.trashedEntries = [];
    await saveVault(vault);
    return trashed.length;
  });
  await cleanupUnreferencedReceipts(removedReceipts);
  return { deletedCount: count };
}

function addMonthsToDateKey(isoOrDate: string, months: number): string {
  const base = new Date(isoOrDate);
  const safe = Number.isNaN(base.getTime()) ? new Date() : base;
  const hk = getHkDateParts(safe);
  const d = new Date(Date.UTC(hk.year, hk.month - 1 + months, hk.day));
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
  return runVaultTransaction(async () => {
    const vault = await loadVault();
    const record = applyWarrantyInVault(vault, entryId, months, occurredAtIso);
    await saveVault(vault);
    return record;
  });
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
  const parsed = batchTransactionsSchema.safeParse(payload);
  if (!parsed.success) {
    throw new LocalEngineError(parsed.error.issues[0]?.message ?? '批量操作資料無效', 400);
  }
  const data = parsed.data;

  return runVaultTransaction(async () => {
    const vault = await loadVault();
    const idSet = new Set(data.entryIds);

    if (data.action === 'delete') {
      const nowIso = new Date().toISOString();
      pruneExpiredTrash(vault);
      const removedEntries = vault.entries.filter((e) => idSet.has(e.id));
      vault.entries = vault.entries.filter((e) => !idSet.has(e.id));
      for (const removed of removedEntries) {
        vault.trashedEntries!.unshift({ entry: removed, deletedAt: nowIso });
      }
      recomputeAllAccountBalances(vault);
      await saveVault(vault);
      return { deletedCount: removedEntries.length, entryIds: data.entryIds };
    }

    const u = data.updates;
    const targetAcc = u.accountId
      ? vault.accounts.find((a) => a.id === u.accountId && (a.kind === 'asset' || a.kind === 'liability'))
      : undefined;
    if (u.accountId && !targetAcc) {
      throw new LocalEngineError('批量更改帳戶僅支援資產或負債帳戶', 400);
    }
    const targetCat = u.expenseAccountId
      ? vault.accounts.find((a) => a.id === u.expenseAccountId && a.kind === 'expense')
      : undefined;
    if (u.expenseAccountId && !targetCat) {
      throw new LocalEngineError('找不到指定的支出分類', 404);
    }

    const updatedEntries: JournalEntryDto[] = [];
    for (const id of data.entryIds) {
      const idx = vault.entries.findIndex((e) => e.id === id);
      if (idx < 0) continue;
      const cur = vault.entries[idx]!;
      if (cur.txKind === 'adjustment') continue;

      if (u.excludeFromBudget !== undefined) cur.excludeFromBudget = u.excludeFromBudget;
      if (u.isRecurring !== undefined) cur.isRecurring = u.isRecurring;

      if (targetCat && (cur.txKind === 'expense' || cur.txKind === 'refund') && !cur.isSplit) {
        cur.lines = cur.lines.map((l) =>
          l.accountKind === 'expense'
            ? { ...l, accountId: targetCat.id, accountName: targetCat.name }
            : l,
        );
        if (targetCat.name !== SYSTEM_UNCAT_NAME) {
          vault.learningMemory = recordLearningFeedbackInMemory(
            vault.learningMemory,
            {
              rawMerchantName: cur.merchantName,
              correctedMerchantName: null,
              txKind: cur.txKind,
              accountId:
                cur.lines.find((l) => l.accountKind === 'asset' || l.accountKind === 'liability')
                  ?.accountId ?? null,
              counterAccountId: null,
              expenseAccountId: targetCat.id,
              wasCorrected: true,
              source: 'edit_entry',
            },
            vault.accounts,
          );
        }
      }

      if (targetAcc) {
        if (cur.txKind === 'income') {
          // 收入只允許入資產帳戶，略過負債帳戶避免破壞雙式記帳方向
          if (targetAcc.kind === 'asset') {
            const revLine = cur.lines.find((l) => l.accountKind === 'revenue');
            const { lines } = buildEntryLines(vault, cur.id, {
              txKind: 'income',
              amountCents: cur.amountCents,
              accountId: targetAcc.id,
              revenueAccountId: revLine?.accountId ?? null,
            });
            cur.lines = lines;
          }
        } else if (cur.txKind === 'transfer') {
          // 轉帳只更新轉出（credit）側，且不得與轉入（debit）帳戶相同
          const dstLine = cur.lines.find((l) => l.side === 'debit');
          if (dstLine && dstLine.accountId !== targetAcc.id) {
            const { lines } = buildEntryLines(vault, cur.id, {
              txKind: 'transfer',
              amountCents: cur.amountCents,
              accountId: targetAcc.id,
              counterAccountId: dstLine.accountId,
            });
            cur.lines = lines;
          }
        } else if (cur.txKind === 'expense' || cur.txKind === 'refund') {
          const existingSplits = cur.isSplit
            ? cur.lines
                .filter((l) => l.accountKind === 'expense')
                .map((l) => ({
                  expenseAccountId: l.accountId,
                  amountCents: Math.abs(l.deltaCents),
                  note: l.note,
                }))
            : undefined;
          const expLine = cur.lines.find((l) => l.accountKind === 'expense');
          const { lines } = buildEntryLines(vault, cur.id, {
            txKind: cur.txKind,
            amountCents: cur.amountCents,
            accountId: targetAcc.id,
            expenseAccountId: expLine?.accountId ?? null,
            splits: existingSplits,
          });
          cur.lines = lines;
        }
      }
      updatedEntries.push(cur);
    }

    recomputeAllAccountBalances(vault);
    await saveVault(vault);
    return { updatedCount: updatedEntries.length, entries: updatedEntries };
  });
}

export async function localConfirmTransaction(
  id: string,
  payload: ConfirmTransactionInput,
): Promise<{ entry: JournalEntryDto; createdRuleKeyword: string | null }> {
  const parsed = confirmTransactionSchema.safeParse(payload);
  if (!parsed.success) {
    throw new LocalEngineError(parsed.error.issues[0]?.message ?? '確認交易資料無效', 400);
  }
  const d = parsed.data;

  return runVaultTransaction(async () => {
    const vault = await loadVault();
    const idx = vault.entries.findIndex((e) => e.id === id);
    if (idx < 0) throw new LocalEngineError('找不到指定的待確認交易', 404);
    const cur = vault.entries[idx]!;
    const prevMerchant = cur.merchantName;
    const prevKind = cur.txKind;
    const prevExpLine = cur.lines.find((l) => l.accountKind === 'expense');
    let createdRuleKeyword: string | null = null;

    const payLine = cur.lines.find((l) => l.accountKind === 'asset' || l.accountKind === 'liability');
    const payAccountId = payLine?.accountId ?? vault.accounts.find((a) => a.kind === 'asset')?.id ?? '';

    if (d.action === 'transfer' && d.destinationAccountId) {
      const { lines } = buildEntryLines(vault, cur.id, {
        txKind: 'transfer',
        amountCents: cur.amountCents,
        accountId: payAccountId,
        counterAccountId: d.destinationAccountId,
      });
      cur.txKind = 'transfer';
      cur.lines = lines;
      cur.isSplit = false;
    } else if (d.expenseAccountId) {
      const cat = vault.accounts.find((a) => a.id === d.expenseAccountId && a.kind === 'expense');
      if (!cat) throw new LocalEngineError('找不到指定的支出分類', 404);
      const { lines } = buildEntryLines(vault, cur.id, {
        txKind: cur.txKind === 'refund' ? 'refund' : 'expense',
        amountCents: cur.amountCents,
        accountId: payAccountId,
        expenseAccountId: cat.id,
      });
      cur.lines = lines;
      cur.isSplit = false;

      if (d.rememberRule) {
        const kw = (d.ruleKeyword?.trim() || d.merchantName?.trim() || cur.merchantName).slice(0, 80);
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

    if (d.merchantName?.trim()) {
      cur.merchantName = d.merchantName.trim();
    }
    cur.status = 'confirmed';
    cur.isUserLocked = true;

    const finalKind = cur.txKind === 'adjustment' ? 'expense' : cur.txKind;
    const finalExpId = cur.lines.find((l) => l.accountKind === 'expense')?.accountId ?? null;
    const finalCounterId =
      finalKind === 'transfer'
        ? (d.destinationAccountId ?? cur.lines.find((l) => l.side === 'debit')?.accountId ?? null)
        : null;
    const merchantCorrected =
      Boolean(d.merchantName?.trim()) && d.merchantName!.trim() !== prevMerchant.trim();
    const wasCorrected =
      (d.action === 'transfer' && prevKind !== 'transfer') ||
      merchantCorrected ||
      Boolean(
        d.expenseAccountId &&
          prevExpLine &&
          (prevExpLine.accountName === SYSTEM_UNCAT_NAME ||
            d.expenseAccountId !== prevExpLine.accountId),
      );

    vault.learningMemory = recordLearningFeedbackInMemory(
      vault.learningMemory,
      {
        rawMerchantName: prevMerchant,
        correctedMerchantName: merchantCorrected ? cur.merchantName : null,
        txKind: finalKind,
        accountId: payAccountId || null,
        counterAccountId: finalCounterId,
        expenseAccountId: finalExpId,
        wasCorrected,
        source: 'review_queue',
      },
      vault.accounts,
    );

    recomputeAllAccountBalances(vault);
    await saveVault(vault);
    return { entry: cur, createdRuleKeyword };
  });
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
  return runVaultTransaction(async () => {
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
      institutionKey:
        d.institutionKey !== undefined
          ? d.institutionKey
          : inferInstitutionKeyFromText(d.name, { kind: d.kind, subType: d.subType }),
      statementDay: d.kind === 'liability' ? (d.statementDay ?? null) : null,
      paymentDueDay: d.kind === 'liability' ? (d.paymentDueDay ?? null) : null,
      creditLimitCents: d.kind === 'liability' ? (d.creditLimitCents ?? null) : null,
      createdAt: nowIso,
    };
    vault.accounts.push(acc);

    if (d.initialBalanceCents && d.initialBalanceCents !== 0) {
      const eq = getSystemAccount(vault, 'equity', SYSTEM_EQUITY_NAME);
      const entryId = nextUuid();
      const accSide =
        acc.kind === 'liability'
          ? d.initialBalanceCents > 0
            ? 'credit'
            : 'debit'
          : d.initialBalanceCents > 0
            ? 'debit'
            : 'credit';
      const eqSide = accSide === 'debit' ? 'credit' : 'debit';
      vault.entries.unshift({
        id: entryId,
        txKind: 'adjustment',
        merchantName: `開帳餘額 (${acc.name})`,
        amountCents: Math.abs(d.initialBalanceCents),
        originalCurrency: 'HKD',
        originalAmountCents: null,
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
            side: accSide,
            deltaCents: d.initialBalanceCents,
            note: null,
          },
          {
            id: nextUuid(),
            entryId,
            accountId: eq.id,
            accountName: eq.name,
            accountKind: 'equity',
            side: eqSide,
            deltaCents: -d.initialBalanceCents,
            note: null,
          },
        ],
      });
    }

    recomputeAllAccountBalances(vault);
    await saveVault(vault);
    return { account: acc };
  });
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
  const previousName = acc.name;
  const nextSubType = d.subType ?? acc.subType;
  if (d.institutionKey !== undefined) {
    acc.institutionKey = d.institutionKey;
  } else if (d.name !== undefined && !acc.institutionKey) {
    // 改名前先從舊名鎖定機構代碼（例：把「AlipayHK」改名成「買餸錢包」仍自動保留 alipayhk）
    acc.institutionKey =
      inferInstitutionKeyFromText(previousName, { kind: acc.kind, subType: nextSubType }) ??
      inferInstitutionKeyFromText(d.name, { kind: acc.kind, subType: nextSubType });
  }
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
    if (d.creditLimitCents !== undefined) acc.creditLimitCents = d.creditLimitCents;
  } else {
    acc.statementDay = null;
    acc.paymentDueDay = null;
    acc.creditLimitCents = null;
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

  const activeUsage = vault.entries.filter((e) => e.lines.some((l) => l.accountId === id)).length;
  const trashUsage = (vault.trashedEntries ?? []).filter((r) =>
    r.entry.lines.some((l) => l.accountId === id),
  ).length;
  const usageCount = activeUsage + trashUsage;

  if (usageCount === 0) {
    vault.accounts = vault.accounts.filter((a) => a.id !== id);
    vault.envelopes = vault.envelopes.filter((e) => e.expenseAccountId !== id);
    vault.merchantRules = vault.merchantRules.filter((r) => r.expenseAccountId !== id);
    vault.learningMemory = pruneDeletedAccountFromLearningMemory(vault.learningMemory, id);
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
  for (const rec of vault.trashedEntries ?? []) {
    for (const l of rec.entry.lines) {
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
  vault.learningMemory = pruneDeletedAccountFromLearningMemory(
    vault.learningMemory,
    id,
    target.id,
    target.name,
  );
  recomputeAllAccountBalances(vault);
  await saveVault(vault);
  return { deleted: true, mode: 'reassigned', usageCount, reassignToAccountId: target.id };
}

export async function localGetPaymentAccountUsage(id: string): Promise<{
  usageCount: number;
  activeEntryCount: number;
  trashEntryCount: number;
}> {
  const vault = await loadVault();
  const activeEntryCount = vault.entries.filter((e) =>
    e.lines.some((l) => l.accountId === id),
  ).length;
  const trashEntryCount = (vault.trashedEntries ?? []).filter((r) =>
    r.entry.lines.some((l) => l.accountId === id),
  ).length;
  return {
    usageCount: activeEntryCount + trashEntryCount,
    activeEntryCount,
    trashEntryCount,
  };
}

export type DeletePaymentAccountMode = 'archive' | 'reassign' | 'purge';

export interface DeletePaymentAccountResult {
  deleted: boolean;
  mode: 'hard_delete' | 'archived' | 'reassigned' | 'purged';
  usageCount: number;
  reassignToAccountId?: string;
}

function clearAccountMetadata(vault: Awaited<ReturnType<typeof loadVault>>, id: string): void {
  if (vault.cardRewardRules && id in vault.cardRewardRules) {
    delete vault.cardRewardRules[id];
  }
  if (vault.assetMeta && id in vault.assetMeta) {
    delete vault.assetMeta[id];
  }
  if (vault.balanceAnchors && id in vault.balanceAnchors) {
    delete vault.balanceAnchors[id];
  }
}

export async function localDeletePaymentAccount(
  id: string,
  opts?: { mode?: DeletePaymentAccountMode; reassignToAccountId?: string },
): Promise<DeletePaymentAccountResult> {
  return runVaultTransaction(async () => {
    const vault = await loadVault();
    const acc = vault.accounts.find(
      (a) => a.id === id && (a.kind === 'asset' || a.kind === 'liability'),
    );
    if (!acc) throw new LocalEngineError('找不到指定的帳戶', 404);

    if (acc.isActive) {
      const otherActiveCount = vault.accounts.filter(
        (a) => (a.kind === 'asset' || a.kind === 'liability') && a.isActive && a.id !== id,
      ).length;
      if (otherActiveCount === 0) {
        throw new LocalEngineError('至少須保留 1 個使用中帳戶，不可全部刪除', 400);
      }
    }

    const activeEntryIds = vault.entries
      .filter((e) => e.lines.some((l) => l.accountId === id))
      .map((e) => e.id);
    const trashEntryIds = (vault.trashedEntries ?? [])
      .filter((r) => r.entry.lines.some((l) => l.accountId === id))
      .map((r) => r.entry.id);
    const usageCount = activeEntryIds.length + trashEntryIds.length;

    if (usageCount === 0) {
      vault.accounts = vault.accounts.filter((a) => a.id !== id);
      for (const tpl of vault.quickTemplates) {
        if (tpl.accountId === id) tpl.accountId = null;
        if (tpl.counterAccountId === id) tpl.counterAccountId = null;
      }
      for (const rr of vault.recurringRules) {
        if (rr.accountId === id) rr.accountId = null;
      }
      vault.installmentPlans = (vault.installmentPlans ?? []).filter((p) => p.accountId !== id);
      clearAccountMetadata(vault, id);
      vault.learningMemory = pruneDeletedAccountFromLearningMemory(vault.learningMemory, id);
      await saveVault(vault);
      return { deleted: true, mode: 'hard_delete', usageCount: 0 };
    }

    if (!opts?.mode) {
      throw new LocalEngineError(
        `此帳戶已有 ${usageCount} 筆歷史交易紀錄，請選擇封存、轉移交易後刪除或連同交易一併刪除`,
        409,
        { usageCount, requiresResolution: true },
      );
    }

    if (opts.mode === 'archive') {
      acc.isActive = false;
      await saveVault(vault);
      return { deleted: false, mode: 'archived', usageCount };
    }

    if (opts.mode === 'reassign') {
      const target = vault.accounts.find(
        (a) => a.id === opts.reassignToAccountId && a.kind === acc.kind && a.id !== id,
      );
      if (!target) {
        throw new LocalEngineError('請選擇有效的同類型目標帳戶', 400);
      }

      for (const e of vault.entries) {
        for (const l of e.lines) {
          if (l.accountId === id) {
            l.accountId = target.id;
            l.accountName = target.name;
          }
        }
      }
      for (const rec of vault.trashedEntries ?? []) {
        for (const l of rec.entry.lines) {
          if (l.accountId === id) {
            l.accountId = target.id;
            l.accountName = target.name;
          }
        }
      }
      for (const tpl of vault.quickTemplates) {
        if (tpl.accountId === id) tpl.accountId = target.id;
        if (tpl.counterAccountId === id) tpl.counterAccountId = target.id;
      }
      for (const rr of vault.recurringRules) {
        if (rr.accountId === id) rr.accountId = target.id;
      }
      for (const plan of vault.installmentPlans ?? []) {
        if (plan.accountId === id) plan.accountId = target.id;
      }
      clearAccountMetadata(vault, id);
      vault.learningMemory = pruneDeletedAccountFromLearningMemory(
        vault.learningMemory,
        id,
        target.id,
        target.name,
      );
      vault.accounts = vault.accounts.filter((a) => a.id !== id);
      recomputeAllAccountBalances(vault);
      await saveVault(vault);
      return {
        deleted: true,
        mode: 'reassigned',
        usageCount,
        reassignToAccountId: target.id,
      };
    }

    // mode === 'purge'
    const removedIds = new Set<string>([...activeEntryIds, ...trashEntryIds]);
    vault.entries = vault.entries.filter((e) => !removedIds.has(e.id));
    if (vault.trashedEntries) {
      vault.trashedEntries = vault.trashedEntries.filter((r) => !removedIds.has(r.entry.id));
    }
    if (vault.warranties) {
      for (const eid of removedIds) {
        delete vault.warranties[eid];
      }
    }
    vault.aaReceivables = vault.aaReceivables.filter(
      (r) => !r.sourceEntryId || !removedIds.has(r.sourceEntryId),
    );
    for (const tpl of vault.quickTemplates) {
      if (tpl.accountId === id) tpl.accountId = null;
      if (tpl.counterAccountId === id) tpl.counterAccountId = null;
    }
    for (const rr of vault.recurringRules) {
      if (rr.accountId === id) rr.accountId = null;
    }
    vault.installmentPlans = (vault.installmentPlans ?? []).filter((p) => p.accountId !== id);
    clearAccountMetadata(vault, id);
    vault.learningMemory = pruneDeletedAccountFromLearningMemory(vault.learningMemory, id);
    vault.accounts = vault.accounts.filter((a) => a.id !== id);
    recomputeAllAccountBalances(vault);
    await saveVault(vault);
    return { deleted: true, mode: 'purged', usageCount };
  });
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
  return runVaultTransaction(async () => {
    const vault = await loadVault();
    const acc = vault.accounts.find((a) => a.id === id);
    if (!acc) throw new LocalEngineError('找不到指定的帳戶', 404);

    const nowIso = nextMonotonicNowIso();
    const diffCents = parsed.data.actualBalanceCents - acc.balanceCents;
    if (diffCents === 0) {
      if (parsed.data.mode !== 'expense') {
        lockAccountBalanceAnchorInMemory(vault, acc.id, parsed.data.actualBalanceCents, nowIso);
        await saveVault(vault);
      }
      return { reconciled: true, diffCents: 0, account: acc, entry: null };
    }

    const entryId = nextUuid();

    const accSideForDiff =
      acc.kind === 'liability'
        ? diffCents > 0
          ? 'credit'
          : 'debit'
        : diffCents > 0
          ? 'debit'
          : 'credit';

    if (parsed.data.mode === 'expense' && parsed.data.expenseAccountId) {
      const expAcc = vault.accounts.find((a) => a.id === parsed.data.expenseAccountId);
      if (!expAcc) throw new LocalEngineError('找不到指定的補記分類', 404);
      const isSpend =
        (acc.kind === 'asset' && diffCents < 0) || (acc.kind === 'liability' && diffCents > 0);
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
            side: accSideForDiff,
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

    const entry = createEquityAdjustmentEntry(
      vault,
      acc,
      diffCents,
      parsed.data.note ?? '手動校準帳戶餘額',
      `餘額校準 (${acc.name})`,
      nowIso,
    );
    vault.entries.unshift(entry);
    lockAccountBalanceAnchorInMemory(
      vault,
      acc.id,
      parsed.data.actualBalanceCents,
      nowIso,
      entry.id,
    );
    recomputeAllAccountBalances(vault);
    await saveVault(vault);
    return { reconciled: true, diffCents, account: acc, entry };
  });
}

export async function localLockCurrentBalancesAsAnchor(
  accountIds?: string[],
): Promise<{ lockedCount: number }> {
  return runVaultTransaction(async () => {
    const vault = await loadVault();
    const targetIds = accountIds
      ? new Set(accountIds)
      : new Set(
          vault.accounts
            .filter((a) => a.isActive && (a.kind === 'asset' || a.kind === 'liability'))
            .map((a) => a.id),
        );
    const nowIso = nextMonotonicNowIso();
    let lockedCount = 0;
    for (const acc of vault.accounts) {
      if (!targetIds.has(acc.id)) continue;
      if (acc.kind !== 'asset' && acc.kind !== 'liability') continue;
      const rec = lockAccountBalanceAnchorInMemory(vault, acc.id, acc.balanceCents, nowIso);
      if (rec) lockedCount += 1;
    }
    if (lockedCount > 0) {
      recomputeAllAccountBalances(vault);
      await saveVault(vault);
    }
    return { lockedCount };
  });
}

function createEquityAdjustmentEntry(
  vault: LedgerVaultData,
  acc: AccountDto,
  diffCents: number,
  note: string,
  merchantName: string,
  atIso?: string,
): JournalEntryDto {
  const accSideForDiff =
    acc.kind === 'liability'
      ? diffCents > 0
        ? 'credit'
        : 'debit'
      : diffCents > 0
        ? 'debit'
        : 'credit';
  const counterSideForDiff = accSideForDiff === 'debit' ? 'credit' : 'debit';
  const nowIso = atIso ?? nextMonotonicNowIso();
  const entryId = nextUuid();
  const eq = getSystemAccount(vault, 'equity', SYSTEM_EQUITY_NAME);
  return {
    id: entryId,
    txKind: 'adjustment',
    merchantName,
    amountCents: Math.abs(diffCents),
    originalCurrency: 'HKD',
    originalAmountCents: null,
    fxRate: 1,
    receiptKey: null,
    note,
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
        side: accSideForDiff,
        deltaCents: diffCents,
        note: null,
      },
      {
        id: nextUuid(),
        entryId,
        accountId: eq.id,
        accountName: eq.name,
        accountKind: 'equity',
        side: counterSideForDiff,
        deltaCents: -diffCents,
        note: null,
      },
    ],
  };
}

export interface MarketValueUpdateInput {
  accountId: string;
  /** 新市值（港幣分） */
  marketValueCents: number;
}

/**
 * v3.8: 批量更新股票／ETF／強積金市值：每個有變動的戶口寫入一筆「餘額校準」調整分錄（對沖權益帳），
 * 不計入收支預算；所有變動於同一次寫入原子完成，任何一項驗證失敗則全部不套用。
 */
export async function localBatchUpdateMarketValues(
  updates: MarketValueUpdateInput[],
  note = '批量更新市值',
): Promise<{ updatedCount: number; unchangedCount: number; totalDiffCents: number }> {
  if (!Array.isArray(updates) || updates.length === 0 || updates.length > 200) {
    throw new LocalEngineError('請提供 1 至 200 個要更新的戶口', 400);
  }
  return runVaultTransaction(async () => {
    const vault = await loadVault();
    const seen = new Set<string>();
    const planned: Array<{ acc: AccountDto; diffCents: number }> = [];
    for (const u of updates) {
      if (seen.has(u.accountId)) throw new LocalEngineError('同一戶口不可重複更新', 400);
      seen.add(u.accountId);
      if (!Number.isSafeInteger(u.marketValueCents) || u.marketValueCents < 0 || u.marketValueCents > 10_000_000_000_000) {
        throw new LocalEngineError('市值必須為 0 或以上的有效金額', 400);
      }
      const acc = vault.accounts.find((a) => a.id === u.accountId);
      if (!acc) throw new LocalEngineError('找不到指定的帳戶', 404);
      if (acc.kind !== 'asset' || (acc.subType !== 'investment' && acc.subType !== 'mpf')) {
        throw new LocalEngineError(`「${acc.name}」不是股票／ETF／強積金戶口，不能批量更新市值`, 400);
      }
      planned.push({ acc, diffCents: u.marketValueCents - acc.balanceCents });
    }

    let totalDiffCents = 0;
    let updatedCount = 0;
    for (const { acc, diffCents } of planned) {
      if (diffCents === 0) continue;
      vault.entries.unshift(
        createEquityAdjustmentEntry(vault, acc, diffCents, note, `市值更新 (${acc.name})`),
      );
      totalDiffCents += diffCents;
      updatedCount += 1;
    }
    if (updatedCount > 0) {
      recomputeAllAccountBalances(vault);
      await saveVault(vault);
    }
    return { updatedCount, unchangedCount: planned.length - updatedCount, totalDiffCents };
  });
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
    recurringRules: enrichRecurringRulesWithPaidStatus(vault),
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
  await runVaultTransaction(async () => {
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
    const activeCycleKey = getHkBillingCycle(vault.budgetSettings.paydayOfMonth).cycleKey;
    for (const env of d.envelopes) {
      const targetKeys = Array.from(new Set([env.monthKey, activeCycleKey]));
      for (const mk of targetKeys) {
        ensureEnvelopesForMonth(vault, mk);
        const existing = vault.envelopes.find(
          (e) => e.expenseAccountId === env.expenseAccountId && e.monthKey === mk,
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
            monthKey: mk,
            icon: env.icon ?? cat?.icon ?? '📌',
            allocatedCents: env.allocatedCents,
            isEssential: env.isEssential ?? true,
          });
        }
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

  if (d.updateExpenseCategory) {
    const u = d.updateExpenseCategory;
    const cat = vault.accounts.find((a) => a.id === u.accountId && a.kind === 'expense');
    if (!cat) throw new LocalEngineError('找不到指定的支出分類', 404);
    if (u.name !== undefined && u.name.toLowerCase() !== cat.name.toLowerCase()) {
      if (cat.name === SYSTEM_UNCAT_NAME) {
        throw new LocalEngineError('系統預設「待分類」不可更改名稱', 400);
      }
      if (
        vault.accounts.some(
          (a) => a.id !== cat.id && a.kind === 'expense' && a.name.toLowerCase() === u.name!.toLowerCase(),
        )
      ) {
        throw new LocalEngineError(`分類「${u.name}」已存在`, 409);
      }
      cat.name = u.name;
      for (const e of vault.entries) {
        for (const l of e.lines) {
          if (l.accountId === cat.id) l.accountName = u.name;
        }
      }
      for (const rec of vault.trashedEntries ?? []) {
        for (const l of rec.entry.lines) {
          if (l.accountId === cat.id) l.accountName = u.name;
        }
      }
      for (const r of vault.merchantRules) {
        if (r.expenseAccountId === cat.id) r.expenseAccountName = u.name;
      }
      if (vault.learningMemory) {
        for (const lr of vault.learningMemory.merchantRules) {
          if (lr.expenseAccountId === cat.id) lr.expenseAccountName = u.name;
        }
      }
    }
    if (u.icon !== undefined) cat.icon = u.icon;
    if (u.isActive !== undefined) {
      if (cat.name === SYSTEM_UNCAT_NAME && !u.isActive) {
        throw new LocalEngineError('系統預設「待分類」不可停用', 400);
      }
      cat.isActive = u.isActive;
    }

    const cycle = getHkBillingCycle(vault.budgetSettings.paydayOfMonth);
    const targetMonthKey = u.monthKey ?? cycle.cycleKey;
    if (
      u.allocatedCents !== undefined ||
      u.isEssential !== undefined ||
      u.icon !== undefined
    ) {
      ensureEnvelopesForMonth(vault, targetMonthKey);
      const env = vault.envelopes.find(
        (e) => e.expenseAccountId === cat.id && e.monthKey === targetMonthKey,
      );
      if (env) {
        if (u.allocatedCents !== undefined) env.allocatedCents = u.allocatedCents;
        if (u.isEssential !== undefined) env.isEssential = u.isEssential;
        if (u.icon !== undefined) env.icon = u.icon;
      } else {
        vault.envelopes.push({
          id: nextUuid(),
          expenseAccountId: cat.id,
          monthKey: targetMonthKey,
          icon: u.icon ?? cat.icon ?? '📌',
          allocatedCents: u.allocatedCents ?? 0,
          isEssential: u.isEssential ?? false,
        });
      }
    }
  }

  if (d.reorderExpenseCategories) {
    d.reorderExpenseCategories.forEach((catId, index) => {
      const cat = vault.accounts.find((a) => a.id === catId && a.kind === 'expense');
      if (cat) cat.sortOrder = (index + 1) * 10;
    });
  }

  if (d.toggleAccountActive) {
    const acc = vault.accounts.find((a) => a.id === d.toggleAccountActive!.accountId);
    if (!acc) throw new LocalEngineError('找不到指定的帳戶', 404);
    if (acc.kind === 'expense' && acc.name === SYSTEM_UNCAT_NAME && !d.toggleAccountActive.isActive) {
      throw new LocalEngineError('系統預設「待分類」不可停用', 400);
    }
    acc.isActive = d.toggleAccountActive.isActive;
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
  });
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
  return runVaultTransaction(async () => {
    const vault = await loadVault();
    const item = vault.aaReceivables.find((r) => r.id === id);
    if (!item) throw new LocalEngineError('找不到指定的 AA 待收款項目', 404);
    const d = parsed.data;
    if (d.counterpartyName !== undefined) item.counterpartyName = d.counterpartyName;
    if (d.merchantName !== undefined) item.merchantName = d.merchantName;
    if (d.totalCents !== undefined) {
      if (d.totalCents < item.settledCents) {
        throw new LocalEngineError('應收總額不可小於已收金額', 400);
      }
      item.totalCents = d.totalCents;
      if (item.settledCents >= item.totalCents) {
        item.status = 'settled';
      }
    }
    if (d.expenseAccountId !== undefined) item.expenseAccountId = d.expenseAccountId;
    if (d.note !== undefined) item.note = d.note;
    if (d.status !== undefined) {
      if (d.status === 'open' && item.settledCents >= item.totalCents) {
        throw new LocalEngineError('此項目已全數收妥，請先調高應收總額再重新開啟', 400);
      }
      item.status = d.status;
      if (d.status === 'settled') item.settledCents = item.totalCents;
    }
    item.updatedAt = new Date().toISOString();
    await saveVault(vault);
    return { receivable: mapAaReceivableDto(item, new Map(vault.accounts.map((a) => [a.id, a]))) };
  });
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
  return runVaultTransaction(async () => {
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
        d.expenseAccountId ??
        item.expenseAccountId ??
        getSystemAccount(vault, 'expense', SYSTEM_UNCAT_NAME).id,
      excludeFromBudget:
        d.excludeFromBudget !== undefined
          ? d.excludeFromBudget
          : (sourceEntry?.excludeFromBudget ?? false),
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
  });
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
  return runVaultTransaction(async () => {
    const vault = await loadVault();
    const payday = vault.budgetSettings.paydayOfMonth;
    const cycle = getHkBillingCycle(payday, now);
    const hk = getHkDateParts(now);
    const startMs = toEpochMs(cycle.startIso);
    const endMs = toEpochMs(cycle.endExclusiveIso);

    const generated: JournalEntryDto[] = [];
    let dirty = false;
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
      const alreadyPaid = vault.entries.some((e) => {
        if (e.txKind !== 'expense') return false;
        const ms = toEpochMs(e.occurredAt);
        return (
          ms >= startMs &&
          ms < endMs &&
          pattern.length > 0 &&
          normalizeMerchantName(e.merchantName).includes(pattern)
        );
      });
      if (alreadyPaid) {
        rule.lastGeneratedCycle = cycle.cycleKey;
        dirty = true;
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
        occurredAt: canonicalizeIsoTimestamp(`${dueDateKey}T09:00:00+08:00`),
        createdAt: nowIso,
        tags: [],
        lines,
      };

      vault.entries.unshift(entry);
      rule.lastGeneratedCycle = cycle.cycleKey;
      generated.push(entry);
      dirty = true;
    }

    if (dirty) {
      if (generated.length > 0) {
        recomputeAllAccountBalances(vault);
      }
      await saveVault(vault);
    }

    return { generatedCount: generated.length, entries: generated, cycleKey: cycle.cycleKey };
  });
}

// --- v3.6: 信用卡回贈規則 & 非流動資產投資／定期元資料 ---

export async function localGetCardRewardRules(): Promise<Record<string, CreditCardRewardConfig>> {
  const vault = await loadVault();
  return { ...(vault.cardRewardRules ?? {}) };
}

export async function localSetCardRewardRule(
  accountId: string,
  config: CreditCardRewardConfig | null,
): Promise<Record<string, CreditCardRewardConfig>> {
  return runVaultTransaction(async () => {
    const vault = await loadVault();
    if (!vault.cardRewardRules) vault.cardRewardRules = {};
    if (!config) {
      delete vault.cardRewardRules[accountId];
    } else {
      vault.cardRewardRules[accountId] = {
        presetId: config.presetId,
        baseRateBps: Math.max(0, Math.min(5000, Math.round(config.baseRateBps))),
        categoryRatesBps: { ...config.categoryRatesBps },
        monthlyRewardCapCents:
          config.monthlyRewardCapCents !== undefined && config.monthlyRewardCapCents !== null
            ? Math.max(0, Math.round(config.monthlyRewardCapCents))
            : null,
        note: config.note ?? null,
      };
    }
    await saveVault(vault);
    return { ...vault.cardRewardRules };
  });
}

export async function localGetAssetMetaMap(): Promise<Record<string, AssetPortfolioMeta>> {
  const vault = await loadVault();
  return { ...(vault.assetMeta ?? {}) };
}

export async function localSetAssetMeta(
  accountId: string,
  meta: AssetPortfolioMeta | null,
): Promise<AssetPortfolioMeta | null> {
  return runVaultTransaction(async () => {
    const vault = await loadVault();
    if (!vault.assetMeta) vault.assetMeta = {};
    if (!meta) {
      delete vault.assetMeta[accountId];
      await saveVault(vault);
      return null;
    }
    const clean: AssetPortfolioMeta = {
      aprBps:
        typeof meta.aprBps === 'number' && Number.isFinite(meta.aprBps) && meta.aprBps > 0
          ? Math.min(5000, Math.round(meta.aprBps))
          : null,
      startDate: meta.startDate && /^\d{4}-\d{2}-\d{2}$/.test(meta.startDate) ? meta.startDate : null,
      maturityDate:
        meta.maturityDate && /^\d{4}-\d{2}-\d{2}$/.test(meta.maturityDate)
          ? meta.maturityDate
          : null,
      costBasisCents:
        typeof meta.costBasisCents === 'number' &&
        Number.isFinite(meta.costBasisCents) &&
        meta.costBasisCents >= 0
          ? Math.round(meta.costBasisCents)
          : null,
      foreignBalanceCents:
        typeof meta.foreignBalanceCents === 'number' &&
        Number.isFinite(meta.foreignBalanceCents)
          ? Math.round(meta.foreignBalanceCents)
          : null,
      fxCostRateToHkd:
        typeof meta.fxCostRateToHkd === 'number' &&
        Number.isFinite(meta.fxCostRateToHkd) &&
        meta.fxCostRateToHkd > 0
          ? Number(meta.fxCostRateToHkd.toFixed(6))
          : null,
    };
    const isEmpty =
      clean.aprBps === null &&
      clean.startDate === null &&
      clean.maturityDate === null &&
      clean.costBasisCents === null &&
      clean.foreignBalanceCents === null &&
      clean.fxCostRateToHkd === null;
    if (isEmpty) {
      delete vault.assetMeta[accountId];
      await saveVault(vault);
      return null;
    }
    vault.assetMeta[accountId] = clean;
    await saveVault(vault);
    return clean;
  });
}

/**
 * 定期存款到期一鍵結算（單一事務原子執行）：
 * 1) 把定期本金從定期帳戶轉回目標流動銀行戶口；
 * 2) 若有利息（> 0），記入一筆「定期存款利息」收入至目標銀行戶口；
 * 3) 清空定期到期日，避免重複提醒。
 */
export async function localSettleMaturedTimeDeposit(params: {
  timeDepositAccountId: string;
  targetBankAccountId: string;
  interestCents: number;
}): Promise<{ principalCents: number; interestCents: number }> {
  return runVaultTransaction(async () => {
    const vault = await loadVault();
    const td = vault.accounts.find(
      (a) => a.id === params.timeDepositAccountId && a.kind === 'asset',
    );
    const bank = vault.accounts.find(
      (a) => a.id === params.targetBankAccountId && a.kind === 'asset',
    );
    if (!td) throw new LocalEngineError('找不到指定的定期存款帳戶', 404);
    if (!bank) throw new LocalEngineError('找不到指定的收款銀行帳戶', 404);
    if (td.id === bank.id) throw new LocalEngineError('轉出與轉入帳戶不可相同', 400);

    const principalCents = Math.max(0, td.balanceCents);
    const interestCents = Math.max(0, Math.round(params.interestCents));
    const nowIso = new Date().toISOString();

    if (principalCents > 0) {
      insertManualIntoVault(
        vault,
        {
          txKind: 'transfer',
          merchantName: `定期到期本金轉回 (${td.name})`,
          amountCents: principalCents,
          accountId: td.id,
          counterAccountId: bank.id,
          occurredAt: nowIso,
          note: '定期存款到期自動結算',
        },
        { skipRecompute: true },
      );
    }

    if (interestCents > 0) {
      const revAcc = getSystemAccount(vault, 'revenue', SYSTEM_REVENUE_NAME);
      insertManualIntoVault(
        vault,
        {
          txKind: 'income',
          merchantName: `定期存款利息 (${td.name})`,
          amountCents: interestCents,
          accountId: bank.id,
          revenueAccountId: revAcc.id,
          occurredAt: nowIso,
          note: '定期存款到期利息入帳',
        },
        { skipRecompute: true },
      );
    }

    if (vault.assetMeta?.[td.id]) {
      vault.assetMeta[td.id] = {
        ...vault.assetMeta[td.id],
        startDate: null,
        maturityDate: null,
      };
    }

    recomputeAllAccountBalances(vault);
    await saveVault(vault);
    return { principalCents, interestCents };
  });
}

// --- v3.9: 信用卡免息分期付款管家 ---

export async function localListInstallmentPlans(): Promise<InstallmentPlanRecord[]> {
  const vault = await loadVault();
  return [...(vault.installmentPlans ?? [])].sort((a, b) => {
    if (a.isActive !== b.isActive) return a.isActive ? -1 : 1;
    return a.billingDay - b.billingDay;
  });
}

export async function localCreateInstallmentPlan(input: {
  title: string;
  totalAmountCents: number;
  totalInstallments: number;
  paidInstallments?: number;
  billingDay: number;
  accountId: string;
  expenseAccountId?: string | null;
  startDate?: string;
  note?: string | null;
}): Promise<InstallmentPlanRecord> {
  return runVaultTransaction(async () => {
    const vault = await loadVault();
    const title = input.title.trim();
    if (!title || title.length > 100) {
      throw new LocalEngineError('分期名稱必須為 1 至 100 字元', 400);
    }
    if (!Number.isFinite(input.totalAmountCents)) {
      throw new LocalEngineError('分期總金額必須大於 HK$0.00', 400);
    }
    const totalAmountCents = Math.round(input.totalAmountCents);
    if (!Number.isSafeInteger(totalAmountCents) || totalAmountCents <= 0) {
      throw new LocalEngineError('分期總金額必須大於 HK$0.00', 400);
    }
    if (!Number.isFinite(input.totalInstallments)) {
      throw new LocalEngineError('分期總期數須介乎 2 至 120 期', 400);
    }
    const totalInstallments = Math.trunc(input.totalInstallments);
    if (!Number.isInteger(totalInstallments) || totalInstallments < 2 || totalInstallments > 120) {
      throw new LocalEngineError('分期總期數須介乎 2 至 120 期', 400);
    }
    if (input.paidInstallments !== undefined && !Number.isFinite(input.paidInstallments)) {
      throw new LocalEngineError('已付期數必須為有效整數', 400);
    }
    const paidInstallments = Math.max(
      0,
      Math.min(totalInstallments, Math.trunc(input.paidInstallments ?? 0)),
    );
    if (!Number.isFinite(input.billingDay)) {
      throw new LocalEngineError('每月扣帳日須介乎 1 至 31 日', 400);
    }
    const billingDay = Math.trunc(input.billingDay);
    if (!Number.isInteger(billingDay) || billingDay < 1 || billingDay > 31) {
      throw new LocalEngineError('每月扣帳日須介乎 1 至 31 日', 400);
    }
    const acc = vault.accounts.find(
      (a) => a.id === input.accountId && (a.kind === 'liability' || a.kind === 'asset'),
    );
    if (!acc) {
      throw new LocalEngineError('找不到指定的信用卡／付款帳戶', 404);
    }
    const expenseAccountId =
      input.expenseAccountId &&
      vault.accounts.some((a) => a.id === input.expenseAccountId && a.kind === 'expense')
        ? input.expenseAccountId
        : null;

    const nowIso = new Date().toISOString();
    const hkToday = getHkDateParts().dateKey;
    const startDate =
      input.startDate && /^\d{4}-\d{2}-\d{2}$/.test(input.startDate) ? input.startDate : hkToday;

    const plan: InstallmentPlanRecord = {
      id: nextUuid(),
      title,
      totalAmountCents,
      totalInstallments,
      paidInstallments,
      billingDay,
      accountId: acc.id,
      expenseAccountId,
      startDate,
      lastPostedCycle: null,
      isActive: paidInstallments < totalInstallments,
      note: input.note?.trim() ? input.note.trim().slice(0, 240) : null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    if (!vault.installmentPlans) vault.installmentPlans = [];
    vault.installmentPlans.push(plan);
    await saveVault(vault);
    return plan;
  });
}

export async function localDeleteInstallmentPlan(planId: string): Promise<{ deleted: boolean }> {
  return runVaultTransaction(async () => {
    const vault = await loadVault();
    const before = (vault.installmentPlans ?? []).length;
    vault.installmentPlans = (vault.installmentPlans ?? []).filter((p) => p.id !== planId);
    if (vault.installmentPlans.length === before) {
      throw new LocalEngineError('找不到指定的分期計劃', 404);
    }
    await saveVault(vault);
    return { deleted: true };
  });
}

/**
 * 一鍵扣減一期分期入帳（單一事務原子執行）：
 * 建立該期精確金額的支出分錄、推進已付期數，並於最後一期自動標記已供完。
 */
export async function localPostNextInstallment(planId: string): Promise<{
  plan: InstallmentPlanRecord;
  entry: JournalEntryDto;
  installmentNumber: number;
  amountCents: number;
}> {
  return runVaultTransaction(async () => {
    const vault = await loadVault();
    const plan = (vault.installmentPlans ?? []).find((p) => p.id === planId);
    if (!plan) throw new LocalEngineError('找不到指定的分期計劃', 404);
    if (plan.paidInstallments >= plan.totalInstallments) {
      throw new LocalEngineError('此分期計劃已全數供完', 400);
    }

    const acc = vault.accounts.find((a) => a.id === plan.accountId && a.isActive);
    if (!acc) {
      throw new LocalEngineError('綁定的信用卡／付款帳戶已不存在或已封存', 400);
    }

    const nextNumber = plan.paidInstallments + 1;
    const amountCents = getInstallmentAmountCents(
      plan.totalAmountCents,
      plan.totalInstallments,
      nextNumber,
    );
    const uncat = vault.accounts.find((a) => a.kind === 'expense' && a.name === SYSTEM_UNCAT_NAME);
    const expenseAccountId =
      plan.expenseAccountId &&
      vault.accounts.some((a) => a.id === plan.expenseAccountId && a.kind === 'expense')
        ? plan.expenseAccountId
        : (uncat?.id ?? vault.accounts.find((a) => a.kind === 'expense')?.id);

    const now = new Date();
    const cycleKey = getHkBillingCycle(vault.budgetSettings.paydayOfMonth, now).cycleKey;
    const entry = insertManualIntoVault(
      vault,
      {
        txKind: 'expense',
        merchantName: `${plan.title} (第 ${nextNumber}/${plan.totalInstallments} 期)`,
        amountCents,
        accountId: acc.id,
        expenseAccountId,
        occurredAt: now.toISOString(),
        isRecurring: true,
        excludeFromBudget: false,
        note: plan.note ?? `分期付款自動扣帳 (${nextNumber}/${plan.totalInstallments})`,
      },
      { skipRecompute: true },
    );

    plan.paidInstallments = nextNumber;
    plan.lastPostedCycle = cycleKey;
    plan.isActive = nextNumber < plan.totalInstallments;
    plan.updatedAt = now.toISOString();

    recomputeAllAccountBalances(vault);
    await saveVault(vault);
    return { plan: { ...plan }, entry, installmentNumber: nextNumber, amountCents };
  });
}

// --- R3: 本機持續學習記憶操作（全數經 runVaultTransaction 序列化） ---

export async function localGetLearningMemory(): Promise<LocalLearningMemoryDto> {
  const vault = await loadVault();
  return vault.learningMemory
    ? normalizeLearningMemory(vault.learningMemory)
    : createEmptyLearningMemory();
}

export async function localRecordLearningFeedback(
  input: LearningFeedbackInput,
): Promise<LocalLearningMemoryDto> {
  const parsed = learningFeedbackInputSchema.safeParse(input);
  if (!parsed.success) {
    throw new LocalEngineError(parsed.error.issues[0]?.message ?? '學習回饋資料格式無效', 400);
  }
  return runVaultTransaction(async () => {
    const vault = await loadVault();
    const next = recordLearningFeedbackInMemory(
      vault.learningMemory,
      parsed.data,
      vault.accounts,
    );
    vault.learningMemory = next;
    await saveVault(vault);
    return next;
  });
}

export async function localToggleLearningRule(
  ruleId: string,
  isActive?: boolean,
): Promise<LocalLearningMemoryDto> {
  return runVaultTransaction(async () => {
    const vault = await loadVault();
    const next = toggleLearningRuleActive(vault.learningMemory, ruleId, isActive);
    vault.learningMemory = next;
    await saveVault(vault);
    return next;
  });
}

export async function localDeleteLearningRule(
  ruleId: string,
): Promise<LocalLearningMemoryDto> {
  return runVaultTransaction(async () => {
    const vault = await loadVault();
    const next = deleteLearningRule(vault.learningMemory, ruleId);
    vault.learningMemory = next;
    await saveVault(vault);
    return next;
  });
}

export async function localResetLearningMemory(): Promise<LocalLearningMemoryDto> {
  return runVaultTransaction(async () => {
    const vault = await loadVault();
    const next = resetLearningMemory();
    vault.learningMemory = next;
    await saveVault(vault);
    return next;
  });
}
