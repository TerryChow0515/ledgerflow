import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  Check,
  ChevronDown,
  ChevronUp,
  ClipboardPaste,
  Loader2,
  Plus,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  centsToDecimalString,
  parseHkdStringToCents,
  type AccountDto,
} from '@ledgerflow/shared';
import {
  parseRedactedAccountScreenshotsWithByokAi,
  readByokAiSettingsSync,
} from '../lib/byok-ai';
import { displayHkd, maskAmountsInText, usePrivacyMode } from '../lib/privacy';
import { EntityIcon } from './EntityIcon';
import { formatPiiTagLabel, splitRedactedTextSegments } from '../lib/pii-redact';
import {
  deleteCustomScreenshotRule,
  listCustomScreenshotRules,
  saveApprovedScreenshotRule,
  type CustomScreenshotRule,
  type SuggestedScreenshotRuleInput,
} from '../lib/screenshot-rules';
import {
  applyScreenshotAccountSetupBatch,
  mergeAccountScreenshotDrafts,
  parseAccountBalancesFromOcrText,
  scanAccountScreenshotsLocally,
  type AccountScreenshotDraft,
  type EditableAccountSubType,
  type RedactedScreenshotText,
} from '../lib/account-screenshot-init';

interface ScreenshotAccountSetupPanelProps {
  accounts: AccountDto[];
  compact?: boolean;
  onApplied: (result: {
    createdCount: number;
    updatedCount: number;
    lockedCount: number;
  }) => Promise<void> | void;
  onPendingDraftsChange?: (count: number) => void;
}

const SUBTYPE_META: Array<{
  value: EditableAccountSubType;
  label: string;
  icon: string;
  kind: 'asset' | 'liability';
}> = [
  { value: 'bank', label: '銀行戶口', icon: 'bank', kind: 'asset' },
  { value: 'ewallet', label: '電子錢包', icon: 'ewallet', kind: 'asset' },
  { value: 'octopus', label: '八達通', icon: 'octopus', kind: 'asset' },
  { value: 'cash', label: '現金', icon: 'cash', kind: 'asset' },
  { value: 'time_deposit', label: '定期存款', icon: 'time_deposit', kind: 'asset' },
  { value: 'investment', label: '股票／投資', icon: 'investment', kind: 'asset' },
  { value: 'mpf', label: '強積金 MPF', icon: 'shield', kind: 'asset' },
  { value: 'credit_card', label: '信用卡', icon: 'card', kind: 'liability' },
  { value: 'general', label: '其他帳戶', icon: 'coins', kind: 'asset' },
];

interface DraftRowInputState {
  balanceText: string;
  creditLimitText: string;
}

export function ScreenshotAccountSetupPanel({
  accounts,
  compact = false,
  onApplied,
  onPendingDraftsChange,
}: ScreenshotAccountSetupPanelProps) {
  const [hideAmounts] = usePrivacyMode();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const [scanning, setScanning] = useState(false);
  const [progressText, setProgressText] = useState('');
  const [drafts, setDrafts] = useState<AccountScreenshotDraft[]>([]);
  const [inputs, setInputs] = useState<Record<string, DraftRowInputState>>({});
  const [redactedTexts, setRedactedTexts] = useState<RedactedScreenshotText[]>([]);
  const [totalRedactions, setTotalRedactions] = useState(0);
  const [showRedacted, setShowRedacted] = useState(false);
  const [aiAssisting, setAiAssisting] = useState(false);
  const [suggestedRules, setSuggestedRules] = useState<SuggestedScreenshotRuleInput[]>([]);
  const [customRules, setCustomRules] = useState<CustomScreenshotRule[]>(() =>
    listCustomScreenshotRules(),
  );
  const [showCustomRules, setShowCustomRules] = useState(false);
  const [showTextPaste, setShowTextPaste] = useState(false);
  const [pastedTextInput, setPastedTextInput] = useState('');
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const hasByokAiKey = Boolean(readByokAiSettingsSync());

  const activeAccounts = useMemo(
    () => accounts.filter((a) => a.isActive && (a.kind === 'asset' || a.kind === 'liability')),
    [accounts],
  );

  useEffect(() => {
    onPendingDraftsChange?.(drafts.length);
  }, [drafts.length, onPendingDraftsChange]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const syncInputsForDrafts = useCallback((rows: AccountScreenshotDraft[]) => {
    setInputs((prev) => {
      const next: Record<string, DraftRowInputState> = { ...prev };
      for (const r of rows) {
        if (!next[r.id]) {
          next[r.id] = {
            balanceText: centsToDecimalString(r.balanceCents),
            creditLimitText:
              r.creditLimitCents !== null ? centsToDecimalString(r.creditLimitCents) : '',
          };
        }
      }
      return next;
    });
  }, []);

  const processBlobs = useCallback(
    async (blobs: Blob[]) => {
      if (blobs.length === 0 || scanning) return;
      setError(null);
      setSuccessMsg(null);
      const controller = new AbortController();
      abortRef.current = controller;
      setScanning(true);
      setProgressText(`準備本機辨識 ${blobs.length} 張截圖...`);

      try {
        const result = await scanAccountScreenshotsLocally(blobs, activeAccounts, {
          signal: controller.signal,
          onProgress: (info) => setProgressText(info.message),
        });

        setRedactedTexts((prev) => [...prev, ...result.redactedTexts]);
        setTotalRedactions((prev) => prev + result.totalRedactions);
        if (result.totalRedactions > 0) setShowRedacted(true);

        setDrafts((prev) => {
          const merged = mergeAccountScreenshotDrafts([...prev, ...result.drafts]);
          syncInputsForDrafts(merged);
          return merged;
        });

        if (result.drafts.length === 0) {
          setError('未能從截圖辨識出明確帳戶或金額，請改用更清晰的餘額頁面截圖，或點擊下方手動新增。');
        }
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') {
          setError('已取消截圖掃描，原圖未有儲存。');
        } else {
          setError(err instanceof Error ? err.message : '本機截圖辨識失敗，請重試或手動輸入。');
        }
      } finally {
        abortRef.current = null;
        setScanning(false);
        setProgressText('');
      }
    },
    [activeAccounts, scanning, syncInputsForDrafts],
  );

  // 支援直接貼上截圖（Ctrl+V / Cmd+V），讀入記憶體後即時辨識並丟棄原圖
  useEffect(() => {
    const handlePaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        // 若正在輸入文字欄位且剪貼簿純文字，交還原生貼上
        const items = Array.from(e.clipboardData?.items ?? []);
        if (!items.some((it) => it.type.startsWith('image/'))) return;
      }

      const items = Array.from(e.clipboardData?.items ?? []);
      const imageFiles: Blob[] = [];
      for (const item of items) {
        if (item.type.startsWith('image/')) {
          const f = item.getAsFile();
          if (f) imageFiles.push(f);
        }
      }
      if (imageFiles.length > 0) {
        e.preventDefault();
        void processBlobs(imageFiles);
      }
    };
    window.addEventListener('paste', handlePaste);
    return () => window.removeEventListener('paste', handlePaste);
  }, [processBlobs]);

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const fileList = e.target.files ? Array.from(e.target.files) : [];
    // 立即清空 input，確保不保留檔案參照且可重選同一截圖
    e.target.value = '';
    if (fileList.length > 0) {
      void processBlobs(fileList);
    }
  }

  function handleAddManualDraft() {
    setError(null);
    setSuccessMsg(null);
    const id = `manual-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const newDraft: AccountScreenshotDraft = {
      id,
      selected: true,
      sourceLabel: '手動新增',
      name: '',
      kind: 'asset',
      subType: 'bank',
      currency: 'HKD',
      icon: 'bank',
      balanceCents: 0,
      creditLimitCents: null,
      availableCreditCents: null,
      action: 'create',
      matchedAccountId: null,
      confidence: 'high',
      warnings: [],
      redactedSnippet: '',
    };
    setDrafts((prev) => [...prev, newDraft]);
    setInputs((prev) => ({
      ...prev,
      [id]: { balanceText: '0.00', creditLimitText: '' },
    }));
  }

  function updateDraft(id: string, patch: Partial<AccountScreenshotDraft>) {
    setDrafts((prev) => prev.map((d) => (d.id === id ? { ...d, ...patch } : d)));
  }

  function handleSubTypeChange(draft: AccountScreenshotDraft, nextSub: EditableAccountSubType) {
    const meta = SUBTYPE_META.find((m) => m.value === nextSub);
    if (!meta) return;
    const sameKindMatch =
      draft.matchedAccountId
        ? activeAccounts.find((a) => a.id === draft.matchedAccountId && a.kind === meta.kind)
        : null;
    updateDraft(draft.id, {
      subType: nextSub,
      kind: meta.kind,
      icon: meta.icon,
      creditLimitCents: meta.kind === 'liability' ? draft.creditLimitCents : null,
      action: sameKindMatch ? 'update' : 'create',
      matchedAccountId: sameKindMatch ? sameKindMatch.id : null,
    });
  }

  function removeDraft(id: string) {
    setDrafts((prev) => prev.filter((d) => d.id !== id));
    setInputs((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
  }

  function clearAll() {
    abortRef.current?.abort();
    setDrafts([]);
    setInputs({});
    setRedactedTexts([]);
    setTotalRedactions(0);
    setShowRedacted(false);
    setSuggestedRules([]);
    setError(null);
    setSuccessMsg(null);
  }

  async function handleRunAiRedactedFallback() {
    if (aiAssisting || redactedTexts.length === 0) return;
    setError(null);
    setSuccessMsg(null);
    setAiAssisting(true);
    try {
      const res = await parseRedactedAccountScreenshotsWithByokAi(redactedTexts, activeAccounts);
      if (res.drafts.length > 0) {
        setDrafts(res.drafts);
        syncInputsForDrafts(res.drafts);
        setSuccessMsg(
          `AI 已僅根據去敏文字兜底解析 ${res.drafts.length} 個帳戶（未傳送原圖），請核對後確認套用。`,
        );
      } else {
        setError('AI 未能從去敏文字辨識出明確帳戶餘額，請確認截圖內容或手動輸入。');
      }
      if (res.suggestedRules.length > 0) {
        setSuggestedRules(res.suggestedRules);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'AI 去敏文字兜底解析失敗');
    } finally {
      setAiAssisting(false);
    }
  }

  function handleApproveSuggestedRule(rule: SuggestedScreenshotRuleInput, idx: number) {
    try {
      saveApprovedScreenshotRule(rule);
      setCustomRules(listCustomScreenshotRules());
      setSuggestedRules((prev) => prev.filter((_, i) => i !== idx));
      setSuccessMsg(`已批准並將「${rule.accountName}」加入本機規則庫，下次免 AI 離線秒認！`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '儲存本機規則失敗');
    }
  }

  function handleDeleteCustomRule(id: string) {
    deleteCustomScreenshotRule(id);
    setCustomRules(listCustomScreenshotRules());
  }

  function handleParsePastedText(rawOverride?: string) {
    const raw = (rawOverride ?? pastedTextInput).trim();
    if (!raw) {
      setError('請先貼上銀行截圖複製嘅文字');
      return;
    }
    setError(null);
    setSuccessMsg(null);
    const res = parseAccountBalancesFromOcrText(raw, {
      sourceLabel: '貼上文字',
      existingAccounts: activeAccounts,
    });
    setRedactedTexts((prev) => [...prev, res.redactedText]);
    setTotalRedactions((prev) => prev + res.redactedText.redactions);
    if (res.redactedText.redactions > 0) setShowRedacted(true);
    setDrafts((prev) => {
      const merged = mergeAccountScreenshotDrafts([...prev, ...res.drafts]);
      syncInputsForDrafts(merged);
      return merged;
    });
    // 立即清除未去敏原始貼上文字欄，避免帳號／號碼殘留於畫面
    setPastedTextInput('');
    setShowTextPaste(false);
    if (res.drafts.length === 0) {
      setError('未能從貼上文字辨識出明確帳戶或金額，可展開下方去敏文字或用個人 AI 去敏兜底解析。');
    }
  }

  async function handleReadClipboardText() {
    setError(null);
    try {
      const clipText = await navigator.clipboard.readText();
      if (!clipText.trim()) {
        setError('剪貼簿暫時沒有文字，請先於 iPhone 相簿用「原況文字」複製截圖內容');
        return;
      }
      handleParsePastedText(clipText);
    } catch {
      setError('瀏覽器未允許直接讀取剪貼簿，請長按下方文字框手動貼上');
    }
  }

  const selectedCount = drafts.filter((d) => d.selected).length;

  async function handleConfirmApply() {
    if (applying || selectedCount === 0) return;
    setError(null);
    setSuccessMsg(null);

    const finalized: AccountScreenshotDraft[] = [];
    for (const d of drafts) {
      if (!d.selected) continue;
      const inp = inputs[d.id] ?? {
        balanceText: centsToDecimalString(d.balanceCents),
        creditLimitText: d.creditLimitCents !== null ? centsToDecimalString(d.creditLimitCents) : '',
      };

      let balanceCents = 0;
      try {
        balanceCents = parseHkdStringToCents(inp.balanceText.trim() || '0');
      } catch {
        setError(`「${d.name || d.sourceLabel}」的金額格式無效`);
        return;
      }

      let creditLimitCents: number | null = null;
      if (d.kind === 'liability' && inp.creditLimitText.trim() !== '') {
        try {
          creditLimitCents = parseHkdStringToCents(inp.creditLimitText.trim());
        } catch {
          setError(`「${d.name || d.sourceLabel}」的信用額度格式無效`);
          return;
        }
      }

      finalized.push({
        ...d,
        balanceCents,
        creditLimitCents,
      });
    }

    setApplying(true);
    try {
      const res = await applyScreenshotAccountSetupBatch(finalized, activeAccounts);
      const parts: string[] = [];
      if (res.createdCount > 0) parts.push(`已自動開立 ${res.createdCount} 個帳戶`);
      if (res.updatedCount > 0) parts.push(`已更新 ${res.updatedCount} 個帳戶餘額`);
      if (res.lockedCount > 0) parts.push(`已鎖定 ${res.lockedCount} 個現時基準錨點`);
      setSuccessMsg(parts.join(' · ') || '已完成設定');
      setDrafts([]);
      setInputs({});
      setRedactedTexts([]);
      setTotalRedactions(0);
      setShowRedacted(false);
      await onApplied(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : '套用帳戶設定失敗，請檢查欄位後重試');
    } finally {
      setApplying(false);
    }
  }

  return (
    <div
      className={`rounded-2xl border border-[#007AFF]/20 bg-[#007AFF]/[0.04] ${
        compact ? 'p-3.5' : 'p-4'
      } dark:border-[#0A84FF]/30 dark:bg-[#0A84FF]/[0.08]`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <Camera className="h-4 w-4 shrink-0 text-[#007AFF] dark:text-[#0A84FF]" />
            <h4 className="text-[13px] font-bold text-[#1D1D1F] dark:text-white">
              截圖一鍵開戶／對齊餘額
            </h4>
          </div>
          <p className="mt-1 text-[11px] leading-relaxed text-[#6E6E73] dark:text-[#98989D]">
            可直接貼上截圖（Ctrl+V / Cmd+V）或一次多選銀行、PayMe、AlipayHK、八達通及信用卡截圖，自動辨識並建立缺少戶口。
          </p>
        </div>
      </div>

      {/* 私隱保護提示 */}
      <div className="mt-2.5 flex items-start gap-1.5 rounded-xl bg-[#34C759]/10 px-2.5 py-2 text-[11px] leading-relaxed text-[#248A3D] dark:bg-[#30D158]/16 dark:text-[#30D158]">
        <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <span>
          100% 本機離線辨識 · 自動去敏帳號／卡號／地址，辨識後即時銷毀原圖（絕不上傳或儲存截圖）。確認清單後先會正式儲存。
        </span>
      </div>

      {/* 上傳與貼上操作列 */}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          multiple
          onChange={handleFileChange}
          className="hidden"
          aria-label="選擇多張帳戶截圖"
        />
        <button
          type="button"
          disabled={scanning || applying}
          onClick={() => fileInputRef.current?.click()}
          className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#007AFF] px-3 py-2 text-[12px] font-semibold text-white transition active:opacity-85 disabled:opacity-50 dark:bg-[#0A84FF]"
        >
          <Upload className="h-3.5 w-3.5" />
          多選帳戶截圖
        </button>
        <button
          type="button"
          disabled={scanning || applying}
          onClick={() => setShowTextPaste((v) => !v)}
          className={`inline-flex items-center justify-center gap-1 rounded-xl px-3 py-2 text-[12px] font-semibold shadow-sm transition active:opacity-75 disabled:opacity-50 ${
            showTextPaste
              ? 'bg-[#007AFF]/14 text-[#007AFF] dark:bg-[#0A84FF]/22 dark:text-[#64D2FF]'
              : 'bg-white text-[#1D1D1F] dark:bg-[#2C2C2E] dark:text-white'
          }`}
        >
          <ClipboardPaste className="h-3.5 w-3.5" />
          貼上文字
        </button>
        <button
          type="button"
          disabled={scanning || applying}
          onClick={handleAddManualDraft}
          className="inline-flex items-center justify-center gap-1 rounded-xl bg-white px-3 py-2 text-[12px] font-semibold text-[#1D1D1F] shadow-sm transition active:opacity-75 disabled:opacity-50 dark:bg-[#2C2C2E] dark:text-white"
        >
          <Plus className="h-3.5 w-3.5" />
          手動加一筆
        </button>
      </div>
      {showTextPaste && (
        <div className="mt-2.5 space-y-2 rounded-xl border border-[#007AFF]/20 bg-white p-3 dark:border-[#0A84FF]/30 dark:bg-[#2C2C2E]">
          <p className="text-[11px] leading-relaxed text-[#6E6E73] dark:text-[#AEAEB2]">
            iPhone 相簿開截圖 → 用右下角「原況文字」全選複製 → 貼入下面（0.1 秒極速、即時自動去敏並清空原文）。
          </p>
          <textarea
            rows={4}
            value={pastedTextInput}
            onChange={(e) => setPastedTextInput(e.target.value)}
            placeholder="長按貼上截圖複製嘅文字（例如可用餘額、總結餘、結欠）..."
            className="w-full rounded-xl border border-black/[0.08] bg-[#F2F2F7] p-2.5 text-[12px] text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#1C1C1E] dark:text-white"
          />
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => handleParsePastedText()}
              className="flex-1 rounded-xl bg-[#007AFF] py-2 text-[12px] font-semibold text-white transition active:opacity-85 dark:bg-[#0A84FF]"
            >
              立即去敏並辨識帳戶
            </button>
            <button
              type="button"
              onClick={() => void handleReadClipboardText()}
              className="shrink-0 rounded-xl bg-[#767680]/14 px-3 py-2 text-[11px] font-semibold text-[#1D1D1F] transition active:opacity-75 dark:bg-white/10 dark:text-white"
            >
              從剪貼簿貼上
            </button>
          </div>
        </div>
      )}
      <p className="mt-1.5 flex items-center gap-1 text-[10px] text-[#8E8E93]">
        <ClipboardPaste className="h-3 w-3 shrink-0" />
        電腦／平板按 Ctrl+V（Mac 按 ⌘V）即可直接貼上剪貼簿截圖
      </p>

      {/* 掃描進度與取消 */}
      {scanning && (
        <div className="mt-3 flex items-center justify-between gap-2 rounded-xl bg-white px-3 py-2.5 text-[12px] text-[#1D1D1F] dark:bg-[#2C2C2E] dark:text-white">
          <div className="flex min-w-0 items-center gap-2">
            <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[#007AFF] dark:text-[#0A84FF]" />
            <span className="truncate">{progressText || '本機離線辨識中...'}</span>
          </div>
          <button
            type="button"
            onClick={() => abortRef.current?.abort()}
            className="inline-flex shrink-0 items-center gap-0.5 rounded-lg bg-[#767680]/15 px-2 py-1 text-[11px] font-semibold text-[#6E6E73] dark:bg-white/10 dark:text-[#AEAEB2]"
          >
            <X className="h-3 w-3" />
            取消
          </button>
        </div>
      )}

      {/* 錯誤／成功訊息 */}
      {error && (
        <div className="mt-2.5 rounded-xl bg-[#FF3B30]/12 px-3 py-2 text-[11px] font-semibold text-[#FF3B30] dark:bg-[#FF453A]/18 dark:text-[#FF453A]">
          {error}
        </div>
      )}
      {successMsg && (
        <div className="mt-2.5 flex items-center gap-1.5 rounded-xl bg-[#34C759]/12 px-3 py-2 text-[11px] font-semibold text-[#248A3D] dark:bg-[#30D158]/18 dark:text-[#30D158]">
          <Check className="h-3.5 w-3.5 shrink-0" />
          <span>{successMsg}</span>
        </div>
      )}

      {/* 去敏文字專屬 AI 兜底解析按鈕（絕不傳原圖，須手動點按） */}
      {redactedTexts.length > 0 && hasByokAiKey && (
        <div className="mt-2.5">
          <button
            type="button"
            disabled={aiAssisting || scanning || applying}
            onClick={() => void handleRunAiRedactedFallback()}
            className={`flex w-full items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-[11.5px] font-semibold transition active:opacity-80 disabled:opacity-50 ${
              drafts.length === 0 ||
              drafts.some(
                (d) =>
                  d.confidence !== 'high' ||
                  d.name === '新銀行戶口' ||
                  d.name === '新信用卡',
              )
                ? 'bg-[#5856D6] text-white dark:bg-[#5E5CE6]'
                : 'border border-[#5856D6]/30 bg-[#5856D6]/10 text-[#5856D6] dark:border-[#5E5CE6]/35 dark:bg-[#5E5CE6]/16 dark:text-[#A5A4FF]'
            }`}
          >
            {aiAssisting ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                AI 僅解析去敏文字中...
              </>
            ) : (
              <>
                <Sparkles className="h-3.5 w-3.5" />
                用個人 AI 去敏文字兜底解析（絕不傳原圖）
              </>
            )}
          </button>
        </div>
      )}

      {/* AI 建議新規則批准卡片（須用戶明確點擊「批准」才會寫入本機規則庫） */}
      {suggestedRules.length > 0 && (
        <div className="mt-2.5 space-y-2 rounded-xl border border-[#5856D6]/25 bg-[#5856D6]/[0.06] p-3 dark:border-[#5E5CE6]/30 dark:bg-[#5E5CE6]/[0.12]">
          <p className="flex items-center gap-1.5 text-[11px] font-bold text-[#5856D6] dark:text-[#A5A4FF]">
            <Sparkles className="h-3.5 w-3.5 shrink-0" />
            AI 建議新增本機規則（批准後下次免 AI 離線秒認）
          </p>
          {suggestedRules.map((rule, idx) => (
            <div
              key={`${rule.accountName}-${idx}`}
              className="space-y-1.5 rounded-lg bg-white p-2.5 text-[11px] dark:bg-[#2C2C2E]"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-bold text-[#1D1D1F] dark:text-white">
                  <EntityIcon icon={rule.icon || 'bank'} size={12} /> {rule.accountName}
                </span>
                <span className="rounded bg-[#767680]/12 px-1.5 py-0.5 text-[10px] font-semibold text-[#6E6E73] dark:bg-white/10 dark:text-[#AEAEB2]">
                  {rule.kind === 'liability' ? '信用卡' : '資產戶口'}
                </span>
              </div>
              <p className="text-[10px] leading-relaxed text-[#6E6E73] dark:text-[#AEAEB2]">
                識別字：{rule.brandKeywords.join('、')}
                {rule.balanceKeywords && rule.balanceKeywords.length > 0
                  ? ` · 餘額詞：${rule.balanceKeywords.join('、')}`
                  : ''}
                {rule.ignoreKeywords && rule.ignoreKeywords.length > 0
                  ? ` · 忽略詞：${rule.ignoreKeywords.join('、')}`
                  : ''}
              </p>
              <div className="flex items-center gap-2 pt-0.5">
                <button
                  type="button"
                  onClick={() => handleApproveSuggestedRule(rule, idx)}
                  className="flex-1 rounded-lg bg-[#34C759] py-1.5 text-[11px] font-bold text-white transition active:opacity-80 dark:bg-[#30D158]"
                >
                  批准加入本機規則庫
                </button>
                <button
                  type="button"
                  onClick={() => setSuggestedRules((prev) => prev.filter((_, i) => i !== idx))}
                  className="rounded-lg bg-[#767680]/12 px-3 py-1.5 text-[11px] font-semibold text-[#6E6E73] dark:bg-white/10 dark:text-[#AEAEB2]"
                >
                  略過
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* 可編輯確認清單（絕不自動儲存） */}
      {drafts.length > 0 && (
        <div className="mt-3 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[11px] font-semibold text-[#1D1D1F] dark:text-white">
              辨識到 {drafts.length} 個帳戶
              {totalRedactions > 0 ? `（已去敏 ${totalRedactions} 處敏感資料並銷毀原圖）` : ''}
            </p>
            <button
              type="button"
              onClick={clearAll}
              className="text-[11px] font-semibold text-[#8E8E93] transition active:opacity-70"
            >
              清除結果
            </button>
          </div>

          <div className="space-y-2">
            {drafts.map((d) => {
              const inp = inputs[d.id] ?? {
                balanceText: centsToDecimalString(d.balanceCents),
                creditLimitText:
                  d.creditLimitCents !== null ? centsToDecimalString(d.creditLimitCents) : '',
              };
              const isCard = d.kind === 'liability';
              let liveAvailPreview: number | null = null;
              if (isCard && inp.creditLimitText.trim() !== '') {
                try {
                  const lim = parseHkdStringToCents(inp.creditLimitText.trim());
                  const used = parseHkdStringToCents(inp.balanceText.trim() || '0');
                  if (lim > 0) liveAvailPreview = Math.max(0, lim - Math.max(0, used));
                } catch {
                  liveAvailPreview = null;
                }
              }

              const confBadge =
                d.confidence === 'high'
                  ? { text: '高信心', cls: 'bg-[#34C759]/14 text-[#248A3D] dark:bg-[#30D158]/20 dark:text-[#30D158]' }
                  : d.confidence === 'medium'
                    ? { text: '請核對', cls: 'bg-[#FF9500]/14 text-[#C93400] dark:bg-[#FF9F0A]/22 dark:text-[#FF9F0A]' }
                    : { text: '低信心・需確認', cls: 'bg-[#FF3B30]/14 text-[#D70015] dark:bg-[#FF453A]/22 dark:text-[#FF453A]' };

              const sameKindAccounts = activeAccounts.filter((a) => a.kind === d.kind);

              return (
                <div
                  key={d.id}
                  className={`rounded-xl border bg-white p-3 transition dark:bg-[#2C2C2E] ${
                    d.selected
                      ? 'border-black/[0.08] dark:border-white/[0.12]'
                      : 'border-dashed border-black/[0.08] opacity-60 dark:border-white/[0.1]'
                  }`}
                >
                  {/* 頂列：勾選、來源、信心徽章、刪除 */}
                  <div className="flex items-center justify-between gap-2">
                    <label className="flex min-w-0 items-center gap-2">
                      <input
                        type="checkbox"
                        checked={d.selected}
                        onChange={(e) => updateDraft(d.id, { selected: e.target.checked })}
                        className="h-4 w-4 accent-[#007AFF]"
                      />
                      <span className="truncate text-[11px] font-medium text-[#8E8E93]">
                        {d.sourceLabel}
                      </span>
                      <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold ${confBadge.cls}`}>
                        {confBadge.text}
                      </span>
                    </label>
                    <button
                      type="button"
                      onClick={() => removeDraft(d.id)}
                      aria-label={`移除 ${d.name || '帳戶'}`}
                      className="rounded-lg p-1 text-[#8E8E93] transition active:bg-black/5 dark:active:bg-white/10"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  {/* 動作切換：自動開新戶口 / 更新現有 */}
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => updateDraft(d.id, { action: 'create', matchedAccountId: null })}
                      className={`rounded-lg px-2 py-1 text-[10px] font-semibold transition ${
                        d.action === 'create'
                          ? 'bg-[#007AFF] text-white dark:bg-[#0A84FF]'
                          : 'bg-[#767680]/12 text-[#6E6E73] dark:bg-white/10 dark:text-[#AEAEB2]'
                      }`}
                    >
                      自動開新戶口
                    </button>
                    <button
                      type="button"
                      disabled={sameKindAccounts.length === 0}
                      onClick={() =>
                        updateDraft(d.id, {
                          action: 'update',
                          matchedAccountId: d.matchedAccountId ?? sameKindAccounts[0]?.id ?? null,
                        })
                      }
                      className={`rounded-lg px-2 py-1 text-[10px] font-semibold transition disabled:opacity-40 ${
                        d.action === 'update'
                          ? 'bg-[#5856D6] text-white dark:bg-[#5E5CE6]'
                          : 'bg-[#767680]/12 text-[#6E6E73] dark:bg-white/10 dark:text-[#AEAEB2]'
                      }`}
                    >
                      更新現有帳戶
                    </button>
                    {d.action === 'update' && sameKindAccounts.length > 0 && (
                      <select
                        value={d.matchedAccountId ?? sameKindAccounts[0]?.id ?? ''}
                        onChange={(e) => updateDraft(d.id, { matchedAccountId: e.target.value })}
                        className="min-w-0 flex-1 rounded-lg border border-black/[0.08] bg-[#F2F2F7] px-2 py-1 text-[11px] font-semibold text-[#1D1D1F] outline-none dark:border-white/[0.1] dark:bg-[#1C1C1E] dark:text-white"
                      >
                        {sameKindAccounts.map((acc) => (
                          <option key={acc.id} value={acc.id}>
                            {acc.name}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>

                  {/* 名稱 + 類型 + 幣種（手機窄屏雙行排版避免截斷） */}
                  <div className="mt-2 space-y-1.5">
                    <input
                      type="text"
                      value={d.name}
                      maxLength={40}
                      onChange={(e) => updateDraft(d.id, { name: e.target.value })}
                      placeholder="帳戶名稱（例如 HSBC One）"
                      className="w-full rounded-lg border border-black/[0.08] bg-[#F2F2F7] px-2.5 py-1.5 text-[12px] font-semibold text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#1C1C1E] dark:text-white"
                    />
                    <div className="flex items-center gap-1.5">
                      <select
                        value={d.subType}
                        onChange={(e) =>
                          handleSubTypeChange(d, e.target.value as EditableAccountSubType)
                        }
                        className="min-w-0 flex-1 rounded-lg border border-black/[0.08] bg-[#F2F2F7] px-2 py-1.5 text-[11px] font-medium text-[#1D1D1F] outline-none dark:border-white/[0.1] dark:bg-[#1C1C1E] dark:text-white"
                      >
                        {SUBTYPE_META.map((m) => (
                          <option key={m.value} value={m.value}>
                            {m.label}
                          </option>
                        ))}
                      </select>
                      <input
                        type="text"
                        value={d.currency}
                        maxLength={3}
                        onChange={(e) =>
                          updateDraft(d.id, { currency: e.target.value.toUpperCase() })
                        }
                        aria-label="幣種"
                        className="w-20 shrink-0 rounded-lg border border-black/[0.08] bg-[#F2F2F7] px-2 py-1.5 text-center text-[11px] font-bold uppercase text-[#1D1D1F] outline-none dark:border-white/[0.1] dark:bg-[#1C1C1E] dark:text-white"
                      />
                    </div>
                  </div>

                  {/* 金額區：資產顯示「現有結餘」；信用卡嚴格分開「未還欠款／已用」＋「總信用額度」 */}
                  {isCard ? (
                    <div className="mt-2 space-y-1.5">
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="mb-0.5 block text-[10px] font-semibold text-[#FF3B30] dark:text-[#FF453A]">
                            現時未還欠款／已用 ({d.currency})
                          </label>
                          <input
                            type="text"
                            inputMode="decimal"
                            value={inp.balanceText}
                            onChange={(e) =>
                              setInputs((prev) => ({
                                ...prev,
                                [d.id]: { ...inp, balanceText: e.target.value },
                              }))
                            }
                            placeholder="0.00"
                            className="w-full rounded-lg border border-black/[0.08] bg-[#F2F2F7] px-2.5 py-1.5 text-right text-[12px] font-bold tabular-nums text-[#1D1D1F] outline-none focus:border-[#FF3B30] dark:border-white/[0.1] dark:bg-[#1C1C1E] dark:text-white"
                          />
                        </div>
                        <div>
                          <label className="mb-0.5 block text-[10px] font-semibold text-[#6E6E73] dark:text-[#AEAEB2]">
                            總信用額度 ({d.currency}，選填)
                          </label>
                          <input
                            type="text"
                            inputMode="decimal"
                            value={inp.creditLimitText}
                            onChange={(e) =>
                              setInputs((prev) => ({
                                ...prev,
                                [d.id]: { ...inp, creditLimitText: e.target.value },
                              }))
                            }
                            placeholder="例如 50000"
                            className="w-full rounded-lg border border-black/[0.08] bg-[#F2F2F7] px-2.5 py-1.5 text-right text-[12px] font-bold tabular-nums text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#1C1C1E] dark:text-white"
                          />
                        </div>
                      </div>
                      {liveAvailPreview !== null && (
                        <p className="text-right text-[10px] tabular-nums text-[#8E8E93]">
                          預計可用信用額：{displayHkd(liveAvailPreview, hideAmounts)}
                        </p>
                      )}
                    </div>
                  ) : (
                    <div className="mt-2">
                      <label className="mb-0.5 block text-[10px] font-semibold text-[#6E6E73] dark:text-[#AEAEB2]">
                        現有可用結餘 ({d.currency})
                      </label>
                      <input
                        type="text"
                        inputMode="decimal"
                        value={inp.balanceText}
                        onChange={(e) =>
                          setInputs((prev) => ({
                            ...prev,
                            [d.id]: { ...inp, balanceText: e.target.value },
                          }))
                        }
                        placeholder="0.00"
                        className="w-full rounded-lg border border-black/[0.08] bg-[#F2F2F7] px-2.5 py-1.5 text-right text-[13px] font-bold tabular-nums text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#1C1C1E] dark:text-white"
                      />
                    </div>
                  )}

                  {d.warnings.length > 0 && (
                    <div className="mt-2 space-y-0.5 rounded-lg bg-[#FF9500]/10 px-2 py-1.5 text-[10px] leading-relaxed text-[#C93400] dark:bg-[#FF9F0A]/16 dark:text-[#FF9F0A]">
                      {d.warnings.map((w, idx) => (
                        <p key={idx}>• {w}</p>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* 去敏文字對照檢視（偵測到敏感資料時自動展開，高可視標籤確認） */}
          {redactedTexts.length > 0 && (() => {
            const allRedactedTagLabels = Array.from(
              new Set(redactedTexts.flatMap((rt) => rt.tags)),
            ).map(formatPiiTagLabel);
            return (
              <div className="overflow-hidden rounded-xl border border-[#34C759]/25 bg-white/90 dark:border-[#30D158]/25 dark:bg-[#1C1C1E]/90">
                <button
                  type="button"
                  onClick={() => setShowRedacted((v) => !v)}
                  className="flex w-full items-center justify-between gap-2 bg-[#34C759]/10 px-3 py-2 text-left text-[11px] font-semibold text-[#1B7A34] dark:bg-[#30D158]/16 dark:text-[#30D158]"
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">
                      {totalRedactions > 0
                        ? `已自動去敏 ${totalRedactions} 處（${allRedactedTagLabels.join('、')}）· 原圖已即時銷毀（零上傳）`
                        : '純本機離線完成 · 未偵測到帳號／卡號 · 原圖已即時銷毀（零上傳）'}
                    </span>
                  </span>
                  {showRedacted ? (
                    <ChevronUp className="h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <ChevronDown className="h-3.5 w-3.5 shrink-0" />
                  )}
                </button>
                {showRedacted && (
                  <div className="space-y-2 border-t border-black/[0.06] px-3 py-2 dark:border-white/[0.08]">
                    <p className="text-[10px] leading-relaxed text-[#6E6E73] dark:text-[#AEAEB2]">
                      以下為本機辨識後並完成去敏嘅安全文字，請確認無個人帳號／八達通號殘留：
                    </p>
                    {redactedTexts.map((rt, idx) => (
                      <div key={idx}>
                        <p className="text-[10px] font-semibold text-[#8E8E93]">
                          {rt.sourceLabel}
                          {rt.redactions > 0
                            ? ` · 已自動遮蔽 ${rt.redactions} 處（${rt.tags.map(formatPiiTagLabel).join('、')}）`
                            : ' · 未偵測到敏感資料'}
                        </p>
                        <pre className="mt-1 max-h-32 overflow-y-auto whitespace-pre-wrap rounded-lg bg-[#F2F2F7] p-2 text-[10px] leading-relaxed text-[#1D1D1F] dark:bg-[#2C2C2E] dark:text-[#E5E5EA]">
                          {rt.text ? (
                            splitRedactedTextSegments(rt.text).map((seg, sIdx) =>
                              seg.kind === 'tag' ? (
                                <span
                                  key={sIdx}
                                  className="mx-0.5 inline-flex items-center rounded bg-[#34C759]/16 px-1.5 py-0.5 font-sans text-[10px] font-bold text-[#1B7A34] dark:bg-[#30D158]/24 dark:text-[#30D158]"
                                >
                                  {seg.label}
                                </span>
                              ) : (
                                <span key={sIdx}>{maskAmountsInText(seg.value, hideAmounts)}</span>
                              ),
                            )
                          ) : (
                            '（無文字）'
                          )}
                        </pre>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })()}

          <button
            type="button"
            disabled={applying || selectedCount === 0}
            onClick={() => void handleConfirmApply()}
            className="flex w-full items-center justify-center gap-1.5 rounded-[14px] bg-[#34C759] px-4 py-2.5 text-[13px] font-bold text-white transition active:opacity-85 disabled:opacity-50 dark:bg-[#30D158]"
          >
            {applying ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                自動開戶／對帳中...
              </>
            ) : (
              <>
                <Check className="h-4 w-4" />
                確認並自動開戶／更新（{selectedCount} 個帳戶）
              </>
            )}
          </button>
        </div>
      )}

      {/* 已批准之本機自訂截圖規則管理抽屜 */}
      {customRules.length > 0 && (
        <div className="mt-3 overflow-hidden rounded-xl bg-white/80 dark:bg-[#1C1C1E]/80">
          <button
            type="button"
            onClick={() => setShowCustomRules((v) => !v)}
            className="flex w-full items-center justify-between px-3 py-2 text-[11px] font-semibold text-[#6E6E73] dark:text-[#AEAEB2]"
          >
            <span>已批准本機截圖規則（{customRules.length} 條）</span>
            {showCustomRules ? (
              <ChevronUp className="h-3.5 w-3.5" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5" />
            )}
          </button>
          {showCustomRules && (
            <div className="space-y-1.5 border-t border-black/[0.06] px-3 py-2 dark:border-white/[0.08]">
              {customRules.map((rule) => (
                <div
                  key={rule.id}
                  className="flex items-center justify-between gap-2 rounded-lg bg-[#F2F2F7] px-2.5 py-1.5 text-[11px] dark:bg-[#2C2C2E]"
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-semibold text-[#1D1D1F] dark:text-white">
                      {rule.accountName}
                    </p>
                    <p className="truncate text-[10px] text-[#8E8E93]">
                      {rule.brandKeywords.join('、')}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleDeleteCustomRule(rule.id)}
                    aria-label={`刪除規則 ${rule.accountName}`}
                    className="shrink-0 rounded p-1 text-[#8E8E93] hover:text-[#FF3B30]"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
