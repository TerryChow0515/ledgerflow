import { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, CreditCard, Plus, Trash2 } from 'lucide-react';
import { getHkDateParts, parseHkdStringToCents, type AccountDto, type JournalEntryDto } from '@ledgerflow/shared';
import {
  computeCardSpendGoalProgress,
  loadCardSpendGoals,
  saveCardSpendGoals,
  type CardSpendGoal,
} from '../../lib/card-spend-goals';
import { loadVault } from '../../lib/local-engine/vault-store';
import { displayHkd } from '../../lib/privacy';

interface CardSpendGoalsCardProps {
  hideAmounts: boolean;
  refreshNonce?: number;
}

function addDaysKey(baseKey: string, deltaDays: number): string {
  const [y, m, d] = baseKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d!) + deltaDays * 86_400_000);
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(
    dt.getUTCDate(),
  ).padStart(2, '0')}`;
}

export function CardSpendGoalsCard({ hideAmounts, refreshNonce = 0 }: CardSpendGoalsCardProps) {
  const [goals, setGoals] = useState<CardSpendGoal[]>(() => loadCardSpendGoals());
  const [accounts, setAccounts] = useState<AccountDto[]>([]);
  const [entries, setEntries] = useState<JournalEntryDto[]>([]);
  const [adding, setAdding] = useState(false);

  const todayKey = useMemo(() => {
    const p = getHkDateParts();
    return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
  }, []);

  const [accountId, setAccountId] = useState('');
  const [title, setTitle] = useState('');
  const [targetStr, setTargetStr] = useState('8000');
  const [startDate, setStartDate] = useState(todayKey);
  const [endDate, setEndDate] = useState(() => addDaysKey(todayKey, 90));
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void loadVault().then((vault) => {
      if (!active) return;
      setAccounts(vault.accounts);
      setEntries(vault.entries);
      const firstCard = vault.accounts.find((a) => a.kind === 'liability' && a.isActive);
      if (firstCard) {
        setAccountId((prev) => prev || firstCard.id);
      }
    });
    return () => {
      active = false;
    };
  }, [refreshNonce]);

  const creditCards = useMemo(
    () => accounts.filter((a) => a.kind === 'liability' && a.isActive),
    [accounts],
  );

  const progressList = useMemo(
    () => goals.map((g) => computeCardSpendGoalProgress(g, entries, accounts, todayKey)),
    [goals, entries, accounts, todayKey],
  );

  function handleAddGoal(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!accountId) {
      setError('請先於「帳本 → 帳戶」建立信用卡帳戶');
      return;
    }
    let targetCents = 0;
    try {
      targetCents = parseHkdStringToCents(targetStr);
    } catch {
      targetCents = 0;
    }
    if (targetCents <= 0) {
      setError('請輸入有效目標簽帳額');
      return;
    }
    if (!startDate || !endDate || endDate < startDate) {
      setError('結束日期不可早於開始日期');
      return;
    }
    const cardName = creditCards.find((c) => c.id === accountId)?.name ?? '信用卡';
    const nextGoal: CardSpendGoal = {
      id: `csg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      accountId,
      title: title.trim() || `${cardName} 簽帳目標`,
      targetCents,
      startDate,
      endDate,
      subtractRefunds: true,
    };
    const next = [nextGoal, ...goals];
    setGoals(next);
    saveCardSpendGoals(next);
    setTitle('');
    setAdding(false);
  }

  function handleRemoveGoal(id: string) {
    const next = goals.filter((g) => g.id !== id);
    setGoals(next);
    saveCardSpendGoals(next);
  }

  return (
    <section className="ios-card space-y-3 p-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] bg-[#5856D6]/12 text-[#5856D6] dark:bg-[#5E5CE6]/20 dark:text-[#A5A4FF]">
            <CreditCard className="h-4 w-4" />
          </span>
          <div>
            <h3 className="text-[14px] font-bold text-[#1D1D1F] dark:text-white">
              信用卡迎新／免年費簽帳進度
            </h3>
            <p className="text-[11px] text-[#8E8E93]">
              自動由帳本計算指定期間內信用卡累積簽帳
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setAdding((v) => !v)}
          className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#007AFF]/12 px-2.5 py-1 text-[11px] font-semibold text-[#007AFF] transition active:scale-95 dark:bg-[#0A84FF]/20 dark:text-[#64D2FF]"
        >
          <Plus className="h-3.5 w-3.5" />
          {adding ? '取消' : '新增'}
        </button>
      </div>

      {adding && (
        <form
          onSubmit={handleAddGoal}
          className="space-y-2.5 rounded-2xl bg-[#F2F2F7]/80 p-3 text-xs animate-fade-in dark:bg-black/35"
        >
          <div className="grid grid-cols-2 gap-2">
            <select
              aria-label="選擇信用卡"
              value={accountId}
              onChange={(e) => setAccountId(e.target.value)}
              className="rounded-xl border border-black/[0.08] bg-white px-2.5 py-2 text-xs font-semibold text-[#1D1D1F] outline-none dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white"
            >
              {creditCards.length === 0 ? (
                <option value="">暫無信用卡帳戶</option>
              ) : (
                creditCards.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))
              )}
            </select>
            <input
              type="text"
              inputMode="decimal"
              value={targetStr}
              onChange={(e) => setTargetStr(e.target.value)}
              placeholder="目標金額 HK$"
              className="rounded-xl border border-black/[0.08] bg-white px-2.5 py-2 text-right text-xs font-bold tabular-nums text-[#1D1D1F] outline-none dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white"
            />
          </div>
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="目標名稱（例：HSBC Red 迎新簽帳 / 免年費）"
            className="w-full rounded-xl border border-black/[0.08] bg-white px-2.5 py-2 text-xs text-[#1D1D1F] outline-none dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white"
          />
          <div className="grid grid-cols-2 gap-2">
            <label className="space-y-1 text-[10px] text-[#8E8E93]">
              <span>開始日期</span>
              <input
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="w-full rounded-xl border border-black/[0.08] bg-white px-2 py-1.5 text-xs text-[#1D1D1F] outline-none dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white"
              />
            </label>
            <label className="space-y-1 text-[10px] text-[#8E8E93]">
              <span>截止日期</span>
              <input
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="w-full rounded-xl border border-black/[0.08] bg-white px-2 py-1.5 text-xs text-[#1D1D1F] outline-none dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white"
              />
            </label>
          </div>
          {error && <p className="text-[11px] font-medium text-[#FF3B30] dark:text-[#FF453A]">{error}</p>}
          <button
            type="submit"
            className="lf-accent-cta w-full rounded-xl py-2 text-xs font-bold transition active:scale-[0.98]"
          >
            儲存簽帳目標
          </button>
        </form>
      )}

      {progressList.length === 0 ? (
        <p className="py-2 text-center text-[11px] text-[#8E8E93]">
          暫未設定迎新或免年費目標，點擊右上角「新增」即時追蹤。
        </p>
      ) : (
        <div className="space-y-2.5">
          {progressList.map((item) => (
            <div
              key={item.goal.id}
              className="rounded-2xl bg-[#F2F2F7]/75 p-3 dark:bg-black/30"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate text-[13px] font-bold text-[#1D1D1F] dark:text-white">
                    {item.goal.title}
                  </p>
                  <p className="text-[11px] text-[#8E8E93]">
                    {item.accountName} · {item.goal.startDate.slice(5)} 至 {item.goal.endDate.slice(5)}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => handleRemoveGoal(item.goal.id)}
                  aria-label={`刪除 ${item.goal.title}`}
                  className="rounded-full p-1 text-[#8E8E93] transition hover:text-[#FF3B30] active:scale-90"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>

              <div className="mt-2 flex items-baseline justify-between text-[12px] tabular-nums">
                <span className="font-bold text-[#1D1D1F] dark:text-white">
                  {displayHkd(item.spentCents, hideAmounts, { hideZeroCents: true })}
                  <span className="font-normal text-[#8E8E93]">
                    {' / '}
                    {displayHkd(item.goal.targetCents, hideAmounts, { hideZeroCents: true })}
                  </span>
                </span>
                <span
                  className={`font-bold ${
                    item.isCompleted
                      ? 'text-[#34C759] dark:text-[#30D158]'
                      : item.isExpired
                        ? 'text-[#FF3B30] dark:text-[#FF453A]'
                        : 'text-[#5856D6] dark:text-[#A5A4FF]'
                  }`}
                >
                  {item.progressPct}%
                </span>
              </div>

              <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[#767680]/15 dark:bg-[#767680]/30">
                <div
                  className={`h-full rounded-full transition-colors duration-300 ${
                    item.isCompleted
                      ? 'bg-[#34C759] dark:bg-[#30D158]'
                      : item.isExpired
                        ? 'bg-[#FF3B30] dark:bg-[#FF453A]'
                        : 'bg-[#5856D6] dark:bg-[#A5A4FF]'
                  }`}
                  style={{ width: `${item.progressPct}%` }}
                />
              </div>

              <p className="mt-1.5 flex items-center gap-1 text-[11px] tabular-nums text-[#6E6E73] dark:text-[#AEAEB2]">
                {item.isCompleted ? (
                  <>
                    <CheckCircle2 className="h-3.5 w-3.5 text-[#34C759] dark:text-[#30D158]" />
                    <span className="font-semibold text-[#248A3D] dark:text-[#30D158]">
                      已達標！恭喜完成簽帳門檻
                    </span>
                  </>
                ) : item.isExpired ? (
                  <span className="text-[#FF3B30] dark:text-[#FF453A]">
                    已過截止日期（尚差 {displayHkd(item.remainingCents, hideAmounts, { hideZeroCents: true })}）
                  </span>
                ) : (
                  <span>
                    尚差 {displayHkd(item.remainingCents, hideAmounts, { hideZeroCents: true })} · 剩 {item.daysLeft} 日
                    {item.daysLeft > 0
                      ? `（約 ${displayHkd(item.dailyNeededCents, hideAmounts, { hideZeroCents: true })}/日）`
                      : ''}
                  </span>
                )}
              </p>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
