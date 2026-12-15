/**
 * 純本機個人敏感資料（PII）自動去敏引擎：
 * 在任何文字送出至個人 BYOK AI（Gemini / OpenRouter / 自訂端點）之前，
 * 於瀏覽器本機自動遮蔽姓名頁首、銀行戶口號碼、信用卡號、香港身份證（HKID）、
 * 電話號碼、電郵與住址，同時完整保留交易日期、商戶名稱與消費金額。
 */

const TRANSACTION_LINE_HINT =
  /(?:\b\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?\b|\b\d{4}[/-]\d{1,2}[/-]\d{1,2}\b|\b\d{1,2}\s+(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|SEPT|OCT|NOV|DEC)\b)/i;

const AMOUNT_DECIMAL_HINT = /\b\d{1,3}(?:,\d{3})*\.\d{2}\b|\b\d+\.\d{2}\b/;

const HEADER_PII_LINE_PATTERNS: RegExp[] = [
  /^\s*(?:account\s*holder|card\s*holder|cardholder|customer\s*name|name\s*:|mr\.?|mrs\.?|ms\.?|miss)\b/i,
  /^\s*(?:賬戶持有人|帳戶持有人|戶口持有人|持卡人|客戶姓名|姓名)\s*[:：]?/,
  /^\s*(?:address|correspondence\s+address|mailing\s+address|residential\s+address)\s*[:：]?/i,
  /^\s*(?:地址|住址|通訊地址|郵寄地址)\s*[:：]?/,
  /^\s*(?:flat|room|rm|unit|suite)\s+[a-z0-9-]+(?:\s*,|\s+\d+\/?f\b)/i,
  /\b(?:floor|\/f)\b.*\b(?:tower|block|building|bldg|court|garden|estate|plaza|centre|center|road|rd|street|st)\b/i,
  /(?:室|樓|座|大廈|花園|邨|屋苑|道|街)\s*.*(?:香港|九龍|新界|HONG\s*KONG|KOWLOON|NEW\s*TERRITORIES)/i,
  /^\s*(?:account\s*(?:no\.?|number)|card\s*(?:no\.?|number)|statement\s+no\.?|customer\s*(?:id|no\.?))\s*[:：]/i,
  /^\s*(?:戶口號碼|賬戶號碼|帳戶號碼|信用卡號碼|卡號|客戶編號)\s*[:：]/,
  /^\s*(?:hkid|identity\s*card|id\s*no\.?|passport)\s*[:：]?/i,
  /^\s*(?:香港身份證|身份證號碼|證件號碼)\s*[:：]?/,
];

/**
 * 對單段文字做行內 PII 遮蔽（保留日期與金額）
 */
export function redactPiiText(input: string): { text: string; redactions: number } {
  let text = input;
  let redactions = 0;

  const replaceCount = (re: RegExp, replacement: string) => {
    text = text.replace(re, () => {
      redactions += 1;
      return replacement;
    });
  };

  // 1. 電郵地址
  replaceCount(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[EMAIL]');

  // 2. 香港身份證號碼（如 A123456(7)、AB123456(A)）
  replaceCount(/\b[A-Z]{1,2}\d{6}\s*\([0-9A]\)/gi, '[HKID]');

  // 3. 13–19 位信用卡號碼（可含空白或連字號，如 4123 4567 8901 2345）
  replaceCount(/(?<!\d)(?:\d{4}[\s-]){3}\d{1,7}(?!\d)/g, '[CARD]');
  replaceCount(/(?<!\d)\d{13,19}(?!\d)/g, '[CARD]');

  // 4. 香港銀行戶口號碼（中銀 012-875-1-012345-6、滙豐/恒生 123-456789-833 等）
  replaceCount(/(?<!\d)\d{3}-\d{3}-\d-\d{6}-\d(?!\d)/g, '[ACCT]');
  replaceCount(/(?<!\d)\d{3}-\d{6,9}-\d{2,3}(?!\d)/g, '[ACCT]');
  replaceCount(/(?<!\d)\d{3}-\d{2,4}-\d{5,8}(?!\d)/g, '[ACCT]');

  // 5. 香港及國際電話號碼（+852 9123 4567 / (852) 6123-4567 / Tel: 91234567）
  replaceCount(/(?:\+?852[\s-]?|\(852\)[\s-]?)[2356789]\d{3}[\s-]?\d{4}\b/g, '[PHONE]');
  replaceCount(
    /((?:tel|phone|mobile|contact|電話|聯絡|手提)\s*[:：]?\s*)(?:\+?\d[\d\s-]{6,14}\d)/gi,
    '$1[PHONE]',
  );

  // 6. 獨立 9–12 位純數字長參考／戶口號（避開含小數點的金額）
  replaceCount(/(?<![\d.,])\d{9,12}(?![\d.,])/g, '[ACCT]');

  return { text, redactions };
}

/**
 * 專為銀行／信用卡 PDF 月結單文字行設計的本機去敏器：
 * - 自動過濾純個人資料頁首行（姓名、地址、戶口/卡號標籤行、身份證行）
 * - 保留含「日期 + 金額」的真實交易明細行，並對行內殘留的卡號／戶口／電郵／電話／HKID 做遮蔽
 */
export function redactStatementLinesForAi(lines: string[]): {
  sanitizedLines: string[];
  droppedHeaderLines: number;
  redactedTokens: number;
} {
  const sanitizedLines: string[] = [];
  let droppedHeaderLines = 0;
  let redactedTokens = 0;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    const looksLikeTx = TRANSACTION_LINE_HINT.test(trimmed) && AMOUNT_DECIMAL_HINT.test(trimmed);
    if (!looksLikeTx && HEADER_PII_LINE_PATTERNS.some((re) => re.test(trimmed))) {
      droppedHeaderLines += 1;
      continue;
    }

    const { text, redactions } = redactPiiText(trimmed);
    redactedTokens += redactions;
    sanitizedLines.push(text);
  }

  return { sanitizedLines, droppedHeaderLines, redactedTokens };
}
