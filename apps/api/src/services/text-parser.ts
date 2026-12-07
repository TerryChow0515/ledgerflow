import { parseHkdStringToCents } from '@ledgerflow/shared';

export interface ParsedBankTextResult {
  merchantName: string;
  amountCents: number;
  accountHint?: string;
}

const ACCOUNT_HINTS: Array<{ pattern: RegExp; accountName: string }> = [
  { pattern: /\bMox\b|Mox\s*Card|Mox\s*信用卡/i, accountName: 'Mox 信用卡' },
  { pattern: /PayMe/i, accountName: 'ckc_Payme' },
  { pattern: /AlipayHK|支付寶香港|Alipay/i, accountName: 'ckc_AlipayHK' },
  { pattern: /WeChat\s*Pay\s*HK|微信支付香港/i, accountName: 'ckc_WechatpayHK' },
  { pattern: /WeChat|微信|CNY|人民幣/i, accountName: 'ckc_Wechatpay (CNY)' },
  { pattern: /八達通|Octopus/i, accountName: 'ckc_octopus' },
  { pattern: /中銀|中國銀行|BOCHK|BOC/i, accountName: 'ckc_中國銀行' },
  { pattern: /銀包|現金|Cash/i, accountName: 'ckc_銀包' },
];

/**
 * 解析香港銀行 Email / SMS / 錢包通知純文字，擷取金額（純整數分）、商戶名稱與帳戶線索。
 */
export function parseNotificationText(rawText: string, subject?: string): ParsedBankTextResult {
  const combined = `${subject ? `${subject}\n` : ''}${rawText}`.normalize('NFKC').trim();

  // 1. 擷取金額（優先匹配帶貨幣符號的金額，如 HK$45.50 / HKD 120 / $88.00 / 64元 / 64蚊）
  const amountPatterns = [
    /(?:HKD|HK\$|港幣|港元)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i,
    /\$\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/,
    /([0-9][0-9,]*(?:\.[0-9]{1,2})?)\s*(?:HKD|元|蚊|圓|港幣|港元)/i,
    /(?:金額|Amount|交易金額|消費|付款|扣款)[:：\s]*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i,
  ];

  let matchedAmountStr: string | null = null;
  for (const re of amountPatterns) {
    const m = re.exec(combined);
    if (m?.[1]) {
      matchedAmountStr = m[1];
      break;
    }
  }

  if (!matchedAmountStr) {
    throw new Error('無法從通知文字中辨識交易金額，請確認內容包含 HK$ 或數字金額');
  }

  const amountCents = parseHkdStringToCents(matchedAmountStr);
  if (amountCents <= 0) {
    throw new Error('解析出的交易金額必須大於 0');
  }

  // 2. 偵測帳戶線索
  let accountHint: string | undefined;
  for (const hint of ACCOUNT_HINTS) {
    if (hint.pattern.test(combined)) {
      accountHint = hint.accountName;
      break;
    }
  }

  // 3. 擷取商戶名稱（支援中銀、HSBC、Mox、PayMe、AlipayHK、FPS 常見格式）
  const merchantPatterns = [
    /(?:商戶名稱|商戶|Merchant|收款人|付款給|轉賬至|轉帳至)[:：\s]+([^\r\n,，。;；(（]{1,48})/i,
    /(?:於|在|向)\s*([^\r\n,，。;；]{2,40}?)\s*(?:消費|付款|交易|簽賬|簽帳|支付|完成)/,
    /\bat\s+([A-Za-z0-9][A-Za-z0-9\s&'._-]{1,42}?)(?:\s+on\b|\s+for\b|[.,;\r\n]|$)/i,
  ];

  let merchantName = '';
  for (const re of merchantPatterns) {
    const m = re.exec(combined);
    if (m?.[1]) {
      merchantName = m[1].trim();
      break;
    }
  }

  if (!merchantName) {
    // 退回清洗後的文字摘要
    merchantName = rawText
      .replace(/(?:HKD|HK\$|\$|港幣|港元)\s*[0-9][0-9,]*(?:\.[0-9]{1,2})?/gi, '')
      .replace(/[0-9][0-9,]*(?:\.[0-9]{1,2})?\s*(?:元|蚊|圓)/gi, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 40);
  }

  if (!merchantName) {
    merchantName = subject?.trim().slice(0, 40) || '銀行通知交易';
  }

  return {
    merchantName,
    amountCents,
    accountHint,
  };
}
