import {
  cleanBankMerchantPrefix,
  convertForeignCentsToHkdCents,
  detectHkAppHomeScreenFingerprint,
  getCurrencyInfo,
  getDaysInMonth,
  getHkDateParts,
  HK_INSTITUTIONS,
  mergeBranchIntoNote,
  normalizeMerchantName,
  parseHkdStringToCents,
  standardizeMerchantAndBranch,
  type AccountDto,
  type LocalLearningMemoryDto,
  type MerchantRuleDto,
  type ReceiptOcrBatchItemDto,
  type ReceiptOcrDraftDto,
} from '@ledgerflow/shared';
import { lookupLearningSuggestion } from './learning-memory';
import { getLocalReceipt, loadVault, SYSTEM_UNCAT_NAME } from './local-engine/vault-store';
import {
  getGlobalOcrHints,
  listOcrTemplateRules,
  matchOcrTemplateRule,
  recordOcrTemplateHit,
} from './ocr-template-learning';
import {
  getNativePlatform,
  isNativeApp,
  recognizeImageTextWithNativeVision,
} from './native';
import { recognizeImageTextWithOnnxPaddleOcr } from './onnx-paddle-ocr';
import { parseHkBankStatementLines } from './pdf-statement';
import { redactPiiText } from './pii-redact';

const HK_WALLET_ACCOUNT_HINTS: Array<{ re: RegExp; label: string }> = [
  ...HK_INSTITUTIONS.filter((r) => r.group === 'ewallet').map((r) => ({
    re: r.matchPattern,
    label: r.label,
  })),
  { re: /\bkeeta\b/i, label: 'Keeta' },
  ...HK_INSTITUTIONS.filter(
    (r) => r.group === 'retail_bank' || r.group === 'digital_bank',
  ).map((r) => ({
    re: r.matchPattern,
    label: r.label,
  })),
  ...HK_INSTITUTIONS.filter((r) => r.group === 'credit_card').map((r) => ({
    re: r.matchPattern,
    label: r.label,
  })),
  { re: /轉數快|\bfps\b/i, label: 'FPS 轉數快' },
];

const PAYMENT_NOTICE_RE =
  /payment\s*[-–]?\s*thank\s*you|autopay\s+payment|online\s+bill\s+payment|pps\s+payment|繳付卡數|自動轉帳還款|多謝付款|繳款多謝/i;

const RECEIPT_NOISE_HEADER_RE =
  /^(?:交易紀錄|信用卡交易紀錄|最近交易紀錄|最新一期月結單|付款成功|支付成功|交易成功|交易詳情|訂單詳情|電子收據|收據|發票|tax\s*invoice|receipt|payment\s*successful|transaction\s*details|order\s*summary|back|返回|完成|done|\d{1,2}:\d{2})$/i;

const TOTAL_KEYWORD_RE =
  /(?:實付|實際支付|應付金額|應付|總計|合計|總額|結帳金額|付款金額|消費金額|price\s*\(?\s*価格\s*\)?|価格|料金|入場料|お会計|お買上計|ご請求額|税込(?:合計)?|합계|결제금액|총액|รวม(?:ทั้งสิ้น)?|ยอดรวม|gesamt|summe|montant|importe|total\s*amount|grand\s*total|amount\s*(?:paid|due)|net\s*total|\btotal\b|\bpaid\b)/i;

const HEADCOUNT_OR_QTY_LINE_RE =
  /(?:大人|小孩|兒童|人數|位數|客數|購買件數|件數|合計\s*[:：]?\s*\d+\s*[人位件份張筆])/i;

const PAYMENT_TENDER_LINE_RE =
  /^(?:master(?:card)?|visa|unionpay|amex|eps|octopus|alipayhk|payme|wechat\s*pay|apple\s*pay|google\s*pay)\b/i;

const IGNORE_AMOUNT_LINE_RE =
  /(?:找贖|找零|change|現金\s*cash|tendered|お釣|おつり|釣銭|預り|거스름돈|ทอน|vat\s*refund|可用餘額|帳戶餘額|錢包餘額|(?:^|\s)餘額\s*[:：]|available\s*balance|\bbalance\s*[:：]|credit\s*limit|信用額度|最低還款|minimum\s*payment|優惠券?|折扣券?|禮券|現金券|消費券|穩定幣券?|消費賺回贈|至抵優惠|即慳|兼賺|\brchkd\b|策劃人生|wep?points|內地團購外賣|拼多多|限時推廣|優惠專區|搭車碼|滴滴出行|立減金|可領取補貼|領取補貼|尚未領取|未領取補貼|補貼金額|好賞嘟積分|獎賞錢|reward\s*cash|\+fun\s*dollars?|fun\s*dollars?|萬應錢|分期萬應錢|易達錢|中銀分期易|卡數一筆清|za\s*coin|百萬勁抽|加息券|推薦獎賞|開戶獎賞|現金套現|可借高達|coupon|voucher|用戶專屬|立即領取|倍分|返現|立減|狂歡減|推廣|獎賞|中移動|昨日收益|今日收益|累計收益|a\.?\s*point|a\+\s*rewards|信用卡還款|繳費服務|北上消費|為你推薦|交通|折扣|discount|積分|points|單號|order\s*no|invoice\s*no|tel\b|電話)/i;

const WALLET_BALANCE_SCREEN_RE =
  /(?:總餘額|總結餘|我的餘額|總存款|綜合理財總值|零錢|alipay\s*hk\s*餘額|錢包餘額|港幣錢包|可用餘額|戶口結餘|帳戶結餘|賬戶結餘|total\s*balance|available\s*balance)/i;

const PROMO_BANNER_NEAR_RE =
  /(?:優惠券|折扣券|禮券|現金券|消費券|穩定幣券?|消費賺回贈|至抵優惠|即慳|兼賺|\brchkd\b|策劃人生|wep?points|內地團購外賣|拼多多|限時推廣|優惠專區|搭車碼|滴滴出行|立減金|可領取補貼|領取補貼|尚未領取|未領取補貼|補貼金額|好賞嘟積分|獎賞錢|reward\s*cash|\+fun\s*dollars?|fun\s*dollars?|萬應錢|分期萬應錢|易達錢|中銀分期易|卡數一筆清|za\s*coin|百萬勁抽|加息券|推薦獎賞|開戶獎賞|現金套現|可借高達|coupon|voucher|中移動|用戶專屬|立即領取|為你推薦|倍分|a\+\s*rewards|1\/1|交通)/i;

/**
 * 偵測收據原幣幣種（支援港幣及 11 種常用外國旅遊貨幣，並智慧區分 ¥/￥ 為日圓 JPY 或人民幣 CNY）。
 */
export function detectReceiptCurrency(rawText: string): string {
  if (!rawText) return 'HKD';
  if (/(?:HK\$|港元|港幣|\bHKD\b)/i.test(rawText)) return 'HKD';
  if (/(?:NT\$|新台幣|台幣|\bTWD\b)/i.test(rawText)) return 'TWD';
  if (/(?:₩|원|\bKRW\b)/i.test(rawText)) return 'KRW';
  if (/(?:฿|บาท|\bTHB\b)/i.test(rawText)) return 'THB';
  if (/(?:€|\bEUR\b)/i.test(rawText)) return 'EUR';
  if (/(?:£|\bGBP\b)/i.test(rawText)) return 'GBP';
  if (/(?:US\$|\bUSD\b)/i.test(rawText)) return 'USD';
  if (/(?:S\$|\bSGD\b)/i.test(rawText)) return 'SGD';
  if (/(?:A\$|\bAUD\b)/i.test(rawText)) return 'AUD';
  if (/(?:C\$|\bCAD\b)/i.test(rawText)) return 'CAD';
  if (/(?:CN¥|\bRMB\b|\bCNY\b|人民幣|人民币)/i.test(rawText)) return 'CNY';
  if (
    /(?:\bJPY\b|円|税込|お会計|お買上計|消費税|領収書|価格|入場日|ユニバーサル|[\u3040-\u30ff])/.test(rawText) &&
    /(?:[¥￥円]|\bJPY\b|\bY\s*\d{1,3}(?:,\d{3})+|\bY\s*\d{3,6}\b)/i.test(rawText)
  ) {
    return 'JPY';
  }
  if (/[¥￥]/.test(rawText)) {
    return /(?:合计|实付|小计|人民币|微信|支付宝|发票)/.test(rawText) ? 'CNY' : 'JPY';
  }
  return 'HKD';
}

/**
 * 辨識 PayMe iOS 首頁截圖特徵（保留舊匯出以兼容現有呼叫方，底層統一委派至 @ledgerflow/shared）。
 */
export function detectPayMeHomeScreenFingerprint(normalizedText: string): boolean {
  return detectHkAppHomeScreenFingerprint(normalizedText)?.key === 'payme';
}

/**
 * 清除 Tesseract 繁體中文 OCR 常見的字元間空白（如「總 餘 額」→「總餘額」、「信 用 卡 還 款」→「信用卡還款」）
 * 及小數點周邊多餘空白（如「47 . 00」→「47.00」）。
 */
export function collapseCjkOcrSpaces(text: string): string {
  return text
    .split(/\r?\n/)
    .map((raw) => {
      let line = raw.replace(/\u00a0/g, ' ');
      // 連續 CJK / 全形標點之間的多餘空白（用 lookahead 一次收合所有相鄰漢字）
      line = line.replace(
        /([\u4e00-\u9fff\u3000-\u303f\uff00-\uffef])[ \t]+(?=[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef])/g,
        '$1',
      );
      // 收合小數點兩側空白
      line = line.replace(/(\d)[ \t]*\.[ \t]*(\d{2})\b/g, '$1.$2');
      // 修正 Tesseract 將「HK$」誤讀為「HKS」或「HK5」（如 WeChat 我的餘額：HKS0 00 → HK$0 00）
      line = line.replace(/\bHK[S5][ \t]*(?=\d)/gi, 'HK$');
      // 收合幣種後方「整數 兩位仙」之斷開小數點（如 HK$0 00 → HK$0.00、HK$128 50 → HK$128.50）
      line = line.replace(
        /(HK\$|\bHKD\b|港元|港幣|\$)[ \t]*(\d{1,3}(?:,\d{3})*|\d+)[ \t]+(\d{2})(?!\d)/gi,
        '$1$2.$3',
      );
      return line;
    })
    .join('\n');
}

const LOCAL_HK_CATEGORY_HINTS: Array<{ re: RegExp; tokens: string[]; receiptType?: ReceiptOcrDraftDto['receiptType'] }> = [
  {
    re: /tamjai|譚仔|mcdonald|麥當勞|starbucks|星巴克|pacific\s*coffee|fairwood|大快活|cafe\s*de\s*coral|大家樂|maxim|美心|saizeriya|薩莉亞|bakehouse|heytea|喜茶|luckin|瑞幸|tenren|天仁|pret\s*a\s*manger|shake\s*shack|five\s*guys|mos\s*burger|outback|nam\s*kee|南記|kee\s*wah|奇華|arome|東海堂|saint\s*honore|聖安娜|chateraise|deliveroo|foodpanda|keeta|uber\s*eats|sushiro|壽司郎|スシロー|genki|元気|元氣|tsui\s*wah|翠華|kfc|pizza|phd|吉野家|\b(?:restaurant|cafe|bakery|catering|coffee|tea\s*house|milk\s*tea|kitchen|bistro|grill|noodle|ramen|sushi|burger|steak|bbq|hotpot|dim\s*sum|dining|eatery|diner|canteen|food\s*court|lunch|dinner|breakfast|brunch|snack|dessert|bar|pub)\b|茶餐廳|冰室|燒味|燒鵝|米線|拉麵|火鍋|點心|咖啡|奶茶|小食|快餐|餐廳|酒樓|茶樓|粉麵|甜品|麵包|食/i,
    tokens: ['餐飲', '飲食', '食'],
    receiptType: 'restaurant',
  },
  {
    re: /parknshop|百佳|wellcome|惠康|fusion|taste|city\s*'?super|jasons|3hree6ixty|7-eleven|7-11|circle\s*k|donki|驚安|daiso|living\s*plaza|log-on|watsons|屈臣氏|mannings|萬寧|hktvmall|aeon|一田|yata|sogo|崇光|uniqlo|gu\s*hong\s*kong|muji|無印|decathlon|ikea|宜家|taobao|淘寶|pinduoduo|拼多多|jd\.com|京東|cainiao|菜鳥|sf\s*express|順豐|amazon|fortress|豐澤|broadway|百老匯|market\s*place|\b(?:shop|store|mart|market|mini[\s-]?mart|grocery|supermarket|convenience|retail|department\s*store|boutique|stationery|book\s*store|hardware)\b|超市|超級市場|便利店|士多|百貨|商店|店舖|雜貨|文具|書店/i,
    tokens: ['日常', '雜費', '超市', '購物'],
    receiptType: 'supermarket',
  },
  {
    re: /universal\s*studios|\busj\b|disney(?:land|sea)?|ocean\s*park|海洋公園|迪士尼|環球影城|ユニバーサル|studio\s*pass|theme\s*park|kkday|klook|門票|入場券/i,
    tokens: ['旅遊', '娛樂', '購物'],
    receiptType: 'travel',
  },
  {
    re: /\bmtr\b|港鐵|kmb|九巴|citybus|城巴|專營巴士|巴士|小巴|\buber\b|taxi|的士|octopus|八達通|hketoll|易通行|autotoll|快易通|wilson\s*parking|威信|ferry|cathay|國泰|hk\s*express|airport|shell|esso|caltex|parking|停車場|隧道/i,
    tokens: ['交通', '出行'],
  },
  {
    re: /clp|中電|hk\s*electric|hong\s*kong\s*electric|港燈|towngas|煤氣|wsd|water\s*supplies|水務|ird|稅務|rvd|差餉|hkbn|香港寬頻|pccw|hkt|netvigator|csl|1010|sun\s*mobile|smartone|3hk|cmhk|china\s*mobile|birdie|自由鳥|sosim|club\s*sim|now\s*tv|mytv|netflix|spotify|disney|youtube|google\s*one|apple\s*services|app\s*store|apple\.com\/bill|itunes\.com\/bill|icloud|adobe|microsoft|github|chatgpt|openai|claude|anthropic/i,
    tokens: ['固定', '訂閱', '水電', '娛樂'],
  },
  {
    re: /clinic|診所|hospital|醫院|animal\s*hos(?:pital)?|\bvet\b|獸醫|動物醫院|dental|牙醫|pharmacy|藥房|medical|醫療|bupa|bowtie/i,
    tokens: ['醫療', '保健'],
  },
];

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function buildValidHkIso(year: number, month: number, day: number, time = '12:00:00'): string | null {
  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1) return null;
  if (day > getDaysInMonth(year, month)) return null;
  return `${year}-${pad2(month)}-${pad2(day)}T${time}+08:00`;
}

function parseDateFromTextLine(text: string, defaultYear: number): string | null {
  const timeMatch = /\b([01]?\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?\b/.exec(text);
  const timePart = timeMatch
    ? `${pad2(Number(timeMatch[1]))}:${timeMatch[2]}:${timeMatch[3] ?? '00'}`
    : '12:00:00';

  // 1. YYYY/MM/DD or YYYY-MM-DD or YYYY.MM.DD or YYYY年M月D日
  const ymd =
    /(20\d{2})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?/.exec(text);
  if (ymd) {
    return buildValidHkIso(Number(ymd[1]), Number(ymd[2]), Number(ymd[3]), timePart);
  }

  // 2. DD/MM/YYYY or DD-MM-YYYY (HK format)
  const dmy = /\b(\d{1,2})[/-](\d{1,2})[/-](20\d{2})\b/.exec(text);
  if (dmy) {
    const a = Number(dmy[1]);
    const b = Number(dmy[2]);
    const y = Number(dmy[3]);
    const day = a > 12 ? a : b > 12 ? b : a;
    const month = a > 12 ? b : b > 12 ? a : b;
    return buildValidHkIso(y, month, day, timePart);
  }

  // 3. DD MMM [YYYY]
  const monthNames: Record<string, number> = {
    JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6,
    JUL: 7, AUG: 8, SEP: 9, SEPT: 9, OCT: 10, NOV: 11, DEC: 12,
  };
  const dMon = /\b(\d{1,2})\s+(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|SEPT|OCT|NOV|DEC)[A-Z]*(?:\s+(20\d{2}))?\b/i.exec(text);
  if (dMon) {
    const m = monthNames[dMon[2]!.toUpperCase()];
    if (m) {
      return buildValidHkIso(dMon[3] ? Number(dMon[3]) : defaultYear, m, Number(dMon[1]), timePart);
    }
  }

  // 4. M月D日 (current year)
  const mdCn = /(\d{1,2})\s*月\s*(\d{1,2})\s*日/.exec(text);
  if (mdCn) {
    return buildValidHkIso(defaultYear, Number(mdCn[1]), Number(mdCn[2]), timePart);
  }

  // 5. HK short DD/MM HH:MM (e.g. AlipayHK 交易紀錄「30/11 10:38」)
  const dmTime = /\b(\d{1,2})\/(\d{1,2})\s+([01]?\d|2[0-3]):([0-5]\d)\b/.exec(text);
  if (dmTime) {
    let day = Number(dmTime[1]);
    let month = Number(dmTime[2]);
    if (month > 12 && day <= 12) {
      const tmp = day;
      day = month;
      month = tmp;
    }
    return buildValidHkIso(
      defaultYear,
      month,
      day,
      `${pad2(Number(dmTime[3]))}:${dmTime[4]}:00`,
    );
  }

  return null;
}

function resolveCategoryForMerchant(
  merchantName: string,
  categories: Array<{ id: string; name: string }>,
  merchantRules: MerchantRuleDto[],
  learningMemory?: LocalLearningMemoryDto | null,
): {
  categoryId: string;
  categoryName: string;
  canonicalMerchant?: string;
  receiptType: ReceiptOcrDraftDto['receiptType'];
} {
  const uncatCat =
    categories.find((c) => c.name === SYSTEM_UNCAT_NAME) ??
    categories[0] ?? { id: '', name: SYSTEM_UNCAT_NAME };
  const validCatIds = new Set(categories.map((c) => c.id));

  let detectedType: ReceiptOcrDraftDto['receiptType'] = 'general';
  for (const h of LOCAL_HK_CATEGORY_HINTS) {
    if (h.re.test(merchantName) && h.receiptType) {
      detectedType = h.receiptType;
      break;
    }
  }

  if (learningMemory) {
    const learned = lookupLearningSuggestion(learningMemory, merchantName, 'expense', validCatIds);
    if (learned?.expenseAccountId) {
      const hit = categories.find((c) => c.id === learned.expenseAccountId);
      if (hit) {
        return {
          categoryId: hit.id,
          categoryName: hit.name,
          canonicalMerchant: learned.canonicalMerchantName ?? undefined,
          receiptType: detectedType,
        };
      }
    }
  }

  const normMerch = normalizeMerchantName(merchantName);
  const ruleHit = merchantRules
    .filter((r) => r.isActive)
    .sort((a, b) => a.priority - b.priority)
    .find((r) => normMerch.includes(normalizeMerchantName(r.keyword)));
  if (ruleHit) {
    const hit = categories.find((c) => c.id === ruleHit.expenseAccountId);
    if (hit) {
      return {
        categoryId: hit.id,
        categoryName: hit.name,
        receiptType: detectedType,
      };
    }
  }

  for (const hint of LOCAL_HK_CATEGORY_HINTS) {
    if (!hint.re.test(merchantName)) continue;
    for (const tok of hint.tokens) {
      const hit = categories.find((c) => c.name.includes(tok));
      if (hit) {
        return {
          categoryId: hit.id,
          categoryName: hit.name,
          receiptType: hint.receiptType ?? detectedType,
        };
      }
    }
  }

  const globalHints = getGlobalOcrHints();
  const lowerMerchant = merchantName.toLowerCase();
  for (const extHint of globalHints.extraCategoryHints ?? []) {
    if (!extHint.keywords.some((kw) => lowerMerchant.includes(kw.toLowerCase()))) continue;
    const hit = categories.find(
      (c) =>
        c.name.includes(extHint.categoryToken) || extHint.categoryToken.includes(c.name),
    );
    if (hit) {
      return {
        categoryId: hit.id,
        categoryName: hit.name,
        receiptType: extHint.receiptType ?? detectedType,
      };
    }
  }

  return {
    categoryId: uncatCat.id,
    categoryName: uncatCat.name,
    receiptType: detectedType,
  };
}

/**
 * 解析香港銀行／信用卡手機 App 多行卡片式交易列表截圖（例如中銀 BOCHK `##商戶` + `記賬日期` + `交易日期` + `港元 126.65 [CR]`）。
 */
function parseMultiLineBankAppCards(
  lines: string[],
  defaultYear: number,
  categories: Array<{ id: string; name: string }>,
  merchantRules: MerchantRuleDto[],
  learningMemory?: LocalLearningMemoryDto | null,
  receiptKey?: string,
): ReceiptOcrBatchItemDto[] {
  const items: ReceiptOcrBatchItemDto[] = [];
  const amountRe =
    /([+-])?\s*(?:港元|HKD|HK\$|\$)\s*([+-]?\s*\d{1,3}(?:,\d{3})*\.\d{2}|[+-]?\s*\d+\.\d{2})\s*(CR)?/i;
  const uncatCat = categories.find((c) => c.name === SYSTEM_UNCAT_NAME) ?? {
    id: '',
    name: SYSTEM_UNCAT_NAME,
  };

  let activeYear = defaultYear;
  let pendingMerchant: string | null = null;
  let postingDateIso: string | null = null;
  let txDateIso: string | null = null;
  let pendingAmountCents: number | null = null;
  let pendingHasCr = false;
  let pendingHasPlus = false;

  const flushCard = () => {
    if (pendingMerchant && pendingAmountCents && pendingAmountCents > 0) {
      const cleanName = cleanBankMerchantPrefix(pendingMerchant).trim();
      if (cleanName) {
        const isPaymentNotice = PAYMENT_NOTICE_RE.test(cleanName);
        const isRefundWord = /退款|退回|\brefund\b|回贈/i.test(cleanName);
        const isP2pIn = /^來自.{1,40}的?收款|^收款|轉入|薪金|出糧/i.test(cleanName);
        const isP2pOut = /^給.{1,40}的?過數|^過數給|^轉[帳賬]給|^向.{1,40}過數/i.test(cleanName);
        const isMaskedSelfTransfer =
          isP2pOut && (/\*{2,}/.test(cleanName) || /本人|自己|同名/.test(cleanName));

        let txKind: ReceiptOcrBatchItemDto['txKind'] = 'expense';
        let suggestedExpenseAccountId = '';
        let suggestedExpenseAccountName = '';
        let merchantDisplay = cleanName;
        let isP2pTransfer = false;

        if (isP2pIn || (pendingHasPlus && !isRefundWord && !pendingHasCr && !isPaymentNotice)) {
          txKind = 'income';
        } else if (isPaymentNotice || pendingHasCr || isRefundWord) {
          txKind = 'refund';
          const cat = resolveCategoryForMerchant(cleanName, categories, merchantRules, learningMemory);
          suggestedExpenseAccountId = cat.categoryId;
          suggestedExpenseAccountName = cat.categoryName;
          merchantDisplay = cat.canonicalMerchant || cleanName;
        } else if (isMaskedSelfTransfer) {
          txKind = 'transfer';
          isP2pTransfer = true;
        } else if (isP2pOut) {
          txKind = 'expense';
          isP2pTransfer = true;
          suggestedExpenseAccountId = uncatCat.id;
          suggestedExpenseAccountName = uncatCat.name;
        } else {
          txKind = 'expense';
          const cat = resolveCategoryForMerchant(cleanName, categories, merchantRules, learningMemory);
          suggestedExpenseAccountId = cat.categoryId;
          suggestedExpenseAccountName = cat.categoryName;
          merchantDisplay = cat.canonicalMerchant || cleanName;
        }

        const stdCard = standardizeMerchantAndBranch(merchantDisplay);
        items.push({
          merchantName: stdCard.merchantName.slice(0, 120),
          occurredAt: txDateIso ?? postingDateIso ?? new Date().toISOString(),
          amountCents: pendingAmountCents,
          txKind,
          suggestedExpenseAccountId,
          suggestedExpenseAccountName,
          isP2pTransfer: isP2pTransfer || undefined,
          isPaymentNotice,
          receiptKey: receiptKey ?? null,
          note: mergeBranchIntoNote('本機離線截圖讀單', stdCard.branch) ?? '本機離線截圖讀單',
        });
      }
    }
    pendingMerchant = null;
    postingDateIso = null;
    txDateIso = null;
    pendingAmountCents = null;
    pendingHasCr = false;
    pendingHasPlus = false;
  };

  for (const rawLine of lines) {
    const line = rawLine.replace(/\s+/g, ' ').trim();
    if (!line) continue;

    // 區段標題（如「最近交易紀錄(2)」、「最新一期月結單(17)」）先結算上一張卡
    if (/^(?:最近交易紀錄|最新一期月結單|未入賬交易|已入賬交易)/.test(line)) {
      flushCard();
      continue;
    }

    // 月份年份標題（如「11/2026」、「2026年11月」）更新 activeYear 並跳過
    const ymHeader = /^(\d{1,2})\/(20\d{2})\s*[vˇ⌄]?$/i.exec(line);
    if (ymHeader) {
      flushCard();
      activeYear = Number(ymHeader[2]);
      continue;
    }
    const zhYmHeader = /^(20\d{2})\s*年\s*(\d{1,2})\s*月$/.exec(line);
    if (zhYmHeader) {
      flushCard();
      activeYear = Number(zhYmHeader[1]);
      continue;
    }

    // 略過 AlipayHK／錢包列表頂部統計及 UI 按鈕文字
    if (
      (/支出/.test(line) && /收入/.test(line)) ||
      /^(?:支出|收入)\s*(?:HKD|HK\$|\$)/i.test(line) ||
      /^(?:申請匯出|收支總覽|篩選)[>\sˇ⌄v]*$/i.test(line) ||
      /^(?:(?:全部|過數|餘額|淘寶|匯款|篩選)[\sˇ⌄v]*)+$/.test(line)
    ) {
      continue;
    }

    const amtMatch = amountRe.exec(line);
    const hasTxDateLabel = /交易日期|transaction\s*date/i.test(line);
    const hasPostDateLabel = /記[賬帳]日期|posting\s*date/i.test(line);
    const parsedDate = parseDateFromTextLine(line, activeYear);

    const isMerchantHeading =
      /^##/.test(line) ||
      PAYMENT_NOTICE_RE.test(line) ||
      (!amtMatch &&
        !hasTxDateLabel &&
        !hasPostDateLabel &&
        !parsedDate &&
        !RECEIPT_NOISE_HEADER_RE.test(line) &&
        !/^\(?\d{4}\*{3,}\d{3,4}\)?$/.test(line) &&
        !/Mastercard|Visa|UnionPay|銀聯|信用卡/i.test(line) &&
        /[A-Za-z\u4e00-\u9fff]{2,}/.test(line));

    if (isMerchantHeading) {
      if (pendingMerchant && (pendingAmountCents !== null || postingDateIso || txDateIso)) {
        flushCard();
      }
      pendingMerchant = line;
      continue;
    }

    if (hasTxDateLabel && parsedDate) {
      txDateIso = parsedDate;
    } else if (hasPostDateLabel && parsedDate) {
      postingDateIso = parsedDate;
    } else if (parsedDate && !txDateIso) {
      txDateIso = parsedDate;
    }

    if (amtMatch) {
      const leadSign = amtMatch[1] ?? '';
      const rawNum = amtMatch[2]!.replace(/[\s,]/g, '');
      const hasCr = Boolean(amtMatch[3]);
      const hasPlus = leadSign === '+' || rawNum.startsWith('+');
      try {
        const cents = parseHkdStringToCents(rawNum.replace(/^[+-]/, ''));
        if (cents > 0 && cents <= 100_000_000) {
          // 若同行既有商戶又有金額（例如單行截圖）
          if (!pendingMerchant) {
            const prefixText = line.slice(0, amtMatch.index).replace(/\d{4}[/-]\d{1,2}[/-]\d{1,2}/g, '').trim();
            if (prefixText.length >= 2) {
              pendingMerchant = prefixText;
            }
          }
          pendingAmountCents = cents;
          pendingHasCr = hasCr;
          pendingHasPlus = hasPlus;
        }
      } catch {
        // ignore invalid number
      }
    }
  }
  flushCard();
  return items;
}

/**
 * 100% 純本機解析 OCR 文字（支援香港餐廳／超市紙本收據、Keeta／AlipayHK／PayMe 付款畫面及中銀／滙豐等多筆交易截圖）。
 */
export function parseHkReceiptOrScreenshotOcrText(
  rawText: string,
  options: {
    receiptKey: string;
    categories: Array<{ id: string; name: string }>;
    accounts?: AccountDto[];
    merchantRules?: MerchantRuleDto[];
    learningMemory?: LocalLearningMemoryDto | null;
    now?: Date;
  },
): ReceiptOcrDraftDto {
  const now = options.now ?? new Date();
  const hk = getHkDateParts(now);
  const fallbackIso = now.toISOString();
  const merchantRules = options.merchantRules ?? [];
  const normalizedRawText = collapseCjkOcrSpaces(rawText);
  const redactedOcrText = redactPiiText(normalizedRawText).text.slice(0, 3000);
  const matchedRule = matchOcrTemplateRule(normalizedRawText, listOcrTemplateRules());
  if (matchedRule) {
    recordOcrTemplateHit(matchedRule.id);
  }
  const lines = normalizedRawText
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter((l) => l.length > 0);

  const joinedTop = lines.slice(0, 10).join(' ');
  const specificHints = HK_WALLET_ACCOUNT_HINTS.filter((h) => h.label !== 'FPS 轉數快');
  const accountHint =
    specificHints.find((h) => h.re.test(joinedTop))?.label ??
    specificHints.find((h) => h.re.test(normalizedRawText))?.label ??
    detectHkAppHomeScreenFingerprint(normalizedRawText)?.label ??
    HK_WALLET_ACCOUNT_HINTS.find((h) => h.re.test(joinedTop))?.label ??
    HK_WALLET_ACCOUNT_HINTS.find((h) => h.re.test(normalizedRawText))?.label ??
    matchedRule?.accountHint ??
    null;

  // 1) 嘗試單行月結單／列表解析 + 多行手機銀行卡片式截圖解析，取辨識筆數較多者
  const statementParsedRows = parseHkBankStatementLines(lines, {
    expenseAccounts: options.accounts ?? [],
    merchantRules,
    existingEntries: [],
    learningMemory: options.learningMemory,
  });

  const singleLineBatch: ReceiptOcrBatchItemDto[] = statementParsedRows.map((r) => ({
    merchantName: r.merchantName,
    occurredAt: r.occurredAt,
    amountCents: r.amountCents,
    txKind: r.txKind === 'transfer' ? 'expense' : r.txKind,
    suggestedExpenseAccountId: r.expenseAccountId ?? '',
    suggestedExpenseAccountName: r.expenseAccountName ?? SYSTEM_UNCAT_NAME,
    isPaymentNotice: r.isPaymentNotice,
    receiptKey: options.receiptKey,
    note: '本機離線讀單',
  }));

  const multiCardBatch = parseMultiLineBankAppCards(
    lines,
    hk.year,
    options.categories,
    merchantRules,
    options.learningMemory,
    options.receiptKey,
  );

  const bestBatch =
    multiCardBatch.length >= singleLineBatch.length ? multiCardBatch : singleLineBatch;

  const looksLikePaperReceipt = lines.some((l) =>
    /(?:小計|服務費|桌號|機號|總人數|購買件數|sub\s*-?\s*total|service\s*charge)/i.test(l),
  );

  if (!looksLikePaperReceipt && bestBatch.length >= 2) {
    const primary = bestBatch.find((b) => !b.isPaymentNotice) ?? bestBatch[0]!;
    return {
      receiptKey: options.receiptKey,
      receiptType: 'general',
      merchantName: primary.merchantName,
      occurredAt: primary.occurredAt,
      originalCurrency: 'HKD',
      originalAmountCents: primary.amountCents,
      fxRate: 1,
      amountCents: primary.amountCents,
      suggestedExpenseAccountId: primary.suggestedExpenseAccountId,
      suggestedExpenseAccountName: primary.suggestedExpenseAccountName,
      suggestedSplits: [],
      batchItems: bestBatch,
      accountHint,
      ocrEngine: 'local_ocr',
      ocrTier: matchedRule ? 'local_template' : 'local_generic',
      ocrScore: matchedRule ? 92 : 82,
      matchedTemplateRuleId: matchedRule?.id ?? null,
      matchedTemplateRuleName: matchedRule?.name ?? null,
      redactedOcrText,
      note: `本機離線辨識共 ${bestBatch.length} 筆交易（圖片未離開裝置）`,
      confidence: 'high',
      warnings: [],
    };
  }

  // 2) 單張收據／單筆電子錢包付款成功畫面解析
  let detectedDateIso: string | null = null;
  for (const line of lines) {
    const d = parseDateFromTextLine(line, hk.year);
    if (d) {
      detectedDateIso = d;
      break;
    }
  }

  const detectedCurrency = detectReceiptCurrency(normalizedRawText);
  const currencyInfo = getCurrencyInfo(detectedCurrency);
  const isZeroDecimalCurrency = currencyInfo.displayDecimals === 0;

  const currencySymbolExpr =
    '(?:港元|港幣|新台幣|台幣|人民幣|人民币|HK\\$|US\\$|NT\\$|S\\$|A\\$|C\\$|CN¥|\\b(?:HKD|JPY|CNY|RMB|USD|TWD|GBP|EUR|KRW|THB|SGD|AUD|CAD)\\b|\\$|¥|￥|€|£|₩|฿)';

  // 擷取金額候選：支援兩位小數、OCR 斷開小數點、空格分隔仙位、逗號誤辨及帶貨幣／TOTAL 關鍵字的整數金額（例 TOTAL HK$100 -> 10000）
  const normalizeOcrMoneyLine = (raw: string) =>
    raw
      .replace(/\b20\d{2}[./-]\d{1,2}[./-]\d{1,2}\b/g, ' ')
      .replace(/(港元|HKD|HK\$|US\$|\$|€|£|TOTAL|合計|總計)\s*[:：]?\s*(\d{1,4})\s+(\d{2})(?!\d)/gi, '$1 $2.$3')
      .replace(/(\d)\s*\.\s*(\d{1,2})\b/g, '$1.$2')
      .replace(/(\d{1,3}(?:,\d{3})*|\d+),(\d{2})(?!\d)/g, '$1.$2');

  const decimalMoneyPattern = new RegExp(
    `(?:(${currencySymbolExpr})\\s*(\\d{1,3}(?:,\\d{3})*\\.\\d{1,2}|\\d+\\.\\d{1,2})|(\\d{1,3}(?:,\\d{3})*\\.\\d{2}|\\d+\\.\\d{2}))(?!\\d)`,
    'gi',
  );
  const integerCurrencyPattern = new RegExp(
    `(?:(${currencySymbolExpr}${detectedCurrency === 'JPY' ? '|\\bY(?=\\s*\\d)' : ''})\\s*(\\d{1,3}(?:,\\d{3})+|\\d+)|(\\d{1,3}(?:,\\d{3})+|\\d+)\\s*(円|원|บาท))(?![.\\d])`,
    'gi',
  );
  const totalIntegerPattern =
    /(?:總計|合計|總額|實付|應付(?:金額)?|結帳金額|付款金額|消費金額|price\s*\(?\s*価格\s*\)?|価格|料金|入場料|お会計|お買上計|ご請求額|税込(?:合計)?|합계|결제금액|총액|รวม(?:ทั้งสิ้น)?|ยอดรวม|gesamt|summe|montant|importe|grand\s*total|total\s*amount|amount\s*(?:paid|due)|net\s*total|\btotal\b|\bpaid\b)\s*[:：]?\s*(?:(港元|港幣|新台幣|台幣|人民幣|人民币|HK\$|US\$|NT\$|S\$|A\$|C\$|CN¥|\b(?:HKD|JPY|CNY|RMB|USD|TWD|GBP|EUR|KRW|THB|SGD|AUD|CAD)\b|\$|¥|￥|€|£|₩|฿|\bY(?=\s*\d))\s*)?(\d{1,3}(?:,\d{3})+|\d+)(?:\s*(?:円|원|บาท))?(?![.\d人位件份張筆])/gi;
  const trailingItemIntPattern = /\s(\d{1,4})\s*$/;

  const globalHints = getGlobalOcrHints();
  const matchesAnyLabel = (text: string, labels: string[] | undefined): boolean => {
    if (!labels || labels.length === 0) return false;
    const lower = text.toLowerCase();
    return labels.some((lbl) => {
      const k = lbl.trim().toLowerCase();
      return k.length >= 2 && lower.includes(k);
    });
  };
  const isTotalLabelLine = (line: string): boolean =>
    TOTAL_KEYWORD_RE.test(line) || matchesAnyLabel(line, globalHints.extraTotalLabels);
  const isIgnoreLabelLine = (line: string): boolean =>
    IGNORE_AMOUNT_LINE_RE.test(line) || matchesAnyLabel(line, globalHints.extraIgnoreLabels);
  const isHeadcountLine = (line: string): boolean =>
    HEADCOUNT_OR_QTY_LINE_RE.test(line) ||
    matchesAnyLabel(line, globalHints.extraHeadcountKeywords);
  const isExtraTenderLine = (line: string): boolean => {
    const lower = line.trim().toLowerCase();
    return Boolean(
      globalHints.extraPaymentTenders?.some((t) => {
        const k = t.trim().toLowerCase();
        return k.length >= 2 && lower.startsWith(k);
      }),
    );
  };

  const firstTotalIdx = lines.findIndex(
    (l) => isTotalLabelLine(l) && !isHeadcountLine(l),
  );
  let lineItemSumCents = 0;
  let lineItemCount = 0;
  const itemLimitIdx = firstTotalIdx > 0 ? firstTotalIdx : lines.length;
  for (let i = 0; i < itemLimitIdx; i++) {
    const rawLine = lines[i]!;
    if (
      isTotalLabelLine(rawLine) ||
      isIgnoreLabelLine(rawLine) ||
      isHeadcountLine(rawLine) ||
      RECEIPT_NOISE_HEADER_RE.test(rawLine) ||
      /^(?:小計|sub\s*-?\s*total)\b/i.test(rawLine)
    ) {
      continue;
    }
    const cleaned = normalizeOcrMoneyLine(rawLine);
    let itemCents: number | null = null;
    if (!/[A-Za-z\u4e00-\u9fff]{2,}/.test(rawLine)) {
      continue;
    }
    decimalMoneyPattern.lastIndex = 0;
    const decMatches = Array.from(cleaned.matchAll(decimalMoneyPattern));
    if (decMatches.length > 0) {
      const last = decMatches[decMatches.length - 1]!;
      const rawAmt = (last[2] ?? last[3])!;
      try {
        const c = parseHkdStringToCents(rawAmt.replace(/,/g, ''));
        if (c > 0 && c <= 5_000_000) itemCents = c;
      } catch {
        // ignore
      }
    } else if (!parseDateFromTextLine(rawLine, hk.year)) {
      const intM = trailingItemIntPattern.exec(cleaned);
      if (intM) {
        const val = Number(intM[1]);
        if (Number.isInteger(val) && val > 0 && val <= 50_000) {
          itemCents = val * 100;
        }
      }
    }
    if (itemCents !== null) {
      lineItemSumCents += itemCents;
      lineItemCount += 1;
    }
  }

  const candidates: Array<{
    cents: number;
    score: number;
    hasTotalKw: boolean;
    rawToken: string;
    isIntegerMatch: boolean;
  }> = [];
  const pushCandidate = (
    cents: number,
    score: number,
    hasTotalKw: boolean,
    rawToken: string,
    isIntegerMatch: boolean,
  ) => {
    if (!Number.isSafeInteger(cents) || cents <= 0 || cents > 50_000_000) return;
    candidates.push({ cents, score, hasTotalKw, rawToken, isIntegerMatch });
  };

  const hasTotalKeywordAnywhere = lines.some((l) => isTotalLabelLine(l) && !isHeadcountLine(l));
  const isBalanceScreen =
    !hasTotalKeywordAnywhere && lines.some((l) => WALLET_BALANCE_SCREEN_RE.test(l));

  const isCompactPromoAmountNearBanner = (idx: number, rawLine: string): boolean => {
    const trimmed = rawLine.trim();
    if (WALLET_BALANCE_SCREEN_RE.test(trimmed)) return false;
    // 緊接於「可用餘額／總餘額／銀包餘額」標題之後的金額絕不視為優惠券金額（防止鄰近「可領取補貼」誤濾 HK$186.20）
    const prev = lines[idx - 1];
    if (prev && WALLET_BALANCE_SCREEN_RE.test(prev)) return false;
    if (
      !/^[+-]?\s*(?:HKD|HK\$|\$)\s*\d{1,4}(?:\.\d{1,2})?(?:[優惠券折扣禮].*)?$/i.test(trimmed) &&
      !/^HKD\s*\d{1,4}$/i.test(trimmed)
    ) {
      return false;
    }
    for (let offset = -3; offset <= 3; offset += 1) {
      if (offset === 0) continue;
      const neighbor = lines[idx + offset];
      if (neighbor && PROMO_BANNER_NEAR_RE.test(neighbor)) return true;
    }
    return false;
  };

  lines.forEach((line, idx) => {
    if (isHeadcountLine(line)) return;
    if (isCompactPromoAmountNearBanner(idx, line)) return;
    const ruleHitTotalSelf = matchedRule ? matchesAnyLabel(line, matchedRule.totalLabels) : false;
    const ruleHitIgnore = matchedRule ? matchesAnyLabel(line, matchedRule.ignoreLabels) : false;
    const extraHitTotalSelf = matchesAnyLabel(line, globalHints.extraTotalLabels);
    if (ruleHitIgnore && !ruleHitTotalSelf && !isTotalLabelLine(line)) {
      return;
    }
    if (
      isIgnoreLabelLine(line) &&
      !isTotalLabelLine(line) &&
      !ruleHitTotalSelf &&
      !(isBalanceScreen && (WALLET_BALANCE_SCREEN_RE.test(line) || /餘額/.test(line)))
    ) {
      return;
    }
    // 餘額主頁跳過「昨日收益 + 0.00」與無金額優惠標籤，但保留緊接於餘額標題後的兩位小數金額
    const prevLines = lines.slice(Math.max(0, idx - 3), idx);
    const isRightAfterBalanceHeader =
      isBalanceScreen && prevLines.some((pl) => WALLET_BALANCE_SCREEN_RE.test(pl));
    const cleanedForMoney = normalizeOcrMoneyLine(line);
    const prevLine = idx > 0 ? lines[idx - 1]! : '';
    const prevIsRuleTotalLabel =
      Boolean(prevLine) &&
      !/\d/.test(prevLine) &&
      Boolean(matchedRule && matchesAnyLabel(prevLine, matchedRule.totalLabels));
    const prevIsStandaloneTotalLabel =
      Boolean(prevLine) &&
      !/\d/.test(prevLine) &&
      (isTotalLabelLine(prevLine) || prevIsRuleTotalLabel);
    const ruleHasTotalKw = ruleHitTotalSelf || prevIsRuleTotalLabel;
    const isPaymentTenderTotal =
      looksLikePaperReceipt &&
      (PAYMENT_TENDER_LINE_RE.test(line) || isExtraTenderLine(line)) &&
      !/(?:card\s*no|xxxx|\*{4})/i.test(line);
    const hasExplicitTotalKw =
      TOTAL_KEYWORD_RE.test(line) ||
      extraHitTotalSelf ||
      prevIsStandaloneTotalLabel ||
      ruleHasTotalKw;
    const hasTotalKw = hasExplicitTotalKw || isPaymentTenderTotal;
    const templateBonus = ruleHasTotalKw ? 40 : 0;
    const bottomBonus = idx >= Math.floor(lines.length * 0.5) ? 12 : 0;

    let m: RegExpExecArray | null;
    decimalMoneyPattern.lastIndex = 0;
    while ((m = decimalMoneyPattern.exec(cleanedForMoney)) !== null) {
      const hasCurrency = Boolean(m[1]);
      const rawTok = (m[2] ?? m[3])!;
      const beforeMatch = cleanedForMoney.slice(0, m.index);
      const isUnitPrice = /\d+\s*[x×*]\s*$/i.test(beforeMatch);
      try {
        const cents = parseHkdStringToCents(rawTok.replace(/,/g, ''));
        let score = 10 + bottomBonus + templateBonus;
        if (hasExplicitTotalKw) score += 120;
        else if (isPaymentTenderTotal) score += 110;
        if (isUnitPrice) score -= 60;
        if (isRightAfterBalanceHeader && cents > 0) score += 140;
        if (isBalanceScreen && WALLET_BALANCE_SCREEN_RE.test(line) && cents > 0) score += 140;
        if (hasCurrency) score += 35;
        if (lineItemCount >= 2 && lineItemSumCents > 0) {
          const diffRatio = Math.abs(cents - lineItemSumCents) / lineItemSumCents;
          if (diffRatio <= 0.05) score += 90;
        }
        pushCandidate(cents, score, hasTotalKw, rawTok, false);
      } catch {
        // ignore
      }
    }

    integerCurrencyPattern.lastIndex = 0;
    while ((m = integerCurrencyPattern.exec(cleanedForMoney)) !== null) {
      const rawTok = (m[2] ?? m[3])!;
      const beforeMatch = cleanedForMoney.slice(0, m.index);
      const isUnitPrice = /\d+\s*[x×*]\s*$/i.test(beforeMatch);
      try {
        const cents = parseHkdStringToCents(rawTok.replace(/,/g, ''));
        let score = 15 + 35 + bottomBonus + templateBonus;
        if (hasExplicitTotalKw) score += 120;
        else if (isPaymentTenderTotal) score += 110;
        if (isUnitPrice) score -= 60;
        if (isBalanceScreen && PROMO_BANNER_NEAR_RE.test(line)) continue;
        if (lineItemCount >= 2 && lineItemSumCents > 0) {
          const diffRatio = Math.abs(cents - lineItemSumCents) / lineItemSumCents;
          if (diffRatio <= 0.05) score += 90;
        }
        pushCandidate(cents, score, hasTotalKw, rawTok, true);
      } catch {
        // ignore
      }
    }

    if (hasTotalKw) {
      totalIntegerPattern.lastIndex = 0;
      while ((m = totalIntegerPattern.exec(cleanedForMoney)) !== null) {
        const rawTok = m[2]!;
        try {
          const cents = parseHkdStringToCents(rawTok.replace(/,/g, ''));
          let score = 130 + bottomBonus + templateBonus;
          if (m[1]) score += 35;
          if (lineItemCount >= 2 && lineItemSumCents > 0) {
            const diffRatio = Math.abs(cents - lineItemSumCents) / lineItemSumCents;
            if (diffRatio <= 0.05) score += 90;
          }
          pushCandidate(cents, score, true, rawTok, true);
        } catch {
          // ignore
        }
      }

      if (prevIsStandaloneTotalLabel) {
        const bareInt = /^\s*(?:(港元|港幣|\bHKD\b|HK\$|\$|¥|\bJPY\b)\s*)?(\d{1,3}(?:,\d{3})+|\d+)\s*$/i.exec(
          cleanedForMoney,
        );
        if (bareInt) {
          const rawTok = bareInt[2]!;
          try {
            const cents = parseHkdStringToCents(rawTok.replace(/,/g, ''));
            let score = 130 + bottomBonus + templateBonus;
            if (bareInt[1]) score += 35;
            if (lineItemCount >= 2 && lineItemSumCents > 0) {
              const diffRatio = Math.abs(cents - lineItemSumCents) / lineItemSumCents;
              if (diffRatio <= 0.05) score += 90;
            }
            pushCandidate(cents, score, true, rawTok, true);
          } catch {
            // ignore
          }
        }
      }
    }
  });

  candidates.sort((a, b) => b.score - a.score || b.cents - a.cents);
  const topCandidate = candidates[0] ?? null;
  let bestAmountCents =
    topCandidate?.cents ?? bestBatch[0]?.amountCents ?? 0;

  const warnings: string[] = [];
  if (isBalanceScreen) {
    warnings.push(
      '偵測到似係電子錢包／銀行餘額主頁截圖；若要開戶或對齊現時餘額，建議使用「帳本 → 截圖一鍵開戶」。',
    );
  }
  let amountAutoRepaired = false;
  // 雙向 100 倍小數點移位交叉校驗：
  // 1) 誤讀 HK$1.00（100 分）但行項目加總為 HK$100.00（10,000 分）
  if (
    lineItemCount >= 2 &&
    lineItemSumCents >= 500 &&
    bestAmountCents > 0 &&
    bestAmountCents * 100 === lineItemSumCents
  ) {
    bestAmountCents = lineItemSumCents;
    amountAutoRepaired = true;
    warnings.push('偵測到小數點疑似偏移，已依收據項目加總自動校準總額，請核對確認。');
  } else if (
    // 2) OCR 漏讀小數點：例如 TOTAL HK$100.00 變 TOTAL HK$10000，但行項目加總為 HK$100.00
    lineItemCount >= 2 &&
    lineItemSumCents >= 500 &&
    bestAmountCents > 0 &&
    Math.abs(bestAmountCents / 100 - lineItemSumCents) / lineItemSumCents <= 0.05
  ) {
    bestAmountCents = Math.round(bestAmountCents / 100);
    amountAutoRepaired = true;
    warnings.push('偵測到 OCR 疑漏讀小數點（已依項目加總自動校準），請核對確認。');
  } else if (
    // 3) 無行項目但為無千分位逗號的 5 位以上「...00」整數金額（如 HK$10000 ← HK$100.00）；零小數外幣（JPY/KRW/TWD）絕不除以 100
    !isZeroDecimalCurrency &&
    topCandidate?.isIntegerMatch &&
    !/,/.test(topCandidate.rawToken) &&
    /^\d{3,}00$/.test(topCandidate.rawToken) &&
    bestAmountCents >= 1_000_000
  ) {
    bestAmountCents = Math.round(bestAmountCents / 100);
    amountAutoRepaired = true;
    warnings.push(
      `OCR 疑漏讀小數點（原文 ${topCandidate.rawToken}），已自動修正為 HK$${(bestAmountCents / 100).toFixed(2)}，請核對確認。`,
    );
  } else if (
    !isZeroDecimalCurrency &&
    topCandidate?.isIntegerMatch &&
    !/,/.test(topCandidate.rawToken) &&
    topCandidate.rawToken.length >= 4
  ) {
    warnings.push(
      `OCR 辨識為無千分位整數「${topCandidate.rawToken}」，請核對是否漏讀小數點。`,
    );
    amountAutoRepaired = true;
  } else if (
    lineItemCount >= 2 &&
    lineItemSumCents >= 500 &&
    bestAmountCents > 0 &&
    Math.abs(bestAmountCents - lineItemSumCents) / lineItemSumCents > 0.25 &&
    !topCandidate?.hasTotalKw
  ) {
    warnings.push('總額與行項目加總差異較大，建議套用前手動確認總額。');
  }

  const isPlausibleMerchantLine = (raw: string): boolean => {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length < 2) return false;
    if (RECEIPT_NOISE_HEADER_RE.test(trimmed)) return false;
    if (TOTAL_KEYWORD_RE.test(trimmed) || IGNORE_AMOUNT_LINE_RE.test(trimmed)) return false;
    if (matchedRule && matchesAnyLabel(trimmed, matchedRule.headerSkipKeywords)) return false;
    const isHkAddressLine =
      /(?:[\u4e00-\u9fff]{1,5}[道路街]\s*\d+\s*號|(?:購物商場|商場|廣場|大廈|中心).*(?:樓|舖|鋪|室|號)|(?:UG|LG|G|B\d|\d+)\s*(?:\/F|樓)\s*[A-Z0-9]*\s*號?[舖鋪室])/i.test(
        trimmed,
      );
    if (isHkAddressLine) return false;
    if (/^(?:港元|HKD|HK\$|\$)?\s*[+-]?\d[\d,.]*$/i.test(trimmed)) return false;
    if (parseDateFromTextLine(trimmed, hk.year) && trimmed.length <= 22) return false;
    const alnumCjk = (trimmed.match(/[A-Za-z\u4e00-\u9fff]/g) ?? []).length;
    if (alnumCjk < 2) return false;
    const noiseChars = (trimmed.match(/[^A-Za-z0-9\u4e00-\u9fff\s&'.()\-/]/g) ?? []).length;
    if (noiseChars / trimmed.length > 0.35) return false;
    if (/^[=~^|_<>\\/+*•·`]/.test(trimmed)) return false;
    if (!/[\u4e00-\u9fff]/.test(trimmed)) {
      const tokens = trimmed.split(/\s+/).filter(Boolean);
      const hasRealWord = /[A-Za-z]{3,}/.test(trimmed);
      if (!hasRealWord && tokens.length >= 3) return false;
      const shortNoiseTokens = tokens.filter((t) => t.length <= 2).length;
      if (
        tokens.length >= 4 &&
        shortNoiseTokens / tokens.length >= 0.7 &&
        !/[A-Za-z]{4,}/.test(trimmed)
      ) {
        return false;
      }
    }
    return true;
  };

  // 擷取商戶名稱：優先找明確標籤（要求 "to" 後必須有冒號，防止 "TOTAL" 被誤截為 "TAL"）
  let extractedMerchant = '';
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (TOTAL_KEYWORD_RE.test(line)) continue;
    const labeled =
      /^(?:(?:商戶名稱|商戶|店舖|收款人|收款方|merchant|paid\s+to)\s*[:：]?\s*|to\s*[:：]\s*)(.*)$/i.exec(
        line,
      );
    if (labeled) {
      const inlineVal = labeled[1]?.trim();
      if (inlineVal && isPlausibleMerchantLine(inlineVal)) {
        extractedMerchant = inlineVal;
        break;
      }
      if (lines[i + 1] && isPlausibleMerchantLine(lines[i + 1]!)) {
        extractedMerchant = lines[i + 1]!.trim();
        break;
      }
    }
  }

  if (!extractedMerchant) {
    const candidatesTop: string[] = [];
    for (const line of lines.slice(0, 12)) {
      if (!isPlausibleMerchantLine(line)) continue;
      if (accountHint && line.toLowerCase() === accountHint.toLowerCase()) continue;
      const cleanedName = cleanBankMerchantPrefix(line)
        .replace(/\s*(?:港元|HKD|HK\$|\$)\s*\d[\d,.]*.*$/i, '')
        .trim();
      if (isPlausibleMerchantLine(cleanedName)) {
        candidatesTop.push(cleanedName);
      }
    }
    const activeRules = merchantRules.filter((r) => r.isActive);
    const knownMatch = candidatesTop.find((cand) => {
      if (matchedRule && matchesAnyLabel(cand, matchedRule.brandKeywords)) return true;
      const normCand = normalizeMerchantName(cand);
      if (activeRules.some((r) => normCand.includes(normalizeMerchantName(r.keyword)))) return true;
      if (LOCAL_HK_CATEGORY_HINTS.some((h) => h.re.test(cand))) return true;
      const lowerCand = cand.toLowerCase();
      return Boolean(
        globalHints.extraCategoryHints?.some((h) =>
          h.keywords.some((kw) => lowerCand.includes(kw.toLowerCase())),
        ),
      );
    });
    extractedMerchant = knownMatch ?? candidatesTop[0] ?? '';
  }

  const canonical = matchedRule?.canonicalMerchant?.trim() || '';
  const extractedMatchesTemplate = Boolean(
    extractedMerchant &&
      canonical &&
      (extractedMerchant.toLowerCase().includes(canonical.toLowerCase()) ||
        matchesAnyLabel(extractedMerchant, matchedRule?.brandKeywords)),
  );
  const resolvedMerchant = canonical
    ? extractedMatchesTemplate
      ? extractedMerchant
      : canonical
    : extractedMerchant;
  const merchantLowConfidence = !resolvedMerchant;
  const finalMerchant = (
    resolvedMerchant ||
    bestBatch[0]?.merchantName ||
    accountHint ||
    '收據消費'
  ).slice(0, 120);

  const catInfo = resolveCategoryForMerchant(
    finalMerchant,
    options.categories,
    merchantRules,
    options.learningMemory,
  );
  if (catInfo.categoryName === SYSTEM_UNCAT_NAME && matchedRule?.categoryHint) {
    const hintCat = options.categories.find((c) =>
      c.name.includes(matchedRule.categoryHint!) || matchedRule.categoryHint!.includes(c.name),
    );
    if (hintCat) {
      catInfo.categoryId = hintCat.id;
      catInfo.categoryName = hintCat.name;
    }
  }

  if (bestAmountCents <= 0) {
    warnings.push('本機離線 OCR 未能清晰辨識總額，請手動輸入並確認金額。');
  }
  if (merchantLowConfidence) {
    warnings.push('未能清晰辨識商戶名稱，請套用至表單後手動確認商戶。');
  }

  const lineSumMatches =
    lineItemCount >= 2 &&
    lineItemSumCents > 0 &&
    Math.abs(bestAmountCents - lineItemSumCents) / lineItemSumCents <= 0.05;
  let ocrScore = 40;
  if (topCandidate?.hasTotalKw) ocrScore += 25;
  if (matchedRule) {
    ocrScore += 15;
    if (lineSumMatches) ocrScore += 10;
  } else if (lineSumMatches) {
    ocrScore += 15;
  }
  if (!merchantLowConfidence) ocrScore += 10;
  if (Boolean(detectedDateIso)) ocrScore += 10;
  if (amountAutoRepaired || bestAmountCents <= 0) ocrScore -= 30;
  if (warnings.length > 0) ocrScore -= 15;
  if (!detectedDateIso) ocrScore = Math.min(ocrScore, 80);
  ocrScore = Math.max(0, Math.min(100, ocrScore));

  const confidence: ReceiptOcrDraftDto['confidence'] =
    bestAmountCents <= 0 || merchantLowConfidence
      ? 'low'
      : amountAutoRepaired || !candidates[0]?.hasTotalKw
        ? 'medium'
        : 'high';

  const isForeignCurrency = detectedCurrency !== 'HKD' && bestAmountCents > 0;
  const fxRate = isForeignCurrency ? currencyInfo.defaultRateToHkd : 1;
  const convertedHkdCents = isForeignCurrency
    ? convertForeignCentsToHkdCents(bestAmountCents, fxRate)
    : Math.max(0, bestAmountCents);

  const rawMerchantForStd = catInfo.canonicalMerchant || finalMerchant;
  const preferredCanonical =
    catInfo.canonicalMerchant || matchedRule?.canonicalMerchant?.trim() || null;
  const standardizedPrimary = standardizeMerchantAndBranch(rawMerchantForStd, preferredCanonical);
  let resolvedBranch = standardizedPrimary.branch;

  // 雙語收據（如「Sushiro Jordan JD Mall」+「壽司郎 佐敦薈店」）：優先取中文分店名，或於頂部行補回遺漏的分店名
  if (matchedRule?.canonicalMerchant && (!resolvedBranch || !/[\u4e00-\u9fff]/.test(resolvedBranch))) {
    for (const topLine of lines.slice(0, 12)) {
      if (isIgnoreLabelLine(topLine) || TOTAL_KEYWORD_RE.test(topLine)) continue;
      if (!matchesAnyLabel(topLine, matchedRule.brandKeywords)) continue;
      const alt = standardizeMerchantAndBranch(topLine, preferredCanonical);
      if (!alt.branch) continue;
      if (/[\u4e00-\u9fff]/.test(alt.branch) && !/(?:購物商場|商場|廣場|大廈|樓|號舖|號鋪|英皇道|電話)/.test(alt.branch)) {
        resolvedBranch = alt.branch;
        break;
      }
      if (!resolvedBranch && !/(?:street|road|rd\b|mall\b.*floor|tel|phone|2\d{3})/i.test(alt.branch)) {
        resolvedBranch = alt.branch;
      }
    }
  }

  const baseNote = isForeignCurrency
    ? `外幣離線辨識（${detectedCurrency} 參考匯率 ${fxRate} 換算港幣，請確認實收匯率）`
    : matchedRule
      ? `命中已學版式「${matchedRule.name}」（本機 0 Token 秒速辨識）`
      : '本機離線 OCR 讀單（免 API Key · 圖片未離開裝置）';

  return {
    receiptKey: options.receiptKey,
    receiptType:
      isForeignCurrency && catInfo.receiptType === 'general' ? 'travel' : catInfo.receiptType,
    merchantName: standardizedPrimary.merchantName || finalMerchant,
    occurredAt: detectedDateIso ?? bestBatch[0]?.occurredAt ?? fallbackIso,
    originalCurrency: detectedCurrency,
    originalAmountCents: Math.max(0, bestAmountCents),
    fxRate,
    amountCents: convertedHkdCents,
    suggestedExpenseAccountId: catInfo.categoryId,
    suggestedExpenseAccountName: catInfo.categoryName,
    suggestedSplits: [],
    accountHint,
    ocrEngine: 'local_ocr',
    ocrTier: matchedRule ? 'local_template' : 'local_generic',
    ocrScore,
    matchedTemplateRuleId: matchedRule?.id ?? null,
    matchedTemplateRuleName: matchedRule?.name ?? null,
    redactedOcrText,
    note: mergeBranchIntoNote(baseNote, resolvedBranch),
    confidence,
    warnings,
  };
}

let sharedTesseractWorkerPromise: Promise<any> | null = null;

async function getOrInitTesseractWorker(onProgress?: (msg: string) => void): Promise<any> {
  if (!sharedTesseractWorkerPromise) {
    sharedTesseractWorkerPromise = (async () => {
      onProgress?.('正在啟動本機中英文 OCR 引擎...');
      const [{ createWorker }, { default: workerUrl }, { default: coreUrl }] = await Promise.all([
        import('tesseract.js'),
        import('tesseract.js/dist/worker.min.js?url'),
        import('tesseract.js-core/tesseract-core-lstm.wasm.js?url'),
      ]);
      const baseHref = typeof window !== 'undefined' ? window.location.href : 'http://localhost/';
      const worker = await createWorker(['eng', 'chi_tra'], 1, {
        workerPath: new URL(workerUrl, baseHref).href,
        corePath: new URL(coreUrl, baseHref).href,
        workerBlobURL: false,
        logger: (m: { status?: string; progress?: number }) => {
          if (m?.status === 'recognizing text' && typeof m.progress === 'number') {
            onProgress?.(`本機離線識字中（${Math.round(m.progress * 100)}%）...`);
          } else if (m?.status?.includes('loading language')) {
            onProgress?.('首次載入繁體中文離線字庫（完成後永久本機快取）...');
          }
        },
      });
      return worker;
    })().catch((err) => {
      sharedTesseractWorkerPromise = null;
      throw err;
    });
  }
  return sharedTesseractWorkerPromise;
}

/**
 * 判斷 RGBA 像素緩衝區是否屬深色模式截圖（平均亮度 < 115）。
 */
export function isDarkModeRgbaPixels(data: Uint8ClampedArray): boolean {
  const pixelCount = Math.floor(data.length / 4);
  if (pixelCount === 0) return false;
  let totalLuma = 0;
  for (let i = 0; i < pixelCount; i += 1) {
    const idx = i * 4;
    totalLuma += 0.299 * data[idx]! + 0.587 * data[idx + 1]! + 0.114 * data[idx + 2]!;
  }
  return totalLuma / pixelCount < 115;
}

/**
 * 分區自適應 OCR 像素正規化（100% 純像素運算，相容 iOS Safari / Android WebView / 桌面瀏覽器）：
 * - 將截圖縱向切成橫帶，逐帶計算亮度中位數（medianLuma）。
 * - 針對深色或彩色餘額卡（如中銀紅卡、AlipayHK 紫卡、WeChat 綠卡、Mox 藍卡，medianLuma < 150），
 *   自動反轉為高對比白底黑字；淺色白底區域則保持白底並銳化灰階對比，保留 2px 小數點與中英細字。
 */
export function normalizeOcrCanvasRgbaInPlace(
  data: Uint8ClampedArray,
  width: number,
  height: number,
): { invertedBandCount: number; totalBandCount: number } {
  if (width <= 0 || height <= 0 || data.length < width * height * 4) {
    return { invertedBandCount: 0, totalBandCount: 0 };
  }

  const bandH = Math.max(16, Math.ceil(height / 16));
  const hist = new Uint32Array(256);
  let invertedBandCount = 0;
  let totalBandCount = 0;

  for (let yStart = 0; yStart < height; yStart += bandH) {
    const yEnd = Math.min(height, yStart + bandH);
    hist.fill(0);
    let bandPixels = 0;

    for (let y = yStart; y < yEnd; y += 1) {
      const rowOffset = y * width * 4;
      for (let x = 0; x < width; x += 1) {
        const idx = rowOffset + x * 4;
        const luma = Math.max(
          0,
          Math.min(255, Math.round(0.299 * data[idx]! + 0.587 * data[idx + 1]! + 0.114 * data[idx + 2]!)),
        );
        hist[luma] = hist[luma]! + 1;
        bandPixels += 1;
      }
    }

    if (bandPixels === 0) continue;
    totalBandCount += 1;

    const half = Math.floor(bandPixels / 2);
    let cumulative = 0;
    let medianLuma = 255;
    for (let bin = 0; bin < 256; bin += 1) {
      cumulative += hist[bin]!;
      if (cumulative > half) {
        medianLuma = bin;
        break;
      }
    }

    const shouldInvert = medianLuma < 150;
    if (shouldInvert) invertedBandCount += 1;

    for (let y = yStart; y < yEnd; y += 1) {
      const rowOffset = y * width * 4;
      for (let x = 0; x < width; x += 1) {
        const idx = rowOffset + x * 4;
        const gray = 0.299 * data[idx]! + 0.587 * data[idx + 1]! + 0.114 * data[idx + 2]!;
        const val = shouldInvert
          ? Math.max(0, Math.min(255, Math.round((255 - gray - 128) * 1.65 + 128)))
          : Math.max(0, Math.min(255, Math.round((gray - 128) * 1.38 + 128)));
        data[idx] = val;
        data[idx + 1] = val;
        data[idx + 2] = val;
      }
    }
  }

  return { invertedBandCount, totalBandCount };
}

/**
 * 對截圖與收據進行本機分區前處理（100% 相容 iOS Safari / Android WebView，不依賴 ctx.filter）：
 * - 自動偵測混合色銀行截圖（上彩色／深色餘額卡白字 ＋ 下白底黑字），逐帶反轉為清晰白底黑字
 * - 小尺寸截圖自動放大至清晰辨識解析度，大尺寸截圖適度縮放兼顧速度與 2px 小數點細節
 */
async function preprocessSmallReceiptForOcr(blob: Blob): Promise<Blob> {
  if (typeof document === 'undefined' || typeof createImageBitmap !== 'function') {
    return blob;
  }
  try {
    const bitmap = await createImageBitmap(blob);
    const { width, height } = bitmap;

    const minSide = Math.max(1, Math.min(width, height));
    const maxSide = Math.max(1, Math.max(width, height));
    const scale =
      minSide < 900
        ? Math.min(2.5, Math.min(1000 / minSide, 2200 / maxSide))
        : maxSide > 1800
          ? 1800 / maxSide
          : 1;
    const targetW = Math.max(1, Math.round(width * scale));
    const targetH = Math.max(1, Math.round(height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      bitmap.close?.();
      return blob;
    }
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, targetW, targetH);
    ctx.drawImage(bitmap, 0, 0, targetW, targetH);
    bitmap.close?.();

    const imgData = ctx.getImageData(0, 0, targetW, targetH);
    normalizeOcrCanvasRgbaInPlace(imgData.data, targetW, targetH);
    ctx.putImageData(imgData, 0, 0);

    const out = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), 'image/png'),
    );
    return out ?? blob;
  } catch {
    return blob;
  }
}

/**
 * 100% 本機圖片文字擷取：
 * 0) iOS 原生 App 優先呼叫 Apple Vision（VNRecognizeTextRequest，同原況文字精度，零傳網）
 * 1) 其次嘗試系統硬體加速 Shape Detection TextDetector
 * 2) 最後使用同源 WebAssembly Tesseract（分區深色反色前處理 + 繁中/英文）
 */
export async function extractImageTextLocally(
  blob: Blob,
  onProgress?: (msg: string) => void,
): Promise<string> {
  // 0) iOS 原生 App：Apple Vision 原況文字同級引擎（0.2 秒、自動偵測多國語言、零傳網）
  if (isNativeApp() && getNativePlatform() === 'ios') {
    onProgress?.('正在使用 iOS 原生 Apple Vision 高精度識字...');
    const visionText = await recognizeImageTextWithNativeVision(blob);
    if (visionText) {
      return collapseCjkOcrSpaces(visionText);
    }
  }

  // 0b) 網頁全平台（iPhone Safari / Android / 電腦）：PaddleOCR v4 ONNX 高精度引擎（帶 XY 座標、自動濾 Logo）
  if (!isNativeApp() || getNativePlatform() !== 'ios') {
    const onnxText = await recognizeImageTextWithOnnxPaddleOcr(blob, onProgress);
    if (onnxText) {
      return collapseCjkOcrSpaces(onnxText);
    }
  }

  // 1) 若瀏覽器／系統提供原生 Shape Detection TextDetector 且能讀出有效文字，可極速回傳
  if (typeof window !== 'undefined' && 'TextDetector' in window && typeof createImageBitmap === 'function') {
    try {
      const DetectorCtor = (window as any).TextDetector;
      const detector = new DetectorCtor();
      const bitmap = await createImageBitmap(blob);
      const blocks: Array<{ rawValue?: string; boundingBox?: { top?: number } }> =
        await detector.detect(bitmap);
      bitmap.close?.();
      if (Array.isArray(blocks) && blocks.length > 0) {
        const sorted = blocks
          .slice()
          .sort((a, b) => (a.boundingBox?.top ?? 0) - (b.boundingBox?.top ?? 0))
          .map((b) => (b.rawValue ?? '').trim())
          .filter(Boolean);
        const text = sorted.join('\n');
        // 若包含中文字或足夠行數，直接採用；部分桌面系統 TextDetector 只支援拉丁字母則交由 Tesseract 補足繁中
        if (/[\u4e00-\u9fff]/.test(text) || sorted.length >= 4) {
          return collapseCjkOcrSpaces(text);
        }
      }
    } catch {
      // fallback to Tesseract WASM
    }
  }

  // 2) 同源 WASM Tesseract（eng + chi_tra）：小尺寸截圖先做灰階對比放大以保留小數點
  const processedBlob = await preprocessSmallReceiptForOcr(blob);
  const worker = await getOrInitTesseractWorker(onProgress);
  const result = await worker.recognize(processedBlob);
  return collapseCjkOcrSpaces(String(result?.data?.text ?? '').trim());
}

export async function parseReceiptWithLocalOcr(
  receiptKey: string,
  onProgress?: (msg: string) => void,
): Promise<ReceiptOcrDraftDto> {
  const record = await getLocalReceipt(receiptKey);
  if (!record) {
    throw new Error('本機找不到這張收據圖片，請重新拍攝或上傳');
  }

  const vault = await loadVault();
  const categories = vault.accounts
    .filter((a) => a.kind === 'expense' && a.isActive)
    .map((a) => ({ id: a.id, name: a.name }));

  const text = await extractImageTextLocally(record.blob, onProgress);
  if (!text) {
    throw new Error('未能從圖片辨識出文字，請確保收據清晰或直接輸入金額');
  }

  return parseHkReceiptOrScreenshotOcrText(text, {
    receiptKey,
    categories,
    accounts: vault.accounts,
    merchantRules: vault.merchantRules,
    learningMemory: vault.learningMemory,
  });
}
