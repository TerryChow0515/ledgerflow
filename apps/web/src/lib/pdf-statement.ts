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
  /fps\s+payment\s+received/i,
  /online\s+bill\s+payment/i,
  /繳付卡數|自動轉帳還款|多謝付款|繳款多謝/,
];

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
      /clp|中電|hkelectric|港燈|towngas|煤氣|wsd|water\s*supplies|水務|ird|稅務|rvd|差餉|cmhk|china\s*mobile|csl|1010|3hk|smartone|birdie|自由鳥|sosim|club\s*sim|now\s*tv|mytv|hkt|netvigator|hkbn|香港寬頻|insurance|保險|aia|prudential|manulife|fwd|axa|bupa|bowtie|blue\s*cross|management\s*fee|管理費|rates/i,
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

/**
 * 兩段式銀行／電子錢包標頭辨識：
 * Pass 1：檢查前 1–2 行標頭（檔名 / email.from + email.subject / 月結單抬頭），同時涵蓋電子錢包與銀行，
 *        確保「PayMe from HSBC」或「AlipayHK 通知」即使內文提及綁定銀行仍優先辨識為該錢包。
 * Pass 2：若前 2 行未命中，掃描前 12 行（再退回全文）並優先匹配銀行／發卡行規則再匹配錢包。
 */
export function detectBankHint(text: string): string | null {
  const nonEmptyLines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (nonEmptyLines.length === 0) return null;

  const headerTwo = nonEmptyLines.slice(0, 2).join('\n');
  const walletRules = BANK_HINTS.filter((b) => b.kind === 'wallet');
  const bankRules = BANK_HINTS.filter((b) => b.kind === 'bank');
  const fpsRules = BANK_HINTS.filter((b) => b.kind === 'fps');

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
): string {
  if (paymentAccounts.length === 0) return '';

  if (bankHint && learningMemory) {
    const validIds = new Set(paymentAccounts.map((a) => a.id));
    const learnedHint = lookupBankHintLearning(learningMemory, bankHint, validIds);
    if (learnedHint && validIds.has(learnedHint.accountId)) {
      return learnedHint.accountId;
    }
  }

  if (bankHint) {
    const bank = BANK_HINTS.find((b) => b.label === bankHint);
    if (bank) {
      const found = paymentAccounts.find((a) => {
        const lower = a.name.toLowerCase();
        return bank.accountTokens.some((tok) => lower.includes(tok));
      });
      if (found) return found.id;
    }
  }
  // 優先回傳信用卡帳戶（銀行 PDF 月結單最常見為信用卡結單）
  const firstCard = paymentAccounts.find((a) => a.kind === 'liability');
  return firstCard?.id ?? paymentAccounts[0]!.id;
}

/**
 * 為 FPS / eDDA 自動轉帳挑選最合適的目標電子錢包／資產帳戶（例如 AlipayHK、PayMe、WeChat Pay）
 */
export function matchWalletAccountForFps(
  assetAccounts: AccountDto[],
  excludeAccountId: string,
): string {
  const candidates = assetAccounts.filter((a) => a.id !== excludeAccountId && a.isActive);
  if (candidates.length === 0) return '';
  const walletPriority = ['alipay', '支付寶', 'payme', 'wechat', '微信', '八達通', 'octopus', '錢包', 'wallet'];
  for (const token of walletPriority) {
    const found = candidates.find((a) => a.name.toLowerCase().includes(token));
    if (found) return found.id;
  }
  return candidates[0]!.id;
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

  for (let p = 1; p <= maxPages; p++) {
    const page = await pdfDoc.getPage(p);
    const content = await page.getTextContent();

    // PERF-04: 先收集並按 Y 軸降序排列，單次線性掃描分組為行（O(N log N)），避免大型月結單 O(N²) 卡頓
    const positioned: Array<{ x: number; y: number; text: string }> = [];
    for (const rawItem of content.items) {
      if (!('str' in rawItem) || typeof rawItem.str !== 'string') continue;
      const text = rawItem.str.trim();
      if (!text) continue;
      const transform = rawItem.transform as number[] | undefined;
      positioned.push({
        x: transform?.[4] ?? 0,
        y: transform?.[5] ?? 0,
        text,
      });
    }

    // PDF Y 軸由下往上，故 Y 越大代表越靠頁頂
    positioned.sort((a, b) => b.y - a.y);

    const rows: Array<{ y: number; items: Array<{ x: number; text: string }> }> = [];
    for (const item of positioned) {
      const lastRow = rows[rows.length - 1];
      if (lastRow && Math.abs(lastRow.y - item.y) <= 3.5) {
        lastRow.items.push({ x: item.x, text: item.text });
      } else {
        rows.push({ y: item.y, items: [{ x: item.x, text: item.text }] });
      }
    }

    for (const row of rows) {
      row.items.sort((a, b) => a.x - b.x);
      const joined = row.items
        .map((i) => i.text)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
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

const TRAILING_AMOUNT_CHECK_RE =
  /(?:[+-]?\(?(?:\d{1,3}(?:,\d{3})+|\d+)\.\d{2}\)?\s*(?:CR|DR)?)$/i;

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
  // 標準金額 token（逗號千分位或純數字，避免把 MANNINGS STORE 104 的分店號誤併為 104,168.00）
  const STD_NUM = '(?:\\d{1,3}(?:,\\d{3})+|\\d+)\\.\\d{2}';
  const STD_TOKEN = `([+-]?\\(?${STD_NUM}\\)?(?:\\s*(?:CR|DR))?)`;

  const twoStdRe = new RegExp(
    `^(.*?)\\s+(?:HKD|HK\\$|\\$)?\\s*${STD_TOKEN}\\s+(?:HKD|HK\\$|\\$)?\\s*${STD_TOKEN}$`,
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
    return {
      descPart: rawDesc,
      amtToken: firstAmt,
    };
  }

  // 支援空白千分位（如 05 JAN SHOPPING 1 234.50），但若前綴為 STORE/BRANCH/NO 等分店編號則排除
  const SPACE_NUM = '\\d{1,3}(?: \\d{3})+\\.\\d{2}';
  const SPACE_TOKEN = `([+-]?\\(?${SPACE_NUM}\\)?(?:\\s*(?:CR|DR))?)`;
  const oneSpaceRe = new RegExp(
    `^(.*?)\\s+(?:HKD|HK\\$|\\$)?\\s*${SPACE_TOKEN}$`,
    'i',
  );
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

  const oneStdRe = new RegExp(
    `^(.*?)\\s+(?:HKD|HK\\$|\\$)?\\s*${STD_TOKEN}$`,
    'i',
  );
  const oneMatch = oneStdRe.exec(rest);
  if (oneMatch && oneMatch[1]!.trim().length >= 2) {
    return {
      descPart: oneMatch[1]!.trim(),
      amtToken: oneMatch[2]!.trim(),
    };
  }

  return null;
}

const STMT_NUM_TOKEN_RE = /[+-]?\(?(?:\d{1,3}(?:,\d{3})+|\d+)\.\d{2}\)?(?:\s*(?:CR|DR))?/gi;
const STMT_TAIL_RE =
  /((?:\s+(?:HKD|HK\$|\$)?\s*[+-]?\(?(?:\d{1,3}(?:,\d{3})+|\d+)\.\d{2}\)?(?:\s*(?:CR|DR))?)+)\s*$/i;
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

/** 標題列同時含日期＋結餘欄＋說明／收支欄，視為「帶 Balance 結餘欄」的銀行戶口月結單 */
export function hasStatementBalanceColumn(lines: string[]): boolean {
  return lines.some(
    (l) =>
      /date|日期/i.test(l) &&
      /balance|結餘|餘額/i.test(l) &&
      /description|details|particulars|transaction|withdraw|debit|deposit|credit|amount|摘要|交易|詳情|支出|存入|提款|金額/i.test(
        l,
      ),
  );
}

/**
 * 帶結餘欄的月結單：把行尾「[支出] [存入] 結餘」拆開，只保留單一非零交易金額，並回傳結餘供推算收支方向。
 * 結餘欄永遠不會被當成交易金額。
 */
function splitBalanceColumn(rest: string): { rest: string; balanceCents: number } | null {
  const tail = STMT_TAIL_RE.exec(rest);
  if (!tail) return null;
  const tokens = tail[1]!.match(STMT_NUM_TOKEN_RE);
  if (!tokens || tokens.length < 2) return null;
  const balanceCents = tokenToCents(tokens[tokens.length - 1]!);
  if (balanceCents === null) return null;
  const nonZero = tokens
    .slice(0, -1)
    .filter((t) => (tokenToCents(t) ?? 0) > 0);
  if (nonZero.length === 0) return null;
  const desc = rest.slice(0, rest.length - tail[0].length).trim();
  return { rest: `${desc} ${nonZero[0]!.trim()}`, balanceCents };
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
    learningMemory?: LocalLearningMemoryDto | null;
  },
): ParsedStatementRow[] {
  const fallbackYear = options?.fallbackYear ?? getHkDateParts().year;
  const baseCtx = detectStatementDateContext(lines, fallbackYear);
  const ctx = { ...baseCtx, sawDecember: false };
  const existingEntries = options?.existingEntries ?? [];
  const merchantRules = options?.merchantRules ?? [];
  const expenseAccounts = options?.expenseAccounts ?? [];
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

  const normalizedLines = mergeWrappedStatementLines(lines, ctx);
  const results: ParsedStatementRow[] = [];
  const hasBalanceColumn = hasStatementBalanceColumn(lines);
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
    let restForAmount = dateMatch.rest;
    if (hasBalanceColumn) {
      const split = splitBalanceColumn(dateMatch.rest);
      if (split) {
        restForAmount = split.rest;
        rowBalanceCents = split.balanceCents;
      }
    }

    const extracted = extractTrailingAmountFields(restForAmount);
    if (!extracted) continue;

    const { descPart, amtToken } = extracted;
    if (NOISE_PATTERNS.some((re) => re.test(descPart))) continue;

    const isCr = /\bCR\b/i.test(amtToken) || amtToken.startsWith('+') || /^\(.*\)$/.test(amtToken);
    const isDr = /\bDR\b/i.test(amtToken);
    const isMinus = amtToken.startsWith('-');
    const numericStr = amtToken.replace(/[^0-9.]/g, '');
    let amountCents: number;
    try {
      amountCents = parseHkdStringToCents(numericStr);
    } catch {
      continue;
    }
    if (!Number.isSafeInteger(amountCents) || amountCents <= 0) continue;

    // 以結餘變動推算收支方向（結餘 = 上一行結餘 ± 交易金額）
    let dirFromBalance: 'in' | 'out' | null = null;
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

    const isPaymentNotice = CREDIT_CARD_PAYMENT_PATTERNS.some((re) => re.test(merchantName));
    const looksLikeIncome =
      /salary|payroll|出糧|薪金|interest\s+paid|利息|dividend|股息|fps\s+in|存入/i.test(
        merchantName,
      );
    const looksLikeRefundWord = /\b(?:refund|cashback|rebate)\b|退款|退回|回贈/i.test(merchantName);

    let txKind: 'expense' | 'income' | 'refund' | 'transfer';
    if (ctx.isSavingsContext || hasBalanceColumn) {
      if (dirFromBalance === 'out') {
        txKind = 'expense';
      } else if (dirFromBalance === 'in') {
        txKind = looksLikeRefundWord && !looksLikeIncome ? 'refund' : 'income';
      } else if (isDr || isMinus) {
        txKind = 'expense';
      } else if (looksLikeIncome || isCr) {
        txKind = 'income';
      } else {
        txKind = 'expense';
      }
    } else {
      txKind = looksLikeIncome
        ? 'income'
        : isCr || isMinus || looksLikeRefundWord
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
      !isPaymentNotice && !looksLikeIncome && detectGenericFpsTransfer(merchantName);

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

  return results;
}
