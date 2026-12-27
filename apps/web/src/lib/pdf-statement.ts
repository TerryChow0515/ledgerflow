import {
  cleanBankMerchantPrefix,
  getDaysInMonth,
  getHkDateKey,
  getHkDateParts,
  normalizeMerchantName,
  parseHkdStringToCents,
  type AccountDto,
  type JournalEntryDto,
  type LocalLearningMemoryDto,
  type MerchantRuleDto,
  type StatementSemanticTag,
} from '@ledgerflow/shared';
import { lookupBankHintLearning, lookupLearningSuggestion } from './learning-memory';
import { isOctopusAavsMerchant } from './payday-split';

export class PdfPasswordRequiredError extends Error {
  readonly reason: 'need_password' | 'incorrect_password';

  constructor(reason: 'need_password' | 'incorrect_password') {
    super(
      reason === 'incorrect_password'
        ? 'PDF 密碼不正確，請重新輸入（香港銀行月結單通常為身分證號碼或出生日期）'
        : '此銀行月結單受密碼保護，請輸入 PDF 密碼於本機解鎖',
    );
    this.name = 'PdfPasswordRequiredError';
    this.reason = reason;
  }
}

export interface PdfExtractionResult {
  pageCount: number;
  parsedPageCount: number;
  truncated: boolean;
  lines: string[];
  detectedBankHint: string | null;
}

export interface ParsedStatementRow {
  id: string;
  dateKey: string; // 'YYYY-MM-DD'
  occurredAt: string; // HK ISO
  merchantName: string;
  amountCents: number;
  txKind: 'expense' | 'income' | 'refund' | 'transfer';
  expenseAccountId: string | null;
  expenseAccountName: string | null;
  counterAccountId?: string | null;
  revenueAccountId?: string | null;
  transferDirection?: 'out' | 'in';
  semanticTag?: StatementSemanticTag | null;
  unmatchedAccountHint?: string | null;
  confidence?: 'high' | 'medium' | 'low';
  learningMatched?: boolean;
  isDuplicate: boolean;
  isPaymentNotice: boolean;
  isGenericFpsTransfer: boolean;
  /** v6.0: 香港八達通自動增值（AAVS）包乾識別，免逐程手動補記巴士港鐵 */
  isOctopusAavs?: boolean;
  selected: boolean;
  rawLine: string;
}

const MONTH_MAP: Record<string, number> = {
  JAN: 1,
  FEB: 2,
  MAR: 3,
  APR: 4,
  MAY: 5,
  JUN: 6,
  JUL: 7,
  AUG: 8,
  SEP: 9,
  SEPT: 9,
  OCT: 10,
  NOV: 11,
  DEC: 12,
};

interface BankHintRule {
  keyword: RegExp;
  label: string;
  accountTokens: string[];
  kind: 'bank' | 'wallet' | 'fps';
}

const BANK_HINTS: BankHintRule[] = [
  // 電子錢包（於標頭兩行內優先識別，避免「PayMe from HSBC」或錢包電郵正文提及綁定銀行時被覆蓋）
  { keyword: /\bpayme\b/i, label: 'PayMe', accountTokens: ['payme'], kind: 'wallet' },
  { keyword: /\balipay(?:\s*hk)?\b|支付寶/i, label: 'AlipayHK', accountTokens: ['alipay', '支付寶'], kind: 'wallet' },
  { keyword: /wechat\s*pay(?:\s*hk)?|微信支付/i, label: 'WeChat Pay HK', accountTokens: ['wechat', '微信'], kind: 'wallet' },
  { keyword: /\boctopus\b|八達通/i, label: '八達通', accountTokens: ['八達通', 'octopus'], kind: 'wallet' },

  // 香港傳統銀行／信用卡／虛擬銀行
  { keyword: /\bhsbc\b|滙豐|匯豐/i, label: 'HSBC 滙豐', accountTokens: ['hsbc', '滙豐', '匯豐', 'red', 'everymile'], kind: 'bank' },
  { keyword: /hang\s*seng|恒生|恆生/i, label: '恒生銀行', accountTokens: ['恒生', '恆生', 'hang seng', 'mmpower'], kind: 'bank' },
  { keyword: /\bboc\b|bochk|bank\s+of\s+china|中銀/i, label: '中銀香港 BOC', accountTokens: ['boc', 'bochk', '中銀', 'cheers', 'chill'], kind: 'bank' },
  { keyword: /\bbea\b|bank\s+of\s+east\s+asia|東亞/i, label: '東亞銀行 BEA', accountTokens: ['bea', '東亞', 'supremegold'], kind: 'bank' },
  { keyword: /\bmox\b/i, label: 'Mox Bank', accountTokens: ['mox'], kind: 'bank' },
  { keyword: /\bciti(?:bank)?\b|花旗/i, label: 'Citi 花旗', accountTokens: ['citi', '花旗'], kind: 'bank' },
  { keyword: /standard\s*chartered|\bsc\b\s*(?:bank|card|hk|simply|cathay)|渣打/i, label: '渣打銀行', accountTokens: ['渣打', 'sc', 'smart', 'cathay', '國泰'], kind: 'bank' },
  { keyword: /\bdbs\b|星展/i, label: 'DBS 星展', accountTokens: ['dbs', '星展', 'live fresh', 'compass'], kind: 'bank' },
  { keyword: /\bza\s*bank\b|\bza\s*card\b|眾安/i, label: 'ZA Bank', accountTokens: ['za', '眾安'], kind: 'bank' },
  { keyword: /\blivi(?:\s*bank)?\b/i, label: 'Livi Bank', accountTokens: ['livi'], kind: 'bank' },
  { keyword: /\bwelab(?:\s*bank)?\b|匯立/i, label: 'WeLab Bank', accountTokens: ['welab', '匯立'], kind: 'bank' },
  { keyword: /\bairstar\b|天星/i, label: 'Airstar 天星', accountTokens: ['airstar', '天星'], kind: 'bank' },
  { keyword: /\bpaobank\b|\bpao\s*bank\b|平安壹賬通/i, label: 'PAObank', accountTokens: ['paobank', 'pao'], kind: 'bank' },
  { keyword: /american\s*express|\bamex\b|美國運通/i, label: 'American Express', accountTokens: ['amex', 'american express', '美國運通'], kind: 'bank' },

  // 通用 FPS 轉數快（僅於標頭兩行內未命中銀行或錢包時採用）
  {
    keyword: /\bfps\b\s*(?:payment|faster|transfer|edda|advice)|faster\s+payment\s+system|轉數快/i,
    label: 'FPS 轉數快',
    accountTokens: ['fps', '轉數快'],
    kind: 'fps',
  },
];

const NOISE_PATTERNS: RegExp[] = [
  /previous\s+balance/i,
  /statement\s+balance/i,
  /new\s+balance/i,
  /closing\s+balance/i,
  /opening\s+balance/i,
  /brought\s+forward/i,
  /carried\s+forward/i,
  /balance\s+b\/f/i,
  /balance\s+c\/f/i,
  /minimum\s+payment/i,
  /credit\s+limit/i,
  /available\s+credit/i,
  /total\s+(?:balance|amount|due|spending|purchases|charges)/i,
  /subtotal/i,
  /page\s+\d+\s+of\s+\d+/i,
  /statement\s+date/i,
  /payment\s+due\s+date/i,
  /上期結欠|本期結欠|結單結餘|最低還款額|信用額度|可用信用額|承上頁|轉下頁|總計|小計|期初結餘|期末結餘|結單日期|到期還款日/,
];

const CREDIT_CARD_PAYMENT_PATTERNS: RegExp[] = [
  /autopay\s+payment/i,
  /payment\s*[-–]?\s*thank\s+you/i,
  /pps\s+payment/i,
  /online\s+bill\s+payment/i,
  /繳付卡數|自動轉帳還款|多謝付款|繳款多謝/,
];

export const INFLOW_RECEIVED_KEYWORD_RE =
  /\b(?:received|inward|incoming|credited|credit\s*advice|fps\s+in|fps\s+credit|transfer\s+in|trf\s+in|payme\s+in)\b|收到|收款|轉入|存入|入帳|收帳/i;

export const OUTFLOW_SENT_KEYWORD_RE =
  /\b(?:sent|outward|outgoing|fps\s+out|fps\s+debit|transfer\s+out|trf\s+out)\b|轉出|匯出|付出/i;

/**
 * 偵測銀行月結單（尤其係中銀香港 BOC / 滙豐 / 恒生）上由 AlipayHK / PayMe / WeChat Pay
 * 觸發的通用 FPS / eDDA 自動轉帳扣數行。這類記錄於銀行結單上不會包含實際商戶名稱。
 */
const GENERIC_FPS_WALLET_PATTERNS: RegExp[] = [
  /(?:^|[\s\-/])fps(?:$|[\s\-/]|(?:\s*(?:transfer|payment|debit|credit|autopay|edda|tx|txn|out|in)))/i,
  /\bedda\b/i,
  /轉數快|快速支付|電子直接付款/,
  /\balipay(?:\s*hk)?\b|支付寶/i,
  /\bwechat\s*pay\b|微信支付/i,
  /\bpayme\b/i,
];

export function detectGenericFpsTransfer(merchantName: string): boolean {
  const trimmed = merchantName.trim();
  if (!trimmed) return false;
  if (CREDIT_CARD_PAYMENT_PATTERNS.some((re) => re.test(trimmed))) return false;
  if (/fps\s+payment\s+received/i.test(trimmed)) return false;
  if (/salary|payroll|出糧|薪金|interest\s+paid|利息|dividend|股息/i.test(trimmed)) return false;
  return GENERIC_FPS_WALLET_PATTERNS.some((re) => re.test(trimmed));
}

const ENGLISH_CATEGORY_HINTS: Array<{ keywords: RegExp; categoryTokens: string[] }> = [
  {
    keywords:
      /tamjai|譚仔|mcdonald|麥當勞|starbucks|星巴克|pacific\s*coffee|fairwood|大快活|cafe\s*de\s*coral|大家樂|mx\b|maxim|美心|saizeriya|薩莉亞|bakehouse|heytea|喜茶|luckin|瑞幸|tenren|天仁|chicha|吃茶三千|pret\s*a\s*manger|shake\s*shack|five\s*guys|mos\s*burger|outback|nam\s*kee|南記|kee\s*wah|奇華|arome|東海堂|saint\s*honore|聖安娜|chateraise|deliveroo|foodpanda|keeta|uber\s*eats|sushi|sushiro|壽司郎|genki|元気|元氣|tsui\s*wah|翠華|kfc|pizza|phd|yoshinoya|吉野家|catering|restaurant|cafe|bakery|茶餐廳|冰室|燒味|燒鵝|米線|麵|拉麵|火鍋|點心|dim\s*sum/i,
    categoryTokens: ['餐飲', '飲食', '食'],
  },
  {
    keywords:
      /mtr|港鐵|kmb|九巴|citybus|城巴|\buber\b|taxi|的士|octopus|八達通|hketoll|易通行|autotoll|快易通|wilson\s*parking|威信|star\s*ferry|天星小輪|cathay\s*pacific|國泰|hk\s*express|airport\s*express|機場快線|tram|電車|shell|esso|caltex|sinopec|parking|停車場|隧道/i,
    categoryTokens: ['交通', '出行'],
  },
  {
    keywords:
      /clinic|診所|hospital|醫院|dental|牙醫|pharmacy|藥房|medical|醫療|dr\.\s|mannings|萬寧|matsumoto\s*kiyoshi|松本清/i,
    categoryTokens: ['醫療', '保健'],
  },
  {
    keywords:
      /parknshop|百佳|wellcome|惠康|fusion|taste|city\s*'?super|jasons|3hree6ixty|market\s*place|7-eleven|7\s*eleven|7-11|circle\s*k|ok便利|watsons|屈臣氏|don\s*don\s*donki|donki|daiso|living\s*plaza|log-on|aeon|yata|一田|sogo|崇光|ikea|宜家|hktvmall|uniqlo|gu\s*hong\s*kong|muji|無印|decathlon|taobao|淘寶|pinduoduo|拼多多|jd\.com|京東|cainiao|菜鳥|sf\s*express|順豐|amazon|apple\s*store|fortress|豐澤|broadway|百老匯|sasa|莎莎/i,
    categoryTokens: ['日常', '雜費', '日用', '超市', '購物'],
  },
  {
    keywords:
      /netflix|spotify|disney\+|youtube|google\s*one|icloud|apple\.com\/bill|itunes\.com\/bill|steam|playstation|nintendo|cinema|戲院|emperor\s*cinemas|mcl|movie|kkbox|adobe|microsoft|github|chatgpt|openai|claude|anthropic|don\s*quijote/i,
    categoryTokens: ['娛樂', '消遣', '訂閱', '購物'],
  },
  {
    keywords:
      /clp|中電|hk\s*electric|hong\s*kong\s*electric|港燈|towngas|hong\s*kong\s*and\s*china\s*gas|煤氣|wsd|water\s*supplies|水務|ird|稅務|rvd|差餉|cmhk|china\s*mobile|csl|1010|sun\s*mobile|3hk|smartone|birdie|自由鳥|sosim|club\s*sim|now\s*tv|mytv|pccw|hkt|netvigator|hkbn|香港寬頻|insurance|保險|aia|prudential|manulife|fwd|axa|bupa|bowtie|blue\s*cross|management\s*fee|管理費|rates/i,
    categoryTokens: ['固定', '訂閱', '帳單', '水電'],
  },
  {
    keywords: /annual\s*fee|年費|finance\s*charge|財務費用|interest\s*charge|bank\s*fee|手續費/i,
    categoryTokens: ['其他', '固定', '訂閱'],
  },
  {
    keywords: /\b(?:alipay(?:\s*hk)?|payme|wechat\s*pay)\b|wallet\s*transfer|edda\s*topup|支付寶|微信支付/i,
    categoryTokens: ['其他支出', '其他'],
  },
];

function isStatementTableHeaderLine(line: string): boolean {
  return (
    /(?:\bdate\b|日\s*期)/i.test(line) &&
    /(?:\bbal\.?\b|balance|結\s*餘|餘\s*額|withdraw|debit|deposit|credit|amount|description|details|particulars|支\s*出|存\s*入|提\s*款|金\s*額|摘\s*要|項\s*目|交\s*易|商\s*戶)/i.test(
      line,
    )
  );
}

/**
 * 規範化 PDF／單行抽字常見排版黏連與符號差異：
 * 1) 拆開黏連的「日期+商戶」「商戶+正負金額」「交易金額.dd+結餘金額.dd」（單行 PDF fallback）
 * 2) 將 Unicode 負號（− / – / －）與全形加號／幣種轉為標準 ASCII，但保留獨立空白占位符 ` - `
 * 3) 修復千分位逗號後因字距產生的空白（如 `15, 500.00` -> `15,500.00`）與表格直線分隔符 `|`
 */
export function normalizeStatementLineTypography(line: string): string {
  return line
    .replace(/[\u00A0\u2000-\u200B\u202F\u205F\u3000]+/g, ' ')
    .replace(/\uFF04/g, '$')
    .replace(/\s*[|│¦]+\s*/g, ' ')
    .replace(/(\d),\s+(\d{3}\b)/g, '$1,$2')
    .replace(
      /^(20\d{2}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[/-]\d{1,2}[/-]20\d{2}|\d{1,2}[\s-]*(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|SEPT|OCT|NOV|DEC)[A-Z]*(?:[\s-]+20\d{2})?)(?=[A-Za-z#\u4e00-\u9fff])/i,
      '$1 ',
    )
    .replace(/(^|[\s(A-Za-z\u4e00-\u9fff)])\uFF0B\s*(?=(?:HKD|HK\$|US\$|\$|港元|港幣)?\s*[\d(])/gi, '$1+')
    .replace(/(^|[\s(])\+ +(?=(?:HKD|HK\$|US\$|\$|港元|港幣)\s*\d|\d)/gi, '$1+')
    .replace(
      /(^|[\s(A-Za-z\u4e00-\u9fff)])[\u2212\uFE63\uFF0D]\s*(?=(?:HKD|HK\$|US\$|\$|港元|港幣)?\s*[\d(])/gi,
      '$1-',
    )
    .replace(/(^|[\s(])\u2013(?=(?:HKD|HK\$|US\$|\$|港元|港幣)?\s*\d)/gi, '$1-')
    .replace(/((?:HKD|HK\$|US\$|\$|港元|港幣))\s*([+-])\s+(\d)/gi, '$1$2$3')
    .replace(
      /(\d\.\d{2}\s*(?:CR|DR)?)(?=[+-]?(?:(?:HKD|HK\$|US\$|\$|港元|港幣)\s*)?\d)/gi,
      '$1 ',
    )
    .replace(
      /(\d\.\d{2}\s*(?:CR|DR)?)(?=[+-]?(?:(?:HKD|HK\$|US\$|\$|港元|港幣)\s*)?\d)/gi,
      '$1 ',
    )
    .replace(
      /([A-Za-z\u4e00-\u9fff)])((?:HKD|HK\$|US\$|港元|港幣)\s*[+-]?\d)/gi,
      '$1 $2',
    )
    .replace(
      /([A-Za-z\u4e00-\u9fff)])([+-](?:(?:HKD|HK\$|US\$|\$|港元|港幣)\s*)?(?:\d{1,3}(?:,\d{3})+|\d+\.\d{1,2}|\d{3,}))/gi,
      '$1 $2',
    )
    .replace(
      /([A-Za-z\u4e00-\u9fff)])([+-]\d{1,2})(?=\s+(?:(?:HKD|HK\$|US\$|\$|港元|港幣)\s*)?\d)/gi,
      '$1 $2',
    )
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 判斷文字行是否為信用卡結單（無逐筆帳戶結餘欄，且頁首含信用卡／最低還款額／信用額度字眼）。
 */
export function isLikelyCreditCardStatement(lines: string[]): boolean {
  if (hasStatementBalanceColumn(lines)) return false;
  const headerTop = lines.slice(0, 20).join('\n');
  if (
    /(?:savings\s+account|current\s+account|cheque|checking|綜合儲蓄|儲蓄戶口|往來戶口|銀行存款|活期)/i.test(
      headerTop,
    )
  ) {
    return false;
  }
  return /(?:credit\s*card|mastercard|visa|american\s*express|\bamex\b|chill\s*(?:card|platinum)|red\s*card|everymile|mmpower|simply\s*cash|live\s*fresh|credit\s*limit|minimum\s*payment|信用卡|信用額度|最低還款額|結單結欠)/i.test(
    headerTop,
  );
}

/**
 * 根據帳戶提示名稱回傳建議建立的帳戶規格（供匯入缺帳戶提示一鍵建立，禁止靜默跌入其他錢包）。
 */
export function getRecommendedAccountSpecForHint(hint: string): {
  name: string;
  kind: 'asset' | 'liability';
  subType: 'bank' | 'ewallet' | 'octopus' | 'credit_card';
  icon: string;
} {
  if (/alipay|支付寶/i.test(hint)) {
    return { name: 'AlipayHK', kind: 'asset', subType: 'ewallet', icon: '💙' };
  }
  if (/payme/i.test(hint)) {
    return { name: 'PayMe', kind: 'asset', subType: 'ewallet', icon: '🅿️' };
  }
  if (/wechat|微信/i.test(hint)) {
    return { name: 'WeChat Pay HK', kind: 'asset', subType: 'ewallet', icon: '💚' };
  }
  if (/octopus|八達通/i.test(hint)) {
    return { name: '八達通', kind: 'asset', subType: 'octopus', icon: '🚇' };
  }
  return { name: hint, kind: 'asset', subType: 'bank', icon: '🏦' };
}

export function findExactAccountForHint(
  bankHint: string | null,
  paymentAccounts: AccountDto[],
  learningMemory?: LocalLearningMemoryDto | null,
  options?: { isCreditCardStatement?: boolean },
): AccountDto | null {
  if (!bankHint || paymentAccounts.length === 0) return null;

  if (learningMemory) {
    const validIds = new Set(paymentAccounts.map((a) => a.id));
    const learnedHint = lookupBankHintLearning(learningMemory, bankHint, validIds);
    if (learnedHint && validIds.has(learnedHint.accountId)) {
      return paymentAccounts.find((a) => a.id === learnedHint.accountId) ?? null;
    }
  }

  const bank = BANK_HINTS.find((b) => b.label === bankHint);
  if (!bank) {
    const lowerHint = bankHint.toLowerCase();
    return paymentAccounts.find((a) => a.name.toLowerCase().includes(lowerHint)) ?? null;
  }

  const preferCard = options?.isCreditCardStatement === true;
  const preferredKind =
    bank.kind === 'wallet'
      ? 'asset'
      : preferCard
        ? 'liability'
        : options?.isCreditCardStatement === false
          ? 'asset'
          : null;

  if (preferredKind) {
    const kindMatch = paymentAccounts.find((a) => {
      if (a.kind !== preferredKind) return false;
      const lower = a.name.toLowerCase();
      return bank.accountTokens.some((tok) => lower.includes(tok));
    });
    if (kindMatch) return kindMatch;
    if (options?.isCreditCardStatement === false || bank.kind === 'wallet') {
      return null;
    }
  }

  return (
    paymentAccounts.find((a) => {
      const lower = a.name.toLowerCase();
      return bank.accountTokens.some((tok) => lower.includes(tok));
    }) ?? null
  );
}

/**
 * 兩段式銀行／電子錢包標頭辨識：
 * Pass 1：檢查前 1–2 行標頭（檔名 / email.from + email.subject / 月結單抬頭），同時涵蓋電子錢包與銀行。
 * Pass 2：若輸入包含月結單表格（多筆帶日期交易或含日期＋結餘表頭），嚴格排除所有交易明細行，
 *        且不在表格內匹配電子錢包商戶（防止交易出現 PayMe / AlipayHK 時誤將整份銀行結單判為 PayMe）。
 */
export function detectBankHint(text: string): string | null {
  const nonEmptyLines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (nonEmptyLines.length === 0) return null;

  const walletRules = BANK_HINTS.filter((b) => b.kind === 'wallet');
  const bankRules = BANK_HINTS.filter((b) => b.kind === 'bank');
  const fpsRules = BANK_HINTS.filter((b) => b.kind === 'fps');

  const probeCtx = { year: 2026, statementMonth: null };
  const isTxLine = (line: string): boolean => {
    const dm = extractLeadingDate(normalizeStatementLineTypography(line), probeCtx);
    return Boolean(dm && dm.rest && /\d/.test(dm.rest));
  };

  const firstTableIdx = nonEmptyLines.findIndex(
    (l) => isStatementTableHeaderLine(l) || isTxLine(l),
  );
  const txLineCount = nonEmptyLines.filter(isTxLine).length;
  const hasStatementTable =
    firstTableIdx >= 0 && (txLineCount >= 2 || hasStatementBalanceColumn(nonEmptyLines));

  if (hasStatementTable) {
    const preTableLines = nonEmptyLines.slice(0, firstTableIdx);
    const headerTwo = preTableLines.slice(0, 2).join('\n');
    if (headerTwo) {
      for (const rule of walletRules) {
        if (rule.keyword.test(headerTwo)) return rule.label;
      }
      for (const rule of bankRules) {
        if (rule.keyword.test(headerTwo)) return rule.label;
      }
      for (const rule of fpsRules) {
        if (rule.keyword.test(headerTwo)) return rule.label;
      }
    }
    const preTableAll = preTableLines.join('\n');
    for (const rule of bankRules) {
      if (rule.keyword.test(preTableAll)) return rule.label;
    }
    const nonTxHeaderFooter = nonEmptyLines
      .filter((l) => !isTxLine(l) && !isStatementTableHeaderLine(l))
      .join('\n');
    for (const rule of bankRules) {
      if (rule.keyword.test(nonTxHeaderFooter)) return rule.label;
    }
    return null;
  }

  const headerTwo = nonEmptyLines.slice(0, 2).join('\n');
  // Pass 1: header lines 1-2 (wallets first, then banks, then explicit FPS advice header)
  for (const rule of walletRules) {
    if (rule.keyword.test(headerTwo)) return rule.label;
  }
  for (const rule of bankRules) {
    if (rule.keyword.test(headerTwo)) return rule.label;
  }
  for (const rule of fpsRules) {
    if (rule.keyword.test(headerTwo)) return rule.label;
  }

  // Pass 2: lines 3-12 (banks first, then wallets)
  const bodyWindow = nonEmptyLines.slice(0, 12).join('\n');
  for (const rule of bankRules) {
    if (rule.keyword.test(bodyWindow)) return rule.label;
  }
  for (const rule of walletRules) {
    if (rule.keyword.test(bodyWindow)) return rule.label;
  }

  // Fallback for long multi-line text > 12 lines
  if (nonEmptyLines.length > 12) {
    for (const rule of bankRules) {
      if (rule.keyword.test(text)) return rule.label;
    }
    for (const rule of walletRules) {
      if (rule.keyword.test(text)) return rule.label;
    }
  }

  return null;
}

export function matchAccountForBankHint(
  bankHint: string | null,
  paymentAccounts: AccountDto[],
  learningMemory?: LocalLearningMemoryDto | null,
  options?: { isCreditCardStatement?: boolean },
): string {
  if (paymentAccounts.length === 0) return '';

  const exact = findExactAccountForHint(bankHint, paymentAccounts, learningMemory, options);
  if (exact) return exact.id;

  if (options?.isCreditCardStatement === true) {
    const firstCard = paymentAccounts.find((a) => a.kind === 'liability');
    return firstCard?.id ?? paymentAccounts[0]!.id;
  }

  // 預設回傳銀行資產帳戶（月結單預設銀行，絕不誤判為 PayMe 或信用卡）
  const firstBank = paymentAccounts.find(
    (a) =>
      a.kind === 'asset' &&
      (a.subType === 'bank' || /銀行|bank|儲蓄|往來|戶口/i.test(a.name)),
  );
  if (firstBank) return firstBank.id;
  const firstAsset = paymentAccounts.find((a) => a.kind === 'asset');
  return firstAsset?.id ?? paymentAccounts[0]!.id;
}

/**
 * 為 FPS / eDDA 自動轉帳挑選最合適的目標電子錢包／資產帳戶（優先 AlipayHK、PayMe、WeChat Pay，明確排除八達通）
 */
export function matchWalletAccountForFps(
  assetAccounts: AccountDto[],
  excludeAccountId: string,
): string {
  const candidates = assetAccounts.filter((a) => a.id !== excludeAccountId && a.isActive);
  if (candidates.length === 0) return '';
  const walletPriority = ['alipay', '支付寶', 'payme', 'wechat', '微信', '錢包', 'wallet'];
  for (const token of walletPriority) {
    const found = candidates.find(
      (a) =>
        a.subType !== 'octopus' &&
        !/八達通|octopus/i.test(a.name) &&
        a.name.toLowerCase().includes(token),
    );
    if (found) return found.id;
  }
  const ewallet = candidates.find(
    (a) => a.subType === 'ewallet' && !/八達通|octopus/i.test(a.name),
  );
  if (ewallet) return ewallet.id;
  const otherBank = candidates.find((a) => a.subType === 'bank');
  if (otherBank) return otherBank.id;
  const nonOctopus = candidates.find(
    (a) => a.subType !== 'octopus' && !/八達通|octopus/i.test(a.name),
  );
  return nonOctopus?.id ?? candidates[0]!.id;
}

/**
 * 為未指定錢包品牌的通用 FPS / 轉帳尋找「另一間銀行戶口」；絕不臆測 PayMe 或八達通。
 */
export function findOtherBankAccountForFps(
  accounts: AccountDto[],
  excludeAccountId: string,
): AccountDto | null {
  return (
    accounts.find(
      (a) =>
        a.isActive &&
        a.id !== excludeAccountId &&
        a.kind === 'asset' &&
        a.subType === 'bank',
    ) ?? null
  );
}

/**
 * 依商戶／描述語意解析對應收入分類：
 * - SALARY / 出糧 / 薪金 → 薪金收入
 * - BONUS / 花紅 / 獎金 → 獎金／花紅
 * - DIVIDEND / INTEREST / 股息 / 利息 → 股息／利息
 * - FREELANCE / 兼職 / 副業 → 兼職／副業
 * - 其餘非薪金入帳（如 PAYME RECEIVED / FPS RECEIVED）→ 其他收入
 */
export function resolveRevenueAccountForIncome(
  merchantName: string,
  accounts: AccountDto[],
): AccountDto | null {
  const rev = accounts
    .filter((a) => a.kind === 'revenue' && a.isActive)
    .sort((a, b) => a.sortOrder - b.sortOrder);
  if (rev.length === 0) return null;

  const text = merchantName.trim();
  if (/\b(?:salary|payroll|wage|wages|autopay\s*sal)\b|薪金|出糧|月薪|人工|底薪|發薪/i.test(text)) {
    return rev.find((a) => a.name === '薪金收入' || /薪金/.test(a.name)) ?? rev[0]!;
  }
  if (/\b(?:bonus|commission)\b|花紅|獎金|雙糧|津貼|佣金/i.test(text)) {
    return rev.find((a) => /獎金|花紅/.test(a.name)) ?? rev.find((a) => /其他收入/.test(a.name)) ?? rev[0]!;
  }
  if (/\b(?:dividend|interest|int\s*cr|coupon)\b|股息|派息|利息|定存息/i.test(text)) {
    return rev.find((a) => /股息|利息/.test(a.name)) ?? rev.find((a) => /其他收入/.test(a.name)) ?? rev[0]!;
  }
  if (/\b(?:freelance|part[\s-]?time|side\s*hustle|consulting)\b|兼職|副業|外快/i.test(text)) {
    return rev.find((a) => /兼職|副業/.test(a.name)) ?? rev.find((a) => /其他收入/.test(a.name)) ?? rev[0]!;
  }
  return rev.find((a) => /其他收入/.test(a.name)) ?? rev[0]!;
}

/**
 * 純瀏覽器本機解碼 PDF 文字（檔案永不上傳至任何伺服器）。
 * 支援香港銀行受密碼保護的電子月結單。
 */
export async function extractTextLinesFromPdfFile(
  file: File,
  password?: string,
): Promise<PdfExtractionResult> {
  const [pdfjsLib, workerMod] = await Promise.all([
    import('pdfjs-dist'),
    import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
  ]);
  pdfjsLib.GlobalWorkerOptions.workerSrc = workerMod.default;

  const buffer = await file.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument({
    data: new Uint8Array(buffer),
    password: password || undefined,
    useSystemFonts: true,
  });

  let pdfDoc: Awaited<typeof loadingTask.promise>;
  try {
    pdfDoc = await loadingTask.promise;
  } catch (err: any) {
    const name = String(err?.name ?? '');
    const code = Number(err?.code ?? 0);
    if (name === 'PasswordException' || code === 1 || code === 2) {
      throw new PdfPasswordRequiredError(code === 2 ? 'incorrect_password' : 'need_password');
    }
    throw new Error(err instanceof Error ? `無法讀取 PDF 檔案：${err.message}` : '無法讀取 PDF 檔案');
  }

  const allLines: string[] = [];
  const MAX_PDF_PAGES = 40;
  const maxPages = Math.min(pdfDoc.numPages, MAX_PDF_PAGES);
  const truncated = pdfDoc.numPages > MAX_PDF_PAGES;

  // 跨頁保存欄位 X 座標與上一行結餘，避免第 2 頁之後遺失欄位位置
  let colAnchors: {
    debitX: number | null;
    creditX: number | null;
    amountX: number | null;
    balanceLeftX: number;
    balanceCenterX: number;
    balanceRightX: number;
  } | null = null;
  let prevPdfBalanceCents: number | null = null;
  const pdfMoneyCellRe = new RegExp(`^${STATEMENT_MONEY_CELL_SRC}$`, 'i');

  for (let p = 1; p <= maxPages; p++) {
    const page = await pdfDoc.getPage(p);
    const content = await page.getTextContent();

    // PERF-04: 先收集並按 Y 軸降序排列，單次線性掃描分組為行（O(N log N)），並保留 X 座標以精準識別 Debit / Credit / Amount / Balance 欄位
    const positioned: Array<{ x: number; y: number; width: number; text: string }> = [];
    for (const rawItem of content.items) {
      if (!('str' in rawItem) || typeof rawItem.str !== 'string') continue;
      const text = rawItem.str.replace(/[\u00A0\u2000-\u200B\u202F\u205F\u3000]+/g, ' ').trim();
      if (!text) continue;
      const transform = rawItem.transform as number[] | undefined;
      const rawW = typeof (rawItem as any).width === 'number' ? (rawItem as any).width : text.length * 5;
      positioned.push({
        x: transform?.[4] ?? 0,
        y: transform?.[5] ?? 0,
        width: Math.max(0, rawW),
        text,
      });
    }

    // PDF Y 軸由下往上，故 Y 越大代表越靠頁頂
    positioned.sort((a, b) => b.y - a.y);

    const rows: Array<{ y: number; items: Array<{ x: number; width: number; text: string }> }> = [];
    for (const item of positioned) {
      const lastRow = rows[rows.length - 1];
      if (lastRow && Math.abs(lastRow.y - item.y) <= 4.6) {
        lastRow.items.push({ x: item.x, width: item.width, text: item.text });
      } else {
        rows.push({ y: item.y, items: [{ x: item.x, width: item.width, text: item.text }] });
      }
    }

    for (const row of rows) {
      row.items.sort((a, b) => a.x - b.x);
      // 合併 kerning 拆分的同欄碎字（gap <= 2.2pt 直接相連；2.2..6.5pt 補空白；> 6.5pt 保留獨立欄位）
      const cells: Array<{ x: number; width: number; text: string }> = [];
      for (const item of row.items) {
        const prev = cells[cells.length - 1];
        if (prev) {
          const gap = item.x - (prev.x + prev.width);
          if (gap <= 2.2) {
            prev.text = `${prev.text}${item.text}`;
            prev.width = Math.max(prev.width, item.x + item.width - prev.x);
            continue;
          }
          if (gap <= 6.5) {
            prev.text = `${prev.text} ${item.text}`;
            prev.width = Math.max(prev.width, item.x + item.width - prev.x);
            continue;
          }
        }
        cells.push({ x: item.x, width: item.width, text: item.text });
      }

      const rowPreview = normalizeStatementLineTypography(cells.map((i) => i.text).join(' '));

      if (isStatementTableHeaderLine(rowPreview) && /(?:\bbal\.?\b|balance|結\s*餘|餘\s*額)/i.test(rowPreview)) {
        let debitX: number | null = null;
        let creditX: number | null = null;
        let amountX: number | null = null;
        let balCell: { x: number; width: number } | null = null;
        for (const cell of cells) {
          const cx = cell.x + cell.width / 2;
          if (/(?:\bbal\.?\b|balance|結\s*餘|餘\s*額)/i.test(cell.text)) balCell = cell;
          else if (/withdraw|debit|outflow|支\s*出|提\s*款|扣\s*款/i.test(cell.text)) debitX = cx;
          else if (/deposit|credit|inflow|存\s*入|收\s*入|入\s*帳/i.test(cell.text)) creditX = cx;
          else if (/amount|金\s*額|簽\s*帳/i.test(cell.text)) amountX = cx;
        }
        if (balCell) {
          colAnchors = {
            debitX,
            creditX,
            amountX,
            balanceLeftX: balCell.x,
            balanceCenterX: balCell.x + balCell.width / 2,
            balanceRightX: balCell.x + balCell.width,
          };
        }
      } else if (colAnchors) {
        if (OPENING_BALANCE_LINE_RE.test(rowPreview)) {
          const nums = rowPreview.match(STMT_NUM_TOKEN_RE);
          if (nums && nums.length > 0) {
            const ob = tokenToCents(nums[nums.length - 1]!);
            if (ob !== null) prevPdfBalanceCents = ob;
          }
        } else {
          const moneyCells = cells
            .map((cell) => ({
              cell,
              norm: normalizeStatementLineTypography(cell.text),
              cx: cell.x + cell.width / 2,
              right: cell.x + cell.width,
            }))
            .filter((mc) => pdfMoneyCellRe.test(mc.norm));

          if (moneyCells.length >= 2) {
            const lastMc = moneyCells[moneyCells.length - 1]!;
            const txMc = moneyCells[moneyCells.length - 2]!;
            const nearBalance =
              Math.abs(lastMc.cx - colAnchors.balanceCenterX) <= 75 ||
              Math.abs(lastMc.right - colAnchors.balanceRightX) <= 55 ||
              lastMc.cell.x >= colAnchors.balanceLeftX - 24;
            if (nearBalance) {
              const balCents = tokenToCents(lastMc.norm);
              const txCents = tokenToCents(txMc.norm);
              const hasExplicitSign =
                /^[+-]|(?:HKD|HK\$|US\$|\$|港元|港幣)\s*[+-]|\b(?:CR|DR)\b|^\(.*\)$/i.test(txMc.norm);
              if (!hasExplicitSign && balCents !== null && txCents !== null && txCents > 0) {
                if (colAnchors.debitX !== null && colAnchors.creditX !== null) {
                  const distD = Math.abs(txMc.cx - colAnchors.debitX);
                  const distC = Math.abs(txMc.cx - colAnchors.creditX);
                  const distB = Math.abs(txMc.cx - colAnchors.balanceCenterX);
                  if (distD < distC && distD < distB && distD <= 80) {
                    txMc.cell.text = `-${txMc.norm.replace(/\s+/g, '')}`;
                  } else if (distC < distD && distC < distB && distC <= 80) {
                    txMc.cell.text = `+${txMc.norm.replace(/\s+/g, '')}`;
                  }
                } else if (prevPdfBalanceCents !== null) {
                  if (prevPdfBalanceCents + txCents === balCents) {
                    txMc.cell.text = `+${txMc.norm.replace(/\s+/g, '')}`;
                  } else if (prevPdfBalanceCents - txCents === balCents) {
                    txMc.cell.text = `-${txMc.norm.replace(/\s+/g, '')}`;
                  }
                }
              }
              if (balCents !== null) prevPdfBalanceCents = balCents;
            }
          } else if (moneyCells.length === 1 && colAnchors.debitX !== null && colAnchors.creditX !== null) {
            const mc = moneyCells[0]!;
            const hasExplicitSign =
              /^[+-]|(?:HKD|HK\$|US\$|\$|港元|港幣)\s*[+-]|\b(?:CR|DR)\b|^\(.*\)$/i.test(mc.norm);
            if (!hasExplicitSign) {
              const distD = Math.abs(mc.cx - colAnchors.debitX);
              const distC = Math.abs(mc.cx - colAnchors.creditX);
              const distB = Math.abs(mc.cx - colAnchors.balanceCenterX);
              if (distD < distC && distD < distB && distD <= 80) {
                mc.cell.text = `-${mc.norm.replace(/\s+/g, '')}`;
              } else if (distC < distD && distC < distB && distC <= 80) {
                mc.cell.text = `+${mc.norm.replace(/\s+/g, '')}`;
              }
            }
          }
        }
      }

      const joined = normalizeStatementLineTypography(cells.map((i) => i.text).join(' '));
      if (joined) allLines.push(joined);
    }
  }

  const headerSample = `${file.name}\n${allLines.slice(0, 25).join('\n')}`;
  const detectedBankHint = detectBankHint(headerSample);

  return {
    pageCount: pdfDoc.numPages,
    parsedPageCount: maxPages,
    truncated,
    lines: allLines,
    detectedBankHint,
  };
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function detectStatementDateContext(lines: string[], fallbackYear: number): {
  year: number;
  statementMonth: number | null;
  isSavingsContext: boolean;
} {
  const sample = lines.slice(0, 40).join('\n');
  const headerTop = lines.slice(0, 12).join('\n');
  const isSavingsContext =
    /(?:savings\s+account|current\s+account|cheque|checking|綜合儲蓄|儲蓄戶口|往來戶口|銀行存款)/i.test(
      headerTop,
    ) &&
    !/(?:credit\s*card|mastercard|visa|chill\s*card|red\s*card|cash\s*back|simply\s*cash|live\s*fresh|信用卡)/i.test(
      headerTop,
    );

  // 2026年12月05日 / 2026-12-05 / 2026/12/05
  const isoMatch = /(20\d{2})[-/年](\d{1,2})[-/月](\d{1,2})/.exec(sample);
  if (isoMatch) {
    return {
      year: Number(isoMatch[1]),
      statementMonth: Number(isoMatch[2]),
      isSavingsContext,
    };
  }

  // 05 DEC 2026 / 05-DEC-2026
  const engMatch =
    /\b(\d{1,2})[\s-]+(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|SEPT|OCT|NOV|DEC)[A-Z]*[\s-]+(20\d{2})\b/i.exec(
      sample,
    );
  if (engMatch) {
    return {
      year: Number(engMatch[3]),
      statementMonth: MONTH_MAP[engMatch[2]!.toUpperCase().slice(0, 3)] ?? null,
      isSavingsContext,
    };
  }

  // DEC 05, 2026
  const monDayYear =
    /\b(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|SEPT|OCT|NOV|DEC)[A-Z]*\s+(\d{1,2}),?\s+(20\d{2})\b/i.exec(
      sample,
    );
  if (monDayYear) {
    return {
      year: Number(monDayYear[3]),
      statementMonth: MONTH_MAP[monDayYear[1]!.toUpperCase().slice(0, 3)] ?? null,
      isSavingsContext,
    };
  }

  // 14/12/2026 or 14-12-2026
  const dmyMatch = /\b(\d{1,2})[/-](\d{1,2})[/-](20\d{2})\b/.exec(sample);
  if (dmyMatch) {
    return {
      year: Number(dmyMatch[3]),
      statementMonth: Number(dmyMatch[2]),
      isSavingsContext,
    };
  }

  const yearOnly = /\b(20\d{2})\b/.exec(sample);
  return {
    year: yearOnly ? Number(yearOnly[1]) : fallbackYear,
    statementMonth: null,
    isSavingsContext,
  };
}

function resolveYearForMonth(
  month: number,
  ctx: { year: number; statementMonth: number | null; sawDecember?: boolean },
): number {
  // 跨年處理：1 月／2 月結單內的 11–12 月交易屬於前一年
  if (ctx.statementMonth !== null && ctx.statementMonth <= 2 && month >= 11) {
    return ctx.year - 1;
  }
  // 12 月結單脈絡中若前文曾見 12 月而後續出現 1 月交易，遞進為下一年
  if (ctx.statementMonth === 12 && ctx.sawDecember && month === 1) {
    return ctx.year + 1;
  }
  return ctx.year;
}

interface DatePrefixMatch {
  dateKey: string;
  month: number;
  hasExplicitYear: boolean;
  rest: string;
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (year < 1970 || year > 2100 || month < 1 || month > 12 || day < 1) return false;
  return day <= getDaysInMonth(year, month);
}

function extractLeadingDate(
  line: string,
  ctx: { year: number; statementMonth: number | null; sawDecember?: boolean },
): DatePrefixMatch | null {
  const s = line.trim();

  // 1. YYYY-MM-DD 或 YYYY/MM/DD（可跟第二個記帳日期）
  const ymd = /^(20\d{2})[-/](\d{1,2})[-/](\d{1,2})(?:\s+(?:20\d{2}[-/])?\d{1,2}[-/]\d{1,2})?(?:\s+(.*))?$/.exec(
    s,
  );
  if (ymd) {
    const y = Number(ymd[1]);
    const m = Number(ymd[2]);
    const d = Number(ymd[3]);
    if (isValidCalendarDate(y, m, d)) {
      return {
        dateKey: `${y}-${pad2(m)}-${pad2(d)}`,
        month: m,
        hasExplicitYear: true,
        rest: (ymd[4] ?? '').trim(),
      };
    }
  }

  // 2. DD/MM/YYYY、DD-MM-YYYY、DD/MM、DD-MM（常見恒生／中銀／渣打／東亞／Mox）
  const dmy =
    /^(\d{1,2})([/-])(\d{1,2})(?:\2(20\d{2}|\d{2}))?(?:\s+\d{1,2}[/-]\d{1,2}(?:[/-](?:20\d{2}|\d{2}))?)?(?:\s+(.*))?$/.exec(
      s,
    );
  if (dmy) {
    const d = Number(dmy[1]);
    const m = Number(dmy[3]);
    const hasYear = Boolean(dmy[4]);
    const y = dmy[4]
      ? dmy[4].length === 2
        ? 2000 + Number(dmy[4])
        : Number(dmy[4])
      : resolveYearForMonth(m, ctx);
    if (isValidCalendarDate(y, m, d)) {
      return {
        dateKey: `${y}-${pad2(m)}-${pad2(d)}`,
        month: m,
        hasExplicitYear: hasYear,
        rest: (dmy[5] ?? '').trim(),
      };
    }
  }

  // 3. DD MMM [YYYY] / DD-MMM-YYYY / DD-MMM-YY / DDMMM
  const dMon =
    /^(\d{1,2})[\s-]*(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|SEPT|OCT|NOV|DEC)(?:(?:[\s-]+(20\d{2})|-(\d{2})(?=\s|$)))?(?:\s+\d{1,2}[\s-]*(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|SEPT|OCT|NOV|DEC)(?:(?:[\s-]+20\d{2}|-\d{2}(?=\s|$)))?)?(?:\s+(.*))?$/i.exec(
      s,
    );
  if (dMon) {
    const d = Number(dMon[1]);
    const m = MONTH_MAP[dMon[2]!.toUpperCase().slice(0, 3)];
    if (m) {
      const yrStr = dMon[3] ?? dMon[4];
      const hasYear = Boolean(yrStr);
      const y = yrStr
        ? yrStr.length === 2
          ? 2000 + Number(yrStr)
          : Number(yrStr)
        : resolveYearForMonth(m, ctx);
      if (isValidCalendarDate(y, m, d)) {
        return {
          dateKey: `${y}-${pad2(m)}-${pad2(d)}`,
          month: m,
          hasExplicitYear: hasYear,
          rest: (dMon[5] ?? '').trim(),
        };
      }
    }
  }

  // 4. MMM DD[, YYYY]（美式／部分虛擬銀行）
  const monD =
    /^(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|SEPT|OCT|NOV|DEC)\s+(\d{1,2})(?:,?\s*(20\d{2}))?(?:\s+(.*))?$/i.exec(
      s,
    );
  if (monD) {
    const m = MONTH_MAP[monD[1]!.toUpperCase().slice(0, 3)];
    const d = Number(monD[2]);
    if (m) {
      const hasYear = Boolean(monD[3]);
      const y = monD[3] ? Number(monD[3]) : resolveYearForMonth(m, ctx);
      if (isValidCalendarDate(y, m, d)) {
        return {
          dateKey: `${y}-${pad2(m)}-${pad2(d)}`,
          month: m,
          hasExplicitYear: hasYear,
          rest: (monD[4] ?? '').trim(),
        };
      }
    }
  }

  // 5. 中文日期：12月03日 或 2026年12月03日
  const cnDate = /^(?:(20\d{2})年)?(\d{1,2})月(\d{1,2})日?(?:\s+(.*))?$/.exec(s);
  if (cnDate) {
    const m = Number(cnDate[2]);
    const d = Number(cnDate[3]);
    const hasYear = Boolean(cnDate[1]);
    const y = cnDate[1] ? Number(cnDate[1]) : resolveYearForMonth(m, ctx);
    if (isValidCalendarDate(y, m, d)) {
      return {
        dateKey: `${y}-${pad2(m)}-${pad2(d)}`,
        month: m,
        hasExplicitYear: hasYear,
        rest: (cnDate[4] ?? '').trim(),
      };
    }
  }

  return null;
}

const STATEMENT_MONEY_CORE_SRC =
  '(?:(?:\\d{1,3}(?:,\\d{3})+|\\d+)\\.\\d{1,2}|\\d{1,3}(?:,\\d{3})+)';
const STATEMENT_CURRENCY_SRC = '(?:HKD|HK\\$|US\\$|\\$|港元|港幣)';
const STATEMENT_SIGNED_INT_SRC =
  `(?:[+-](?:${STATEMENT_CURRENCY_SRC}\\s*)?\\d+|(?:${STATEMENT_CURRENCY_SRC})\\s*[+-]?\\s*\\d+|\\(\\s*(?:${STATEMENT_CURRENCY_SRC}\\s*)?\\d+\\s*\\)|\\d+\\s*(?:CR|DR))`;
const STATEMENT_MONEY_CELL_SRC =
  `(?:[+-]?(?:${STATEMENT_CURRENCY_SRC}\\s*)?[+-]?\\(?${STATEMENT_MONEY_CORE_SRC}\\)?(?:\\s*(?:CR|DR|HKD))?|\\((?:${STATEMENT_CURRENCY_SRC}\\s*)?${STATEMENT_MONEY_CORE_SRC}\\)|${STATEMENT_SIGNED_INT_SRC})`;

const TRAILING_AMOUNT_CHECK_RE = new RegExp(`(?:${STATEMENT_MONEY_CELL_SRC})$`, 'i');

/**
 * 預處理折行 PDF 交易：若某行以合法日期開頭但行尾無金額，且緊接下一行（非噪音、非新日期）補上金額，將其安全合併為單行。
 */
function mergeWrappedStatementLines(
  lines: string[],
  ctx: { year: number; statementMonth: number | null },
): string[] {
  const merged: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const cur = lines[i]!.trim();
    if (!cur) continue;
    const dm = extractLeadingDate(cur, ctx);
    if (dm && !TRAILING_AMOUNT_CHECK_RE.test(dm.rest) && i + 1 < lines.length) {
      const next = lines[i + 1]!.trim();
      if (
        next &&
        !NOISE_PATTERNS.some((re) => re.test(next)) &&
        !extractLeadingDate(next, ctx)
      ) {
        const combined = `${cur} ${next}`.replace(/\s+/g, ' ').trim();
        const combinedDm = extractLeadingDate(combined, ctx);
        if (combinedDm && TRAILING_AMOUNT_CHECK_RE.test(combinedDm.rest)) {
          merged.push(combined);
          i += 1;
          continue;
        }
        if (i + 2 < lines.length) {
          const next2 = lines[i + 2]!.trim();
          if (
            next2 &&
            !NOISE_PATTERNS.some((re) => re.test(next2)) &&
            !extractLeadingDate(next2, ctx)
          ) {
            const combined2 = `${combined} ${next2}`.replace(/\s+/g, ' ').trim();
            const combined2Dm = extractLeadingDate(combined2, ctx);
            if (combined2Dm && TRAILING_AMOUNT_CHECK_RE.test(combined2Dm.rest)) {
              merged.push(combined2);
              i += 2;
              continue;
            }
          }
        }
      }
    }
    merged.push(cur);
  }
  return merged;
}

export function guessCategoryForStatementMerchant(
  merchant: string,
  merchantRules: MerchantRuleDto[],
  expenseAccounts: AccountDto[],
  txKind: 'expense' | 'income' | 'refund' | 'transfer',
  learningMemory?: LocalLearningMemoryDto | null,
): {
  id: string | null;
  name: string | null;
  canonicalMerchantName: string | null;
  preferredTxKind: 'expense' | 'income' | 'refund' | 'transfer' | null;
  counterAccountId: string | null;
  learningMatched: boolean;
} {
  const norm = normalizeMerchantName(merchant);
  const activeExpense = expenseAccounts.filter((a) => a.kind === 'expense' && a.isActive);
  const validExpIds = new Set(activeExpense.map((a) => a.id));

  // 1. 用戶顯式建立之商戶規則最優先（priority 數字愈小愈優先）
  const matchedRule = merchantRules
    .filter((r) => r.isActive)
    .sort((a, b) => a.priority - b.priority)
    .find((r) => {
      const kw = normalizeMerchantName(r.keyword);
      return kw.length > 0 && norm.includes(kw);
    });
  if (matchedRule) {
    const acc = activeExpense.find((a) => a.id === matchedRule.expenseAccountId);
    if (acc) {
      return {
        id: acc.id,
        name: acc.name,
        canonicalMerchantName: null,
        preferredTxKind: null,
        counterAccountId: null,
        learningMatched: false,
      };
    }
  }

  // 2. 本機持續學習記憶
  if (learningMemory) {
    const learned = lookupLearningSuggestion(learningMemory, merchant, txKind, validExpIds);
    if (learned) {
      const acc = learned.expenseAccountId
        ? activeExpense.find((a) => a.id === learned.expenseAccountId)
        : undefined;
      return {
        id: acc?.id ?? null,
        name: acc?.name ?? null,
        canonicalMerchantName: learned.canonicalMerchantName,
        preferredTxKind: learned.preferredTxKind,
        counterAccountId: learned.counterAccountId,
        learningMatched: true,
      };
    }
  }

  // 3. 香港常見商戶英／中文關鍵字
  for (const hint of ENGLISH_CATEGORY_HINTS) {
    if (hint.keywords.test(merchant)) {
      const acc = activeExpense.find((a) =>
        hint.categoryTokens.some((tok) => a.name.includes(tok)),
      );
      if (acc) {
        return {
          id: acc.id,
          name: acc.name,
          canonicalMerchantName: null,
          preferredTxKind: null,
          counterAccountId: null,
          learningMatched: false,
        };
      }
    }
  }

  const fallback = activeExpense.find((a) => a.name === '待分類') ?? activeExpense[0] ?? null;
  return {
    id: fallback?.id ?? null,
    name: fallback?.name ?? null,
    canonicalMerchantName: null,
    preferredTxKind: null,
    counterAccountId: null,
    learningMatched: false,
  };
}

const STORE_OR_CODE_PREFIX_RE =
  /(?:\b(?:store|shop|branch|unit|room|rm|flat|floor|block|blk|lot|no\.?|number|ref|id|code|terminal|pos|stn|station|gate|counter|hk)|#)\s*$/i;
const FX_PREFIX_RE =
  /(?:\b(?:USD|JPY|EUR|GBP|CNY|RMB|TWD|SGD|AUD|CAD|KRW|THB|CHF|NZD|MYR)|@)\s*$/i;

function extractTrailingAmountFields(rest: string): { descPart: string; amtToken: string } | null {
  const FLEX_CELL = `(${STATEMENT_MONEY_CELL_SRC})`;

  const twoStdRe = new RegExp(
    `^(.*?)\\s+${FLEX_CELL}\\s+${FLEX_CELL}$`,
    'i',
  );
  const twoMatch = twoStdRe.exec(rest);
  if (twoMatch && twoMatch[1]!.trim().length >= 2) {
    const rawDesc = twoMatch[1]!.trim();
    const firstAmt = twoMatch[2]!.trim();
    const secondAmt = twoMatch[3]!.trim();
    // 若第一個金額前緊接外幣代碼或 @（如 OPENAI LLC USD 20.00 156.40），最後一個金額才是港幣結算額
    if (FX_PREFIX_RE.test(rawDesc)) {
      return {
        descPart: `${rawDesc} ${firstAmt}`.trim(),
        amtToken: secondAmt,
      };
    }
    if (!STORE_OR_CODE_PREFIX_RE.test(rawDesc)) {
      return {
        descPart: rawDesc,
        amtToken: firstAmt,
      };
    }
  }

  // 支援空白千分位（如 05 JAN SHOPPING 1 234.50），但若前綴為 STORE/BRANCH/NO 等分店編號則排除
  const SPACE_NUM = '\\d{1,3}(?: \\d{3})+\\.\\d{2}';
  const SPACE_TOKEN = `([+-]?(?:(?:HKD|HK\\$|\\$)\\s*)?[+-]?\\(?${SPACE_NUM}\\)?(?:\\s*(?:CR|DR))?)`;
  const oneSpaceRe = new RegExp(`^(.*?)\\s+${SPACE_TOKEN}$`, 'i');
  const spaceMatch = oneSpaceRe.exec(rest);
  if (
    spaceMatch &&
    spaceMatch[1]!.trim().length >= 2 &&
    !STORE_OR_CODE_PREFIX_RE.test(spaceMatch[1]!.trim())
  ) {
    return {
      descPart: spaceMatch[1]!.trim(),
      amtToken: spaceMatch[2]!.trim(),
    };
  }

  const oneStdRe = new RegExp(`^(.*?)\\s+${FLEX_CELL}$`, 'i');
  const oneMatch = oneStdRe.exec(rest);
  if (oneMatch && oneMatch[1]!.trim().length >= 2) {
    return {
      descPart: oneMatch[1]!.trim(),
      amtToken: oneMatch[2]!.trim(),
    };
  }

  return null;
}

const STMT_NUM_TOKEN_RE = new RegExp(STATEMENT_MONEY_CELL_SRC, 'gi');
const RIGHTMOST_AMT_CELL_RE = new RegExp(`^(.*?)\\s+(${STATEMENT_MONEY_CELL_SRC})$`, 'i');
const RIGHTMOST_PLACEHOLDER_CELL_RE = /^(.*?)\s+(---|--|—|–|-|\/|nil|N\/A|\*)$/i;
const OPENING_BALANCE_LINE_RE =
  /balance\s*b\/f|opening\s+balance|brought\s+forward|承前結餘|承上結餘|期初結餘|上期結餘/i;

function tokenToCents(tok: string): number | null {
  try {
    const n = parseHkdStringToCents(tok.replace(/[^0-9.]/g, ''));
    return Number.isSafeInteger(n) ? n : null;
  } catch {
    return null;
  }
}

/** 標題列（支援單行或跨 3 行折行表頭）同時含日期＋結餘欄＋說明／收支欄，視為「帶 Balance 結餘欄」的銀行戶口月結單 */
export function hasStatementBalanceColumn(lines: string[]): boolean {
  const isHeaderWindow = (text: string) =>
    /(?:\bdate\b|日\s*期)/i.test(text) &&
    /(?:\bbal\.?\b|balance|結\s*餘|餘\s*額)/i.test(text) &&
    /description|details|particulars|transaction|withdraw|debit|deposit|credit|amount|摘\s*要|交\s*易|詳\s*情|支\s*出|存\s*入|提\s*款|金\s*額|商\s*戶|項\s*目/i.test(
      text,
    );
  if (lines.some(isHeaderWindow)) return true;
  const cap = Math.min(lines.length, 45);
  for (let i = 0; i < cap; i++) {
    const windowText = lines.slice(i, Math.min(cap, i + 3)).join(' ');
    if (isHeaderWindow(windowText)) return true;
  }
  return false;
}

/**
 * 帶結餘欄的月結單：
 * 1) 由右至左掃描行尾「[支出|占位符] [存入|占位符] 結餘」
 * 2) 若金額與結餘之間夾著文字欄（例如「月薪」「增值」「交通」備註），仍可準確抽出真實交易金額並排除結餘欄
 * 3) 若僅有無簽署小整數金額緊鄰結餘（且前綴非 STORE/#），亦予以識別
 */
function splitBalanceColumn(rest: string): {
  rest: string;
  txAmountCents: number;
  balanceCents: number;
  colDir: 'in' | 'out' | null;
} | null {
  const balMatch = RIGHTMOST_AMT_CELL_RE.exec(rest.trim());
  if (!balMatch) return null;
  const balanceCents = tokenToCents(balMatch[2]!);
  if (balanceCents === null) return null;

  let cursor = balMatch[1]!.trim();
  const middleCells: Array<{ kind: 'amt' | 'placeholder'; raw: string; cents: number }> = [];

  // 最多向左吸收 3 個數值或空白欄占位符（如 Debit / Credit / FX）
  for (let step = 0; step < 3; step++) {
    const amtM = RIGHTMOST_AMT_CELL_RE.exec(cursor);
    if (amtM && amtM[1]!.trim().length >= 1) {
      const c = tokenToCents(amtM[2]!) ?? 0;
      middleCells.unshift({ kind: 'amt', raw: amtM[2]!.trim(), cents: c });
      cursor = amtM[1]!.trim();
      continue;
    }
    const phM = RIGHTMOST_PLACEHOLDER_CELL_RE.exec(cursor);
    if (phM && phM[1]!.trim().length >= 1) {
      middleCells.unshift({ kind: 'placeholder', raw: phM[2]!, cents: 0 });
      cursor = phM[1]!.trim();
      continue;
    }
    break;
  }

  // Fallback A：Amount 與 Balance 之間夾有文字欄（如 `SALARY +15,500.00 月薪 20,000.00`）
  if (middleCells.length === 0 && cursor.length >= 4) {
    const scanRe = new RegExp(`(?:^|\\s)(${STATEMENT_MONEY_CELL_SRC})(?=\\s|$)`, 'gi');
    const hits: Array<{ index: number; raw: string; cents: number; before: string }> = [];
    let hm: RegExpExecArray | null;
    while ((hm = scanRe.exec(cursor)) !== null) {
      const rawTok = hm[1]!.trim();
      const startIdx = hm.index + (hm[0].startsWith(' ') ? 1 : 0);
      const before = cursor.slice(0, startIdx).trim();
      const cents = tokenToCents(rawTok);
      if (cents !== null && cents > 0 && before.length >= 2) {
        hits.push({ index: startIdx, raw: rawTok, cents, before });
      }
    }
    const nonFxHits = hits.filter((h) => !(hits.length === 1 && FX_PREFIX_RE.test(h.before)));
    const nonCodeHits = nonFxHits.filter((h) => !STORE_OR_CODE_PREFIX_RE.test(h.before));
    const chosenHit =
      nonCodeHits.length > 0
        ? nonCodeHits[nonCodeHits.length - 1]!
        : nonFxHits.length > 0
          ? nonFxHits[nonFxHits.length - 1]!
          : null;
    if (chosenHit) {
      return {
        rest: `${chosenHit.before} ${chosenHit.raw}`,
        txAmountCents: chosenHit.cents,
        balanceCents,
        colDir: null,
      };
    }

    // Fallback B：無簽署 1–3 位整數緊貼 Balance 前方（如 `MTR 16 19,984.00`）
    const tinyIntMatch = /^(.*?)\s+(\d{1,3})$/.exec(cursor);
    if (
      tinyIntMatch &&
      tinyIntMatch[1]!.trim().length >= 2 &&
      !STORE_OR_CODE_PREFIX_RE.test(tinyIntMatch[1]!.trim())
    ) {
      const tinyCents = tokenToCents(tinyIntMatch[2]!);
      if (tinyCents !== null && tinyCents > 0) {
        return {
          rest: `${tinyIntMatch[1]!.trim()} ${tinyIntMatch[2]!}`,
          txAmountCents: tinyCents,
          balanceCents,
          colDir: null,
        };
      }
    }
  }

  if (middleCells.length === 0 || cursor.length < 2) return null;

  // 若僅有 1 個金額且前面緊接外幣代碼（如 OPENAI LLC USD 20.00 156.40），此處 156.40 是港幣金額而非結餘
  if (
    middleCells.length === 1 &&
    middleCells[0]!.kind === 'amt' &&
    FX_PREFIX_RE.test(cursor)
  ) {
    return null;
  }

  // 若有 2 個金額且最左金額前緊接外幣代碼（如 OPENAI LLC USD 20.00 156.40 19,093.60），保留外幣於描述並取第 2 個港幣金額
  if (
    middleCells.length >= 2 &&
    middleCells[0]!.kind === 'amt' &&
    FX_PREFIX_RE.test(cursor)
  ) {
    const fxCell = middleCells.shift()!;
    cursor = `${cursor} ${fxCell.raw}`.trim();
  }

  const nonZeroCells = middleCells.filter((c) => c.kind === 'amt' && c.cents > 0);
  if (nonZeroCells.length === 0) return null;

  let colDir: 'in' | 'out' | null = null;
  if (middleCells.length === 2) {
    const [first, second] = middleCells;
    // [Debit, Credit] 雙欄結構：左欄非零右欄為 0/- 代表支出；左欄為 0/- 右欄非零代表存入
    if (first!.cents > 0 && second!.cents === 0) colDir = 'out';
    else if (first!.cents === 0 && second!.cents > 0) colDir = 'in';
  }

  const chosen = nonZeroCells[0]!;
  return {
    rest: `${cursor} ${chosen.raw}`,
    txAmountCents: chosen.cents,
    balanceCents,
    colDir,
  };
}

export interface StatementSemanticRow {
  occurredAt: string;
  merchantName: string;
  amountCents: number;
  txKind: 'expense' | 'income' | 'refund' | 'transfer';
  expenseAccountId: string | null;
  expenseAccountName: string | null;
  counterAccountId?: string | null;
  revenueAccountId?: string | null;
  transferDirection?: 'out' | 'in';
  semanticTag?: StatementSemanticTag | null;
  unmatchedAccountHint?: string | null;
  confidence?: 'high' | 'medium' | 'low';
  isPaymentNotice?: boolean;
  learningMatched?: boolean;
  rawLine?: string;
}

const ATM_WITHDRAWAL_RE =
  /\batm\b|cash\s*withdrawal|cash\s*advance|櫃員機|提款|提取現金|現金提取|jetco|銀通/i;
const BANK_CARD_REPAYMENT_RE =
  /(?:credit\s*card|visa|mastercard|amex|\bcc\b)[\s-]*(?:payment|repayment|autopay|bill|settle(?:ment)?)|card\s*(?:bill\s*)?(?:payment|repayment)|pay\s*(?:credit\s*)?card|settle\s*(?:credit\s*)?card|autopay[\s-]*(?:to[\s-]*)?(?:credit[\s-]*)?card|繳付卡數|信用卡還款|還信用卡|還卡數|還卡|找卡數|信用卡付款|信用卡結欠|卡數繳費/i;
const EXPLICIT_TOPUP_RE =
  /(?:top[\s-]*up|reload|add\s*value|\baavs\b|增值|自動增值|wallet\s*transfer|edda\s*topup)/i;
const EXPLICIT_SELF_TRANSFER_RE =
  /\bself\b|own\s*account|自己|本人|同名|互轉|internal\s*transfer/i;
const REFUND_KEYWORD_RE = /\b(?:refund|cashback|rebate|reversal)\b|退款|退回|回贈|退稅/i;
const INCOME_SALARY_DIVIDEND_RE =
  /salary|payroll|出糧|薪金|interest\s+paid|bank\s+interest|利息|dividend|股息|bonus|花紅|雙糧/i;

/**
 * CSV 與 PDF 共用的「轉帳識別層＋退款沖銷＋同批次 FPS 一出一入淨額配對」引擎：
 * 1. 識別 ATM 提款 → 現金帳戶（transfer）
 * 2. 識別 Octopus / AlipayHK / PayMe / WeChat 增值 → 對應電子錢包（transfer）
 * 3. 識別銀行繳付信用卡數 → 信用卡負債帳戶（transfer）；信用卡端還款通知標記 isPaymentNotice
 * 4. 識別正數退款（REFUND / 回贈）→ refund 沖銷原消費分類（唔再一律當薪金收入）
 * 5. 識別 SELF / 同名互轉及同批次 72 小時內「同額一出一入 FPS」→ 成對標記 transfer（out + in 淨額化為 0）
 */
export function applySharedStatementSemantics<T extends StatementSemanticRow>(
  rows: T[],
  options: {
    accounts: AccountDto[];
    targetAccountId?: string | null;
    merchantRules?: MerchantRuleDto[];
    learningMemory?: LocalLearningMemoryDto | null;
  },
): T[] {
  const { accounts, targetAccountId, merchantRules = [], learningMemory = null } = options;
  const targetAccount = targetAccountId ? accounts.find((a) => a.id === targetAccountId) : undefined;
  const isCreditCardTarget = targetAccount?.kind === 'liability';
  const otherPayment = accounts.filter(
    (a) =>
      a.isActive &&
      (a.kind === 'asset' || a.kind === 'liability') &&
      a.id !== targetAccountId,
  );
  const otherAssets = otherPayment.filter((a) => a.kind === 'asset');
  const liabilities = otherPayment.filter((a) => a.kind === 'liability');

  const findCashAccount = (): AccountDto | undefined =>
    otherAssets.find((a) => a.subType === 'cash' || /cash|現金/i.test(a.name)) ?? otherAssets[0];

  const findCardAccount = (merchant: string): AccountDto | undefined => {
    const lower = merchant.toLowerCase();
    return (
      liabilities.find((c) => {
        const nm = c.name.toLowerCase();
        return (nm.length >= 2 && lower.includes(nm)) ||
          (/mox/i.test(merchant) && /mox/i.test(c.name)) ||
          (/hsbc|滙豐|匯豐/i.test(merchant) && /hsbc|滙豐|匯豐/i.test(c.name)) ||
          (/boc|中銀/i.test(merchant) && /boc|中銀/i.test(c.name));
      }) ?? liabilities[0]
    );
  };

  const detectExplicitWalletBrand = (
    text: string,
  ): { label: string; account: AccountDto | undefined } | null => {
    if (/alipay|支付寶/i.test(text)) {
      return {
        label: 'AlipayHK',
        account: otherAssets.find((a) => /alipay|支付寶/i.test(a.name)),
      };
    }
    if (/wechat|微信/i.test(text)) {
      return {
        label: 'WeChat Pay HK',
        account: otherAssets.find((a) => /wechat|微信/i.test(a.name)),
      };
    }
    if (/payme/i.test(text)) {
      return {
        label: 'PayMe',
        account: otherAssets.find((a) => /payme/i.test(a.name)),
      };
    }
    if (/octopus|八達通/i.test(text)) {
      return {
        label: '八達通',
        account: otherAssets.find((a) => a.subType === 'octopus' || /octopus|八達通/i.test(a.name)),
      };
    }
    return null;
  };

  const findWalletAccount = (text: string): AccountDto | undefined => {
    const brand = detectExplicitWalletBrand(text);
    if (brand) return brand.account;
    return (
      otherAssets.find((a) => a.subType === 'ewallet') ??
      otherAssets.find((a) => a.subType === 'bank') ??
      otherAssets[0]
    );
  };

  // v9.0: 通用 FPS / SELF 互轉只配對「另一銀行戶口」，絕不臆測 PayMe
  const findSelfTransferAccount = (): AccountDto | undefined =>
    targetAccountId ? (findOtherBankAccountForFps(accounts, targetAccountId) ?? undefined) : undefined;

  const out = rows.map((r) => ({ ...r }));

  for (const row of out) {
    const m = row.merchantName;
    const semText = row.rawLine ? `${m} ${row.rawLine}` : m;
    if (isCreditCardTarget) {
      if (
        CREDIT_CARD_PAYMENT_PATTERNS.some((re) => re.test(m)) ||
        /fps\s+payment\s+received/i.test(m)
      ) {
        row.isPaymentNotice = true;
        row.semanticTag = 'payment_notice';
      } else if (row.txKind === 'income' || (REFUND_KEYWORD_RE.test(m) && !INCOME_SALARY_DIVIDEND_RE.test(m))) {
        row.txKind = 'refund';
        row.semanticTag = 'refund';
        if (!row.expenseAccountId || row.expenseAccountName === '待分類') {
          const g = guessCategoryForStatementMerchant(m, merchantRules, accounts, 'refund', learningMemory);
          row.expenseAccountId = g.id;
          row.expenseAccountName = g.name;
        }
      }
      continue;
    }

    // 資產／銀行帳戶
    // 0. 明確收款語意（PAYME RECEIVED / FPS RECEIVED / 收到）優先修正為收入，避免被預設支出或誤負號蓋過
    if (
      row.txKind === 'expense' &&
      !OUTFLOW_SENT_KEYWORD_RE.test(semText) &&
      !EXPLICIT_TOPUP_RE.test(semText) &&
      INFLOW_RECEIVED_KEYWORD_RE.test(semText)
    ) {
      row.txKind = 'income';
      row.expenseAccountId = null;
      row.expenseAccountName = null;
      row.counterAccountId = null;
      row.revenueAccountId =
        row.revenueAccountId ?? resolveRevenueAccountForIncome(row.merchantName, accounts)?.id ?? null;
      row.unmatchedAccountHint = null;
      row.confidence = 'high';
      continue;
    }

    if (row.txKind === 'income' && !REFUND_KEYWORD_RE.test(m)) {
      row.revenueAccountId =
        row.revenueAccountId ?? resolveRevenueAccountForIncome(row.merchantName, accounts)?.id ?? null;
    }

    if (row.txKind === 'income' && REFUND_KEYWORD_RE.test(m) && !INCOME_SALARY_DIVIDEND_RE.test(m)) {
      const g = guessCategoryForStatementMerchant(m, merchantRules, accounts, 'refund', learningMemory);
      row.txKind = 'refund';
      row.expenseAccountId = g.id;
      row.expenseAccountName = g.name;
      row.semanticTag = 'refund';
      row.confidence = row.expenseAccountName && row.expenseAccountName !== '待分類' ? 'high' : 'medium';
      continue;
    }

    if (row.learningMatched) continue;

    if (targetAccount && otherPayment.length > 0) {
      // 1. ATM 提款 → 現金
      if (row.txKind === 'expense' && ATM_WITHDRAWAL_RE.test(semText)) {
        const cash = findCashAccount();
        if (cash) {
          row.txKind = 'transfer';
          row.counterAccountId = cash.id;
          row.transferDirection = 'out';
          row.expenseAccountId = null;
          row.expenseAccountName = null;
          row.semanticTag = 'atm';
          row.unmatchedAccountHint = null;
          row.confidence = 'high';
          continue;
        }
      }

      // 2. 銀行繳付信用卡卡數 → 信用卡負債帳戶
      if (
        row.txKind === 'expense' &&
        (BANK_CARD_REPAYMENT_RE.test(semText) || CREDIT_CARD_PAYMENT_PATTERNS.some((re) => re.test(semText)))
      ) {
        const card = findCardAccount(semText);
        if (card) {
          row.txKind = 'transfer';
          row.counterAccountId = card.id;
          row.transferDirection = 'out';
          row.expenseAccountId = null;
          row.expenseAccountName = null;
          row.semanticTag = 'card_payment';
          row.unmatchedAccountHint = null;
          row.confidence = 'high';
          continue;
        }
      }

      // 3. 電子錢包／八達通增值 → 嚴格對應同名錢包帳戶（若帳本未建立該錢包則標記 unmatchedAccountHint，禁止靜默跌入 PayMe）
      const isBankOctopusTopup =
        targetAccount.subType === 'bank' && /(?:^|\b)octopus(?:\b|$)|八達通/i.test(semText);
      if (row.txKind === 'expense' && (EXPLICIT_TOPUP_RE.test(semText) || isBankOctopusTopup)) {
        const explicitBrand = detectExplicitWalletBrand(semText);
        if (explicitBrand) {
          row.txKind = 'transfer';
          row.transferDirection = 'out';
          row.expenseAccountId = null;
          row.expenseAccountName = null;
          row.semanticTag = 'topup';
          if (explicitBrand.account) {
            row.counterAccountId = explicitBrand.account.id;
            row.unmatchedAccountHint = null;
            row.confidence = 'high';
          } else {
            row.counterAccountId = null;
            row.unmatchedAccountHint = explicitBrand.label;
            row.confidence = 'low';
          }
          continue;
        }
        const wallet = findWalletAccount(semText);
        if (wallet) {
          row.txKind = 'transfer';
          row.counterAccountId = wallet.id;
          row.transferDirection = 'out';
          row.expenseAccountId = null;
          row.expenseAccountName = null;
          row.semanticTag = 'topup';
          row.unmatchedAccountHint = null;
          row.confidence = 'high';
          continue;
        }
      }

      // 4. 明確標示 SELF / 本人同名互轉（若無第二銀行戶口，改提示用戶指定，絕不臆測 PayMe）
      if (EXPLICIT_SELF_TRANSFER_RE.test(semText) && !INCOME_SALARY_DIVIDEND_RE.test(m)) {
        const peer = findSelfTransferAccount();
        row.transferDirection = row.txKind === 'income' ? 'in' : 'out';
        row.txKind = 'transfer';
        row.expenseAccountId = null;
        row.expenseAccountName = null;
        row.revenueAccountId = null;
        row.semanticTag = 'self_transfer';
        if (peer) {
          row.counterAccountId = peer.id;
          row.unmatchedAccountHint = null;
          row.confidence = 'high';
        } else {
          row.counterAccountId = null;
          row.unmatchedAccountHint = '其他銀行戶口';
          row.confidence = 'low';
        }
        continue;
      }
    }

    if (detectGenericFpsTransfer(m) && !row.semanticTag) {
      row.semanticTag = 'fps';
      row.confidence = 'low';
    } else if (!row.confidence) {
      row.confidence =
        row.txKind === 'income' || (row.expenseAccountName && row.expenseAccountName !== '待分類')
          ? 'high'
          : 'low';
    }
  }

  // Pass 2：同批次 72 小時內「同額一出一入 FPS／轉帳」自動配對淨額化
  if (!isCreditCardTarget && targetAccount && otherPayment.length > 0) {
    const peer = findSelfTransferAccount();
    const isFpsOrTrfLike = (m: string) =>
      !INCOME_SALARY_DIVIDEND_RE.test(m) &&
      (detectGenericFpsTransfer(m) ||
        /\b(?:fps|transfer|trf|edda|self|轉帳|轉數快|過數)\b/i.test(m));

    const usedIdx = new Set<number>();
    for (let i = 0; i < out.length; i++) {
      if (usedIdx.has(i)) continue;
      const a = out[i]!;
      const aIsOut =
        a.txKind === 'expense' || (a.txKind === 'transfer' && a.transferDirection !== 'in');
      if (!aIsOut || !isFpsOrTrfLike(a.merchantName)) continue;

      const aMs = Date.parse(a.occurredAt);
      let matchJ = -1;
      let bestDiff = Infinity;
      for (let j = 0; j < out.length; j++) {
        if (i === j || usedIdx.has(j)) continue;
        const b = out[j]!;
        const bIsIn =
          b.txKind === 'income' || (b.txKind === 'transfer' && b.transferDirection === 'in');
        if (!bIsIn || b.amountCents !== a.amountCents || !isFpsOrTrfLike(b.merchantName)) continue;
        const diff = Math.abs(Date.parse(b.occurredAt) - aMs);
        if (diff <= 3 * 86400_000 && diff < bestDiff) {
          bestDiff = diff;
          matchJ = j;
        }
      }

      if (matchJ >= 0) {
        usedIdx.add(i);
        usedIdx.add(matchJ);
        const b = out[matchJ]!;
        a.txKind = 'transfer';
        a.counterAccountId = peer?.id ?? null;
        a.unmatchedAccountHint = peer ? null : '其他銀行戶口';
        a.transferDirection = 'out';
        a.expenseAccountId = null;
        a.expenseAccountName = null;
        a.revenueAccountId = null;
        a.semanticTag = 'paired_self_transfer';
        a.confidence = peer ? 'high' : 'low';

        b.txKind = 'transfer';
        b.counterAccountId = peer?.id ?? null;
        b.unmatchedAccountHint = peer ? null : '其他銀行戶口';
        b.transferDirection = 'in';
        b.expenseAccountId = null;
        b.expenseAccountName = null;
        b.revenueAccountId = null;
        b.semanticTag = 'paired_self_transfer';
        b.confidence = peer ? 'high' : 'low';
      }
    }
  }

  // 最終確保所有收入行均已填入正確語意的收入分類
  for (const row of out) {
    if (row.txKind === 'income') {
      row.revenueAccountId =
        row.revenueAccountId ?? resolveRevenueAccountForIncome(row.merchantName, accounts)?.id ?? null;
    } else if (row.revenueAccountId) {
      row.revenueAccountId = null;
    }
  }

  return out;
}

/**
 * v9.1: 計數型月結單重複比對引擎（支援 CSV/PDF 跨格式重匯、收入／轉帳／退款及同日同額多筆配對，忽略 adjustment 校準分錄）。
 */
export function markStatementDuplicates<
  T extends {
    dateKey?: string;
    occurredAt: string;
    amountCents: number;
    merchantName: string;
    rawMerchantName?: string;
    txKind: string;
  },
>(
  rows: T[],
  existingEntries: JournalEntryDto[],
  targetAccountId?: string | null,
): boolean[] {
  const exactCounts = new Map<string, number>();
  const accountDateAmtCounts = new Map<string, number>();
  const globalDateAmtCounts = new Map<string, number>();
  const inc = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1);
  const dec = (m: Map<string, number>, k: string) => {
    const v = m.get(k) ?? 0;
    if (v > 0) m.set(k, v - 1);
    return v > 0;
  };

  for (const e of existingEntries) {
    if (e.txKind === 'adjustment') continue;
    const dk = getHkDateKey(e.occurredAt);
    const norm = normalizeMerchantName(e.merchantName);
    inc(exactCounts, `${dk}|${e.amountCents}|${norm}`);
    inc(globalDateAmtCounts, `${dk}|${e.amountCents}`);
    if (targetAccountId && e.lines.some((l) => l.accountId === targetAccountId)) {
      inc(accountDateAmtCounts, `${dk}|${e.amountCents}`);
    }
  }

  return rows.map((row) => {
    const dk = row.dateKey ?? getHkDateKey(row.occurredAt);
    const daKey = `${dk}|${row.amountCents}`;
    const fp1 = `${daKey}|${normalizeMerchantName(row.merchantName)}`;
    const fp2 = row.rawMerchantName
      ? `${daKey}|${normalizeMerchantName(row.rawMerchantName)}`
      : null;

    if (dec(exactCounts, fp1)) {
      if (targetAccountId) dec(accountDateAmtCounts, daKey);
      dec(globalDateAmtCounts, daKey);
      return true;
    }
    if (fp2 && fp2 !== fp1 && dec(exactCounts, fp2)) {
      if (targetAccountId) dec(accountDateAmtCounts, daKey);
      dec(globalDateAmtCounts, daKey);
      return true;
    }
    if (targetAccountId && dec(accountDateAmtCounts, daKey)) {
      dec(globalDateAmtCounts, daKey);
      return true;
    }
    if (!targetAccountId && dec(globalDateAmtCounts, daKey)) {
      return true;
    }
    return false;
  });
}

/**
 * 純本機規則解析香港銀行／信用卡 PDF 文字行，產出可預覽編輯與去重的交易清單。
 */
export function parseHkBankStatementLines(
  lines: string[],
  options?: {
    fallbackYear?: number;
    existingEntries?: JournalEntryDto[];
    merchantRules?: MerchantRuleDto[];
    expenseAccounts?: AccountDto[];
    targetAccountId?: string | null;
    learningMemory?: LocalLearningMemoryDto | null;
  },
): ParsedStatementRow[] {
  const cleanedLines = lines.map((l) => normalizeStatementLineTypography(l));
  const fallbackYear = options?.fallbackYear ?? getHkDateParts().year;
  const baseCtx = detectStatementDateContext(cleanedLines, fallbackYear);
  const ctx = { ...baseCtx, sawDecember: false };
  const existingEntries = options?.existingEntries ?? [];
  const merchantRules = options?.merchantRules ?? [];
  const expenseAccounts = options?.expenseAccounts ?? [];
  const targetAccountId = options?.targetAccountId ?? null;
  const learningMemory = options?.learningMemory ?? null;

  const existingFingerprints = new Set<string>();
  const existingDateAmountKeys = new Set<string>();
  for (const e of existingEntries) {
    const dk = getHkDateKey(e.occurredAt);
    existingFingerprints.add(`${dk}|${e.amountCents}|${normalizeMerchantName(e.merchantName)}`);
    if (e.txKind === 'expense') {
      existingDateAmountKeys.add(`${dk}|${e.amountCents}`);
    }
  }

  const normalizedLines = mergeWrappedStatementLines(cleanedLines, ctx);
  const results: ParsedStatementRow[] = [];

  // Pass 1：即使無表頭文字，若連續交易行滿足「上行結餘 ± 本行金額 === 本行結餘」，自動證明最右欄為 Balance 結餘欄
  let hasBalanceColumn = hasStatementBalanceColumn(cleanedLines);
  let seededOpeningBalance: number | null = null;
  if (!hasBalanceColumn) {
    const probeCtx = { ...baseCtx, sawDecember: false };
    const probes: Array<{ amt: number; bal: number }> = [];
    for (const raw of normalizedLines) {
      const s = raw.trim();
      if (!s) continue;
      if (OPENING_BALANCE_LINE_RE.test(s)) {
        const nums = s.match(STMT_NUM_TOKEN_RE);
        if (nums && nums.length > 0) {
          const ob = tokenToCents(nums[nums.length - 1]!);
          if (ob !== null) seededOpeningBalance = ob;
        }
        continue;
      }
      if (NOISE_PATTERNS.some((re) => re.test(s))) continue;
      const dm = extractLeadingDate(s, probeCtx);
      if (!dm || !dm.rest) continue;
      const sp = splitBalanceColumn(dm.rest);
      if (sp) probes.push({ amt: sp.txAmountCents, bal: sp.balanceCents });
    }
    if (probes.length >= 2) {
      let matches = 0;
      if (
        seededOpeningBalance !== null &&
        (seededOpeningBalance + probes[0]!.amt === probes[0]!.bal ||
          seededOpeningBalance - probes[0]!.amt === probes[0]!.bal)
      ) {
        matches += 1;
      }
      for (let k = 1; k < probes.length; k++) {
        const prevB = probes[k - 1]!.bal;
        const cur = probes[k]!;
        if (prevB + cur.amt === cur.bal || prevB - cur.amt === cur.bal) {
          matches += 1;
        }
      }
      if (matches >= 1 && matches >= Math.floor((probes.length - 1) * 0.5)) {
        hasBalanceColumn = true;
      }
    }
  }

  let prevBalanceCents: number | null = null;

  for (let i = 0; i < normalizedLines.length; i++) {
    const rawLine = normalizedLines[i]!.trim();
    if (!rawLine) continue;
    if (hasBalanceColumn && OPENING_BALANCE_LINE_RE.test(rawLine)) {
      const nums = rawLine.match(STMT_NUM_TOKEN_RE);
      if (nums && nums.length > 0) {
        const seeded = tokenToCents(nums[nums.length - 1]!);
        if (seeded !== null) prevBalanceCents = seeded;
      }
      continue;
    }
    if (NOISE_PATTERNS.some((re) => re.test(rawLine))) continue;

    const dateMatch = extractLeadingDate(rawLine, ctx);
    if (!dateMatch || !dateMatch.rest) continue;
    if (dateMatch.month === 12) ctx.sawDecember = true;

    let rowBalanceCents: number | null = null;
    let colDirFromPlaceholder: 'in' | 'out' | null = null;
    let restForAmount = dateMatch.rest;
    if (hasBalanceColumn) {
      const split = splitBalanceColumn(dateMatch.rest);
      if (split) {
        restForAmount = split.rest;
        rowBalanceCents = split.balanceCents;
        colDirFromPlaceholder = split.colDir;
      }
    }

    const extracted = extractTrailingAmountFields(restForAmount);
    if (!extracted) continue;

    const { descPart, amtToken } = extracted;
    if (NOISE_PATTERNS.some((re) => re.test(descPart))) continue;

    const isParen = /^\(.*\)$/.test(amtToken.trim()) || /^\((?:HKD|HK\$|US\$|\$|港元|港幣)/i.test(amtToken.trim());
    const isPlusOrCr =
      /\bCR\b/i.test(amtToken) ||
      amtToken.startsWith('+') ||
      /(?:HKD|HK\$|US\$|\$|港元|港幣)\s*\+/i.test(amtToken);
    const isDr = /\bDR\b/i.test(amtToken);
    const isMinus =
      amtToken.startsWith('-') || /(?:HKD|HK\$|US\$|\$|港元|港幣)\s*-/i.test(amtToken);
    const numericStr = amtToken.replace(/[^0-9.]/g, '');
    let amountCents: number;
    try {
      amountCents = parseHkdStringToCents(numericStr);
    } catch {
      continue;
    }
    if (!Number.isSafeInteger(amountCents) || amountCents <= 0) continue;

    // 以結餘變動或雙欄占位符推算收支方向（結餘 = 上一行結餘 ± 交易金額）
    let dirFromBalance: 'in' | 'out' | null = colDirFromPlaceholder;
    if (rowBalanceCents !== null) {
      if (prevBalanceCents !== null) {
        if (prevBalanceCents + amountCents === rowBalanceCents) dirFromBalance = 'in';
        else if (prevBalanceCents - amountCents === rowBalanceCents) dirFromBalance = 'out';
      }
      prevBalanceCents = rowBalanceCents;
    }

    // 清理 ## / 卡種前綴、尾巴幣種與冗餘 HKG / HONG KONG 顯示雜訊
    let merchantName = cleanBankMerchantPrefix(
      descPart.replace(/\s+(?:HKD|USD|JPY|CNY|RMB|GBP|EUR|TWD|SGD)$/i, ''),
    );
    const withoutGeo = merchantName.replace(/(?:\s+(?:HONG\s*KONG|HKG))+$/i, '').trim();
    if (withoutGeo.length >= 2) {
      merchantName = withoutGeo;
    }
    merchantName = merchantName.replace(/\s+/g, ' ').trim().slice(0, 120);
    if (!merchantName) continue;

    const isCreditCardTarget = Boolean(
      targetAccountId &&
        expenseAccounts.find((a) => a.id === targetAccountId)?.kind === 'liability',
    );
    const isPaymentNotice =
      CREDIT_CARD_PAYMENT_PATTERNS.some((re) => re.test(merchantName)) ||
      (isCreditCardTarget && /fps\s+payment\s+received/i.test(merchantName));
    const looksLikeIncome =
      !isPaymentNotice &&
      (INCOME_SALARY_DIVIDEND_RE.test(merchantName) ||
        INFLOW_RECEIVED_KEYWORD_RE.test(merchantName));
    const looksLikeRefundWord = /\b(?:refund|cashback|rebate)\b|退款|退回|回贈/i.test(merchantName);

    let txKind: 'expense' | 'income' | 'refund' | 'transfer';
    if (ctx.isSavingsContext || hasBalanceColumn) {
      if (dirFromBalance === 'out') {
        txKind = 'expense';
      } else if (dirFromBalance === 'in') {
        txKind = looksLikeRefundWord && !looksLikeIncome ? 'refund' : 'income';
      } else if (isDr || isMinus || isParen) {
        txKind = 'expense';
      } else if (looksLikeIncome || isPlusOrCr) {
        txKind = looksLikeRefundWord && !looksLikeIncome ? 'refund' : 'income';
      } else {
        txKind = 'expense';
      }
    } else {
      txKind = looksLikeIncome
        ? 'income'
        : isPlusOrCr || isMinus || isParen || looksLikeRefundWord
          ? 'refund'
          : 'expense';
    }

    const cat =
      txKind === 'expense' || txKind === 'refund'
        ? guessCategoryForStatementMerchant(
            merchantName,
            merchantRules,
            expenseAccounts,
            txKind,
            learningMemory,
          )
        : {
            id: null,
            name: null,
            canonicalMerchantName: null,
            preferredTxKind: null,
            counterAccountId: null,
            learningMatched: false,
          };

    if (cat.canonicalMerchantName) {
      merchantName = cat.canonicalMerchantName.slice(0, 120);
    }
    if (
      cat.learningMatched &&
      cat.preferredTxKind === 'transfer' &&
      cat.counterAccountId &&
      !isPaymentNotice
    ) {
      txKind = 'transfer';
    }

    const fp = `${dateMatch.dateKey}|${amountCents}|${normalizeMerchantName(merchantName)}`;
    const isDuplicate =
      existingFingerprints.has(fp) ||
      (txKind === 'expense' && existingDateAmountKeys.has(`${dateMatch.dateKey}|${amountCents}`));
    const isGenericFpsTransfer =
      !isPaymentNotice &&
      !INCOME_SALARY_DIVIDEND_RE.test(merchantName) &&
      detectGenericFpsTransfer(merchantName);

    results.push({
      id: `pdf_${i}_${dateMatch.dateKey}_${amountCents}`,
      dateKey: dateMatch.dateKey,
      occurredAt: `${dateMatch.dateKey}T12:00:00+08:00`,
      merchantName,
      amountCents,
      txKind,
      expenseAccountId: txKind === 'expense' || txKind === 'refund' ? cat.id : null,
      expenseAccountName: txKind === 'expense' || txKind === 'refund' ? cat.name : null,
      counterAccountId: cat.counterAccountId ?? null,
      revenueAccountId:
        txKind === 'income'
          ? (resolveRevenueAccountForIncome(merchantName, expenseAccounts)?.id ?? null)
          : null,
      learningMatched: cat.learningMatched,
      isDuplicate,
      isPaymentNotice,
      isGenericFpsTransfer,
      isOctopusAavs: !isPaymentNotice && isOctopusAavsMerchant(merchantName),
      // 疑似重複與信用卡還款通知預設取消勾選，避免誤當日常支出重複記帳
      selected: !isDuplicate && !isPaymentNotice,
      rawLine,
    });
  }

  if (targetAccountId && expenseAccounts.some((a) => a.kind === 'asset' || a.kind === 'liability')) {
    const sem = applySharedStatementSemantics(results, {
      accounts: expenseAccounts,
      targetAccountId,
      merchantRules,
      learningMemory,
    });
    const dupFlags = markStatementDuplicates(sem, existingEntries, targetAccountId);
    return sem.map((r, idx) => {
      const isDuplicate = Boolean(dupFlags[idx]);
      return {
        ...r,
        isDuplicate,
        selected: !isDuplicate && !r.isPaymentNotice,
      };
    });
  }

  const dupFlags = markStatementDuplicates(results, existingEntries, targetAccountId);
  return results.map((r, idx) => {
    const isDuplicate = Boolean(dupFlags[idx]);
    return {
      ...r,
      isDuplicate,
      selected: !isDuplicate && !r.isPaymentNotice,
    };
  });
}
