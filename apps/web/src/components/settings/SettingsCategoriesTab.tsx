import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Pencil,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import {
  centsToDecimalString,
  parseHkdStringToCents,
  type AccountDto,
  type SettingsResponseDto,
} from '@ledgerflow/shared';
import { api, isCategoryDeleteConflict, type RefreshScope } from '../../lib/api';
import { displayHkd, usePrivacyMode } from '../../lib/privacy';
import { ModalSheet } from '../ModalSheet';
import { PrivacyAmountInput } from '../PrivacyAmountInput';

interface SettingsCategoriesTabProps {
  settings: SettingsResponseDto;
  orderedCategories: AccountDto[];
  saving: boolean;
  setSaving: (v: boolean) => void;
  setError: (msg: string | null) => void;
  showToast: (msg: string) => void;
  onUpdated: (scope?: RefreshScope) => void;
}

const CATEGORY_ICON_PRESETS = ['🍜', '🚇', '🧋', '🍻', '🧻', '💡', '🏠', '🛒', '🎬', '🛍️', '💊', '💝', '📌'];

export function SettingsCategoriesTab({
  settings,
  orderedCategories,
  saving,
  setSaving,
  setError,
  showToast,
  onUpdated,
}: SettingsCategoriesTabProps) {
  const [hideAmounts] = usePrivacyMode();
  const [newCatName, setNewCatName] = useState('');
  const [newCatIcon, setNewCatIcon] = useState('📌');
  const [newCatBudget, setNewCatBudget] = useState('500');
  const [newCatEssential, setNewCatEssential] = useState(false);

  const [editingCatId, setEditingCatId] = useState<string | null>(null);
  const [editCatName, setEditCatName] = useState('');
  const [editCatIcon, setEditCatIcon] = useState('📌');
  const [editCatBudget, setEditCatBudget] = useState('0.00');
  const [editCatEssential, setEditCatEssential] = useState(false);

  const [pendingDeleteConfirm, setPendingDeleteConfirm] = useState<AccountDto | null>(null);
  const [deleteResolution, setDeleteResolution] = useState<{
    category: AccountDto;
    usageCount: number;
    reassignToAccountId: string;
  } | null>(null);

  const envelopeByCatId = useMemo(() => {
    const map = new Map<string, SettingsResponseDto['envelopes'][number]>();
    for (const env of settings.envelopes) {
      map.set(env.expenseAccountId, env);
    }
    return map;
  }, [settings.envelopes]);

  const visibleExpenseAccounts = settings.expenseAccounts.filter((a) => a.name !== '待分類');
  const pendingFallbackCat = (settings.allExpenseAccounts ?? settings.expenseAccounts).find(
    (a) => a.name === '待分類',
  );

  async function handleCreateCategory(e: React.FormEvent) {
    e.preventDefault();
    if (!newCatName.trim()) return;
    setError(null);
    try {
      const allocatedCents = newCatBudget.trim() ? parseHkdStringToCents(newCatBudget) : 0;
      if (allocatedCents < 0) throw new Error('預算不可為負數');
      setSaving(true);
      await api.updateSettings({
        createExpenseCategory: {
          name: newCatName.trim(),
          icon: newCatIcon.trim() || '📌',
          allocatedCents,
          isEssential: newCatEssential,
        },
      });
      setNewCatName('');
      setNewCatIcon('📌');
      setNewCatBudget('500');
      setNewCatEssential(false);
      onUpdated('accounts');
      showToast('已新增支出分類');
    } catch (err) {
      setError(err instanceof Error ? err.message : '新增分類失敗');
    } finally {
      setSaving(false);
    }
  }

  function startEditCategory(cat: AccountDto) {
    const env = envelopeByCatId.get(cat.id);
    setEditingCatId(cat.id);
    setEditCatName(cat.name);
    setEditCatIcon(env?.icon || cat.icon || '📌');
    setEditCatBudget(centsToDecimalString(env?.allocatedCents ?? 0));
    setEditCatEssential(env?.isEssential ?? false);
    setError(null);
  }

  async function handleSaveCategoryEdit(catId: string) {
    setError(null);
    if (!editCatName.trim()) {
      setError('分類名稱不可為空');
      return;
    }
    let allocatedCents = 0;
    try {
      allocatedCents = editCatBudget.trim() ? parseHkdStringToCents(editCatBudget) : 0;
      if (allocatedCents < 0) throw new Error('預算不可為負數');
    } catch (err) {
      setError(err instanceof Error ? err.message : '預算格式無效');
      return;
    }

    setSaving(true);
    try {
      await api.updateSettings({
        updateExpenseCategory: {
          accountId: catId,
          name: editCatName.trim(),
          icon: editCatIcon.trim() || '📌',
          allocatedCents,
          isEssential: editCatEssential,
          monthKey: settings.monthKey,
        },
      });
      setEditingCatId(null);
      onUpdated('accounts');
      showToast('已更新分類與信封設定');
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新分類失敗');
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleCategory(cat: AccountDto) {
    setError(null);
    try {
      await api.updateSettings({
        updateExpenseCategory: { accountId: cat.id, isActive: !cat.isActive },
      });
      onUpdated('accounts');
      showToast(cat.isActive ? `已停用「${cat.name}」` : `已啟用「${cat.name}」`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新分類狀態失敗');
    }
  }

  async function handleReorderCategory(index: number, direction: -1 | 1) {
    const targetIdx = index + direction;
    if (targetIdx < 0 || targetIdx >= orderedCategories.length) return;
    const next = [...orderedCategories];
    const [moved] = next.splice(index, 1);
    if (!moved) return;
    next.splice(targetIdx, 0, moved);

    const ids = next.map((c) => c.id);
    if (pendingFallbackCat && !ids.includes(pendingFallbackCat.id)) {
      ids.push(pendingFallbackCat.id);
    }

    setSaving(true);
    setError(null);
    try {
      await api.updateSettings({ reorderExpenseCategories: ids });
      onUpdated('accounts');
    } catch (err) {
      setError(err instanceof Error ? err.message : '調整分類排序失敗');
    } finally {
      setSaving(false);
    }
  }

  async function handleSafeDeleteCategory(cat: AccountDto) {
    setError(null);
    setSaving(true);
    try {
      const res = await api.deleteCategoryAccount(cat.id);
      if (editingCatId === cat.id) setEditingCatId(null);
      onUpdated('accounts');
      showToast(
        res.mode === 'hard_delete'
          ? `已永久刪除未使用的分類「${cat.name}」`
          : `已停用分類「${cat.name}」`,
      );
    } catch (err) {
      if (isCategoryDeleteConflict(err)) {
        const firstOtherActive =
          visibleExpenseAccounts.find((a) => a.id !== cat.id)?.id ?? '';
        setDeleteResolution({
          category: cat,
          usageCount: err.data.usageCount,
          reassignToAccountId: firstOtherActive,
        });
      } else {
        setError(err instanceof Error ? err.message : '刪除分類失敗');
      }
    } finally {
      setSaving(false);
    }
  }

  async function handleResolveDelete(mode: 'disable' | 'reassign') {
    if (!deleteResolution) return;
    setError(null);
    if (mode === 'reassign' && !deleteResolution.reassignToAccountId) {
      setError('請選擇要轉移歷史交易的目標分類');
      return;
    }

    setSaving(true);
    try {
      await api.deleteCategoryAccount(deleteResolution.category.id, {
        mode,
        reassignToAccountId:
          mode === 'reassign' ? deleteResolution.reassignToAccountId : undefined,
      });
      const catName = deleteResolution.category.name;
      setDeleteResolution(null);
      setEditingCatId(null);
      onUpdated('accounts');
      showToast(
        mode === 'disable'
          ? `已停用「${catName}」並保留所有歷史交易`
          : `已將「${catName}」歷史交易轉移並刪除原分類`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : '處理分類刪除失敗');
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <section className="ios-card space-y-3 p-4 animate-tab-enter">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Tag className="h-4 w-4 text-[#007AFF] dark:text-[#0A84FF]" />
            <h3 className="text-[15px] font-semibold text-[#1D1D1F] dark:text-white">
              分類與信封管理
            </h3>
          </div>
          <span className="text-[11px] text-[#8E8E93]">支援改名、圖示、排序及安全刪除</span>
        </div>

        <form
          onSubmit={handleCreateCategory}
          className="space-y-2 rounded-2xl bg-[#F2F2F7] p-2.5 dark:bg-[#2C2C2E]"
        >
          <div className="flex gap-1.5">
            <input
              type="text"
              value={newCatIcon}
              onChange={(e) => setNewCatIcon(e.target.value)}
              className="w-11 rounded-xl border border-black/[0.08] bg-white px-2 py-2 text-center text-sm dark:border-white/[0.1] dark:bg-[#1C1C1E]"
              title="圖示 Emoji"
            />
            <input
              type="text"
              placeholder="新分類名稱 (例：健身)"
              value={newCatName}
              onChange={(e) => setNewCatName(e.target.value)}
              className="min-w-0 flex-1 rounded-xl border border-black/[0.08] bg-white px-2.5 py-2 text-xs text-[#1D1D1F] dark:border-white/[0.1] dark:bg-[#1C1C1E] dark:text-white"
            />
            <input
              type="text"
              inputMode="decimal"
              placeholder="預算"
              value={newCatBudget}
              onChange={(e) => setNewCatBudget(e.target.value)}
              className="w-20 rounded-xl border border-black/[0.08] bg-white px-2 py-2 text-right text-xs tabular-nums text-[#1D1D1F] dark:border-white/[0.1] dark:bg-[#1C1C1E] dark:text-white"
            />
            <button
              type="submit"
              disabled={saving}
              className="rounded-xl bg-[#007AFF] px-3 py-2 text-xs font-semibold text-white transition active:opacity-80 disabled:opacity-60 dark:bg-[#0A84FF]"
            >
              新增
            </button>
          </div>
          <label className="inline-flex items-center gap-1.5 text-[11px] text-[#6E6E73] dark:text-[#98989D]">
            <input
              type="checkbox"
              checked={newCatEssential}
              onChange={(e) => setNewCatEssential(e.target.checked)}
              className="h-3.5 w-3.5 rounded accent-[#007AFF]"
            />
            標記為每月必要開支
          </label>
        </form>

        <div className="divide-y divide-black/[0.06] dark:divide-white/[0.08]">
          {orderedCategories.map((cat, idx) => {
            const env = envelopeByCatId.get(cat.id);
            const displayIcon = env?.icon || cat.icon || '📌';
            const isEditing = editingCatId === cat.id;

            return (
              <div key={cat.id} className="py-2.5 first:pt-0 last:pb-0">
                {!isEditing ? (
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="text-base leading-none">{displayIcon}</span>
                        <span
                          className={`truncate text-xs font-semibold ${
                            cat.isActive
                              ? 'text-[#1D1D1F] dark:text-white'
                              : 'text-[#8E8E93] line-through'
                          }`}
                        >
                          {cat.name}
                        </span>
                        {env?.isEssential && (
                          <span className="rounded bg-[#5856D6]/12 px-1.5 py-0.5 text-[9px] font-semibold text-[#5856D6] dark:bg-[#5E5CE6]/22 dark:text-[#A5A4FF]">
                            必要
                          </span>
                        )}
                        {!cat.isActive && (
                          <span className="rounded bg-[#767680]/15 px-1.5 py-0.5 text-[9px] text-[#8E8E93]">
                            已停用
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 text-[11px] tabular-nums text-[#8E8E93]">
                        本週期預算：{displayHkd(env?.allocatedCents ?? 0, hideAmounts)}
                        {env ? ` · 已用 ${displayHkd(env.spentCents, hideAmounts)}` : ''}
                      </p>
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        disabled={idx === 0 || saving}
                        onClick={() => void handleReorderCategory(idx, -1)}
                        aria-label={`上移 ${cat.name}`}
                        className="flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg border border-black/[0.08] p-2 text-[#8E8E93] hover:bg-black/[0.04] disabled:opacity-30 dark:border-white/[0.1] dark:hover:bg-white/[0.06]"
                      >
                        <ArrowUp className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={idx === orderedCategories.length - 1 || saving}
                        onClick={() => void handleReorderCategory(idx, 1)}
                        aria-label={`下移 ${cat.name}`}
                        className="flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg border border-black/[0.08] p-2 text-[#8E8E93] hover:bg-black/[0.04] disabled:opacity-30 dark:border-white/[0.1] dark:hover:bg-white/[0.06]"
                      >
                        <ArrowDown className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={cat.isActive}
                        aria-label={`${cat.isActive ? '停用' : '啟用'} ${cat.name}`}
                        onClick={() => void handleToggleCategory(cat)}
                        className={`relative mx-0.5 inline-flex h-5 w-8 shrink-0 items-center rounded-full transition ${
                          cat.isActive
                            ? 'bg-[#34C759] dark:bg-[#30D158]'
                            : 'bg-[#767680]/30 dark:bg-[#39393D]'
                        }`}
                      >
                        <span
                          className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition ${
                            cat.isActive ? 'translate-x-3.5' : 'translate-x-1'
                          }`}
                        />
                      </button>
                      <button
                        type="button"
                        onClick={() => startEditCategory(cat)}
                        aria-label={`編輯 ${cat.name}`}
                        className="flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg border border-black/[0.08] p-2 text-[#6E6E73] hover:bg-black/[0.04] dark:border-white/[0.1] dark:text-[#98989D] dark:hover:bg-white/[0.06]"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => setPendingDeleteConfirm(cat)}
                        aria-label={`刪除 ${cat.name}`}
                        className="flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg border border-black/[0.08] p-2 text-[#8E8E93] hover:border-[#FF3B30]/30 hover:bg-[#FF3B30]/10 hover:text-[#FF3B30] dark:border-white/[0.1] dark:hover:bg-[#FF453A]/15 dark:hover:text-[#FF453A]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-2 rounded-xl border border-[#007AFF]/25 bg-[#007AFF]/[0.05] p-2.5 dark:border-[#0A84FF]/35 dark:bg-[#0A84FF]/10">
                    <div className="flex gap-1.5">
                      <input
                        type="text"
                        value={editCatIcon}
                        onChange={(e) => setEditCatIcon(e.target.value)}
                        maxLength={8}
                        aria-label="分類圖示"
                        className="w-11 rounded-lg border border-black/[0.08] bg-white px-2 py-1.5 text-center text-sm dark:border-white/[0.1] dark:bg-[#2C2C2E]"
                      />
                      <input
                        type="text"
                        value={editCatName}
                        onChange={(e) => setEditCatName(e.target.value)}
                        maxLength={30}
                        aria-label="分類名稱"
                        className="min-w-0 flex-1 rounded-lg border border-black/[0.08] bg-white px-2.5 py-1.5 text-xs font-semibold text-[#1D1D1F] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white"
                      />
                      <PrivacyAmountInput
                        hideAmounts={hideAmounts}
                        type="text"
                        inputMode="decimal"
                        value={editCatBudget}
                        onChange={(e) => setEditCatBudget(e.target.value)}
                        aria-label="分類預算"
                        className="w-24 rounded-lg border border-black/[0.08] bg-white px-2 py-1.5 text-right text-xs font-semibold tabular-nums text-[#1D1D1F] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white"
                      />
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {CATEGORY_ICON_PRESETS.map((preset) => (
                        <button
                          key={preset}
                          type="button"
                          onClick={() => setEditCatIcon(preset)}
                          className={`flex h-6 w-6 items-center justify-center rounded text-xs ${
                            editCatIcon === preset
                              ? 'bg-[#007AFF]/20 ring-1 ring-[#007AFF] dark:bg-[#0A84FF]/30 dark:ring-[#0A84FF]'
                              : 'bg-white hover:bg-[#F2F2F7] dark:bg-[#2C2C2E]'
                          }`}
                        >
                          {preset}
                        </button>
                      ))}
                    </div>
                    <div className="flex items-center justify-between">
                      <label className="inline-flex items-center gap-1.5 text-[11px] text-[#6E6E73] dark:text-[#98989D]">
                        <input
                          type="checkbox"
                          checked={editCatEssential}
                          onChange={(e) => setEditCatEssential(e.target.checked)}
                          className="h-3.5 w-3.5 rounded accent-[#007AFF]"
                        />
                        必要開支
                      </label>
                      <div className="flex gap-1.5">
                        <button
                          type="button"
                          onClick={() => setEditingCatId(null)}
                          className="rounded-lg bg-white px-2.5 py-1 text-[11px] font-semibold text-[#6E6E73] ring-1 ring-black/[0.08] dark:bg-[#2C2C2E] dark:text-[#98989D] dark:ring-white/[0.1]"
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => void handleSaveCategoryEdit(cat.id)}
                          className="rounded-lg bg-[#007AFF] px-2.5 py-1 text-[11px] font-semibold text-white active:opacity-80 dark:bg-[#0A84FF]"
                        >
                          儲存
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* 安全刪除分類解決方案彈窗 */}
      {/* v8.6: 刪除分類前二次確認彈窗（對齊帳本刪除體驗） */}
      <ModalSheet
        open={Boolean(pendingDeleteConfirm)}
        onClose={() => setPendingDeleteConfirm(null)}
        ariaLabel="確認刪除分類"
        panelClassName="space-y-4 p-5"
      >
        {pendingDeleteConfirm && (
          <>
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2">
                <AlertTriangle className="h-5 w-5 shrink-0 text-[#FF3B30] dark:text-[#FF453A]" />
                <div>
                  <h4 className="text-base font-bold text-[#1D1D1F] dark:text-white">
                    確定要刪除分類「{pendingDeleteConfirm.icon ? `${pendingDeleteConfirm.icon} ` : ''}
                    {pendingDeleteConfirm.name}」？
                  </h4>
                  <p className="mt-0.5 text-xs text-[#6E6E73] dark:text-[#98989D]">
                    若此分類尚無交易會永久移除；若已有歷史交易，下一步可選擇停用或安全轉移至其他分類。
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPendingDeleteConfirm(null)}
                aria-label="關閉確認視窗"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#767680]/14 text-[#6E6E73] dark:bg-[#767680]/28 dark:text-[#AEAEB2]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={saving}
                onClick={() => setPendingDeleteConfirm(null)}
                className="rounded-xl bg-[#767680]/14 px-4 py-2 text-xs font-semibold text-[#1D1D1F] transition active:opacity-75 dark:bg-[#2C2C2E] dark:text-white"
              >
                取消
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => {
                  const target = pendingDeleteConfirm;
                  setPendingDeleteConfirm(null);
                  void handleSafeDeleteCategory(target);
                }}
                className="rounded-xl bg-[#FF3B30] px-4 py-2 text-xs font-semibold text-white transition active:opacity-80 disabled:opacity-50 dark:bg-[#FF453A]"
              >
                {saving ? '處理中...' : '確認刪除'}
              </button>
            </div>
          </>
        )}
      </ModalSheet>

      <ModalSheet
        open={Boolean(deleteResolution)}
        onClose={() => setDeleteResolution(null)}
        ariaLabel="安全刪除分類確認"
        panelClassName="p-5 pt-2.5 sm:pt-5 safe-bottom"
      >
        {deleteResolution && (
          <>
            <div className="mb-3 flex items-center justify-between">
              <div className="flex items-center gap-2 text-[#FF9500] dark:text-[#FF9F0A]">
                <AlertTriangle className="h-5 w-5" />
                <h3 className="text-base font-bold text-[#1D1D1F] dark:text-white">
                  安全刪除分類確認
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setDeleteResolution(null)}
                aria-label="關閉"
                className="flex h-10 w-10 items-center justify-center rounded-full text-[#6E6E73] hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <p className="mb-4 text-xs leading-relaxed text-[#6E6E73] dark:text-[#98989D]">
              分類「<strong>{deleteResolution.category.name}</strong>」目前關聯{' '}
              <strong>{deleteResolution.usageCount}</strong> 筆歷史交易分錄。為確保複式帳簿平衡與歷史紀錄完整，請選擇處理方式：
            </p>

            <div className="space-y-3">
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleResolveDelete('disable')}
                className="w-full rounded-2xl border border-black/[0.08] bg-white p-3 text-left transition hover:bg-[#F2F2F7] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:hover:bg-[#3A3A3C]"
              >
                <p className="text-xs font-bold text-[#1D1D1F] dark:text-white">
                  停用分類（保留歷史）
                </p>
                <p className="mt-0.5 text-[11px] text-[#6E6E73] dark:text-[#98989D]">
                  從快速記帳與日常選單隱藏，但完整保留既有交易紀錄與統計數字。
                </p>
              </button>

              <div className="space-y-2 rounded-2xl border border-[#FF3B30]/25 bg-[#FF3B30]/[0.06] p-3 dark:border-[#FF453A]/35 dark:bg-[#FF453A]/12">
                <p className="text-xs font-bold text-[#D70015] dark:text-[#FF453A]">
                  轉移歷史交易至其他分類並刪除
                </p>
                <p className="text-[11px] text-[#6E6E73] dark:text-[#98989D]">
                  將上述 {deleteResolution.usageCount} 筆分錄及自動規則全數轉移至指定分類，然後永久刪除此分類。
                </p>
                <select
                  aria-label="選擇轉移目標分類"
                  value={deleteResolution.reassignToAccountId}
                  onChange={(e) =>
                    setDeleteResolution((prev) =>
                      prev ? { ...prev, reassignToAccountId: e.target.value } : null,
                    )
                  }
                  className="w-full rounded-xl border border-black/[0.08] bg-white px-3 py-2 text-xs text-[#1D1D1F] dark:border-white/[0.1] dark:bg-[#1C1C1E] dark:text-white"
                >
                  {visibleExpenseAccounts
                    .filter((a) => a.id !== deleteResolution.category.id)
                    .map((cat) => (
                      <option key={cat.id} value={cat.id}>
                        {cat.icon ? `${cat.icon} ` : ''}
                        {cat.name}
                      </option>
                    ))}
                </select>
                <button
                  type="button"
                  disabled={saving || !deleteResolution.reassignToAccountId}
                  onClick={() => void handleResolveDelete('reassign')}
                  className="min-h-[44px] w-full rounded-xl bg-[#FF3B30] py-2 text-xs font-semibold text-white active:opacity-80 disabled:opacity-50 dark:bg-[#FF453A]"
                >
                  {saving ? '處理中...' : '確認轉移歷史交易並刪除'}
                </button>
              </div>
            </div>
          </>
        )}
      </ModalSheet>
    </>
  );
}
