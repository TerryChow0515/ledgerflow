import {
  formatHkd,
  isNonLiquidAssetSubType,
  normalizeMerchantName,
  parseHkdStringToCents,
  type AiTransactionDraftItemDto,
} from '@ledgerflow/shared';
import { parseHkBankSmsMessage } from './hk-bank-sms';
import { localCreateManualTransaction } from './local-engine/vault-core';
import { loadVault, SYSTEM_UNCAT_NAME } from './local-engine/vault-store';
import { parseCantoneseVoiceBatch } from './voice';

const SHORTCUT_TOKEN_KEY = 'ledgerflow-shortcut-token-v3';

export interface ShortcutAutoEntryResult {
  merchantName: string;
  amountCents: number;
  accountName: string;
  categoryName: string | null;
  txKind: 'expense' | 'income' | 'refund' | 'transfer';
  summaryText: string;
}

export type ShortcutUrlResolution =
  | { mode: 'committed'; result: ShortcutAutoEntryResult }
  | { mode: 'needs_confirmation'; draft: AiTransactionDraftItemDto };

function generateRandomToken(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(12);
    crypto.getRandomValues(bytes);
    return Array.from(bytes)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  throw new Error('此環境不支援安全隨機數，無法產生捷徑權杖');
}

/**
 * SEC-01: 取得或產生本機專屬的 iOS 捷徑安全權杖（防止未授權第三方網頁透過 ?auto=1 注入交易）。
 */
export function getOrCreateShortcutToken(): string {
  if (typeof window === 'undefined') {
    throw new Error('此環境不支援瀏覽器儲存，無法產生捷徑權杖');
  }
  try {
    const existing = window.localStorage.getItem(SHORTCUT_TOKEN_KEY)?.trim();
    if (existing && /^[A-Za-z0-9_-]{12,64}$/.test(existing)) {
      return existing;
    }
    const created = generateRandomToken();
    window.localStorage.setItem(SHORTCUT_TOKEN_KEY, created);
    return created;
  } catch {
    return generateRandomToken();
  }
}

export function regenerateShortcutToken(): string {
  const created = generateRandomToken();
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(SHORTCUT_TOKEN_KEY, created);
    } catch {
      // ignore
    }
  }
  return created;
}

export function isShortcutTokenValid(candidate: string | null | undefined): boolean {
  const clean = (candidate ?? '').trim();
  if (!clean) return false;
  if (typeof window === 'undefined') return false;
  try {
    const expected = window.localStorage.getItem(SHORTCUT_TOKEN_KEY)?.trim();
    if (!expected || clean.length !== expected.length) return false;
    // 常數時間比對
    let diff = 0;
    for (let i = 0; i < expected.length; i++) {
      diff |= expected.charCodeAt(i) ^ clean.charCodeAt(i);
    }
    return diff === 0;
  } catch {
    return false;
  }
}

async function resolveShortcutDraft(search: string): Promise<{
  txKind: 'expense' | 'income' | 'refund' | 'transfer';
  merchantName: string;
  amountCents: number;
  originalCurrency: string;
  originalAmountCents: number;
  fxRate: number;
  occurredAt: string;
  accountId: string;
  accountName: string;
  counterAccountId: string | null;
  counterAccountName: string | null;
  expenseAccountId: string | null;
  expenseAccountName: string | null;
  revenueAccountId: string | null;
  note: string;
  clientDedupeKey: string;
  tokenProvided: string;
} | null> {
  const params = new URLSearchParams(search);
  const isAuto = params.get('auto') === '1' || params.get('action') === 'auto-entry';
  if (!isAuto) return null;

  const rawAmount = (params.get('amount') ?? '').trim();
  const rawSms = (params.get('sms') ?? params.get('text') ?? params.get('msg') ?? '').trim();
  const rawMerchant = (params.get('merchant') ?? params.get('merchantName') ?? '').trim();
  const rawCard = (params.get('card') ?? params.get('account') ?? params.get('accountName') ?? '').trim();
  const rawCategory = (params.get('category') ?? params.get('cat') ?? '').trim();
  const rawPreset = (params.get('preset') ?? params.get('template') ?? '').trim();
  const rawKind = (params.get('kind') ?? params.get('txKind') ?? 'expense').toLowerCase();
  const rawNote = (params.get('note') ?? 'iOS 捷徑自動入帳').trim();
  const rawDedupe = (params.get('dedupe') ?? '').trim();
  const tokenProvided = (params.get('token') ?? '').trim();

  const vault = await loadVault();

  // v8.8: 支援透過 &sms=<銀行或錢包短訊原文> 自動本機解析（嚴格攔截 OTP，絕不保存未去敏原文）
  if (rawSms && !rawAmount) {
    const smsRes = parseHkBankSmsMessage(rawSms, vault);
    if (smsRes.status !== 'ok') return null;
    const tx = smsRes.transaction;
    if (!tx.suggestedAccountId) return null;
    const counterAcc = tx.suggestedCounterAccountId
      ? vault.accounts.find((a) => a.id === tx.suggestedCounterAccountId) ?? null
      : null;

    const minuteBucket = new Date().toISOString().slice(0, 16).replace(/[^0-9]/g, '');
    const rawHashSrc = `sms|${minuteBucket}|${normalizeMerchantName(tx.merchantName)}|${tx.amountCents}|${tx.suggestedAccountId}`;
    let hash = 2166136261;
    for (let i = 0; i < rawHashSrc.length; i++) {
      hash ^= rawHashSrc.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    const safeCustomDedupe = rawDedupe.replace(/[^A-Za-z0-9:_-]/g, '').slice(0, 64);
    const clientDedupeKey =
      safeCustomDedupe.length >= 8
        ? safeCustomDedupe
        : `sms_${minuteBucket}_${(hash >>> 0).toString(16)}`;

    return {
      txKind: tx.txKind,
      merchantName: tx.merchantName,
      amountCents: tx.amountCents,
      originalCurrency: tx.originalCurrency,
      originalAmountCents: tx.originalAmountCents,
      fxRate: tx.fxRate,
      occurredAt: tx.occurredAt,
      accountId: tx.suggestedAccountId,
      accountName: tx.suggestedAccountName ?? '銀行戶口',
      counterAccountId: counterAcc?.id ?? null,
      counterAccountName: counterAcc?.name ?? null,
      expenseAccountId: tx.expenseAccountId,
      expenseAccountName: tx.expenseAccountName,
      revenueAccountId: tx.revenueAccountId,
      note: 'iOS 訊息捷徑自動入帳',
      clientDedupeKey,
      tokenProvided,
    };
  }

  // v3.7: 支援透過 &preset=<範本ID或標題> 直接載入常用記帳範本
  const matchedPreset = rawPreset
    ? vault.quickTemplates.find(
        (t) =>
          t.id === rawPreset ||
          t.title.toLowerCase() === rawPreset.toLowerCase() ||
          t.merchantName.toLowerCase() === rawPreset.toLowerCase(),
      ) ?? null
    : null;

  let amountCents: number;
  if (rawAmount) {
    try {
      amountCents = parseHkdStringToCents(rawAmount);
    } catch {
      return null;
    }
  } else if (matchedPreset?.amountCents && matchedPreset.amountCents > 0) {
    amountCents = matchedPreset.amountCents;
  } else {
    return null;
  }
  if (amountCents <= 0) return null;

  const merchantName = (rawMerchant || matchedPreset?.merchantName || 'Apple Pay 消費')
    .trim()
    .slice(0, 120);
  const txKind: 'expense' | 'income' =
    rawKind === 'income' || (!params.get('kind') && !params.get('txKind') && matchedPreset?.txKind === 'income')
      ? 'income'
      : 'expense';

  const paymentAccounts = vault.accounts.filter(
    (a) => (a.kind === 'asset' || a.kind === 'liability') && a.isActive,
  );
  if (paymentAccounts.length === 0) return null;

  // 1. 匹配付款卡片／帳戶（無指定時優先套用範本帳戶，其次流動資產帳戶，避免誤落入定期／強積金）
  const cardLower = rawCard.toLowerCase();
  const presetAccount = matchedPreset?.accountId
    ? paymentAccounts.find((a) => a.id === matchedPreset.accountId) ?? null
    : null;
  const liquidDefault =
    presetAccount ??
    paymentAccounts.find((a) => a.kind === 'asset' && !isNonLiquidAssetSubType(a.subType)) ??
    paymentAccounts.find((a) => a.kind === 'liability') ??
    paymentAccounts[0]!;
  const matchedAccount =
    (cardLower
      ? paymentAccounts.find(
          (a) =>
            a.name.toLowerCase() === cardLower ||
            a.name.toLowerCase().includes(cardLower) ||
            cardLower.includes(a.name.toLowerCase()),
        )
      : null) ?? liquidDefault;

  // 若為收入但配對到負債帳戶，回退至流動資產帳戶
  const finalAccount =
    txKind === 'income' && matchedAccount.kind !== 'asset'
      ? (paymentAccounts.find((a) => a.kind === 'asset' && !isNonLiquidAssetSubType(a.subType)) ??
        paymentAccounts.find((a) => a.kind === 'asset') ??
        matchedAccount)
      : matchedAccount;

  // 2. 匹配分類：優先用戶自訂商戶規則，其次粵語關鍵字提示，最後「待分類」
  let matchedExpense =
    vault.accounts.find((a) => a.kind === 'expense' && a.name === SYSTEM_UNCAT_NAME) ??
    vault.accounts.find((a) => a.kind === 'expense' && a.isActive) ??
    null;

  if (txKind === 'expense') {
    const catLower = rawCategory.toLowerCase();
    const explicitCategory = catLower
      ? vault.accounts.find(
          (a) =>
            a.kind === 'expense' &&
            a.isActive &&
            (a.name.toLowerCase() === catLower || a.name.toLowerCase().includes(catLower)),
        )
      : matchedPreset?.expenseAccountId
        ? vault.accounts.find((a) => a.id === matchedPreset.expenseAccountId && a.isActive)
        : null;

    if (explicitCategory) {
      matchedExpense = explicitCategory;
    } else {
      const normMerchant = normalizeMerchantName(merchantName);
      const rule = vault.merchantRules
        .filter((r) => r.isActive)
        .slice()
        .sort((a, b) => a.priority - b.priority)
        .find((r) => {
          const kw = normalizeMerchantName(r.keyword);
          return kw.length > 0 && normMerchant.includes(kw);
        });

      if (rule) {
        const cat = vault.accounts.find((a) => a.id === rule.expenseAccountId && a.isActive);
        if (cat) matchedExpense = cat;
      } else {
        const voiceGuess = parseCantoneseVoiceBatch(`${merchantName} ${amountCents / 100}`)[0];
        if (voiceGuess?.suggestedCategoryHint) {
          const cat = vault.accounts.find(
            (a) =>
              a.kind === 'expense' &&
              a.isActive &&
              (a.name.includes(voiceGuess.suggestedCategoryHint!) ||
                voiceGuess.suggestedCategoryHint!.includes(a.name)),
          );
          if (cat) matchedExpense = cat;
        }
      }
    }
  }

  const revenueAcc = vault.accounts.find((a) => a.kind === 'revenue');

  // 3. 短視窗防重（純 ASCII 識別碼，避免中文商戶名違反 clientDedupeKey 字元規範）
  const minuteBucket = new Date().toISOString().slice(0, 16).replace(/[^0-9]/g, '');
  const rawHashSrc = `${minuteBucket}|${normalizeMerchantName(merchantName)}|${amountCents}|${finalAccount.id}`;
  let hash = 2166136261;
  for (let i = 0; i < rawHashSrc.length; i++) {
    hash ^= rawHashSrc.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const safeCustomDedupe = rawDedupe.replace(/[^A-Za-z0-9:_-]/g, '').slice(0, 64);
  const clientDedupeKey =
    safeCustomDedupe.length >= 8
      ? safeCustomDedupe
      : `sc_${minuteBucket}_${(hash >>> 0).toString(16)}`;

  return {
    txKind,
    merchantName,
    amountCents,
    originalCurrency: 'HKD',
    originalAmountCents: amountCents,
    fxRate: 1,
    occurredAt: new Date().toISOString(),
    accountId: finalAccount.id,
    accountName: finalAccount.name,
    counterAccountId: null,
    counterAccountName: null,
    expenseAccountId: txKind === 'expense' ? (matchedExpense?.id ?? null) : null,
    expenseAccountName: txKind === 'expense' ? (matchedExpense?.name ?? null) : null,
    revenueAccountId: txKind === 'income' ? (revenueAcc?.id ?? null) : null,
    note: (rawNote || 'iOS 捷徑自動入帳').trim().slice(0, 240),
    clientDedupeKey,
    tokenProvided,
  };
}

/**
 * SEC-01: 安全解析 iOS 捷徑 URL：
 * - 若附帶正確本機 `&token=` 權杖（或明確指定 `skipTokenCheck`）：直接自動寫入本機帳本；
 * - 若缺少或權杖不符：絕不靜默寫入，改回傳 `needs_confirmation` 草稿讓用戶於 QuickEntryModal 確認！
 */
export async function resolveShortcutAutoEntryUrl(
  search: string,
  options?: { skipTokenCheck?: boolean },
): Promise<ShortcutUrlResolution | null> {
  const parsed = await resolveShortcutDraft(search);
  if (!parsed) return null;

  const authorized = options?.skipTokenCheck === true || isShortcutTokenValid(parsed.tokenProvided);
  if (!authorized) {
    return {
      mode: 'needs_confirmation',
      draft: {
        txKind: parsed.txKind,
        merchantName: parsed.merchantName,
        amountCents: parsed.amountCents,
        originalCurrency: parsed.originalCurrency,
        originalAmountCents: parsed.originalAmountCents,
        fxRate: parsed.fxRate,
        accountId: parsed.accountId,
        accountName: parsed.accountName,
        counterAccountId: parsed.counterAccountId,
        counterAccountName: parsed.counterAccountName,
        expenseAccountId: parsed.expenseAccountId,
        expenseAccountName: parsed.expenseAccountName,
        revenueAccountId: parsed.revenueAccountId,
        excludeFromBudget: false,
        occurredAt: parsed.occurredAt,
        note: parsed.note,
      },
    };
  }

  await localCreateManualTransaction({
    txKind: parsed.txKind,
    merchantName: parsed.merchantName,
    amountCents: parsed.amountCents,
    originalCurrency: parsed.originalCurrency,
    originalAmountCents: parsed.originalCurrency !== 'HKD' ? parsed.originalAmountCents : undefined,
    fxRate: parsed.fxRate,
    accountId: parsed.accountId,
    counterAccountId: parsed.txKind === 'transfer' ? (parsed.counterAccountId ?? undefined) : undefined,
    expenseAccountId:
      parsed.txKind === 'expense' || parsed.txKind === 'refund'
        ? (parsed.expenseAccountId ?? undefined)
        : undefined,
    revenueAccountId: parsed.txKind === 'income' ? (parsed.revenueAccountId ?? undefined) : undefined,
    note: parsed.note,
    isRecurring: false,
    excludeFromBudget: false,
    occurredAt: parsed.occurredAt,
    clientDedupeKey: parsed.clientDedupeKey,
  });

  const catName =
    parsed.txKind === 'expense' || parsed.txKind === 'refund'
      ? parsed.expenseAccountName
      : parsed.txKind === 'income'
        ? '收入'
        : '轉帳';
  return {
    mode: 'committed',
    result: {
      merchantName: parsed.merchantName,
      amountCents: parsed.amountCents,
      accountName: parsed.accountName,
      categoryName: catName,
      txKind: parsed.txKind,
      summaryText: `⚡ 已自動入帳：${parsed.merchantName} ${formatHkd(parsed.amountCents)}（${parsed.accountName}${catName ? ` · ${catName}` : ''}）`,
    },
  };
}

/** 向後相容的自動入帳包裝函式（僅於 token 驗證通過或 skipTokenCheck 時入帳） */
export async function processShortcutAutoEntryUrl(
  search: string,
  options?: { skipTokenCheck?: boolean },
): Promise<ShortcutAutoEntryResult | null> {
  const res = await resolveShortcutAutoEntryUrl(search, options);
  if (!res || res.mode !== 'committed') return null;
  return res.result;
}
