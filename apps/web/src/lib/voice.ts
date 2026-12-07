/**
 * 粵語語音記帳文字解析器（配合 Web Speech API zh-HK）。
 * 支援例如：「譚仔 64 蚊」、「搭地鐵 15.5」、「買零食三十二蚊」、「Patsy 食飯 280」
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

function parseChineseInt(raw: string): number | null {
  let total = 0;
  let section = 0;
  let num = 0;
  let seen = false;

  for (const ch of raw) {
    if (ch in CN_DIGITS) {
      num = CN_DIGITS[ch]!;
      seen = true;
    } else if (ch === '十') {
      section += (num === 0 && !seen ? 1 : num || 1) * 10;
      num = 0;
      seen = true;
    } else if (ch === '百') {
      section += (num || 1) * 100;
      num = 0;
      seen = true;
    } else if (ch === '千') {
      section += (num || 1) * 1000;
      num = 0;
      seen = true;
    } else if (ch === '萬' || ch === '万') {
      total += (section + num) * 10000;
      section = 0;
      num = 0;
      seen = true;
    } else {
      return null;
    }
  }
  if (!seen) return null;
  return total + section + num;
}

export interface ParsedVoiceEntry {
  amountText: string | null;
  merchantName: string;
}

export function parseCantoneseVoiceInput(transcript: string): ParsedVoiceEntry {
  const cleaned = transcript.normalize('NFKC').trim();

  // 1. 優先匹配阿拉伯數字（例如 64、58.5、120蚊、HK$45）
  const digitMatch = /(?:HK\$|\$|港幣)?\s*(\d+(?:\.\d{1,2})?)\s*(?:蚊|元|蚊雞|蚊紙|個|毫|HKD)?/i.exec(cleaned);
  if (digitMatch?.[1]) {
    const merchant = cleaned
      .replace(digitMatch[0], ' ')
      .replace(/(?:買咗|買左|食咗|食左|使咗|使左|洗咗|洗左|俾咗|俾左|用咗|用左|咗|左)/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    return {
      amountText: digitMatch[1],
      merchantName: merchant || cleaned,
    };
  }

  // 2. 匹配中文數字（例如「三十二蚊」、「一百五十元」）
  const cnMatch = /([零〇一二兩两三四五六七八九十百千萬万]+)\s*(?:蚊|元|個|蚊雞)?/.exec(cleaned);
  if (cnMatch?.[1]) {
    const val = parseChineseInt(cnMatch[1]);
    if (val !== null && val > 0) {
      const merchant = cleaned
        .replace(cnMatch[0], ' ')
        .replace(/(?:買咗|買左|食咗|食左|使咗|使左|洗咗|洗左|俾咗|俾左|用咗|用左|咗|左)/g, '')
        .replace(/\s+/g, ' ')
        .trim();
      return {
        amountText: String(val),
        merchantName: merchant || cleaned,
      };
    }
  }

  return {
    amountText: null,
    merchantName: cleaned,
  };
}
