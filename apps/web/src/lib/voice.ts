/**
 * 粵語本機語音記帳文字解析器（純本機零 AI、配合 Web Speech API zh-HK 或鍵盤聽寫）。
 * 支援單筆及一句多筆：
 * - 「午飯五十二蚊」 -> 支出 午飯 HK$52
 * - 「喺百佳買餸三百四十二」 -> 支出 百佳買餸 HK$342
 * - 「的士一百二」 -> 支出 的士 HK$120
 * - 「收到人工三萬蚊」 -> 收入 人工 HK$30,000
 * - 「食飯 55 膠紙 15」 -> 拆為 2 筆：[食飯 HK$55, 膠紙 HK$15]
 * - 「早餐 38.5，搭港鐵 12」 -> 拆為 2 筆：[早餐 HK$38.50, 搭港鐵 HK$12]
 */

const CN_DIGITS: Record<string, number> = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  兩: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

/**
 * 解析中文／廣東話口語數字，含簡稱如「一百二」= 120、「兩千五」= 2500、「八個半」= 8.5、「三萬」= 30000。
 */
export function parseCantoneseNumber(raw: string): number | null {
  const s = raw.trim();
  if (!s) return null;

  // 處理「X個半」/「X蚊半」（例：八個半 = 8.5，十二蚊半 = 12.5）
  const halfMatch = /^([零〇一二兩两三四五六七八九十百千萬万]+)(?:個|蚊|元)半$/.exec(s);
  if (halfMatch?.[1]) {
    const base = parseCantoneseNumber(halfMatch[1]);
    return base !== null ? base + 0.5 : null;
  }

  // 處理「點」小數（例：十五點五 = 15.5）
  if (s.includes('點') || s.includes('点')) {
    const [intPart, decPart] = s.split(/[點点]/);
    const intVal = intPart ? parseCantoneseNumber(intPart) : 0;
    if (intVal === null || !decPart) return null;
    let decStr = '';
    for (const ch of decPart) {
      if (ch in CN_DIGITS) decStr += String(CN_DIGITS[ch]);
      else return null;
    }
    if (!decStr) return null;
    return Number(`${intVal}.${decStr}`);
  }

  let total = 0;
  let section = 0;
  let num = 0;
  let seen = false;
  let lastUnit = 0;

  for (const ch of s) {
    if (ch in CN_DIGITS) {
      num = CN_DIGITS[ch]!;
      seen = true;
    } else if (ch === '十') {
      section += (num === 0 && !seen ? 1 : num || 1) * 10;
      num = 0;
      lastUnit = 10;
      seen = true;
    } else if (ch === '百') {
      section += (num || 1) * 100;
      num = 0;
      lastUnit = 100;
      seen = true;
    } else if (ch === '千') {
      section += (num || 1) * 1000;
      num = 0;
      lastUnit = 1000;
      seen = true;
    } else if (ch === '萬' || ch === '万') {
      total += (section + num) * 10000;
      section = 0;
      num = 0;
      lastUnit = 10000;
      seen = true;
    } else {
      return null;
    }
  }
  if (!seen) return null;

  // 廣東話口語省略尾單位：例「一百二」= 120、「兩千五」= 2500、「三萬五」= 35000
  if (num > 0 && lastUnit >= 100 && !s.includes('零') && !s.includes('〇')) {
    const tail = num * (lastUnit / 10);
    return total + section + tail;
  }

  return total + section + num;
}

export interface ParsedVoiceEntry {
  amountText: string | null;
  merchantName: string;
}

export interface ParsedVoiceBatchItem {
  txKind: 'expense' | 'income';
  merchantName: string;
  amountCents: number;
  amountText: string;
  suggestedCategoryHint: string | null;
  aaReceivables?: Array<{ payerName: string; amountCents: number }>;
}

const INCOME_KEYWORDS = [
  '收到',
  '出糧',
  '人工',
  '薪金',
  '花紅',
  '獎金',
  '股息',
  '利息',
  '退稅',
  '收入',
  '入帳',
  '收返',
  '還返',
  '利是',
];

const CATEGORY_HINTS: Array<{ keywords: string[]; category: string }> = [
  {
    keywords: [
      '午飯',
      '午餐',
      '早餐',
      '晚餐',
      '晚飯',
      '食飯',
      '茶記',
      '譚仔',
      '咖啡',
      '奶茶',
      '麥當勞',
      '外賣',
      '甜品',
      '飲茶',
      '宵夜',
      '麵包',
      '壽司',
      '拉麵',
      '燒肉',
      '火鍋',
      'cafe',
      'coffee',
      '餐廳',
      '飯',
      '麵',
    ],
    category: '餐飲',
  },
  {
    keywords: ['地鐵', '港鐵', 'mtr', '巴士', '小巴', '的士', 'uber', '渡輪', '搭車', '交通', '八達通', '油費', '泊車'],
    category: '交通',
  },
  {
    keywords: ['百佳', '惠康', 'donki', '超市', '買餸', '膠紙', '紙巾', '日用', '洗頭水', '牙膏', '萬寧', '屈臣氏', 'ikea'],
    category: '日常',
  },
  {
    keywords: ['戲飛', '電影', '遊戲', '唱k', '酒吧', '娛樂', '波', '旅行'],
    category: '娛樂',
  },
  {
    keywords: ['水費', '電費', '煤氣', '電話費', '上網', '寬頻', '租金', '交租', '管理費', '保險', '帳單', '訂閱', 'netflix', 'spotify', 'disney+', 'icloud'],
    category: '訂閱',
  },
  {
    keywords: ['睇醫生', '診所', '藥房', '買藥', '牙醫', '醫療', '體檢', '保健'],
    category: '醫療',
  },
];

function cleanMerchantLabel(raw: string): string {
  return raw
    .replace(/^(?:喺|係|去|同|跟|用|幫|買咗|買左|食咗|食左|使咗|使左|洗咗|洗左|俾咗|俾左|收到|收返|入帳|交咗|交左|搭咗|搭左)+/g, '')
    .replace(/(?:買咗|買左|食咗|食左|使咗|使左|洗咗|洗左|俾咗|俾左|用咗|用左|咗|左)/g, '')
    .replace(/^[\s,，、。;；:：+＋\-－]+|[\s,，、。;；:：+＋\-－]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function guessCategoryHint(text: string): string | null {
  const lower = text.toLowerCase();
  for (const rule of CATEGORY_HINTS) {
    if (rule.keywords.some((kw) => lower.includes(kw))) {
      return rule.category;
    }
  }
  return null;
}

function detectTxKind(rawSegment: string): 'expense' | 'income' {
  return INCOME_KEYWORDS.some((kw) => rawSegment.includes(kw)) ? 'income' : 'expense';
}

/**
 * v7.4: 偵測粵語一句話 AA 拆帳（例如「同阿明食拉麵 240 AA」或「同小明、阿強食飯 300 夾錢」）。
 */
export function parseCantoneseAaSplit(
  rawSegment: string,
  totalCents: number,
): { aaReceivables: Array<{ payerName: string; amountCents: number }>; cleanedSegment: string } | null {
  if (totalCents <= 0) return null;
  const aaTriggerRe = /(?:AA制|AA|夾錢|拆帳|平分|均分)/i;
  if (!aaTriggerRe.test(rawSegment)) return null;

  let cleanedSegment = rawSegment.replace(aaTriggerRe, ' ').trim();

  // 嘗試抽取「同 XXX 食/去/買/飲/睇/玩/唱」中的朋友名稱
  const withPeopleRe = /(?:^|[\s,，])(?:同|跟|和)([^\d\s食去買飲睇玩唱搭打俾比]{1,12}?)(?=(?:食|去|買|飲|睇|玩|唱|搭|打|一齊|\s|$))/;
  const peopleMatch = withPeopleRe.exec(cleanedSegment);
  let payers: string[] = [];

  if (peopleMatch?.[1]) {
    const rawNames = peopleMatch[1].trim();
    payers = rawNames
      .split(/[、,，同和跟與&]+/)
      .map((n) => n.trim())
      .filter((n) => n.length >= 1 && n.length <= 8);
    cleanedSegment = cleanedSegment.replace(peopleMatch[0], ' ').trim();
  }

  if (payers.length === 0) {
    payers = ['朋友'];
  }

  const totalPeople = payers.length + 1; // 包括自己
  const perPersonCents = Math.round(totalCents / totalPeople);
  if (perPersonCents <= 0) return null;

  return {
    aaReceivables: payers.map((payerName) => ({
      payerName,
      amountCents: perPersonCents,
    })),
    cleanedSegment,
  };
}

function parseSingleSegment(segment: string): ParsedVoiceBatchItem | null {
  const cleaned = segment.normalize('NFKC').trim();
  if (!cleaned) return null;

  const txKind = detectTxKind(cleaned);

  // 1. 阿拉伯數字（如 55、38.5、HK$120、64蚊）；略過無幣種前綴之百分比／折數／倍數（如 50%、8折、10倍）
  const digitRe = /(HK\$|\$|港幣|港元)?\s*(\d+(?:\.\d{1,2})?)\s*(蚊半|個半|蚊雞|蚊紙|蚊|元|個|毫|HKD)?/gi;
  let dm: RegExpExecArray | null;
  while ((dm = digitRe.exec(cleaned)) !== null) {
    const hasCurrencyPrefix = Boolean(dm[1]);
    const hasMoneySuffix = Boolean(dm[3]);
    const trailing = cleaned.slice(dm.index + dm[0].length);
    if (!hasCurrencyPrefix && !hasMoneySuffix && /^\s*(?:%|％|percent|折|倍|成|號)/i.test(trailing)) {
      continue;
    }
    if (dm[2]) {
      let val = Number(dm[2]);
      if (dm[0].includes('半')) val += 0.5;
      const cents = Math.round(val * 100);
      if (cents > 0) {
        const withoutNum = `${cleaned.slice(0, dm.index)} ${cleaned.slice(dm.index + dm[0].length)}`;
        const aa = txKind === 'expense' ? parseCantoneseAaSplit(withoutNum, cents) : null;
        const merchant =
          cleanMerchantLabel(aa ? aa.cleanedSegment : withoutNum) ||
          (txKind === 'income' ? '收入' : '消費');
        return {
          txKind,
          merchantName: merchant,
          amountCents: cents,
          amountText: Number.isInteger(val) ? String(val) : val.toFixed(2),
          suggestedCategoryHint: txKind === 'expense' ? guessCategoryHint(cleaned) : null,
          aaReceivables: aa?.aaReceivables,
        };
      }
    }
  }

  // 2. 中文／廣東話數字（須以一～九或十開頭，避免誤把「百佳」「萬寧」「千色」當作金額）
  const cnRe = /([一二兩两三四五六七八九十][零〇一二兩两三四五六七八九十百千萬万]*(?:(?:個|蚊|元)半|[點点][零〇一二兩两三四五六七八九]+)?)\s*(?:蚊雞|蚊紙|蚊|元|個|毫)?/;
  const cm = cnRe.exec(cleaned);
  if (cm?.[1]) {
    const val = parseCantoneseNumber(cm[1]);
    if (val !== null && val > 0) {
      const cents = Math.round(val * 100);
      const withoutNum = cleaned.replace(cm[0], ' ');
      const aa = txKind === 'expense' ? parseCantoneseAaSplit(withoutNum, cents) : null;
      const merchant =
        cleanMerchantLabel(aa ? aa.cleanedSegment : withoutNum) ||
        (txKind === 'income' ? '收入' : '消費');
      return {
        txKind,
        merchantName: merchant,
        amountCents: cents,
        amountText: Number.isInteger(val) ? String(val) : val.toFixed(2),
        suggestedCategoryHint: txKind === 'expense' ? guessCategoryHint(cleaned) : null,
        aaReceivables: aa?.aaReceivables,
      };
    }
  }

  return null;
}

/**
 * 支援一句拆多筆的純本機廣東話語音批次解析器：
 * 例：「食飯 55 膠紙 15」 -> 2 筆
 * 例：「午飯五十二蚊，的士一百二」 -> 2 筆
 * 例：「早餐 38 咖啡 42 同埋 巴士 12」 -> 3 筆
 */
export function parseCantoneseVoiceBatch(transcript: string): ParsedVoiceBatchItem[] {
  const normalized = transcript.normalize('NFKC').trim();
  if (!normalized) return [];

  // 先用標點、換行、連接詞切分（保留「、」以便解析「同小明、阿強食飯 300 AA」多人群組）
  const roughParts = normalized
    .split(/[\n\r,，。;；]+|(?:同埋|仲有|加埋|另外|然後|跟住)/g)
    .map((p) => p.trim())
    .filter(Boolean);

  const items: ParsedVoiceBatchItem[] = [];
  // 每個片段內可能連續講多筆（如「食飯 55 膠紙 15」或「午飯五十二蚊 搭車八蚊」）
  // 注意：中文數字必須以「一～九／十」開頭，避免「百佳」「萬寧」內的「百」「萬」被誤切
  const multiTokenRe =
    /([^\d一二兩两三四五六七八九十]+?(?:(?:HK\$|\$|港幣)?\s*\d+(?:\.\d{1,2})?\s*(?:蚊半|個半|蚊雞|蚊紙|蚊|元|個|毫|HKD)?|[一二兩两三四五六七八九十][零〇一二兩两三四五六七八九十百千萬万]*(?:(?:個|蚊|元)半|[點点][零〇一二兩两三四五六七八九]+)?\s*(?:蚊雞|蚊紙|蚊|元|個|毫)?))/gi;

  for (const part of roughParts) {
    const subMatches: string[] = [];
    let m: RegExpExecArray | null;
    multiTokenRe.lastIndex = 0;
    while ((m = multiTokenRe.exec(part)) !== null) {
      if (m[1]?.trim()) subMatches.push(m[1].trim());
    }

    if (subMatches.length >= 2) {
      for (const sub of subMatches) {
        const parsed = parseSingleSegment(sub);
        if (parsed) items.push(parsed);
      }
      continue;
    }

    const single = parseSingleSegment(part);
    if (single) items.push(single);
  }

  return items;
}

/**
 * 單筆快捷入口相容包裝（供 QuickEntryModal 內建麥克風使用）。
 */
export function parseCantoneseVoiceInput(transcript: string): ParsedVoiceEntry {
  const batch = parseCantoneseVoiceBatch(transcript);
  if (batch.length > 0) {
    return {
      amountText: batch[0]!.amountText,
      merchantName: batch[0]!.merchantName,
    };
  }
  return {
    amountText: null,
    merchantName: transcript.normalize('NFKC').trim(),
  };
}
