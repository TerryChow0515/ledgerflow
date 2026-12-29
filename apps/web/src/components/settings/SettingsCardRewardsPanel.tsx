import { useEffect, useMemo, useState } from 'react';
import { CreditCard, Sparkles, Check, RotateCcw } from 'lucide-react';
import {
  centsToDecimalString,
  parseHkdStringToCents,
  type AccountDto,
} from '@ledgerflow/shared';
import { displayHkd, usePrivacyMode } from '../../lib/privacy';
import { EntityIcon } from '../EntityIcon';
import {
  buildCardRewardsExport,
  parseCardRewardsExport,
  planCardRewardsImport,
  type CardRewardsImportPlan,
} from '../../lib/card-rewards-io';
import {
  buildRewardConfigFromPreset,
  calculateCardMonthlyRewards,
  formatBpsAsPercent,
  HK_CARD_REWARD_PRESETS,
  type CardMonthlyRewardSummary,
} from '../../lib/hk-card-rewards';
import { localSetCardRewardRule } from '../../lib/local-engine/vault-core';
import {
  loadVault,
  type CreditCardRewardConfig,
  type LedgerVaultData,
} from '../../lib/local-engine/vault-store';
import { triggerHaptic } from '../../lib/native';

interface SettingsCardRewardsPanelProps {
  showToast: (msg: string) => void;
  setError: (msg: string | null) => void;
  onChanged: () => void;
}

export function SettingsCardRewardsPanel({
  showToast,
  setError,
  onChanged,
}: SettingsCardRewardsPanelProps) {
  const [hideAmounts] = usePrivacyMode();
  const [vault, setVault] = useState<LedgerVaultData | null>(null);
  const [editingCardId, setEditingCardId] = useState<string | null>(null);
  const [basePctText, setBasePctText] = useState('1');
  const [capText, setCapText] = useState('');
  const [catRateTexts, setCatRateTexts] = useState<Record<string, string>>({});
  const [noteText, setNoteText] = useState('');
  const [saving, setSaving] = useState(false);
  const [importPlan, setImportPlan] = useState<CardRewardsImportPlan | null>(null);
  const [importBusy, setImportBusy] = useState(false);

  function handleExportRules() {
    if (!vault) return;
    setError(null);
    const file = buildCardRewardsExport(vault);
    if (file.cards.length === 0) {
      setError('未有任何自訂回贈規則可匯出（自動套用的範本不會匯出）');
      return;
    }
    const blob = new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `LedgerFlow_信用卡回贈規則_${file.exportedAt.slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast(`已匯出 ${file.cards.length} 張信用卡的回贈規則`);
  }

  async function handlePickImportFile(e: React.ChangeEvent<HTMLInputElement>) {
    const input = e.target;
    const picked = input.files?.[0];
    input.value = '';
    if (!picked || !vault) return;
    setError(null);
    setImportPlan(null);
    try {
      if (picked.size > 2_000_000) throw new Error('檔案過大，不是有效的回贈規則檔案');
      const parsed = parseCardRewardsExport(JSON.parse(await picked.text()) as unknown);
      setImportPlan(planCardRewardsImport(vault, parsed));
    } catch (err) {
      setError(
        err instanceof SyntaxError
          ? '回贈規則檔案無效：不是有效的 JSON'
          : err instanceof Error
            ? err.message
            : '讀取檔案失敗',
      );
    }
  }

  async function handleConfirmImport() {
    if (!importPlan || importBusy) return;
    setImportBusy(true);
    setError(null);
    try {
      let applied = 0;
      for (const item of importPlan.items) {
        if (!item.matchedAccountId) continue;
        await localSetCardRewardRule(item.matchedAccountId, item.config);
        applied += 1;
      }
      await reload();
      setImportPlan(null);
      triggerHaptic('success');
      showToast(`已匯入 ${applied} 張信用卡的回贈規則`);
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : '匯入回贈規則失敗');
    } finally {
      setImportBusy(false);
    }
  }

  async function reload() {
    setVault(await loadVault());
  }

  useEffect(() => {
    void reload();
  }, []);

  const creditCards = useMemo(
    () =>
      (vault?.accounts ?? [])
        .filter((a) => a.kind === 'liability' && a.isActive)
        .sort((a, b) => a.sortOrder - b.sortOrder),
    [vault],
  );

  const expenseCategories = useMemo(
    () =>
      (vault?.accounts ?? [])
        .filter((a) => a.kind === 'expense' && a.isActive && a.name !== '待分類')
        .sort((a, b) => a.sortOrder - b.sortOrder),
    [vault],
  );

  const summaries = useMemo(
    () => (vault ? calculateCardMonthlyRewards(vault) : []),
    [vault],
  );

  const summaryByCardId = useMemo(() => {
    const map = new Map<string, CardMonthlyRewardSummary>();
    for (const s of summaries) map.set(s.accountId, s);
    return map;
  }, [summaries]);

  const totalEarnedThisCycleCents = useMemo(
    () => summaries.reduce((sum, s) => sum + s.cappedEarnedCents, 0),
    [summaries],
  );

  function openEditor(card: AccountDto) {
    setError(null);
    const existing = vault?.cardRewardRules?.[card.id] ?? summaryByCardId.get(card.id)?.config;
    setEditingCardId(card.id);
    setBasePctText(existing ? String(existing.baseRateBps / 100) : '1');
    setCapText(
      existing?.monthlyRewardCapCents !== null && existing?.monthlyRewardCapCents !== undefined
        ? centsToDecimalString(existing.monthlyRewardCapCents)
        : '',
    );
    const nextCatTexts: Record<string, string> = {};
    for (const cat of expenseCategories) {
      const bps = existing?.categoryRatesBps[cat.id];
      nextCatTexts[cat.id] = bps !== undefined ? String(bps / 100) : '';
    }
    setCatRateTexts(nextCatTexts);
    setNoteText(existing?.note ?? '');
  }

  function applyPresetToEditor(presetId: string) {
    const preset = HK_CARD_REWARD_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    const cfg = buildRewardConfigFromPreset(preset, expenseCategories);
    setBasePctText(String(cfg.baseRateBps / 100));
    setCapText(
      cfg.monthlyRewardCapCents !== null && cfg.monthlyRewardCapCents !== undefined
        ? centsToDecimalString(cfg.monthlyRewardCapCents)
        : '',
    );
    const nextCatTexts: Record<string, string> = {};
    for (const cat of expenseCategories) {
      const bps = cfg.categoryRatesBps[cat.id];
      nextCatTexts[cat.id] = bps !== undefined ? String(bps / 100) : '';
    }
    setCatRateTexts(nextCatTexts);
    setNoteText(cfg.note ?? '');
  }

  async function handleSaveRule(cardId: string, cardName: string) {
    setError(null);
    const basePct = Number(basePctText.trim() || '0');
    if (!Number.isFinite(basePct) || basePct < 0 || basePct > 50) {
      setError('基本回贈率須為 0% 至 50% 之間');
      return;
    }

    let monthlyRewardCapCents: number | null = null;
    if (capText.trim() !== '') {
      try {
        monthlyRewardCapCents = parseHkdStringToCents(capText.trim());
        if (monthlyRewardCapCents < 0) throw new Error('上限不可為負數');
      } catch (err) {
        setError(err instanceof Error ? err.message : '每月回贈上限格式無效');
        return;
      }
    }

    const categoryRatesBps: Record<string, number> = {};
    for (const cat of expenseCategories) {
      const raw = (catRateTexts[cat.id] ?? '').trim();
      if (!raw) continue;
      const num = Number(raw);
      if (!Number.isFinite(num) || num < 0 || num > 50) {
        setError(`分類「${cat.name}」的回贈率須為 0% 至 50% 之間`);
        return;
      }
      categoryRatesBps[cat.id] = Math.round(num * 100);
    }

    const config: CreditCardRewardConfig = {
      baseRateBps: Math.round(basePct * 100),
      categoryRatesBps,
      monthlyRewardCapCents,
      note: noteText.trim() || null,
    };

    setSaving(true);
    try {
      await localSetCardRewardRule(cardId, config);
      await reload();
      setEditingCardId(null);
      triggerHaptic('success');
      showToast(`已更新「${cardName}」回贈規則`);
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : '儲存回贈規則失敗');
    } finally {
      setSaving(false);
    }
  }

  async function handleResetRule(cardId: string, cardName: string) {
    setSaving(true);
    try {
      await localSetCardRewardRule(cardId, null);
      await reload();
      setEditingCardId(null);
      showToast(`已清除「${cardName}」自訂回贈規則`);
      onChanged();
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-4">
      {/* 本期回贈總覽卡 */}
      <section className="ios-card space-y-2 p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="lf-accent-soft flex h-9 w-9 items-center justify-center rounded-xl">
              <Sparkles className="h-4.5 w-4.5" />
            </span>
            <div>
              <p className="text-[12px] font-medium text-[#8E8E93]">本出糧週期累計已賺回贈</p>
              <p className="text-[24px] font-bold leading-tight tabular-nums text-[#34C759] dark:text-[#30D158]">
                {hideAmounts ? 'HK$••••' : `+${displayHkd(totalEarnedThisCycleCents, false)}`}
              </p>
            </div>
          </div>
          <span className="rounded-full bg-[#34C759]/12 px-2.5 py-1 text-[11px] font-semibold text-[#248A3D] dark:bg-[#30D158]/20 dark:text-[#30D158]">
            記帳即時推薦
          </span>
        </div>
        <p className="text-[11px] leading-relaxed text-[#8E8E93]">
          設定各張香港信用卡的分類回贈率與每月上限後，每次按「+ 記一筆」會自動比較剩餘額度並推薦最高回贈卡！
        </p>
      </section>

      {/* 回贈規則匯入匯出 */}
      <section className="ios-card space-y-3 p-4">
        <div>
          <h3 className="text-[15px] font-semibold text-[#1D1D1F] dark:text-white">匯出／匯入回贈規則</h3>
          <p className="mt-0.5 text-[11px] leading-relaxed text-[#8E8E93]">
            把自訂回贈規則存成 JSON，換機或分享給家人時可一鍵匯入；信用卡以卡名配對、分類以名稱配對。
          </p>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={handleExportRules}
            disabled={!vault}
            className="rounded-[12px] bg-[#767680]/14 py-2.5 text-[12px] font-semibold text-[#1D1D1F] transition active:opacity-75 disabled:opacity-50 dark:bg-[#767680]/28 dark:text-white"
          >
            匯出 JSON
          </button>
          <label className="lf-accent-bg inline-flex cursor-pointer items-center justify-center rounded-[12px] py-2.5 text-[12px] font-semibold transition active:opacity-80">
            選擇檔案匯入
            <input
              type="file"
              accept="application/json,.json"
              className="sr-only"
              onChange={(e) => void handlePickImportFile(e)}
            />
          </label>
        </div>

        {importPlan && (
          <div className="space-y-2 rounded-2xl bg-[#F2F2F7]/85 p-3 animate-fade-in dark:bg-[#2C2C2E]">
            <p className="text-[12px] font-semibold text-[#1D1D1F] dark:text-white">
              可套用 {importPlan.applicableCount} 張，略過 {importPlan.skippedCount} 張
            </p>
            <ul className="space-y-1.5">
              {importPlan.items.map((item, idx) => (
                <li key={`${item.cardName}-${idx}`} className="text-[11px] leading-relaxed text-[#6E6E73] dark:text-[#AEAEB2]">
                  <span className="font-semibold text-[#1D1D1F] dark:text-white">{item.cardName}</span>
                  {item.matchedAccountId ? (
                    <>
                      {' '}
                      · 基本 {formatBpsAsPercent(item.config.baseRateBps)} · {item.matchedCategoryCount} 個分類
                      {item.droppedCategories.length > 0 && (
                        <span className="text-[#C93400] dark:text-[#FF9F0A]">
                          {' '}
                          （找不到分類：{item.droppedCategories.join('、')}）
                        </span>
                      )}
                    </>
                  ) : (
                    <span className="text-[#C93400] dark:text-[#FF9F0A]"> · 此帳本找不到同名信用卡，將略過</span>
                  )}
                </li>
              ))}
            </ul>
            <p className="text-[11px] text-[#8E8E93]">套用後會覆蓋對應信用卡現有的回贈規則。</p>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={importBusy || importPlan.applicableCount === 0}
                onClick={() => void handleConfirmImport()}
                className="lf-accent-bg rounded-full px-4 py-1.5 text-[12px] font-semibold disabled:opacity-45"
              >
                {importBusy ? '匯入中...' : '確認匯入'}
              </button>
              <button
                type="button"
                disabled={importBusy}
                onClick={() => setImportPlan(null)}
                className="rounded-full bg-[#767680]/14 px-4 py-1.5 text-[12px] font-semibold text-[#6E6E73] dark:bg-[#767680]/28 dark:text-[#AEAEB2]"
              >
                取消
              </button>
            </div>
          </div>
        )}
      </section>

      {/* 信用卡清單與規則設定 */}
      <section className="ios-card space-y-3 p-4">
        <div className="flex items-center gap-2">
          <CreditCard className="h-4 w-4 lf-accent-text" />
          <h3 className="text-[15px] font-semibold text-[#1D1D1F] dark:text-white">
            我的信用卡（{creditCards.length}）
          </h3>
        </div>

        {creditCards.length === 0 ? (
          <p className="py-6 text-center text-[13px] text-[#8E8E93]">
            尚未建立信用卡帳戶，請先前往「帳本 → 帳戶」新增你的香港信用卡。
          </p>
        ) : (
          <div className="divide-y divide-black/[0.06] dark:divide-white/[0.08]">
            {creditCards.map((card) => {
              const sum = summaryByCardId.get(card.id);
              const isEditing = editingCardId === card.id;
              return (
                <div key={card.id} className="space-y-2.5 py-3 first:pt-1 last:pb-0">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="lf-icon-squircle flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px]">
                  <EntityIcon icon={card.icon || 'card'} size={16} />
                </span>
                        <p className="truncate text-[14px] font-semibold text-[#1D1D1F] dark:text-white">
                          {card.name}
                        </p>
                        {sum?.isAutoGuessed && (
                          <span className="rounded-full bg-[#FF9500]/14 px-1.5 py-0.5 text-[10px] font-semibold text-[#C93400] dark:bg-[#FF9F0A]/20 dark:text-[#FF9F0A]">
                            自動套用
                          </span>
                        )}
                      </div>
                      {sum ? (
                        <div className="mt-1 space-y-1">
                          <p className="text-[11px] text-[#6E6E73] dark:text-[#AEAEB2]">
                            基本 {formatBpsAsPercent(sum.config.baseRateBps)} · 本期簽帳{' '}
                            <span className="font-semibold tabular-nums">
                              {displayHkd(sum.cycleSpendCents, hideAmounts)}
                            </span>{' '}
                            · 已賺{' '}
                            <span className="font-bold tabular-nums text-[#34C759] dark:text-[#30D158]">
                              {hideAmounts ? 'HK$••••' : `+${displayHkd(sum.cappedEarnedCents, false)}`}
                            </span>
                            {sum.monthlyCapCents !== null && (
                              <span className="text-[#8E8E93]">
                                {' '}
                                / 上限 {displayHkd(sum.monthlyCapCents, hideAmounts)}
                              </span>
                            )}
                          </p>
                          {sum.capProgressPercent !== null && (
                            <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#E5E5EA] dark:bg-[#3A3A3C]">
                              <div
                                className={`h-full rounded-full transition-colors ${
                                  sum.isCapReached
                                    ? 'bg-[#FF3B30] dark:bg-[#FF453A]'
                                    : sum.capProgressPercent >= 80
                                      ? 'bg-[#FF9500] dark:bg-[#FF9F0A]'
                                      : 'bg-[#34C759] dark:bg-[#30D158]'
                                }`}
                                style={{ width: `${sum.capProgressPercent}%` }}
                              />
                            </div>
                          )}
                          {(() => {
                            const catRateChips = Object.entries(sum.config.categoryRatesBps)
                              .filter(([, bps]) => typeof bps === 'number' && bps >= 0)
                              .map(([catId, rateBps]) => {
                                const cat = expenseCategories.find((c) => c.id === catId);
                                if (!cat) return null;
                                return { id: catId, icon: cat.icon || 'tag', name: cat.name, rateBps };
                              })
                              .filter(
                                (x): x is { id: string; icon: string; name: string; rateBps: number } =>
                                  Boolean(x),
                              )
                              .sort((a, b) => b.rateBps - a.rateBps);
                            if (catRateChips.length === 0) return null;
                            return (
                              <div className="flex flex-wrap gap-1 pt-0.5">
                                {catRateChips.map((chip) => (
                                  <span
                                    key={chip.id}
                                    className="rounded-full bg-[#007AFF]/10 px-2 py-0.5 text-[10px] font-semibold tabular-nums text-[#007AFF] dark:bg-[#0A84FF]/18 dark:text-[#64D2FF]"
                                  >
                                    <EntityIcon icon={chip.icon} size={12} /> {chip.name} {formatBpsAsPercent(chip.rateBps)}
                                  </span>
                                ))}
                              </div>
                            );
                          })()}
                        </div>
                      ) : (
                        <p className="mt-0.5 text-[11px] text-[#8E8E93]">
                          未設定回贈規則（點擊右側套用香港神卡範本）
                        </p>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={() => (isEditing ? setEditingCardId(null) : openEditor(card))}
                      className="lf-accent-soft shrink-0 rounded-full px-3 py-1 text-[11px] font-semibold"
                    >
                      {isEditing ? '收合' : sum && !sum.isAutoGuessed ? '編輯規則' : '設定回贈'}
                    </button>
                  </div>

                  {isEditing && (
                    <div className="space-y-3 rounded-2xl bg-[#F2F2F7]/85 p-3 animate-fade-in dark:bg-[#2C2C2E]">
                      {/* 一鍵套用香港熱門信用卡範本 */}
                      <div>
                        <p className="mb-1.5 text-[11px] font-semibold text-[#6E6E73] dark:text-[#AEAEB2]">
                          一鍵套用香港信用卡範本
                        </p>
                        <div className="flex flex-wrap gap-1.5">
                          {HK_CARD_REWARD_PRESETS.map((preset) => (
                            <button
                              key={preset.id}
                              type="button"
                              onClick={() => applyPresetToEditor(preset.id)}
                              className="rounded-full bg-white px-2.5 py-1 text-[11px] font-semibold text-[#1D1D1F] shadow-xs transition active:scale-95 dark:bg-[#1C1C1E] dark:text-white"
                            >
                              {preset.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="mb-1 block text-[11px] font-medium text-[#6E6E73] dark:text-[#98989D]">
                            基本回贈率 (%)
                          </label>
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            max="50"
                            value={basePctText}
                            onChange={(e) => setBasePctText(e.target.value)}
                            className="w-full rounded-xl bg-white px-2.5 py-1.5 text-[13px] font-semibold tabular-nums text-[#1D1D1F] outline-none dark:bg-[#1C1C1E] dark:text-white"
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-[11px] font-medium text-[#6E6E73] dark:text-[#98989D]">
                            每月回贈上限 (HK$，留空無上限)
                          </label>
                          <input
                            type="text"
                            inputMode="decimal"
                            value={capText}
                            onChange={(e) => setCapText(e.target.value)}
                            placeholder="例如 400"
                            className="w-full rounded-xl bg-white px-2.5 py-1.5 text-[13px] font-semibold tabular-nums text-[#1D1D1F] outline-none dark:bg-[#1C1C1E] dark:text-white"
                          />
                        </div>
                      </div>

                      <div>
                        <p className="mb-1.5 text-[11px] font-medium text-[#6E6E73] dark:text-[#98989D]">
                          加碼分類回贈率 (%)（留空即沿用基本回贈率）
                        </p>
                        <div className="grid grid-cols-2 gap-1.5">
                          {expenseCategories.map((cat) => (
                            <div
                              key={cat.id}
                              className="flex items-center justify-between gap-1.5 rounded-xl bg-white px-2.5 py-1.5 dark:bg-[#1C1C1E]"
                            >
                              <span className="truncate text-[11px] font-medium text-[#1D1D1F] dark:text-white">
                                {cat.name}
                              </span>
                              <input
                                type="number"
                                step="0.1"
                                min="0"
                                max="50"
                                value={catRateTexts[cat.id] ?? ''}
                                onChange={(e) =>
                                  setCatRateTexts((prev) => ({ ...prev, [cat.id]: e.target.value }))
                                }
                                placeholder={`${basePctText}%`}
                                className="w-14 rounded-lg bg-[#F2F2F7] px-1.5 py-0.5 text-right text-[12px] font-semibold tabular-nums text-[#1D1D1F] outline-none dark:bg-[#2C2C2E] dark:text-white"
                              />
                            </div>
                          ))}
                        </div>
                      </div>

                      <div className="flex items-center gap-2 pt-1">
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => void handleSaveRule(card.id, card.name)}
                          className="lf-accent-bg flex flex-1 items-center justify-center gap-1 rounded-xl py-2 text-[12px] font-semibold disabled:opacity-50"
                        >
                          <Check className="h-3.5 w-3.5" />
                          儲存回贈規則
                        </button>
                        {vault?.cardRewardRules?.[card.id] && (
                          <button
                            type="button"
                            disabled={saving}
                            onClick={() => void handleResetRule(card.id, card.name)}
                            className="inline-flex items-center gap-1 rounded-xl bg-[#767680]/16 px-3 py-2 text-[11px] font-semibold text-[#6E6E73] dark:text-[#AEAEB2]"
                          >
                            <RotateCcw className="h-3 w-3" />
                            重設
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
