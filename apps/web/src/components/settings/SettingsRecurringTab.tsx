import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Pencil, Plus, Radar, Trash2 } from 'lucide-react';
import {
  centsToDecimalString,
  parseHkdStringToCents,
  type RecurringRuleDto,
  type SettingsResponseDto,
} from '@ledgerflow/shared';
import { api, type RefreshScope } from '../../lib/api';
import { localListInstallmentPlans } from '../../lib/local-engine/vault-core';
import { loadVault, type InstallmentPlanRecord } from '../../lib/local-engine/vault-store';
import { displayHkd } from '../../lib/privacy';
import { PrivacyAmountInput } from '../PrivacyAmountInput';
import {
  computeSubscriptionRadar,
  detectUndiscoveredSubscriptions,
  type DiscoveredSubscriptionCandidate,
} from '../../lib/subscription-radar';

interface SettingsRecurringTabProps {
  settings: SettingsResponseDto;
  hideAmounts?: boolean;
  saving: boolean;
  setSaving: (v: boolean) => void;
  setError: (msg: string | null) => void;
  showToast: (msg: string) => void;
  onUpdated: (scope?: RefreshScope) => void;
}

export function SettingsRecurringTab({
  settings,
  hideAmounts = false,
  saving,
  setSaving,
  setError,
  showToast,
  onUpdated,
}: SettingsRecurringTabProps) {
  const [recTitle, setRecTitle] = useState('');
  const [recPattern, setRecPattern] = useState('');
  const [recAmount, setRecAmount] = useState('');
  const [recDay, setRecDay] = useState('15');
  const [recCatId, setRecCatId] = useState('');
  const [recAccountId, setRecAccountId] = useState('');

  const [editingRecId, setEditingRecId] = useState<string | null>(null);
  const [editRecTitle, setEditRecTitle] = useState('');
  const [editRecPattern, setEditRecPattern] = useState('');
  const [editRecAmount, setEditRecAmount] = useState('');
  const [editRecDay, setEditRecDay] = useState('1');
  const [editRecCatId, setEditRecCatId] = useState('');
  const [editRecAccountId, setEditRecAccountId] = useState('');
  const [installmentPlans, setInstallmentPlans] = useState<InstallmentPlanRecord[]>([]);
  const [discovered, setDiscovered] = useState<DiscoveredSubscriptionCandidate[]>([]);

  useEffect(() => {
    let active = true;
    void Promise.all([localListInstallmentPlans(), loadVault()]).then(([list, vault]) => {
      if (!active) return;
      setInstallmentPlans(list);
      setDiscovered(detectUndiscoveredSubscriptions(vault.entries, settings.recurringRules));
    });
    return () => {
      active = false;
    };
  }, [settings.recurringRules]);

  async function handleAdoptDiscovered(cand: DiscoveredSubscriptionCandidate) {
    setError(null);
    setSaving(true);
    try {
      await api.updateSettings({
        upsertRecurringRule: {
          title: cand.merchantName,
          merchantPattern: cand.merchantName,
          amountCents: cand.estimatedMonthlyCents,
          dayOfMonth: cand.typicalDayOfMonth,
          expenseAccountId: cand.expenseAccountId ?? visibleExpenseAccounts[0]?.id ?? null,
          accountId: cand.accountId,
          isActive: true,
        },
      });
      onUpdated('settings');
      showToast(`已將「${cand.merchantName}」納入訂閱雷達追蹤！`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加入訂閱失敗');
    } finally {
      setSaving(false);
    }
  }

  const radar = useMemo(
    () => computeSubscriptionRadar(settings.recurringRules, installmentPlans),
    [settings.recurringRules, installmentPlans],
  );

  const visibleExpenseAccounts = settings.expenseAccounts.filter((a) => a.name !== '待分類');

  useEffect(() => {
    if (!recCatId && visibleExpenseAccounts[0]) {
      setRecCatId(visibleExpenseAccounts[0].id);
    }
  }, [recCatId, visibleExpenseAccounts]);

  async function handleAddRecurring(e: React.FormEvent) {
    e.preventDefault();
    if (!recTitle.trim() || !recAmount.trim()) return;
    setError(null);
    try {
      const amountCents = parseHkdStringToCents(recAmount);
      const dayOfMonth = Number(recDay);
      if (amountCents <= 0) throw new Error('固定帳單金額須大於 0');
      if (!Number.isInteger(dayOfMonth) || dayOfMonth < 1 || dayOfMonth > 31) {
        throw new Error('扣款日須為 1-31');
      }
      setSaving(true);
      await api.updateSettings({
        upsertRecurringRule: {
          title: recTitle.trim(),
          merchantPattern: recPattern.trim() || recTitle.trim(),
          amountCents,
          dayOfMonth,
          expenseAccountId: recCatId || null,
          accountId: recAccountId || null,
          isActive: true,
        },
      });
      setRecTitle('');
      setRecPattern('');
      setRecAmount('');
      setRecAccountId('');
      onUpdated('settings');
      showToast('已新增固定開支／訂閱');
    } catch (err) {
      setError(err instanceof Error ? err.message : '新增訂閱失敗');
    } finally {
      setSaving(false);
    }
  }

  function startEditRecurring(rr: RecurringRuleDto) {
    setEditingRecId(rr.id);
    setEditRecTitle(rr.title);
    setEditRecPattern(rr.merchantPattern ?? '');
    setEditRecAmount(centsToDecimalString(rr.amountCents));
    setEditRecDay(String(rr.dayOfMonth));
    setEditRecCatId(rr.expenseAccountId ?? visibleExpenseAccounts[0]?.id ?? '');
    setEditRecAccountId(rr.accountId ?? '');
    setError(null);
  }

  async function handleSaveRecurring(rr: RecurringRuleDto) {
    setError(null);
    if (!editRecTitle.trim()) {
      setError('固定訂閱名稱不可為空');
      return;
    }
    try {
      const amountCents = parseHkdStringToCents(editRecAmount);
      const dayOfMonth = Number(editRecDay);
      if (amountCents <= 0) throw new Error('固定帳單金額須大於 0');
      if (!Number.isInteger(dayOfMonth) || dayOfMonth < 1 || dayOfMonth > 31) {
        throw new Error('扣款日須為 1-31');
      }
      setSaving(true);
      await api.updateSettings({
        upsertRecurringRule: {
          id: rr.id,
          title: editRecTitle.trim(),
          merchantPattern: editRecPattern.trim() || null,
          amountCents,
          dayOfMonth,
          expenseAccountId: editRecCatId || null,
          accountId: editRecAccountId || null,
          isActive: rr.isActive,
        },
      });
      setEditingRecId(null);
      onUpdated('settings');
      showToast('已更新固定訂閱規則');
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新訂閱失敗');
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleRecurring(rr: RecurringRuleDto) {
    setError(null);
    try {
      await api.updateSettings({
        upsertRecurringRule: {
          id: rr.id,
          title: rr.title,
          merchantPattern: rr.merchantPattern,
          amountCents: rr.amountCents,
          dayOfMonth: rr.dayOfMonth,
          expenseAccountId: rr.expenseAccountId,
          accountId: rr.accountId ?? null,
          isActive: !rr.isActive,
        },
      });
      onUpdated('settings');
      showToast(rr.isActive ? `已暫停「${rr.title}」` : `已啟用「${rr.title}」`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '切換訂閱狀態失敗');
    }
  }

  async function handleDeleteRecurring(id: string) {
    setError(null);
    try {
      await api.updateSettings({ deleteRecurringRuleId: id });
      onUpdated('settings');
      showToast('已刪除固定訂閱');
    } catch (err) {
      setError(err instanceof Error ? err.message : '刪除失敗');
    }
  }

  return (
    <div className="space-y-4 animate-tab-enter">
      {/* v3.9: 訂閱年化成本雷達 */}
      <section className="ios-card p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[#FF9500]/14 text-[#C93400] dark:bg-[#FF9F0A]/22 dark:text-[#FF9F0A]">
              <Radar className="h-4 w-4" />
            </span>
            <div>
              <h3 className="text-[14px] font-bold text-[#1D1D1F] dark:text-white">
                訂閱年化成本雷達
              </h3>
              <p className="text-[11px] text-[#8E8E93]">
                {radar.activeRecurringCount} 項啟用訂閱
                {radar.monthlyInstallmentsCents > 0 ? ' ＋ 進行中分期' : ''}
              </p>
            </div>
          </div>
          <span className="rounded-full bg-[#FF9500]/12 px-2.5 py-1 text-[10px] font-bold tabular-nums text-[#C93400] dark:bg-[#FF9F0A]/20 dark:text-[#FF9F0A]">
            本月已付 {radar.paidCount}/{radar.activeRecurringCount}
          </span>
        </div>

        <div className="mt-3 grid grid-cols-2 gap-3 border-t border-black/[0.06] pt-3 dark:border-white/[0.08]">
          <div>
            <p className="text-[11px] text-[#8E8E93]">每月固定承擔</p>
            <p className="mt-0.5 text-[18px] font-bold tabular-nums text-[#1D1D1F] dark:text-white">
              {displayHkd(radar.combinedMonthlyFixedCents, hideAmounts, { hideZeroCents: true })}
            </p>
            {radar.monthlyInstallmentsCents > 0 && (
              <p className="text-[10px] tabular-nums text-[#8E8E93]">
                含分期 {displayHkd(radar.monthlyInstallmentsCents, hideAmounts, { hideZeroCents: true })}
              </p>
            )}
          </div>
          <div className="border-l border-black/[0.06] pl-3 dark:border-white/[0.08]">
            <p className="text-[11px] text-[#8E8E93]">推算全年支出 (×12)</p>
            <p className="mt-0.5 text-[18px] font-bold tabular-nums text-[#FF9500] dark:text-[#FF9F0A]">
              {displayHkd(radar.combinedAnnualizedFixedCents, hideAmounts, { hideZeroCents: true })}
            </p>
            <p className="text-[10px] tabular-nums text-[#8E8E93]">
              尚待扣帳 {displayHkd(radar.unpaidCentsThisCycle, hideAmounts, { hideZeroCents: true })}
            </p>
          </div>
        </div>

        {radar.activeRecurringCount > 0 && (
          <div className="mt-3">
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#767680]/15 dark:bg-[#767680]/30">
              <div
                className="h-full rounded-full bg-[#34C759] transition-colors duration-300 dark:bg-[#30D158]"
                style={{ width: hideAmounts ? '0%' : `${radar.paidProgressPct}%` }}
              />
            </div>
          </div>
        )}

        {radar.hikedItems.length > 0 && (
          <div className="mt-3 flex items-start gap-2 rounded-xl bg-[#FF3B30]/10 px-3 py-2 text-[11px] text-[#D70015] dark:bg-[#FF453A]/18 dark:text-[#FF453A]">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>
              加價留意：{radar.hikedItems.map((h) => `${h.title} (+${displayHkd(h.hikeDeltaCents!, hideAmounts)})`).join('、')}
            </span>
          </div>
        )}
      </section>

      {discovered.length > 0 && (
        <section className="ios-card space-y-2.5 p-4">
          <div>
            <h3 className="text-[14px] font-bold text-[#1D1D1F] dark:text-white">
              自動發現 {discovered.length} 個疑似未登記固定訂閱
            </h3>
            <p className="text-[11px] text-[#8E8E93]">
              以下商戶連續多月出現且銀碼穩定，一鍵納入訂閱雷達防止「隱形漏水」
            </p>
          </div>
          <div className="space-y-2">
            {discovered.map((cand) => (
              <div
                key={cand.normalizedKey}
                className="flex items-center justify-between gap-2 rounded-xl bg-[#F2F2F7]/85 px-3 py-2.5 dark:bg-[#2C2C2E]"
              >
                <div className="min-w-0">
                  <p className="truncate text-[13px] font-bold text-[#1D1D1F] dark:text-white">
                    {cand.merchantName}
                  </p>
                  <p className="text-[11px] tabular-nums text-[#8E8E93]">
                    約 {displayHkd(cand.estimatedMonthlyCents, hideAmounts, { hideZeroCents: true })}/月（年約{' '}
                    {displayHkd(cand.annualizedCents, hideAmounts, { hideZeroCents: true })}）· 每月約 {cand.typicalDayOfMonth}{' '}
                    號 · 已見 {cand.monthsObserved} 個月
                  </p>
                </div>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleAdoptDiscovered(cand)}
                  className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#007AFF] px-3 py-1.5 text-[11px] font-bold text-white transition active:scale-[0.97] disabled:opacity-50 dark:bg-[#0A84FF]"
                >
                  <Plus className="h-3 w-3" />
                  加入雷達
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      <section className="ios-card space-y-3 p-4">
        <h3 className="text-[15px] font-semibold text-[#1D1D1F] dark:text-white">
          固定訂閱與帳單規則
        </h3>
      <div className="divide-y divide-black/[0.06] dark:divide-white/[0.08]">
        {settings.recurringRules.map((rr) => {
          const isEditing = editingRecId === rr.id;
          return (
            <div key={rr.id} className="py-2.5 first:pt-0 last:pb-0">
              {!isEditing ? (
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <p
                        className={`truncate text-xs font-semibold ${
                          rr.isActive
                            ? 'text-[#1D1D1F] dark:text-white'
                            : 'text-[#8E8E93] line-through'
                        }`}
                      >
                        {rr.title}
                      </p>
                      {!rr.isActive && (
                        <span className="rounded bg-[#767680]/15 px-1 py-0.5 text-[9px] text-[#8E8E93]">
                          已暫停
                        </span>
                      )}
                    </div>
                    <p className="truncate text-[11px] text-[#8E8E93]">
                      每月 {rr.dayOfMonth} 日 · {rr.expenseAccountName ?? '未指定分類'}
                      {rr.accountName ? ` · ${rr.accountName}` : ''} · 關鍵字:{' '}
                      {rr.merchantPattern ?? '-'}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <div className="text-right">
                      <span className="block text-xs font-bold tabular-nums text-[#1D1D1F] dark:text-white">
                        {displayHkd(rr.amountCents, hideAmounts)}
                      </span>
                      {rr.isActive && (
                        <span className="block text-[9px] tabular-nums text-[#8E8E93]">
                          {displayHkd(rr.amountCents * 12, hideAmounts, { showPrefix: false, hideZeroCents: true })}/年
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={rr.isActive}
                      aria-label={`${rr.isActive ? '暫停' : '啟用'} ${rr.title}`}
                      onClick={() => void handleToggleRecurring(rr)}
                      className={`relative inline-flex h-5 w-8 shrink-0 items-center rounded-full transition ${
                        rr.isActive
                          ? 'bg-[#34C759] dark:bg-[#30D158]'
                          : 'bg-[#767680]/30 dark:bg-[#39393D]'
                      }`}
                    >
                      <span
                        className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition ${
                          rr.isActive ? 'translate-x-3.5' : 'translate-x-1'
                        }`}
                      />
                    </button>
                    <button
                      type="button"
                      onClick={() => startEditRecurring(rr)}
                      aria-label={`編輯 ${rr.title}`}
                      className="flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg p-2 text-[#8E8E93] hover:bg-black/[0.04] hover:text-[#1D1D1F] dark:hover:bg-white/[0.06] dark:hover:text-white"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeleteRecurring(rr.id)}
                      aria-label={`刪除 ${rr.title}`}
                      className="flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg p-2 text-[#8E8E93] hover:bg-[#FF3B30]/10 hover:text-[#FF3B30] dark:hover:bg-[#FF453A]/15 dark:hover:text-[#FF453A]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-2 rounded-xl border border-[#007AFF]/25 bg-[#007AFF]/[0.05] p-2.5 dark:border-[#0A84FF]/35 dark:bg-[#0A84FF]/10">
                  <input
                    type="text"
                    value={editRecTitle}
                    onChange={(e) => setEditRecTitle(e.target.value)}
                    placeholder="名稱"
                    className="rounded-lg border border-black/[0.08] bg-white px-2.5 py-1.5 text-xs text-[#1D1D1F] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white"
                  />
                  <PrivacyAmountInput
                    hideAmounts={hideAmounts}
                    type="text"
                    inputMode="decimal"
                    value={editRecAmount}
                    onChange={(e) => setEditRecAmount(e.target.value)}
                    placeholder="金額 HK$"
                    className="rounded-lg border border-black/[0.08] bg-white px-2.5 py-1.5 text-right text-xs font-semibold tabular-nums text-[#1D1D1F] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white"
                  />
                  <input
                    type="text"
                    value={editRecPattern}
                    onChange={(e) => setEditRecPattern(e.target.value)}
                    placeholder="比對商戶關鍵字"
                    className="rounded-lg border border-black/[0.08] bg-white px-2.5 py-1.5 text-xs text-[#1D1D1F] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white"
                  />
                  <div className="flex gap-1.5">
                    <input
                      type="number"
                      min={1}
                      max={31}
                      value={editRecDay}
                      onChange={(e) => setEditRecDay(e.target.value)}
                      className="w-14 rounded-lg border border-black/[0.08] bg-white px-2 py-1.5 text-xs tabular-nums text-[#1D1D1F] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white"
                      title="每月扣款日"
                    />
                    <select
                      value={editRecCatId}
                      onChange={(e) => setEditRecCatId(e.target.value)}
                      className="min-w-0 flex-1 rounded-lg border border-black/[0.08] bg-white px-2 py-1.5 text-xs text-[#1D1D1F] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white"
                    >
                      <option value="">不指定分類</option>
                      {visibleExpenseAccounts.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <select
                    aria-label="編輯綁定付款帳戶"
                    value={editRecAccountId}
                    onChange={(e) => setEditRecAccountId(e.target.value)}
                    className="col-span-2 rounded-lg border border-black/[0.08] bg-white px-2.5 py-1.5 text-xs text-[#1D1D1F] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white"
                  >
                    <option value="">不綁定付款帳戶（到期使用預設帳戶）</option>
                    {settings.paymentAccounts.map((acc) => (
                      <option key={acc.id} value={acc.id}>
                        {acc.icon ? `${acc.icon} ` : ''}
                        {acc.name}
                      </option>
                    ))}
                  </select>
                  <div className="col-span-2 flex justify-end gap-1.5">
                    <button
                      type="button"
                      onClick={() => setEditingRecId(null)}
                      className="rounded-lg bg-white px-2.5 py-1 text-[11px] font-semibold text-[#6E6E73] ring-1 ring-black/[0.08] dark:bg-[#2C2C2E] dark:text-[#98989D] dark:ring-white/[0.1]"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => void handleSaveRecurring(rr)}
                      className="rounded-lg bg-[#007AFF] px-2.5 py-1 text-[11px] font-semibold text-white active:opacity-80 dark:bg-[#0A84FF]"
                    >
                      儲存
                    </button>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>

      <form
        onSubmit={handleAddRecurring}
        className="grid grid-cols-2 gap-2 border-t border-black/[0.06] pt-3 dark:border-white/[0.08]"
      >
        <input
          type="text"
          placeholder="名稱 (例：Disney+)"
          value={recTitle}
          onChange={(e) => setRecTitle(e.target.value)}
          className="rounded-xl border border-black/[0.08] bg-[#F2F2F7]/60 px-2.5 py-2 text-xs text-[#1D1D1F] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white"
        />
        <PrivacyAmountInput
          hideAmounts={hideAmounts}
          type="text"
          inputMode="decimal"
          placeholder="金額 HK$"
          value={recAmount}
          onChange={(e) => setRecAmount(e.target.value)}
          className="rounded-xl border border-black/[0.08] bg-[#F2F2F7]/60 px-2.5 py-2 text-xs tabular-nums text-[#1D1D1F] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white"
        />
        <input
          type="text"
          placeholder="比對商戶關鍵字"
          value={recPattern}
          onChange={(e) => setRecPattern(e.target.value)}
          className="rounded-xl border border-black/[0.08] bg-[#F2F2F7]/60 px-2.5 py-2 text-xs text-[#1D1D1F] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white"
        />
        <div className="flex gap-1.5">
          <input
            type="number"
            min={1}
            max={31}
            value={recDay}
            onChange={(e) => setRecDay(e.target.value)}
            className="w-16 rounded-xl border border-black/[0.08] bg-[#F2F2F7]/60 px-2 py-2 text-xs tabular-nums text-[#1D1D1F] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white"
            title="每月扣款日"
          />
          <select
            value={recCatId}
            onChange={(e) => setRecCatId(e.target.value)}
            className="min-w-0 flex-1 rounded-xl border border-black/[0.08] bg-[#F2F2F7]/60 px-2 py-2 text-xs text-[#1D1D1F] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white"
          >
            {visibleExpenseAccounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </div>
        <select
          aria-label="新增固定訂閱綁定帳戶"
          value={recAccountId}
          onChange={(e) => setRecAccountId(e.target.value)}
          className="col-span-2 rounded-xl border border-black/[0.08] bg-[#F2F2F7]/60 px-2.5 py-2 text-xs text-[#1D1D1F] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white"
        >
          <option value="">不綁定付款帳戶（到期自動使用預設帳戶）</option>
          {settings.paymentAccounts.map((acc) => (
            <option key={acc.id} value={acc.id}>
              {acc.icon ? `${acc.icon} ` : ''}
              {acc.name}
            </option>
          ))}
        </select>
        <button
          type="submit"
          disabled={saving}
          className="col-span-2 inline-flex items-center justify-center gap-1 rounded-xl bg-[#007AFF] py-2.5 text-xs font-semibold text-white active:opacity-80 disabled:opacity-50 dark:bg-[#0A84FF]"
        >
          <Plus className="h-3.5 w-3.5" /> 新增固定訂閱
        </button>
      </form>
      </section>
    </div>
  );
}
