import {
  getHkDateParts,
  type AiTransactionDraftItemDto,
  type JournalEntryDto,
} from '@ledgerflow/shared';
import { parseHkBankSmsMessage } from './hk-bank-sms';
import {
  SYSTEM_UNCAT_NAME,
  toEpochMs,
  type LedgerVaultData,
} from './local-engine/vault-store';
import { resolveShortcutAutoEntryUrl } from './shortcut-auto-entry';
import { parseCantoneseVoiceBatch } from './voice';

export type QuickPasteParseResult =
  | {
      kind: 'draft';
      source: 'shortcut_url' | 'hk_sms' | 'cantonese_text';
      draft: AiTransactionDraftItemDto;
    }
  | {
      kind: 'otp_blocked';
      message: string;
    }
  | {
      kind: 'empty_or_unrecognized';
      message: string;
    };

export interface RecentMerchantShortcut {
  merchantName: string;
  count: number;
  lastTxKind: 'expense' | 'income' | 'refund' | 'transfer';
  lastAccountId: string | null;
  lastExpenseAccountId: string | null;
  lastOccurredAt: string;
}

const IGNORED_GENERIC_MERCHANTS = new Set(['快速支出', '未命名', '消費', '支出', '收入', '轉帳']);

const DEFAULT_HK_BUDGET_WEIGHTS: Record<string, number> = {
  餐飲: 42,
  交通: 13,
  日常雜費: 17,
  娛樂購物: 16,
  固定訂閱: 6,
  醫療保健: 6,
};

function extractShortcutQueryString(rawText: string): string | null {
  const urlMatch = /(?:https?:\/\/[^\s"'<>]+|ledgerflow:\/\/[^\s"'<>]+|\?[^\s"'<>]+)/gi;
  const candidates = rawText.match(urlMatch) ?? [];
  for (const cand of candidates) {
    const qIdx = cand.indexOf('?');
    if (qIdx < 0) continue;
    const rawQuery = cand.slice(qIdx + 1).replace(/[).,;!?。，；！？]+$/, '');
    if (/(?:^|&)auto=1(?:&|$)|(?:^|&)action=auto-entry(?:&|$)/i.test(rawQuery)) {
      return rawQuery;
    }
  }
  const bare = rawText.trim().replace(/^\?/, '');
  if (/(?:^|&)auto=1(?:&|$)|(?:^|&)action=auto-entry(?:&|$)/i.test(bare)) {
    return bare;
  }
  return null;
}

/**
 * 解析剪貼簿貼上的 Siri AI / Apple Intelligence 捷徑網址、香港銀行/電子錢包短訊或粵語消費句。
 * 捷徑網址一律強制加上 review=1 並移除 token，絕不靜默自動入帳。
 */
export async function parsePastedQuickEntryText(
  rawText: string,
  vault: LedgerVaultData,
): Promise<QuickPasteParseResult> {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return {
      kind: 'empty_or_unrecognized',
      message: '剪貼簿目前沒有可解析的記帳內容',
    };
  }

  // 1. 優先解析捷徑 URL（支援 ledgerflow://、https:// 及裸 ?auto=1&...）
  const shortcutQuery = extractShortcutQueryString(trimmed);
  if (shortcutQuery) {
    const params = new URLSearchParams(shortcutQuery);
    params.delete('token');
    params.set('review', '1');
    const resolved = await resolveShortcutAutoEntryUrl(`?${params.toString()}`);
    if (resolved?.mode === 'needs_confirmation') {
      return {
        kind: 'draft',
        source: 'shortcut_url',
        draft: resolved.draft,
      };
    }
  }

  // 2. 本機解析香港銀行／電子錢包 SMS（嚴格攔截 OTP）
  const smsRes = parseHkBankSmsMessage(trimmed, vault);
  if (smsRes.status === 'otp') {
    return {
      kind: 'otp_blocked',
      message: '已攔截驗證碼（OTP），不會記入帳本',
    };
  }
  if (smsRes.status === 'ok') {
    const tx = smsRes.transaction;
    const defaultAsset =
      vault.accounts.find((a) => a.kind === 'asset' && a.isActive) ??
      vault.accounts.find((a) => a.kind === 'liability' && a.isActive);
    const accountId = tx.suggestedAccountId ?? defaultAsset?.id ?? '';
    const counterAcc = tx.suggestedCounterAccountId
      ? vault.accounts.find((a) => a.id === tx.suggestedCounterAccountId) ?? null
      : null;
    if (accountId) {
      return {
        kind: 'draft',
        source: 'hk_sms',
        draft: {
          txKind: tx.txKind,
          merchantName: tx.merchantName,
          amountCents: tx.amountCents,
          originalCurrency: tx.originalCurrency,
          originalAmountCents: tx.originalAmountCents,
          fxRate: tx.fxRate,
          accountId,
          accountName: tx.suggestedAccountName ?? defaultAsset?.name ?? '銀行戶口',
          counterAccountId: tx.suggestedCounterAccountId ?? null,
          counterAccountName: counterAcc?.name ?? null,
          expenseAccountId: tx.expenseAccountId ?? null,
          expenseAccountName: tx.expenseAccountName ?? null,
          revenueAccountId: tx.revenueAccountId ?? null,
          excludeFromBudget: false,
          occurredAt: tx.occurredAt,
          note: '剪貼簿短訊草稿',
        },
      };
    }
  }

  // 3. 嘗試離線粵語自然語言解析
  const voiceItems = parseCantoneseVoiceBatch(trimmed);
  const first = voiceItems.find((v) => v.amountCents > 0);
  if (first) {
    const activePayment = vault.accounts.filter(
      (a) => (a.kind === 'asset' || a.kind === 'liability') && a.isActive,
    );
    const activeAssets = activePayment.filter((a) => a.kind === 'asset');
    const activeExpenses = vault.accounts.filter((a) => a.kind === 'expense' && a.isActive);
    const activeRevenues = vault.accounts.filter((a) => a.kind === 'revenue' && a.isActive);
    const lower = trimmed.toLowerCase();
    const matchedPayment =
      activePayment.find((a) => lower.includes(a.name.toLowerCase())) ??
      activeAssets[0] ??
      activePayment[0];
    const uncat = activeExpenses.find((a) => a.name === SYSTEM_UNCAT_NAME) ?? activeExpenses[0];
    const matchedExp = first.suggestedCategoryHint
      ? (activeExpenses.find(
          (a) =>
            a.name.includes(first.suggestedCategoryHint!) ||
            first.suggestedCategoryHint!.includes(a.name),
        ) ?? uncat)
      : uncat;
    const isIncome = first.txKind === 'income';
    const targetAccount = isIncome
      ? (activeAssets.find((a) => lower.includes(a.name.toLowerCase())) ?? activeAssets[0])
      : matchedPayment;
    if (targetAccount) {
      const hk = getHkDateParts();
      return {
        kind: 'draft',
        source: 'cantonese_text',
        draft: {
          txKind: first.txKind,
          merchantName: first.merchantName,
          amountCents: first.amountCents,
          originalCurrency: 'HKD',
          originalAmountCents: first.amountCents,
          fxRate: 1,
          accountId: targetAccount.id,
          accountName: targetAccount.name,
          counterAccountId: null,
          counterAccountName: null,
          expenseAccountId: isIncome ? null : (matchedExp?.id ?? null),
          expenseAccountName: isIncome ? null : (matchedExp?.name ?? null),
          revenueAccountId: isIncome ? (activeRevenues[0]?.id ?? null) : null,
          excludeFromBudget: false,
          occurredAt: `${hk.dateKey}T12:00:00+08:00`,
          note: '剪貼簿口語草稿',
        },
      };
    }
  }

  return {
    kind: 'empty_or_unrecognized',
    message: '未能識別捷徑網址、銀行短訊或消費金額，請確認貼上內容',
  };
}

/**
 * 嚴格從用戶真實近 45 日支出紀錄統計高頻商戶捷徑（絕不含假資料／預設名單）。
 */
export function extractRecentFrequentMerchants(
  entries: JournalEntryDto[],
  options?: { lookbackDays?: number; limit?: number; now?: Date },
): RecentMerchantShortcut[] {
  const lookbackDays = options?.lookbackDays ?? 45;
  const limit = options?.limit ?? 6;
  const nowMs = (options?.now ?? new Date()).getTime();
  const cutoffMs = nowMs - lookbackDays * 86_400_000;

  const grouped = new Map<string, RecentMerchantShortcut>();
  const sortedDesc = entries
    .filter((e) => e.txKind === 'expense')
    .slice()
    .sort((a, b) => toEpochMs(b.occurredAt) - toEpochMs(a.occurredAt));

  for (const e of sortedDesc) {
    const t = toEpochMs(e.occurredAt);
    if (t < cutoffMs || t > nowMs + 86_400_000) continue;
    const display = e.merchantName.trim();
    if (!display || IGNORED_GENERIC_MERCHANTS.has(display)) continue;
    const key = display.toLowerCase();
    const existing = grouped.get(key);
    if (existing) {
      existing.count += 1;
      continue;
    }
    const payLine = e.lines.find((l) => l.accountKind === 'asset' || l.accountKind === 'liability');
    const expLine = e.lines.find((l) => l.accountKind === 'expense');
    grouped.set(key, {
      merchantName: display,
      count: 1,
      lastTxKind: 'expense',
      lastAccountId: payLine?.accountId ?? null,
      lastExpenseAccountId: expLine?.accountId ?? null,
      lastOccurredAt: e.occurredAt,
    });
  }

  return Array.from(grouped.values())
    .sort((a, b) => {
      if (b.count !== a.count) return b.count - a.count;
      return toEpochMs(b.lastOccurredAt) - toEpochMs(a.lastOccurredAt);
    })
    .slice(0, limit);
}

/**
 * 將「每月生活總預算」按比例精準分配至各分類信封（整數港仙零誤差）。
 */
export function distributeMonthlyBudgetAcrossEnvelopes(
  totalCents: number,
  envelopes: Array<{
    expenseAccountId: string;
    expenseAccountName: string;
    allocatedCents: number;
  }>,
): Record<string, number> {
  const result: Record<string, number> = {};
  if (envelopes.length === 0) return result;
  const safeTotal = Math.max(0, Math.round(totalCents));
  if (safeTotal === 0) {
    for (const env of envelopes) {
      result[env.expenseAccountId] = 0;
    }
    return result;
  }

  const currentSum = envelopes.reduce((s, e) => s + Math.max(0, e.allocatedCents), 0);
  const weights =
    currentSum > 0
      ? envelopes.map((e) => Math.max(0, e.allocatedCents))
      : envelopes.map((e) => DEFAULT_HK_BUDGET_WEIGHTS[e.expenseAccountName] ?? 5);
  const weightSum = weights.reduce((s, w) => s + w, 0) || envelopes.length;
  const stepUnit = safeTotal >= 100_000 ? 10_000 : 100;

  let running = 0;
  let largestIdx = 0;
  let largestWeight = -1;
  envelopes.forEach((env, idx) => {
    const w = weights[idx] ?? 1;
    if (w > largestWeight) {
      largestWeight = w;
      largestIdx = idx;
    }
    const raw = (safeTotal * w) / weightSum;
    const rounded = Math.max(0, Math.floor(raw / stepUnit) * stepUnit);
    result[env.expenseAccountId] = rounded;
    running += rounded;
  });

  const remainder = safeTotal - running;
  const anchorId = envelopes[largestIdx]!.expenseAccountId;
  result[anchorId] = (result[anchorId] ?? 0) + remainder;
  return result;
}
