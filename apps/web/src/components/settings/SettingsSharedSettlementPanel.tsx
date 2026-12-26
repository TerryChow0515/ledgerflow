import { useEffect, useMemo, useState } from 'react';
import { Check, Copy, Eye, HeartHandshake, Printer, Users } from 'lucide-react';
import { getHkBillingCycle } from '@ledgerflow/shared';
import {
  getActiveLedgerMeta,
  loadVault,
  type LedgerVaultData,
} from '../../lib/local-engine/vault-store';
import { triggerHaptic } from '../../lib/native';
import { displayHkd, maskAmountsInText } from '../../lib/privacy';
import {
  computeSharedSettlement,
  type SharedPayer,
} from '../../lib/shared-settlement';

interface SettingsSharedSettlementPanelProps {
  hideAmounts?: boolean;
  showToast: (msg: string) => void;
  setError: (msg: string | null) => void;
}

const RATIO_PRESETS = [
  { label: '50 / 50 平分', ratioA: 50 },
  { label: '60 / 40', ratioA: 60 },
  { label: '70 / 30', ratioA: 70 },
  { label: '40 / 60', ratioA: 40 },
];

const SHARED_TAG_KEYWORDS = ['共同', '家用', '情侶', '家庭', '拍拖', '合租', '旅行', 'shared'];

export function SettingsSharedSettlementPanel({
  hideAmounts = false,
  showToast,
  setError,
}: SettingsSharedSettlementPanelProps) {
  const [vault, setVault] = useState<LedgerVaultData | null>(null);
  const [partnerAName, setPartnerAName] = useState('我');
  const [partnerBName, setPartnerBName] = useState('另一半');
  const [ratioA, setRatioA] = useState(50);
  const [scopeMode, setScopeMode] = useState<'cycle' | 'all'>('cycle');
  // v8.3 P1-11: 預設只納入已標記共同標籤的支出，避免誤將個人私隱開支一併複製分享
  const [selectedTag, setSelectedTag] = useState('__SHARED_ONLY__');
  const [excludedEntryIds, setExcludedEntryIds] = useState<Set<string>>(() => new Set());
  const [showSharePreview, setShowSharePreview] = useState(true);
  const [payerByEntryId, setPayerByEntryId] = useState<Record<string, SharedPayer>>({});
  const [copied, setCopied] = useState(false);

  const activeLedger = getActiveLedgerMeta();

  useEffect(() => {
    let active = true;
    void loadVault().then((v) => {
      if (active) setVault(v);
    });
    return () => {
      active = false;
    };
  }, []);

  const availableTags = useMemo(() => {
    const map = new Map<string, string>();
    for (const e of vault?.entries ?? []) {
      for (const t of e.tags ?? []) {
        const lower = t.toLowerCase();
        if (!map.has(lower)) map.set(lower, t);
      }
    }
    return Array.from(map.values()).sort();
  }, [vault]);

  const cycle = useMemo(
    () => (vault ? getHkBillingCycle(vault.budgetSettings.paydayOfMonth) : null),
    [vault],
  );

  const candidateEntries = useMemo(() => {
    if (!vault) return [];
    if (selectedTag === '__SHARED_ONLY__') {
      return vault.entries.filter((e) =>
        (e.tags ?? []).some((t) =>
          SHARED_TAG_KEYWORDS.some((kw) => t.toLowerCase().includes(kw)),
        ),
      );
    }
    return vault.entries;
  }, [vault, selectedTag]);

  const activeEntries = useMemo(
    () => candidateEntries.filter((e) => !excludedEntryIds.has(e.id)),
    [candidateEntries, excludedEntryIds],
  );

  const scopeTitle = useMemo(() => {
    if (selectedTag === '__SHARED_ONLY__') {
      return `${activeLedger.name} · 共同標籤支出`;
    }
    return selectedTag
      ? `${activeLedger.name} · #${selectedTag}`
      : scopeMode === 'cycle' && cycle
        ? `${activeLedger.name}（${cycle.cycleLabel}）`
        : `${activeLedger.name}（全部紀錄）`;
  }, [activeLedger.name, cycle, scopeMode, selectedTag]);

  const allCandidateLinesResult = useMemo(() => {
    if (!vault) return null;
    return computeSharedSettlement({
      entries: candidateEntries,
      partnerAName,
      partnerBName,
      ratioAPercent: ratioA,
      payerByEntryId,
      tagFilter: selectedTag && selectedTag !== '__SHARED_ONLY__' ? selectedTag : undefined,
      dateFrom: scopeMode === 'cycle' && cycle ? cycle.startHkDate : undefined,
      dateTo: scopeMode === 'cycle' && cycle ? cycle.endHkDate : undefined,
      scopeTitle,
    });
  }, [
    candidateEntries,
    cycle,
    partnerAName,
    partnerBName,
    payerByEntryId,
    ratioA,
    scopeMode,
    scopeTitle,
    selectedTag,
    vault,
  ]);

  const result = useMemo(() => {
    if (!vault) return null;
    return computeSharedSettlement({
      entries: activeEntries,
      partnerAName,
      partnerBName,
      ratioAPercent: ratioA,
      payerByEntryId,
      tagFilter: selectedTag && selectedTag !== '__SHARED_ONLY__' ? selectedTag : undefined,
      dateFrom: scopeMode === 'cycle' && cycle ? cycle.startHkDate : undefined,
      dateTo: scopeMode === 'cycle' && cycle ? cycle.endHkDate : undefined,
      scopeTitle,
    });
  }, [
    activeEntries,
    cycle,
    partnerAName,
    partnerBName,
    payerByEntryId,
    ratioA,
    scopeMode,
    scopeTitle,
    selectedTag,
    vault,
  ]);

  function togglePayer(entryId: string) {
    setPayerByEntryId((prev) => ({
      ...prev,
      [entryId]: (prev[entryId] ?? 'A') === 'A' ? 'B' : 'A',
    }));
  }

  function setAllPayers(payer: SharedPayer) {
    if (!result) return;
    const next: Record<string, SharedPayer> = {};
    for (const line of result.lines) {
      next[line.entryId] = payer;
    }
    setPayerByEntryId(next);
  }

  async function handleCopyShareText() {
    if (!result) return;
    setError(null);
    try {
      await navigator.clipboard.writeText(result.shareText);
      setCopied(true);
      triggerHaptic('success');
      window.setTimeout(() => setCopied(false), 2000);
      showToast('已複製 WhatsApp 對數報告，可直接貼上傳送！');
    } catch {
      setError('未能自動複製，請手動選取下方報告文字');
    }
  }

  return (
    <div className="space-y-4">
      {/* 1. 分攤設定卡 */}
      <section className="ios-card space-y-3 p-4 no-print">
        <div className="flex items-center gap-2">
          <span className="lf-accent-soft flex h-9 w-9 shrink-0 items-center justify-center rounded-xl">
            <HeartHandshake className="h-4.5 w-4.5" />
          </span>
          <div>
            <h3 className="text-[15px] font-semibold text-[#1D1D1F] dark:text-white">
              情侶／家庭月結對數單
            </h3>
            <p className="text-[11px] text-[#8E8E93]">
              揀選本週期或指定 #標籤（如 #日本旅行 / #家用），自動算出誰應轉帳幾多給誰
            </p>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="mb-1 block text-[11px] font-medium text-[#6E6E73] dark:text-[#98989D]">
              成員 A 名稱
            </label>
            <input
              type="text"
              value={partnerAName}
              onChange={(e) => setPartnerAName(e.target.value)}
              maxLength={24}
              className="w-full rounded-xl bg-[#F2F2F7] px-3 py-2 text-[13px] font-semibold text-[#1D1D1F] outline-none dark:bg-[#2C2C2E] dark:text-white"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] font-medium text-[#6E6E73] dark:text-[#98989D]">
              成員 B 名稱
            </label>
            <input
              type="text"
              value={partnerBName}
              onChange={(e) => setPartnerBName(e.target.value)}
              maxLength={24}
              className="w-full rounded-xl bg-[#F2F2F7] px-3 py-2 text-[13px] font-semibold text-[#1D1D1F] outline-none dark:bg-[#2C2C2E] dark:text-white"
            />
          </div>
        </div>

        {/* 範圍與標籤篩選 */}
        <div className="grid grid-cols-2 gap-2">
          <div className="ios-segmented grid grid-cols-2">
            <button
              type="button"
              onClick={() => setScopeMode('cycle')}
              className={`py-1.5 text-[11px] font-semibold transition ${
                scopeMode === 'cycle'
                  ? 'ios-segmented-item-active'
                  : 'text-[#6E6E73] dark:text-[#98989D]'
              }`}
            >
              本週期
            </button>
            <button
              type="button"
              onClick={() => setScopeMode('all')}
              className={`py-1.5 text-[11px] font-semibold transition ${
                scopeMode === 'all'
                  ? 'ios-segmented-item-active'
                  : 'text-[#6E6E73] dark:text-[#98989D]'
              }`}
            >
              全帳本
            </button>
          </div>
          <select
            value={selectedTag}
            onChange={(e) => setSelectedTag(e.target.value)}
            className="rounded-xl bg-[#F2F2F7] px-2.5 py-1.5 text-[12px] font-semibold text-[#1D1D1F] outline-none dark:bg-[#2C2C2E] dark:text-white"
          >
            <option value="__SHARED_ONLY__">預設：僅共同標籤（#共同／#家用等）</option>
            <option value="">全部支出（包含未標籤項目）</option>
            {availableTags.map((tag) => (
              <option key={tag} value={tag}>
                #{tag}
              </option>
            ))}
          </select>
        </div>

        {/* 分攤比例快捷列 */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[11px]">
            <span className="font-medium text-[#6E6E73] dark:text-[#98989D]">
              分攤比例：{partnerAName || '我'} {hideAmounts ? '••%' : `${ratioA}%`} ·{' '}
              {partnerBName || '另一半'} {hideAmounts ? '••%' : `${100 - ratioA}%`}
            </span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {RATIO_PRESETS.map((p) => (
              <button
                key={p.label}
                type="button"
                onClick={() => setRatioA(p.ratioA)}
                className={`rounded-full px-2.5 py-1 text-[11px] font-semibold transition ${
                  ratioA === p.ratioA
                    ? 'lf-accent-bg'
                    : 'bg-[#F2F2F7] text-[#6E6E73] dark:bg-[#2C2C2E] dark:text-[#AEAEB2]'
                }`}
              >
                {hideAmounts ? '•• / ••' : p.label}
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* 2. 結算結果卡（支援列印／儲存 PDF 與一鍵複製 WhatsApp） */}
      {result && (
        <section className="ios-card space-y-3 p-4">
          <div className="rounded-2xl bg-[#34C759]/12 p-3.5 text-center dark:bg-[#30D158]/16">
            <p className="text-[11px] font-semibold text-[#248A3D] dark:text-[#30D158]">
              結算轉帳建議
            </p>
            <p className="mt-1 text-[17px] font-bold tracking-tight text-[#1D1D1F] dark:text-white">
              {maskAmountsInText(result.transferInstruction, hideAmounts)}
            </p>
          </div>

          <div className="grid grid-cols-3 gap-2 text-center">
            <div className="rounded-xl bg-[#F2F2F7]/85 p-2.5 dark:bg-[#2C2C2E]">
              <p className="text-[10px] text-[#8E8E93]">總共同開支</p>
              <p className="mt-0.5 text-[13px] font-bold tabular-nums text-[#1D1D1F] dark:text-white">
                {displayHkd(result.totalNetExpenseCents, hideAmounts)}
              </p>
            </div>
            <div className="rounded-xl bg-[#F2F2F7]/85 p-2.5 dark:bg-[#2C2C2E]">
              <p className="truncate text-[10px] text-[#8E8E93]">{result.partnerAName} 已付</p>
              <p className="mt-0.5 text-[13px] font-bold tabular-nums text-[#007AFF] dark:text-[#0A84FF]">
                {displayHkd(result.partnerAPaidCents, hideAmounts)}
              </p>
            </div>
            <div className="rounded-xl bg-[#F2F2F7]/85 p-2.5 dark:bg-[#2C2C2E]">
              <p className="truncate text-[10px] text-[#8E8E93]">{result.partnerBName} 已付</p>
              <p className="mt-0.5 text-[13px] font-bold tabular-nums text-[#AF52DE] dark:text-[#BF5AF2]">
                {displayHkd(result.partnerBPaidCents, hideAmounts)}
              </p>
            </div>
          </div>

          {/* 分享前傳送內容預覽 */}
          <div className="space-y-1.5 rounded-2xl bg-[#F2F2F7]/90 p-3 text-[11px] no-print dark:bg-[#2C2C2E]">
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1 font-semibold text-[#1D1D1F] dark:text-white">
                <Eye className="h-3.5 w-3.5 text-[#007AFF] dark:text-[#64D2FF]" />
                將複製至 WhatsApp 的文字預覽（可於下方剔除私人項目）
              </span>
              <button
                type="button"
                onClick={() => setShowSharePreview((v) => !v)}
                className="font-semibold text-[#007AFF] dark:text-[#64D2FF]"
              >
                {showSharePreview ? '收合' : '展開'}
              </button>
            </div>
            {showSharePreview && (
              <pre className="max-h-36 overflow-y-auto whitespace-pre-wrap rounded-xl bg-white p-2.5 font-sans text-[11px] leading-relaxed text-[#1D1D1F] dark:bg-[#1C1C1E] dark:text-[#EBEBF5]">
                {maskAmountsInText(result.shareText, hideAmounts)}
              </pre>
            )}
          </div>

          <div className="grid grid-cols-2 gap-2 no-print">
            <button
              type="button"
              onClick={() => void handleCopyShareText()}
              className="lf-accent-bg inline-flex items-center justify-center gap-1.5 rounded-[12px] py-2.5 text-[12px] font-semibold transition active:opacity-80"
            >
              {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              {copied ? '已複製報告' : '複製 WhatsApp 文字'}
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center justify-center gap-1.5 rounded-[12px] bg-[#767680]/14 py-2.5 text-[12px] font-semibold text-[#1D1D1F] transition active:opacity-75 dark:bg-[#767680]/28 dark:text-white"
            >
              <Printer className="h-3.5 w-3.5" />
              列印／存成 PDF
            </button>
          </div>
        </section>
      )}

      {/* 3. 逐筆墊支人快速切換清單 */}
      {result && (
        <section className="ios-card space-y-2.5 p-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <Users className="h-4 w-4 lf-accent-text" />
              <h4 className="text-[14px] font-semibold text-[#1D1D1F] dark:text-white">
                共同支出明細（{result.lines.length} 筆）
              </h4>
            </div>
            {result.lines.length > 0 && (
              <div className="flex items-center gap-1 no-print">
                <button
                  type="button"
                  onClick={() => setAllPayers('A')}
                  className="rounded-full bg-[#007AFF]/12 px-2 py-0.5 text-[10px] font-semibold text-[#007AFF] dark:bg-[#0A84FF]/20 dark:text-[#0A84FF]"
                >
                  全 {result.partnerAName}
                </button>
                <button
                  type="button"
                  onClick={() => setAllPayers('B')}
                  className="rounded-full bg-[#AF52DE]/12 px-2 py-0.5 text-[10px] font-semibold text-[#AF52DE] dark:bg-[#BF5AF2]/20 dark:text-[#DA8FFF]"
                >
                  全 {result.partnerBName}
                </button>
              </div>
            )}
          </div>

          {(allCandidateLinesResult?.lines.length ?? 0) === 0 ? (
            <p className="py-6 text-center text-[12px] text-[#8E8E93]">
              {selectedTag === '__SHARED_ONLY__'
                ? '目前未有標記 #共同／#家用 等共同標籤的支出。你可於記帳時加上 #共同 標籤，或於上方切換為「全部支出」。'
                : '此範圍暫無支出或退款紀錄。可切換為「全帳本」或選擇其他 #標籤。'}
            </p>
          ) : (
            <div className="divide-y divide-black/[0.06] dark:divide-white/[0.08]">
              {(allCandidateLinesResult?.lines ?? []).map((line) => {
                const included = !excludedEntryIds.has(line.entryId);
                return (
                <div
                  key={line.entryId}
                  className={`flex items-center justify-between gap-2 py-2 first:pt-0 last:pb-0 ${
                    included ? '' : 'opacity-45'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={included}
                    onChange={(e) => {
                      const nextOn = e.target.checked;
                      setExcludedEntryIds((prev) => {
                        const copy = new Set(prev);
                        if (nextOn) copy.delete(line.entryId);
                        else copy.add(line.entryId);
                        return copy;
                      });
                    }}
                    aria-label={`納入對數：${line.merchantName}`}
                    className="h-4 w-4 shrink-0 rounded accent-[#007AFF] no-print"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[13px] font-semibold text-[#1D1D1F] dark:text-white">
                      {line.merchantName}
                    </p>
                    <p className="text-[10px] text-[#8E8E93]">
                      {line.dateKey} · {line.categoryName}
                    </p>
                  </div>
                  <span className="shrink-0 text-[12px] font-bold tabular-nums text-[#1D1D1F] dark:text-white">
                    {displayHkd(line.signedAmountCents, hideAmounts)}
                  </span>
                  <button
                    type="button"
                    onClick={() => togglePayer(line.entryId)}
                    className={`shrink-0 rounded-full px-2.5 py-1 text-[11px] font-semibold transition active:scale-95 ${
                      line.payer === 'A'
                        ? 'bg-[#007AFF]/14 text-[#007AFF] dark:bg-[#0A84FF]/22 dark:text-[#0A84FF]'
                        : 'bg-[#AF52DE]/14 text-[#AF52DE] dark:bg-[#BF5AF2]/22 dark:text-[#DA8FFF]'
                    }`}
                  >
                    {line.payer === 'A' ? result.partnerAName : result.partnerBName}付
                  </button>
                </div>
              );
              })}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
