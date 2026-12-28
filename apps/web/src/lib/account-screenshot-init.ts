import {
  detectHkAppHomeScreenFingerprint,
  detectHkBankFromAccountClearingCode,
  doesAccountMatchInstitutionKey,
  getHkInstitutionByKey,
  HK_INSTITUTIONS,
  inferInstitutionKeyFromText,
  type AccountDto,
  type AccountSubType,
} from '@ledgerflow/shared';
import { api } from './api';
import {
  collapseCjkOcrSpaces,
  extractImageTextLocally,
} from './local-ocr';
import { redactPiiText } from './pii-redact';
import {
  listCustomScreenshotRules,
  matchCustomScreenshotRule,
  type CustomScreenshotRule,
} from './screenshot-rules';

export type EditableAccountSubType = Exclude<AccountSubType, 'adjustment'>;

export interface AccountScreenshotDraft {
  id: string;
  selected: boolean;
  sourceLabel: string;
  name: string;
  kind: 'asset' | 'liability';
  subType: EditableAccountSubType;
  currency: string;
  icon: string;
  /** 穩定機構代碼（改名後仍自動對齊） */
  institutionKey?: string | null;
  /** 資產為現有可用餘額；信用卡為現時未還欠款／已用額度（港仙／原幣分，信用卡必 >= 0） */
  balanceCents: number;
  /** 僅信用卡適用：總信用額度（分） */
  creditLimitCents: number | null;
  /** 僅信用卡適用：可用信用額（供交叉核對／推算） */
  availableCreditCents: number | null;
  derivedFromLimitMinusAvailable?: boolean;
  action: 'create' | 'update';
  matchedAccountId: string | null;
  confidence: 'high' | 'medium' | 'low';
  warnings: string[];
  /** 已透過 redactPiiText 去除敏感資訊之辨識摘要 */
  redactedSnippet: string;
}

export interface RedactedScreenshotText {
  sourceLabel: string;
  text: string;
  redactions: number;
  tags: string[];
}

export interface AccountScreenshotBatchResult {
  drafts: AccountScreenshotDraft[];
  redactedTexts: RedactedScreenshotText[];
  totalRedactions: number;
  originalImagesDiscarded: true;
}

export interface ApplyScreenshotAccountSetupResult {
  createdCount: number;
  updatedCount: number;
  lockedCount: number;
  affectedAccountIds: string[];
}

interface BrandRule {
  key?: string;
  re: RegExp;
  label: string;
  kind: 'asset' | 'liability';
  subType: EditableAccountSubType;
  icon: string;
  /** 若為銀行母品牌，子戶口可繼承此簡稱 */
  shortBrand?: string;
}

// 統一由全港機構規則庫 @ledgerflow/shared 產生（順序：特定信用卡 > 電子錢包/券商/定期 > 銀行/數字銀行）
const HK_CREDIT_CARD_RULES: BrandRule[] = HK_INSTITUTIONS.filter(
  (r) => r.group === 'credit_card',
).map((r) => ({
  key: r.key,
  re: r.matchPattern,
  label: r.label,
  kind: 'liability',
  subType: 'credit_card',
  icon: r.icon,
  shortBrand: r.shortBrand,
}));

const HK_WALLET_AND_ASSET_RULES: BrandRule[] = [
  ...HK_INSTITUTIONS.filter((r) => r.group === 'ewallet' || r.group === 'broker').map((r) => ({
    key: r.key,
    re: r.matchPattern,
    label: r.label,
    kind: r.defaultKind,
    subType: r.defaultSubType,
    icon: r.icon,
    shortBrand: r.shortBrand,
  })),
  { re: /定期存款|time\s*deposit|fixed\s*deposit/i, label: '定期存款', kind: 'asset', subType: 'time_deposit', icon: '🏛️' },
  { re: /股票|\betf\b|證券|投資組合|投資戶口|securities/i, label: '投資戶口', kind: 'asset', subType: 'investment', icon: '📈' },
];

const HK_BANK_RULES: BrandRule[] = [
  { key: 'hsbc', re: /\bhsbc\s*one\b/i, label: 'HSBC One', kind: 'asset', subType: 'bank', icon: '🏦', shortBrand: 'HSBC' },
  ...HK_INSTITUTIONS.filter(
    (r) =>
      (r.group === 'retail_bank' || r.group === 'digital_bank') &&
      !r.screenshotOnlyWhenExplicit,
  ).map((r) => ({
    key: r.key,
    re: r.matchPattern,
    label: r.label,
    kind: r.defaultKind,
    subType: r.defaultSubType,
    icon: r.icon,
    shortBrand: r.shortBrand,
  })),
];

const CARD_GENERIC_HEADING_RE = /信用卡|credit\s*card|mastercard|\bvisa\b|unionpay|銀聯|\bamex\b/i;
const EXPLICIT_CREDIT_CARD_HEADING_RE = /信用卡|credit\s*card|\bamex\b/i;
const NETWORK_ONLY_CARD_RE = /^(?:visa|mastercard|unionpay|銀聯)$/i;
const DEBIT_CARD_GUARD_RE =
  /(?:za\s*card|debit\s*card|visa\s*debit|mastercard\s*debit|扣[賬帳]卡|提款卡|atm\s*card|welab\s*debit)/i;
const SUB_ACCOUNT_HEADING_RE = /(?:儲蓄|往來|活期|綜合理財|支票|外幣)(?:戶口|帳戶|賬戶|存款)|savings\s*(?:account)?|current\s*(?:account)?|checking\s*(?:account)?/i;

const CARD_AVAILABLE_LABEL_RE =
  /(?:可用信用額度?|剩餘信用額度?|尚餘信用額|可用額度|available\s*credit(?:\s*limit)?|available\s*limit|remaining\s*credit)/i;
const CARD_USED_LABEL_RE =
  /(?:現時結欠|總結欠|本期結欠|月結單結欠|未還金額|未還欠款|已用信用額度?|已用額度|尚欠|應付結欠|結欠|欠款|current\s*balance|statement\s*balance|outstanding(?:\s*balance)?|amount\s*due|balance\s*due|total\s*due|used\s*credit)/i;
const CARD_LIMIT_LABEL_RE =
  /(?:總?信用額度?|信貸限額|信用限額|核准信用額|credit\s*limit|total\s*limit|card\s*limit)/i;

const ASSET_BALANCE_LABEL_RE =
  /(?:可用餘額|戶口結餘|帳戶結餘|賬戶結餘|戶口總結餘|帳戶總結餘|賬戶總結餘|總結餘|總餘額|我的餘額|總存款|存款總值|存款總額|資產總值|綜合理財總值|港幣總結餘|港元總結餘|港幣等值|港元等值|存款結餘|錢包餘額|零錢|餘額|結餘|總資產淨值|總資產|總市值|市值|現值|活期存款|儲蓄存款|available\s*balance|account\s*balance|ledger\s*balance|total\s*balance|total\s*assets|total\s*deposits|\bbalance\b)/i;

const TOTAL_SUMMARY_BALANCE_RE =
  /(?:總結餘|總餘額|總資產|資產總值|總存款|存款總值|存款總額|港幣總結餘|港元總結餘|綜合理財總值|帳戶總結餘|賬戶總結餘|戶口總結餘|total\s+assets|total\s+balance|total\s+deposits)/i;

const AVAILABLE_BALANCE_LABEL_RE = /(?:可用餘額|可用結餘|available\s*balance)/i;
const LEDGER_BALANCE_LABEL_RE = /(?:[賬帳]面餘額|[賬帳]面結餘|ledger\s*balance)/i;
const DETAIL_TX_HISTORY_FOOTER_RE =
  /^(?:最近交易[紀記]錄|最新交易[紀記]錄|您沒有最近交易[紀記]錄|暫無交易[紀記]錄|recent\s+transactions?)\b/i;

const IGNORE_TRAP_LINE_RE =
  /(?:最低還款|minimum\s*payment|min\.?\s*pay|回贈|獎賞錢|reward\s*cash|cashback|points|積分|a\.?\s*point|截數日|到期日|還款日|statement\s*date|due\s*date|年利率|實際年利率|%?\s*p\.a\.|\bapr\b|電話|tel\b|熱線|hotline|優惠券|折扣券|禮券|現金券|消費券|穩定幣券?|消費賺回贈|至抵優惠|即慳|兼賺|\brchkd\b|策劃人生|立減金|可領取補貼|領取補貼|尚未領取|未領取補貼|補貼金額|好賞嘟積分|\+fun\s*dollars?|fun\s*dollars?|分期萬應錢|易達錢|中銀分期易|卡數一筆清|za\s*coin|百萬勁抽|加息券|推薦獎賞|開戶獎賞|現金套現|可借高達|coupon|voucher|用戶專屬|立即領取|立即登記|立即申請|立即參加|倍分|印花|返現|立減|狂歡減|推廣|獎賞|扭蛋|抽獎|昨日收益|今日收益|累計收益|七日年化|萬份收益|年度[賬帳]單|拎福利|查年度|信用卡還款|申請信用卡|繳費服務|購買禮券|兌換禮券|領取禮券|北上消費|本港生活|為你推薦|收\s*\/\s*付款|a\+\s*rewards|搶利是|派利是|電子利是|推薦朋友|推薦親友|推薦碼|迎新|萬應錢|私人貸款|稅務貸款|分期貸款|za\s*loan|貸款高達|貸款額|自動增值|轉數快增值|交通(?:費用)?補貼|好賞嘟|開立定期賞|現金回贈高達|高達\s*(?:HK\$|HKD|\$))/i;

// 錢包／銀行首頁常見捷徑按鈕、分頁標籤與促銷橫額（絕不可觸發建立新帳戶或誤判為信用卡）
const UI_SHORTCUT_OR_PROMO_LINE_RE =
  /(?:信用卡\s*還款|申請信用卡|銀聯.*學費|學費.*倍|繳費服務|旅行\+|查看全部|北上消費|本港生活|為你推薦|收\s*\/\s*付款|收付款|過數|掃描|掃描付款|跨境匯款|內地消費|轉[賬帳]至銀行|我的|入錢|購買禮券|兌換禮券|領取禮券|查年度[賬帳]單|拎福利|a\+\s*rewards|a\.?\s*point|優惠券|折扣券|禮券|現金券|消費券|穩定幣券?|消費賺回贈|至抵優惠|即慳|兼賺|\brchkd\b|策劃人生|wep?points|內地遊|內地團購外賣|拼多多|限時推廣|優惠專區|搭車碼|滴滴出行|生活服務|資金服務|交通出行|電訊繳費|生活繳費|收款[賬帳]戶|轉數快收款[賬帳]戶|餘額明細|身份認證|立減金|可領取補貼|領取補貼|尚未領取|未領取補貼|補貼金額|好賞嘟積分|\+fun\s*dollars?|fun\s*dollars?|分期萬應錢|易達錢|中銀分期易|卡數一筆清|za\s*coin|百萬勁抽|加息券|推薦獎賞|開戶獎賞|現金套現|可借高達|coupon|voucher|用戶專屬|立即領取|立即登記|立即申請|立即參加|倍分|印花|返現|立減|狂歡減|推廣|獎賞|扭蛋|抽獎|昨日收益|今日收益|累計收益|搶利是|派利是|電子利是|推薦朋友|推薦親友|推薦碼|迎新|萬應錢|私人貸款|稅務貸款|分期貸款|za\s*loan|貸款高達|貸款額|自動增值|轉數快增值|交通(?:費用)?補貼|好賞嘟|開立定期賞|現金回贈高達|實際年利率|高達\s*(?:HK\$|HKD|\$))/i;

// 促銷標籤鄰近關鍵字：若前後 3 行出現這些詞，獨立的 HKD10／-$25 多屬優惠券或角標
const PROMO_ADJACENT_RE =
  /(?:優惠券|折扣券|禮券|現金券|消費券|穩定幣券?|消費賺回贈|至抵優惠|即慳|兼賺|\brchkd\b|策劃人生|立減金|可領取補貼|領取補貼|尚未領取|未領取補貼|補貼金額|好賞嘟積分|\+fun\s*dollars?|fun\s*dollars?|分期萬應錢|易達錢|中銀分期易|卡數一筆清|za\s*coin|百萬勁抽|加息券|推薦獎賞|開戶獎賞|現金套現|可借高達|coupon|voucher|用戶專屬|立即領取|倍分|返現|立減|狂歡減|獎賞|中移動|交通|a\+\s*rewards|搶利是|派利是|電子利是|推薦朋友|推薦親友|推薦碼|迎新|貸款|自動增值|扭蛋|抽獎|1\/1|為你推薦|查看全部|淘寶|apple\s*pay|北上消費|信用卡\s*還款)/i;

// 首頁浮動按鈕／圖示 OCR 雜訊（掃描「總餘額 HKD」下一行金額時可略過）
const BALANCE_GAP_NOISE_RE =
  /^(?:入錢|轉入|存入|增值|提取|轉出|隱藏|顯示|hkd|hk\$|港幣|港元|港幣等值|港元等值|折合港幣|等值港元|約等於|≈|昨日收益.*|今日收益.*|累計收益.*|a\.?\s*point.*|a\+\s*rewards.*|[©®@•·|｜/\\<>()[\]{}oO0一\-+*=]+)$/i;

// 僅出現於錢包首頁「圖示捷徑列」而非真正帳戶標題的詞（除非同一行含金額或餘額字樣）
const WALLET_MENU_ONLY_HINT_RE = /^(?:匯款|螞蟻銀行|淘寶|apple\s*pay)$/i;

function isPromoAdjacentAmountLine(lines: string[], idx: number): boolean {
  const cur = lines[idx] ?? '';
  if (!cur) return false;
  if (ASSET_BALANCE_LABEL_RE.test(cur)) return false;
  const prev = lines[idx - 1] ?? '';
  // 若緊接於明確「餘額／總餘額／銀包餘額」標題之後，絕不視為優惠券金額（防止 PayMe HK$865.50 鄰近搶利是列被誤濾）
  if (prev && ASSET_BALANCE_LABEL_RE.test(prev)) return false;
  const isCompactPromoMoney =
    /^(?:[+-]?\s*(?:HKD|HK\$|\$)\s*\d{1,4}(?:\.\d{1,2})?)$/i.test(cur.trim()) ||
    /^-\s*(?:HKD|HK\$|\$)\s*\d{1,4}(?:\.\d{1,2})?$/i.test(cur.trim());
  if (!isCompactPromoMoney) return false;
  for (let offset = -3; offset <= 3; offset += 1) {
    if (offset === 0) continue;
    const neighbor = lines[idx + offset];
    if (neighbor && PROMO_ADJACENT_RE.test(neighbor)) return true;
  }
  return false;
}

function hasExplicitWalletOrBankBalanceLine(line: string): boolean {
  return (
    ASSET_BALANCE_LABEL_RE.test(line) &&
    HK_WALLET_AND_ASSET_RULES.some((r) => r.re.test(line))
  );
}

function isNoiseOrPromoLine(lines: string[], idx: number): boolean {
  const line = lines[idx] ?? '';
  if (!line) return true;
  if (hasExplicitWalletOrBankBalanceLine(line)) return false;
  // 明確「我的餘額／餘額／總結餘」標題即使與「我的」「收付款」字眼同行亦必須保留（防止 WeChat Pay HK 降級為 medium 信心）
  if (
    ASSET_BALANCE_LABEL_RE.test(line) &&
    !/(?:優惠券|折扣券|禮券|現金券|消費券|穩定幣券?|立減金|可領取補貼|領取補貼|補貼金額|獎賞錢|萬應錢|易達錢|貸款|高達|昨日收益|今日收益|累計收益|最低還款|信用額度)/.test(
      line,
    )
  ) {
    return false;
  }
  if (IGNORE_TRAP_LINE_RE.test(line)) return true;
  if (UI_SHORTCUT_OR_PROMO_LINE_RE.test(line)) return true;
  if (isPromoAdjacentAmountLine(lines, idx)) return true;
  return false;
}

const CURRENCY_PATTERNS: Array<{ re: RegExp; code: string }> = [
  { re: /\b(?:USD|US\$)\b|美元|美金/i, code: 'USD' },
  { re: /\b(?:JPY|JP¥)\b|日圓|日元|¥/i, code: 'JPY' },
  { re: /\b(?:CNY|RMB|CNH)\b|人民幣/i, code: 'CNY' },
  { re: /\b(?:GBP|£)\b|英鎊/i, code: 'GBP' },
  { re: /\b(?:EUR|€)\b|歐元|歐羅/i, code: 'EUR' },
  { re: /\b(?:SGD|S\$)\b|坡幣|新加坡元/i, code: 'SGD' },
  { re: /\b(?:AUD|A\$)\b|澳元/i, code: 'AUD' },
  { re: /\b(?:HKD|HK\$)\b|港元|港幣/i, code: 'HKD' },
];

const GENERIC_STARTER_NAMES = new Set(['銀行戶口', '信用卡', '現金', '其他帳戶']);

let draftSeq = 1;
function nextDraftId(): string {
  draftSeq += 1;
  return `ss-${Date.now().toString(36)}-${draftSeq}`;
}

function normalizeNameForMatch(name: string): string {
  return name
    .toLowerCase()
    .replace(/\[(?:card|acct|octopus_no|hkid|phone|email|address|name|passport|fps_id)\]/gi, ' ')
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '')
    .trim();
}

export function sanitizeAccountName(raw: string): string {
  const cleaned = raw
    .replace(/\[(?:card|acct|octopus_no|hkid|phone|email|address|name|passport|fps_id)\]/gi, '')
    .replace(/\([^)]*[*Xx]{2,}[^)]*\)/g, '')
    .replace(/\*{2,}\s*\d{2,6}/g, '')
    .replace(/\b\d{4}[-\s*Xx]+\d{4}\b/g, '')
    .replace(/(?<!\d)\d{4}\s?\d{4}\s*[(\uff08]\d[)\uff09]/g, '')
    .replace(/(?<!\d)\d{7,}(?!\d)/g, '')
    .replace(/尾號\s*\d{4}/g, '')
    .replace(/[()（）]+$/g, '')
    .replace(/^[()（）\s•·]+/, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return cleaned.slice(0, 40);
}

/**
 * 將含幣種、千分位、可選小數點與正負號的金額文字轉換為整數分（如 HK$50,000 → 5_000_000，絕不誤當 500）。
 */
function parseMoneyTokenToCents(raw: string): number | null {
  const normalized = raw.replace(/[−–—]/g, '-').trim();
  if (!normalized) return null;
  const neg = /^-/.test(normalized) || /\(.*\)/.test(normalized);
  const numPart = normalized.replace(/^[+-]/, '').replace(/[(),\s]/g, '');
  if (!/^\d+(?:\.\d{1,2})?$/.test(numPart)) return null;
  const [intStr, fracStr = ''] = numPart.split('.');
  const cents = Number(intStr) * 100 + Number((fracStr + '00').slice(0, 2));
  if (!Number.isSafeInteger(cents)) return null;
  return neg ? -cents : cents;
}

/**
 * 從單行文字提取最可信的金額（優先有明確幣種前綴，其次千分位或小數點）。
 */
function extractMoneyFromLine(
  line: string,
  options?: { allowPlainInteger?: boolean },
): { cents: number; hasCurrencyPrefix: boolean; currency: string | null } | null {
  const s = line.replace(/[−–—]/g, '-').trim();
  if (!s) return null;
  // 忽略純時間／電量行（如 19:28、98%）
  if (/^\d{1,2}:\d{2}(?::\d{2})?$/.test(s) || /^\d{1,3}%$/.test(s)) return null;
  // 忽略純日期行
  if (/^(?:20\d{2}[/.-]\d{1,2}[/.-]\d{1,2}|\d{1,2}[/.-]\d{1,2}[/.-]20\d{2})$/.test(s)) return null;

  // 1) 有明確幣種標記（英文幣種代碼須有詞界線，避免「RCHKD 10」誤當「HKD 10」）
  const curRe =
    /([+-]?)\s*(HK\$|US\$|JP¥|S\$|A\$|港元|港幣|£|€|¥|\$|\b(?:HKD|USD|JPY|CNY|RMB|CNH|GBP|EUR|SGD|AUD)\b)\s*([+-]?\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?|[+-]?\d+(?:\.\d{1,2})?)/i;
  const cm = curRe.exec(s);
  if (cm) {
    const signStr = cm[1] === '-' || cm[3]!.startsWith('-') ? '-' : '';
    const cents = parseMoneyTokenToCents(signStr + cm[3]!.replace(/^[+-]/, ''));
    if (cents !== null) {
      const token = cm[2]!.toUpperCase();
      let detectedCur = 'HKD';
      if (token === 'USD' || token === 'US$') detectedCur = 'USD';
      else if (token === 'JPY' || token === 'JP¥' || token === '¥') detectedCur = 'JPY';
      else if (token === 'CNY' || token === 'RMB' || token === 'CNH') detectedCur = 'CNY';
      else if (token === 'GBP' || token === '£') detectedCur = 'GBP';
      else if (token === 'EUR' || token === '€') detectedCur = 'EUR';
      else if (token === 'SGD' || token === 'S$') detectedCur = 'SGD';
      else if (token === 'AUD' || token === 'A$') detectedCur = 'AUD';
      return { cents, hasCurrencyPrefix: true, currency: detectedCur };
    }
  }

  // 2) 無幣種前綴但有千分位或 2 位小數（如 50,000.00 / 4,280 / 348.50）
  const fmtRe = /(^|[^\d/.-])([+-]?\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|[+-]?\d+\.\d{2})(?![\d.%/-])/;
  const fm = fmtRe.exec(s);
  if (fm) {
    const cents = parseMoneyTokenToCents(fm[2]!);
    if (cents !== null) {
      return { cents, hasCurrencyPrefix: false, currency: null };
    }
  }

  // 3) 標籤後方純整數（如 信用額度 50000）
  if (options?.allowPlainInteger) {
    const intRe = /(^|[^\d/.-])([+-]?\d{2,9})(?![\d.%:/-])/;
    const im = intRe.exec(s);
    if (im) {
      const rawInt = im[2]!;
      // 避開疑似年份（2024–2030）單獨出現在無前綴位置
      if (!/^(?:202\d|2030)$/.test(rawInt)) {
        const cents = parseMoneyTokenToCents(rawInt);
        if (cents !== null) {
          return { cents, hasCurrencyPrefix: false, currency: null };
        }
      }
    }
  }

  return null;
}

function detectRuleOnLine(line: string): BrandRule | null {
  for (const r of HK_CREDIT_CARD_RULES) {
    if (r.re.test(line)) return r;
  }
  for (const r of HK_WALLET_AND_ASSET_RULES) {
    if (r.re.test(line)) return r;
  }
  for (const r of HK_BANK_RULES) {
    if (r.re.test(line)) return r;
  }
  return null;
}

function detectCurrencyOnBlock(lines: string[]): string {
  const joined = lines.join(' ');
  for (const p of CURRENCY_PATTERNS) {
    if (p.re.test(joined)) return p.code;
  }
  return 'HKD';
}

export function matchExistingAccount(
  candidate: {
    name: string;
    kind: 'asset' | 'liability';
    subType: EditableAccountSubType;
    currency: string;
    institutionKey?: string | null;
  },
  existingAccounts: AccountDto[],
): AccountDto | null {
  const active = existingAccounts.filter((a) => a.isActive && a.kind === candidate.kind);
  const candCurrency = candidate.currency.toUpperCase();

  // 1) 最優先：穩定 institutionKey 精確匹配（用戶改名為「買餸錢包」「出糧戶口」仍 100% 對齊）
  if (candidate.institutionKey) {
    const exactKeyHit = active.find(
      (a) =>
        a.currency.toUpperCase() === candCurrency &&
        doesAccountMatchInstitutionKey(a, candidate.institutionKey, {
          allowParentFallback: false,
        }),
    );
    if (exactKeyHit) return exactKeyHit;

    // 2) 若截圖只辨識出母銀行而同幣種同性質僅有一個子卡／帳戶，才做安全對齊（不與定期存款混配）
    const parentRule = getHkInstitutionByKey(candidate.institutionKey);
    if (parentRule && !parentRule.parentKey) {
      const parentHits = active.filter(
        (a) =>
          a.currency.toUpperCase() === candCurrency &&
          a.subType === candidate.subType &&
          doesAccountMatchInstitutionKey(a, candidate.institutionKey, {
            allowParentFallback: true,
          }),
      );
      if (parentHits.length === 1) return parentHits[0]!;
    }
  }

  const candNorm = normalizeNameForMatch(candidate.name);
  if (!candNorm) return null;

  // 3) 完全同名（忽略大小寫與符號）
  const exact = active.find((a) => normalizeNameForMatch(a.name) === candNorm);
  if (exact) return exact;

  // 4) 強品牌與子字串回退（兼容舊有未綁定 institutionKey 的帳戶）
  const brandKeys: Array<{ re: RegExp; matchExisting: RegExp }> = [
    { re: /\bpayme\b/i, matchExisting: /\bpayme\b/i },
    { re: /\balipay|支付寶/i, matchExisting: /\balipay|支付寶/i },
    { re: /wechat|微信/i, matchExisting: /wechat|微信/i },
    { re: /octopus|八達通/i, matchExisting: /octopus|八達通/i },
    { re: /tap\s*(?:&|and)\s*go|拍住賞/i, matchExisting: /tap\s*(?:&|and)\s*go|拍住賞/i },
    { re: /\bboc\s*pay\b/i, matchExisting: /\bboc\s*pay\b/i },
  ];
  for (const bk of brandKeys) {
    if (bk.re.test(candidate.name)) {
      const hit = active.find(
        (a) => a.currency.toUpperCase() === candCurrency && bk.matchExisting.test(a.name),
      );
      if (hit) return hit;
    }
  }

  for (const acc of active) {
    if (GENERIC_STARTER_NAMES.has(acc.name.trim())) continue;
    if (acc.currency.toUpperCase() !== candCurrency) continue;
    if (acc.subType !== candidate.subType) continue;
    const exNorm = normalizeNameForMatch(acc.name);
    if (exNorm.length >= 4 && (candNorm.includes(exNorm) || exNorm.includes(candNorm))) {
      return acc;
    }
  }

  return null;
}

interface RawAccountBlock {
  lines: string[];
  rule: BrandRule | null;
  headingLine: string | null;
  isCardHint: boolean;
}

function isNewAccountHeadingLine(line: string, topBankShortBrand: string | null): {
  isHeading: boolean;
  rule: BrandRule | null;
  isCardHint: boolean;
} {
  // 若同一行包含明確電子錢包／銀行「餘額」標籤（例如 Tesseract 把「A. Point」與「AlipayHK 餘額 | Ant Bank 活期」併成同行），優先視為帳戶標題
  if (hasExplicitWalletOrBankBalanceLine(line)) {
    const matchedWallet = HK_WALLET_AND_ASSET_RULES.find((r) => r.re.test(line)) ?? null;
    if (matchedWallet) {
      return { isHeading: true, rule: matchedWallet, isCardHint: false };
    }
  }

  // 略過首頁捷徑按鈕／優惠券／收益雜訊（例如「信用卡還款」、「銀聯：學費10倍分」、「HKD10優惠券」）
  if (
    CARD_AVAILABLE_LABEL_RE.test(line) ||
    CARD_USED_LABEL_RE.test(line) ||
    CARD_LIMIT_LABEL_RE.test(line) ||
    ASSET_BALANCE_LABEL_RE.test(line) ||
    IGNORE_TRAP_LINE_RE.test(line) ||
    UI_SHORTCUT_OR_PROMO_LINE_RE.test(line) ||
    WALLET_MENU_ONLY_HINT_RE.test(line.trim())
  ) {
    return { isHeading: false, rule: null, isCardHint: false };
  }

  const trimmed = line.trim();
  if (DEBIT_CARD_GUARD_RE.test(trimmed)) {
    return { isHeading: false, rule: null, isCardHint: false };
  }
  if (NETWORK_ONLY_CARD_RE.test(trimmed)) {
    return { isHeading: false, rule: null, isCardHint: false };
  }

  const rule = detectRuleOnLine(line);
  if (rule) {
    return { isHeading: true, rule, isCardHint: rule.kind === 'liability' };
  }

  if (EXPLICIT_CREDIT_CARD_HEADING_RE.test(line) && line.length <= 48) {
    return { isHeading: true, rule: null, isCardHint: true };
  }

  if (CARD_GENERIC_HEADING_RE.test(line) && line.length <= 48 && !DEBIT_CARD_GUARD_RE.test(line)) {
    return { isHeading: true, rule: null, isCardHint: true };
  }

  if (SUB_ACCOUNT_HEADING_RE.test(line) && line.length <= 36) {
    return {
      isHeading: true,
      rule: topBankShortBrand
        ? {
            re: /.*/,
            label: `${topBankShortBrand} 儲蓄戶口`,
            kind: 'asset',
            subType: 'bank',
            icon: '🏦',
            shortBrand: topBankShortBrand,
          }
        : null,
      isCardHint: false,
    };
  }

  return { isHeading: false, rule: null, isCardHint: false };
}

function blockHasMonetaryOrFieldSignal(lines: string[]): boolean {
  return lines.some(
    (l, idx) =>
      !isNoiseOrPromoLine(lines, idx) &&
      (CARD_AVAILABLE_LABEL_RE.test(l) ||
        CARD_USED_LABEL_RE.test(l) ||
        CARD_LIMIT_LABEL_RE.test(l) ||
        ASSET_BALANCE_LABEL_RE.test(l) ||
        Boolean(extractMoneyFromLine(l))),
  );
}

function parseSingleBlock(
  block: RawAccountBlock,
  options: {
    sourceLabel: string;
    topBankShortBrand: string | null;
    existingAccounts: AccountDto[];
  },
): { draft: AccountScreenshotDraft; hasTotalSummarySignal: boolean } | null {
  const { lines, rule } = block;
  if (lines.length === 0) return null;

  // 先識別是否為明確信用卡品牌／電子錢包／扣帳卡，並排除捷徑／促銷行與 VISA/Mastercard 扣帳卡角標對信用卡判斷的干擾
  const hasExplicitCardBrand =
    rule?.kind === 'liability' && HK_CREDIT_CARD_RULES.some((r) => r.label === rule.label);
  const hasExplicitWalletRule =
    rule?.kind === 'asset' && (rule.subType === 'ewallet' || rule.subType === 'octopus');
  const signalLines = lines.filter((l, i) => !isNoiseOrPromoLine(lines, i));
  const hasCardFieldLabels = signalLines.some(
    (l) =>
      CARD_LIMIT_LABEL_RE.test(l) ||
      CARD_AVAILABLE_LABEL_RE.test(l) ||
      CARD_USED_LABEL_RE.test(l),
  );
  const hasAssetBalanceLabel = signalLines.some((l) => ASSET_BALANCE_LABEL_RE.test(l));
  const hasDebitCardSignal = signalLines.some((l) => DEBIT_CARD_GUARD_RE.test(l));
  const hasExplicitCreditHeading = signalLines.some((l) =>
    EXPLICIT_CREDIT_CARD_HEADING_RE.test(l),
  );

  // ZA Card／Debit Card 在沒有「信用額度／可用額／結欠」欄位時一律視為銀行資產戶口（而非空白信用卡）
  const isDebitOverride = hasDebitCardSignal && !hasCardFieldLabels;
  const isCard = hasCardFieldLabels
    ? true
    : isDebitOverride
      ? false
      : hasExplicitCardBrand
        ? true
        : hasExplicitWalletRule || (rule?.kind === 'asset' && hasAssetBalanceLabel)
          ? false
          : block.isCardHint || hasExplicitCreditHeading;

  const effectiveRule: BrandRule | null =
    !isCard && rule?.kind === 'liability'
      ? rule.key === 'za_card'
        ? {
            key: 'za_bank',
            re: /\bza\s*bank\b|\bza\s*card\b|眾安/i,
            label: 'ZA Bank',
            kind: 'asset',
            subType: 'bank',
            icon: '🏦',
            shortBrand: 'ZA',
          }
        : null
      : rule;

  const kind: 'asset' | 'liability' = isCard ? 'liability' : 'asset';
  let subType: EditableAccountSubType = isCard
    ? 'credit_card'
    : (effectiveRule?.subType ?? 'bank');
  let icon = isCard ? '💳' : (effectiveRule?.icon ?? '🏦');

  // 決定乾淨帳戶名稱（不含卡號、戶口號、PII）
  let name = effectiveRule?.label ?? '';
  if (isCard && (!effectiveRule || effectiveRule.kind !== 'liability')) {
    const cleanHeading = block.headingLine ? sanitizeAccountName(block.headingLine) : '';
    if (cleanHeading && cleanHeading.length >= 3 && !/^[0-9\s:]+$/.test(cleanHeading)) {
      name =
        options.topBankShortBrand && !cleanHeading.toLowerCase().includes(options.topBankShortBrand.toLowerCase())
          ? sanitizeAccountName(`${options.topBankShortBrand} ${cleanHeading}`)
          : cleanHeading;
    } else if (options.topBankShortBrand) {
      name = `${options.topBankShortBrand} 信用卡`;
    } else {
      name = '新信用卡';
    }
  } else if (!isCard && rule?.subType === 'time_deposit' && options.topBankShortBrand) {
    if (!rule.label.includes(options.topBankShortBrand)) {
      name = `${options.topBankShortBrand} 定期存款`;
    }
  } else if (!isCard && !name) {
    const cleanHeading = block.headingLine ? sanitizeAccountName(block.headingLine) : '';
    name =
      cleanHeading && cleanHeading.length >= 2
        ? options.topBankShortBrand && !cleanHeading.toLowerCase().includes(options.topBankShortBrand.toLowerCase())
          ? sanitizeAccountName(`${options.topBankShortBrand} ${cleanHeading}`)
          : cleanHeading
        : options.topBankShortBrand
          ? `${options.topBankShortBrand} 戶口`
          : '新銀行戶口';
  }
  name = sanitizeAccountName(name) || (isCard ? '新信用卡' : '新銀行戶口');

  const currency = detectCurrencyOnBlock(lines);
  const warnings: string[] = [];

  // 逐行掃描標籤與數值（支援同行與下一行數值，保留貨幣前綴與小數點精確度供優先排序）
  type MoneyMatchMeta = {
    cents: number;
    hasCurrencyPrefix: boolean;
    hasDecimals: boolean;
  };
  let usedBalanceCents: number | null = null;
  let creditLimitCents: number | null = null;
  let availableCreditCents: number | null = null;
  let availableBalanceMatch: MoneyMatchMeta | null = null;
  let assetBalanceMatch: MoneyMatchMeta | null = null;
  let totalSummaryBalanceMatch: MoneyMatchMeta | null = null;
  let fallbackProminentCents: number | null = null;
  let fallbackDecimalCents: number | null = null;

  const isBetterAssetMatch = (
    cur: MoneyMatchMeta | null,
    next: MoneyMatchMeta,
  ): boolean => {
    if (!cur) return true;
    if (cur.cents === 0 && next.cents !== 0) return true;
    const curPrecise = cur.hasCurrencyPrefix && cur.hasDecimals;
    const nextPrecise = next.hasCurrencyPrefix && next.hasDecimals;
    if (nextPrecise && !curPrecise) return true;
    if (next.hasDecimals && !cur.hasDecimals) return true;
    return false;
  };

  const findMoneyMetaAtOrNext = (idx: number, allowPlainInt: boolean): MoneyMatchMeta | null => {
    const curLine = lines[idx]!;
    const cur = extractMoneyFromLine(curLine, { allowPlainInteger: allowPlainInt });
    if (cur !== null) {
      return {
        cents: cur.cents,
        hasCurrencyPrefix: cur.hasCurrencyPrefix,
        hasDecimals: /\.\d{2}\b/.test(curLine),
      };
    }
    // 最多向下跨 4 行尋找數值，略過「入錢」「昨日收益」「A. Point」等首頁雜訊，遇到其他明確標籤即停
    for (let step = 1; step <= 4; step += 1) {
      const nextIdx = idx + step;
      const nextLine = lines[nextIdx];
      if (!nextLine) break;
      if (BALANCE_GAP_NOISE_RE.test(nextLine.trim())) continue;
      if (isNoiseOrPromoLine(lines, nextIdx)) break;
      if (
        CARD_AVAILABLE_LABEL_RE.test(nextLine) ||
        CARD_USED_LABEL_RE.test(nextLine) ||
        CARD_LIMIT_LABEL_RE.test(nextLine) ||
        ASSET_BALANCE_LABEL_RE.test(nextLine)
      ) {
        break;
      }
      const nxt = extractMoneyFromLine(nextLine, { allowPlainInteger: true });
      if (nxt !== null) {
        return {
          cents: nxt.cents,
          hasCurrencyPrefix: nxt.hasCurrencyPrefix,
          hasDecimals: /\.\d{2}\b/.test(nextLine),
        };
      }
      if (step >= 4) break;
    }
    return null;
  };

  const findMoneyAtOrNext = (idx: number, allowPlainInt: boolean): number | null =>
    findMoneyMetaAtOrNext(idx, allowPlainInt)?.cents ?? null;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (isNoiseOrPromoLine(lines, i)) continue;

    if (isCard) {
      // 必須先檢查「可用信用額」，避免被「信用額度」正則誤吃！
      if (CARD_AVAILABLE_LABEL_RE.test(line) && availableCreditCents === null) {
        const val = findMoneyAtOrNext(i, true);
        if (val !== null && val >= 0) {
          availableCreditCents = val;
          continue;
        }
      }
      if (CARD_USED_LABEL_RE.test(line) && usedBalanceCents === null) {
        const val = findMoneyAtOrNext(i, true);
        if (val !== null && val >= 0) {
          usedBalanceCents = val;
          continue;
        }
      }
      if (CARD_LIMIT_LABEL_RE.test(line) && creditLimitCents === null) {
        const val = findMoneyAtOrNext(i, true);
        if (val !== null && val > 0) {
          creditLimitCents = val;
          continue;
        }
      }
    } else {
      if (TOTAL_SUMMARY_BALANCE_RE.test(line)) {
        const m = findMoneyMetaAtOrNext(i, true);
        if (m !== null && isBetterAssetMatch(totalSummaryBalanceMatch, m)) {
          totalSummaryBalanceMatch = m;
          if (isBetterAssetMatch(assetBalanceMatch, m)) {
            assetBalanceMatch = m;
          }
          continue;
        }
      }
      if (AVAILABLE_BALANCE_LABEL_RE.test(line)) {
        const m = findMoneyMetaAtOrNext(i, true);
        if (m !== null && isBetterAssetMatch(availableBalanceMatch, m)) {
          availableBalanceMatch = m;
          if (isBetterAssetMatch(assetBalanceMatch, m)) {
            assetBalanceMatch = m;
          }
          continue;
        }
      }
      if (ASSET_BALANCE_LABEL_RE.test(line)) {
        const m = findMoneyMetaAtOrNext(i, true);
        if (m !== null && isBetterAssetMatch(assetBalanceMatch, m)) {
          assetBalanceMatch = m;
          continue;
        }
      }
    }

    const cand = extractMoneyFromLine(line, { allowPlainInteger: false });
    if (cand !== null) {
      if (cand.hasCurrencyPrefix && fallbackProminentCents === null) {
        fallbackProminentCents = cand.cents;
      }
      if (/\.\d{2}\b/.test(line) && fallbackDecimalCents === null) {
        fallbackDecimalCents = cand.cents;
      }
    }
  }

  let balanceCents = 0;
  let derivedFromLimitMinusAvailable = false;
  let confidence: AccountScreenshotDraft['confidence'] = 'medium';

  if (isCard) {
    if (usedBalanceCents !== null) {
      balanceCents = Math.max(0, usedBalanceCents);
      confidence = creditLimitCents !== null ? 'high' : 'medium';
      if (creditLimitCents !== null && availableCreditCents !== null) {
        const impliedUsed = creditLimitCents - availableCreditCents;
        if (impliedUsed >= 0 && Math.abs(impliedUsed - usedBalanceCents) > 100) {
          warnings.push(
            `截圖「信用額度 − 可用額」為 HK$${(impliedUsed / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })}，與結欠略有差異（可能有未入帳交易），請確認。`,
          );
          confidence = 'medium';
        }
      }
    } else if (
      creditLimitCents !== null &&
      availableCreditCents !== null &&
      creditLimitCents >= availableCreditCents
    ) {
      balanceCents = creditLimitCents - availableCreditCents;
      derivedFromLimitMinusAvailable = true;
      confidence = 'medium';
      warnings.push('依「信用額度 − 可用信用額」推算現時已用欠款，儲存前請核對。');
    } else if (creditLimitCents !== null || availableCreditCents !== null) {
      // 嚴禁將信用額度或可用信用額誤當欠款！
      balanceCents = 0;
      confidence = 'low';
      warnings.push('截圖只見信用額度／可用額，未見現時欠款，請手動填寫未還欠款。');
    } else if (fallbackProminentCents !== null && fallbackProminentCents >= 0) {
      balanceCents = fallbackProminentCents;
      confidence = 'low';
      warnings.push('未偵測到明確「結欠／額度」標籤，暫填畫面主要金額，請務必核對是否為未還欠款。');
    } else {
      balanceCents = 0;
      confidence = 'low';
      warnings.push('未能辨識信用卡欠款金額，請手動輸入。');
    }
  } else {
    if (totalSummaryBalanceMatch !== null && totalSummaryBalanceMatch.cents > 0) {
      balanceCents = totalSummaryBalanceMatch.cents;
      confidence = 'high';
    } else if (availableBalanceMatch !== null) {
      balanceCents = availableBalanceMatch.cents;
      confidence = 'high';
    } else if (assetBalanceMatch !== null) {
      balanceCents = assetBalanceMatch.cents;
      confidence = 'high';
    } else if (fallbackDecimalCents !== null) {
      balanceCents = fallbackDecimalCents;
      confidence = 'medium';
      warnings.push('未見明確「餘額」標籤，已採用畫面兩位小數金額，請核對。');
    } else if (fallbackProminentCents !== null) {
      balanceCents = fallbackProminentCents;
      confidence = 'medium';
      warnings.push('未見明確「餘額」標籤，已採用畫面貨幣金額，請核對。');
    } else {
      balanceCents = 0;
      confidence = 'low';
      warnings.push('未能辨識帳戶餘額，請手動輸入。');
    }
  }

  // 若完全無辨識到品牌也無金額，跳過垃圾區塊
  if (!rule && !block.isCardHint && balanceCents === 0 && creditLimitCents === null && availableCreditCents === null) {
    return null;
  }

  const resolvedInstitutionKey =
    subType === 'time_deposit' || subType === 'investment' || subType === 'mpf'
      ? (effectiveRule?.key ?? null)
      : (effectiveRule?.key ?? inferInstitutionKeyFromText(name, { kind, subType }));

  const matched = matchExistingAccount(
    { name, kind, subType, currency, institutionKey: resolvedInstitutionKey },
    options.existingAccounts,
  );

  return {
    draft: {
      id: nextDraftId(),
      selected: true,
      sourceLabel: options.sourceLabel,
      name,
      kind,
      subType,
      currency,
      icon,
      institutionKey: resolvedInstitutionKey,
      balanceCents,
      creditLimitCents: isCard ? creditLimitCents : null,
      availableCreditCents: isCard ? availableCreditCents : null,
      derivedFromLimitMinusAvailable,
      action: matched ? 'update' : 'create',
      matchedAccountId: matched?.id ?? null,
      confidence,
      warnings,
      redactedSnippet: lines.slice(0, 6).join(' · ').slice(0, 220),
    },
    hasTotalSummarySignal:
      !isCard && totalSummaryBalanceMatch !== null && totalSummaryBalanceMatch.cents > 0,
  };
}

/**
 * 純本機解析單張帳戶餘額／信用卡額度截圖文字：
 * - 先執行 redactPiiText 去敏（移除 HKID / 卡號 / 戶口號 / 電話 / 地址）
 * - 支援套用用戶批准之本機自訂規則庫
 * - 自動切分總覽多帳戶區塊（儲蓄 + 定期 + 信用卡）並避免資產總值與子戶口重複拆細
 * - 嚴格區分「可用餘額」「已用欠款」「信用額度」「可用信用額」
 */
export function parseAccountBalancesFromOcrText(
  rawText: string,
  options?: {
    sourceLabel?: string;
    existingAccounts?: AccountDto[];
    customRules?: CustomScreenshotRule[];
  },
): {
  drafts: AccountScreenshotDraft[];
  redactedText: RedactedScreenshotText;
} {
  const sourceLabel = options?.sourceLabel ?? '截圖 1';
  const existingAccounts = options?.existingAccounts ?? [];
  const customRules = options?.customRules ?? listCustomScreenshotRules();

  const rawLines = collapseCjkOcrSpaces(rawText)
    .split(/\r?\n/)
    .map((l) => l.replace(/\u00a0/g, ' ').trim())
    .filter(Boolean);

  // 僅於記憶體讀取金管局 3 位結算代碼前綴以識別銀行，完整帳號隨即於下一行 redactPiiText 徹底遮蔽
  const clearingBankRule = detectHkBankFromAccountClearingCode(rawText);

  let totalRedactions = 0;
  const tagSet = new Set<string>();
  const redactedLines: string[] = [];

  for (const line of rawLines) {
    const r = redactPiiText(line);
    totalRedactions += r.redactions;
    for (const t of r.tags) tagSet.add(t);
    const cleaned = r.text.trim();
    if (cleaned) redactedLines.push(cleaned);
  }

  // 0) 優先套用用戶批准之本機自訂截圖規則（100% 離線免 AI）
  const matchedCustomRule = matchCustomScreenshotRule(redactedLines, customRules);
  if (matchedCustomRule) {
    const ignoreLower = matchedCustomRule.ignoreKeywords.map((k) => k.toLowerCase());
    const effectiveLines =
      ignoreLower.length > 0
        ? redactedLines.filter((l) => !ignoreLower.some((ig) => l.toLowerCase().includes(ig)))
        : redactedLines;

    let customBalanceCents: number | null = null;
    if (matchedCustomRule.balanceKeywords.length > 0) {
      const balKwLower = matchedCustomRule.balanceKeywords.map((k) => k.toLowerCase());
      for (let i = 0; i < effectiveLines.length; i += 1) {
        const line = effectiveLines[i]!;
        if (!balKwLower.some((kw) => line.toLowerCase().includes(kw))) continue;
        const curMoney = extractMoneyFromLine(line, { allowPlainInteger: true });
        if (curMoney !== null) {
          customBalanceCents = curMoney.cents;
          break;
        }
        for (let step = 1; step <= 3; step += 1) {
          const nextLine = effectiveLines[i + step];
          if (!nextLine) break;
          if (BALANCE_GAP_NOISE_RE.test(nextLine.trim())) continue;
          const nextMoney = extractMoneyFromLine(nextLine, { allowPlainInteger: true });
          if (nextMoney !== null) {
            customBalanceCents = nextMoney.cents;
            break;
          }
        }
        if (customBalanceCents !== null) break;
      }
    }

    if (customBalanceCents !== null) {
      const currency = detectCurrencyOnBlock(effectiveLines);
      const matched = matchExistingAccount(
        {
          name: matchedCustomRule.accountName,
          kind: matchedCustomRule.kind,
          subType: matchedCustomRule.subType,
          currency,
          institutionKey: matchedCustomRule.institutionKey,
        },
        existingAccounts,
      );
      return {
        drafts: [
          {
            id: nextDraftId(),
            selected: true,
            sourceLabel,
            name: sanitizeAccountName(matchedCustomRule.accountName) || matchedCustomRule.accountName,
            kind: matchedCustomRule.kind,
            subType: matchedCustomRule.subType,
            currency,
            icon: matchedCustomRule.icon || (matchedCustomRule.kind === 'liability' ? '💳' : '🏦'),
            institutionKey: matchedCustomRule.institutionKey,
            balanceCents: matchedCustomRule.kind === 'liability' ? Math.max(0, customBalanceCents) : customBalanceCents,
            creditLimitCents: null,
            availableCreditCents: null,
            action: matched ? 'update' : 'create',
            matchedAccountId: matched?.id ?? null,
            confidence: 'high',
            warnings: [],
            redactedSnippet: effectiveLines.slice(0, 6).join(' · ').slice(0, 220),
          },
        ],
        redactedText: {
          sourceLabel,
          text: redactedLines.join('\n'),
          redactions: totalRedactions,
          tags: Array.from(tagSet),
        },
      };
    }
  }

  // 偵測頁面中母銀行品牌（掃描全部非促銷行，供下方「港元儲蓄戶口」「總結餘」繼承）
  let topBankShortBrand: string | null = null;
  for (let i = 0; i < redactedLines.length; i += 1) {
    if (isNoiseOrPromoLine(redactedLines, i)) continue;
    const bankHit = HK_BANK_RULES.find((r) => r.re.test(redactedLines[i]!));
    if (bankHit?.shortBrand) {
      topBankShortBrand = bankHit.shortBrand;
      break;
    }
  }
  const fingerprintRule = !topBankShortBrand
    ? (clearingBankRule ?? detectHkAppHomeScreenFingerprint(redactedLines.join('\n')))
    : null;
  if (!topBankShortBrand && clearingBankRule?.shortBrand) {
    topBankShortBrand = clearingBankRule.shortBrand;
  } else if (!topBankShortBrand && fingerprintRule?.shortBrand) {
    topBankShortBrand = fingerprintRule.shortBrand;
  }

  // 若為單一帳戶明細頁（上方已有明確餘額／欠款欄位，下方出現「最近交易紀錄」頁腳），切斷頁腳後的底部導覽／捷徑列（例如「更多」「定期存款」）
  let workingLines = redactedLines;
  const footerIdx = redactedLines.findIndex((l) => DETAIL_TX_HISTORY_FOOTER_RE.test(l.trim()));
  if (footerIdx > 0) {
    const headerSlice = redactedLines.slice(0, footerIdx);
    const hasHeaderBalance = headerSlice.some(
      (l) =>
        ASSET_BALANCE_LABEL_RE.test(l) ||
        CARD_USED_LABEL_RE.test(l) ||
        CARD_LIMIT_LABEL_RE.test(l) ||
        CARD_AVAILABLE_LABEL_RE.test(l),
    );
    if (hasHeaderBalance) {
      workingLines = headerSlice;
    }
  }

  // 拆分多帳戶區塊
  const blocks: RawAccountBlock[] = [];
  let current: RawAccountBlock | null = null;

  for (const line of workingLines) {
    const hd = isNewAccountHeadingLine(line, topBankShortBrand);
    if (hd.isHeading) {
      const currentHasData = current ? blockHasMonetaryOrFieldSignal(current.lines) : false;
      const isGenericBrandHeaderOnly =
        current !== null &&
        !currentHasData &&
        current.rule?.subType === 'bank' &&
        (hd.rule?.subType === 'time_deposit' ||
          hd.rule?.subType === 'investment' ||
          hd.rule?.subType === 'mpf' ||
          hd.isCardHint ||
          SUB_ACCOUNT_HEADING_RE.test(line));

      if (current && currentHasData) {
        if (!current.rule && !current.isCardHint && hd.rule) {
          // 若前一段尚未識別出品牌（例如 OCR 把大字餘額 47.00 排在 AlipayHK 標籤之前），直接併入此品牌區塊
          current = {
            lines: [...current.lines, line],
            rule: hd.rule,
            headingLine: line,
            isCardHint: hd.isCardHint,
          };
          continue;
        }
        blocks.push(current);
        current = {
          lines: [line],
          rule: hd.rule,
          headingLine: line,
          isCardHint: hd.isCardHint,
        };
        continue;
      }

      if (isGenericBrandHeaderOnly || !current) {
        current = {
          lines: current ? [...current.lines, line] : [line],
          rule: hd.rule ?? current?.rule ?? null,
          headingLine: line,
          isCardHint: hd.isCardHint || Boolean(current?.isCardHint),
        };
        continue;
      }

      // 若前一個區塊無數值但又是明確不同品牌，開新區塊
      if (
        current.rule &&
        hd.rule &&
        current.rule.label !== hd.rule.label &&
        !(current.rule.subType === 'bank' && hd.rule.shortBrand === current.rule.shortBrand)
      ) {
        blocks.push(current);
        current = {
          lines: [line],
          rule: hd.rule,
          headingLine: line,
          isCardHint: hd.isCardHint,
        };
        continue;
      }
    }

    if (!current) {
      current = { lines: [line], rule: null, headingLine: null, isCardHint: false };
    } else {
      current.lines.push(line);
      if (
        !current.rule &&
        (hasExplicitWalletOrBankBalanceLine(line) ||
          (!IGNORE_TRAP_LINE_RE.test(line) &&
            !UI_SHORTCUT_OR_PROMO_LINE_RE.test(line) &&
            !WALLET_MENU_ONLY_HINT_RE.test(line.trim())))
      ) {
        const r = detectRuleOnLine(line);
        const blockHasDetailBalance = current.lines.some(
          (l) => LEDGER_BALANCE_LABEL_RE.test(l) || AVAILABLE_BALANCE_LABEL_RE.test(l),
        );
        const isUnsafeShortcutSubtype =
          blockHasDetailBalance && (r?.subType === 'time_deposit' || r?.subType === 'investment');
        if (r && !isUnsafeShortcutSubtype) {
          current.rule = r;
          current.headingLine = current.headingLine ?? line;
          if (r.kind === 'liability') current.isCardHint = true;
        }
      }
    }
  }
  if (current) blocks.push(current);

  // 香港 8 大銀行／電子錢包無品牌字樣主頁指紋後備識別（PayMe、WeChat Pay HK、八達通、HSBC、中銀、恒生、ZA、Mox）
  const hasRealRule = blocks.some((b) => Boolean(b.rule?.key));
  const resolvedFingerprint =
    !hasRealRule ? (fingerprintRule ?? detectHkAppHomeScreenFingerprint(redactedLines.join('\n'))) : null;
  if (resolvedFingerprint) {
    const matchedBrandRule: BrandRule = {
      key: resolvedFingerprint.key,
      re: resolvedFingerprint.matchPattern,
      label: resolvedFingerprint.label,
      kind: resolvedFingerprint.defaultKind,
      subType: resolvedFingerprint.defaultSubType,
      icon: resolvedFingerprint.icon,
      shortBrand: resolvedFingerprint.shortBrand,
    };
    const namedGenericBlocks = blocks.filter(
      (b) => !b.rule || !b.rule.key || b.rule.label === '新銀行戶口',
    );
    if (namedGenericBlocks.length > 0) {
      for (const blk of namedGenericBlocks) {
        if (!blk.isCardHint) {
          blk.rule = matchedBrandRule;
        }
      }
    } else {
      const targetBlock =
        blocks.find((b) => blockHasMonetaryOrFieldSignal(b.lines)) ?? blocks[0];
      if (targetBlock) {
        targetBlock.rule = matchedBrandRule;
        targetBlock.isCardHint = false;
      }
    }
    if (!topBankShortBrand && resolvedFingerprint.shortBrand) {
      topBankShortBrand = resolvedFingerprint.shortBrand;
    }
  }

  const parsedEntries: Array<{ draft: AccountScreenshotDraft; hasTotalSummarySignal: boolean }> = [];
  for (const blk of blocks) {
    const parsed = parseSingleBlock(blk, {
      sourceLabel,
      topBankShortBrand,
      existingAccounts,
    });
    if (parsed) parsedEntries.push(parsed);
  }

  // 若同一銀行總覽截圖同時包含「資產總值／總結餘」與其下拆分之儲蓄／往來子戶口，自動合併保留總值並保留獨立信用卡負債
  let consolidatedEntries = parsedEntries;
  const summaryEntry = parsedEntries.find(
    (p) => p.hasTotalSummarySignal && p.draft.kind === 'asset' && p.draft.balanceCents > 0,
  );
  if (summaryEntry) {
    const otherAssets = parsedEntries.filter(
      (p) => p !== summaryEntry && p.draft.kind === 'asset',
    );
    const otherSum = otherAssets.reduce((s, p) => s + Math.max(0, p.draft.balanceCents), 0);
    if (
      otherAssets.length >= 1 &&
      otherSum <= summaryEntry.draft.balanceCents * 1.03 &&
      otherAssets.every(
        (p) =>
          p.draft.subType === 'bank' ||
          p.draft.subType === 'general' ||
          p.draft.institutionKey === summaryEntry.draft.institutionKey,
      )
    ) {
      consolidatedEntries = parsedEntries.filter(
        (p) => p === summaryEntry || p.draft.kind === 'liability',
      );
    }
  }

  const drafts = consolidatedEntries.map((p) => p.draft);

  // 若同一截圖已有明確餘額帳戶，過濾掉因促銷橫額／按鈕雜訊殘留的無金額低信心垃圾區塊
  const hasRealBalanceDraft = drafts.some(
    (d) => (d.balanceCents !== 0 || d.creditLimitCents !== null) && d.confidence !== 'low',
  );
  const filteredDrafts = hasRealBalanceDraft
    ? drafts.filter(
        (d) =>
          !(
            d.balanceCents === 0 &&
            d.creditLimitCents === null &&
            d.availableCreditCents === null &&
            d.confidence === 'low'
          ),
      )
    : drafts;

  return {
    drafts: filteredDrafts,
    redactedText: {
      sourceLabel,
      text: redactedLines.join('\n'),
      redactions: totalRedactions,
      tags: Array.from(tagSet),
    },
  };
}

/**
 * 合併多張截圖的辨識結果：同一帳戶（同性質＋同標準化名稱）互補信用額度與現時欠款，避免重複開戶。
 */
export function mergeAccountScreenshotDrafts(
  incoming: AccountScreenshotDraft[],
): AccountScreenshotDraft[] {
  const rankConf: Record<AccountScreenshotDraft['confidence'], number> = {
    low: 1,
    medium: 2,
    high: 3,
  };
  const map = new Map<string, AccountScreenshotDraft>();

  for (const item of incoming) {
    const key = `${item.kind}|${normalizeNameForMatch(item.name)}|${item.currency}`;
    const prev = map.get(key);
    if (!prev) {
      map.set(key, { ...item, warnings: [...item.warnings] });
      continue;
    }

    const mergedCreditLimit = prev.creditLimitCents ?? item.creditLimitCents;
    const mergedAvail = prev.availableCreditCents ?? item.availableCreditCents;
    let mergedBalance = prev.balanceCents;
    let derived = prev.derivedFromLimitMinusAvailable;

    if (prev.balanceCents === 0 && item.balanceCents !== 0) {
      mergedBalance = item.balanceCents;
      derived = item.derivedFromLimitMinusAvailable;
    } else if (
      prev.derivedFromLimitMinusAvailable &&
      !item.derivedFromLimitMinusAvailable &&
      item.balanceCents > 0
    ) {
      mergedBalance = item.balanceCents;
      derived = false;
    }

    const warningSet = new Set<string>([...prev.warnings, ...item.warnings]);
    if (mergedBalance > 0 && mergedCreditLimit !== null) {
      // 補齊資料後移除「未見現時欠款」舊警告
      warningSet.delete('截圖只見信用額度／可用額，未見現時欠款，請手動填寫未還欠款。');
      warningSet.delete('未能辨識信用卡欠款金額，請手動輸入。');
    }

    const nextConfidence: AccountScreenshotDraft['confidence'] =
      mergedBalance > 0 && (item.kind !== 'liability' || mergedCreditLimit !== null) && !derived
        ? 'high'
        : rankConf[item.confidence] > rankConf[prev.confidence]
          ? item.confidence
          : prev.confidence;

    map.set(key, {
      ...prev,
      sourceLabel: `${prev.sourceLabel} + ${item.sourceLabel}`,
      balanceCents: mergedBalance,
      creditLimitCents: mergedCreditLimit,
      availableCreditCents: mergedAvail,
      derivedFromLimitMinusAvailable: derived,
      confidence: nextConfidence,
      warnings: Array.from(warningSet),
      redactedSnippet: [prev.redactedSnippet, item.redactedSnippet].filter(Boolean).join(' / ').slice(0, 260),
    });
  }

  return Array.from(map.values());
}

/**
 * 批次解析多段 OCR 文字（供測試與純本機串流共用）。
 */
export function parseMultipleAccountScreenshots(
  items: Array<{ sourceLabel: string; rawText: string }>,
  existingAccounts: AccountDto[],
): AccountScreenshotBatchResult {
  const allDrafts: AccountScreenshotDraft[] = [];
  const redactedTexts: RedactedScreenshotText[] = [];
  let totalRedactions = 0;

  for (const item of items) {
    const res = parseAccountBalancesFromOcrText(item.rawText, {
      sourceLabel: item.sourceLabel,
      existingAccounts,
    });
    allDrafts.push(...res.drafts);
    redactedTexts.push(res.redactedText);
    totalRedactions += res.redactedText.redactions;
  }

  return {
    drafts: mergeAccountScreenshotDrafts(allDrafts),
    redactedTexts,
    totalRedactions,
    originalImagesDiscarded: true,
  };
}

/**
 * 100% 記憶體內本機 OCR 掃描多張截圖：絕不呼叫 saveLocalReceipt，辨識完成後立即捨棄原圖 Blob。
 */
export async function scanAccountScreenshotsLocally(
  blobs: Blob[],
  existingAccounts: AccountDto[],
  options?: {
    signal?: AbortSignal;
    onProgress?: (info: { current: number; total: number; message: string }) => void;
  },
): Promise<AccountScreenshotBatchResult> {
  const rawItems: Array<{ sourceLabel: string; rawText: string }> = [];
  const total = blobs.length;

  for (let i = 0; i < total; i += 1) {
    if (options?.signal?.aborted) {
      throw new DOMException('已取消截圖掃描', 'AbortError');
    }
    const sourceLabel = `截圖 ${i + 1}`;
    options?.onProgress?.({
      current: i + 1,
      total,
      message: `正在本機辨識${sourceLabel}（${i + 1}/${total}）...`,
    });
    const text = await extractImageTextLocally(blobs[i]!, (msg) => {
      options?.onProgress?.({ current: i + 1, total, message: `${sourceLabel}：${msg}` });
    });
    if (options?.signal?.aborted) {
      throw new DOMException('已取消截圖掃描', 'AbortError');
    }
    rawItems.push({ sourceLabel, rawText: text || '' });
  }

  return parseMultipleAccountScreenshots(rawItems, existingAccounts);
}

/**
 * 確認後套用截圖開戶／更新清單：
 * - 自動開立缺少的帳戶（含信用卡信用額度）
 * - 自動更新已匹配現有帳戶之餘額與額度（零重複建立）
 * - 全數鎖定為「現時餘額基準錨點」，日後補匯入舊月結單不改動現時餘額
 */
export async function applyScreenshotAccountSetupBatch(
  drafts: AccountScreenshotDraft[],
  existingAccounts: AccountDto[],
): Promise<ApplyScreenshotAccountSetupResult> {
  const selected = drafts.filter((d) => d.selected);
  if (selected.length === 0) {
    throw new Error('請至少勾選一個帳戶再確認套用');
  }

  const byId = new Map(existingAccounts.map((a) => [a.id, a]));
  const existingNameLower = new Set(existingAccounts.map((a) => a.name.trim().toLowerCase()));
  const newNamesSeen = new Set<string>();

  for (const d of selected) {
    const nm = sanitizeAccountName(d.name);
    if (!nm) {
      throw new Error('帳戶名稱不可為空');
    }
    if (d.kind === 'liability' && d.balanceCents < 0) {
      throw new Error(`信用卡「${nm}」的未還欠款不可為負數`);
    }
    if (d.creditLimitCents !== null && d.creditLimitCents < 0) {
      throw new Error(`信用卡「${nm}」的信用額度不可為負數`);
    }
    if (d.action === 'create') {
      const lower = nm.toLowerCase();
      if (newNamesSeen.has(lower)) {
        throw new Error(`新開戶清單中有重複帳戶名稱「${nm}」，請改名或取消勾選重複項目`);
      }
      if (existingNameLower.has(lower)) {
        throw new Error(`帳戶「${nm}」已存在，請改選「更新現有帳戶」或更改名稱`);
      }
      newNamesSeen.add(lower);
    } else if (!d.matchedAccountId || !byId.has(d.matchedAccountId)) {
      throw new Error(`「${nm}」尚未選擇要更新的現有帳戶`);
    }
  }

  let createdCount = 0;
  let updatedCount = 0;
  const affectedAccountIds: string[] = [];

  for (const d of selected) {
    const cleanName = sanitizeAccountName(d.name);
    const currency = /^[A-Z]{3}$/.test(d.currency.trim().toUpperCase())
      ? d.currency.trim().toUpperCase()
      : 'HKD';

    if (d.action === 'create') {
      const { account } = await api.createAccount({
        name: cleanName,
        kind: d.kind,
        subType: d.subType,
        currency,
        icon: d.icon || (d.kind === 'liability' ? '💳' : '🏦'),
        institutionKey:
          d.institutionKey ?? inferInstitutionKeyFromText(cleanName, { kind: d.kind, subType: d.subType }),
        initialBalanceCents: d.balanceCents,
        creditLimitCents: d.kind === 'liability' ? d.creditLimitCents : null,
      });
      createdCount += 1;
      affectedAccountIds.push(account.id);
    } else if (d.matchedAccountId) {
      const existing = byId.get(d.matchedAccountId)!;
      const metaPatch: { creditLimitCents?: number | null; institutionKey?: string | null } = {};
      if (existing.kind === 'liability' && d.creditLimitCents !== null) {
        metaPatch.creditLimitCents = d.creditLimitCents;
      }
      if (!existing.institutionKey && d.institutionKey) {
        metaPatch.institutionKey = d.institutionKey;
      }
      if (Object.keys(metaPatch).length > 0) {
        await api.updateAccount(existing.id, metaPatch);
      }
      if (existing.balanceCents !== d.balanceCents) {
        await api.reconcileAccount(existing.id, {
          actualBalanceCents: d.balanceCents,
          mode: 'adjustment',
          note: '截圖初始化自動對帳',
        });
      }
      updatedCount += 1;
      affectedAccountIds.push(existing.id);
    }
  }

  let lockedCount = 0;
  if (affectedAccountIds.length > 0) {
    const lockRes = await api.lockCurrentBalancesAsAnchor(affectedAccountIds);
    lockedCount = lockRes.lockedCount;
  }

  return {
    createdCount,
    updatedCount,
    lockedCount,
    affectedAccountIds,
  };
}
