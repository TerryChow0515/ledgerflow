/**
 * 香港時區（Asia/Hong_Kong，固定 UTC+8，無夏令時間）日期與出糧日帳期計算工具。
 */

const HK_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface HkDateParts {
  year: number;
  month: number; // 1..12
  day: number; // 1..31
  monthKey: string; // 'YYYY-MM'
  dateKey: string; // 'YYYY-MM-DD'
  daysInMonth: number;
}

export interface HkBillingCycle {
  paydayOfMonth: number;
  cycleKey: string; // 對應 envelopes.month_key ('YYYY-MM')
  cycleLabel: string; // 例如 '11/07 – 12/06'
  startHkDate: string; // 'YYYY-MM-DD'
  endHkDate: string; // 'YYYY-MM-DD'
  startIso: string; // UTC ISO 起始時間
  endExclusiveIso: string; // UTC ISO 下期起始時間
  elapsedDays: number; // 本週期已過天數 (1..totalDaysInCycle)
  totalDaysInCycle: number; // 本週期總天數
  daysUntilNextPayday: number; // 距離下次出糧剩餘日數 (>= 1)
  cycleDates: string[]; // 本週期每日 'YYYY-MM-DD' 清單（供熱力圖使用）
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatYmd(year: number, month: number, day: number): string {
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

function formatMd(month: number, day: number): string {
  return `${pad2(month)}/${pad2(day)}`;
}

/**
 * 取得指定時間點在香港時區（UTC+8）的年月日資訊。
 */
export function getHkDateParts(date: Date = new Date()): HkDateParts {
  const hk = new Date(date.getTime() + HK_OFFSET_MS);
  const year = hk.getUTCFullYear();
  const month = hk.getUTCMonth() + 1;
  const day = hk.getUTCDate();
  const daysInMonth = getDaysInMonth(year, month);
  const monthKey = `${year}-${pad2(month)}`;
  const dateKey = formatYmd(year, month, day);
  return { year, month, day, monthKey, dateKey, daysInMonth };
}

export function getDaysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function buildHkBillingCycleFromStart(
  clampedPayday: number,
  startYear: number,
  startMonth: number,
  todayUtc: number,
): HkBillingCycle {
  const startDay = Math.min(clampedPayday, getDaysInMonth(startYear, startMonth));
  const nextYear = startMonth === 12 ? startYear + 1 : startYear;
  const nextMonth = startMonth === 12 ? 1 : startMonth + 1;
  const nextDay = Math.min(clampedPayday, getDaysInMonth(nextYear, nextMonth));

  const startDayUtc = Date.UTC(startYear, startMonth - 1, startDay);
  const nextPaydayUtc = Date.UTC(nextYear, nextMonth - 1, nextDay);
  const endDayUtc = nextPaydayUtc - DAY_MS;

  const endDate = new Date(endDayUtc);
  const endYear = endDate.getUTCFullYear();
  const endMonth = endDate.getUTCMonth() + 1;
  const endDay = endDate.getUTCDate();

  const totalDaysInCycle = Math.max(1, Math.round((nextPaydayUtc - startDayUtc) / DAY_MS));
  const elapsedDays = Math.max(
    1,
    Math.min(totalDaysInCycle, Math.round((todayUtc - startDayUtc) / DAY_MS) + 1),
  );
  const daysUntilNextPayday = Math.max(1, Math.round((nextPaydayUtc - todayUtc) / DAY_MS));

  const cycleDates: string[] = [];
  for (let ms = startDayUtc; ms < nextPaydayUtc; ms += DAY_MS) {
    const d = new Date(ms);
    cycleDates.push(formatYmd(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()));
  }

  const startIso = new Date(startDayUtc - HK_OFFSET_MS).toISOString();
  const endExclusiveIso = new Date(nextPaydayUtc - HK_OFFSET_MS).toISOString();
  const cycleKey = `${startYear}-${pad2(startMonth)}`;
  const cycleLabel = `${formatMd(startMonth, startDay)} – ${formatMd(endMonth, endDay)}`;

  return {
    paydayOfMonth: clampedPayday,
    cycleKey,
    cycleLabel,
    startHkDate: formatYmd(startYear, startMonth, startDay),
    endHkDate: formatYmd(endYear, endMonth, endDay),
    startIso,
    endExclusiveIso,
    elapsedDays,
    totalDaysInCycle,
    daysUntilNextPayday,
    cycleDates,
  };
}

/**
 * 依據出糧日（預設每月 7 號）計算目前所處的香港記帳週期（例如 11/07 – 12/06 或 12/07 – 01/06）。
 */
export function getHkBillingCycle(
  paydayOfMonth: number = 7,
  now: Date = new Date(),
): HkBillingCycle {
  return getHkBillingCycleByOffset(paydayOfMonth, 0, now);
}

/**
 * 依據出糧日與週期偏移量（0 = 本週期，-1 = 上一週期，-2 = 上兩週期 ...）計算香港記帳週期。
 */
export function getHkBillingCycleByOffset(
  paydayOfMonth: number = 7,
  cycleOffset: number = 0,
  now: Date = new Date(),
): HkBillingCycle {
  const clampedPayday = Math.max(1, Math.min(31, Math.trunc(paydayOfMonth)));
  const safeOffset = Math.trunc(cycleOffset);
  const hk = getHkDateParts(now);

  const thisMonthPayday = Math.min(clampedPayday, hk.daysInMonth);
  let baseStartYear: number;
  let baseStartMonth: number;

  if (hk.day >= thisMonthPayday) {
    baseStartYear = hk.year;
    baseStartMonth = hk.month;
  } else {
    baseStartYear = hk.month === 1 ? hk.year - 1 : hk.year;
    baseStartMonth = hk.month === 1 ? 12 : hk.month - 1;
  }

  const totalStartMonths = baseStartYear * 12 + (baseStartMonth - 1) + safeOffset;
  const targetStartYear = Math.floor(totalStartMonths / 12);
  const targetStartMonth = (((totalStartMonths % 12) + 12) % 12) + 1;
  const todayUtc = Date.UTC(hk.year, hk.month - 1, hk.day);

  return buildHkBillingCycleFromStart(clampedPayday, targetStartYear, targetStartMonth, todayUtc);
}

/**
 * 取得指定香港月份（'YYYY-MM'）的起始與結束（下月起始）ISO 字串。
 */
export function getHkMonthRangeIso(monthKey: string): {
  startIso: string;
  endExclusiveIso: string;
} {
  const match = /^(\d{4})-(\d{2})$/.exec(monthKey);
  if (!match) {
    throw new Error(`無效的月份鍵值: "${monthKey}"`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const startUtcMs = Date.UTC(year, month - 1, 1, 0, 0, 0, 0) - HK_OFFSET_MS;
  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  const endUtcMs = Date.UTC(nextYear, nextMonth - 1, 1, 0, 0, 0, 0) - HK_OFFSET_MS;

  return {
    startIso: new Date(startUtcMs).toISOString(),
    endExclusiveIso: new Date(endUtcMs).toISOString(),
  };
}

/**
 * 計算香港今日距離下一次出糧日的剩餘天數（最少回傳 1 天）。
 */
export function getDaysUntilNextPayday(paydayOfMonth: number, now: Date = new Date()): number {
  return getHkBillingCycle(paydayOfMonth, now).daysUntilNextPayday;
}

/**
 * 取得 TIMESTAMPTZ 在香港時區的日期鍵（'YYYY-MM-DD'）。
 */
export function getHkDateKey(isoString: string): string {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) {
    return isoString.slice(0, 10);
  }
  return getHkDateParts(date).dateKey;
}

/**
 * 將香港日期鍵（'YYYY-MM-DD'）轉為人性化分組標題（「今天」、「昨天」或「12月03日」）。
 */
export function formatHkDayGroupLabel(dateKey: string, todayDateKey?: string): string {
  const today = todayDateKey ?? getHkDateParts().dateKey;
  if (dateKey === today) return '今天';

  const todayParts = today.split('-').map(Number);
  if (todayParts.length === 3) {
    const yesterdayMs = Date.UTC(todayParts[0]!, todayParts[1]! - 1, todayParts[2]!) - DAY_MS;
    const yd = new Date(yesterdayMs);
    const yesterdayKey = formatYmd(yd.getUTCFullYear(), yd.getUTCMonth() + 1, yd.getUTCDate());
    if (dateKey === yesterdayKey) return '昨天';
  }

  const parts = dateKey.split('-').map(Number);
  if (parts.length === 3) {
    if (todayParts.length === 3 && parts[0] !== todayParts[0]) {
      return `${parts[0]}年${parts[1]}月${pad2(parts[2]!)}日`;
    }
    return `${parts[1]}月${pad2(parts[2]!)}日`;
  }
  return dateKey;
}

/**
 * 將 TIMESTAMPTZ 格式化為香港時間顯示字串（MM/DD HH:mm）。
 */
export function formatHkDateTime(isoString: string): string {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) {
    return isoString;
  }
  const hk = new Date(date.getTime() + HK_OFFSET_MS);
  const mm = pad2(hk.getUTCMonth() + 1);
  const dd = pad2(hk.getUTCDate());
  const hh = pad2(hk.getUTCHours());
  const min = pad2(hk.getUTCMinutes());
  return `${mm}/${dd} ${hh}:${min}`;
}

/**
 * 將 TIMESTAMPTZ 格式化為香港時間 HH:mm。
 */
export function formatHkTimeOnly(isoString: string): string {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  const hk = new Date(date.getTime() + HK_OFFSET_MS);
  return `${pad2(hk.getUTCHours())}:${pad2(hk.getUTCMinutes())}`;
}

/**
 * 將 UTC ISO 字串轉換為香港時區（UTC+8）的 HTML datetime-local 輸入值（'YYYY-MM-DDTHH:mm'）。
 */
export function toHkDateTimeLocalValue(isoString: string): string {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  const hk = new Date(date.getTime() + HK_OFFSET_MS);
  const year = String(hk.getUTCFullYear()).padStart(4, '0');
  const month = pad2(hk.getUTCMonth() + 1);
  const day = pad2(hk.getUTCDate());
  const hour = pad2(hk.getUTCHours());
  const minute = pad2(hk.getUTCMinutes());
  return `${year}-${month}-${day}T${hour}:${minute}`;
}

/**
 * 將香港時區（UTC+8）的 datetime-local 輸入值（'YYYY-MM-DDTHH:mm' 或 'YYYY-MM-DDTHH:mm:ss'）
 * 嚴格驗證日曆日期後，轉換為 UTC ISO 字串。拒絕任何無效或溢位日期（例如 2026-02-30T12:00）。
 */
export function fromHkDateTimeLocalValue(localValue: string): string {
  const trimmed = localValue.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(trimmed);
  if (!match) {
    throw new Error(`無效的香港本地日期時間格式: "${localValue}"`);
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] !== undefined ? Number(match[6]) : 0;

  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59 ||
    second < 0 ||
    second > 59
  ) {
    throw new Error(`無效的香港日期時間數值: "${localValue}"`);
  }

  const hkAsUtc = new Date(Date.UTC(year, month - 1, day, hour, minute, second, 0));
  if (
    Number.isNaN(hkAsUtc.getTime()) ||
    hkAsUtc.getUTCFullYear() !== year ||
    hkAsUtc.getUTCMonth() + 1 !== month ||
    hkAsUtc.getUTCDate() !== day ||
    hkAsUtc.getUTCHours() !== hour ||
    hkAsUtc.getUTCMinutes() !== minute ||
    hkAsUtc.getUTCSeconds() !== second
  ) {
    throw new Error(`無效的香港日曆日期: "${localValue}"`);
  }

  return new Date(hkAsUtc.getTime() - HK_OFFSET_MS).toISOString();
}

/**
 * 計算香港時區下一次指定每月日期（1..31，超出當月天數自動夾緊至月底）的日期鍵與剩餘天數（0 表示今天到期）。
 */
export function getNextMonthlyDayCountdown(
  dayOfMonth: number,
  now: Date = new Date(),
): { nextDateKey: string; daysUntil: number } {
  const clamped = Number.isFinite(dayOfMonth)
    ? Math.max(1, Math.min(31, Math.trunc(dayOfMonth)))
    : 1;
  const { year, month, day } = getHkDateParts(now);
  const thisMonthTargetDay = Math.min(clamped, getDaysInMonth(year, month));

  if (thisMonthTargetDay >= day) {
    return {
      nextDateKey: formatYmd(year, month, thisMonthTargetDay),
      daysUntil: thisMonthTargetDay - day,
    };
  }

  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  const nextTargetDay = Math.min(clamped, getDaysInMonth(nextYear, nextMonth));
  const todayUtcMs = Date.UTC(year, month - 1, day);
  const targetUtcMs = Date.UTC(nextYear, nextMonth - 1, nextTargetDay);

  return {
    nextDateKey: formatYmd(nextYear, nextMonth, nextTargetDay),
    daysUntil: Math.round((targetUtcMs - todayUtcMs) / DAY_MS),
  };
}

/**
 * 在指定香港記帳週期（cycle.cycleDates）內解析每月固定日期（1..31）對應的實際日期鍵（'YYYY-MM-DD'），
 * 超出該月天數會夾緊至該月最後一日；若週期內無符合日期則回傳 null。
 */
export function resolveBillingCycleDueDateKey(
  dayOfMonth: number,
  cycle: HkBillingCycle,
): string | null {
  const clamped = Number.isFinite(dayOfMonth)
    ? Math.max(1, Math.min(31, Math.trunc(dayOfMonth)))
    : 1;
  const dateSet = new Set(cycle.cycleDates);
  const seenMonths = new Set<string>();

  for (const dateKey of cycle.cycleDates) {
    const ym = dateKey.slice(0, 7);
    if (seenMonths.has(ym)) continue;
    seenMonths.add(ym);
    const parts = ym.split('-');
    const year = Number(parts[0]);
    const month = Number(parts[1]);
    if (!Number.isInteger(year) || !Number.isInteger(month)) continue;
    const candidate = formatYmd(year, month, Math.min(clamped, getDaysInMonth(year, month)));
    if (dateSet.has(candidate)) {
      return candidate;
    }
  }

  return null;
}
