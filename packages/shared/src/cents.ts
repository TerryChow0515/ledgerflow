/**
 * 嚴格整數「分 / 仙」(cents) 工具模組
 * 紅線原則：所有金額均以整數 cents (BIGINT) 處理，嚴禁使用浮點數做帳務加減或轉換。
 */

/**
 * 將資料庫回傳的 BIGINT（字串 / bigint / number）安全轉為整數 cents。
 */
export function toSafeCents(value: string | number | bigint | null | undefined): number {
  if (value === null || value === undefined) {
    return 0;
  }
  if (typeof value === 'bigint') {
    const num = Number(value);
    if (!Number.isSafeInteger(num)) {
      throw new RangeError(`金額超出安全整數範圍: ${value.toString()}`);
    }
    return num;
  }
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) {
      throw new RangeError(`金額必須為安全整數 (cents): ${value}`);
    }
    return value;
  }
  const trimmed = value.trim();
  if (!/^-?\d+$/.test(trimmed)) {
    throw new Error(`無效的整數金額字串: "${value}"`);
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed)) {
    throw new RangeError(`金額超出安全整數範圍: "${value}"`);
  }
  return parsed;
}

/**
 * 將用戶或 iOS 捷徑傳入的港幣金額（例如 "HK$45.50"、"HKD 1,234.5"、"$64"、"45.50元" 或數字 45.5）
 * 徹底清洗貨幣符號、千分位逗號與空白後，以純字串切分轉為整數 cents，絕不使用 parseFloat * 100。
 */
export function parseHkdStringToCents(input: string | number): number {
  if (typeof input === 'number') {
    if (Number.isFinite(input) && Math.abs(input) >= 1e21) {
      throw new RangeError(`金額超出安全範圍: "${String(input)}"`);
    }
  }

  const rawStr =
    typeof input === 'number'
      ? Number.isFinite(input)
        ? input.toFixed(2)
        : ''
      : input;

  const cleaned = rawStr
    .normalize('NFKC')
    .replace(/[\u200B-\u200D\uFEFF\u00A0\u3000\s]+/g, '')
    .replace(/^(HKD|HK\$|HK|CNY|RMB|USD|\$|¥|￥)+/gi, '')
    .replace(/(HKD|HK\$|元|蚊|圓|港幣|港元)+$/gi, '')
    .replace(/,/g, '')
    .trim();

  if (cleaned === '') {
    throw new Error('金額不可為空');
  }

  if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)[eE][+-]?\d+$/.test(cleaned)) {
    throw new Error(`不支援科學記號金額格式: "${String(input)}"`);
  }

  const match = /^([+-])?(\d+)(?:\.(\d+))?$/.exec(cleaned);
  if (!match) {
    throw new Error(`無效的港幣金額格式: "${String(input)}"`);
  }

  const sign = match[1] === '-' ? -1 : 1;
  const wholePart = match[2] ?? '0';
  const fracRaw = match[3] ?? '';

  if (wholePart.length > 13) {
    throw new RangeError(`金額超出安全範圍: "${String(input)}"`);
  }

  // 若輸入超過兩位小數（例如計算機除法 10/3 -> 3.3333），取前兩位並按第 3 位整數四捨五入
  let fracCents: number;
  let carry = 0;
  if (fracRaw.length <= 2) {
    fracCents = Number(fracRaw.padEnd(2, '0'));
  } else {
    const firstTwo = Number(fracRaw.slice(0, 2));
    const thirdDigit = Number(fracRaw[2]);
    const rounded = thirdDigit >= 5 ? firstTwo + 1 : firstTwo;
    if (rounded >= 100) {
      carry = 1;
      fracCents = 0;
    } else {
      fracCents = rounded;
    }
  }

  const wholeCents = (Number(wholePart) + carry) * 100;
  const total = sign * (wholeCents + fracCents);

  if (!Number.isSafeInteger(total)) {
    throw new RangeError(`金額超出安全範圍: "${String(input)}"`);
  }

  return total;
}

/**
 * 將整數 cents 格式化為可編輯的小數字串（例如 5850 -> "58.50"）。
 */
export function centsToDecimalString(cents: number): string {
  const safe = toSafeCents(cents);
  const sign = safe < 0 ? '-' : '';
  const abs = Math.abs(safe);
  const whole = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, '0');
  return `${sign}${whole}.${frac}`;
}

/**
 * 將整數 cents 格式化為香港顯示格式（例如 5850 -> "HK$58.50"）。
 */
export function formatHkd(
  cents: number,
  options?: {
    showPrefix?: boolean;
    showSign?: boolean;
    hideZeroCents?: boolean;
  },
): string {
  const safe = toSafeCents(cents);
  const showPrefix = options?.showPrefix ?? true;
  const showSign = options?.showSign ?? false;
  const hideZeroCents = options?.hideZeroCents ?? false;

  const isNegative = safe < 0;
  const abs = Math.abs(safe);
  const whole = Math.floor(abs / 100);
  const frac = abs % 100;

  const wholeFormatted = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const fracPart = hideZeroCents && frac === 0 ? '' : `.${String(frac).padStart(2, '0')}`;
  const prefix = showPrefix ? 'HK$' : '$';
  const signStr = isNegative ? '-' : showSign && safe > 0 ? '+' : '';

  return `${signStr}${prefix}${wholeFormatted}${fracPart}`;
}

/**
 * 純整數除法：向下取整（支援負數，例如 Math.floor(-101 / 2) === -51）。
 */
export function floorDivInt(numerator: number, denominator: number): number {
  const n = toSafeCents(numerator);
  const d = toSafeCents(denominator);
  if (d <= 0) {
    throw new RangeError('分母必須為正整數');
  }
  return Math.floor(n / d);
}

/**
 * 純整數判斷新金額是否較舊金額上漲超過 thresholdPercent%（例如 5% -> 105/100）。
 */
export function isIncreaseOverPercent(
  currentCents: number,
  previousCents: number,
  thresholdPercent: number,
): boolean {
  const curr = toSafeCents(currentCents);
  const prev = toSafeCents(previousCents);
  if (prev <= 0) {
    return false;
  }
  return BigInt(curr) * 100n > BigInt(prev) * BigInt(100 + thresholdPercent);
}
