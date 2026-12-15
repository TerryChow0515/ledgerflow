import {
  getDaysInMonth,
  getHkDateKey,
  getHkDateParts,
  normalizeMerchantName,
  parseHkdStringToCents,
  type AccountDto,
  type JournalEntryDto,
  type MerchantRuleDto,
} from '@ledgerflow/shared';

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
  isDuplicate: boolean;
  isPaymentNotice: boolean;
  isGenericFpsTransfer: boolean;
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

const BANK_HINTS: Array<{ keyword: RegExp; label: string; accountTokens: string[] }> = [
  { keyword: /\bhsbc\b|滙豐|匯豐/i, label: 'HSBC 滙豐', accountTokens: ['hsbc', '滙豐', '匯豐', 'red', 'everymile'] },
  { keyword: /hang\s*seng|恒生|恆生/i, label: '恒生銀行', accountTokens: ['恒生', '恆生', 'hang seng', 'mmpower'] },
  { keyword: /\bboc\b|bank\s+of\s+china|中銀/i, label: '中銀香港 BOC', accountTokens: ['boc', '中銀', 'cheers', 'chill'] },
  { keyword: /\bmox\b/i, label: 'Mox Bank', accountTokens: ['mox'] },
  { keyword: /\bciti\b|花旗/i, label: 'Citi 花旗', accountTokens: ['citi', '花旗'] },
  { keyword: /standard\s*chartered|渣打/i, label: '渣打銀行', accountTokens: ['渣打', 'sc', 'smart', 'cathay', '國泰'] },
  { keyword: /\bdbs\b|星展/i, label: 'DBS 星展', accountTokens: ['dbs', '星展', 'live fresh', 'compass'] },
  { keyword: /\bza\s*bank\b|眾安/i, label: 'ZA Bank', accountTokens: ['za', '眾安'] },
  { keyword: /\bpayme\b/i, label: 'PayMe', accountTokens: ['payme'] },
  { keyword: /\balipay/i, label: 'AlipayHK', accountTokens: ['alipay', '支付寶'] },
  { keyword: /\boctopus\b|八達通/i, label: '八達通', accountTokens: ['八達通', 'octopus'] },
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
      /tamjai|譚仔|mcdonald|麥當勞|starbucks|星巴克|pacific\s*coffee|fairwood|大快活|cafe\s*de\s*coral|大家樂|mx\b|美心|deliveroo|foodpanda|keeta|sushi|sushiro|壽司郎|genki|元気|kfc|pizza|yoshinoya|吉野家|restaurant|cafe|bakery|茶餐廳|冰室|燒味|麵|拉麵|火鍋/i,
    categoryTokens: ['餐飲', '飲食', '食'],
  },
  {
    keywords: /mtr|港鐵|kmb|九巴|citybus|城巴|uber|taxi|的士|octopus|八達通|star\s*ferry|shell|esso|caltex|sinopec|parking|停車場|隧道/i,
    categoryTokens: ['交通', '出行'],
  },
  {
    keywords:
      /parknshop|百佳|wellcome|惠康|market\s*place|7-eleven|7\s*eleven|circle\s*k|ok便利|mannings|萬寧|watsons|屈臣氏|don\s*don\s*donki|donki|aeon|yata|一田|sogo|崇光|ikea|宜家|hktvmall|uniqlo|muji|無印|decathlon|apple\s*store|fortress|豐澤|broadway|百老匯|sasa|莎莎/i,
    categoryTokens: ['日常', '雜費', '日用', '超市', '購物'],
  },
  {
    keywords: /netflix|spotify|disney\+|youtube|icloud|apple\.com\/bill|steam|playstation|nintendo|cinema|戲院|emperor\s*cinemas|mcl|movie|kkbox|chatgpt|openai|claude/i,
    categoryTokens: ['娛樂', '消遣', '訂閱'],
  },
  {
    keywords: /clp|中電|hkelectric|港燈|towngas|煤氣|water\s*supplies|水務|cmhk|csl|3hk|smartone|hkt|netvigator|hkbn|香港寬頻|insurance|保險|aia|prudential|manulife|fwd|bupa|bowtie|management\s*fee|管理費|rates|差餉/i,
    categoryTokens: ['固定', '訂閱', '帳單', '水電'],
  },
  {
    keywords: /clinic|診所|hospital|醫院|dental|牙醫|pharmacy|藥房|medical|醫療|dr\.\s/i,
    categoryTokens: ['醫療', '保健'],
  },
];

export function detectBankHint(text: string): string | null {
  for (const bank of BANK_HINTS) {
    if (bank.keyword.test(text)) return bank.label;
  }
  return null;
}

export function matchAccountForBankHint(
  bankHint: string | null,
  paymentAccounts: AccountDto[],
): string {
  if (paymentAccounts.length === 0) return '';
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
} {
  const sample = lines.slice(0, 40).join('\n');

  // 2026年12月05日 / 2026-12-05 / 05 DEC 2026 / 05/12/2026
  const isoMatch = /(20\d{2})[-/年](\d{1,2})[-/月](\d{1,2})/.exec(sample);
  if (isoMatch) {
    return { year: Number(isoMatch[1]), statementMonth: Number(isoMatch[2]) };
  }

  const engMatch = /\b(\d{1,2})\s+(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|SEPT|OCT|NOV|DEC)[A-Z]*\s+(20\d{2})\b/i.exec(
    sample,
  );
  if (engMatch) {
    return {
      year: Number(engMatch[3]),
      statementMonth: MONTH_MAP[engMatch[2]!.toUpperCase().slice(0, 3)] ?? null,
    };
  }

  const dmyMatch = /\b(\d{1,2})\/(\d{1,2})\/(20\d{2})\b/.exec(sample);
  if (dmyMatch) {
    return { year: Number(dmyMatch[3]), statementMonth: Number(dmyMatch[2]) };
  }

  const yearOnly = /\b(20\d{2})\b/.exec(sample);
  return { year: yearOnly ? Number(yearOnly[1]) : fallbackYear, statementMonth: null };
}

function resolveYearForMonth(month: number, ctx: { year: number; statementMonth: number | null }): number {
  // 跨年處理：例如 2026 年 1 月結單內的 12 月交易屬於 2025 年
  if (ctx.statementMonth !== null && ctx.statementMonth <= 2 && month >= 11) {
    return ctx.year - 1;
  }
  return ctx.year;
}

interface DatePrefixMatch {
  dateKey: string;
  rest: string;
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (year < 1970 || year > 2100 || month < 1 || month > 12 || day < 1) return false;
  return day <= getDaysInMonth(year, month);
}

function extractLeadingDate(
  line: string,
  ctx: { year: number; statementMonth: number | null },
): DatePrefixMatch | null {
  const s = line.trim();

  // 1. YYYY-MM-DD 或 YYYY/MM/DD（可跟第二個記帳日期）
  const ymd = /^(20\d{2})[-/](\d{1,2})[-/](\d{1,2})(?:\s+(?:20\d{2}[-/])?\d{1,2}[-/]\d{1,2})?\s+(.+)$/.exec(
    s,
  );
  if (ymd) {
    const y = Number(ymd[1]);
    const m = Number(ymd[2]);
    const d = Number(ymd[3]);
    if (isValidCalendarDate(y, m, d)) {
      return { dateKey: `${y}-${pad2(m)}-${pad2(d)}`, rest: ymd[4]!.trim() };
    }
  }

  // 2. DD/MM/YYYY 或 DD/MM（常見恒生／中銀／渣打／Mox；可帶第二個過數日期）
  const dmy =
    /^(\d{1,2})\/(\d{1,2})(?:\/(20\d{2}|\d{2}))?(?:\s+\d{1,2}\/\d{1,2}(?:\/(?:20\d{2}|\d{2}))?)?\s+(.+)$/.exec(
      s,
    );
  if (dmy) {
    const d = Number(dmy[1]);
    const m = Number(dmy[2]);
    const y = dmy[3]
      ? dmy[3].length === 2
        ? 2000 + Number(dmy[3])
        : Number(dmy[3])
      : resolveYearForMonth(m, ctx);
    if (isValidCalendarDate(y, m, d)) {
      return { dateKey: `${y}-${pad2(m)}-${pad2(d)}`, rest: dmy[4]!.trim() };
    }
  }

  // 3. DD MMM [YYYY] [DD MMM [YYYY]]（HSBC / Citi / DBS / SC 最常見格式：例 05 NOV 07 NOV TAMJAI 64.00 或 05NOV 07NOV ...）
  const dMon =
    /^(\d{1,2})\s*(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|SEPT|OCT|NOV|DEC)(?:\s*(20\d{2}))?(?:\s+\d{1,2}\s*(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|SEPT|OCT|NOV|DEC)(?:\s*20\d{2})?)?\s+(.+)$/i.exec(
      s,
    );
  if (dMon) {
    const d = Number(dMon[1]);
    const m = MONTH_MAP[dMon[2]!.toUpperCase().slice(0, 3)];
    if (m) {
      const y = dMon[3] ? Number(dMon[3]) : resolveYearForMonth(m, ctx);
      if (isValidCalendarDate(y, m, d)) {
        return { dateKey: `${y}-${pad2(m)}-${pad2(d)}`, rest: dMon[4]!.trim() };
      }
    }
  }

  // 4. MMM DD [YYYY]（美式／部分虛擬銀行）
  const monD =
    /^(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|SEPT|OCT|NOV|DEC)\s+(\d{1,2})(?:,?\s*(20\d{2}))?\s+(.+)$/i.exec(
      s,
    );
  if (monD) {
    const m = MONTH_MAP[monD[1]!.toUpperCase().slice(0, 3)];
    const d = Number(monD[2]);
    if (m) {
      const y = monD[3] ? Number(monD[3]) : resolveYearForMonth(m, ctx);
      if (isValidCalendarDate(y, m, d)) {
        return { dateKey: `${y}-${pad2(m)}-${pad2(d)}`, rest: monD[4]!.trim() };
      }
    }
  }

  // 5. 中文日期：12月03日 或 2026年12月03日
  const cnDate = /^(?:(20\d{2})年)?(\d{1,2})月(\d{1,2})日?\s+(.+)$/.exec(s);
  if (cnDate) {
    const m = Number(cnDate[2]);
    const d = Number(cnDate[3]);
    const y = cnDate[1] ? Number(cnDate[1]) : resolveYearForMonth(m, ctx);
    if (isValidCalendarDate(y, m, d)) {
      return { dateKey: `${y}-${pad2(m)}-${pad2(d)}`, rest: cnDate[4]!.trim() };
    }
  }

  return null;
}

function guessCategoryForStatementMerchant(
  merchant: string,
  merchantRules: MerchantRuleDto[],
  expenseAccounts: AccountDto[],
): { id: string | null; name: string | null } {
  const norm = normalizeMerchantName(merchant);
  const activeExpense = expenseAccounts.filter((a) => a.kind === 'expense' && a.isActive);

  // 1. 用戶自訂商戶規則優先（priority 數字愈小愈優先）
  const matchedRule = merchantRules
    .filter((r) => r.isActive)
    .sort((a, b) => a.priority - b.priority)
    .find((r) => {
      const kw = normalizeMerchantName(r.keyword);
      return kw.length > 0 && norm.includes(kw);
    });
  if (matchedRule) {
    const acc = activeExpense.find((a) => a.id === matchedRule.expenseAccountId);
    if (acc) return { id: acc.id, name: acc.name };
  }

  // 2. 香港常見商戶英／中文關鍵字
  for (const hint of ENGLISH_CATEGORY_HINTS) {
    if (hint.keywords.test(merchant)) {
      const acc = activeExpense.find((a) =>
        hint.categoryTokens.some((tok) => a.name.includes(tok)),
      );
      if (acc) return { id: acc.id, name: acc.name };
    }
  }

  const fallback = activeExpense.find((a) => a.name === '待分類') ?? activeExpense[0] ?? null;
  return { id: fallback?.id ?? null, name: fallback?.name ?? null };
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
  },
): ParsedStatementRow[] {
  const fallbackYear = options?.fallbackYear ?? getHkDateParts().year;
  const ctx = detectStatementDateContext(lines, fallbackYear);
  const existingEntries = options?.existingEntries ?? [];
  const merchantRules = options?.merchantRules ?? [];
  const expenseAccounts = options?.expenseAccounts ?? [];

  const existingFingerprints = new Set<string>();
  const existingDateAmountKeys = new Set<string>();
  for (const e of existingEntries) {
    const dk = getHkDateKey(e.occurredAt);
    existingFingerprints.add(`${dk}|${e.amountCents}|${normalizeMerchantName(e.merchantName)}`);
    if (e.txKind === 'expense') {
      existingDateAmountKeys.add(`${dk}|${e.amountCents}`);
    }
  }

  const results: ParsedStatementRow[] = [];

  // 匹配行尾金額（例：64.00、1234.50、1,280.50、1 280.50、HKD 68.00、68.00 CR、-68.00、(68.00)）
  // 註：銀行儲蓄月結單行尾可能有「交易金額 + 結餘」兩欄，此時優先取倒數第二個金額作為交易額
  const AMT_NUM = '(?:\\d{1,3}(?:,\\d{3})+|\\d{1,3}(?: \\d{3})+|\\d+)\\.\\d{2}';
  const AMT_TOKEN = `([+-]?\\(?${AMT_NUM}\\)?\\s*(?:CR|DR)?)`;
  const trailingTwoAmountsRe = new RegExp(
    `^(.*?)\\s+(?:HKD|HK\\$|\\$)?\\s*${AMT_TOKEN}\\s+(?:HKD|HK\\$|\\$)?\\s*${AMT_TOKEN}$`,
    'i',
  );
  const trailingOneAmountRe = new RegExp(
    `^(.*?)\\s+(?:HKD|HK\\$|\\$)?\\s*${AMT_TOKEN}$`,
    'i',
  );

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i]!.trim();
    if (!rawLine) continue;
    if (NOISE_PATTERNS.some((re) => re.test(rawLine))) continue;

    const dateMatch = extractLeadingDate(rawLine, ctx);
    if (!dateMatch) continue;

    let descPart = '';
    let amtToken = '';

    const twoMatch = trailingTwoAmountsRe.exec(dateMatch.rest);
    if (twoMatch && twoMatch[1]!.trim().length >= 2) {
      descPart = twoMatch[1]!.trim();
      amtToken = twoMatch[2]!.trim();
    } else {
      const oneMatch = trailingOneAmountRe.exec(dateMatch.rest);
      if (!oneMatch || oneMatch[1]!.trim().length < 2) continue;
      descPart = oneMatch[1]!.trim();
      amtToken = oneMatch[2]!.trim();
    }

    if (NOISE_PATTERNS.some((re) => re.test(descPart))) continue;

    const isCr = /\bCR\b/i.test(amtToken) || amtToken.startsWith('+') || /^\(.*\)$/.test(amtToken);
    const isMinus = amtToken.startsWith('-');
    const numericStr = amtToken.replace(/[^0-9.]/g, '');
    let amountCents: number;
    try {
      amountCents = parseHkdStringToCents(numericStr);
    } catch {
      continue;
    }
    if (!Number.isSafeInteger(amountCents) || amountCents <= 0) continue;

    // 清理常見尾巴幣種字樣（如 "TAMJAI SAMGOR HK HKD" -> "TAMJAI SAMGOR HK"）
    const merchantName = descPart
      .replace(/\s+(?:HKD|USD|JPY|CNY|RMB|GBP|EUR|TWD|SGD)$/i, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120);
    if (!merchantName) continue;

    const isPaymentNotice = CREDIT_CARD_PAYMENT_PATTERNS.some((re) => re.test(merchantName));
    const looksLikeSalary = /salary|payroll|出糧|薪金|interest\s+paid|利息|dividend|股息/i.test(
      merchantName,
    );

    const txKind: 'expense' | 'income' | 'refund' = looksLikeSalary
      ? 'income'
      : isCr || isMinus
        ? 'refund'
        : 'expense';

    const cat =
      txKind === 'expense' || txKind === 'refund'
        ? guessCategoryForStatementMerchant(merchantName, merchantRules, expenseAccounts)
        : { id: null, name: null };

    const fp = `${dateMatch.dateKey}|${amountCents}|${normalizeMerchantName(merchantName)}`;
    const isDuplicate =
      existingFingerprints.has(fp) ||
      (txKind === 'expense' && existingDateAmountKeys.has(`${dateMatch.dateKey}|${amountCents}`));
    const isGenericFpsTransfer =
      !isPaymentNotice && !looksLikeSalary && detectGenericFpsTransfer(merchantName);

    results.push({
      id: `pdf_${i}_${dateMatch.dateKey}_${amountCents}`,
      dateKey: dateMatch.dateKey,
      occurredAt: `${dateMatch.dateKey}T12:00:00+08:00`,
      merchantName,
      amountCents,
      txKind,
      expenseAccountId: cat.id,
      expenseAccountName: cat.name,
      counterAccountId: null,
      isDuplicate,
      isPaymentNotice,
      isGenericFpsTransfer,
      // 疑似重複與信用卡還款通知預設取消勾選，避免誤當日常支出重複記帳
      selected: !isDuplicate && !isPaymentNotice,
      rawLine,
    });
  }

  return results;
}
