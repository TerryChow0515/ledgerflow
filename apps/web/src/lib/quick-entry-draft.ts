import {
  convertForeignCentsToHkdCents,
  fromHkDateTimeLocalValue,
  getHkDateKey,
  isNonLiquidAssetSubType,
  normalizeTags,
  parseHkdStringToCents,
  type AaReceivableInlineInput,
  type AccountDto,
  type ManualTransactionInput,
} from '@ledgerflow/shared';
import { evaluateCalculatorExpression } from './calculator';
import { displayHkd } from './privacy';

export type QuickEntryTabKind = 'expense' | 'transfer' | 'refund' | 'income';
export type QuickEntryDatePreset = 'today' | 'yesterday' | 'custom';

export interface QuickEntrySplitRowInput {
  id: string;
  expenseAccountId: string;
  amountStr: string;
  note: string;
}

export interface QuickEntryAaRowInput {
  id: string;
  counterpartyName: string;
  amountStr: string;
  note: string;
}

export interface QuickEntryDraftInput {
  txKind: QuickEntryTabKind;
  expr: string;
  merchantName: string;
  note: string;
  accountId: string;
  counterAccountId: string;
  expenseAccountId: string;
  revenueAccountId: string;
  includeInBudget: boolean;
  datePreset: QuickEntryDatePreset;
  customDateTimeLocal: string;
  currency: string;
  isForeign: boolean;
  parsedFxRate: number;
  receiptKey: string | null;
  splitMode: boolean;
  splitRows: QuickEntrySplitRowInput[];
  parsedSplitAmounts: number[];
  hasInvalidSplitRow: boolean;
  splitSumCents: number;
  tags: string[];
  aaDraftRows: QuickEntryAaRowInput[];
  visibleExpenseAccounts: AccountDto[];
  revenueAccounts: AccountDto[];
  assetAccounts?: AccountDto[];
  hideAmounts: boolean;
  bypassGuard: boolean;
  clientDedupeKey: string;
  nowMs?: number;
}

export interface QuickEntrySubmissionGuard {
  amountCents: number;
  dateKey: string;
  isLarge: boolean;
  isFuture: boolean;
}

export type QuickEntrySubmissionResult =
  | { ok: false; error: string }
  | { ok: true; needsGuardConfirm: true; guard: QuickEntrySubmissionGuard }
  | {
      ok: true;
      needsGuardConfirm: false;
      payload: ManualTransactionInput;
      amountCents: number;
      finalMerchant: string;
      useSplits: boolean;
      isBackfillDate: boolean;
      frozenOccurredAt: string;
    };

/**
 * 純函式深模組：集中處理快速記帳提交前的所有驗證（日期、金額、外幣、拆帳、AA 待收款、大額／未來日守門）
 * 與複式記帳 payload 組裝，讓 UI 元件與單元測試共用同一接縫。
 */
export function prepareQuickEntrySubmission(
  input: QuickEntryDraftInput,
): QuickEntrySubmissionResult {
  const nowMs = input.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();

  let occurredAtIso: string | undefined;
  if (input.datePreset === 'yesterday') {
    occurredAtIso = new Date(nowMs - 24 * 60 * 60 * 1000).toISOString();
  } else if (input.datePreset === 'custom') {
    try {
      occurredAtIso = fromHkDateTimeLocalValue(input.customDateTimeLocal);
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : '請選擇有效的香港日期時間',
      };
    }
  }

  let amountCents: number;
  let originalAmountCents: number | undefined;
  let finalFxRate: number | undefined;
  let splitsPayload:
    | Array<{ expenseAccountId: string; amountCents: number; note?: string | null }>
    | undefined;

  const useSplits =
    !input.isForeign &&
    input.splitMode &&
    (input.txKind === 'expense' || input.txKind === 'refund');

  if (useSplits) {
    if (input.splitRows.length < 2) {
      return { ok: false, error: '拆帳至少需要 2 個分類分項' };
    }
    if (input.hasInvalidSplitRow) {
      return { ok: false, error: '請確認所有拆帳分項均輸入有效的港幣金額' };
    }
    const resolvedSplits: Array<{
      expenseAccountId: string;
      amountCents: number;
      note?: string | null;
    }> = [];
    for (let i = 0; i < input.splitRows.length; i += 1) {
      const row = input.splitRows[i]!;
      const amt = input.parsedSplitAmounts[i] ?? 0;
      if (!row.expenseAccountId) {
        return { ok: false, error: `第 ${i + 1} 項尚未選擇分類` };
      }
      if (amt <= 0) {
        return { ok: false, error: `第 ${i + 1} 項拆帳金額必須大於 HK$0.00` };
      }
      resolvedSplits.push({
        expenseAccountId: row.expenseAccountId,
        amountCents: amt,
        note: row.note.trim() ? row.note.trim() : null,
      });
    }

    const computed = evaluateCalculatorExpression(input.expr);
    if (computed !== null && computed > 0) {
      try {
        amountCents = parseHkdStringToCents(computed);
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : '金額格式無效' };
      }
      if (input.splitSumCents !== amountCents) {
        return {
          ok: false,
          error: `拆帳總和 (${displayHkd(input.splitSumCents, input.hideAmounts)}) 與交易總額 (${displayHkd(amountCents, input.hideAmounts)}) 不符，可按「自動補齊餘額」`,
        };
      }
    } else {
      amountCents = input.splitSumCents;
    }
    splitsPayload = resolvedSplits;
  } else {
    const computed = evaluateCalculatorExpression(input.expr);
    if (computed === null || computed <= 0) {
      return { ok: false, error: '請輸入大於 0 的有效金額' };
    }
    try {
      const rawCents = parseHkdStringToCents(computed);
      if (rawCents <= 0) throw new Error('金額必須大於 0');
      if (input.isForeign) {
        if (!Number.isFinite(input.parsedFxRate) || input.parsedFxRate <= 0) {
          throw new Error('請輸入有效的外幣匯率');
        }
        originalAmountCents = rawCents;
        finalFxRate = input.parsedFxRate;
        amountCents = convertForeignCentsToHkdCents(rawCents, input.parsedFxRate);
      } else {
        amountCents = rawCents;
      }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : '金額格式無效' };
    }
  }

  const selectedCategory = input.visibleExpenseAccounts.find(
    (a) => a.id === input.expenseAccountId,
  );
  const defaultLabel =
    input.txKind === 'transfer'
      ? '內部轉帳 / 還卡數'
      : useSplits
        ? input.txKind === 'refund'
          ? '多分類 AA 退款'
          : '多分類拆帳消費'
        : input.txKind === 'refund'
          ? `${selectedCategory?.name ?? ''} AA 夾錢`.trim()
          : input.txKind === 'income'
            ? '薪金 / 收入'
            : selectedCategory?.name ?? '一般消費';

  const finalMerchant = input.merchantName.trim() || defaultLabel;

  let resolvedAccountId = input.accountId;
  if (input.txKind === 'income' && input.assetAccounts !== undefined) {
    if (input.assetAccounts.length === 0) {
      return {
        ok: false,
        error: '目前沒有可用的資產帳戶，請先建立銀行或現金戶口再記錄收入',
      };
    }
    if (!resolvedAccountId || !input.assetAccounts.some((a) => a.id === resolvedAccountId)) {
      resolvedAccountId =
        input.assetAccounts.find((a) => !isNonLiquidAssetSubType(a.subType))?.id ??
        input.assetAccounts[0]!.id;
    }
  }

  if (!resolvedAccountId) {
    return { ok: false, error: '請選擇付款／入帳帳戶' };
  }

  if (input.txKind === 'transfer') {
    if (!input.counterAccountId) {
      return { ok: false, error: '轉帳或還卡數必須指定轉入帳戶' };
    }
    if (input.counterAccountId === resolvedAccountId) {
      return { ok: false, error: '轉出與轉入帳戶不可相同' };
    }
  }

  if (
    !useSplits &&
    (input.txKind === 'expense' || input.txKind === 'refund') &&
    !input.expenseAccountId
  ) {
    return { ok: false, error: '請選擇支出分類' };
  }

  let aaReceivablesPayload: AaReceivableInlineInput[] | undefined;
  if (input.txKind === 'expense' && input.aaDraftRows.length > 0) {
    const activeAaRows = input.aaDraftRows.filter(
      (r) =>
        r.counterpartyName.trim() !== '' ||
        r.amountStr.trim() !== '' ||
        r.note.trim() !== '',
    );
    if (activeAaRows.length > 0) {
      if (activeAaRows.length > 20) {
        return { ok: false, error: '單筆交易最多建立 20 筆 AA 待收款' };
      }
      const parsedAa: AaReceivableInlineInput[] = [];
      let aaSum = 0;
      for (let i = 0; i < activeAaRows.length; i += 1) {
        const row = activeAaRows[i]!;
        const name = row.counterpartyName.trim();
        if (!name) {
          return { ok: false, error: `請輸入第 ${i + 1} 位 AA 對象名稱` };
        }
        if (name.length > 60) {
          return { ok: false, error: `第 ${i + 1} 位 AA 對象名稱最多 60 字元` };
        }
        let aaCents: number;
        try {
          aaCents = parseHkdStringToCents(row.amountStr);
          if (aaCents <= 0) throw new Error('金額必須大於 HK$0.00');
        } catch (err) {
          return {
            ok: false,
            error: `第 ${i + 1} 筆 AA 待收金額無效：${err instanceof Error ? err.message : '格式錯誤'}`,
          };
        }
        aaSum += aaCents;
        parsedAa.push({
          counterpartyName: name,
          amountCents: aaCents,
          note: row.note.trim() ? row.note.trim() : null,
        });
      }
      if (aaSum > amountCents) {
        return { ok: false, error: 'AA 待收款總金額不可超過交易總金額' };
      }
      aaReceivablesPayload = parsedAa;
    }
  }

  const frozenOccurredAt = occurredAtIso ?? nowIso;
  const entryHkDateKey = getHkDateKey(frozenOccurredAt);
  const todayHkDateKey = getHkDateKey(nowIso);
  const isLarge = amountCents >= 10_000_000;
  const isFuture = entryHkDateKey > todayHkDateKey;

  if (!input.bypassGuard && (isLarge || isFuture)) {
    return {
      ok: true,
      needsGuardConfirm: true,
      guard: {
        amountCents,
        dateKey: entryHkDateKey,
        isLarge,
        isFuture,
      },
    };
  }

  const normalizedTags = normalizeTags(input.tags);
  const isBackfillDate =
    input.datePreset === 'yesterday' ||
    (input.datePreset === 'custom' && entryHkDateKey < todayHkDateKey);

  const payload: ManualTransactionInput = {
    txKind: input.txKind,
    merchantName: finalMerchant,
    amountCents,
    originalCurrency: input.currency,
    originalAmountCents: input.isForeign ? originalAmountCents : undefined,
    fxRate: input.isForeign ? finalFxRate : undefined,
    receiptKey: input.receiptKey ?? undefined,
    accountId: resolvedAccountId,
    counterAccountId: input.txKind === 'transfer' ? input.counterAccountId : undefined,
    expenseAccountId:
      !useSplits && (input.txKind === 'expense' || input.txKind === 'refund')
        ? input.expenseAccountId
        : undefined,
    revenueAccountId:
      input.txKind === 'income'
        ? input.revenueAccounts.length > 0
          ? input.revenueAccounts.some((r) => r.id === input.revenueAccountId)
            ? input.revenueAccountId
            : input.revenueAccounts[0]!.id
          : input.revenueAccountId || undefined
        : undefined,
    note: input.note.trim() ? input.note.trim() : null,
    isRecurring: false,
    excludeFromBudget:
      input.txKind === 'expense' || input.txKind === 'refund'
        ? !input.includeInBudget
        : false,
    occurredAt: frozenOccurredAt,
    clientDedupeKey: input.clientDedupeKey,
    tags: normalizedTags.length > 0 ? normalizedTags : undefined,
    aaReceivables: aaReceivablesPayload,
    splits: splitsPayload,
  };

  return {
    ok: true,
    needsGuardConfirm: false,
    payload,
    amountCents,
    finalMerchant,
    useSplits,
    isBackfillDate,
    frozenOccurredAt,
  };
}
