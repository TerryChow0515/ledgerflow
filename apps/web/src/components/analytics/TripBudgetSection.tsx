import { useEffect, useMemo, useState } from 'react';
import { Plane, Plus, Trash2, X } from 'lucide-react';
import {
  formatForeignAmount,
  getHkDateParts,
  parseHkdStringToCents,
  type AiTransactionDraftItemDto,
  type JournalEntryDto,
} from '@ledgerflow/shared';
import { loadVault } from '../../lib/local-engine/vault-store';
import { triggerHaptic } from '../../lib/native';
import { displayHkd } from '../../lib/privacy';
import {
  buildTripQuickExpenseDraft,
  computeTripBudgetProgress,
  loadTripBudgets,
  loadVaultTripBudgets,
  saveVaultTripBudgets,
  TRIP_PRESETS,
  type TripBudgetConfig,
} from '../../lib/trip-budget';

interface TripBudgetSectionProps {
  hideAmounts: boolean;
  refreshNonce?: number;
  onQuickAddTripExpense?: (draft: AiTransactionDraftItemDto) => void;
}

const SUPPORTED_TRIP_CURRENCIES = ['JPY', 'TWD', 'KRW', 'THB', 'EUR', 'GBP', 'USD', 'CNY', 'AUD', 'SGD', 'HKD'];

function addDaysYmd(ymd: string, days: number): string {
  const ms = Date.parse(`${ymd}T00:00:00Z`);
  if (!Number.isFinite(ms)) return ymd;
  const d = new Date(ms + days * 86_400_000);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function TripBudgetSection({
  hideAmounts,
  refreshNonce = 0,
  onQuickAddTripExpense,
}: TripBudgetSectionProps) {
  const todayKey = useMemo(() => getHkDateParts().dateKey, []);
  const [trips, setTrips] = useState<TripBudgetConfig[]>(() => loadTripBudgets());
  const [entries, setEntries] = useState<JournalEntryDto[]>([]);
  const [adding, setAdding] = useState(false);

  const [name, setName] = useState('日本旅行');
  const [icon, setIcon] = useState('🇯🇵');
  const [tag, setTag] = useState('日本旅行');
  const [currency, setCurrency] = useState('JPY');
  const [budgetStr, setBudgetStr] = useState('15000');
  const [startDateKey, setStartDateKey] = useState(todayKey);
  const [endDateKey, setEndDateKey] = useState(() => addDaysYmd(todayKey, 6));
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void loadVault().then(async (v) => {
      if (!active) return;
      setEntries(v.entries);
      const syncedTrips = await loadVaultTripBudgets(v);
      if (active) setTrips(syncedTrips);
    });
    return () => {
      active = false;
    };
  }, [refreshNonce]);

  const progressList = useMemo(
    () => trips.map((t) => computeTripBudgetProgress(t, entries, todayKey)),
    [trips, entries, todayKey],
  );

  function handleApplyPreset(preset: (typeof TRIP_PRESETS)[number]) {
    setIcon(preset.icon);
    setName(preset.name);
    setTag(preset.tag);
    setCurrency(preset.currency);
    setBudgetStr(preset.defaultBudgetHkd);
    setFormError(null);
  }

  function handleSaveTrip(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    const cleanName = name.trim();
    if (!cleanName) {
      setFormError('請輸入旅行名稱');
      return;
    }
    let budgetHkdCents: number;
    try {
      budgetHkdCents = parseHkdStringToCents(budgetStr.replace(/[,$\s]/g, ''));
      if (budgetHkdCents <= 0) throw new Error();
    } catch {
      setFormError('請輸入有效的港幣預算金額');
      return;
    }
    if (endDateKey < startDateKey) {
      setFormError('回程日期不可早於出發日期');
      return;
    }

    const nextTrip: TripBudgetConfig = {
      id: `trip_${Date.now()}`,
      name: cleanName.slice(0, 32),
      icon,
      tag: tag.replace(/^#/, '').trim() || cleanName,
      currency,
      budgetHkdCents,
      startDateKey,
      endDateKey,
      createdAt: new Date().toISOString(),
    };
    const next = [nextTrip, ...trips];
    setTrips(next);
    void saveVaultTripBudgets(next);
    setAdding(false);
    triggerHaptic('success');
  }

  function handleDeleteTrip(id: string) {
    const next = trips.filter((t) => t.id !== id);
    setTrips(next);
    void saveVaultTripBudgets(next);
  }

  const fmt = (cents: number) => displayHkd(cents, hideAmounts, { hideZeroCents: true });

  return (
    <section className="ios-card space-y-3 p-4">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h3 className="flex items-center gap-1.5 text-[14px] font-bold text-[#1D1D1F] dark:text-white">
            <Plane className="h-4 w-4 text-[#007AFF] dark:text-[#0A84FF]" />
            旅行多幣種預算模式
          </h3>
          <p className="mt-0.5 text-[11px] text-[#8E8E93]">
            自動彙總指定 #標籤 或行程期間當地外幣消費，即時計算每日剩餘預算
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setAdding((v) => !v);
            setFormError(null);
          }}
          className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#007AFF]/12 px-2.5 py-1 text-[11px] font-semibold text-[#007AFF] transition active:opacity-70 dark:bg-[#0A84FF]/20 dark:text-[#0A84FF]"
        >
          {adding ? <X className="h-3 w-3" /> : <Plus className="h-3 w-3" />}
          {adding ? '取消' : '新增行程'}
        </button>
      </div>

      {adding && (
        <form
          onSubmit={handleSaveTrip}
          className="space-y-2.5 rounded-2xl bg-[#F2F2F7]/85 p-3 dark:bg-[#2C2C2E]"
        >
          <div className="flex flex-wrap gap-1.5">
            {TRIP_PRESETS.map((p) => (
              <button
                key={p.name}
                type="button"
                onClick={() => handleApplyPreset(p)}
                className={`rounded-full px-2.5 py-1 text-[11px] font-semibold transition ${
                  name === p.name
                    ? 'bg-[#007AFF] text-white dark:bg-[#0A84FF]'
                    : 'bg-white text-[#6E6E73] dark:bg-[#1C1C1E] dark:text-[#AEAEB2]'
                }`}
              >
                {p.icon} {p.name}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="mb-1 block text-[10px] font-medium text-[#6E6E73] dark:text-[#98989D]">
                行程名稱
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full rounded-xl bg-white px-2.5 py-1.5 text-[12px] font-semibold text-[#1D1D1F] outline-none dark:bg-[#1C1C1E] dark:text-white"
              />
            </div>
            <div>
              <label className="mb-1 block text-[10px] font-medium text-[#6E6E73] dark:text-[#98989D]">
                對應標籤（免 #）
              </label>
              <input
                type="text"
                value={tag}
                onChange={(e) => setTag(e.target.value)}
                className="w-full rounded-xl bg-white px-2.5 py-1.5 text-[12px] font-semibold text-[#1D1D1F] outline-none dark:bg-[#1C1C1E] dark:text-white"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="mb-1 block text-[10px] font-medium text-[#6E6E73] dark:text-[#98989D]">
                港幣總預算（HK$）
              </label>
              <input
                type="text"
                inputMode="decimal"
                value={budgetStr}
                onChange={(e) => setBudgetStr(e.target.value)}
                className="w-full rounded-xl bg-white px-2.5 py-1.5 text-[12px] font-semibold tabular-nums text-[#1D1D1F] outline-none dark:bg-[#1C1C1E] dark:text-white"
              />
            </div>
            <div>
              <label className="mb-1 block text-[10px] font-medium text-[#6E6E73] dark:text-[#98989D]">
                當地幣種
              </label>
              <select
                value={currency}
                onChange={(e) => setCurrency(e.target.value)}
                className="w-full rounded-xl bg-white px-2.5 py-1.5 text-[12px] font-semibold text-[#1D1D1F] outline-none dark:bg-[#1C1C1E] dark:text-white"
              >
                {SUPPORTED_TRIP_CURRENCIES.map((cur) => (
                  <option key={cur} value={cur}>
                    {cur}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="mb-1 block text-[10px] font-medium text-[#6E6E73] dark:text-[#98989D]">
                出發日期
              </label>
              <input
                type="date"
                value={startDateKey}
                onChange={(e) => setStartDateKey(e.target.value)}
                className="w-full rounded-xl bg-white px-2.5 py-1.5 text-[12px] text-[#1D1D1F] outline-none dark:bg-[#1C1C1E] dark:text-white"
              />
            </div>
            <div>
              <label className="mb-1 block text-[10px] font-medium text-[#6E6E73] dark:text-[#98989D]">
                回程日期
              </label>
              <input
                type="date"
                value={endDateKey}
                onChange={(e) => setEndDateKey(e.target.value)}
                className="w-full rounded-xl bg-white px-2.5 py-1.5 text-[12px] text-[#1D1D1F] outline-none dark:bg-[#1C1C1E] dark:text-white"
              />
            </div>
          </div>

          {formError && (
            <p className="text-[11px] font-medium text-[#FF3B30] dark:text-[#FF453A]">{formError}</p>
          )}

          <button
            type="submit"
            className="lf-accent-bg w-full rounded-xl py-2 text-[12px] font-bold transition active:scale-[0.98]"
          >
            建立旅行預算
          </button>
        </form>
      )}

      {progressList.length === 0 ? (
        <div className="rounded-2xl bg-[#F2F2F7]/75 px-3.5 py-4 text-center text-[12px] text-[#8E8E93] dark:bg-[#2C2C2E]/75">
          未設定旅行預算。點右上「新增行程」建立日本／台灣／歐洲預算，出遊時記帳加上 <strong className="text-[#1D1D1F] dark:text-white">#{tag}</strong> 或使用外幣即自動扣減！
        </div>
      ) : (
        <div className="space-y-2.5">
          {progressList.map((p) => {
            const barWidth = Math.min(100, Math.max(0, p.progressPct));
            return (
              <div
                key={p.trip.id}
                className="space-y-2 rounded-2xl bg-[#F2F2F7]/80 p-3 dark:bg-[#2C2C2E]"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate text-[13px] font-bold text-[#1D1D1F] dark:text-white">
                      {p.trip.icon} {p.trip.name}
                      <span className="ml-1.5 rounded-full bg-[#007AFF]/12 px-1.5 py-0.5 text-[10px] font-semibold text-[#007AFF] dark:bg-[#0A84FF]/20 dark:text-[#64D2FF]">
                        #{p.trip.tag} · {p.trip.currency}
                      </span>
                    </p>
                    <p className="mt-0.5 text-[10px] text-[#8E8E93]">
                      {p.trip.startDateKey} → {p.trip.endDateKey}（共 {p.totalDays} 日 · 已配對{' '}
                      {p.matchedEntryCount} 筆）
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {onQuickAddTripExpense && (
                      <button
                        type="button"
                        onClick={() => {
                          triggerHaptic('light');
                          onQuickAddTripExpense(buildTripQuickExpenseDraft(p.trip));
                        }}
                        className="inline-flex items-center gap-1 rounded-full bg-[#007AFF]/12 px-2.5 py-1 text-[11px] font-semibold text-[#007AFF] transition active:scale-[0.97] dark:bg-[#0A84FF]/20 dark:text-[#64D2FF]"
                      >
                        <Plus className="h-3 w-3" />
                        記 {p.trip.currency}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => handleDeleteTrip(p.trip.id)}
                      aria-label="刪除旅行預算"
                      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[#8E8E93] hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                <div className="h-2 overflow-hidden rounded-full bg-black/[0.08] dark:bg-white/[0.12]">
                  <div
                    style={{ width: `${barWidth}%` }}
                    className={`h-full rounded-full transition-colors ${
                      p.isOverBudget
                        ? 'bg-[#FF3B30] dark:bg-[#FF453A]'
                        : p.progressPct >= 80
                          ? 'bg-[#FF9500] dark:bg-[#FF9F0A]'
                          : 'bg-[#34C759] dark:bg-[#30D158]'
                    }`}
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <span className="font-semibold tabular-nums text-[#1D1D1F] dark:text-white">
                    已花 {fmt(p.spentHkdCents)} / {fmt(p.trip.budgetHkdCents)}（
                    {hideAmounts ? '••%' : `${p.progressPct}%`}）
                    {p.spentOriginalCents > 0 && p.trip.currency !== 'HKD' && !hideAmounts
                      ? ` · ${formatForeignAmount(p.spentOriginalCents, p.trip.currency)}`
                      : ''}
                  </span>
                  <span
                    className={`font-bold tabular-nums ${
                      p.isOverBudget
                        ? 'text-[#FF3B30] dark:text-[#FF453A]'
                        : 'text-[#248A3D] dark:text-[#30D158]'
                    }`}
                  >
                    {p.isOverBudget
                      ? `超支 ${fmt(Math.abs(p.remainingHkdCents))}`
                      : p.remainingDays > 0
                        ? `餘 ${p.remainingDays} 日 · 每日可花 ${fmt(p.remainingDailyHkdCents)}`
                        : `結餘 ${fmt(p.remainingHkdCents)}`}
                  </span>
                </div>

                {p.topCategories.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 pt-0.5">
                    {p.topCategories.map((c) => (
                      <span
                        key={c.name}
                        className="rounded-lg bg-white px-2 py-0.5 text-[10px] font-medium tabular-nums text-[#6E6E73] dark:bg-[#1C1C1E] dark:text-[#AEAEB2]"
                      >
                        {c.name} {fmt(c.spentHkdCents)}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
