import { useEffect, useState } from 'react';
import { Pencil, Trash2 } from 'lucide-react';
import type { MerchantRuleDto, SettingsResponseDto } from '@ledgerflow/shared';
import { api, type RefreshScope } from '../../lib/api';

interface SettingsMerchantRulesTabProps {
  settings: SettingsResponseDto;
  saving: boolean;
  setSaving: (v: boolean) => void;
  setError: (msg: string | null) => void;
  showToast: (msg: string) => void;
  onUpdated: (scope?: RefreshScope) => void;
}

export function SettingsMerchantRulesTab({
  settings,
  saving,
  setSaving,
  setError,
  showToast,
  onUpdated,
}: SettingsMerchantRulesTabProps) {
  const [newKeyword, setNewKeyword] = useState('');
  const [newRuleCatId, setNewRuleCatId] = useState('');
  const [ruleSearch, setRuleSearch] = useState('');
  const [editingRuleId, setEditingRuleId] = useState<string | null>(null);
  const [editRuleKeyword, setEditRuleKeyword] = useState('');
  const [editRuleCatId, setEditRuleCatId] = useState('');
  const [editRulePriority, setEditRulePriority] = useState('15');

  const visibleExpenseAccounts = settings.expenseAccounts.filter((a) => a.name !== '待分類');

  useEffect(() => {
    if (!newRuleCatId && visibleExpenseAccounts[0]) {
      setNewRuleCatId(visibleExpenseAccounts[0].id);
    }
  }, [newRuleCatId, visibleExpenseAccounts]);

  async function handleAddMerchantRule(e: React.FormEvent) {
    e.preventDefault();
    if (!newKeyword.trim() || !newRuleCatId) return;
    setError(null);
    setSaving(true);
    try {
      await api.updateSettings({
        upsertMerchantRule: {
          keyword: newKeyword.trim(),
          expenseAccountId: newRuleCatId,
          priority: 15,
          isActive: true,
        },
      });
      setNewKeyword('');
      onUpdated('settings');
      showToast('已新增商戶自動分類規則');
    } catch (err) {
      setError(err instanceof Error ? err.message : '新增規則失敗');
    } finally {
      setSaving(false);
    }
  }

  function startEditMerchantRule(rule: MerchantRuleDto) {
    setEditingRuleId(rule.id);
    setEditRuleKeyword(rule.keyword);
    setEditRuleCatId(rule.expenseAccountId);
    setEditRulePriority(String(rule.priority));
    setError(null);
  }

  async function handleSaveMerchantRule(rule: MerchantRuleDto) {
    setError(null);
    if (!editRuleKeyword.trim()) {
      setError('商戶關鍵字不可為空');
      return;
    }
    const prio = Number(editRulePriority);
    if (!Number.isInteger(prio) || prio < 1 || prio > 1000) {
      setError('優先序須為 1 至 1000 的整數');
      return;
    }
    setSaving(true);
    try {
      await api.updateSettings({
        upsertMerchantRule: {
          id: rule.id,
          keyword: editRuleKeyword.trim(),
          expenseAccountId: editRuleCatId,
          priority: prio,
          isActive: rule.isActive,
        },
      });
      setEditingRuleId(null);
      onUpdated('settings');
      showToast('已更新商戶規則');
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新規則失敗');
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleMerchantRule(rule: MerchantRuleDto) {
    setError(null);
    try {
      await api.updateSettings({
        upsertMerchantRule: {
          id: rule.id,
          keyword: rule.keyword,
          expenseAccountId: rule.expenseAccountId,
          priority: rule.priority,
          isActive: !rule.isActive,
        },
      });
      onUpdated('settings');
      showToast(rule.isActive ? `已暫停規則「${rule.keyword}」` : `已啟用規則「${rule.keyword}」`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '切換規則狀態失敗');
    }
  }

  async function handleDeleteMerchantRule(id: string) {
    setError(null);
    try {
      await api.updateSettings({ deleteMerchantRuleId: id });
      onUpdated('settings');
      showToast('已刪除商戶規則');
    } catch (err) {
      setError(err instanceof Error ? err.message : '刪除規則失敗');
    }
  }

  const filteredRules = settings.merchantRules.filter((r) => {
    const q = ruleSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      r.keyword.toLowerCase().includes(q) ||
      (r.expenseAccountName ?? '').toLowerCase().includes(q)
    );
  });

  return (
    <section className="ios-card space-y-3 p-4 animate-tab-enter">
      <div className="flex items-center justify-between">
        <h3 className="text-[15px] font-semibold text-[#1D1D1F] dark:text-white">
          商戶自動分類字典（{settings.merchantRules.length} 條）
        </h3>
      </div>

      <form onSubmit={handleAddMerchantRule} className="flex gap-2">
        <input
          type="text"
          placeholder="新增關鍵字 (例：薩莉亞)"
          value={newKeyword}
          onChange={(e) => setNewKeyword(e.target.value)}
          className="min-w-0 flex-1 rounded-xl border border-black/[0.08] bg-[#F2F2F7]/60 px-3 py-2 text-xs text-[#1D1D1F] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white"
        />
        <select
          value={newRuleCatId}
          onChange={(e) => setNewRuleCatId(e.target.value)}
          className="rounded-xl border border-black/[0.08] bg-[#F2F2F7]/60 px-2.5 py-2 text-xs text-[#1D1D1F] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white"
        >
          {visibleExpenseAccounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
        <button
          type="submit"
          disabled={saving}
          className="rounded-xl bg-[#007AFF] px-3 py-2 text-xs font-semibold text-white active:opacity-80 disabled:opacity-50 dark:bg-[#0A84FF]"
        >
          新增
        </button>
      </form>

      <input
        type="search"
        placeholder="搜尋商戶關鍵字或分類..."
        value={ruleSearch}
        onChange={(e) => setRuleSearch(e.target.value)}
        className="w-full rounded-xl border border-black/[0.08] bg-[#F2F2F7] px-3 py-2 text-xs text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white dark:focus:border-[#0A84FF]"
      />

      <div className="max-h-72 space-y-1.5 overflow-y-auto pr-1">
        {filteredRules.map((rule) => {
          const isEditing = editingRuleId === rule.id;
          return (
            <div
              key={rule.id}
              className="rounded-xl bg-[#F2F2F7] px-3 py-2 text-xs dark:bg-[#2C2C2E]"
            >
              {!isEditing ? (
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <span
                      className={`font-semibold ${
                        rule.isActive ? 'text-[#1D1D1F] dark:text-white' : 'text-[#8E8E93] line-through'
                      }`}
                    >
                      {rule.keyword}
                    </span>
                    <span className="ml-2 rounded bg-[#007AFF]/12 px-1.5 py-0.5 text-[10px] font-medium text-[#007AFF] dark:bg-[#0A84FF]/20 dark:text-[#0A84FF]">
                      {rule.expenseAccountName}
                    </span>
                    <span className="ml-1.5 text-[10px] tabular-nums text-[#8E8E93]">
                      P{rule.priority}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={rule.isActive}
                      aria-label={`${rule.isActive ? '暫停' : '啟用'} ${rule.keyword}`}
                      onClick={() => void handleToggleMerchantRule(rule)}
                      className={`relative inline-flex h-5 w-8 shrink-0 items-center rounded-full transition ${
                        rule.isActive
                          ? 'bg-[#34C759] dark:bg-[#30D158]'
                          : 'bg-[#767680]/30 dark:bg-[#39393D]'
                      }`}
                    >
                      <span
                        className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition ${
                          rule.isActive ? 'translate-x-3.5' : 'translate-x-1'
                        }`}
                      />
                    </button>
                    <button
                      type="button"
                      onClick={() => startEditMerchantRule(rule)}
                      aria-label={`編輯 ${rule.keyword}`}
                      className="flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg p-2 text-[#8E8E93] hover:text-[#1D1D1F] dark:hover:text-white"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeleteMerchantRule(rule.id)}
                      className="flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg p-2 text-[#8E8E93] hover:text-[#FF3B30] dark:hover:text-[#FF453A]"
                      aria-label={`刪除 ${rule.keyword}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      value={editRuleKeyword}
                      onChange={(e) => setEditRuleKeyword(e.target.value)}
                      placeholder="關鍵字"
                      className="min-w-0 flex-1 rounded-lg border border-black/[0.08] bg-white px-2.5 py-1.5 text-xs text-[#1D1D1F] dark:border-white/[0.1] dark:bg-[#1C1C1E] dark:text-white"
                    />
                    <select
                      value={editRuleCatId}
                      onChange={(e) => setEditRuleCatId(e.target.value)}
                      className="rounded-lg border border-black/[0.08] bg-white px-2 py-1.5 text-xs text-[#1D1D1F] dark:border-white/[0.1] dark:bg-[#1C1C1E] dark:text-white"
                    >
                      {visibleExpenseAccounts.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name}
                        </option>
                      ))}
                    </select>
                    <input
                      type="number"
                      min={1}
                      max={1000}
                      value={editRulePriority}
                      onChange={(e) => setEditRulePriority(e.target.value)}
                      title="優先序 (數字越小越優先)"
                      className="w-16 rounded-lg border border-black/[0.08] bg-white px-2 py-1.5 text-right text-xs tabular-nums text-[#1D1D1F] dark:border-white/[0.1] dark:bg-[#1C1C1E] dark:text-white"
                    />
                  </div>
                  <div className="flex justify-end gap-1.5">
                    <button
                      type="button"
                      onClick={() => setEditingRuleId(null)}
                      className="rounded-lg bg-white px-2.5 py-1 text-[11px] font-semibold text-[#6E6E73] ring-1 ring-black/[0.08] dark:bg-[#1C1C1E] dark:text-[#98989D] dark:ring-white/[0.1]"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => void handleSaveMerchantRule(rule)}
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
    </section>
  );
}
