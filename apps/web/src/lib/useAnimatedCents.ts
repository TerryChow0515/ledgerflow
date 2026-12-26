import { useEffect, useRef, useState } from 'react';
import { getHkDateKey, getHkDateParts, type JournalEntryDto } from '@ledgerflow/shared';

export interface HabitDayCell {
  dateKey: string;
  weekdayLabel: string;
  isToday: boolean;
  entryCount: number;
  status: 'logged' | 'no_spend' | 'pending_today';
}

const WEEKDAY_LABELS_ZH = ['日', '一', '二', '三', '四', '五', '六'];

function formatUtcDateKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(
    d.getUTCDate(),
  ).padStart(2, '0')}`;
}

/**
 * 計算最近 7 日（含今日，香港時區）的微打卡狀態：
 * - 有非校準記帳：'logged'（亮綠點）
 * - 過往日期無消費：'no_spend'（薄荷色正向標記）
 * - 今日尚未記帳：'pending_today'（柔光待點亮）
 */
export function computeSevenDayHabitStrip(
  entries: JournalEntryDto[],
  asOfDateKey?: string,
): HabitDayCell[] {
  let todayUtcMs: number;
  if (asOfDateKey && /^\d{4}-\d{2}-\d{2}$/.test(asOfDateKey)) {
    const [y, m, d] = asOfDateKey.split('-').map(Number);
    todayUtcMs = Date.UTC(y!, m! - 1, d!);
  } else {
    const parts = getHkDateParts();
    todayUtcMs = Date.UTC(parts.year, parts.month - 1, parts.day);
  }

  const countByDay = new Map<string, number>();
  for (const e of entries) {
    if (e.txKind === 'adjustment') continue;
    const key = getHkDateKey(e.occurredAt);
    countByDay.set(key, (countByDay.get(key) ?? 0) + 1);
  }

  const cells: HabitDayCell[] = [];
  for (let offset = 6; offset >= 0; offset -= 1) {
    const ms = todayUtcMs - offset * 86_400_000;
    const dateKey = formatUtcDateKey(ms);
    const weekday = new Date(ms).getUTCDay();
    const entryCount = countByDay.get(dateKey) ?? 0;
    const isToday = offset === 0;
    const status: HabitDayCell['status'] =
      entryCount > 0 ? 'logged' : isToday ? 'pending_today' : 'no_spend';
    cells.push({
      dateKey,
      weekdayLabel: WEEKDAY_LABELS_ZH[weekday] ?? '',
      isToday,
      entryCount,
      status,
    });
  }
  return cells;
}

const COUNTUP_PREF_KEY = 'ledgerflow-countup-enabled-v1';

export function isCountUpEnabled(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    return window.localStorage.getItem(COUNTUP_PREF_KEY) !== 'false';
  } catch {
    return true;
  }
}

export function setCountUpEnabled(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(COUNTUP_PREF_KEY, enabled ? 'true' : 'false');
  } catch {
    // ignore
  }
}

/**
 * Apple Wallet 風格整數港仙平滑滾動 Hook（360ms cubic ease-out，尊重 prefers-reduced-motion 與用戶開關）。
 */
export function useAnimatedCents(
  targetCents: number,
  disabled = false,
  durationMs = 360,
): number {
  const [displayCents, setDisplayCents] = useState(targetCents);
  const currentRef = useRef(targetCents);

  useEffect(() => {
    const prefersReduced =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (disabled || !isCountUpEnabled() || prefersReduced || typeof requestAnimationFrame === 'undefined') {
      currentRef.current = targetCents;
      setDisplayCents(targetCents);
      return;
    }

    const from = currentRef.current;
    const delta = targetCents - from;
    if (delta === 0) return;

    let rafId = 0;
    const startTs = performance.now();

    const step = (now: number) => {
      const progress = Math.min(1, (now - startTs) / durationMs);
      const eased = 1 - Math.pow(1 - progress, 3);
      const next = progress >= 1 ? targetCents : Math.round(from + delta * eased);
      currentRef.current = next;
      setDisplayCents(next);
      if (progress < 1) {
        rafId = requestAnimationFrame(step);
      }
    };

    rafId = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(rafId);
    };
  }, [targetCents, disabled, durationMs]);

  return displayCents;
}
