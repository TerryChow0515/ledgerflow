/**
 * 純本機個人敏感資料（PII）自動去敏引擎：
 * 在任何文字送出至個人 BYOK AI（Gemini / OpenRouter / 自訂端點）之前，
 * 於瀏覽器本機自動遮蔽姓名頁首、銀行戶口號碼、信用卡號（含遮罩尾號）、香港身份證（HKID）、
 * 護照號、FPS ID、電話號碼、電郵與住址，同時完整保留交易日期、商戶名稱與消費金額。
 */

const TRANSACTION_LINE_HINT =
  /(?:\b\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?\b|\b\d{4}[/-]\d{1,2}[/-]\d{1,2}\b|\b\d{1,2}\s+(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|SEPT|OCT|NOV|DEC)\b)/i;

const AMOUNT_DECIMAL_HINT = /\b\d{1,3}(?:,\d{3})*\.\d{2}\b|\b\d+\.\d{2}\b/;

const HEADER_PII_LINE_PATTERNS: RegExp[] = [
  /^\s*(?:account\s*holder|card\s*holder|cardholder|customer\s*name|name\s*:|dear\s+(?:mr\.?|mrs\.?|ms\.?|miss)|mr\.?|mrs\.?|ms\.?|miss)\b/i,
  /^\s*(?:賬戶持有人|帳戶持有人|戶口持有人|持卡人|客戶姓名|姓名)\s*[:：]?/,
  /^\s*致\s*[:：]?\s*[\u4e00-\u9fff]{2,8}(?:先生|女士|小姐)/,
  /^\s*(?:address|correspondence\s+address|mailing\s+address|residential\s+address)\s*[:：]?/i,
  /^\s*(?:地址|住址|通訊地址|郵寄地址)\s*[:：]?/,
  /^\s*(?:flat|room|rm|unit|suite)\s+[a-z0-9-]+(?:\s*,|\s+\d+\/?f\b)/i,
  /\b(?:floor|\/f)\b.*\b(?:tower|block|building|bldg|court|garden|estate|plaza|centre|center|road|rd|street|st)\b/i,
  /(?:室|樓|座|大廈|花園|邨|屋苑|道|街)\s*.*(?:香港|九龍|新界|HONG\s*KONG|KOWLOON|NEW\s*TERRITORIES)/i,
  /^\s*(?:account\s*(?:no\.?|number)|card\s*(?:no\.?|number)|statement\s+no\.?|customer\s*(?:id|no\.?))\s*[:：]/i,
  /^\s*(?:戶口號碼|賬戶號碼|帳戶號碼|信用卡號碼|卡號|客戶編號)\s*[:：]/,
  /^\s*(?:hkid|identity\s*card|id\s*no\.?|passport)\s*[:：]?/i,
  /^\s*(?:香港身份證|身份證號碼|證件號碼|護照號碼)\s*[:：]?/,
];

/**
 * 對單段文字做行內 PII 遮蔽（嚴格保留日期、港幣金額與正常商戶名稱）
 */
export function redactPiiText(input: string): { text: string; redactions: number } {
  let text = input;
  let redactions = 0;

  const replaceCount = (
    re: RegExp,
    replacement: string | ((match: string, ...groups: string[]) => string),
  ) => {
    text = text.replace(re, (...args) => {
      redactions += 1;
      if (typeof replacement === 'function') {
        return replacement(args[0] as string, ...(args.slice(1, -2) as string[]));
      }
      return replacement;
    });
  };

  // 1. 電郵地址
  replaceCount(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[EMAIL]');

  // 2. 香港身份證號碼（含括號如 A123456(7)、AB123456(A)，及有標籤無括號如 HKID: A1234567）
  replaceCount(/\b[A-Z]{1,2}\d{6}\s*\([0-9A]\)/gi, '[HKID]');
  replaceCount(
    /((?:hkid|identity\s*card|id\s*no\.?|香港身份證|身份證號碼)\s*[:：]?\s*)[A-Z]{1,2}\d{6}[0-9A]\b/gi,
    (_m, prefix) => `${prefix}[HKID]`,
  );

  // 3. 護照號碼（帶標籤）
  replaceCount(
    /((?:passport(?:\s*no\.?)?|護照號碼)\s*[:：]\s*)[A-Z0-9]{6,12}\b/gi,
    (_m, prefix) => `${prefix}[PASSPORT]`,
  );

  // 4. FPS 識別碼（帶標籤）
  replaceCount(
    /((?:fps\s*id|轉數快識別碼)\s*[:：]?\s*)(?:\+?\d{7,15}|[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,})/gi,
    (_m, prefix) => `${prefix}[FPS_ID]`,
  );

  // 5. 完整與部分遮罩信用卡號碼（13–19 位、**** **** **** 1234、4123-45**-****-2345、尾號 1234）
  replaceCount(/(?<!\d)(?:\d{4}[\s-]){3}\d{1,7}(?!\d)/g, '[CARD]');
  replaceCount(
    /(?<![\d*X])(?=[*\dX\s-]*[*X])(?=[*\dX\s-]*\d{2,})(?:[\d*Xx]{4}[\s-]){3}[\d*Xx]{4}(?![\d*X])/g,
    '[CARD]',
  );
  replaceCount(/(?:尾號\s*|ending\s+(?:in\s+)?)\d{4}\b/gi, '[CARD]');
  replaceCount(/(?<!\d)\d{13,19}(?!\d)/g, '[CARD]');

  // 6. 香港銀行戶口號碼（中銀 012-875-1-012345-6、滙豐/恒生 123-456789-833 等）
  replaceCount(/(?<!\d)\d{3}-\d{3}-\d-\d{6}-\d(?!\d)/g, '[ACCT]');
  replaceCount(/(?<!\d)\d{3}-\d{6,9}-\d{2,3}(?!\d)/g, '[ACCT]');
  replaceCount(/(?<!\d)\d{3}-\d{2,4}-\d{5,8}(?!\d)/g, '[ACCT]');

  // 7. 香港及國際電話號碼（+852 9123 4567 / 85291234567 / 9123-4567 / Tel: 6234 5678，嚴格避免誤吃後方日期）
  replaceCount(/(?:\+?852[\s-]?|\(852\)[\s-]?)[2356789]\d{3}[\s-]?\d{4}\b/g, '[PHONE]');
  replaceCount(/(?<!\d)852[2356789]\d{7}(?!\d)/g, '[PHONE]');
  replaceCount(/(?<![\d/.-])[2356789]\d{3}-\d{4}(?![\d/.-])/g, '[PHONE]');
  replaceCount(
    /((?:tel|phone|mobile|contact|電話|聯絡|手提)\s*[:：]?\s*)(?:\+?852[\s-]?)?[2356789]\d{3}[\s-]?\d{4}(?![\d/.-])/gi,
    (_m, prefix) => `${prefix}[PHONE]`,
  );
  replaceCount(
    /((?:tel|phone|mobile|contact|電話|聯絡|手提)\s*[:：]?\s*)\+\d{1,3}[\s-]?\d{3,4}[\s-]?\d{3,4}(?:[\s-]?\d{3,4})?(?![\d/.-])/gi,
    (_m, prefix) => `${prefix}[PHONE]`,
  );

  // 8. 行內標籤姓名與敬稱（保留標籤前綴，避免吞掉交易行後續日期/金額）
  replaceCount(
    /((?:account\s*holder|card\s*holder|cardholder|customer\s*name|客戶姓名|賬戶持有人|帳戶持有人|戶口持有人|持卡人|姓名)\s*[:：]\s*)[^\n\r,;|]{2,50}?(?=\s+\d{1,2}[/-]\d{1,2}|\s+\d{4}[/-]\d{1,2}|[,;|\n\r]|$)/gi,
    (_m, prefix) => `${prefix}[NAME]`,
  );
  replaceCount(
    /(dear\s+(?:mr\.?|mrs\.?|ms\.?|miss)\s+)[A-Za-z][A-Za-z\s.'-]{1,40}(?=[,\n\r]|$)/gi,
    (_m, prefix) => `${prefix}[NAME]`,
  );
  replaceCount(
    /(致\s*[:：]?\s*)[\u4e00-\u9fff]{2,8}(?:先生|女士|小姐)/g,
    (_m, prefix) => `${prefix}[NAME]`,
  );

  // 9. 行內標籤地址
  replaceCount(
    /((?:correspondence\s+address|mailing\s+address|residential\s+address|通訊地址|郵寄地址|住址|地址)\s*[:：]\s*)[^\n\r]{6,120}/gi,
    (_m, prefix) => `${prefix}[ADDRESS]`,
  );

  // 10. 獨立 9–12 位純數字長參考／戶口號（避開含小數點的金額）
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
