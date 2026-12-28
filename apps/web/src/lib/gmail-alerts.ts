import {
  cleanBankMerchantPrefix,
  getHkDateKey,
  normalizeMerchantName,
  parseHkdStringToCents,
  type AccountDto,
  type JournalEntryDto,
  type LocalLearningMemoryDto,
  type MerchantRuleDto,
} from '@ledgerflow/shared';
import {
  clearGmailSessionToken,
  requestGmailReadonlyAccessToken,
} from './google-drive';
import { lookupLearningSuggestion } from './learning-memory';
import { loadVault } from './local-engine/vault-store';
import {
  detectBankHint,
  detectGenericFpsTransfer,
  matchAccountForBankHint,
} from './pdf-statement';

export interface ParsedGmailAlertRow {
  id: string;
  emailId: string;
  subject: string;
  from: string;
  dateKey: string;
  occurredAt: string;
  merchantName: string;
  amountCents: number;
  txKind: 'expense' | 'income' | 'refund';
  bankHint: string | null;
  suggestedAccountId: string | null;
  expenseAccountId: string | null;
  expenseAccountName: string | null;
  revenueAccountId?: string | null;
  learningMatched?: boolean;
  isDuplicate: boolean;
  isPaymentNotice: boolean;
  isGenericFpsTransfer: boolean;
  selected: boolean;
}

const PAYMENT_NOTICE_RE =
  /payment\s*[-–]?\s*thank\s+you|autopay\s+payment|pps\s+payment|fps\s+payment\s+received|繳付卡數|自動轉帳還款|多謝付款|信用卡還款/i;

const REFUND_RE = /\brefund\b|\bcr\b|\bcredit\s+back\b|退款|退回|回贈入帳/i;
const INCOME_RE = /\bsalary\b|\bpayroll\b|出糧|薪金|存入成功|已收款|received\s+from|已轉入/i;

const HK_CATEGORY_KEYWORDS: Array<{ re: RegExp; tokens: string[] }> = [
  {
    re: /tamjai|譚仔|mcdonald|麥當勞|starbucks|星巴克|fairwood|大快活|cafe\s*de\s*coral|大家樂|deliveroo|foodpanda|keeta|sushi|sushiro|壽司郎|genki|元気|元氣|tsui\s*wah|翠華|燒鵝|茶餐廳|冰室|restaurant|cafe|bakery|kfc|pizza/i,
    tokens: ['餐飲', '飲食', '食'],
  },
  {
    re: /mtr|港鐵|kmb|九巴|citybus|城巴|uber|taxi|的士|octopus|八達通|cathay\s*pacific|國泰|parking|停車場/i,
    tokens: ['交通', '出行'],
  },
  {
    re: /clinic|診所|hospital|醫院|dental|牙醫|pharmacy|藥房|medical|醫療|mannings|萬寧|matsumoto\s*kiyoshi|松本清/i,
    tokens: ['醫療', '保健'],
  },
  {
    re: /parknshop|百佳|wellcome|惠康|7-eleven|7-11|circle\s*k|watsons|屈臣氏|donki|don\s*don\s*donki|aeon|yata|一田|hktvmall|uniqlo|muji|ikea/i,
    tokens: ['日常', '雜費', '超市', '購物'],
  },
  {
    re: /netflix|spotify|disney\+|youtube\s*premium|icloud|apple\.com\/bill|chatgpt|openai|claude/i,
    tokens: ['固定', '訂閱', '娛樂'],
  },
  {
    re: /youtube|steam|cinema|戲院/i,
    tokens: ['娛樂', '消遣'],
  },
  {
    re: /clp|中電|hkelectric|港燈|towngas|煤氣|hkbn|香港寬頻|netvigator|csl|smartone|3hk|cmhk|insurance|保險/i,
    tokens: ['固定', '水電', '帳單', '訂閱'],
  },
];

function guessExpenseAccount(
  merchantName: string,
  merchantRules: MerchantRuleDto[],
  accounts: AccountDto[],
  txKind: 'expense' | 'income' | 'refund',
  learningMemory?: LocalLearningMemoryDto | null,
): {
  id: string | null;
  name: string | null;
  canonicalMerchantName: string | null;
  preferredAccountId: string | null;
  learningMatched: boolean;
} {
  const activeExp = accounts.filter((a) => a.kind === 'expense' && a.isActive);
  const validIds = new Set(
    accounts.filter((a) => a.isActive).map((a) => a.id),
  );
  if (activeExp.length === 0) {
    return {
      id: null,
      name: null,
      canonicalMerchantName: null,
      preferredAccountId: null,
      learningMatched: false,
    };
  }

  const norm = normalizeMerchantName(merchantName);
  const byRule = merchantRules
    .filter((r) => r.isActive)
    .slice()
    .sort((a, b) => a.priority - b.priority)
    .find((r) => {
      const k = normalizeMerchantName(r.keyword);
      return k.length > 0 && (norm.includes(k) || k.includes(norm));
    });
  if (byRule) {
    const acc = activeExp.find((a) => a.id === byRule.expenseAccountId);
    if (acc) {
      return {
        id: acc.id,
        name: acc.name,
        canonicalMerchantName: null,
        preferredAccountId: null,
        learningMatched: false,
      };
    }
  }

  if (learningMemory) {
    const learned = lookupLearningSuggestion(learningMemory, merchantName, txKind, validIds);
    if (learned) {
      const acc = learned.expenseAccountId
        ? activeExp.find((a) => a.id === learned.expenseAccountId)
        : undefined;
      if (acc || learned.canonicalMerchantName || learned.preferredAccountId) {
        return {
          id: acc?.id ?? null,
          name: acc?.name ?? null,
          canonicalMerchantName: learned.canonicalMerchantName,
          preferredAccountId: learned.preferredAccountId,
          learningMatched: true,
        };
      }
    }
  }

  for (const hint of HK_CATEGORY_KEYWORDS) {
    if (!hint.re.test(merchantName)) continue;
    for (const tok of hint.tokens) {
      const acc = activeExp.find((a) => a.name.toLowerCase().includes(tok));
      if (acc) {
        return {
          id: acc.id,
          name: acc.name,
          canonicalMerchantName: null,
          preferredAccountId: null,
          learningMatched: false,
        };
      }
    }
  }

  const fallback = activeExp.find((a) => a.name === '待分類') ?? activeExp[0] ?? null;
  return {
    id: fallback?.id ?? null,
    name: fallback?.name ?? null,
    canonicalMerchantName: null,
    preferredAccountId: null,
    learningMatched: false,
  };
}

function decodeBase64UrlToUtf8(b64url: string): string {
  const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
  const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4));
  const binary = atob(b64 + pad);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
}

function stripHtmlTags(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|tr|li|td)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

interface GmailMessagePart {
  mimeType?: string;
  body?: { data?: string };
  parts?: GmailMessagePart[];
}

function extractBodyTextFromPayload(payload?: GmailMessagePart): string {
  if (!payload) return '';
  if (payload.mimeType === 'text/plain' && payload.body?.data) {
    return decodeBase64UrlToUtf8(payload.body.data);
  }
  if (Array.isArray(payload.parts)) {
    for (const part of payload.parts) {
      if (part.mimeType === 'text/plain' && part.body?.data) {
        return decodeBase64UrlToUtf8(part.body.data);
      }
    }
    for (const part of payload.parts) {
      const nested = extractBodyTextFromPayload(part);
      if (nested) return nested;
    }
  }
  if (payload.mimeType === 'text/html' && payload.body?.data) {
    return stripHtmlTags(decodeBase64UrlToUtf8(payload.body.data));
  }
  return '';
}

const BALANCE_DISTRACTOR_RE =
  /(?:available\s+(?:credit|balance)|remaining\s+balance|credit\s+limit|可用信用額|可用餘額|錢包餘額|戶口餘額|結餘)\s*[:：為]?\s*(?:HKD|HK\$|港元|港幣|\$)?\s*$/i;

function parseAmountCandidate(rawNum: string, crToken?: string): { cents: number; isCr: boolean } | null {
  const cleaned = rawNum.replace(/,/g, '').replace(/^[+-]\s*/, '').trim();
  if (!cleaned) return null;
  try {
    const cents = parseHkdStringToCents(cleaned);
    if (!Number.isSafeInteger(cents) || cents <= 0 || cents > 500_000_000) return null;
    return { cents, isCr: Boolean(crToken) };
  } catch {
    return null;
  }
}

function extractHkdAmountCents(text: string): { cents: number; isCr: boolean } | null {
  // 1. 優先匹配帶明確交易金額標籤之欄位（避開「可用餘額 / Available Balance」）
  const labeledRe =
    /(?:交易金額|消費金額|付款金額|簽帳金額|簽賬金額|入帳金額|結算金額|Transaction\s*Amount|Payment\s*Amount|Purchase\s*Amount|Amount)\s*[:：]?\s*(?:[-+]\s*)?(?:(?:HKD|HK\$|港元|港幣|\$)\s*)?([0-9]{1,3}(?:,[0-9]{3})*(?:\.[0-9]{1,2})?|[0-9]+(?:\.[0-9]{1,2})?)\s*(?:HKD|港元|港幣)?\s*(CR)?/gi;

  for (const m of text.matchAll(labeledRe)) {
    const idx = m.index ?? 0;
    const prefix = text.slice(Math.max(0, idx - 32), idx);
    if (BALANCE_DISTRACTOR_RE.test(prefix)) continue;
    const parsed = parseAmountCandidate(m[1]!, m[2]);
    if (parsed) return parsed;
  }

  // 2. 前置幣種（HKD / HK$ / 港元 / 港幣）及可選負號，跳過餘額干擾項
  const prefixCurrencyRe =
    /(?:-?\s*(?:HKD|HK\$|港元|港幣)|(?:HKD|HK\$|港元|港幣)\s*-?)\s*([0-9]{1,3}(?:,[0-9]{3})*(?:\.[0-9]{1,2})?|[0-9]+(?:\.[0-9]{1,2})?)\s*(CR)?/gi;

  for (const m of text.matchAll(prefixCurrencyRe)) {
    const idx = m.index ?? 0;
    const prefix = text.slice(Math.max(0, idx - 36), idx);
    if (BALANCE_DISTRACTOR_RE.test(prefix)) continue;
    const parsed = parseAmountCandidate(m[1]!, m[2]);
    if (parsed) return parsed;
  }

  // 3. 後置幣種（如 128.00 港元、$128.00 HKD）
  const suffixCurrencyRe =
    /\$?\s*([0-9]{1,3}(?:,[0-9]{3})*(?:\.[0-9]{1,2})?|[0-9]+(?:\.[0-9]{1,2})?)\s*(?:HKD|港元|港幣)\s*(CR)?/gi;

  for (const m of text.matchAll(suffixCurrencyRe)) {
    const idx = m.index ?? 0;
    const prefix = text.slice(Math.max(0, idx - 36), idx);
    if (BALANCE_DISTRACTOR_RE.test(prefix)) continue;
    const parsed = parseAmountCandidate(m[1]!, m[2]);
    if (parsed) return parsed;
  }

  return null;
}

function cleanExtractedEmailMerchant(raw: string): string {
  return cleanBankMerchantPrefix(
    raw
      .replace(/\s+(?:HKG|HKD|HONG\s*KONG)$/i, '')
      .replace(/[。，,;；]+$/, '')
      .trim(),
  );
}

function extractMerchantFromAlertText(subject: string, bodyText: string): string {
  const combined = `${subject}\n${bodyText}`;
  const patterns: RegExp[] = [
    /(?:商戶名稱|商戶|收款人|收款商戶|Merchant(?:\s*Name)?|Payee|Recipient|Description|Details|To)\s*[:：]\s*([^\n\r]{2,100})/i,
    /已向\s*([^\n\r，。,；;]{2,60}?)\s*(?:付款|轉帳|轉賬|支付)/,
    /(?:於|在|向)\s*([^\n\r，。,；;]{2,60}?)\s*(?:消費|付款|簽帳|簽賬|交易|支付)/,
    /(?:received\s+from|paid\s+to)\s+([^\n\r,.]{2,60}?)(?:\s+(?:for|on|via|using|HKD|HK\$)\b|[.,\n\r]|$)/i,
    /\bat\s+(#*\s*[\p{L}\p{N}][^\n\r,。；;]{1,60}?)(?:\s+on\s|\s+for\s|\s+using\s|[.,\n\r]|$)/iu,
  ];
  for (const re of patterns) {
    const m = re.exec(combined);
    if (m && m[1]) {
      const cleaned = cleanExtractedEmailMerchant(m[1]);
      if (cleaned.length >= 2) return cleaned.slice(0, 120);
    }
  }
  const fallback = cleanBankMerchantPrefix(subject).slice(0, 80);
  return fallback || '銀行電郵通知交易';
}

function toHkIsoFromEpochMs(ms: number): { dateKey: string; occurredAt: string } {
  const hkMs = ms + 8 * 60 * 60 * 1000;
  const d = new Date(hkMs);
  const y = d.getUTCFullYear();
  const mo = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  const h = String(d.getUTCHours()).padStart(2, '0');
  const mi = String(d.getUTCMinutes()).padStart(2, '0');
  const s = String(d.getUTCSeconds()).padStart(2, '0');
  const dateKey = `${y}-${mo}-${day}`;
  return { dateKey, occurredAt: `${dateKey}T${h}:${mi}:${s}+08:00` };
}

/**
 * 純本機解析單封香港銀行／信用卡／AlipayHK／PayMe／WeChat Pay HK 交易通知電郵
 */
export function parseBankAlertEmail(
  email: {
    id: string;
    subject: string;
    from: string;
    bodyText: string;
    internalDateMs: number;
  },
  options?: {
    existingEntries?: JournalEntryDto[];
    merchantRules?: MerchantRuleDto[];
    accounts?: AccountDto[];
    learningMemory?: LocalLearningMemoryDto | null;
  },
): ParsedGmailAlertRow | null {
  const combined = `${email.subject}\n${email.bodyText}`;
  const amt = extractHkdAmountCents(combined);
  if (!amt) return null;

  let merchantName = extractMerchantFromAlertText(email.subject, email.bodyText);
  const { dateKey, occurredAt } = toHkIsoFromEpochMs(email.internalDateMs);

  const isPaymentNotice = PAYMENT_NOTICE_RE.test(combined);
  const txKind: 'expense' | 'income' | 'refund' =
    amt.isCr || (!isPaymentNotice && REFUND_RE.test(combined))
      ? 'refund'
      : !isPaymentNotice && INCOME_RE.test(combined)
        ? 'income'
        : 'expense';

  const accounts = options?.accounts ?? [];
  const paymentAccounts = accounts.filter(
    (a) => (a.kind === 'asset' || a.kind === 'liability') && a.isActive,
  );
  const learningMemory = options?.learningMemory ?? null;
  const bankHint = detectBankHint(`${email.from}\n${email.subject}\n${email.bodyText.slice(0, 400)}`);

  const cat =
    txKind === 'expense' || txKind === 'refund'
      ? guessExpenseAccount(
          merchantName,
          options?.merchantRules ?? [],
          accounts,
          txKind,
          learningMemory,
        )
      : {
          id: null,
          name: null,
          canonicalMerchantName: null,
          preferredAccountId: null,
          learningMatched: false,
        };

  if (cat.canonicalMerchantName) {
    merchantName = cat.canonicalMerchantName.slice(0, 120);
  }

  const learnedPayAcc =
    cat.preferredAccountId && paymentAccounts.some((a) => a.id === cat.preferredAccountId)
      ? cat.preferredAccountId
      : null;
  const suggestedAccountId =
    learnedPayAcc ?? (matchAccountForBankHint(bankHint, paymentAccounts, learningMemory) || null);

  const existingEntries = options?.existingEntries ?? [];
  const normMerchant = normalizeMerchantName(merchantName);
  const isDuplicate = existingEntries.some((e) => {
    const dk = getHkDateKey(e.occurredAt);
    if (dk !== dateKey || e.amountCents !== amt.cents) return false;
    return e.txKind === 'expense' || normalizeMerchantName(e.merchantName) === normMerchant;
  });

  const isGenericFpsTransfer =
    !isPaymentNotice && txKind === 'expense' && detectGenericFpsTransfer(merchantName);

  return {
    id: `gmail_${email.id}`,
    emailId: email.id,
    subject: email.subject,
    from: email.from,
    dateKey,
    occurredAt,
    merchantName,
    amountCents: amt.cents,
    txKind,
    bankHint,
    suggestedAccountId,
    expenseAccountId: cat.id,
    expenseAccountName: cat.name,
    learningMatched: cat.learningMatched,
    isDuplicate,
    isPaymentNotice,
    isGenericFpsTransfer,
    selected: !isDuplicate && !isPaymentNotice,
  };
}

/**
 * 以 Google 唯讀權限直接從瀏覽器搜尋最近 N 日香港銀行／AlipayHK 交易通知電郵並本機解析
 */
export async function scanGmailBankAlerts(options?: {
  days?: 7 | 14 | 30;
}): Promise<{ rows: ParsedGmailAlertRow[]; scannedEmails: number }> {
  const days = options?.days ?? 14;
  const token = await requestGmailReadonlyAccessToken();

  const query = `newer_than:${days}d (HKD OR "HK$" OR 港元 OR 港幣) (交易 OR 簽帳 OR 簽賬 OR 付款 OR 消費 OR transaction OR payment OR purchase OR AlipayHK OR PayMe OR FPS OR 轉數快 OR BOCHK OR HSBC OR Mox OR Citi OR DBS OR "Hang Seng" OR "Standard Chartered")`;
  const listUrl = `https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=35&q=${encodeURIComponent(query)}`;

  const listRes = await fetch(listUrl, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (listRes.status === 401) {
    clearGmailSessionToken();
    throw new Error('Gmail 授權已過期，請再按一次重新授權');
  }
  if (listRes.status === 403) {
    throw new Error(
      'Gmail API 權限被拒（HTTP 403）。請先到 Google Cloud Console →「API 和服務 → 程式庫」啟用「Gmail API」，再重試。',
    );
  }
  if (!listRes.ok) {
    throw new Error(`無法讀取 Gmail 訊息清單（HTTP ${listRes.status}）`);
  }

  const listJson = (await listRes.json()) as { messages?: Array<{ id: string }> };
  const msgIds = (listJson.messages ?? []).map((m) => m.id).slice(0, 35);
  if (msgIds.length === 0) {
    return { rows: [], scannedEmails: 0 };
  }

  const vault = await loadVault();
  const parsedRows: ParsedGmailAlertRow[] = [];

  for (const msgId of msgIds) {
    try {
      const msgRes = await fetch(
        `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(msgId)}?format=full`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      if (!msgRes.ok) continue;
      const msg = (await msgRes.json()) as {
        id: string;
        internalDate?: string;
        snippet?: string;
        payload?: GmailMessagePart & { headers?: Array<{ name: string; value: string }> };
      };
      const headers = msg.payload?.headers ?? [];
      const subject = headers.find((h) => h.name.toLowerCase() === 'subject')?.value ?? '';
      const from = headers.find((h) => h.name.toLowerCase() === 'from')?.value ?? '';
      const bodyText = extractBodyTextFromPayload(msg.payload) || msg.snippet || '';
      const internalDateMs = Number(msg.internalDate) || Date.now();

      const row = parseBankAlertEmail(
        { id: msg.id, subject, from, bodyText, internalDateMs },
        {
          existingEntries: vault.entries,
          merchantRules: vault.merchantRules,
          accounts: vault.accounts,
          learningMemory: vault.learningMemory,
        },
      );
      if (row) parsedRows.push(row);
    } catch {
      // 單封電郵解析失敗不中斷整體掃描
    }
  }

  return { rows: parsedRows, scannedEmails: msgIds.length };
}
