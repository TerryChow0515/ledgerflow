import {
  convertForeignCentsToHkdCents,
  getCurrencyInfo,
  normalizeMerchantName,
  parseHkdStringToCents,
  type ReceiptOcrDraftDto,
  type ReceiptOcrSplitItemDto,
} from '@ledgerflow/shared';
import { SYSTEM_UNCAT_ACCOUNT_NAME } from '../../db/seed-data.js';
import type { DbClient } from '../db/types.js';
import { fetchLiveRatesToHkd } from '../routes/fx.js';
import type { AiGatewayClient } from './ai-gateway.js';
import { uint8ArrayToBase64 } from './ai-gateway.js';
import { ApiError } from './ledger.js';
import { matchMerchantRule } from './matcher.js';
import type { ReceiptStore } from './storage.js';

interface ExpenseAccountRow {
  id: string;
  name: string;
  icon: string;
}

interface RawOcrLineItem {
  name?: unknown;
  amount?: unknown;
  amountCents?: unknown;
  category?: unknown;
  note?: unknown;
}

interface RawOcrAiResponse {
  receiptType?: unknown;
  merchantName?: unknown;
  occurredAt?: unknown;
  currency?: unknown;
  totalAmount?: unknown;
  totalAmountCents?: unknown;
  suggestedCategory?: unknown;
  lineItems?: unknown;
  note?: unknown;
  confidence?: unknown;
  warnings?: unknown;
}

/**
 * 在呼叫 parseHkdStringToCents 前徹底清洗各國貨幣符號與代碼（THB, SGD, TWD, NT$, S$, £, €, ₩, ฿ 等）。
 */
export function sanitizeForeignCurrencyAmountString(raw: string | number): string {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) {
      throw new Error('無效的數值金額');
    }
    return raw.toFixed(2);
  }
  let text = raw.normalize('NFKC').replace(/[\u200B-\u200D\uFEFF\u00A0\u3000\s,]+/g, '');
  let sign = '';
  if (text.startsWith('-') || text.startsWith('+')) {
    sign = text[0]!;
    text = text.slice(1);
  }
  const currencyTokenRe =
    /(?:HKD|HK\$|HK|CNY|CN¥|RMB|USD|US\$|JPY|JP¥|TWD|NT\$|SGD|S\$|THB|GBP|EUR|KRW|MYR|AUD|A\$|CAD|C\$|RM|£|€|₩|฿|¥|￥|\$|元|蚊|圓|港幣|港元|日圓|円|韓元|원|泰銖|銖|新台幣|台幣|新加坡元|新幣|英鎊|歐元|人民幣)/gi;
  text = text.replace(currencyTokenRe, '');
  if (!sign && (text.startsWith('-') || text.startsWith('+'))) {
    sign = text[0]!;
    text = text.slice(1);
  }
  return `${sign}${text}`;
}

export function parseSanitizedAmountToCents(rawAmount: unknown, rawCents?: unknown): number | null {
  if (typeof rawCents === 'number' && Number.isInteger(rawCents) && rawCents > 0) {
    return rawCents;
  }
  if (typeof rawAmount === 'number' || typeof rawAmount === 'string') {
    try {
      const cleaned = sanitizeForeignCurrencyAmountString(rawAmount);
      if (!cleaned) return null;
      const cents = parseHkdStringToCents(cleaned);
      return cents > 0 ? cents : null;
    } catch {
      return null;
    }
  }
  return null;
}

function normalizeOccurredAtIso(rawOccurredAt: unknown): string {
  if (typeof rawOccurredAt === 'string') {
    const trimmed = rawOccurredAt.trim();
    if (trimmed) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
        const d = new Date(`${trimmed}T12:00:00+08:00`);
        if (!Number.isNaN(d.getTime())) {
          return d.toISOString();
        }
      }
      const parsed = new Date(trimmed);
      if (!Number.isNaN(parsed.getTime())) {
        const year = parsed.getUTCFullYear();
        if (year >= 2000 && year <= 2100) {
          return parsed.toISOString();
        }
      }
    }
  }
  return new Date().toISOString();
}

function matchExpenseAccount(
  accounts: ExpenseAccountRow[],
  candidateName: unknown,
  fallbackAccount: ExpenseAccountRow,
): ExpenseAccountRow {
  if (typeof candidateName !== 'string' || !candidateName.trim()) {
    return fallbackAccount;
  }
  const needle = candidateName.trim().toLowerCase();
  const needleNorm = normalizeMerchantName(candidateName);

  const exact = accounts.find((a) => a.name.trim().toLowerCase() === needle);
  if (exact) return exact;

  const byId = accounts.find((a) => a.id === candidateName.trim());
  if (byId) return byId;

  const partial = accounts.find((a) => {
    const nameLower = a.name.trim().toLowerCase();
    const nameNorm = normalizeMerchantName(a.name);
    return (
      nameLower.includes(needle) ||
      needle.includes(nameLower) ||
      (needleNorm.length > 0 && (nameNorm.includes(needleNorm) || needleNorm.includes(nameNorm)))
    );
  });
  return partial ?? fallbackAccount;
}

function normalizeReceiptType(raw: unknown): ReceiptOcrDraftDto['receiptType'] {
  if (raw === 'restaurant' || raw === 'supermarket' || raw === 'travel' || raw === 'general') {
    return raw;
  }
  return 'general';
}

function normalizeConfidence(raw: unknown): ReceiptOcrDraftDto['confidence'] {
  if (raw === 'high' || raw === 'medium' || raw === 'low') {
    return raw;
  }
  return 'medium';
}

function normalizeCurrencyCode(raw: unknown): string {
  if (typeof raw === 'string') {
    const upper = raw.trim().toUpperCase();
    if (/^[A-Z]{3}$/.test(upper)) {
      return upper;
    }
  }
  return 'HKD';
}

/**
 * R1 AI 收據讀單服務（嚴格唯讀預覽，絕不直接寫入 journal_entries）。
 * 支援香港茶餐廳/酒樓（含加一服務費）、超市拆帳明細（百佳/惠康/DONKI/萬寧/屈臣氏）與外幣旅遊收據。
 */
export async function parseReceiptWithAi(
  db: DbClient,
  store: ReceiptStore,
  aiClient: AiGatewayClient,
  receiptKey: string,
): Promise<ReceiptOcrDraftDto> {
  const obj = await store.get(receiptKey);
  if (!obj) {
    throw new ApiError(404, '找不到收據圖片，請重新上傳後再試');
  }

  // 先完成 DB 讀取，切勿在等待 AI Gateway HTTP 回應期間佔用 SQL Transaction
  const expenseRes = await db.query<ExpenseAccountRow>(
    `SELECT id, name, icon
     FROM accounts
     WHERE kind = 'expense' AND is_active = TRUE
     ORDER BY sort_order ASC, created_at ASC`,
  );
  const expenseAccounts = expenseRes.rows;
  if (expenseAccounts.length === 0) {
    throw new ApiError(500, '系統缺少支出分類帳戶，請先建立支出分類');
  }

  const uncatAccount =
    expenseAccounts.find((a) => a.name === SYSTEM_UNCAT_ACCOUNT_NAME) ?? expenseAccounts[0]!;

  const categoryListText = expenseAccounts.map((a) => a.name).join('、');
  const mime = obj.contentType?.startsWith('image/') ? obj.contentType : 'image/jpeg';
  const dataUrl = `data:${mime};base64,${uint8ArrayToBase64(obj.bytes)}`;

  const systemPrompt = [
    '你是香港個人記帳應用「智帳通 (LedgerFlow)」的收據 OCR 分析助手，請以繁體中文（香港用語）分析收據圖片並嚴格只回傳 JSON 物件（不要任何額外文字）。',
    `使用者現有的支出分類清單：${categoryListText}`,
    '請根據收據類型遵守以下規則：',
    '1. 香港餐廳/茶餐廳/酒樓/咖啡店 (receiptType="restaurant")：辨識商戶名稱與最終實付總額（必須包含 10% 加一服務費並扣除折扣）。除非明確有跨分類項目，否則 lineItems 可為 []。',
    '2. 香港超市/藥妝/百貨 (receiptType="supermarket"，如百佳、惠康、DONKI、HKTVmall、759、AEON、萬寧、屈臣氏)：盡可能辨識每個商品明細放入 lineItems，並為每項對應最適合的支出分類名稱。',
    '3. 外幣旅遊收據 (receiptType="travel"，如 JPY、TWD、CNY、USD、GBP、EUR、KRW、THB、SGD)：currency 填寫 3 位大寫外幣代碼，totalAmount 填寫收據原幣總額純數字字串（切勿自行換算港幣），lineItems 可為 []。',
    '4. 其他一般單據 (receiptType="general")。',
    '回傳 JSON 格式必須如下：',
    '{',
    '  "receiptType": "restaurant | supermarket | travel | general",',
    '  "merchantName": "商戶名稱",',
    '  "occurredAt": "收據日期時間 ISO-8601 (+08:00)，若無法辨識則回傳 null",',
    '  "currency": "HKD | JPY | TWD | CNY | USD | GBP | EUR | KRW | THB | SGD",',
    '  "totalAmount": "總金額數字字串（如 128.50 或 3200）",',
    '  "suggestedCategory": "必須從上述支出分類清單中選擇最貼近的一項",',
    '  "lineItems": [{ "name": "商品名稱", "amount": "小計金額字串", "category": "支出分類名稱", "note": null }],',
    '  "note": "簡短繁體中文摘要或 null",',
    '  "confidence": "high | medium | low",',
    '  "warnings": ["如有模糊、手寫塗改或疑慮請以繁體中文提示"]',
    '}',
  ].join('\n');

  const raw = await aiClient.completeJson<RawOcrAiResponse>({
    messages: [
      { role: 'system', content: systemPrompt },
      {
        role: 'user',
        content: [
          { type: 'text', text: '請辨識這張收據圖片，並嚴格回傳 JSON 格式記帳草稿。' },
          { type: 'image_url', image_url: { url: dataUrl } },
        ],
      },
    ],
    temperature: 0.1,
    maxTokens: 2048,
  });

  const receiptType = normalizeReceiptType(raw.receiptType);
  const merchantName =
    typeof raw.merchantName === 'string' && raw.merchantName.trim()
      ? raw.merchantName.trim().slice(0, 120)
      : '未知商戶';
  const occurredAt = normalizeOccurredAtIso(raw.occurredAt);
  const originalCurrency = normalizeCurrencyCode(raw.currency);

  const originalAmountCents = parseSanitizedAmountToCents(raw.totalAmount, raw.totalAmountCents);
  if (originalAmountCents === null || originalAmountCents <= 0) {
    throw new ApiError(422, '無法從收據辨識有效消費總額，請手動輸入金額');
  }

  const warnings: string[] = Array.isArray(raw.warnings)
    ? raw.warnings
        .filter((w): w is string => typeof w === 'string' && w.trim().length > 0)
        .map((w) => w.trim())
    : [];

  let fxRate = 1;
  let amountCents = originalAmountCents;

  if (originalCurrency !== 'HKD') {
    const liveRates = await fetchLiveRatesToHkd();
    const rate = liveRates.ratesToHkd[originalCurrency];
    if (typeof rate === 'number' && Number.isFinite(rate) && rate > 0) {
      fxRate = rate;
    } else {
      const info = getCurrencyInfo(originalCurrency);
      fxRate = info.defaultRateToHkd;
      if (!liveRates.ratesToHkd[originalCurrency] && info.defaultRateToHkd === 1) {
        warnings.push(`系統暫無 ${originalCurrency} 即時匯率，請手動確認折算港幣金額`);
      }
    }
    try {
      amountCents = convertForeignCentsToHkdCents(originalAmountCents, fxRate);
    } catch {
      throw new ApiError(422, '外幣金額過小，換算港幣後不足 1 仙');
    }
  }

  // 優先套用用戶現有的商戶自動分類規則，否則使用 AI 推薦分類
  const matchedRule = await matchMerchantRule(db, merchantName);
  const ruleAccount = matchedRule
    ? expenseAccounts.find((a) => a.id === matchedRule.expenseAccountId)
    : undefined;
  const aiSuggestedAccount = matchExpenseAccount(expenseAccounts, raw.suggestedCategory, uncatAccount);
  const primaryExpenseAccount = ruleAccount ?? aiSuggestedAccount;

  let note: string | null =
    typeof raw.note === 'string' && raw.note.trim() ? raw.note.trim().slice(0, 240) : null;

  // 處理港幣超市／混合收據拆帳明細（確保 SUM(splits) === amountCents 且每項 > 0）
  let suggestedSplits: ReceiptOcrSplitItemDto[] = [];

  if (originalCurrency === 'HKD' && Array.isArray(raw.lineItems) && raw.lineItems.length >= 2) {
    const parsedItems: ReceiptOcrSplitItemDto[] = [];
    for (const item of raw.lineItems as RawOcrLineItem[]) {
      if (!item || typeof item !== 'object') continue;
      const itemCents = parseSanitizedAmountToCents(item.amount, item.amountCents);
      if (itemCents === null || itemCents <= 0) continue;

      const itemName =
        typeof item.name === 'string' && item.name.trim()
          ? item.name.trim().slice(0, 80)
          : '消費項目';
      const itemNoteRaw =
        typeof item.note === 'string' && item.note.trim() ? item.note.trim() : null;
      const catAcc = matchExpenseAccount(expenseAccounts, item.category, primaryExpenseAccount);

      parsedItems.push({
        name: itemName,
        amountCents: itemCents,
        expenseAccountId: catAcc.id,
        expenseAccountName: catAcc.name,
        note: itemNoteRaw ? `${itemName} (${itemNoteRaw})`.slice(0, 120) : itemName.slice(0, 120),
      });
    }

    // 若超過 20 項（manualTransactionSchema.splits 上限），依分類合併加總
    let workingItems = parsedItems;
    if (workingItems.length > 20) {
      const grouped = new Map<string, ReceiptOcrSplitItemDto>();
      for (const it of workingItems) {
        const existing = grouped.get(it.expenseAccountId);
        if (existing) {
          existing.amountCents += it.amountCents;
          const combined = existing.note ? `${existing.note}、${it.name}` : it.name;
          existing.note = combined.slice(0, 120);
        } else {
          grouped.set(it.expenseAccountId, { ...it });
        }
      }
      workingItems = Array.from(grouped.values());
    }

    if (workingItems.length >= 2) {
      const itemsSum = workingItems.reduce((sum, it) => sum + it.amountCents, 0);
      const diff = amountCents - itemsSum;
      const tolerance = Math.max(500, Math.floor(amountCents * 0.2));

      if (diff === 0) {
        suggestedSplits = workingItems;
      } else if (Math.abs(diff) <= tolerance) {
        // 找出最大金額項目進行尾差對齊（確保所有項目皆為嚴格正整數）
        let largestIdx = 0;
        for (let i = 1; i < workingItems.length; i++) {
          if (workingItems[i]!.amountCents > workingItems[largestIdx]!.amountCents) {
            largestIdx = i;
          }
        }
        const largest = workingItems[largestIdx]!;
        if (diff > 0 || largest.amountCents > Math.abs(diff)) {
          largest.amountCents += diff;
          suggestedSplits = workingItems;
          warnings.push('收據明細小計與總額存在些微服務費／折扣／四捨五入差額，已自動調整並對齊總金額');
        } else {
          warnings.push('收據明細折扣差額無法自動拆帳對齊，已保留總金額並將明細整理於備註');
          const summaryText = workingItems
            .map((it) => `${it.name} HK$${(it.amountCents / 100).toFixed(2)}`)
            .join('、');
          note = (note ? `${note}｜${summaryText}` : summaryText).slice(0, 240);
        }
      } else {
        warnings.push('收據明細加總與總金額差異較大，已保留總金額並將明細整理於備註');
        const summaryText = workingItems
          .map((it) => `${it.name} HK$${(it.amountCents / 100).toFixed(2)}`)
          .join('、');
        note = (note ? `${note}｜${summaryText}` : summaryText).slice(0, 240);
      }
    }
  }

  return {
    receiptKey,
    receiptType,
    merchantName,
    occurredAt,
    originalCurrency,
    originalAmountCents,
    fxRate,
    amountCents,
    suggestedExpenseAccountId: primaryExpenseAccount.id,
    suggestedExpenseAccountName: primaryExpenseAccount.name,
    suggestedSplits,
    note,
    confidence: normalizeConfidence(raw.confidence),
    warnings,
  };
}
