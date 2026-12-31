import {
  cleanBankMerchantPrefix,
  convertForeignCentsToHkdCents,
  DEFAULT_FX_RATES_TO_HKD,
  doesAccountMatchInstitutionKey,
  getHkDateKey,
  getHkDateParts,
  inferInstitutionKeyFromText,
  isNonLiquidAssetSubType,
  normalizeMerchantName,
  parseHkdStringToCents,
  standardizeMerchantAndBranch,
  type AccountDto,
} from '@ledgerflow/shared';
import { findFpsPassThroughMatches } from './fps-passthrough';
import { lookupLearningSuggestion } from './learning-memory';
import { parseHkReceiptOrScreenshotOcrText } from './local-ocr';
import { SYSTEM_UNCAT_NAME, type LedgerVaultData } from './local-engine/vault-store';
import {
  guessCategoryForStatementMerchant,
  resolveRevenueAccountForIncome,
} from './pdf-statement';
import { redactPiiText } from './pii-redact';

export type SmsTxKind = 'expense' | 'income' | 'refund' | 'transfer';

export interface ParsedHkSmsTransaction {
  id: string;
  rawRedactedPreview: string;
  txKind: SmsTxKind;
  merchantName: string;
  amountCents: number;
  originalCurrency: string;
  originalAmountCents: number;
  fxRate: number;
  occurredAt: string;
  bankHint: string | null;
  suggestedAccountId: string | null;
  suggestedAccountName: string | null;
  suggestedCounterAccountId: string | null;
  expenseAccountId: string | null;
  expenseAccountName: string | null;
  revenueAccountId: string | null;
  isDuplicate: boolean;
  selected: boolean;
  matchedFpsUpgradeEntryId?: string | null;
  matchedFpsAccountName?: string | null;
  matchedFpsMerchantName?: string | null;
  possibleBankAutopay?: boolean;
}

export type SingleSmsParseResult =
  | { status: 'ok'; transaction: ParsedHkSmsTransaction }
  | { status: 'otp' }
  | { status: 'non_tx' };

export interface ParsedHkSmsBatchResult {
  rows: ParsedHkSmsTransaction[];
  skippedOtpCount: number;
  skippedNonTxCount: number;
}

const OTP_OR_SECURITY_SMS_RE =
  /(?:一次性密碼|一次有效密碼|驗證碼|保安編碼|動態密碼|登入密碼|\botp\b|one[- ]?time\s*(?:password|passcode|code)|verification\s*code|security\s*code|切勿向(?:任何)?他人透露|do\s+not\s+share\s+this\s+code|login\s+alert|已成功登入)/i;

const REFUND_RE = /\brefund\b|退款|退回|回贈入帳|credit\s+back/i;
const INCOME_RE =
  /收款|收到|轉入|存入成功|出糧|薪金|you\s+received|received\s+(?:hk|from)|credited\s+to/i;
const WALLET_NAME_RE =
  /alipay(?:\s*hk)?|支付寶|payme|wechat\s*pay|微信支付|八達通|octopus|tap\s*(?:&|and)\s*go|拍住賞|boc\s*pay/i;
const WALLET_TRANSFER_ACTION_RE =
  /自動轉[帳賬]|autopay|edda|直接付款|自動增值|增值|充值|轉[帳賬](?:至|到|給|予|向)?|過數(?:至|到|給|予|向)?|top\s*-?\s*up|auto\s*-?\s*top\s*-?\s*up|fps\s*(?:transfer|轉[帳賬]|out|轉出)/i;
const SELF_OR_CARD_TRANSFER_RE =
  /自動增值|八達通增值|top\s*-?\s*up|繳付卡數|信用卡還款|已還款|提款|atm\s*withdrawal|現金提取|自己轉[帳賬]|同名轉[帳賬]|轉[帳賬]至本人/i;
const CARD_CHARGE_HINT_RE =
  /信用卡|credit\s*card|card\s+ending|尾號|red\s*card|mox\s*credit|za\s*card|chill\s*platinum|消費|簽賬|簽帳|charged|spent|purchase/i;

const BRAND_HINTS: ReadonlyArray<{
  re: RegExp;
  label: string;
  institutionKey?: string;
  matchAccount: RegExp;
  preferLiability?: boolean;
}> = [
  { re: /中銀\s*chill|boc\s*chill/i, label: '中銀 Chill', institutionKey: 'boc_chill', matchAccount: /中銀.*chill|boc.*chill/i, preferLiability: true },
  { re: /hsbc\s*red|滙豐\s*red|匯豐\s*red/i, label: 'HSBC Red', institutionKey: 'hsbc_red', matchAccount: /hsbc.*red|滙豐.*red|匯豐.*red/i, preferLiability: true },
  { re: /mox\s*credit/i, label: 'Mox Credit', institutionKey: 'mox_credit', matchAccount: /mox.*credit/i, preferLiability: true },
  { re: /za\s*card/i, label: 'ZA Card', institutionKey: 'za_card', matchAccount: /za.*card/i, preferLiability: true },
  { re: /\bpayme\b/i, label: 'PayMe', institutionKey: 'payme', matchAccount: /\bpayme\b/i },
  { re: /\balipay(?:\s*hk)?\b|支付寶/i, label: 'AlipayHK', institutionKey: 'alipayhk', matchAccount: /alipay|支付寶/i },
  { re: /wechat\s*pay|微信支付/i, label: 'WeChat Pay HK', institutionKey: 'wechat_pay_hk', matchAccount: /wechat|微信/i },
  { re: /\boctopus\b|八達通/i, label: '八達通', institutionKey: 'octopus', matchAccount: /octopus|八達通/i },
  { re: /tap\s*(?:&|and)\s*go|拍住賞/i, label: 'Tap & Go 拍住賞', institutionKey: 'tap_and_go', matchAccount: /tap\s*(?:&|and)\s*go|拍住賞/i },
  { re: /\bboc\s*pay\b/i, label: 'BoC Pay', institutionKey: 'boc_pay', matchAccount: /boc\s*pay/i },
  { re: /\bbochk\b|\bboc\b|中銀/i, label: '中銀', institutionKey: 'bochk', matchAccount: /bochk|\bboc\b|中銀/i },
  { re: /\bhsbc\b|滙豐|匯豐/i, label: 'HSBC', institutionKey: 'hsbc', matchAccount: /hsbc|滙豐|匯豐/i },
  { re: /hang\s*seng|恒生|恆生/i, label: '恒生', institutionKey: 'hang_seng', matchAccount: /hang\s*seng|恒生|恆生/i },
  { re: /\bmox\b/i, label: 'Mox', institutionKey: 'mox', matchAccount: /\bmox\b/i },
  { re: /za\s*bank|眾安/i, label: 'ZA Bank', institutionKey: 'za_bank', matchAccount: /za\s*bank|眾安/i },
  { re: /citi(?:bank)?|花旗/i, label: 'Citi', institutionKey: 'citi', matchAccount: /citi|花旗/i },
  { re: /\bdbs\b|星展/i, label: 'DBS', institutionKey: 'dbs', matchAccount: /dbs|星展/i },
  { re: /standard\s*chartered|渣打/i, label: '渣打', institutionKey: 'sc_hk', matchAccount: /standard\s*chartered|渣打/i },
  { re: /\bbea\b|東亞/i, label: '東亞 BEA', institutionKey: 'bea', matchAccount: /bea|東亞/i },
];

const WALLET_TRANSFER_DESTS: ReadonlyArray<{
  key: string;
  re: RegExp;
  label: string;
  subType?: AccountDto['subType'];
}> = [
  { key: 'octopus', re: /八達通|octopus/i, label: '八達通自動增值', subType: 'octopus' },
  { key: 'alipayhk', re: /\balipay(?:\s*hk)?\b|支付寶/i, label: 'AlipayHK 自動轉帳／增值' },
  { key: 'payme', re: /\bpayme\b/i, label: 'PayMe 增值' },
  { key: 'wechat_pay_hk', re: /wechat\s*pay|微信支付/i, label: 'WeChat Pay HK 增值' },
  { key: 'tap_and_go', re: /tap\s*(?:&|and)\s*go|拍住賞/i, label: 'Tap & Go 增值' },
  { key: 'boc_pay', re: /\bboc\s*pay\b/i, label: 'BoC Pay 增值' },
];

const MAX_SMS_AMOUNT_CENTS = 10_000_000_000; // HK$100,000,000 安全上限

let smsSeq = 1;
function nextSmsId(): string {
  smsSeq += 1;
  return `sms-${Date.now().toString(36)}-${smsSeq}`;
}

export function isOtpOrNonTransactionSms(rawText: string): boolean {
  const text = rawText.trim();
  if (!text) return true;
  if (OTP_OR_SECURITY_SMS_RE.test(text)) return true;
  return false;
}

function normalizeSmsText(raw: string): string {
  return raw
    .replace(/\u00a0/g, ' ')
    .replace(/[−–—]/g, '-')
    .replace(/＄/g, '$')
    .replace(/\s+/g, ' ')
    .trim();
}

function mapCurrencyToken(token: string): string {
  const up = token.toUpperCase();
  if (up === 'US$' || up === 'USD' || token === '美元' || token === '美金') return 'USD';
  if (up === 'JP¥' || up === 'JPY' || token === '日圓' || token === '日元' || token === '¥') return 'JPY';
  if (up === 'CNY' || up === 'RMB' || up === 'CNH' || token === '人民幣') return 'CNY';
  if (up === 'GBP' || token === '£') return 'GBP';
  if (up === 'EUR' || token === '€') return 'EUR';
  if (up === 'SGD' || up === 'S$') return 'SGD';
  if (up === 'AUD' || up === 'A$') return 'AUD';
  return 'HKD';
}

function extractCurrencyAndAmount(
  text: string,
): { currency: string; originalAmountCents: number; hkdCents: number; fxRate: number } | null {
  // 必須帶明確幣種前綴或後綴，避免誤把驗證碼／卡尾號／時間當金額
  const prefixRe =
    /(HK\$|HKD|港元|港幣|US\$|USD|美元|美金|JP¥|JPY|日圓|日元|CNY|RMB|CNH|人民幣|GBP|£|EUR|€|SGD|S\$|AUD|A\$|¥|\$)\s*(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)/i;
  const suffixRe =
    /(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)\s*(港元|港幣|HKD|USD|美元|JPY|日圓|CNY|RMB|人民幣|GBP|EUR|SGD|AUD)/i;

  const m = prefixRe.exec(text) ?? null;
  let token = '';
  let numStr = '';
  if (m) {
    token = m[1]!;
    numStr = m[2]!;
  } else {
    const sm = suffixRe.exec(text);
    if (!sm) return null;
    numStr = sm[1]!;
    token = sm[2]!;
  }

  let origCents = 0;
  try {
    origCents = parseHkdStringToCents(numStr);
  } catch {
    return null;
  }
  if (origCents <= 0 || origCents > MAX_SMS_AMOUNT_CENTS) return null;

  const currency = mapCurrencyToken(token);
  if (currency === 'HKD') {
    return { currency: 'HKD', originalAmountCents: origCents, hkdCents: origCents, fxRate: 1 };
  }

  const fxRate = DEFAULT_FX_RATES_TO_HKD[currency] ?? 1;
  const hkdCents = convertForeignCentsToHkdCents(origCents, fxRate);
  if (hkdCents <= 0 || hkdCents > MAX_SMS_AMOUNT_CENTS) return null;

  return { currency, originalAmountCents: origCents, hkdCents, fxRate };
}

function extractOccurredAt(text: string, fallbackNow: Date): string {
  const { year: fallbackYear } = getHkDateParts(fallbackNow);
  const timeMatch = /\b([01]?\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?\b/.exec(text);
  const hkClock = new Date(fallbackNow.getTime() + 8 * 60 * 60 * 1000);
  const timePart = timeMatch
    ? `${String(Number(timeMatch[1])).padStart(2, '0')}:${timeMatch[2]}:${timeMatch[3] ?? '00'}`
    : `${String(hkClock.getUTCHours()).padStart(2, '0')}:${String(hkClock.getUTCMinutes()).padStart(2, '0')}:00`;

  const pad2 = (n: number) => String(n).padStart(2, '0');

  const ymd = /(20\d{2})[/.-](\d{1,2})[/.-](\d{1,2})/.exec(text);
  if (ymd) {
    return `${ymd[1]}-${pad2(Number(ymd[2]))}-${pad2(Number(ymd[3]))}T${timePart}+08:00`;
  }

  const dmy = /\b(\d{1,2})[/.-](\d{1,2})[/.-](20\d{2})\b/.exec(text);
  if (dmy) {
    const a = Number(dmy[1]);
    const b = Number(dmy[2]);
    const day = a > 12 ? a : b > 12 ? b : a;
    const month = a > 12 ? b : b > 12 ? a : b;
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${dmy[3]}-${pad2(month)}-${pad2(day)}T${timePart}+08:00`;
    }
  }

  const monthNames: Record<string, number> = {
    JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6,
    JUL: 7, AUG: 8, SEP: 9, SEPT: 9, OCT: 10, NOV: 11, DEC: 12,
  };
  const dMon = /\b(\d{1,2})\s*(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|SEPT|OCT|NOV|DEC)[A-Z]*\s*(\d{2,4})?\b/i.exec(text);
  if (dMon) {
    const m = monthNames[dMon[2]!.toUpperCase()];
    if (m) {
      const y = dMon[3] ? (dMon[3].length === 2 ? 2000 + Number(dMon[3]) : Number(dMon[3])) : fallbackYear;
      return `${y}-${pad2(m)}-${pad2(Number(dMon[1]))}T${timePart}+08:00`;
    }
  }

  const mdCn = /(\d{1,2})\s*月\s*(\d{1,2})\s*日/.exec(text);
  if (mdCn) {
    return `${fallbackYear}-${pad2(Number(mdCn[1]))}-${pad2(Number(mdCn[2]))}T${timePart}+08:00`;
  }

  return fallbackNow.toISOString();
}

function detectTxKind(text: string): SmsTxKind {
  if (REFUND_RE.test(text)) return 'refund';
  if (SELF_OR_CARD_TRANSFER_RE.test(text)) return 'transfer';
  if (WALLET_NAME_RE.test(text) && WALLET_TRANSFER_ACTION_RE.test(text)) return 'transfer';
  if (INCOME_RE.test(text) && !/消費|簽賬|簽帳|charged|spent|purchase/i.test(text)) {
    return 'income';
  }
  return 'expense';
}

function sanitizeExtractedMerchant(raw: string): string {
  const scrubbed = redactPiiText(raw).text;
  return cleanBankMerchantPrefix(scrubbed)
    .replace(/\[(?:CARD|ACCT|HKID|PHONE|EMAIL|ADDRESS|NAME|PASSPORT|FPS_ID)\]/gi, '')
    .replace(/^[：:\s]+/, '')
    .replace(/[。，,.;:：]+$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, 80);
}

function extractMerchantName(
  text: string,
  txKind: SmsTxKind,
  bankHint: string | null,
): string {
  // 1) 中文：「在/於/向/予/給 <商戶> 消費/簽賬/付款/...」
  const zhRe =
    /(?:在|於|向|予|給)\s*([^，。；\n]{2,48}?)\s*(?:消費|簽賬|簽帳|付款|支付|交易|扣除|繳費|HK\$|HKD|港元|港幣|US\$|USD|\$)/i;
  const zm = zhRe.exec(text);
  if (zm) {
    const clean = sanitizeExtractedMerchant(zm[1]!);
    if (clean.length >= 2) return clean;
  }

  // 2) 中文：「已付款給 XXX」／「已從 XXX 收到」
  const zhRecv = /從\s*([^，。；\n]{2,36}?)\s*(?:收到|轉入|過數)/i.exec(text);
  if (zhRecv) {
    const clean = sanitizeExtractedMerchant(zhRecv[1]!);
    if (clean.length >= 2) return clean;
  }

  // 3) 英文：「at/to/from <merchant>」
  const enRe =
    /\b(?:at|to|from)\s+([A-Za-z0-9\u4e00-\u9fff&.'\-/\s]{2,48}?)(?=\s+(?:on\s+\d|with\s+your|using\s+your|via\s+|for\s+|ref\b|bal\b|available\b|hkd|hk\$|usd|us\$|jpy|cny|gbp|eur|\$)|[.,。，\n]|$)/i;
  const em = enRe.exec(text);
  if (em) {
    const clean = sanitizeExtractedMerchant(em[1]!);
    if (clean.length >= 2 && !/^(?:your|the|card|account)\b/i.test(clean)) return clean;
  }

  if (txKind === 'transfer') {
    for (const dest of WALLET_TRANSFER_DESTS) {
      if (dest.re.test(text)) return dest.label;
    }
    if (/卡數|還款|card\s*payment/i.test(text)) return '信用卡還款';
    return `${bankHint ?? '銀行'} 轉帳`;
  }
  if (txKind === 'income') {
    if (/payme/i.test(text)) return 'PayMe 收款';
    if (/fps|轉數快/i.test(text)) return 'FPS 轉數快收款';
    return `${bankHint ?? '銀行'} 收款`;
  }
  if (txKind === 'refund') return `${bankHint ?? '銀行'} 退款`;
  return `${bankHint ?? '銀行'} 通知消費`;
}

function matchAccountsForSms(
  text: string,
  txKind: SmsTxKind,
  vault: LedgerVaultData,
): {
  bankHint: string | null;
  account: AccountDto | null;
  counterAccount: AccountDto | null;
} {
  const activePayment = vault.accounts.filter(
    (a) => a.isActive && (a.kind === 'asset' || a.kind === 'liability'),
  );
  const liquidAssets = activePayment.filter(
    (a) => a.kind === 'asset' && !isNonLiquidAssetSubType(a.subType),
  );
  const liabilities = activePayment.filter((a) => a.kind === 'liability');

  const isCardMsg = CARD_CHARGE_HINT_RE.test(text);
  let matchedRule: (typeof BRAND_HINTS)[number] | null = null;
  let matchedAccount: AccountDto | null = null;

  for (const b of BRAND_HINTS) {
    if (!b.re.test(text)) continue;
    if (!matchedRule) matchedRule = b;
    const pool =
      b.preferLiability || (isCardMsg && b.label !== 'PayMe' && b.label !== 'AlipayHK' && b.label !== 'WeChat Pay HK' && b.label !== '八達通' && b.label !== 'Tap & Go 拍住賞' && b.label !== 'BoC Pay')
        ? [...liabilities, ...liquidAssets]
        : [...liquidAssets, ...liabilities];
    const hit =
      (b.institutionKey
        ? pool.find((a) => doesAccountMatchInstitutionKey(a, b.institutionKey, { allowParentFallback: false }))
        : undefined) ?? pool.find((a) => b.matchAccount.test(a.name));
    if (hit) {
      matchedAccount = hit;
      matchedRule = b;
      break;
    }
  }

  let account = matchedAccount;
  if (!account) {
    if (txKind === 'income') {
      account = liquidAssets.find((a) => a.subType === 'bank') ?? liquidAssets[0] ?? null;
    } else if (isCardMsg && liabilities.length > 0) {
      account = liabilities[0]!;
    } else {
      account = liquidAssets.find((a) => a.subType === 'bank') ?? liquidAssets[0] ?? liabilities[0] ?? null;
    }
  }

  // 轉帳目標（電子錢包自動轉帳／增值、八達通自動增值、信用卡還款）
  let counterAccount: AccountDto | null = null;
  if (txKind === 'transfer') {
    const destDef = WALLET_TRANSFER_DESTS.find((w) => w.re.test(text));
    if (destDef) {
      const destAcc =
        liquidAssets.find((a) =>
          doesAccountMatchInstitutionKey(a, destDef.key, { allowParentFallback: false }),
        ) ??
        liquidAssets.find(
          (a) =>
            (destDef.subType && a.subType === destDef.subType) || destDef.re.test(a.name),
        ) ??
        null;

      // 來源戶口優先揀與電子錢包不同的銀行／信用卡品牌
      let funding: AccountDto | null = null;
      for (const b of BRAND_HINTS) {
        if (b.institutionKey === destDef.key || !b.re.test(text)) continue;
        const pool =
          b.preferLiability || isCardMsg
            ? [...liabilities, ...liquidAssets]
            : [...liquidAssets, ...liabilities];
        const hit =
          (b.institutionKey
            ? pool.find(
                (a) =>
                  a.id !== destAcc?.id &&
                  doesAccountMatchInstitutionKey(a, b.institutionKey, { allowParentFallback: false }),
              )
            : undefined) ??
          pool.find((a) => a.id !== destAcc?.id && b.matchAccount.test(a.name));
        if (hit) {
          funding = hit;
          matchedRule = b;
          break;
        }
      }
      if (!funding) {
        funding =
          (isCardMsg ? liabilities[0] : null) ??
          liquidAssets.find((a) => a.id !== destAcc?.id && a.subType === 'bank') ??
          liquidAssets.find((a) => a.id !== destAcc?.id) ??
          null;
      }
      if (destAcc && funding) {
        account = funding;
        counterAccount = destAcc;
      } else if (funding) {
        account = funding;
      }
    } else if (/卡數|還款|card\s*payment/i.test(text) && liabilities.length > 0) {
      const bank = liquidAssets.find((a) => a.subType === 'bank') ?? liquidAssets[0] ?? null;
      if (bank) {
        account = bank;
        counterAccount = liabilities[0]!;
      }
    }
  }

  return {
    bankHint: matchedRule?.label ?? null,
    account,
    counterAccount,
  };
}

function isDuplicateOfVault(
  vault: LedgerVaultData,
  merchantName: string,
  amountCents: number,
  occurredAt: string,
  accountId: string | null,
): boolean {
  const targetDay = getHkDateKey(occurredAt);
  const targetMs = Date.parse(targetDay + 'T00:00:00Z');
  const normTarget = normalizeMerchantName(merchantName);

  for (const e of vault.entries) {
    if (e.txKind === 'adjustment' || e.amountCents !== amountCents) continue;
    const entryDay = getHkDateKey(e.occurredAt);
    const entryMs = Date.parse(entryDay + 'T00:00:00Z');
    const diffDays = Math.abs(Math.round((targetMs - entryMs) / 86_400_000));
    if (diffDays > 1) continue;

    const normEntry = normalizeMerchantName(e.merchantName);
    if (normTarget && normEntry && (normTarget === normEntry || normTarget.includes(normEntry) || normEntry.includes(normTarget))) {
      return true;
    }
    if (accountId && diffDays === 0 && e.lines.some((l) => l.accountId === accountId)) {
      return true;
    }
  }
  return false;
}

/**
 * 100% 本機離線解析單條香港銀行 SMS／電子錢包付款通知（嚴格攔截 OTP 驗證碼並即時去敏）。
 */
export function parseHkBankSmsMessage(
  rawText: string,
  vault: LedgerVaultData,
  options?: { now?: Date },
): SingleSmsParseResult {
  const normalized = normalizeSmsText(rawText);
  if (!normalized) return { status: 'non_tx' };
  if (isOtpOrNonTransactionSms(normalized)) return { status: 'otp' };

  const amt = extractCurrencyAndAmount(normalized);
  if (!amt) return { status: 'non_tx' };

  const now = options?.now ?? new Date();
  const txKind = detectTxKind(normalized);
  const occurredAt = extractOccurredAt(normalized, now);
  const { bankHint, account, counterAccount } = matchAccountsForSms(normalized, txKind, vault);
  const rawExtractedMerchant = extractMerchantName(normalized, txKind, bankHint);
  const stdSmsMerchant = standardizeMerchantAndBranch(rawExtractedMerchant);
  const merchantName = stdSmsMerchant.merchantName || rawExtractedMerchant;

  let expenseAccountId: string | null = null;
  let expenseAccountName: string | null = null;
  let revenueAccountId: string | null = null;

  const activeExpenses = vault.accounts.filter((a) => a.kind === 'expense' && a.isActive);
  if (txKind === 'expense' || txKind === 'refund') {
    const validIds = new Set(vault.accounts.filter((a) => a.isActive).map((a) => a.id));
    const learned = vault.learningMemory
      ? lookupLearningSuggestion(vault.learningMemory, merchantName, txKind, validIds)
      : null;

    if (learned?.expenseAccountId) {
      const acc = activeExpenses.find((a) => a.id === learned.expenseAccountId);
      if (acc) {
        expenseAccountId = acc.id;
        expenseAccountName = acc.name;
      }
    }
    if (!expenseAccountId) {
      const guessed = guessCategoryForStatementMerchant(
        merchantName,
        vault.merchantRules,
        activeExpenses,
        txKind,
        vault.learningMemory,
      );
      if (guessed.id) {
        expenseAccountId = guessed.id;
        expenseAccountName = guessed.name;
      } else {
        const uncat = activeExpenses.find((a) => a.name === SYSTEM_UNCAT_NAME) ?? activeExpenses[0];
        expenseAccountId = uncat?.id ?? null;
        expenseAccountName = uncat?.name ?? SYSTEM_UNCAT_NAME;
      }
    }
  } else if (txKind === 'income') {
    revenueAccountId = resolveRevenueAccountForIncome(merchantName, vault.accounts)?.id ?? null;
  }

  const isDuplicate = isDuplicateOfVault(
    vault,
    merchantName,
    amt.hkdCents,
    occurredAt,
    account?.id ?? null,
  );

  const rawRedactedPreview = redactPiiText(rawText.trim()).text.slice(0, 180);

  return {
    status: 'ok',
    transaction: {
      id: nextSmsId(),
      rawRedactedPreview,
      txKind,
      merchantName,
      amountCents: amt.hkdCents,
      originalCurrency: amt.currency,
      originalAmountCents: amt.originalAmountCents,
      fxRate: amt.fxRate,
      occurredAt,
      bankHint,
      suggestedAccountId: account?.id ?? null,
      suggestedAccountName: account?.name ?? null,
      suggestedCounterAccountId: counterAccount?.id ?? null,
      expenseAccountId,
      expenseAccountName,
      revenueAccountId,
      isDuplicate,
      selected: !isDuplicate,
    },
  };
}

const EWALLET_INSTITUTION_KEYS = new Set([
  'alipayhk',
  'payme',
  'wechat_pay_hk',
  'tap_and_go',
  'boc_pay',
]);

function isEwalletAccount(acc: AccountDto | undefined | null): boolean {
  if (!acc || acc.kind !== 'asset') return false;
  for (const key of EWALLET_INSTITUTION_KEYS) {
    if (doesAccountMatchInstitutionKey(acc, key, { allowParentFallback: false })) return true;
  }
  return /alipay|支付寶|payme|wechat|微信|tap\s*(?:&|and)\s*go|拍住賞|boc\s*pay/i.test(acc.name);
}

function isMultiLineWalletHistoryPaste(trimmed: string): boolean {
  if (/(?:來自.{1,30}的?收款|給.{1,30}的?過數)/.test(trimmed)) return true;
  if (/交易[紀記]錄/.test(trimmed) && /(?:申請匯出|收支總覽)/.test(trimmed)) return true;
  const amountLines = trimmed
    .split(/\r?\n/)
    .filter((l) => /^\s*[+-]?\s*(?:HKD|HK\$)\s*\d/i.test(l)).length;
  const shortDateTimeLines = trimmed
    .split(/\r?\n/)
    .filter((l) => /\b\d{1,2}\/\d{1,2}\s+[01]?\d:[0-5]\d\b/.test(l)).length;
  return amountLines >= 2 && shortDateTimeLines >= 2;
}

function annotateBankAutoDebitMatches(
  rows: ParsedHkSmsTransaction[],
  vault: LedgerVaultData,
): ParsedHkSmsTransaction[] {
  if (rows.length === 0) return rows;
  const matches = findFpsPassThroughMatches(
    vault.entries,
    rows.map((r) => ({
      id: r.id,
      occurredAt: r.occurredAt,
      merchantName: r.merchantName,
      amountCents: r.amountCents,
      txKind: r.txKind,
      expenseAccountId: r.expenseAccountId,
    })),
    { windowHours: 48 },
  ).upgradeTargetsByIncomingId;

  return rows.map((row) => {
    const matched = matches.get(row.id) ?? null;
    if (matched) {
      const bankAccName =
        matched.lines.find((l) => l.accountKind === 'asset' || l.accountKind === 'liability')
          ?.accountName ?? '銀行';
      return {
        ...row,
        isDuplicate: false,
        selected: true,
        matchedFpsUpgradeEntryId: matched.id,
        matchedFpsAccountName: bankAccName,
        matchedFpsMerchantName: matched.merchantName,
        possibleBankAutopay: false,
      };
    }
    const targetAcc = row.suggestedAccountId
      ? vault.accounts.find((a) => a.id === row.suggestedAccountId)
      : null;
    const possibleBankAutopay =
      row.txKind !== 'income' &&
      isEwalletAccount(targetAcc) &&
      targetAcc !== null &&
      targetAcc !== undefined &&
      targetAcc.balanceCents >= 0 &&
      row.amountCents > targetAcc.balanceCents;
    return {
      ...row,
      possibleBankAutopay: possibleBankAutopay || undefined,
    };
  });
}

/**
 * 批次解析多條貼上的銀行 SMS／付款通知，亦支援直接貼上 AlipayHK 多筆交易紀錄文字（自動以銀行月結單交叉標記自動轉帳）。
 */
export function parseHkBankSmsBatch(
  rawMultiText: string,
  vault: LedgerVaultData,
  options?: { now?: Date },
): ParsedHkSmsBatchResult {
  const trimmed = rawMultiText.trim();
  if (!trimmed) {
    return { rows: [], skippedOtpCount: 0, skippedNonTxCount: 0 };
  }

  // 若偵測為 AlipayHK／電子錢包「交易紀錄」多筆列表貼上（原況文字或複製），轉交多行卡片式解析器
  if (isMultiLineWalletHistoryPaste(trimmed)) {
    const activeExpenses = vault.accounts.filter((a) => a.kind === 'expense' && a.isActive);
    const activeAssets = vault.accounts.filter(
      (a) => a.isActive && a.kind === 'asset' && !isNonLiquidAssetSubType(a.subType),
    );
    const uncat = activeExpenses.find((a) => a.name === SYSTEM_UNCAT_NAME) ?? activeExpenses[0] ?? null;

    const ocrDraft = parseHkReceiptOrScreenshotOcrText(trimmed, {
      receiptKey: 'paste-batch',
      categories: activeExpenses.map((a) => ({ id: a.id, name: a.name })),
      accounts: vault.accounts,
      merchantRules: vault.merchantRules,
      learningMemory: vault.learningMemory,
      now: options?.now,
    });

    if (ocrDraft.batchItems && ocrDraft.batchItems.length >= 2) {
      const hintKey = inferInstitutionKeyFromText(ocrDraft.accountHint ?? 'AlipayHK') ?? 'alipayhk';
      const walletAcc =
        activeAssets.find((a) =>
          doesAccountMatchInstitutionKey(a, hintKey, { allowParentFallback: false }),
        ) ??
        activeAssets.find((a) => /alipay|支付寶/i.test(a.name)) ??
        activeAssets.find((a) => a.subType === 'bank') ??
        activeAssets[0] ??
        null;
      const bankAcc =
        activeAssets.find((a) => a.id !== walletAcc?.id && a.subType === 'bank') ??
        activeAssets.find((a) => a.id !== walletAcc?.id) ??
        null;

      const mapped: ParsedHkSmsTransaction[] = ocrDraft.batchItems
        .filter((item) => !item.isPaymentNotice)
        .map((item) => {
          const isIncome = item.txKind === 'income';
          const isTransfer = item.txKind === 'transfer';
          const resolvedExpId =
            item.txKind === 'expense' || item.txKind === 'refund'
              ? (item.suggestedExpenseAccountId || uncat?.id || null)
              : null;
          const resolvedExpName =
            item.txKind === 'expense' || item.txKind === 'refund'
              ? (item.suggestedExpenseAccountName || uncat?.name || SYSTEM_UNCAT_NAME)
              : null;
          const isDuplicate = isDuplicateOfVault(
            vault,
            item.merchantName,
            item.amountCents,
            item.occurredAt,
            walletAcc?.id ?? null,
          );
          return {
            id: nextSmsId(),
            rawRedactedPreview: redactPiiText(`${item.merchantName} · ${item.occurredAt.slice(0, 10)}`).text,
            txKind: item.txKind,
            merchantName: item.merchantName,
            amountCents: item.amountCents,
            originalCurrency: 'HKD',
            originalAmountCents: item.amountCents,
            fxRate: 1,
            occurredAt: item.occurredAt,
            bankHint: ocrDraft.accountHint ?? 'AlipayHK',
            suggestedAccountId: walletAcc?.id ?? null,
            suggestedAccountName: walletAcc?.name ?? null,
            suggestedCounterAccountId: isTransfer ? (bankAcc?.id ?? null) : null,
            expenseAccountId: resolvedExpId,
            expenseAccountName: resolvedExpName,
            revenueAccountId: isIncome
              ? (resolveRevenueAccountForIncome(item.merchantName, vault.accounts)?.id ?? null)
              : null,
            isDuplicate,
            selected: !isDuplicate,
          };
        });

      return {
        rows: annotateBankAutoDebitMatches(mapped, vault),
        skippedOtpCount: 0,
        skippedNonTxCount: 0,
      };
    }
  }

  let chunks = trimmed
    .split(/\n\s*\n+/)
    .map((c) => c.trim())
    .filter(Boolean);

  if (chunks.length === 1) {
    const lines = trimmed
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length >= 2) {
      chunks = lines;
    }
  }

  const rows: ParsedHkSmsTransaction[] = [];
  let skippedOtpCount = 0;
  let skippedNonTxCount = 0;

  for (const chunk of chunks) {
    const res = parseHkBankSmsMessage(chunk, vault, options);
    if (res.status === 'ok') {
      rows.push(res.transaction);
    } else if (res.status === 'otp') {
      skippedOtpCount += 1;
    } else {
      skippedNonTxCount += 1;
    }
  }

  return {
    rows: annotateBankAutoDebitMatches(rows, vault),
    skippedOtpCount,
    skippedNonTxCount,
  };
}
