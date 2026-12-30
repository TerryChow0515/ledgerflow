/**
 * 純本機個人敏感資料（PII）自動去敏引擎（v7.5 強化香港中英文地址與詳細去敏對照）：
 * 在任何文字送出至個人 BYOK AI（Gemini / OpenRouter / 自訂端點）之前，
 * 於瀏覽器本機自動遮蔽姓名頁首、銀行戶口號碼、信用卡號（含遮罩尾號）、香港身份證（HKID）、
 * 護照號、FPS ID、電話號碼、電郵與完整香港中英文住址（含多行郵寄地址區塊），
 * 同時完整保留交易日期、商戶名稱與消費金額。
 */

export type DroppedPiiCategory = 'address' | 'name' | 'account' | 'id';

export interface DroppedPiiLine {
  lineNumber: number;
  original: string;
  category: DroppedPiiCategory;
}

export interface ModifiedPiiLine {
  lineNumber: number;
  original: string;
  sanitized: string;
  tags: string[];
}

export interface SanitizedStatementLine {
  lineNumber: number;
  text: string;
  wasModified: boolean;
}

export interface RedactionCategorySummary {
  address: number;
  name: number;
  accountCard: number;
  contactId: number;
}

export interface StatementRedactionResult {
  sanitizedLines: string[];
  sanitizedEntries: SanitizedStatementLine[];
  droppedHeaderLines: number;
  redactedTokens: number;
  droppedEntries: DroppedPiiLine[];
  modifiedEntries: ModifiedPiiLine[];
  summaryByCategory: RedactionCategorySummary;
}

const TRANSACTION_LINE_HINT =
  /(?:\b\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?\b|\b\d{4}[/-]\d{1,2}[/-]\d{1,2}\b|\b\d{1,2}\s+(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|SEPT|OCT|NOV|DEC)\b)/i;

const AMOUNT_DECIMAL_HINT = /\b\d{1,3}(?:,\d{3})*\.\d{2}\b|\b\d+\.\d{2}\b/;

/**
 * 銀行月結單常見表頭／系統標題（避免被誤判為地址或姓名而影響 AI 判斷銀行類型）
 */
const BANK_SAFE_HEADER_HINT =
  /\b(?:bank\s+of\s+china|bochk|hsbc|hang\s+seng|standard\s+chartered|citibank|mox\s+bank|za\s+bank|welab|livi|dbs\s+bank|bea|statement\s+of\s+account|monthly\s+statement|credit\s+card\s+statement|transaction\s+details|balance\s+brought\s+forward|previous\s+balance|new\s+balance|minimum\s+payment|payment\s+due\s+date|closing\s+balance|opening\s+balance|summary\s+of\s+accounts|total\s+amount|hkd\s+savings|current\s+account)\b|(?:月結單|綜合結單|信用卡結單|結餘|交易紀錄|交易明細|上期結餘|本期結餘|最低還款額|到期繳款日|總結餘|自動轉帳|轉數快)/i;

const NAME_HEADER_PATTERNS: RegExp[] = [
  /^\s*(?:account\s*holder|card\s*holder|cardholder|customer\s*name|name\s*:|dear\s+(?:mr\.?|mrs\.?|ms\.?|miss)|mr\.?|mrs\.?|ms\.?|miss)\b/i,
  /^\s*(?:賬戶持有人|帳戶持有人|戶口持有人|持卡人|客戶姓名|姓名)\s*[:：]?/,
  /^\s*致\s*[:：]?\s*[\u4e00-\u9fff]{2,8}(?:先生|女士|小姐)/,
];

const ACCOUNT_HEADER_PATTERNS: RegExp[] = [
  /^\s*(?:account\s*(?:no\.?|number)|card\s*(?:no\.?|number)|statement\s+no\.?|customer\s*(?:id|no\.?)|octopus\s*(?:card\s*)?(?:no\.?|number))\s*[:：]/i,
  /^\s*(?:戶口號碼|賬戶號碼|帳戶號碼|信用卡號碼|卡號|客戶編號|八達通(?:卡)?號碼)\s*[:：]/,
];

const ID_HEADER_PATTERNS: RegExp[] = [
  /^\s*(?:hkid|identity\s*card|id\s*no\.?|passport)\s*[:：]?/i,
  /^\s*(?:香港身份證|身份證號碼|證件號碼|護照號碼)\s*[:：]?/,
];

const ADDRESS_HEADER_PATTERNS: RegExp[] = [
  // 顯式地址標籤
  /^\s*(?:address|correspondence\s+address|mailing\s+address|residential\s+address|billing\s+address)\s*[:：]?/i,
  /^\s*(?:地址|住址|通訊地址|郵寄地址|帳單地址|賬單地址)\s*[:：]?/,
  // 英文單位／樓層／座數（Flat A, RM 1203, Unit 8B, 12/F, Block 3, Tower 5, Phase 2）
  /\b(?:flat|room|rm\.?|unit|suite|apt\.?)\s*[a-z0-9-]+(?:\s*,|\s+\d+\s*\/\s*f\b|\s+block\b|\s+blk\b|\s+tower\b|\s*$)/i,
  /^\s*(?:flat|room|rm\.?|unit|suite|apt\.?)\s*[a-z0-9-]+\b/i,
  /\b(?:\d{1,2}|g|ug|lg|m)\s*\/\s*f\b/i,
  /\b\d{1,2}(?:st|nd|rd|th)\s+floor\b/i,
  /\b(?:block|blk\.?|tower|phase|wing)\s+[a-z0-9]+\b/i,
  // 英文門牌 + 街道／道路
  /\b(?:no\.?\s*)?\d{1,4}[a-z]?(?:-\d{1,4}[a-z]?)?\s+[a-z][a-z\s.'-]{1,34}\b(?:road|rd\.?|street|st\.?|avenue|ave\.?|lane|ln\.?|drive|dr\.?|terrace|crescent|path|way|boulevard|blvd\.?|highway|circuit|promenade)\b/i,
  // 英文屋苑／大廈／商場／花園／閣／樓
  /\b(?:estate|garden|gardens|court|mansion|mansions|house|building|bldg\.?|plaza|heights|villa|villas|residence|residences|park|terrace)\b/i,
  // 英文香港地區／分區獨立行或結尾
  /^\s*(?:hong\s*kong|hong\s*kong\s*sar|hong\s*kong\s*island|kowloon|new\s*territories|n\.?t\.?|kln|hk|central|admiralty|wan\s*chai|causeway\s*bay|tin\s*hau|fortress\s*hill|north\s*point|quarry\s*bay|tai\s*koo|sai\s*wan\s*ho|shau\s*kei\s*wan|heng\s*fa\s*chuen|chai\s*wan|aberdeen|ap\s*lei\s*chau|pok\s*fu\s*lam|kennedy\s*town|sheung\s*wan|mid-levels|tsim\s*sha\s*tsui|jordan|yau\s*ma\s*tei|mong\s*kok|prince\s*edward|sham\s*shui\s*po|cheung\s*sha\s*wan|lai\s*chi\s*kok|mei\s*foo|hung\s*hom|whampoa|to\s*kwa\s*wan|ho\s*man\s*tin|kowloon\s*city|kowloon\s*tong|lok\s*fu|wong\s*tai\s*sin|diamond\s*hill|san\s*po\s*kong|choi\s*hung|kowloon\s*bay|ngau\s*tau\s*kok|kwun\s*tong|lam\s*tin|yau\s*tong|sha\s*tin|shatin|tai\s*wai|fo\s*tan|ma\s*on\s*shan|tai\s*po|fanling|sheung\s*shui|yuen\s*long|tin\s*shui\s*wai|tuen\s*mun|tsuen\s*wan|kwai\s*chung|kwai\s*fong|tsing\s*yi|tseung\s*kwan\s*o|tiu\s*keng\s*leng|hang\s*hau|po\s*lam|lohas\s*park|sai\s*kung|tung\s*chung|discovery\s*bay|ma\s*wan)\s*[.,]*$/i,
  // 中文單位／樓層／座數（例：12樓A室、第3座5樓B室、1205室、三樓）
  /(?:[0-9０-９一二三四五六七八九十百]+[樓層]|第?[0-9０-９一二三四五六七八九十]+座|[A-Za-z0-9０-９]{1,5}室)/,
  // 中文街道門牌（例：彌敦道88號、欣景路8號、軒尼詩道123號）
  /[\u4e00-\u9fff]{2,12}(?:道|街|路|里|巷|坊|徑|台|臺)\s*[0-9０-９一二三四五六七八九十]+號/,
  // 中文香港地區＋屋苑／大廈／邨／村／花園／中心／廣場／軒／閣／苑
  /(?:香港|九龍|新界|港島|沙田|大圍|馬鞍山|大埔|粉嶺|上水|元朗|天水圍|屯門|荃灣|葵涌|葵芳|青衣|將軍澳|調景嶺|坑口|寶琳|日出康城|東涌|西貢|觀塘|九龍灣|牛頭角|藍田|油塘|黃大仙|鑽石山|慈雲山|新蒲崗|旺角|油麻地|佐敦|尖沙咀|紅磡|黃埔|土瓜灣|何文田|九龍塘|深水埗|長沙灣|荔枝角|美孚|中環|上環|西環|堅尼地城|半山|金鐘|灣仔|銅鑼灣|天后|炮台山|北角|鰂魚涌|太古|西灣河|筲箕灣|杏花邨|柴灣|香港仔|鴨脷洲).*(?:道|街|路|里|巷|坊|樓|層|座|室|號|期|邨|村|苑|軒|閣|花園|大廈|中心|廣場|屋苑|豪庭|名城|新都城|山莊|居|台|臺)/,
  // 中文獨立地區／屋苑名稱行
  /^\s*(?:香港|九龍|新界|香港特別行政區|港島|九龍區|新界區|新界東|新界西)\s*$/,
  /[\u4e00-\u9fff]{2,10}(?:邨|屋苑|花園|大廈|豪庭|山莊|新都城|太古城|第一城|康城|美孚新邨|黃埔花園|嘉湖山莊)(?:第?[0-9０-９一二三四五六七八九十]+[期座])?\s*$/,
];

const STANDALONE_PERSON_NAME_EN =
  /^\s*(?:(?:MR|MRS|MS|MISS|DR)\.?\s+)?[A-Z]{2,15}(?:[\s,]+[A-Z]{2,15}){1,3}\s*$/;

const STANDALONE_PERSON_NAME_ZH = /^\s*[\u4e00-\u9fff]{2,4}(?:\s*(?:先生|女士|小姐))?\s*$/;

function classifyHeaderPiiLine(trimmed: string): DroppedPiiCategory | null {
  if (BANK_SAFE_HEADER_HINT.test(trimmed)) return null;
  if (ID_HEADER_PATTERNS.some((re) => re.test(trimmed))) return 'id';
  if (ACCOUNT_HEADER_PATTERNS.some((re) => re.test(trimmed))) return 'account';
  if (NAME_HEADER_PATTERNS.some((re) => re.test(trimmed))) return 'name';
  if (ADDRESS_HEADER_PATTERNS.some((re) => re.test(trimmed))) return 'address';
  return null;
}

function looksLikeStandaloneNameLine(trimmed: string): boolean {
  if (trimmed.length < 2 || trimmed.length > 42) return false;
  if (/\d/.test(trimmed)) return false;
  if (BANK_SAFE_HEADER_HINT.test(trimmed)) return false;
  return STANDALONE_PERSON_NAME_EN.test(trimmed) || STANDALONE_PERSON_NAME_ZH.test(trimmed);
}

/**
 * 對單段文字做行內 PII 遮蔽（嚴格保留日期、港幣金額與正常商戶名稱）
 */
export function redactPiiText(input: string): { text: string; redactions: number; tags: string[] } {
  let text = input;
  let redactions = 0;
  const tagSet = new Set<string>();

  const replaceCount = (
    re: RegExp,
    replacement: string | ((match: string, ...groups: string[]) => string),
    tag: string,
  ) => {
    text = text.replace(re, (...args) => {
      redactions += 1;
      tagSet.add(tag);
      if (typeof replacement === 'function') {
        return replacement(args[0] as string, ...(args.slice(1, -2) as string[]));
      }
      return replacement;
    });
  };

  // 1. 電郵地址
  replaceCount(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[EMAIL]', '[EMAIL]');

  // 2. 香港身份證號碼（含括號如 A123456(7)、AB123456(A)，及有標籤無括號如 HKID: A1234567）
  replaceCount(/\b[A-Z]{1,2}\d{6}\s*\([0-9A]\)/gi, '[HKID]', '[HKID]');
  replaceCount(
    /((?:hkid|identity\s*card|id\s*no\.?|香港身份證|身份證號碼)\s*[:：]?\s*)[A-Z]{1,2}\d{6}[0-9A]\b/gi,
    (_m, prefix) => `${prefix}[HKID]`,
    '[HKID]',
  );

  // 3. 護照號碼（帶標籤）
  replaceCount(
    /((?:passport(?:\s*no\.?)?|護照號碼)\s*[:：]\s*)[A-Z0-9]{6,12}\b/gi,
    (_m, prefix) => `${prefix}[PASSPORT]`,
    '[PASSPORT]',
  );

  // 4. FPS 識別碼（帶標籤）
  replaceCount(
    /((?:fps\s*id|轉數快識別碼)\s*[:：]?\s*)(?:\+?\d{7,15}|[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,})/gi,
    (_m, prefix) => `${prefix}[FPS_ID]`,
    '[FPS_ID]',
  );

  // 5. 完整與部分遮罩信用卡號碼（13–19 位、**** **** **** 1234、4123-45**-****-2345、尾號 1234）
  replaceCount(
    /((?:card\s*(?:no\.?|number)|卡號)\s*[:：]?\s*)(?:[*Xx\s-]{3,}[\d*Xx\s-]*\d{4}|\d{4}[*Xx\s-]{3,}\d{4})/gi,
    (_m, prefix) => `${prefix}[CARD]`,
    '[CARD]',
  );
  replaceCount(/(?<!\d)(?:\d{4}[\s-]){3}\d{1,7}(?!\d)/g, '[CARD]', '[CARD]');
  replaceCount(
    /(?<![\d*X])(?=[*\dX\s-]*[*X])(?=[*\dX\s-]*\d{2,})(?:[\d*Xx]{4}[\s-]?){3}[\d*Xx]{4}(?![\d*X])/g,
    '[CARD]',
    '[CARD]',
  );
  replaceCount(/(?:尾號\s*|ending\s+(?:in\s+)?)\d{4}\b/gi, '[CARD]', '[CARD]');
  replaceCount(/(?<!\d)\d{13,19}(?!\d)/g, '[CARD]', '[CARD]');

  // 5b. 八達通卡號碼（如 12345678(9)、8765 4321（2）、1234-5678(9) 或有標籤格式）
  replaceCount(
    /((?:八達通\s*(?:卡\s*)?號碼|octopus\s*(?:card\s*)?(?:no\.?|number))\s*[:：]?\s*)\d[\d\s-]{6,11}(?:\s*[(\uff08]\d[)\uff09])?/gi,
    (_m, prefix) => `${prefix}[OCTOPUS_NO]`,
    '[OCTOPUS_NO]',
  );
  replaceCount(
    /(?<!\d)\d{4}[\s-]?\d{4}\s*[(\uff08]\d[)\uff09]/g,
    '[OCTOPUS_NO]',
    '[OCTOPUS_NO]',
  );

  // 6. 香港銀行戶口號碼（中銀 012-875-1-012345-6 或空白分隔 012 875 1 012345 6、部分遮蔽 012-***-1-012345-6、滙豐/恒生 123-456789-833 等）
  replaceCount(/(?<!\d)\d{3}[\s-]\d{3}[\s-]\d[\s-]\d{6}[\s-]\d(?!\d)/g, '[ACCT]', '[ACCT]');
  replaceCount(/(?<!\d)\d{3}[\s-]\d{3}[\s-]\d{7,9}(?!\d)/g, '[ACCT]', '[ACCT]');
  replaceCount(/(?<!\d)\d{3}-\d{6,9}-\d{2,3}(?!\d)/g, '[ACCT]', '[ACCT]');
  replaceCount(/(?<!\d)\d{3}-\d{2,4}-\d{5,8}(?!\d)/g, '[ACCT]', '[ACCT]');
  replaceCount(
    /(?<![\d*Xx])(?=[0-9*Xx\s-]*[*Xx])(?=[0-9*Xx\s-]*\d{2,})(?:\d{3}|[*Xx]{3})[\s-](?:\d{3}|[*Xx]{2,4})[\s-](?:[\d*Xx][\s-])?[\d*Xx]{5,9}(?:[\s-][\d*Xx]{1,3})?(?![\d*Xx])/g,
    '[ACCT]',
    '[ACCT]',
  );

  // 7. 香港及國際電話號碼（+852 9123 4567 / 85291234567 / 9123-4567 / Tel: 6234 5678，嚴格避免誤吃後方日期）
  replaceCount(/(?:\+?852[\s-]?|\(852\)[\s-]?)[2356789]\d{3}[\s-]?\d{4}\b/g, '[PHONE]', '[PHONE]');
  replaceCount(/(?<!\d)852[2356789]\d{7}(?!\d)/g, '[PHONE]', '[PHONE]');
  replaceCount(/(?<![\d/.-])[2356789]\d{3}-\d{4}(?![\d/.-])/g, '[PHONE]', '[PHONE]');
  replaceCount(
    /((?:tel|phone|mobile|contact|電話|聯絡|手提)\s*[:：]?\s*)(?:\+?852[\s-]?)?[2356789]\d{3}[\s-]?\d{4}(?![\d/.-])/gi,
    (_m, prefix) => `${prefix}[PHONE]`,
    '[PHONE]',
  );
  replaceCount(
    /((?:tel|phone|mobile|contact|電話|聯絡|手提)\s*[:：]?\s*)\+\d{1,3}[\s-]?\d{3,4}[\s-]?\d{3,4}(?:[\s-]?\d{3,4})?(?![\d/.-])/gi,
    (_m, prefix) => `${prefix}[PHONE]`,
    '[PHONE]',
  );

  // 8. 行內標籤姓名與敬稱（保留標籤前綴，避免吞掉交易行後續日期/金額）
  replaceCount(
    /((?:account\s*holder|card\s*holder|cardholder|customer\s*name|客戶姓名|賬戶持有人|帳戶持有人|戶口持有人|持卡人|姓名)\s*[:：]\s*)[^\n\r,;|]{2,50}?(?=\s+\d{1,2}[/-]\d{1,2}|\s+\d{4}[/-]\d{1,2}|[,;|\n\r]|$)/gi,
    (_m, prefix) => `${prefix}[NAME]`,
    '[NAME]',
  );
  replaceCount(
    /(dear\s+(?:mr\.?|mrs\.?|ms\.?|miss)\s+)[A-Za-z][A-Za-z\s.'-]{1,40}(?=[,\n\r]|$)/gi,
    (_m, prefix) => `${prefix}[NAME]`,
    '[NAME]',
  );
  replaceCount(
    /(致\s*[:：]?\s*)[\u4e00-\u9fff]{2,8}(?:先生|女士|小姐)/g,
    (_m, prefix) => `${prefix}[NAME]`,
    '[NAME]',
  );

  // 9. 行內標籤地址 ＋ 無標籤香港中英文完整住址片段
  replaceCount(
    /((?:correspondence\s+address|mailing\s+address|residential\s+address|billing\s+address|通訊地址|郵寄地址|帳單地址|賬單地址|住址|地址)\s*[:：]\s*)[^\n\r]{4,140}/gi,
    (_m, prefix) => `${prefix}[ADDRESS]`,
    '[ADDRESS]',
  );
  replaceCount(
    /\b(?:flat|room|rm\.?|unit|suite)\s+[a-z0-9-]+(?:\s+(?:block|blk\.?|tower|\d{1,2}\s*\/\s*f|[a-z][a-z.'-]*)){0,6}(?:\s*,\s*(?:hong\s*kong|kowloon|new\s*territories|kln|hk|n\.?t\.?|central|admiralty|wan\s*chai|causeway\s*bay|mong\s*kok|tsim\s*sha\s*tsui|sha\s*tin|kwun\s*tong|tsuen\s*wan|tuen\s*mun|yuen\s*long|tai\s*po|tseung\s*kwan\s*o|[^,\n\r]{2,40})){0,3}/gi,
    '[ADDRESS]',
    '[ADDRESS]',
  );
  replaceCount(
    /\b\d{1,2}\s*\/\s*f\s+[a-z][a-z0-9\s.'-]{2,36}(?:court|mansion|building|bldg\.?|garden|gardens|house|plaza|heights|villa|residence|estate|tower)\b(?:\s*,\s*(?:hong\s*kong|kowloon|new\s*territories|kln|hk|n\.?t\.?|[a-z\s]{2,22}))?/gi,
    '[ADDRESS]',
    '[ADDRESS]',
  );
  replaceCount(
    /(?:香港|九龍|新界)[\u4e00-\u9fff0-9０-９A-Za-z\s]{2,40}(?:室|樓|層|座|號)/g,
    '[ADDRESS]',
    '[ADDRESS]',
  );

  // 10. 獨立 9–12 位純數字長參考／戶口號（避開含小數點的金額）
  replaceCount(/(?<![\d.,])\d{9,12}(?![\d.,])/g, '[ACCT]', '[ACCT]');

  return { text, redactions, tags: Array.from(tagSet) };
}

export const PII_TAG_LABELS: Record<string, string> = {
  '[OCTOPUS_NO]': '八達通號碼',
  '[ACCT]': '銀行帳號',
  '[CARD]': '信用卡號',
  '[HKID]': '香港身份證',
  '[PASSPORT]': '護照號碼',
  '[FPS_ID]': '轉數快識別碼',
  '[PHONE]': '電話號碼',
  '[EMAIL]': '電郵地址',
  '[NAME]': '姓名',
  '[ADDRESS]': '住址',
};

export function formatPiiTagLabel(tag: string): string {
  return PII_TAG_LABELS[tag] ?? tag.replace(/[[\]]/g, '');
}

export interface RedactedTextSegment {
  kind: 'text' | 'tag';
  value: string;
  label?: string;
}

const PII_TAG_SPLIT_RE =
  /(\[(?:OCTOPUS_NO|ACCT|CARD|HKID|PASSPORT|FPS_ID|PHONE|EMAIL|NAME|ADDRESS)\])/g;

export function splitRedactedTextSegments(text: string): RedactedTextSegment[] {
  if (!text) return [];
  const parts = text.split(PII_TAG_SPLIT_RE);
  const segments: RedactedTextSegment[] = [];
  for (const part of parts) {
    if (!part) continue;
    if (part in PII_TAG_LABELS) {
      segments.push({ kind: 'tag', value: part, label: PII_TAG_LABELS[part] });
    } else {
      segments.push({ kind: 'text', value: part });
    }
  }
  return segments;
}

export interface SensitiveScreenshotInspection {
  isSensitive: boolean;
  reasons: string[];
  redactions: number;
  tags: string[];
  redactedText: string;
}

const HIGH_RISK_CLOUD_BLOCK_TAGS = [
  '[OCTOPUS_NO]',
  '[ACCT]',
  '[HKID]',
  '[PASSPORT]',
  '[FPS_ID]',
] as const;

const UNMASKED_FULL_CARD_RE = /(?<!\d)(?:\d{4}[\s-]){3}\d{4}(?!\d)|(?<!\d)\d{13,19}(?!\d)/;

const BANK_OVERVIEW_RE =
  /(?:總結餘|總餘額|可用餘額|戶口結餘|帳戶結餘|賬戶結餘|我的餘額|綜合理財總值|存款結餘|可用信用額|總信用額|信用限額|八達通\s*(?:卡\s*)?號碼|儲蓄戶口|往來戶口|total\s+balance|available\s+balance|available\s+credit|credit\s+limit)/i;

const LABELED_MASKED_CARD_RE =
  /((?:card\s*(?:no\.?|number)|卡號)\s*[:：]?\s*)(?:[*Xx\s-]{3,}[\d*Xx\s-]*\d{4}|\d{4}[*Xx\s-]{3,}\d{4})/gi;

const FORMATTED_HK_BANK_ACCOUNT_RE =
  /(?<!\d)\d{3}[\s-]\d{3}[\s-]\d[\s-]\d{6}[\s-]\d(?!\d)|(?<!\d)\d{3}[\s-]\d{3}[\s-]\d{7,9}(?!\d)|(?<!\d)\d{3}-\d{6,9}-\d{2,3}(?!\d)|(?<!\d)\d{3}-\d{2,4}-\d{5,8}(?!\d)|(?<![\d*Xx])(?=[0-9*Xx\s-]*[*Xx])(?=[0-9*Xx\s-]*\d{2,})(?:\d{3}|[*Xx]{3})[\s-](?:\d{3}|[*Xx]{2,4})[\s-](?:[\d*Xx][\s-])?[\d*Xx]{5,9}(?:[\s-][\d*Xx]{1,3})?(?![\d*Xx])|(?:戶口號碼|銀行帳號|帳號|帳戶號碼|賬戶號碼|account\s*(?:no\.?|number))\s*[:：]?\s*[\d*Xx\s-]{8,20}/i;

const POS_RECEIPT_RE =
  /(?:找續|找贖|實收|小計|合計|服務費|桌號|機號|總人數|購買件數|subtotal|change\s+due|tax\s+invoice|單號|發票編號|收銀|cashier|tid\s*[:：]|batch\s*code|trace\s*code|approval\s*code|device\s*no)/i;

/**
 * 在任何圖片傳送至雲端 BYOK AI 前，先於本機文字層自動判斷是否為含敏感資料之銀行／電子錢包截圖。
 * 普通零售收據（例如含商戶電話、信用卡遮罩尾號 **** 1234 與小計／找續／POS 追蹤碼）不會觸發誤報攔截。
 */
export function inspectTextForSensitiveBankScreenshot(
  rawText: string,
): SensitiveScreenshotInspection {
  const redacted = redactPiiText(rawText);
  const reasons: string[] = [];
  const textWithoutMaskedCards = rawText.replace(LABELED_MASKED_CARD_RE, '$1[CARD]');
  const hasExplicitBankAccount = FORMATTED_HK_BANK_ACCOUNT_RE.test(textWithoutMaskedCards);
  const isLikelyPosReceiptWithoutBankOverview =
    POS_RECEIPT_RE.test(rawText) && !BANK_OVERVIEW_RE.test(rawText);

  for (const tag of HIGH_RISK_CLOUD_BLOCK_TAGS) {
    if (redacted.tags.includes(tag)) {
      if (tag === '[ACCT]' && isLikelyPosReceiptWithoutBankOverview && !hasExplicitBankAccount) {
        continue;
      }
      reasons.push(`含${formatPiiTagLabel(tag)}`);
    }
  }

  if (UNMASKED_FULL_CARD_RE.test(rawText)) {
    reasons.push('含完整信用卡號');
  }

  if (BANK_OVERVIEW_RE.test(rawText) && !POS_RECEIPT_RE.test(rawText)) {
    reasons.push('偵測到銀行／錢包帳戶總覽截圖');
  }

  const uniqueReasons = Array.from(new Set(reasons));
  return {
    isSensitive: uniqueReasons.length > 0,
    reasons: uniqueReasons,
    redactions: redacted.redactions,
    tags: redacted.tags,
    redactedText: redacted.text,
  };
}

/**
 * 專為銀行／信用卡 PDF 月結單文字行設計的本機去敏器：
 * - 自動過濾純個人資料頁首行（姓名、完整多行香港中英文地址、戶口/卡號標籤行、身份證行）
 * - 保留含「日期 + 金額」的真實交易明細行，並對行內殘留的卡號／戶口／電郵／電話／HKID／地址做遮蔽
 * - 回傳完整去敏對照清單（droppedEntries + modifiedEntries + summaryByCategory）供預覽介面清晰呈現
 */
export function redactStatementLinesForAi(lines: string[]): StatementRedactionResult {
  const nonEmpty: Array<{ lineNumber: number; text: string }> = [];
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i]?.trim() ?? '';
    if (trimmed) {
      nonEmpty.push({ lineNumber: i + 1, text: trimmed });
    }
  }

  // 第一階段：標記每一行是否為 PII 頁首行
  const dropCategory = new Map<number, DroppedPiiCategory>();
  for (let idx = 0; idx < nonEmpty.length; idx += 1) {
    const item = nonEmpty[idx]!;
    const looksLikeTx = TRANSACTION_LINE_HINT.test(item.text) && AMOUNT_DECIMAL_HINT.test(item.text);
    if (looksLikeTx) continue;

    const cat = classifyHeaderPiiLine(item.text);
    if (cat) {
      dropCategory.set(idx, cat);
    }
  }

  // 第二階段：上下文關聯偵測 —— 若頁首（前 30 行內）出現地址區塊，其緊鄰上方若為獨立姓名行（如 CHAN TAI MAN），一併視為姓名頁首移除
  for (let idx = 1; idx < Math.min(nonEmpty.length, 30); idx += 1) {
    if (dropCategory.get(idx) !== 'address') continue;
    const prevIdx = idx - 1;
    if (dropCategory.has(prevIdx)) continue;
    const prev = nonEmpty[prevIdx]!;
    const prevLooksLikeTx =
      TRANSACTION_LINE_HINT.test(prev.text) && AMOUNT_DECIMAL_HINT.test(prev.text);
    if (!prevLooksLikeTx && looksLikeStandaloneNameLine(prev.text)) {
      dropCategory.set(prevIdx, 'name');
    }
  }

  const sanitizedLines: string[] = [];
  const sanitizedEntries: SanitizedStatementLine[] = [];
  const droppedEntries: DroppedPiiLine[] = [];
  const modifiedEntries: ModifiedPiiLine[] = [];
  const summaryByCategory: RedactionCategorySummary = {
    address: 0,
    name: 0,
    accountCard: 0,
    contactId: 0,
  };

  let droppedHeaderLines = 0;
  let redactedTokens = 0;

  for (let idx = 0; idx < nonEmpty.length; idx += 1) {
    const item = nonEmpty[idx]!;
    const droppedCat = dropCategory.get(idx);
    if (droppedCat) {
      droppedHeaderLines += 1;
      droppedEntries.push({
        lineNumber: item.lineNumber,
        original: item.text,
        category: droppedCat,
      });
      if (droppedCat === 'address') summaryByCategory.address += 1;
      else if (droppedCat === 'name') summaryByCategory.name += 1;
      else if (droppedCat === 'account') summaryByCategory.accountCard += 1;
      else summaryByCategory.contactId += 1;
      continue;
    }

    const { text, redactions, tags } = redactPiiText(item.text);
    redactedTokens += redactions;
    if (redactions > 0) {
      modifiedEntries.push({
        lineNumber: item.lineNumber,
        original: item.text,
        sanitized: text,
        tags,
      });
      for (const tag of tags) {
        if (tag === '[ADDRESS]') summaryByCategory.address += 1;
        else if (tag === '[NAME]') summaryByCategory.name += 1;
        else if (tag === '[CARD]' || tag === '[ACCT]') summaryByCategory.accountCard += 1;
        else summaryByCategory.contactId += 1;
      }
    }
    sanitizedLines.push(text);
    sanitizedEntries.push({
      lineNumber: item.lineNumber,
      text,
      wasModified: redactions > 0,
    });
  }

  return {
    sanitizedLines,
    sanitizedEntries,
    droppedHeaderLines,
    redactedTokens,
    droppedEntries,
    modifiedEntries,
    summaryByCategory,
  };
}
