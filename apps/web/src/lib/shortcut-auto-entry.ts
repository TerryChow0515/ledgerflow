import {
  convertForeignCentsToHkdCents,
  formatHkd,
  getCurrencyInfo,
  isNonLiquidAssetSubType,
  mergeBranchIntoNote,
  normalizeMerchantName,
  parseHkdStringToCents,
  standardizeMerchantAndBranch,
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

function detectShortcutCurrencyFromAmount(raw: string): string | null {
  if (/(?:HK\$|港元|港幣|\bHKD\b)/i.test(raw)) return 'HKD';
  if (/(?:NT\$|新台幣|台幣|\bTWD\b)/i.test(raw)) return 'TWD';
  if (/(?:CN¥|\bRMB\b|\bCNY\b|人民幣|人民币)/i.test(raw)) return 'CNY';
  if (/(?:US\$|\bUSD\b)/i.test(raw)) return 'USD';
  if (/(?:S\$|\bSGD\b)/i.test(raw)) return 'SGD';
  if (/(?:A\$|\bAUD\b)/i.test(raw)) return 'AUD';
  if (/(?:C\$|\bCAD\b)/i.test(raw)) return 'CAD';
  if (/(?:₩|원|\bKRW\b)/i.test(raw)) return 'KRW';
  if (/(?:฿|บาท|\bTHB\b)/i.test(raw)) return 'THB';
  if (/(?:€|\bEUR\b)/i.test(raw)) return 'EUR';
  if (/(?:£|\bGBP\b)/i.test(raw)) return 'GBP';
  if (/(?:[¥￥円]|\bJPY\b)/i.test(raw)) return 'JPY';
  return null;
}

function normalizeShortcutAmountAndCurrency(
  rawAmount: string,
  rawCurrency: string,
): { cents: number; currency: string } | null {
  const inferred = detectShortcutCurrencyFromAmount(rawAmount);
  const cleanedNumeric = rawAmount
    .trim()
    .replace(
      /^(?:HK\$|US\$|NT\$|S\$|A\$|C\$|CN¥|港元|港幣|新台幣|台幣|人民幣|人民币|\b(?:HKD|JPY|TWD|KRW|USD|EUR|GBP|CNY|RMB|THB|SGD|AUD|CAD)\b|[¥￥$€£₩฿])\s*/i,
      '',
    )
    .replace(/\s*(?:円|원|บาท|\b(?:HKD|JPY|TWD|KRW|USD|EUR|GBP|CNY|RMB|THB|SGD|AUD|CAD)\b)\s*$/i, '')
    .replace(/[,\s]/g, '');
  if (!cleanedNumeric) return null;
  let cents: number;
  try {
    cents = parseHkdStringToCents(cleanedNumeric);
  } catch {
    return null;
  }
  if (cents <= 0) return null;
  const cleanRawCur = rawCurrency.trim().toUpperCase();
  const hasExplicitForeignRawCur = /^[A-Z]{3}$/.test(cleanRawCur) && cleanRawCur !== 'HKD';
  const currency = hasExplicitForeignRawCur
    ? cleanRawCur
    : inferred && inferred !== 'HKD'
      ? inferred
      : /^[A-Z]{3}$/.test(cleanRawCur)
        ? cleanRawCur
        : 'HKD';
  return { cents, currency };
}

function parseShortcutDateToIso(rawDate: string): string | null {
  const trimmed = rawDate.trim();
  if (!trimmed) return null;
  const flexMatch = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(
    trimmed,
  );
  if (flexMatch) {
    const year = flexMatch[1]!;
    const month = flexMatch[2]!.padStart(2, '0');
    const day = flexMatch[3]!.padStart(2, '0');
    const hour = (flexMatch[4] ?? '12').padStart(2, '0');
    const minute = flexMatch[5] ?? '00';
    const second = flexMatch[6] ?? '00';
    const candidate = `${year}-${month}-${day}T${hour}:${minute}:${second}+08:00`;
    if (Number.isFinite(Date.parse(candidate))) {
      return candidate;
    }
  }
  const parsedMs = Date.parse(trimmed);
  if (Number.isFinite(parsedMs)) {
    return new Date(parsedMs).toISOString();
  }
  return null;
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
  forceReview: boolean;
} | null> {
  const params = new URLSearchParams(search);
  const isAuto = params.get('auto') === '1' || params.get('action') === 'auto-entry';
  if (!isAuto) return null;

  const forceReview =
    params.get('review') === '1' ||
    params.get('draft') === '1' ||
    params.get('confirm') === '1';
  const rawAmount = (params.get('amount') ?? '').trim();
  const rawCurrency = (params.get('currency') ?? 'HKD').trim().toUpperCase();
  const rawDate = (params.get('date') ?? params.get('occurredAt') ?? '').trim();
  const rawSms = (params.get('sms') ?? params.get('text') ?? params.get('msg') ?? '').trim();
  const rawMerchant = (params.get('merchant') ?? params.get('merchantName') ?? '').trim();
  const rawCardOriginal = (params.get('card') ?? params.get('account') ?? params.get('accountName') ?? '').trim();
  const rawToCardOriginal = (params.get('to') ?? params.get('counterAccount') ?? '').trim();
  const embeddedToMatch = /^(.*?)&to=([^&]*)(?:&.*)?$/i.exec(rawCardOriginal);
  const rawCard = embeddedToMatch ? embeddedToMatch[1]!.trim() : rawCardOriginal;
  const rawToCard = rawToCardOriginal || (embeddedToMatch ? embeddedToMatch[2]!.trim() : '');
  const rawCategory = (params.get('category') ?? params.get('cat') ?? '').trim();
  const rawPreset = (params.get('preset') ?? params.get('template') ?? '').trim();
  const rawKind = (params.get('kind') ?? params.get('txKind') ?? 'expense').toLowerCase();
  const rawNote = (
    params.get('note') ?? (forceReview ? 'Siri / AI 讀單草稿（請核對後入帳）' : 'iOS 捷徑自動入帳')
  ).trim();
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
      forceReview,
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

  let originalAmountCents: number;
  let inferredCurrency = /^[A-Z]{3}$/.test(rawCurrency) ? rawCurrency : 'HKD';
  if (rawAmount) {
    const normalizedAmt = normalizeShortcutAmountAndCurrency(rawAmount, rawCurrency);
    if (!normalizedAmt) return null;
    originalAmountCents = normalizedAmt.cents;
    inferredCurrency = normalizedAmt.currency;
  } else if (matchedPreset?.amountCents && matchedPreset.amountCents > 0) {
    originalAmountCents = matchedPreset.amountCents;
  } else {
    return null;
  }
  if (originalAmountCents <= 0) return null;

  const originalCurrency = inferredCurrency;
  const currencyInfo = getCurrencyInfo(originalCurrency);
  const fxRate = originalCurrency !== 'HKD' ? currencyInfo.defaultRateToHkd : 1;
  const amountCents =
    originalCurrency !== 'HKD'
      ? convertForeignCentsToHkdCents(originalAmountCents, fxRate)
      : originalAmountCents;

  const occurredAt = parseShortcutDateToIso(rawDate) ?? new Date().toISOString();

  const rawMerchantFinal = (rawMerchant || matchedPreset?.merchantName || 'Apple Pay 消費')
    .trim()
    .slice(0, 120);
  const stdShortcut = standardizeMerchantAndBranch(rawMerchantFinal);
  const merchantName = (stdShortcut.merchantName || rawMerchantFinal).slice(0, 120);
  const mergedShortcutNote =
    mergeBranchIntoNote(rawNote || 'iOS 捷徑自動入帳', stdShortcut.branch) ?? 'iOS 捷徑自動入帳';
  const txKind: 'expense' | 'income' | 'refund' | 'transfer' =
    rawKind === 'income' || rawKind === 'refund' || rawKind === 'transfer'
      ? rawKind
      : !params.get('kind') && !params.get('txKind') && matchedPreset?.txKind
        ? matchedPreset.txKind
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

  if (txKind === 'expense' || txKind === 'refund') {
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

  const toLower = rawToCard.toLowerCase();
  const matchedCounterAccount =
    txKind === 'transfer'
      ? (toLower
          ? paymentAccounts.find(
              (a) =>
                a.id !== finalAccount.id &&
                (a.name.toLowerCase() === toLower ||
                  a.name.toLowerCase().includes(toLower) ||
                  toLower.includes(a.name.toLowerCase())),
            )
          : null) ??
        paymentAccounts.find((a) => a.id !== finalAccount.id && a.kind === 'liability') ??
        paymentAccounts.find((a) => a.id !== finalAccount.id) ??
        null
      : null;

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
    originalCurrency,
    originalAmountCents,
    fxRate,
    occurredAt,
    accountId: finalAccount.id,
    accountName: finalAccount.name,
    counterAccountId: matchedCounterAccount?.id ?? null,
    counterAccountName: matchedCounterAccount?.name ?? null,
    expenseAccountId:
      txKind === 'expense' || txKind === 'refund' ? (matchedExpense?.id ?? null) : null,
    expenseAccountName:
      txKind === 'expense' || txKind === 'refund' ? (matchedExpense?.name ?? null) : null,
    revenueAccountId: txKind === 'income' ? (revenueAcc?.id ?? null) : null,
    note: mergedShortcutNote.slice(0, 240),
    clientDedupeKey,
    tokenProvided,
    forceReview,
  };
}

/**
 * 產生可直接複製貼上予 Siri（Apple Intelligence / ChatGPT）、ChatGPT、Claude 或 Gemini 嘅
 * 「讀單 → 人手核對」規則提示詞（絕不含任何私密 token，一律強制 review=1 彈出記帳視窗待人手確認）。
 */
export function buildSiriAiManualReviewRulePrompt(options: {
  baseUrl: string;
  accountNames?: string[];
  categoryNames?: string[];
}): string {
  const cleanBase = options.baseUrl.trim() || 'https://terrychow0515.github.io/ledgerflow/';
  const accountsLine =
    options.accountNames && options.accountNames.length > 0
      ? options.accountNames.slice(0, 16).join(' / ')
      : '銀行戶口 / 信用卡 / 八達通 / 現金 / PayMe / AlipayHK';
  const categoriesLine =
    options.categoryNames && options.categoryNames.length > 0
      ? options.categoryNames.slice(0, 16).join(' / ')
      : '餐飲 / 交通 / 日常雜費 / 娛樂購物 / 固定訂閱 / 醫療保健';

  return [
    '你係我嘅香港記帳助手。當我俾你收據相、轉帳截圖、短訊或口述消費時，請嚴格跟隨以下規則：',
    '1. 私隱保護：絕對唔好輸出任何銀行帳號、八達通卡號、完整信用卡號、身份證號、電話或住址。',
    '2. 正確金額：只抽「最終實付總額」；amount 只填純數字（例如 9400 或 289.06，唔好加 $、¥ 或逗號）；忽略「小計」、「找贖／找零」、「餘額／Balance」、「人數（例如 合計:2人）」、「折扣／積分」。',
    '3. 種類判斷（kind）：一般消費填 expense、收入填 income、退款填 refund、自己帳戶互轉／還卡數／增值八達通填 transfer。',
    '4. 幣種（currency）：港幣填 HKD；外幣填 3 位代碼（如 JPY、TWD、KRW、EUR、GBP、USD、CNY、THB）。',
    `5. 帳戶（card）：優先從我嘅帳戶揀：${accountsLine}（如係 transfer，另用 &to= 填收款帳戶）。`,
    `6. 分類（category）：優先從我嘅分類揀：${categoriesLine}（如唔肯定留空）。`,
    '7. 日期（date）：用 YYYY-MM-DD（或 YYYY-MM-DDTHH:mm 香港時間，切勿留空白）；見唔到日期就留空。',
    '8. 輸出格式：先用 3 行簡短列畀我人手核對（商戶／金額／日期＋帳戶＋分類），再輸出 1 條可點擊連結（必須保留 review=1，所有中文及空白做 URL 編碼，絕對唔好自己改寫網址結構）：',
    `${cleanBase}?auto=1&review=1&merchant=<商戶>&amount=<實付數字>&currency=<幣種>&kind=<種類>&category=<分類>&card=<帳戶>&date=<YYYY-MM-DDTHH:mm>&note=<簡短無敏感備註>`,
  ].join('\n');
}

export const APPLE_INTELLIGENCE_SHORTCUT_FIELDS = [
  'merchant',
  'amount',
  'currency',
  'kind',
  'category',
  'card',
  'to',
  'date',
  'note',
] as const;

/**
 * 專為 iPhone Apple Intelligence「使用 Cloud 模型」＋ 結構化字典輸出（Structured Output）
 * 設計的零權杖提示詞（強制純數字金額、無空白日期與獨立 to 轉帳欄）。
 */
export function buildAppleIntelligenceShortcutPrompt(options: {
  accountNames?: string[];
  categoryNames?: string[];
}): string {
  const accountsLine =
    options.accountNames && options.accountNames.length > 0
      ? options.accountNames.slice(0, 16).join(' / ')
      : '銀行戶口 / 信用卡 / 八達通 / 現金 / PayMe / AlipayHK';
  const categoriesLine =
    options.categoryNames && options.categoryNames.length > 0
      ? options.categoryNames.slice(0, 16).join(' / ')
      : '餐飲 / 交通 / 日常雜費 / 娛樂購物 / 固定訂閱 / 醫療保健';

  return [
    '你係香港記帳助手。請分析輸入內容，只填寫以下結構化字典欄位：',
    '嚴格規則：',
    '1. 私隱保護：絕對唔好輸出任何銀行帳號、八達通卡號、完整信用卡號、身份證號、電話或住址。',
    '2. merchant：只填統一品牌名或交易簡稱（有中文優先用中文，例：壽司郎；移除開頭 ## 及分店名）。',
    '3. amount：只填「最終實付總額」的純數字（例如 9400 或 289.06），切勿加 $、¥ 或逗號；忽略小計、找贖、餘額、人數、折扣。',
    '4. currency：港幣填 HKD；外幣填 3 位代碼（如 JPY、TWD、KRW、EUR、GBP、USD、CNY、THB）。',
    '5. kind：只可填 expense / income / refund / transfer。',
    `6. card：只填付款帳戶名（優先從以下揀：${accountsLine}），切勿將 &to= 寫入 card 欄。`,
    '7. to：僅當 kind 為 transfer 時填寫收款帳戶名；否則留空。',
    `8. category：優先從以下揀：${categoriesLine}（唔肯定留空）。`,
    '9. date：嚴格用 YYYY-MM-DD（唔好帶空格時間）；見唔到日期留空。',
    '10. note：簡短無敏感備註（如有分店請寫「分店：XX」；最多 20 字）。',
  ].join('\n');
}

/**
 * 回傳配合 iPhone 捷徑「文字」＋「打開 URL」動作使用的純一條單行網址範本（不含 token，強制 review=1）。
 */
export function buildAppleIntelligenceShortcutUrlTemplate(baseUrl: string): string {
  const cleanBase = baseUrl.trim() || 'https://terrychow0515.github.io/ledgerflow/';
  return `${cleanBase}?auto=1&review=1&merchant=<已編碼 merchant>&amount=<amount>&currency=<currency>&kind=<kind>&category=<已編碼 category>&card=<已編碼 card>&to=<已編碼 to>&date=<已編碼 date>&note=<已編碼 note>`;
}

/**
 * SEC-01: 安全解析 iOS 捷徑 URL：
 * - 若附帶 `review=1` / `draft=1` / `confirm=1`：一律強制回傳 `needs_confirmation` 待人手核對（即使帶 token 亦不靜默入帳）；
 * - 若附帶正確本機 `&token=` 權杖（或明確指定 `skipTokenCheck`）：直接自動寫入本機帳本；
 * - 若缺少或權杖不符：絕不靜默寫入，改回傳 `needs_confirmation` 草稿讓用戶於 QuickEntryModal 確認！
 */
export async function resolveShortcutAutoEntryUrl(
  search: string,
  options?: { skipTokenCheck?: boolean },
): Promise<ShortcutUrlResolution | null> {
  const parsed = await resolveShortcutDraft(search);
  if (!parsed) return null;

  const authorized =
    !parsed.forceReview &&
    (options?.skipTokenCheck === true || isShortcutTokenValid(parsed.tokenProvided));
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
