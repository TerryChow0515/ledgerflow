import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Cloud,
  Download,
  Pencil,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import type {
  AccountDto,
  LearningFeedbackSource,
  LearningSyncResult,
  LocalLearningMemoryDto,
  MerchantLearningRuleDto,
  MerchantRuleDto,
  SettingsResponseDto,
} from '@ledgerflow/shared';
import { api, type RefreshScope } from '../../lib/api';
import { formatFriendlyErrorMessage } from '../../lib/error-i18n';
import {
  applyRulePackToVault,
  HK_BUILTIN_RULE_PACKS,
  parseImportedRulePackJson,
  type HkRulePack,
} from '../../lib/hk-rule-packs';
import {
  exportDeidentifiedLearningJson,
  getLearningSyncConfig,
  saveLearningSyncConfig,
  syncDeidentifiedLearning,
  validateLearningSyncEndpointUrl,
  type LearningSyncConfig,
} from '../../lib/learning-sync';

export function filterLearningRulesForDisplay(
  rules: MerchantLearningRuleDto[],
  query: string,
): MerchantLearningRuleDto[] {
  const q = query.trim().toLowerCase();
  if (!q) return rules;
  return rules.filter(
    (r) =>
      r.displayPattern.toLowerCase().includes(q) ||
      r.normalizedPattern.toLowerCase().includes(q) ||
      (r.canonicalMerchantName ?? '').toLowerCase().includes(q) ||
      (r.expenseAccountName ?? '').toLowerCase().includes(q),
  );
}

const LEARNING_SOURCE_LABELS: Record<LearningFeedbackSource, string> = {
  quick_entry: '快速記帳',
  edit_entry: '編輯交易',
  review_queue: '待審核隊列',
  pdf_import: 'PDF 月結單',
  gmail_import: '電郵通知',
  csv_import: 'CSV 匯入',
  ocr_draft: '收據 OCR',
};

const TX_KIND_LABELS: Record<'expense' | 'income' | 'refund' | 'transfer', string> = {
  expense: '支出',
  income: '收入',
  refund: '退款',
  transfer: '內部轉帳',
};

const SYNC_STATUS_META: Record<
  LearningSyncResult['status'],
  { label: string; badgeClass: string }
> = {
  synced: {
    label: '已同步 (synced)',
    badgeClass: 'bg-[#34C759]/14 text-[#248A3D] dark:bg-[#30D158]/20 dark:text-[#30D158]',
  },
  offline: {
    label: '離線略過 (offline)',
    badgeClass: 'bg-[#FF9500]/14 text-[#C93400] dark:bg-[#FF9F0A]/20 dark:text-[#FF9F0A]',
  },
  error: {
    label: '同步錯誤 (error)',
    badgeClass: 'bg-[#FF3B30]/14 text-[#FF3B30] dark:bg-[#FF453A]/20 dark:text-[#FF453A]',
  },
  disabled: {
    label: '未啟用 (disabled)',
    badgeClass: 'bg-[#767680]/14 text-[#6E6E73] dark:bg-[#767680]/28 dark:text-[#98989D]',
  },
};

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

  // R3: 本機持續學習記憶狀態
  const [learningMemory, setLearningMemory] = useState<LocalLearningMemoryDto | null>(null);
  const [learningLoading, setLearningLoading] = useState(true);
  const [learningBusy, setLearningBusy] = useState(false);
  const [learningSearch, setLearningSearch] = useState('');
  const [confirmingReset, setConfirmingReset] = useState(false);

  // R3: 可選去識別化學習同步（預設關閉）
  const [syncConfig, setSyncConfig] = useState<LearningSyncConfig>(() => getLearningSyncConfig());
  const [endpointDraft, setEndpointDraft] = useState<string>(
    () => getLearningSyncConfig().endpointUrl,
  );
  const [syncUrlError, setSyncUrlError] = useState<string | null>(null);
  const [syncBusy, setSyncBusy] = useState(false);
  const [syncResult, setSyncResult] = useState<LearningSyncResult | null>(null);
  const [packBusyId, setPackBusyId] = useState<string | null>(null);
  const rulePackFileInputRef = useRef<HTMLInputElement | null>(null);

  const visibleExpenseAccounts = settings.expenseAccounts.filter((a) => a.name !== '待分類');

  const allAccounts = useMemo(() => {
    const byId = new Map<string, AccountDto>();
    for (const acc of settings.allPaymentAccounts) byId.set(acc.id, acc);
    for (const acc of settings.paymentAccounts) byId.set(acc.id, acc);
    for (const acc of settings.allExpenseAccounts) byId.set(acc.id, acc);
    for (const acc of settings.expenseAccounts) byId.set(acc.id, acc);
    return Array.from(byId.values());
  }, [
    settings.allPaymentAccounts,
    settings.paymentAccounts,
    settings.allExpenseAccounts,
    settings.expenseAccounts,
  ]);

  const accountNameById = useMemo(
    () => new Map(allAccounts.map((a) => [a.id, a.name])),
    [allAccounts],
  );

  const refreshLearningMemory = useCallback(async () => {
    setLearningLoading(true);
    try {
      const mem = await api.getLearningMemory();
      setLearningMemory(mem);
    } catch (err) {
      setError(err instanceof Error ? err.message : '無法載入本機持續學習記憶');
    } finally {
      setLearningLoading(false);
    }
  }, [setError]);

  useEffect(() => {
    void refreshLearningMemory();
  }, [refreshLearningMemory]);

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

  async function handleToggleLearningRule(rule: MerchantLearningRuleDto) {
    setError(null);
    setLearningBusy(true);
    try {
      const updated = await api.toggleLearningRule(rule.id, !rule.isActive);
      setLearningMemory(updated);
      showToast(
        rule.isActive
          ? `已暫停學習規則「${rule.displayPattern}」`
          : `已啟用學習規則「${rule.displayPattern}」`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : '切換學習規則狀態失敗');
    } finally {
      setLearningBusy(false);
    }
  }

  async function handleDeleteLearningRule(rule: MerchantLearningRuleDto) {
    setError(null);
    setLearningBusy(true);
    try {
      const updated = await api.deleteLearningRule(rule.id);
      setLearningMemory(updated);
      showToast(`已刪除學習規則「${rule.displayPattern}」`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '刪除學習規則失敗');
    } finally {
      setLearningBusy(false);
    }
  }

  async function handleResetLearningMemory() {
    setError(null);
    setLearningBusy(true);
    try {
      const resetMem = await api.resetLearningMemory();
      setLearningMemory(resetMem);
      setConfirmingReset(false);
      setLearningSearch('');
      showToast('已重置本機持續學習記憶');
    } catch (err) {
      setError(err instanceof Error ? err.message : '重置學習記憶失敗');
    } finally {
      setLearningBusy(false);
    }
  }

  function handleEndpointDraftChange(nextVal: string) {
    setEndpointDraft(nextVal);
    const trimmed = nextVal.trim();
    if (!trimmed) {
      setSyncUrlError(syncConfig.enabled ? '請輸入同步端點網址' : null);
      return;
    }
    try {
      validateLearningSyncEndpointUrl(trimmed);
      setSyncUrlError(null);
    } catch (err) {
      setSyncUrlError(err instanceof Error ? err.message : '無效的同步端點網址');
    }
  }

  function handleToggleSyncEnabled() {
    setError(null);
    if (syncConfig.enabled) {
      const next = saveLearningSyncConfig({ enabled: false });
      setSyncConfig(next);
      setSyncUrlError(null);
      setSyncResult(null);
      showToast('已關閉外部去識別化學習同步');
      return;
    }

    try {
      const validUrl = validateLearningSyncEndpointUrl(endpointDraft);
      const next = saveLearningSyncConfig({ enabled: true, endpointUrl: validUrl });
      setSyncConfig(next);
      setEndpointDraft(next.endpointUrl);
      setSyncUrlError(null);
      setSyncResult(null);
      showToast('已啟用可選去識別化學習同步');
    } catch (err) {
      setSyncUrlError(err instanceof Error ? err.message : '請先輸入有效的同步端點網址');
    }
  }

  function handleSaveSyncEndpoint(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const trimmed = endpointDraft.trim();
    if (!trimmed && !syncConfig.enabled) {
      const next = saveLearningSyncConfig({ enabled: false, endpointUrl: '' });
      setSyncConfig(next);
      setEndpointDraft('');
      setSyncUrlError(null);
      showToast('已清除外部學習同步端點');
      return;
    }
    try {
      const validUrl = validateLearningSyncEndpointUrl(trimmed);
      const next = saveLearningSyncConfig({
        enabled: syncConfig.enabled,
        endpointUrl: validUrl,
      });
      setSyncConfig(next);
      setEndpointDraft(next.endpointUrl);
      setSyncUrlError(null);
      showToast('已儲存去識別化學習同步端點');
    } catch (err) {
      setSyncUrlError(err instanceof Error ? err.message : '無效的同步端點網址');
    }
  }

  function handleExportDeidentifiedJson() {
    setError(null);
    try {
      const { filename, batch } = exportDeidentifiedLearningJson(learningMemory, allAccounts);
      showToast(
        `已匯出 ${filename}（${batch.rules.length} 條規則、${batch.bankHints.length} 項銀行提示）`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : '匯出去識別化學習特徵失敗');
    }
  }

  async function handleSyncDeidentifiedNow() {
    setError(null);
    setSyncBusy(true);
    try {
      if (syncConfig.enabled && endpointDraft.trim() !== syncConfig.endpointUrl) {
        try {
          const validUrl = validateLearningSyncEndpointUrl(endpointDraft);
          const updatedCfg = saveLearningSyncConfig({ enabled: true, endpointUrl: validUrl });
          setSyncConfig(updatedCfg);
          setEndpointDraft(updatedCfg.endpointUrl);
          setSyncUrlError(null);
        } catch (err) {
          const msg = err instanceof Error ? err.message : '無效的同步端點網址';
          setSyncUrlError(msg);
          setSyncResult({
            status: 'error',
            uploadedCount: 0,
            lastSyncedAt: syncConfig.lastSyncedAt,
            message: msg,
          });
          return;
        }
      }
      const res = await syncDeidentifiedLearning(learningMemory, allAccounts);
      setSyncResult(res);
      setSyncConfig(getLearningSyncConfig());
      if (res.status === 'synced') {
        showToast(res.message ?? '已完成去識別化學習特徵同步');
      }
    } catch (err) {
      setSyncResult({
        status: 'error',
        uploadedCount: 0,
        lastSyncedAt: syncConfig.lastSyncedAt,
        message: err instanceof Error ? err.message : '同步失敗（本機記帳不受影響）',
      });
    } finally {
      setSyncBusy(false);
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

  const sortedLearningRules = useMemo(() => {
    if (!learningMemory) return [];
    return learningMemory.merchantRules
      .slice()
      .sort((a, b) => Date.parse(b.lastUsedAt) - Date.parse(a.lastUsedAt));
  }, [learningMemory]);

  const filteredLearningRules = useMemo(
    () => filterLearningRulesForDisplay(sortedLearningRules, learningSearch),
    [sortedLearningRules, learningSearch],
  );

  const hasAnyLearningData = Boolean(
    learningMemory &&
      (learningMemory.merchantRules.length > 0 ||
        learningMemory.bankHints.length > 0 ||
        learningMemory.totalFeedbackEvents > 0),
  );

  async function handleApplyBuiltinPack(pack: HkRulePack) {
    if (packBusyId || saving) return;
    setError(null);
    setPackBusyId(pack.id);
    try {
      const res = await applyRulePackToVault(pack.rules);
      onUpdated('accounts');
      showToast(
        `已載入「${pack.title}」：新增 ${res.addedCount} 條規則，略過 ${res.skippedExistingCount} 條已有規則`,
      );
    } catch (err) {
      setError(formatFriendlyErrorMessage(err, '載入香港商戶規則包失敗'));
    } finally {
      setPackBusyId(null);
    }
  }

  async function handleImportRulePackFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || packBusyId || saving) return;
    setError(null);
    setPackBusyId('import');
    try {
      const text = await file.text();
      const parsed = parseImportedRulePackJson(text);
      if (parsed.rules.length === 0) {
        setError('此規則包內沒有可用的去敏商戶規則');
        return;
      }
      const res = await applyRulePackToVault(parsed.rules);
      onUpdated('accounts');
      const piiNote = parsed.skippedPiiCount > 0 ? `（已攔截 ${parsed.skippedPiiCount} 條疑似敏感項）` : '';
      showToast(
        `已匯入「${parsed.packName}」：新增 ${res.addedCount} 條，略過 ${res.skippedExistingCount} 條已有規則${piiNote}`,
      );
    } catch (err) {
      setError(formatFriendlyErrorMessage(err, '匯入去敏規則包失敗'));
    } finally {
      setPackBusyId(null);
    }
  }

  return (
    <div className="space-y-4 animate-tab-enter">
      {/* 0. v8.7 香港商戶規則包（學規則唔學數據：100% 離線冪等套用） */}
      <section className="ios-card space-y-3 p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <h3 className="flex items-center gap-1.5 text-[15px] font-semibold text-[#1D1D1F] dark:text-white">
              <Sparkles className="h-4 w-4 text-[#007AFF] dark:text-[#0A84FF]" />
              香港商戶規則包（學規則唔學數據）
            </h3>
            <p className="mt-0.5 text-[11px] text-[#6E6E73] dark:text-[#98989D]">
              純離線內置常用商戶分類關鍵字，一鍵載入且不覆寫你的手動規則、不含任何個人財務數據。
            </p>
          </div>
          <input
            ref={rulePackFileInputRef}
            type="file"
            accept=".json,application/json"
            onChange={(e) => void handleImportRulePackFile(e)}
            className="hidden"
            aria-label="匯入去敏規則包 JSON"
          />
          <button
            type="button"
            disabled={Boolean(packBusyId) || saving}
            onClick={() => rulePackFileInputRef.current?.click()}
            className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#007AFF]/12 px-3 py-1.5 text-[11px] font-semibold text-[#007AFF] transition active:scale-95 disabled:opacity-50 dark:bg-[#0A84FF]/20 dark:text-[#64D2FF]"
          >
            <Upload className="h-3 w-3" />
            {packBusyId === 'import' ? '匯入中...' : '匯入 .json'}
          </button>
        </div>

        <div className="grid grid-cols-2 gap-2">
          {HK_BUILTIN_RULE_PACKS.map((pack) => (
            <button
              key={pack.id}
              type="button"
              disabled={Boolean(packBusyId) || saving}
              onClick={() => void handleApplyBuiltinPack(pack)}
              className="flex flex-col items-start justify-between rounded-xl border border-black/[0.06] bg-[#F2F2F7]/80 p-2.5 text-left transition active:scale-[0.98] disabled:opacity-50 dark:border-white/[0.08] dark:bg-[#2C2C2E]"
            >
              <div>
                <p className="text-[12px] font-bold text-[#1D1D1F] dark:text-white">
                  {pack.icon} {pack.title}
                </p>
                <p className="mt-0.5 text-[10px] leading-snug text-[#8E8E93]">
                  {pack.description}
                </p>
              </div>
              <span className="mt-2 inline-flex items-center rounded-md bg-white px-2 py-0.5 text-[10px] font-semibold text-[#007AFF] shadow-xs dark:bg-[#1C1C1E] dark:text-[#64D2FF]">
                {packBusyId === pack.id ? '載入中...' : `一鍵載入（${pack.rules.length} 條）`}
              </span>
            </button>
          ))}
        </div>
      </section>

      {/* 1. 顯式商戶自動分類字典 */}
      <section className="ios-card space-y-3 p-4">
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
                          rule.isActive
                            ? 'text-[#1D1D1F] dark:text-white'
                            : 'text-[#8E8E93] line-through'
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

      {/* 2. R3 本機持續學習記憶管理 */}
      <section className="ios-card space-y-3 p-4">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h3 className="flex items-center gap-1.5 text-[15px] font-semibold text-[#1D1D1F] dark:text-white">
              <Sparkles className="h-4 w-4 text-[#007AFF] dark:text-[#0A84FF]" />
              本機持續學習記憶
            </h3>
            <p className="mt-0.5 text-[11px] text-[#6E6E73] dark:text-[#98989D]">
              於審核、匯入或編輯修正商戶與分類後自動累積，加密儲存於本機裝置。
            </p>
          </div>
          <button
            type="button"
            disabled={learningLoading || learningBusy}
            onClick={() => void refreshLearningMemory()}
            aria-label="重新整理學習記憶"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#767680]/12 text-[#1D1D1F] transition active:scale-95 disabled:opacity-50 dark:bg-[#767680]/28 dark:text-white"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${learningLoading ? 'animate-spin' : ''}`} />
          </button>
        </div>

        {/* 統計摘要 */}
        <div className="grid grid-cols-3 gap-2">
          <div className="rounded-xl bg-[#F2F2F7] px-2.5 py-2 text-center dark:bg-[#2C2C2E]">
            <p className="text-[10px] text-[#6E6E73] dark:text-[#98989D]">已學習規則</p>
            <p className="mt-0.5 text-sm font-bold tabular-nums text-[#007AFF] dark:text-[#0A84FF]">
              {learningMemory?.merchantRules.length ?? 0}
            </p>
          </div>
          <div className="rounded-xl bg-[#F2F2F7] px-2.5 py-2 text-center dark:bg-[#2C2C2E]">
            <p className="text-[10px] text-[#6E6E73] dark:text-[#98989D]">銀行模板提示</p>
            <p className="mt-0.5 text-sm font-bold tabular-nums text-[#5856D6] dark:text-[#A5A4FF]">
              {learningMemory?.bankHints.length ?? 0}
            </p>
          </div>
          <div className="rounded-xl bg-[#F2F2F7] px-2.5 py-2 text-center dark:bg-[#2C2C2E]">
            <p className="text-[10px] text-[#6E6E73] dark:text-[#98989D]">累計回饋事件</p>
            <p className="mt-0.5 text-sm font-bold tabular-nums text-[#1D1D1F] dark:text-white">
              {learningMemory?.totalFeedbackEvents ?? 0}
            </p>
          </div>
        </div>

        <input
          type="search"
          placeholder="搜尋學習商戶樣式、標準商戶名或分類..."
          value={learningSearch}
          onChange={(e) => setLearningSearch(e.target.value)}
          className="w-full rounded-xl border border-black/[0.08] bg-[#F2F2F7] px-3 py-2 text-xs text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white dark:focus:border-[#0A84FF]"
        />

        {learningLoading && !learningMemory ? (
          <div className="h-24 animate-pulse rounded-xl bg-[#F2F2F7] dark:bg-[#2C2C2E]" />
        ) : filteredLearningRules.length === 0 ? (
          <div className="rounded-xl bg-[#F2F2F7] px-3 py-4 text-center text-xs text-[#6E6E73] dark:bg-[#2C2C2E] dark:text-[#98989D]">
            {learningMemory && learningMemory.merchantRules.length > 0
              ? `沒有符合「${learningSearch}」的學習規則`
              : '尚未累積商戶學習記憶；當你確認或修正交易後會自動出現於此。'}
          </div>
        ) : (
          <div className="max-h-80 space-y-2 overflow-y-auto pr-1">
            {filteredLearningRules.map((rule) => {
              const prefAccName = rule.preferredAccountId
                ? (accountNameById.get(rule.preferredAccountId) ?? null)
                : null;
              const counterAccName = rule.counterAccountId
                ? (accountNameById.get(rule.counterAccountId) ?? null)
                : null;
              const sourceLabel = LEARNING_SOURCE_LABELS[rule.lastSource] ?? rule.lastSource;

              return (
                <div
                  key={rule.id}
                  className="rounded-xl bg-[#F2F2F7] px-3 py-2.5 text-xs dark:bg-[#2C2C2E]"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                        <span
                          className={`font-semibold ${
                            rule.isActive
                              ? 'text-[#1D1D1F] dark:text-white'
                              : 'text-[#8E8E93] line-through'
                          }`}
                        >
                          {rule.displayPattern}
                        </span>
                        {rule.canonicalMerchantName && (
                          <span className="rounded bg-[#5856D6]/12 px-1.5 py-0.5 text-[10px] font-medium text-[#5856D6] dark:bg-[#5E5CE6]/22 dark:text-[#A5A4FF]">
                            → {rule.canonicalMerchantName}
                          </span>
                        )}
                      </div>

                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        {rule.preferredTxKind && (
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                              rule.preferredTxKind === 'transfer'
                                ? 'bg-[#5856D6]/12 text-[#5856D6] dark:bg-[#5E5CE6]/22 dark:text-[#A5A4FF]'
                                : 'bg-[#007AFF]/12 text-[#007AFF] dark:bg-[#0A84FF]/20 dark:text-[#0A84FF]'
                            }`}
                          >
                            {TX_KIND_LABELS[rule.preferredTxKind]}
                          </span>
                        )}
                        {rule.expenseAccountName && (
                          <span className="rounded bg-[#007AFF]/12 px-1.5 py-0.5 text-[10px] font-medium text-[#007AFF] dark:bg-[#0A84FF]/20 dark:text-[#0A84FF]">
                            {rule.expenseAccountName}
                          </span>
                        )}
                        {prefAccName && (
                          <span className="rounded bg-white px-1.5 py-0.5 text-[10px] font-medium text-[#1D1D1F] ring-1 ring-black/[0.06] dark:bg-[#1C1C1E] dark:text-white dark:ring-white/[0.08]">
                            帳戶：{prefAccName}
                          </span>
                        )}
                        {counterAccName && (
                          <span className="rounded bg-[#5856D6]/10 px-1.5 py-0.5 text-[10px] font-medium text-[#5856D6] dark:bg-[#5E5CE6]/20 dark:text-[#A5A4FF]">
                            轉入：{counterAccName}
                          </span>
                        )}
                      </div>

                      <p className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[10px] tabular-nums text-[#6E6E73] dark:text-[#98989D]">
                        <span
                          className={`font-semibold ${
                            rule.confidenceScore >= 85
                              ? 'text-[#34C759] dark:text-[#30D158]'
                              : rule.confidenceScore >= 70
                                ? 'text-[#007AFF] dark:text-[#0A84FF]'
                                : 'text-[#FF9500] dark:text-[#FF9F0A]'
                          }`}
                        >
                          信心 {rule.confidenceScore}%
                        </span>
                        <span>
                          確認 {rule.confirmCount} · 修正 {rule.correctionCount}
                        </span>
                        <span>來源：{sourceLabel}</span>
                      </p>
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        role="switch"
                        disabled={learningBusy}
                        aria-checked={rule.isActive}
                        aria-label={`${rule.isActive ? '暫停' : '啟用'}學習規則 ${rule.displayPattern}`}
                        onClick={() => void handleToggleLearningRule(rule)}
                        className={`relative inline-flex h-5 w-8 shrink-0 items-center rounded-full transition disabled:opacity-50 ${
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
                        disabled={learningBusy}
                        onClick={() => void handleDeleteLearningRule(rule)}
                        aria-label={`刪除學習規則 ${rule.displayPattern}`}
                        className="flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg p-2 text-[#8E8E93] hover:text-[#FF3B30] disabled:opacity-50 dark:hover:text-[#FF453A]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* 重置學習記憶（內聯確認，無 window.confirm） */}
        <div className="pt-1">
          {!confirmingReset ? (
            <button
              type="button"
              disabled={learningBusy || !hasAnyLearningData}
              onClick={() => setConfirmingReset(true)}
              className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-[#FF3B30]/10 py-2 text-xs font-semibold text-[#FF3B30] transition active:opacity-80 disabled:opacity-45 dark:bg-[#FF453A]/16 dark:text-[#FF453A]"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              重置學習記憶
            </button>
          ) : (
            <div className="rounded-xl border border-[#FF3B30]/25 bg-[#FF3B30]/10 p-3 dark:border-[#FF453A]/30 dark:bg-[#FF453A]/15">
              <p className="mb-2 text-xs font-semibold text-[#FF3B30] dark:text-[#FF453A]">
                確定重置全部本機持續學習記憶？此操作會清空所有學習規則與銀行提示，但不會影響已入帳交易與手動商戶字典。
              </p>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={learningBusy}
                  onClick={() => setConfirmingReset(false)}
                  className="rounded-xl bg-white py-2 text-xs font-semibold text-[#1D1D1F] ring-1 ring-black/[0.08] dark:bg-[#2C2C2E] dark:text-white dark:ring-white/[0.1]"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={learningBusy}
                  onClick={() => void handleResetLearningMemory()}
                  className="rounded-xl bg-[#FF3B30] py-2 text-xs font-semibold text-white transition active:opacity-80 disabled:opacity-50 dark:bg-[#FF453A]"
                >
                  {learningBusy ? '重置中...' : '確認重置'}
                </button>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* 3. R3 可選去識別化學習同步（Opt-In，預設關閉） */}
      <section className="ios-card space-y-3 p-4">
        <div>
          <h3 className="flex items-center gap-1.5 text-[15px] font-semibold text-[#1D1D1F] dark:text-white">
            <ShieldCheck className="h-4 w-4 text-[#34C759] dark:text-[#30D158]" />
            可選去識別化學習同步（Opt-In）
          </h3>
          <p className="mt-0.5 text-[11px] text-[#6E6E73] dark:text-[#98989D]">
            預設完全關閉。匯出或同步前會於本機強制移除帳戶 ID、卡號、姓名、電話、金額與精確時間戳，僅保留去敏分類特徵，絕不影響本機記帳。
          </p>
        </div>

        <div className="flex items-center justify-between gap-3 rounded-xl bg-[#F2F2F7] px-3 py-2.5 dark:bg-[#2C2C2E]">
          <div className="min-w-0">
            <p className="text-xs font-semibold text-[#1D1D1F] dark:text-white">
              啟用外部去識別化學習同步
            </p>
            <p className="text-[10px] text-[#6E6E73] dark:text-[#98989D]">
              {syncConfig.enabled
                ? '已啟用（僅在手動觸發時傳送去敏特徵）'
                : '預設關閉（100% 純本機離線運作）'}
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={syncConfig.enabled}
            aria-label="切換可選去識別化學習同步"
            onClick={handleToggleSyncEnabled}
            className={`relative inline-flex h-6 w-10 shrink-0 items-center rounded-full transition ${
              syncConfig.enabled
                ? 'bg-[#34C759] dark:bg-[#30D158]'
                : 'bg-[#767680]/30 dark:bg-[#39393D]'
            }`}
          >
            <span
              className={`inline-block h-4 w-4 transform rounded-full bg-white transition ${
                syncConfig.enabled ? 'translate-x-5' : 'translate-x-1'
              }`}
            />
          </button>
        </div>

        <form onSubmit={handleSaveSyncEndpoint} className="space-y-1.5">
          <label className="block text-[11px] font-medium text-[#6E6E73] dark:text-[#98989D]">
            同步端點網址（僅限 https:// 或本機 localhost，不可含 userinfo）
          </label>
          <div className="flex gap-2">
            <input
              type="url"
              value={endpointDraft}
              onChange={(e) => handleEndpointDraftChange(e.target.value)}
              placeholder="https://learning.example.com/v1/ingest"
              className="min-w-0 flex-1 rounded-xl border border-black/[0.08] bg-[#F2F2F7] px-3 py-2 text-xs text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white dark:focus:border-[#0A84FF]"
            />
            <button
              type="submit"
              className="shrink-0 rounded-xl bg-[#767680]/14 px-3 py-2 text-xs font-semibold text-[#1D1D1F] transition active:opacity-80 dark:bg-[#767680]/28 dark:text-white"
            >
              儲存端點
            </button>
          </div>
          {syncUrlError && (
            <p className="text-[11px] font-medium text-[#FF3B30] dark:text-[#FF453A]">
              {syncUrlError}
            </p>
          )}
        </form>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <button
            type="button"
            onClick={handleExportDeidentifiedJson}
            className="flex items-center justify-center gap-1.5 rounded-xl bg-[#5856D6]/12 px-3 py-2.5 text-xs font-semibold text-[#5856D6] transition active:opacity-80 dark:bg-[#5E5CE6]/22 dark:text-[#A5A4FF]"
          >
            <Download className="h-3.5 w-3.5" />
            匯出去識別化學習特徵 JSON
          </button>
          <button
            type="button"
            disabled={syncBusy}
            onClick={() => void handleSyncDeidentifiedNow()}
            className="flex items-center justify-center gap-1.5 rounded-xl bg-[#007AFF] px-3 py-2.5 text-xs font-semibold text-white transition active:opacity-80 disabled:opacity-50 dark:bg-[#0A84FF]"
          >
            <Cloud className={`h-3.5 w-3.5 ${syncBusy ? 'animate-pulse' : ''}`} />
            {syncBusy ? '同步中...' : '立即同步去識別化特徵'}
          </button>
        </div>

        {(syncResult || syncConfig.lastSyncedAt) && (
          <div className="rounded-xl bg-[#F2F2F7] px-3 py-2 text-[11px] dark:bg-[#2C2C2E]">
            {syncResult && (
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`rounded-md px-1.5 py-0.5 text-[10px] font-semibold ${
                    SYNC_STATUS_META[syncResult.status].badgeClass
                  }`}
                >
                  {SYNC_STATUS_META[syncResult.status].label}
                </span>
                {syncResult.message && (
                  <span className="text-[#1D1D1F] dark:text-white">{syncResult.message}</span>
                )}
              </div>
            )}
            {syncConfig.lastSyncedAt && (
              <p className="mt-1 text-[10px] tabular-nums text-[#6E6E73] dark:text-[#98989D]">
                上次同步時間：{syncConfig.lastSyncedAt}
              </p>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
