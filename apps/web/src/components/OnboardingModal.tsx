import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, CreditCard, ShieldCheck, Sparkles, Wallet, X } from 'lucide-react';
import {
  centsToDecimalString,
  getHkBillingCycle,
  parseHkdStringToCents,
  type AccountDto,
  type SettingsResponseDto,
} from '@ledgerflow/shared';
import { api } from '../lib/api';
import { displayHkd, usePrivacyMode } from '../lib/privacy';
import { distributeMonthlyBudgetAcrossEnvelopes } from '../lib/quick-paste-draft';
import { EntityIcon } from './EntityIcon';
import { ModalSheet } from './ModalSheet';
import { ScreenshotAccountSetupPanel } from './ScreenshotAccountSetupPanel';

export const ONBOARDING_DONE_STORAGE_KEY = 'ledgerflow-onboarding-done-v1';

interface OnboardingModalProps {
  open: boolean;
  settings: SettingsResponseDto | null;
  settingsLoading?: boolean;
  accounts: AccountDto[];
  onClose: () => void;
  onCompleted: () => void;
  onAccountsChanged?: () => void;
}

export function OnboardingModal({
  open,
  settings,
  settingsLoading = false,
  accounts,
  onClose,
  onCompleted,
  onAccountsChanged,
}: OnboardingModalProps) {
  const [hideAmounts] = usePrivacyMode();
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [payday, setPayday] = useState('7');
  const [monthlyTotalBudget, setMonthlyTotalBudget] = useState('9700.00');
  const [savingsGoal, setSavingsGoal] = useState('0.00');
  const [balanceDrafts, setBalanceDrafts] = useState<Record<string, string>>({});
  const [envelopeDrafts, setEnvelopeDrafts] = useState<Record<string, string>>({});
  const [liveAccounts, setLiveAccounts] = useState<AccountDto[]>([]);
  const [pendingScreenshotDrafts, setPendingScreenshotDrafts] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [initializedForOpen, setInitializedForOpen] = useState(false);

  const effectiveAccounts = useMemo(
    () =>
      liveAccounts.length > 0
        ? liveAccounts
        : accounts.length > 0
          ? accounts
          : settings?.paymentAccounts ?? [],
    [liveAccounts, accounts, settings?.paymentAccounts],
  );

  const editableEnvelopes = useMemo(
    () => (settings?.envelopes ?? []).filter((e) => e.expenseAccountName !== '待分類'),
    [settings?.envelopes],
  );

  useEffect(() => {
    if (!open) {
      setInitializedForOpen(false);
      setStep(1);
      setError(null);
      setLiveAccounts([]);
      setPendingScreenshotDrafts(0);
      return;
    }
    if (!settings || initializedForOpen) return;

    setPayday(String(settings.budgetSettings.paydayOfMonth));
    setSavingsGoal(centsToDecimalString(settings.budgetSettings.monthlySavingsGoalCents));

    const initialAccounts =
      accounts.length > 0 ? accounts : settings.paymentAccounts ?? [];
    setLiveAccounts(initialAccounts);
    const nextBalances: Record<string, string> = {};
    for (const acc of initialAccounts) {
      nextBalances[acc.id] = centsToDecimalString(acc.balanceCents);
    }
    setBalanceDrafts(nextBalances);

    const nextEnvelopes: Record<string, string> = {};
    let editableTotalCents = 0;
    for (const env of settings.envelopes) {
      nextEnvelopes[env.expenseAccountId] = centsToDecimalString(env.allocatedCents);
      if (env.expenseAccountName !== '待分類') {
        editableTotalCents += Math.max(0, env.allocatedCents);
      }
    }
    setEnvelopeDrafts(nextEnvelopes);
    setMonthlyTotalBudget(centsToDecimalString(editableTotalCents));

    setError(null);
    setInitializedForOpen(true);
  }, [open, settings, accounts, initializedForOpen]);

  function markDismissedAndClose() {
    try {
      window.localStorage.setItem(ONBOARDING_DONE_STORAGE_KEY, '1');
    } catch {
      // ignore
    }
    onClose();
  }

  function validateStep1(): { paydayOfMonth: number; monthlySavingsGoalCents: number } | null {
    const paydayNum = Number(payday);
    if (!Number.isInteger(paydayNum) || paydayNum < 1 || paydayNum > 31) {
      setError('每月出糧日須為 1 至 31 之間的整數');
      return null;
    }
    try {
      const goalCents = parseHkdStringToCents(savingsGoal);
      if (goalCents < 0) {
        setError('每月儲蓄目標不可為負數');
        return null;
      }
      return { paydayOfMonth: paydayNum, monthlySavingsGoalCents: goalCents };
    } catch (err) {
      setError(err instanceof Error ? err.message : '請輸入有效的儲蓄目標金額');
      return null;
    }
  }

  function validateStep2(): Array<{ account: AccountDto; actualBalanceCents: number }> | null {
    const changed: Array<{ account: AccountDto; actualBalanceCents: number }> = [];
    for (const acc of effectiveAccounts) {
      const raw = balanceDrafts[acc.id] ?? centsToDecimalString(acc.balanceCents);
      try {
        const parsedCents = parseHkdStringToCents(raw);
        if (acc.kind === 'liability' && parsedCents < 0) {
          setError(`信用卡「${acc.name}」的未還欠款不可為負數`);
          return null;
        }
        if (parsedCents !== acc.balanceCents) {
          changed.push({ account: acc, actualBalanceCents: parsedCents });
        }
      } catch (err) {
        setError(
          `帳戶「${acc.name}」金額無效：${err instanceof Error ? err.message : '格式錯誤'}`,
        );
        return null;
      }
    }
    return changed;
  }

  function handleNextStep() {
    setError(null);
    if (step === 1) {
      if (!validateStep1()) return;
      setStep(2);
      return;
    }
    if (step === 2) {
      if (pendingScreenshotDrafts > 0) {
        setError('你尚有未確認的截圖辨識帳戶，請先點擊「確認並自動開戶／更新」或「清除結果」後再繼續。');
        return;
      }
      if (!validateStep2()) return;
      setStep(3);
    }
  }

  async function handleScreenshotApplied() {
    const led = await api.getLedger();
    const updatedAccounts = [...led.assetAccounts, ...led.liabilityAccounts];
    setLiveAccounts(updatedAccounts);
    const nextBalances: Record<string, string> = {};
    for (const acc of updatedAccounts) {
      nextBalances[acc.id] = centsToDecimalString(acc.balanceCents);
    }
    setBalanceDrafts(nextBalances);
    setError(null);
    onAccountsChanged?.();
  }

  async function handleFinish() {
    if (!settings || saving) return;
    setError(null);

    const step1 = validateStep1();
    if (!step1) {
      setStep(1);
      return;
    }
    const changedAccounts = validateStep2();
    if (!changedAccounts) {
      setStep(2);
      return;
    }

    let envelopesPayload: Array<{
      expenseAccountId: string;
      monthKey: string;
      icon: string;
      allocatedCents: number;
      isEssential: boolean;
    }>;
    try {
      envelopesPayload = settings.envelopes.map((env) => {
        const raw = envelopeDrafts[env.expenseAccountId] ?? centsToDecimalString(env.allocatedCents);
        const allocatedCents = parseHkdStringToCents(raw);
        if (allocatedCents < 0) {
          throw new Error(`分類「${env.expenseAccountName}」預算不可為負數`);
        }
        return {
          expenseAccountId: env.expenseAccountId,
          monthKey: settings.monthKey,
          icon: env.icon,
          allocatedCents,
          isEssential: env.isEssential,
        };
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : '請輸入有效的分類預算金額');
      return;
    }

    setSaving(true);
    try {
      await api.updateSettings({
        budgetSettings: {
          paydayOfMonth: step1.paydayOfMonth,
          monthlySavingsGoalCents: step1.monthlySavingsGoalCents,
          reservedFundCents: settings.budgetSettings.reservedFundCents,
        },
        envelopes: envelopesPayload,
      });

      for (const item of changedAccounts) {
        await api.reconcileAccount(item.account.id, {
          actualBalanceCents: item.actualBalanceCents,
          mode: 'adjustment',
          note: '新手引導初始餘額設定',
        });
      }

      if (effectiveAccounts.length > 0) {
        await api.lockCurrentBalancesAsAnchor(effectiveAccounts.map((a) => a.id));
      }

      try {
        window.localStorage.setItem(ONBOARDING_DONE_STORAGE_KEY, '1');
      } catch {
        // ignore
      }
      onCompleted();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '儲存新手設定失敗，請重試');
    } finally {
      setSaving(false);
    }
  }

  const showLoadingSkeleton = settings === null && settingsLoading;

  function applyMonthlyTotalBudget(rawValue: string) {
    setMonthlyTotalBudget(rawValue);
    let parsedCents: number;
    try {
      parsedCents = parseHkdStringToCents(rawValue);
    } catch {
      return;
    }
    if (parsedCents < 0 || editableEnvelopes.length === 0) return;
    const seedEnvelopes = editableEnvelopes.map((env) => ({
      expenseAccountId: env.expenseAccountId,
      expenseAccountName: env.expenseAccountName,
      allocatedCents: env.allocatedCents,
    }));
    const dist = distributeMonthlyBudgetAcrossEnvelopes(parsedCents, seedEnvelopes);
    setEnvelopeDrafts((prev) => {
      const next = { ...prev };
      for (const [accId, cents] of Object.entries(dist)) {
        next[accId] = centsToDecimalString(cents);
      }
      return next;
    });
  }

  const parsedPaydayNum = Number(payday);
  const validPayday =
    Number.isInteger(parsedPaydayNum) && parsedPaydayNum >= 1 && parsedPaydayNum <= 31
      ? parsedPaydayNum
      : 7;
  const previewCycleDays = Math.max(1, getHkBillingCycle(validPayday).totalDaysInCycle);
  const previewTotalBudgetCents = (() => {
    try {
      const c = parseHkdStringToCents(monthlyTotalBudget);
      return c >= 0 ? c : 0;
    } catch {
      return 0;
    }
  })();
  const previewEnvelopeSumCents = editableEnvelopes.reduce((sum, env) => {
    try {
      const c = parseHkdStringToCents(
        envelopeDrafts[env.expenseAccountId] ?? centsToDecimalString(env.allocatedCents),
      );
      return sum + Math.max(0, c);
    } catch {
      return sum;
    }
  }, 0);

  return (
    <ModalSheet
      open={open}
      onClose={markDismissedAndClose}
      ariaLabel="30 秒快速開局"
      panelClassName="flex max-h-[92dvh] flex-col overflow-hidden"
    >
      {/* 頂部標題與進度指示 */}
      <div className="shrink-0 border-b border-black/[0.06] px-5 pb-3 pt-2.5 dark:border-white/[0.08] sm:pt-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="flex h-7 w-7 items-center justify-center rounded-full bg-[#007AFF]/12 text-[#007AFF] dark:bg-[#0A84FF]/20 dark:text-[#0A84FF]">
              <Sparkles className="h-3.5 w-3.5" />
            </span>
            <div>
              <h2 className="text-[16px] font-bold text-[#1D1D1F] dark:text-white">
                30 秒快速開局
              </h2>
              <p className="text-[11px] text-[#8E8E93]">
                步驟 {step} / 3 · 設定你的香港現金流基準
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={markDismissedAndClose}
            aria-label="關閉引導"
            className="flex h-9 w-9 items-center justify-center rounded-full bg-[#767680]/14 text-[#6E6E73] transition active:scale-95 dark:bg-[#767680]/28 dark:text-[#AEAEB2]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 3 段步驟進度條 */}
        <div className="mt-3 grid grid-cols-3 gap-1.5">
          {[1, 2, 3].map((idx) => (
            <div
              key={idx}
              className={`h-1.5 rounded-full transition-colors ${
                idx <= step
                  ? 'bg-[#007AFF] dark:bg-[#0A84FF]'
                  : 'bg-[#767680]/20 dark:bg-white/15'
              }`}
            />
          ))}
        </div>
      </div>

      {/* 中段步驟內容 */}
      <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
        {showLoadingSkeleton ? (
          <div className="space-y-3 py-2">
            <div className="h-16 animate-pulse rounded-2xl bg-black/5 dark:bg-white/10" />
            <div className="h-24 animate-pulse rounded-2xl bg-black/5 dark:bg-white/10" />
            <div className="h-16 animate-pulse rounded-2xl bg-black/5 dark:bg-white/10" />
          </div>
        ) : !settings ? (
          <div className="rounded-2xl bg-white p-4 text-center text-xs text-[#6E6E73] dark:bg-[#2C2C2E] dark:text-[#98989D]">
            暫時未能載入帳戶設定資料，你可以先關閉或稍後於「設定」重新開啟快速引導。
          </div>
        ) : step === 1 ? (
          <div className="space-y-3.5 animate-fade-in">
            <div className="rounded-2xl bg-white p-4 shadow-[0_1px_2px_rgba(0,0,0,0.03)] dark:bg-[#2C2C2E]">
              <h3 className="text-[14px] font-bold text-[#1D1D1F] dark:text-white">
                出糧日與每月生活預算
              </h3>
              <p className="mt-1 text-[12px] leading-relaxed text-[#6E6E73] dark:text-[#98989D]">
                智帳通會以香港時間（UTC+8）按你的出糧週期同生活預算計算「每日可支配額度」。
              </p>

              <div className="mt-4 space-y-3">
                <div>
                  <label className="mb-1 block text-[12px] font-semibold text-[#1D1D1F] dark:text-white">
                    每月出糧日（1 – 31 號）
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={31}
                    value={payday}
                    onChange={(e) => setPayday(e.target.value)}
                    className="w-full rounded-xl border border-black/[0.08] bg-[#F2F2F7] px-3 py-2.5 text-sm font-semibold tabular-nums text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#1C1C1E] dark:text-white dark:focus:border-[#0A84FF]"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-[12px] font-semibold text-[#1D1D1F] dark:text-white">
                    每月生活總預算 (HK$)
                  </label>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={monthlyTotalBudget}
                    onChange={(e) => applyMonthlyTotalBudget(e.target.value)}
                    placeholder="例如：10000.00"
                    className="w-full rounded-xl border border-black/[0.08] bg-[#F2F2F7] px-3 py-2.5 text-sm font-semibold tabular-nums text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#1C1C1E] dark:text-white dark:focus:border-[#0A84FF]"
                  />
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {[6000, 10000, 15000, 20000].map((amt) => (
                      <button
                        key={amt}
                        type="button"
                        onClick={() => applyMonthlyTotalBudget(String(amt))}
                        className="rounded-full bg-[#767680]/12 px-2.5 py-1 text-[11px] font-semibold tabular-nums text-[#1D1D1F] transition active:opacity-70 dark:bg-[#767680]/28 dark:text-white"
                      >
                        HK${amt.toLocaleString('en-US')}
                      </button>
                    ))}
                  </div>
                  <div className="mt-2.5 rounded-xl bg-[#007AFF]/10 px-3 py-2 text-[11px] dark:bg-[#0A84FF]/18">
                    <p className="font-semibold text-[#007AFF] dark:text-[#64D2FF]">
                      預估每日可支配約 {displayHkd(Math.trunc(previewTotalBudgetCents / previewCycleDays), hideAmounts)} / 日
                    </p>
                    <p className="mt-0.5 leading-relaxed text-[#6E6E73] dark:text-[#AEAEB2]">
                      帳戶初始化存款屬長期儲蓄，不會被直接除以日數當成每日可花額度；第 3 步可微調各分類上限。
                    </p>
                  </div>
                </div>

                <div>
                  <label className="mb-1 block text-[12px] font-semibold text-[#1D1D1F] dark:text-white">
                    每月目標儲蓄金額 (HK$ · 可留空或填 0)
                  </label>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={savingsGoal}
                    onChange={(e) => setSavingsGoal(e.target.value)}
                    placeholder="例如：5000.00"
                    className="w-full rounded-xl border border-black/[0.08] bg-[#F2F2F7] px-3 py-2.5 text-sm font-semibold tabular-nums text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#1C1C1E] dark:text-white dark:focus:border-[#0A84FF]"
                  />
                  <p className="mt-1 text-[11px] text-[#8E8E93]">
                    此金額會先從可用現金中鎖定，確保每月儲蓄不會被超支消耗。
                  </p>
                </div>
              </div>
            </div>
          </div>
        ) : step === 2 ? (
          <div className="space-y-3 animate-fade-in">
            <div className="rounded-2xl bg-white p-4 shadow-[0_1px_2px_rgba(0,0,0,0.03)] dark:bg-[#2C2C2E]">
              <h3 className="text-[14px] font-bold text-[#1D1D1F] dark:text-white">
                設定帳戶現時結餘 / 信用卡欠款
              </h3>
              <p className="mt-1 text-[12px] leading-relaxed text-[#6E6E73] dark:text-[#98989D]">
                直接輸入各戶口此刻的實際餘額（信用卡輸入目前未還欠款正數）即可。
              </p>
              <div className="mt-2.5 flex items-start gap-2 rounded-xl bg-[#34C759]/10 px-3 py-2 text-[11px] leading-relaxed text-[#248A3D] dark:bg-[#30D158]/16 dark:text-[#30D158]">
                <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>
                  完成後會自動鎖定為「現時餘額基準」：日後補匯入之前的月結單或舊收據，只會補齊交易與報表資料，不會扣減或改動現時餘額。你填寫的銀行存款會作為總資產基準，不會膨脹主頁的每日可支配額度。
                </span>
              </div>

              <div className="mt-3">
                <ScreenshotAccountSetupPanel
                  accounts={effectiveAccounts}
                  compact={true}
                  onPendingDraftsChange={setPendingScreenshotDrafts}
                  onApplied={() => void handleScreenshotApplied()}
                />
              </div>

              <p className="mt-3 text-[11px] font-semibold text-[#8E8E93]">
                手動確認／微調各帳戶餘額（共 {effectiveAccounts.length} 個）
              </p>
              <div className="mt-2 space-y-2.5">
                {effectiveAccounts.map((acc) => {
                  const isCard = acc.kind === 'liability';
                  return (
                    <div
                      key={acc.id}
                      className="flex items-center justify-between gap-3 rounded-xl bg-[#F2F2F7] px-3 py-2.5 dark:bg-[#1C1C1E]"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        {isCard ? (
                          <CreditCard className="h-4 w-4 shrink-0 text-[#FF9500] dark:text-[#FF9F0A]" />
                        ) : (
                          <Wallet className="h-4 w-4 shrink-0 text-[#007AFF] dark:text-[#0A84FF]" />
                        )}
                        <div className="min-w-0">
                          <p className="truncate text-[13px] font-semibold text-[#1D1D1F] dark:text-white">
                            {acc.name}
                          </p>
                          <p className="text-[10px] text-[#8E8E93]">
                            {isCard ? '未還欠款 (HK$)' : '現有結餘 (HK$)'}
                          </p>
                        </div>
                      </div>
                      <input
                        type="text"
                        inputMode="decimal"
                        value={balanceDrafts[acc.id] ?? centsToDecimalString(acc.balanceCents)}
                        onChange={(e) =>
                          setBalanceDrafts((prev) => ({
                            ...prev,
                            [acc.id]: e.target.value,
                          }))
                        }
                        className="w-28 shrink-0 rounded-xl border border-black/[0.08] bg-white px-2.5 py-1.5 text-right text-[13px] font-bold tabular-nums text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white dark:focus:border-[#0A84FF]"
                      />
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        ) : (
          <div className="space-y-3 animate-fade-in">
            <div className="rounded-2xl bg-white p-4 shadow-[0_1px_2px_rgba(0,0,0,0.03)] dark:bg-[#2C2C2E]">
              <h3 className="text-[14px] font-bold text-[#1D1D1F] dark:text-white">
                設定本週期分類信封預算（{settings.cycleLabel}）
              </h3>
              <p className="mt-1 text-[12px] leading-relaxed text-[#6E6E73] dark:text-[#98989D]">
                為常用生活開支分配預算上限，日後可隨時在「設定」微調。
              </p>

              <div className="mt-3 flex items-center justify-between gap-2 rounded-xl bg-[#007AFF]/10 px-3 py-2 text-[11px] dark:bg-[#0A84FF]/18">
                <div className="min-w-0">
                  <p className="font-semibold tabular-nums text-[#1D1D1F] dark:text-white">
                    本週期總預算：{displayHkd(previewEnvelopeSumCents, hideAmounts)}
                  </p>
                  <p className="tabular-nums text-[#007AFF] dark:text-[#64D2FF]">
                    平均每日額度：{displayHkd(Math.trunc(previewEnvelopeSumCents / previewCycleDays), hideAmounts)} / 日（÷ {previewCycleDays} 天）
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => applyMonthlyTotalBudget(monthlyTotalBudget)}
                  className="shrink-0 rounded-full bg-white px-2.5 py-1 text-[10.5px] font-semibold text-[#007AFF] dark:bg-[#1C1C1E] dark:text-[#64D2FF]"
                >
                  按總預算重新分配
                </button>
              </div>

              <div className="mt-3 space-y-2">
                {editableEnvelopes.map((env) => (
                  <div
                    key={env.id}
                    className="flex items-center justify-between gap-3 rounded-xl bg-[#F2F2F7] px-3 py-2 dark:bg-[#1C1C1E]"
                  >
                    <span className="inline-flex items-center gap-2 truncate text-[13px] font-medium text-[#1D1D1F] dark:text-white">
                      <EntityIcon icon={env.icon} size={15} className="lf-accent-text" />
                      <span className="truncate">{env.expenseAccountName}</span>
                    </span>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <span className="text-[11px] text-[#8E8E93]">HK$</span>
                      <input
                        type="text"
                        inputMode="decimal"
                        value={
                          envelopeDrafts[env.expenseAccountId] ??
                          centsToDecimalString(env.allocatedCents)
                        }
                        onChange={(e) =>
                          setEnvelopeDrafts((prev) => ({
                            ...prev,
                            [env.expenseAccountId]: e.target.value,
                          }))
                        }
                        className="w-28 rounded-xl border border-black/[0.08] bg-white px-2.5 py-1.5 text-right text-[13px] font-bold tabular-nums text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white dark:focus:border-[#0A84FF]"
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {error && (
          <div className="rounded-xl bg-[#FF3B30]/12 px-3.5 py-2.5 text-xs font-semibold text-[#FF3B30] dark:bg-[#FF453A]/18 dark:text-[#FF453A]">
            {error}
          </div>
        )}
      </div>

      {/* 底部導覽列 */}
      <div className="shrink-0 border-t border-black/[0.06] bg-white/80 px-5 py-3 backdrop-blur-md dark:border-white/[0.08] dark:bg-[#1C1C1E]/90 safe-bottom">
        <div className="flex items-center justify-between gap-2">
          {step === 1 ? (
            <button
              type="button"
              disabled={saving}
              onClick={markDismissedAndClose}
              className="rounded-xl px-3 py-2.5 text-xs font-semibold text-[#6E6E73] transition hover:bg-black/5 active:opacity-70 dark:text-[#98989D]"
            >
              略過引導
            </button>
          ) : (
            <button
              type="button"
              disabled={saving}
              onClick={() => {
                setError(null);
                setStep((s) => (s === 3 ? 2 : 1));
              }}
              className="inline-flex items-center gap-1 rounded-xl bg-[#767680]/12 px-3.5 py-2.5 text-xs font-semibold text-[#1D1D1F] transition active:opacity-75 dark:bg-[#767680]/28 dark:text-white"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              上一步
            </button>
          )}

          {settings ? (
            step < 3 ? (
              <button
                type="button"
                disabled={showLoadingSkeleton}
                onClick={handleNextStep}
                className="inline-flex items-center gap-1.5 rounded-[14px] bg-[#007AFF] px-5 py-2.5 text-[13px] font-semibold text-white transition active:opacity-85 disabled:opacity-50 dark:bg-[#0A84FF]"
              >
                下一步
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            ) : (
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleFinish()}
                className="inline-flex items-center gap-1.5 rounded-[14px] bg-[#34C759] px-5 py-2.5 text-[13px] font-semibold text-white transition active:opacity-85 disabled:opacity-50 dark:bg-[#30D158]"
              >
                <Check className="h-4 w-4" />
                {saving ? '儲存中...' : '完成並開始記帳'}
              </button>
            )
          ) : (
            <button
              type="button"
              onClick={markDismissedAndClose}
              className="rounded-[14px] bg-[#007AFF] px-5 py-2.5 text-[13px] font-semibold text-white dark:bg-[#0A84FF]"
            >
              關閉
            </button>
          )}
        </div>
      </div>
    </ModalSheet>
  );
}
