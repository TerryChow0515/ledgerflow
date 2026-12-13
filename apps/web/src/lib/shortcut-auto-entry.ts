import { formatHkd, normalizeMerchantName, parseHkdStringToCents } from '@ledgerflow/shared';
import { localCreateManualTransaction } from './local-engine/vault-core';
import { loadVault, SYSTEM_UNCAT_NAME } from './local-engine/vault-store';
import { parseCantoneseVoiceBatch } from './voice';

export interface ShortcutAutoEntryResult {
  merchantName: string;
  amountCents: number;
  accountName: string;
  categoryName: string | null;
  txKind: 'expense' | 'income';
  summaryText: string;
}

/**
 * 零伺服器 iOS 捷徑（Apple Pay / 八達通 Wallet 自動化）URL 自動入帳解析與執行器。
 * 支援 URL 參數：
 *   ?auto=1&merchant=譚仔三哥&amount=HK$64.00&card=Mox&kind=expense&note=ApplePay
 */
export async function processShortcutAutoEntryUrl(
  search: string,
): Promise<ShortcutAutoEntryResult | null> {
  const params = new URLSearchParams(search);
  const isAuto = params.get('auto') === '1' || params.get('action') === 'auto-entry';
  if (!isAuto) return null;

  const rawAmount = (params.get('amount') ?? '').trim();
  const rawMerchant = (params.get('merchant') ?? params.get('merchantName') ?? '').trim();
  const rawCard = (params.get('card') ?? params.get('account') ?? params.get('accountName') ?? '').trim();
  const rawKind = (params.get('kind') ?? params.get('txKind') ?? 'expense').toLowerCase();
  const rawNote = (params.get('note') ?? 'iOS 捷徑自動入帳').trim();
  const rawDedupe = (params.get('dedupe') ?? '').trim();

  if (!rawAmount) return null;

  let amountCents: number;
  try {
    amountCents = parseHkdStringToCents(rawAmount);
  } catch {
    return null;
  }
  if (amountCents <= 0) return null;

  const merchantName = rawMerchant || 'Apple Pay 消費';
  const txKind: 'expense' | 'income' = rawKind === 'income' ? 'income' : 'expense';

  const vault = await loadVault();
  const paymentAccounts = vault.accounts.filter(
    (a) => (a.kind === 'asset' || a.kind === 'liability') && a.isActive,
  );
  if (paymentAccounts.length === 0) return null;

  // 1. 匹配付款卡片／帳戶
  const cardLower = rawCard.toLowerCase();
  const matchedAccount =
    (cardLower
      ? paymentAccounts.find(
          (a) =>
            a.name.toLowerCase() === cardLower ||
            a.name.toLowerCase().includes(cardLower) ||
            cardLower.includes(a.name.toLowerCase()),
        )
      : null) ?? paymentAccounts[0]!;

  // 2. 匹配分類：優先用戶自訂商戶規則，其次粵語關鍵字提示，最後「待分類」
  let matchedExpense =
    vault.accounts.find((a) => a.kind === 'expense' && a.name === SYSTEM_UNCAT_NAME) ??
    vault.accounts.find((a) => a.kind === 'expense' && a.isActive) ??
    null;

  if (txKind === 'expense') {
    const normMerchant = normalizeMerchantName(merchantName);
    const rule = vault.merchantRules
      .slice()
      .sort((a, b) => b.priority - a.priority)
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

  const revenueAcc = vault.accounts.find((a) => a.kind === 'revenue');

  // 3. 短視窗防重（純 ASCII 識別碼，避免中文商戶名違反 clientDedupeKey 字元規範）
  const minuteBucket = new Date().toISOString().slice(0, 16).replace(/[^0-9]/g, '');
  const rawHashSrc = `${minuteBucket}|${normalizeMerchantName(merchantName)}|${amountCents}|${matchedAccount.id}`;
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

  await localCreateManualTransaction({
    txKind,
    merchantName,
    amountCents,
    originalCurrency: 'HKD',
    fxRate: 1,
    accountId: matchedAccount.id,
    expenseAccountId: txKind === 'expense' ? matchedExpense?.id : undefined,
    revenueAccountId: txKind === 'income' ? revenueAcc?.id : undefined,
    note: rawNote || 'iOS 捷徑自動入帳',
    isRecurring: false,
    excludeFromBudget: false,
    occurredAt: new Date().toISOString(),
    clientDedupeKey,
  });

  const catName = txKind === 'expense' ? (matchedExpense?.name ?? null) : '收入';
  return {
    merchantName,
    amountCents,
    accountName: matchedAccount.name,
    categoryName: catName,
    txKind,
    summaryText: `⚡ 已自動入帳：${merchantName} ${formatHkd(amountCents)}（${matchedAccount.name}${catName ? ` · ${catName}` : ''}）`,
  };
}
