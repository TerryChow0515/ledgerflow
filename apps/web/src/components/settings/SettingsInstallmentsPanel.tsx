import { useEffect, useMemo, useState } from 'react';
import { CalendarRange, CheckCircle2, Play, Plus, Trash2 } from 'lucide-react';
import {
  parseHkdStringToCents,
  type SettingsResponseDto,
} from '@ledgerflow/shared';
import {
  computeInstallmentPlanProgress,
  computeInstallmentsPortfolioSummary,
  getInstallmentAmountCents,
} from '../../lib/installment-plans';
import {
  localCreateInstallmentPlan,
  localDeleteInstallmentPlan,
  localListInstallmentPlans,
  localPostNextInstallment,
} from '../../lib/local-engine/vault-core';
import type { InstallmentPlanRecord } from '../../lib/local-engine/vault-store';
import { triggerHaptic } from '../../lib/native';
import { displayHkd } from '../../lib/privacy';

interface SettingsInstallmentsPanelProps {
  settings: SettingsResponseDto;
  hideAmounts: boolean;
  showToast: (msg: string) => void;
  setError: (msg: string | null) => void;
  onChanged: () => void;
}

const TERM_PRESETS = [3, 6, 12, 18, 24, 36];

export function SettingsInstallmentsPanel({
  settings,
  hideAmounts,
  showToast,
  setError,
  onChanged,
}: SettingsInstallmentsPanelProps) {
  const [plans, setPlans] = useState<InstallmentPlanRecord[]>([]);
  const [title, setTitle] = useState('');
  const [totalText, setTotalText] = useState('');
  const [totalInstallments, setTotalInstallments] = useState('12');
  const [paidInstallments, setPaidInstallments] = useState('0');
  const [billingDay, setBillingDay] = useState('15');
  const [accountId, setAccountId] = useState('');
  const [expenseAccountId, setExpenseAccountId] = useState('');
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const visibleExpenseAccounts = useMemo(
    () => settings.expenseAccounts.filter((a) => a.name !== '待分類'),
    [settings.expenseAccounts],
  );
  const paymentAccounts = useMemo(() => {
    const cards = settings.paymentAccounts.filter((a) => a.kind === 'liability');
    const others = settings.paymentAccounts.filter((a) => a.kind === 'asset');
    return [...cards, ...others];
  }, [settings.paymentAccounts]);

  const accountNameById = useMemo(
    () => new Map(settings.allPaymentAccounts.map((a) => [a.id, `${a.icon || ''} ${a.name}`.trim()])),
    [settings.allPaymentAccounts],
  );
  const categoryNameById = useMemo(
    () => new Map(settings.allExpenseAccounts.map((a) => [a.id, `${a.icon || ''} ${a.name}`.trim()])),
    [settings.allExpenseAccounts],
  );

  async function reload() {
    setPlans(await localListInstallmentPlans());
  }

  useEffect(() => {
    void reload();
  }, []);

  useEffect(() => {
    if (!accountId && paymentAccounts[0]) {
      setAccountId(paymentAccounts[0].id);
    }
  }, [accountId, paymentAccounts]);

  useEffect(() => {
    if (!expenseAccountId && visibleExpenseAccounts[0]) {
      setExpenseAccountId(visibleExpenseAccounts[0].id);
    }
  }, [expenseAccountId, visibleExpenseAccounts]);

  const summary = useMemo(() => computeInstallmentsPortfolioSummary(plans), [plans]);

  const previewPerMonthCents = useMemo(() => {
    const n = Number(totalInstallments);
    if (!Number.isInteger(n) || n < 2 || n > 120 || !totalText.trim()) return null;
    try {
      const totalCents = parseHkdStringToCents(totalText.trim());
      if (totalCents <= 0) return null;
      return getInstallmentAmountCents(totalCents, n, 2);
    } catch {
      return null;
    }
  }, [totalText, totalInstallments]);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (submitting) return;
    setError(null);
    if (!title.trim() || !totalText.trim()) {
      setError('請輸入分期項目名稱與總金額');
      return;
    }
    if (!accountId) {
      setError('請選擇扣帳信用卡或付款帳戶');
      return;
    }
    let totalAmountCents: number;
    try {
      totalAmountCents = parseHkdStringToCents(totalText.trim());
    } catch (err) {
      setError(err instanceof Error ? err.message : '金額格式無效');
      return;
    }
    const n = Number(totalInstallments);
    const paid = Number(paidInstallments || '0');
    const day = Number(billingDay || '15');

    setSubmitting(true);
    try {
      await localCreateInstallmentPlan({
        title: title.trim(),
        totalAmountCents,
        totalInstallments: n,
        paidInstallments: paid,
        billingDay: day,
        accountId,
        expenseAccountId: expenseAccountId || null,
        note: note.trim() || null,
      });
      setTitle('');
      setTotalText('');
      setPaidInstallments('0');
      setNote('');
      await reload();
      triggerHaptic('success');
      showToast('已新增信用卡分期計劃');
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : '建立分期計劃失敗');
    } finally {
      setSubmitting(false);
    }
  }

  async function handlePostNext(planId: string) {
    if (busyId) return;
    setBusyId(planId);
    setError(null);
    try {
      const res = await localPostNextInstallment(planId);
      await reload();
      triggerHaptic('success');
      showToast(
        `已入帳第 ${res.installmentNumber}/${res.plan.totalInstallments} 期：${displayHkd(res.amountCents, hideAmounts)}`,
      );
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : '入帳分期失敗');
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(planId: string) {
    if (busyId) return;
    setBusyId(planId);
    setError(null);
    try {
      await localDeleteInstallmentPlan(planId);
      setConfirmDeleteId(null);
      await reload();
      showToast('已刪除分期計劃（不影響過往已入帳交易）');
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : '刪除分期失敗');
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-4">
      {/* 1. 分期總覽 Hero 卡 */}
      <section className="ios-card p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#5856D6]/14 text-[#5856D6] dark:bg-[#5E5CE6]/22 dark:text-[#A5A4FF]">
              <CalendarRange className="h-4.5 w-4.5" />
            </span>
            <div>
              <h3 className="text-[15px] font-bold text-[#1D1D1F] dark:text-white">
                信用卡免息分期管家
              </h3>
              <p className="text-[11px] text-[#8E8E93]">
                按月精準扣帳並自動納入 30 日現金流預測
              </p>
            </div>
          </div>
          <span className="rounded-full bg-[#5856D6]/12 px-2.5 py-1 text-[11px] font-bold text-[#5856D6] dark:bg-[#5E5CE6]/22 dark:text-[#A5A4FF]">
            {summary.activeCount} 項供款中
          </span>
        </div>

        <div className="mt-3.5 grid grid-cols-2 gap-3 border-t border-black/[0.06] pt-3 dark:border-white/[0.08]">
          <div>
            <p className="text-[11px] text-[#8E8E93]">每月分期負擔</p>
            <p className="mt-0.5 text-[18px] font-bold tabular-nums text-[#1D1D1F] dark:text-white">
              {displayHkd(summary.totalMonthlyCommitmentCents, hideAmounts)}
            </p>
          </div>
          <div className="border-l border-black/[0.06] pl-3 dark:border-white/[0.08]">
            <p className="text-[11px] text-[#8E8E93]">尚餘未供總額</p>
            <p className="mt-0.5 text-[18px] font-bold tabular-nums text-[#FF9500] dark:text-[#FF9F0A]">
              {displayHkd(summary.totalRemainingDebtCents, hideAmounts)}
            </p>
          </div>
        </div>
      </section>

      {/* 2. 分期清單 */}
      <section className="ios-card space-y-3 p-4">
        <h3 className="text-[14px] font-bold text-[#1D1D1F] dark:text-white">
          分期清單（{plans.length}）
        </h3>

        {plans.length === 0 ? (
          <p className="rounded-2xl bg-[#F2F2F7]/80 p-4 text-center text-[12px] text-[#8E8E93] dark:bg-[#2C2C2E]">
            暫未建立任何分期計劃。例如買 iPhone、電腦、旅遊套票做 12 期免息分期，可於下方新增追蹤。
          </p>
        ) : (
          <div className="space-y-2.5">
            {plans.map((plan) => {
              const prog = computeInstallmentPlanProgress(plan);
              const isBusy = busyId === plan.id;
              return (
                <div
                  key={plan.id}
                  className="rounded-2xl bg-[#F2F2F7]/85 p-3.5 dark:bg-[#2C2C2E]"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <p className="truncate text-[13px] font-bold text-[#1D1D1F] dark:text-white">
                          {plan.title}
                        </p>
                        {prog.isCompleted && (
                          <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-[#34C759]/14 px-2 py-0.5 text-[10px] font-bold text-[#248A3D] dark:bg-[#30D158]/22 dark:text-[#30D158]">
                            <CheckCircle2 className="h-3 w-3" />
                            已供完
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 text-[11px] text-[#8E8E93]">
                        每月 {plan.billingDay} 日 · {accountNameById.get(plan.accountId) ?? '信用卡'}
                        {plan.expenseAccountId && categoryNameById.get(plan.expenseAccountId)
                          ? ` · ${categoryNameById.get(plan.expenseAccountId)}`
                          : ''}
                      </p>
                    </div>
                    <div className="shrink-0 text-right">
                      <p className="text-[13px] font-bold tabular-nums text-[#1D1D1F] dark:text-white">
                        {prog.isCompleted
                          ? displayHkd(plan.totalAmountCents, hideAmounts)
                          : `${displayHkd(prog.nextInstallmentCents, hideAmounts)} / 期`}
                      </p>
                      <p className="text-[10px] tabular-nums text-[#8E8E93]">
                        總額 {displayHkd(plan.totalAmountCents, hideAmounts, { hideZeroCents: true })}
                      </p>
                    </div>
                  </div>

                  {/* 進度條 */}
                  <div className="mt-2.5">
                    <div className="mb-1 flex items-center justify-between text-[11px] tabular-nums">
                      <span className="font-semibold text-[#5856D6] dark:text-[#A5A4FF]">
                        已供 {plan.paidInstallments} / {plan.totalInstallments} 期（{prog.progressPct}%）
                      </span>
                      <span className="text-[#8E8E93]">
                        尚餘 {displayHkd(prog.remainingAmountCents, hideAmounts, { hideZeroCents: true })}
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-black/[0.08] dark:bg-white/[0.12]">
                      <div
                        className={`h-full rounded-full transition-colors duration-300 ${
                          prog.isCompleted
                            ? 'bg-[#34C759] dark:bg-[#30D158]'
                            : 'bg-[#5856D6] dark:bg-[#A5A4FF]'
                        }`}
                        style={{ width: `${prog.progressPct}%` }}
                      />
                    </div>
                  </div>

                  {/* 操作列 */}
                  <div className="mt-3 flex items-center justify-between gap-2">
                    {!prog.isCompleted ? (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handlePostNext(plan.id)}
                        className="lf-accent-bg inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-[11px] font-semibold transition active:opacity-80 disabled:opacity-50"
                      >
                        <Play className="h-3 w-3" />
                        {isBusy
                          ? '入帳中...'
                          : `扣減第 ${plan.paidInstallments + 1} 期入帳`}
                      </button>
                    ) : (
                      <span className="text-[11px] text-[#34C759] dark:text-[#30D158]">
                        全部 {plan.totalInstallments} 期已完成
                      </span>
                    )}

                    {confirmDeleteId === plan.id ? (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="rounded-full bg-[#767680]/16 px-2.5 py-1 text-[11px] font-semibold text-[#6E6E73] dark:text-[#AEAEB2]"
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleDelete(plan.id)}
                          className="rounded-full bg-[#FF3B30] px-2.5 py-1 text-[11px] font-semibold text-white dark:bg-[#FF453A]"
                        >
                          確認刪除
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(plan.id)}
                        aria-label={`刪除 ${plan.title}`}
                        className="inline-flex items-center gap-1 rounded-full bg-[#FF3B30]/10 px-2.5 py-1 text-[11px] font-semibold text-[#D70015] dark:bg-[#FF453A]/18 dark:text-[#FF453A]"
                      >
                        <Trash2 className="h-3 w-3" />
                        刪除
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* 3. 新增分期表單 */}
      <section className="ios-card p-4">
        <h3 className="mb-3 text-[14px] font-bold text-[#1D1D1F] dark:text-white">
          新增信用卡分期
        </h3>
        <form onSubmit={(e) => void handleCreate(e)} className="space-y-3">
          <div>
            <label className="mb-1 block text-[11px] font-medium text-[#6E6E73] dark:text-[#98989D]">
              分期項目名稱
            </label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="例如：iPhone 17 Pro 12期免息"
              className="w-full rounded-xl border border-black/[0.08] bg-[#F2F2F7] px-3 py-2 text-xs text-[#1D1D1F] outline-none focus:border-[#007AFF] focus:bg-white dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white"
            />
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-[#6E6E73] dark:text-[#98989D]">
                分期總額 (HK$)
              </label>
              <input
                type="text"
                inputMode="decimal"
                value={totalText}
                onChange={(e) => setTotalText(e.target.value)}
                placeholder="例如：12000"
                className="w-full rounded-xl border border-black/[0.08] bg-[#F2F2F7] px-3 py-2 text-xs font-semibold tabular-nums text-[#1D1D1F] outline-none focus:border-[#007AFF] focus:bg-white dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-[#6E6E73] dark:text-[#98989D]">
                總期數（月）
              </label>
              <input
                type="number"
                min={2}
                max={120}
                value={totalInstallments}
                onChange={(e) => setTotalInstallments(e.target.value)}
                className="w-full rounded-xl border border-black/[0.08] bg-[#F2F2F7] px-3 py-2 text-xs font-semibold tabular-nums text-[#1D1D1F] outline-none focus:border-[#007AFF] focus:bg-white dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white"
              />
            </div>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {TERM_PRESETS.map((term) => (
              <button
                key={term}
                type="button"
                onClick={() => setTotalInstallments(String(term))}
                className={`rounded-full px-2.5 py-1 text-[11px] font-semibold transition ${
                  totalInstallments === String(term)
                    ? 'lf-accent-bg'
                    : 'bg-[#767680]/12 text-[#6E6E73] dark:bg-[#2C2C2E] dark:text-[#AEAEB2]'
                }`}
              >
                {term} 期
              </button>
            ))}
          </div>

          {previewPerMonthCents !== null && (
            <p className="rounded-xl bg-[#5856D6]/10 px-3 py-1.5 text-[11px] font-semibold tabular-nums text-[#5856D6] dark:bg-[#5E5CE6]/18 dark:text-[#A5A4FF]">
              每期約 {displayHkd(previewPerMonthCents, hideAmounts)}（餘數自動計入第 1 期，總額精準零誤差）
            </p>
          )}

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-[#6E6E73] dark:text-[#98989D]">
                已供期數
              </label>
              <input
                type="number"
                min={0}
                max={120}
                value={paidInstallments}
                onChange={(e) => setPaidInstallments(e.target.value)}
                className="w-full rounded-xl border border-black/[0.08] bg-[#F2F2F7] px-3 py-2 text-xs font-semibold tabular-nums text-[#1D1D1F] outline-none dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-[#6E6E73] dark:text-[#98989D]">
                每月扣帳日 (1–31)
              </label>
              <input
                type="number"
                min={1}
                max={31}
                value={billingDay}
                onChange={(e) => setBillingDay(e.target.value)}
                className="w-full rounded-xl border border-black/[0.08] bg-[#F2F2F7] px-3 py-2 text-xs font-semibold tabular-nums text-[#1D1D1F] outline-none dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-[#6E6E73] dark:text-[#98989D]">
                扣帳信用卡／帳戶
              </label>
              <select
                value={accountId}
                onChange={(e) => setAccountId(e.target.value)}
                className="w-full rounded-xl border border-black/[0.08] bg-[#F2F2F7] px-2.5 py-2 text-xs text-[#1D1D1F] outline-none dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white"
              >
                {paymentAccounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.icon ? `${acc.icon} ` : ''}
                    {acc.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-[#6E6E73] dark:text-[#98989D]">
                支出分類
              </label>
              <select
                value={expenseAccountId}
                onChange={(e) => setExpenseAccountId(e.target.value)}
                className="w-full rounded-xl border border-black/[0.08] bg-[#F2F2F7] px-2.5 py-2 text-xs text-[#1D1D1F] outline-none dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white"
              >
                {visibleExpenseAccounts.map((cat) => (
                  <option key={cat.id} value={cat.id}>
                    {cat.icon ? `${cat.icon} ` : ''}
                    {cat.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="lf-accent-bg inline-flex w-full items-center justify-center gap-1.5 rounded-[14px] py-2.5 text-[13px] font-semibold transition active:opacity-80 disabled:opacity-50"
          >
            <Plus className="h-4 w-4" />
            {submitting ? '建立中...' : '建立分期計劃'}
          </button>
        </form>
      </section>
    </div>
  );
}
