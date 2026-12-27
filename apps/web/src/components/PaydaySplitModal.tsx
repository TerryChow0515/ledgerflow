import { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, PiggyBank, Sparkles, Wallet, X } from 'lucide-react';
import { parseHkdStringToCents } from '@ledgerflow/shared';
import { loadVault, type LedgerVaultData } from '../lib/local-engine/vault-store';
import { triggerHaptic } from '../lib/native';
import {
  applyPaydaySplitToVault,
  computePaydaySplitPlan,
  PAYDAY_SPLIT_PRESETS,
} from '../lib/payday-split';
import { displayHkd } from '../lib/privacy';
import { ModalSheet } from './ModalSheet';
import { PrivacyAmountInput } from './PrivacyAmountInput';

interface PaydaySplitModalProps {
  open: boolean;
  initialIncomeCents?: number | null;
  hideAmounts?: boolean;
  onClose: () => void;
  onApplied: () => void;
}

export function PaydaySplitModal({
  open,
  initialIncomeCents = null,
  hideAmounts = false,
  onClose,
  onApplied,
}: PaydaySplitModalProps) {
  const [vault, setVault] = useState<LedgerVaultData | null>(null);
  const [incomeStr, setIncomeStr] = useState('');
  const [presetId, setPresetId] = useState<string>('50_30_20');
  const [updateBudget, setUpdateBudget] = useState(false);
  const [saving, setSaving] = useState(false);
  const [doneMsg, setDoneMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setDoneMsg(null);
    setError(null);
    let active = true;
    void loadVault().then((v) => {
      if (!active) return;
      setVault(v);
      if (initialIncomeCents && initialIncomeCents > 0) {
        setIncomeStr(String(Math.round(initialIncomeCents / 100)));
      } else {
        const lastSalary = v.entries.find(
          (e) => e.txKind === 'income' && !e.excludeFromBudget && e.amountCents >= 100_000,
        );
        setIncomeStr(lastSalary ? String(Math.round(lastSalary.amountCents / 100)) : '25000');
      }
    });
    return () => {
      active = false;
    };
  }, [open, initialIncomeCents]);

  const preset = useMemo(
    () => PAYDAY_SPLIT_PRESETS.find((p) => p.id === presetId) ?? PAYDAY_SPLIT_PRESETS[0]!,
    [presetId],
  );

  const incomeCents = useMemo(() => {
    const clean = incomeStr.replace(/[,$\s]/g, '').trim();
    if (!clean) return 0;
    try {
      return Math.max(0, parseHkdStringToCents(clean));
    } catch {
      return 0;
    }
  }, [incomeStr]);

  const plan = useMemo(() => {
    if (!vault || incomeCents <= 0) return null;
    return computePaydaySplitPlan(incomeCents, preset, vault.sinkingFunds);
  }, [vault, incomeCents, preset]);

  const fmt = (cents: number) => displayHkd(cents, hideAmounts, { hideZeroCents: true });

  async function handleApply() {
    if (!plan || saving) return;
    if (plan.fundAllocations.length === 0 && !updateBudget) {
      setError('請先建立至少一個目標儲蓄罐，或勾選「同時更新本月預算上限」。');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const res = await applyPaydaySplitToVault(plan, { updateMonthlyBudget: updateBudget });
      triggerHaptic('success');
      const parts: string[] = [];
      if (res.depositedTotalCents > 0) {
        parts.push(
          `已將 ${displayHkd(res.depositedTotalCents, hideAmounts)} 撥入 ${res.updatedFundCount} 個儲蓄罐`,
        );
      }
      if (res.updatedBudget) {
        parts.push(`每月儲蓄目標已設為 ${displayHkd(plan.savingsCents, hideAmounts)}`);
      }
      setDoneMsg(parts.join('，') + '！');
      onApplied();
    } catch (err) {
      setError(err instanceof Error ? err.message : '出糧分帳執行失敗');
    } finally {
      setSaving(false);
    }
  }

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      ariaLabel="出糧分帳精靈"
      panelClassName="max-h-[90dvh] overflow-y-auto p-5 pt-2.5 sm:pt-5 safe-bottom"
    >
      <div className="space-y-4">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-1.5 text-[18px] font-bold tracking-tight text-[#1D1D1F] dark:text-white">
              <Sparkles className="h-5 w-5 text-[#34C759] dark:text-[#30D158]" />
              出糧分帳精靈（先儲後洗）
            </h2>
            <p className="mt-0.5 text-[11px] text-[#6E6E73] dark:text-[#AEAEB2]">
              一鍵把每月薪金按比例鎖入目標儲蓄罐，餘下安心消費，告別月光與記帳負罪感
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="關閉"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#767680]/14 text-[#1D1D1F] dark:bg-[#767680]/28 dark:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-3 rounded-2xl bg-[#F2F2F7]/85 p-3.5 dark:bg-[#2C2C2E]">
          <div>
            <label className="mb-1 block text-[11px] font-medium text-[#6E6E73] dark:text-[#98989D]">
              本月出糧／實收薪金（HK$）
            </label>
            <PrivacyAmountInput
              hideAmounts={hideAmounts}
              type="text"
              inputMode="decimal"
              value={incomeStr}
              onChange={(e) => setIncomeStr(e.target.value)}
              placeholder="例如 25000"
              className="w-full rounded-xl bg-white px-3 py-2 text-[15px] font-bold tabular-nums text-[#1D1D1F] outline-none dark:bg-[#1C1C1E] dark:text-white"
            />
          </div>

          <div className="grid grid-cols-2 gap-1.5">
            {PAYDAY_SPLIT_PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => setPresetId(p.id)}
                className={`rounded-xl px-2.5 py-2 text-left transition ${
                  presetId === p.id
                    ? 'bg-[#007AFF] text-white dark:bg-[#0A84FF]'
                    : 'bg-white text-[#1D1D1F] dark:bg-[#1C1C1E] dark:text-white'
                }`}
              >
                <p className="text-[12px] font-bold tabular-nums">{p.label}</p>
                <p
                  className={`text-[10px] ${
                    presetId === p.id ? 'text-white/80' : 'text-[#8E8E93]'
                  }`}
                >
                  {p.subtitle}（儲 {p.savingsPct}%）
                </p>
              </button>
            ))}
          </div>
        </div>

        {plan && (
          <>
            {/* 3-segment visual bar */}
            <div className="space-y-2">
              <div className="flex h-2.5 overflow-hidden rounded-full bg-black/[0.06] dark:bg-white/[0.1]">
                <div style={{ width: `${plan.preset.needsPct}%` }} className="bg-[#007AFF] dark:bg-[#0A84FF]" />
                <div style={{ width: `${plan.preset.wantsPct}%` }} className="bg-[#FF9500] dark:bg-[#FF9F0A]" />
                <div style={{ width: `${plan.preset.savingsPct}%` }} className="bg-[#34C759] dark:bg-[#30D158]" />
              </div>
              <div className="grid grid-cols-3 gap-2 text-center">
                <div className="rounded-xl bg-[#007AFF]/10 p-2 dark:bg-[#0A84FF]/16">
                  <p className="text-[10px] font-medium text-[#007AFF] dark:text-[#64D2FF]">
                    必要開支 {plan.preset.needsPct}%
                  </p>
                  <p className="mt-0.5 text-[12px] font-bold tabular-nums text-[#1D1D1F] dark:text-white">
                    {fmt(plan.needsCents)}
                  </p>
                </div>
                <div className="rounded-xl bg-[#FF9500]/10 p-2 dark:bg-[#FF9F0A]/16">
                  <p className="text-[10px] font-medium text-[#C93400] dark:text-[#FF9F0A]">
                    彈性消費 {plan.preset.wantsPct}%
                  </p>
                  <p className="mt-0.5 text-[12px] font-bold tabular-nums text-[#1D1D1F] dark:text-white">
                    {fmt(plan.wantsCents)}
                  </p>
                </div>
                <div className="rounded-xl bg-[#34C759]/12 p-2 dark:bg-[#30D158]/18">
                  <p className="text-[10px] font-medium text-[#248A3D] dark:text-[#30D158]">
                    先儲後洗 {plan.preset.savingsPct}%
                  </p>
                  <p className="mt-0.5 text-[12px] font-bold tabular-nums text-[#1D1D1F] dark:text-white">
                    {fmt(plan.savingsCents)}
                  </p>
                </div>
              </div>
            </div>

            {/* Sinking funds allocation breakdown */}
            <div className="space-y-1.5 rounded-2xl bg-[#F2F2F7]/85 p-3 dark:bg-[#2C2C2E]">
              <p className="flex items-center gap-1.5 text-[12px] font-bold text-[#1D1D1F] dark:text-white">
                <PiggyBank className="h-4 w-4 text-[#34C759] dark:text-[#30D158]" />
                將自動撥入以下目標儲蓄罐（共 {fmt(plan.savingsCents)}）
              </p>
              {plan.fundAllocations.length === 0 ? (
                <p className="text-[11px] text-[#8E8E93]">
                  你目前尚未建立目標儲蓄罐，可先建立交稅／旅行／買機目標，或直接勾選下方更新本月預算。
                </p>
              ) : (
                <div className="space-y-1.5 pt-1">
                  {plan.fundAllocations.map((a) => (
                    <div
                      key={a.fundId}
                      className="flex items-center justify-between rounded-xl bg-white px-3 py-2 text-[12px] dark:bg-[#1C1C1E]"
                    >
                      <span className="font-semibold text-[#1D1D1F] dark:text-white">
                        {a.fundIcon} {a.fundName}
                      </span>
                      <span className="font-bold tabular-nums text-[#248A3D] dark:text-[#30D158]">
                        +{fmt(a.amountCents)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <label className="flex cursor-pointer items-center justify-between gap-2 rounded-2xl bg-[#F2F2F7]/85 px-3.5 py-2.5 text-[12px] dark:bg-[#2C2C2E]">
              <span className="flex items-center gap-2 font-medium text-[#1D1D1F] dark:text-white">
                <Wallet className="h-4 w-4 text-[#007AFF] dark:text-[#0A84FF]" />
                同時將每月儲蓄目標設為 {fmt(plan.savingsCents)}（{plan.preset.savingsPct}%）
              </span>
              <input
                type="checkbox"
                checked={updateBudget}
                onChange={(e) => setUpdateBudget(e.target.checked)}
                className="h-4 w-4 accent-[#007AFF]"
              />
            </label>
          </>
        )}

        {error && (
          <p className="rounded-xl bg-[#FF3B30]/12 px-3 py-2 text-[12px] font-medium text-[#FF3B30] dark:bg-[#FF453A]/18 dark:text-[#FF453A]">
            {error}
          </p>
        )}
        {doneMsg && (
          <p className="flex items-center gap-1.5 rounded-xl bg-[#34C759]/14 px-3 py-2 text-[12px] font-semibold text-[#248A3D] dark:bg-[#30D158]/20 dark:text-[#30D158]">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            {doneMsg}
          </p>
        )}

        <button
          type="button"
          disabled={!plan || saving}
          onClick={() => void handleApply()}
          className="lf-accent-bg lf-accent-pill-shadow flex w-full items-center justify-center gap-1.5 rounded-[14px] py-3 text-[13px] font-bold transition active:scale-[0.98] disabled:opacity-50"
        >
          <Sparkles className="h-4 w-4" />
          {saving ? '正在執行出糧分帳...' : '一鍵完成出糧分帳'}
        </button>
      </div>
    </ModalSheet>
  );
}
