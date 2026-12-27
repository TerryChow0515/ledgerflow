import {
  cleanBankMerchantPrefix,
  convertForeignCentsToHkdCents,
  DEFAULT_FX_RATES_TO_HKD,
  getHkDateKey,
  normalizeMerchantName,
  parseHkdStringToCents,
  type AccountDto,
} from '@ledgerflow/shared';
import type { ParsedGmailAlertRow } from './gmail-alerts';
import { isOtpOrNonTransactionSms } from './hk-bank-sms';
import type { LedgerVaultData } from './local-engine/vault-store';
import {
  detectBankHint,
  detectGenericFpsTransfer,
  guessCategoryForStatementMerchant,
  markStatementDuplicates,
  matchAccountForBankHint,
  resolveRevenueAccountForIncome,
} from './pdf-statement';
import { redactPiiText } from './pii-redact';

export interface DecodedEmlResult {
  subject: string;
  from: string;
  dateIso: string | null;
  bodyText: string;
}

export interface OfflineEmailParseResult {
  rows: Array<ParsedGmailAlertRow & { revenueAccountId?: string | null; originalCurrency?: string }>;
  skippedOtpCount: number;
  skippedNonTxCount: number;
}

function decodeQuotedPrintableToBytes(input: string): Uint8Array {
  const unfolded = input.replace(/=\r?\n/g, '');
  const bytes: number[] = [];
  for (let i = 0; i < unfolded.length; i += 1) {
    const ch = unfolded[i]!;
    if (ch === '=' && i + 2 < unfolded.length && /^[0-9A-Fa-f]{2}$/.test(unfolded.slice(i + 1, i + 3))) {
      bytes.push(parseInt(unfolded.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      bytes.push(ch.charCodeAt(0) & 0xff);
    }
  }
  return new Uint8Array(bytes);
}

function decodeBase64ToBytes(input: string): Uint8Array {
  const clean = input.replace(/\s+/g, '');
  try {
    const bin = atob(clean);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      bytes[i] = bin.charCodeAt(i);
    }
    return bytes;
  } catch {
    return new Uint8Array();
  }
}

function decodeBytesWithCharset(bytes: Uint8Array, charset = 'utf-8'): string {
  try {
    return new TextDecoder(charset.trim().toLowerCase() || 'utf-8', { fatal: false }).decode(bytes);
  } catch {
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  }
}

function decodeRfc2047Words(value: string): string {
  return value.replace(
    /=\?([^?]+)\?([BQ])\?([^?]*)\?=/gi,
    (_m, charset: string, encoding: string, payload: string) => {
      try {
        if (encoding.toUpperCase() === 'B') {
          return decodeBytesWithCharset(decodeBase64ToBytes(payload), charset);
        }
        const qNorm = payload.replace(/_/g, ' ');
        return decodeBytesWithCharset(decodeQuotedPrintableToBytes(qNorm), charset);
      } catch {
        return payload;
      }
    },
  );
}

function stripHtmlTags(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<(?:br|\/p|\/div|\/tr|\/li|\/h[1-6])\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function parseHeadersBlock(headerRaw: string): Map<string, string> {
  const unfolded = headerRaw.replace(/\r?\n[ \t]+/g, ' ');
  const map = new Map<string, string>();
  for (const line of unfolded.split(/\r?\n/)) {
    const idx = line.indexOf(':');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const val = line.slice(idx + 1).trim();
    if (!map.has(key)) map.set(key, val);
  }
  return map;
}

function decodeMimePartBody(body: string, headers: Map<string, string>): { contentType: string; text: string } {
  const contentType = headers.get('content-type') ?? 'text/plain; charset=utf-8';
  const transferEnc = (headers.get('content-transfer-encoding') ?? '').trim().toLowerCase();
  const charsetMatch = /charset=["']?([^;"'\s]+)/i.exec(contentType);
  const charset = charsetMatch?.[1] ?? 'utf-8';

  let decoded = body;
  if (transferEnc === 'base64') {
    decoded = decodeBytesWithCharset(decodeBase64ToBytes(body), charset);
  } else if (transferEnc === 'quoted-printable') {
    decoded = decodeBytesWithCharset(decodeQuotedPrintableToBytes(body), charset);
  }

  return { contentType: contentType.toLowerCase(), text: decoded };
}

function extractTextFromMimeEntity(raw: string): string {
  const sep = /\r?\n\r?\n/.exec(raw);
  if (!sep) return raw.trim();
  const headers = parseHeadersBlock(raw.slice(0, sep.index));
  const body = raw.slice(sep.index + sep[0].length);
  const ct = headers.get('content-type') ?? '';

  if (/multipart\//i.test(ct)) {
    const bMatch = /boundary=["']?([^;"'\r\n]+)/i.exec(ct);
    const boundary = bMatch?.[1]?.trim();
    if (boundary) {
      const parts = body.split(`--${boundary}`).slice(1);
      let plainFallback = '';
      let htmlFallback = '';
      for (const part of parts) {
        if (part.startsWith('--')) break;
        const trimmedPart = part.replace(/^\r?\n/, '');
        const partSep = /\r?\n\r?\n/.exec(trimmedPart);
        if (!partSep) continue;
        const pHeaders = parseHeadersBlock(trimmedPart.slice(0, partSep.index));
        const pCt = (pHeaders.get('content-type') ?? '').toLowerCase();
        if (pCt.includes('multipart/')) {
          const nested = extractTextFromMimeEntity(trimmedPart);
          if (nested && !plainFallback) plainFallback = nested;
          continue;
        }
        if (pCt.includes('text/plain')) {
          const d = decodeMimePartBody(trimmedPart.slice(partSep.index + partSep[0].length), pHeaders);
          if (d.text.trim()) plainFallback = d.text.trim();
        } else if (pCt.includes('text/html') && !htmlFallback) {
          const d = decodeMimePartBody(trimmedPart.slice(partSep.index + partSep[0].length), pHeaders);
          const stripped = stripHtmlTags(d.text);
          if (stripped) htmlFallback = stripped;
        }
      }
      return plainFallback || htmlFallback;
    }
  }

  const decoded = decodeMimePartBody(body, headers);
  return decoded.contentType.includes('text/html') ? stripHtmlTags(decoded.text) : decoded.text.trim();
}

/**
 * 純本機解碼 `.eml`（RFC 5322 / MIME / Base64 / Quoted-Printable / HTML）。
 */
export function decodeEmlFileText(rawEml: string): DecodedEmlResult {
  const normalized = rawEml.replace(/^\uFEFF/, '');
  const sep = /\r?\n\r?\n/.exec(normalized);
  const looksLikeEml = Boolean(
    sep && /^(?:from|to|subject|date|mime-version|content-type|received|return-path):/im.test(normalized.slice(0, sep.index)),
  );
  if (!looksLikeEml || !sep) {
    return {
      subject: '',
      from: '',
      dateIso: null,
      bodyText: /<html|<body|<div|<p|<table/i.test(normalized) ? stripHtmlTags(normalized) : normalized.trim(),
    };
  }

  const headers = parseHeadersBlock(normalized.slice(0, sep.index));
  const subject = decodeRfc2047Words(headers.get('subject') ?? '').trim();
  const from = decodeRfc2047Words(headers.get('from') ?? '').trim();
  const rawDate = headers.get('date') ?? '';
  const parsedDate = rawDate ? new Date(rawDate) : null;
  const dateIso = parsedDate && !Number.isNaN(parsedDate.getTime()) ? parsedDate.toISOString() : null;
  const bodyText = extractTextFromMimeEntity(normalized);

  return { subject, from, dateIso, bodyText };
}

const KNOWN_EMAIL_BRANDS: ReadonlyArray<{ re: RegExp; merchant: string; bankHint?: string }> = [
  { re: /apple\.com|app\s*store|itunes|icloud\+/i, merchant: 'Apple' },
  { re: /\buber\s*eats\b/i, merchant: 'Uber Eats' },
  { re: /\buber\b/i, merchant: 'Uber' },
  { re: /\bkeeta\b/i, merchant: 'Keeta' },
  { re: /\bfoodpanda\b/i, merchant: 'foodpanda' },
  { re: /\bdeliveroo\b/i, merchant: 'Deliveroo' },
  { re: /\bhktvmall\b/i, merchant: 'HKTVmall' },
  { re: /\boctopus\b|八達通/i, merchant: '八達通', bankHint: '八達通' },
  { re: /\bpayme\b/i, merchant: 'PayMe', bankHint: 'PayMe' },
  { re: /\balipay(?:\s*hk)?\b|支付寶/i, merchant: 'AlipayHK', bankHint: 'AlipayHK' },
  { re: /\bnetflix\b/i, merchant: 'Netflix' },
  { re: /\bspotify\b/i, merchant: 'Spotify' },
];

const PAYMENT_NOTICE_RE =
  /payment\s*[-–]?\s*thank\s+you|autopay\s+payment|pps\s+payment|繳付卡數|自動轉帳還款|多謝付款|信用卡還款/i;
const REFUND_RE = /\brefund\b|退款|退回|回贈入帳|credit\s+back/i;
const INCOME_RE =
  /\bsalary\b|\bpayroll\b|出糧|薪金|存入成功|已收款|收到.*(?:港元|hk\$|hkd)|you\s+received|received\s+(?:hk|from)/i;

function extractEmailAmount(text: string): { hkdCents: number; currency: string } | null {
  // 優先抓取 Total / 合計 / 實付 / 交易金額 行
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const priorityRe = /(?:total|amount\s*charged|amount\s*paid|grand\s*total|總計|合計|實付|交易金額|消費金額|簽帳金額|應付)/i;
  const amtRe =
    /(HK\$|HKD|港元|港幣|US\$|USD|JP¥|JPY|CNY|RMB|GBP|EUR|\$)\s*(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)/i;

  const pickFrom = (candidates: string[]): { hkdCents: number; currency: string } | null => {
    for (const line of candidates) {
      if (/可用餘額|available\s*balance|credit\s*limit|信用額度|最低還款|minimum\s*payment|優惠|折扣|discount/i.test(line)) {
        continue;
      }
      const m = amtRe.exec(line);
      if (!m) continue;
      const tok = m[1]!.toUpperCase();
      const currency =
        tok.includes('US') ? 'USD'
        : tok.includes('JP') ? 'JPY'
        : tok === 'CNY' || tok === 'RMB' ? 'CNY'
        : tok === 'GBP' ? 'GBP'
        : tok === 'EUR' ? 'EUR'
        : 'HKD';
      try {
        const rawCents = parseHkdStringToCents(m[2]!);
        if (rawCents <= 0 || rawCents > 100_000_000) continue;
        const hkdCents =
          currency === 'HKD'
            ? rawCents
            : convertForeignCentsToHkdCents(rawCents, DEFAULT_FX_RATES_TO_HKD[currency] ?? 1);
        return { hkdCents, currency };
      } catch {
        // ignore invalid
      }
    }
    return null;
  };

  return pickFrom(lines.filter((l) => priorityRe.test(l))) ?? pickFrom(lines);
}

function extractEmailDateIso(text: string, fallbackIso: string | null): string {
  const ymd = /(20\d{2})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})/.exec(text);
  if (ymd) {
    const pad2 = (n: number) => String(n).padStart(2, '0');
    return `${ymd[1]}-${pad2(Number(ymd[2]))}-${pad2(Number(ymd[3]))}T12:00:00+08:00`;
  }
  const dmy = /\b(\d{1,2})[/.-](\d{1,2})[/.-](20\d{2})\b/.exec(text);
  if (dmy) {
    const a = Number(dmy[1]);
    const b = Number(dmy[2]);
    const day = a > 12 ? a : b > 12 ? b : a;
    const month = a > 12 ? b : b > 12 ? a : b;
    const pad2 = (n: number) => String(n).padStart(2, '0');
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${dmy[3]}-${pad2(month)}-${pad2(day)}T12:00:00+08:00`;
    }
  }
  return fallbackIso ?? new Date().toISOString();
}

function extractEmailMerchant(subject: string, from: string, bodyText: string): string {
  const combined = `${subject}\n${bodyText}`;
  for (const b of KNOWN_EMAIL_BRANDS) {
    if (b.re.test(`${from} ${subject}`) || b.re.test(bodyText)) {
      return b.merchant;
    }
  }
  const atMatch = /(?:於|在|at|merchant[:\s]+)\s*([A-Za-z0-9\u4e00-\u9fff&.'\- ]{2,48}?)(?=\s+(?:消費|簽帳|簽賬|付款|交易|乘車|on\s+\d|hk\$|hkd|usd|\$)|[.,。，\r\n]|$)/i.exec(combined);
  if (atMatch) {
    const cleaned = cleanBankMerchantPrefix(redactPiiText(atMatch[1]!).text)
      .replace(/\[[A-Z_]+\]/g, '')
      .trim();
    if (cleaned.length >= 2) return cleaned.slice(0, 80);
  }
  if (subject) {
    const cleanSub = redactPiiText(subject)
      .text.replace(/\[[A-Z_]+\]/g, '')
      .replace(/(?:receipt|your order|electronic receipt|電子收據|交易通知|付款確認|確認電郵)/gi, '')
      .replace(/[-|:：\s]+$/g, '')
      .trim();
    if (cleanSub.length >= 2) return cleanSub.slice(0, 80);
  }
  return '電郵收據交易';
}

/**
 * 免登入 100% 本機離線解析多份 `.eml` 或貼上之電郵收據內文（自動攔截 OTP、去敏、分類與去重）。
 */
export function parseOfflineEmailReceipts(
  inputs: Array<{ fileName?: string; rawText: string }>,
  vault: LedgerVaultData,
): OfflineEmailParseResult {
  const paymentAccounts: AccountDto[] = vault.accounts.filter(
    (a) => a.isActive && (a.kind === 'asset' || a.kind === 'liability'),
  );
  const rawRows: Array<ParsedGmailAlertRow & { revenueAccountId?: string | null; originalCurrency?: string }> = [];
  let skippedOtpCount = 0;
  let skippedNonTxCount = 0;

  for (let i = 0; i < inputs.length; i += 1) {
    const item = inputs[i]!;
    if (!item.rawText.trim()) continue;
    const decoded = decodeEmlFileText(item.rawText);
    const fullText = [decoded.subject, decoded.bodyText].filter(Boolean).join('\n');
    const redactedText = redactPiiText(fullText).text;

    if (isOtpOrNonTransactionSms(fullText)) {
      skippedOtpCount += 1;
      continue;
    }
    const amt = extractEmailAmount(fullText);
    if (!amt) {
      skippedNonTxCount += 1;
      continue;
    }

    const occurredAt = extractEmailDateIso(fullText, decoded.dateIso);
    const dateKey = getHkDateKey(occurredAt);
    const isPaymentNotice = PAYMENT_NOTICE_RE.test(fullText);
    const txKind: ParsedGmailAlertRow['txKind'] = REFUND_RE.test(fullText)
      ? 'refund'
      : INCOME_RE.test(fullText) && !/receipt|收據|消費|簽帳|簽賬|total/i.test(fullText)
        ? 'income'
        : 'expense';

    const merchantName = extractEmailMerchant(decoded.subject, decoded.from, redactedText);
    const bankHint = detectBankHint(`${decoded.from}\n${decoded.subject}\n${redactedText.slice(0, 400)}`);
    const suggestedAccountId = matchAccountForBankHint(
      bankHint,
      paymentAccounts,
      vault.learningMemory,
    );

    const cat =
      txKind === 'income'
        ? null
        : guessCategoryForStatementMerchant(
            merchantName,
            vault.merchantRules,
            vault.accounts,
            txKind,
            vault.learningMemory,
          );
    const revenueAccountId =
      txKind === 'income'
        ? (resolveRevenueAccountForIncome(merchantName, vault.accounts)?.id ?? null)
        : null;

    rawRows.push({
      id: `eml_${i}_${dateKey}_${amt.hkdCents}_${normalizeMerchantName(merchantName).slice(0, 12)}`,
      emailId: item.fileName || `offline_${i}`,
      subject: redactPiiText(decoded.subject || item.fileName || '離線電郵收據').text.slice(0, 120),
      from: redactPiiText(decoded.from || '本機匯入').text.slice(0, 80),
      dateKey,
      occurredAt,
      merchantName,
      amountCents: amt.hkdCents,
      txKind,
      bankHint,
      suggestedAccountId,
      expenseAccountId: cat?.id ?? null,
      expenseAccountName: cat?.name ?? null,
      revenueAccountId,
      learningMatched: cat?.learningMatched,
      originalCurrency: amt.currency,
      isDuplicate: false,
      isPaymentNotice,
      isGenericFpsTransfer: detectGenericFpsTransfer(merchantName),
      selected: !isPaymentNotice,
    });
  }

  const dupFlags = markStatementDuplicates(rawRows, vault.entries);
  const rows = rawRows.map((r, idx) => {
    const isDuplicate = Boolean(dupFlags[idx]);
    return {
      ...r,
      isDuplicate,
      selected: !isDuplicate && !r.isPaymentNotice,
    };
  });

  return { rows, skippedOtpCount, skippedNonTxCount };
}
