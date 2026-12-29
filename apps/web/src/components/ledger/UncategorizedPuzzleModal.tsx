import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  ClipboardPaste,
  HelpCircle,
  Puzzle,
  Search,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { EntityIcon } from '../EntityIcon';
import {
  formatHkDateTime,
  type AccountDto,
} from '@ledgerflow/shared';
import { api } from '../../lib/api';
import { displayHkd, maskAmountsInText, usePrivacyMode } from '../../lib/privacy';
import { compressReceiptImage } from '../../lib/image';
import { loadVault, type LedgerVaultData } from '../../lib/local-engine/vault-store';
import { parseHkReceiptOrScreenshotOcrText } from '../../lib/local-ocr';
import { triggerHaptic } from '../../lib/native';
import {
  extractTextLinesFromPdfFile,
  parseHkBankStatementLines,
} from '../../lib/pdf-statement';
import {
  analyzeUncategorizedEntries,
  solveUncategorizedPuzzle,
  type PuzzleMatchProposal,
  type PuzzlePiece,
  type UncategorizedEntryAnalysis,
} from '../../lib/uncategorized-puzzle';
import { ModalSheet } from '../ModalSheet';

interface UncategorizedPuzzleModalProps {
  open: boolean;
  onClose: () => void;
  onResolved: (resolvedCount: number) => void;
}

export function UncategorizedPuzzleModal({
  open,
  onClose,
  onResolved,
}: UncategorizedPuzzleModalProps) {
  const [hideAmounts] = usePrivacyMode();
  const [tab, setTab] = useState<'puzzle' | 'clues'>('puzzle');
  const [vault, setVault] = useState<LedgerVaultData | null>(null);
  const [pieces, setPieces] = useState<PuzzlePiece[]>([]);
  const [proposals, setProposals] = useState<PuzzleMatchProposal[]>([]);
  const [unmatchedCount, setUnmatchedCount] = useState(0);
  const [parsing, setParsing] = useState(false);
  const [progressText, setProgressText] = useState<string | null>(null);
  const [applying, setApplying] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [showTextPaste, setShowTextPaste] = useState(false);
  const [pastedText, setPastedText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  async function reloadVaultState() {
    const v = await loadVault();
    setVault(v);
    return v;
  }

  useEffect(() => {
    if (!open) return;
    setError(null);
    setPieces([]);
    setProposals([]);
    setUnmatchedCount(0);
    setPastedText('');
    setShowTextPaste(false);
    void reloadVaultState();
  }, [open]);

  const visibleExpenseAccounts = useMemo<AccountDto[]>(
    () =>
      (vault?.accounts ?? []).filter(
        (a) => a.kind === 'expense' && a.isActive && a.name !== '待分類',
      ),
    [vault],
  );

  const analyses = useMemo<UncategorizedEntryAnalysis[]>(
    () => (vault ? analyzeUncategorizedEntries(vault) : []),
    [vault],
  );

  const uncatEntries = useMemo(() => analyses.map((a) => a.entry), [analyses]);

  // 當待分類清單或拼圖碎片池更新時，即時重算最佳拼圖配對
  useEffect(() => {
    if (pieces.length === 0 || uncatEntries.length === 0) {
      setProposals([]);
      setUnmatchedCount(pieces.length);
      return;
    }
    const solved = solveUncategorizedPuzzle(uncatEntries, pieces);
    setProposals(solved.matches);
    setUnmatchedCount(solved.unmatchedPieces.length);
  }, [uncatEntries, pieces]);

  const defaultCatId = visibleExpenseAccounts[0]?.id ?? '';

  function appendExtractedPieces(newPieces: PuzzlePiece[]) {
    if (newPieces.length === 0) {
      setError('未能從剛才的檔案或文字中提取到有效商戶與金額碎片');
      return;
    }
    setPieces((prev) => [...prev, ...newPieces]);
    triggerHaptic('success');
  }

  async function handleIngestFiles(fileList: FileList | File[]) {
    const files = Array.from(fileList);
    if (files.length === 0 || parsing) return;
    setError(null);
    setParsing(true);

    try {
      const currentVault = vault ?? (await reloadVaultState());
      const categories = currentVault.accounts
        .filter((a) => a.kind === 'expense' && a.isActive)
        .map((a) => ({ id: a.id, name: a.name }));
      const collected: PuzzlePiece[] = [];

      for (let i = 0; i < files.length; i++) {
        const file = files[i]!;
        const lower = file.name.toLowerCase();

        if (lower.endsWith('.pdf') || file.type === 'application/pdf') {
          setProgressText(`(${i + 1}/${files.length}) 正在讀取 PDF 碎片：${file.name}...`);
          const extracted = await extractTextLinesFromPdfFile(file);
          const rows = parseHkBankStatementLines(extracted.lines, {
            expenseAccounts: currentVault.accounts,
            merchantRules: currentVault.merchantRules,
            learningMemory: currentVault.learningMemory,
          });
          rows.forEach((r, idx) => {
            if (r.isPaymentNotice || r.txKind === 'transfer') return;
            collected.push({
              id: `pdf_piece_${Date.now()}_${i}_${idx}`,
              sourceLabel: file.name,
              merchantName: r.merchantName,
              amountCents: r.amountCents,
              occurredAt: r.occurredAt,
              hasExplicitDate: true,
              txKind: r.txKind,
              suggestedCategoryId:
                r.expenseAccountName === '待分類' ? defaultCatId : (r.expenseAccountId ?? defaultCatId),
              suggestedCategoryName:
                r.expenseAccountName === '待分類' ? null : r.expenseAccountName,
            });
          });
        } else if (lower.endsWith('.csv') || file.type === 'text/csv' || file.type === 'text/plain') {
          setProgressText(`(${i + 1}/${files.length}) 正在讀取文字／CSV 碎片：${file.name}...`);
          const text = await file.text();
          const targetAccId =
            currentVault.accounts.find((a) => a.kind === 'asset' || a.kind === 'liability')?.id ?? '';
          try {
            const csvRes = await api.previewCsvImport({ accountId: targetAccId, csvText: text });
            csvRes.rows.forEach((r, idx) => {
              if (r.txKind === 'transfer' || r.isPaymentNotice) return;
              collected.push({
                id: `csv_piece_${Date.now()}_${i}_${idx}`,
                sourceLabel: file.name,
                merchantName: r.merchantName,
                amountCents: r.amountCents,
                occurredAt: r.occurredAt,
                hasExplicitDate: true,
                txKind: r.txKind,
                suggestedCategoryId:
                  r.expenseAccountName === '待分類' ? defaultCatId : (r.expenseAccountId ?? defaultCatId),
                suggestedCategoryName:
                  r.expenseAccountName === '待分類' ? null : r.expenseAccountName,
              });
            });
          } catch {
            const draft = parseHkReceiptOrScreenshotOcrText(text, {
              receiptKey: 'receipts/text-fragment.jpg',
              categories,
              accounts: currentVault.accounts,
              merchantRules: currentVault.merchantRules,
              learningMemory: currentVault.learningMemory,
            });
            if (draft.batchItems && draft.batchItems.length >= 2) {
              draft.batchItems.forEach((b, idx) => {
                if (b.isPaymentNotice) return;
                collected.push({
                  id: `txt_piece_${Date.now()}_${i}_${idx}`,
                  sourceLabel: file.name,
                  merchantName: b.merchantName,
                  amountCents: b.amountCents,
                  occurredAt: b.occurredAt,
                  hasExplicitDate: true,
                  txKind: b.txKind === 'transfer' ? 'expense' : b.txKind,
                  suggestedCategoryId:
                    b.suggestedExpenseAccountName === '待分類'
                      ? defaultCatId
                      : (b.suggestedExpenseAccountId || defaultCatId),
                  suggestedCategoryName: b.suggestedExpenseAccountName,
                });
              });
            } else if (draft.amountCents > 0) {
              collected.push({
                id: `txt_single_${Date.now()}_${i}`,
                sourceLabel: file.name,
                merchantName: draft.merchantName,
                amountCents: draft.amountCents,
                occurredAt: draft.occurredAt,
                hasExplicitDate: new Date(draft.occurredAt).getUTCMilliseconds() === 0,
                txKind: 'expense',
                suggestedCategoryId:
                  draft.suggestedExpenseAccountName === '待分類'
                    ? defaultCatId
                    : (draft.suggestedExpenseAccountId || defaultCatId),
                suggestedCategoryName: draft.suggestedExpenseAccountName,
              });
            }
          }
        } else if (file.type.startsWith('image/') || /\.(png|jpe?g|webp|heic)$/i.test(lower)) {
          setProgressText(`(${i + 1}/${files.length}) 正在辨識截圖／收據：${file.name}...`);
          const compressed = await compressReceiptImage(file);
          const uploaded = await api.uploadReceipt(compressed);
          const draft = await api.parseReceiptOcr(uploaded.receiptKey, {
            onProgress: (msg) => setProgressText(`(${i + 1}/${files.length}) ${msg}`),
          });
          if (draft.batchItems && draft.batchItems.length >= 2) {
            draft.batchItems.forEach((b, idx) => {
              if (b.isPaymentNotice) return;
              collected.push({
                id: `img_batch_${Date.now()}_${i}_${idx}`,
                sourceLabel: file.name,
                merchantName: b.merchantName,
                amountCents: b.amountCents,
                occurredAt: b.occurredAt,
                hasExplicitDate: true,
                txKind: b.txKind === 'transfer' ? 'expense' : b.txKind,
                suggestedCategoryId:
                  b.suggestedExpenseAccountName === '待分類'
                    ? defaultCatId
                    : (b.suggestedExpenseAccountId || defaultCatId),
                suggestedCategoryName: b.suggestedExpenseAccountName,
                receiptKey: uploaded.receiptKey,
              });
            });
          } else if (draft.amountCents > 0) {
            collected.push({
              id: `img_single_${Date.now()}_${i}`,
              sourceLabel: file.name,
              merchantName: draft.merchantName,
              amountCents: draft.amountCents,
              occurredAt: draft.occurredAt,
              hasExplicitDate: new Date(draft.occurredAt).getUTCMilliseconds() === 0,
              txKind: 'expense',
              suggestedCategoryId:
                draft.suggestedExpenseAccountName === '待分類'
                  ? defaultCatId
                  : (draft.suggestedExpenseAccountId || defaultCatId),
              suggestedCategoryName: draft.suggestedExpenseAccountName,
              receiptKey: uploaded.receiptKey,
            });
          }
        }
      }

      appendExtractedPieces(collected);
    } catch (err) {
      setError(err instanceof Error ? err.message : '解析拼圖碎片失敗');
    } finally {
      setParsing(false);
      setProgressText(null);
    }
  }

  async function handleIngestPastedText() {
    const raw = pastedText.trim();
    if (!raw) return;
    setError(null);
    const currentVault = vault ?? (await reloadVaultState());
    const categories = currentVault.accounts
      .filter((a) => a.kind === 'expense' && a.isActive)
      .map((a) => ({ id: a.id, name: a.name }));

    const draft = parseHkReceiptOrScreenshotOcrText(raw, {
      receiptKey: 'receipts/pasted-text.jpg',
      categories,
      accounts: currentVault.accounts,
      merchantRules: currentVault.merchantRules,
      learningMemory: currentVault.learningMemory,
    });

    const extracted: PuzzlePiece[] = [];
    if (draft.batchItems && draft.batchItems.length >= 2) {
      draft.batchItems.forEach((b, idx) => {
        if (b.isPaymentNotice) return;
        extracted.push({
          id: `paste_batch_${Date.now()}_${idx}`,
          sourceLabel: '貼上文字',
          merchantName: b.merchantName,
          amountCents: b.amountCents,
          occurredAt: b.occurredAt,
          hasExplicitDate: true,
          txKind: b.txKind === 'transfer' ? 'expense' : b.txKind,
          suggestedCategoryId:
            b.suggestedExpenseAccountName === '待分類'
              ? defaultCatId
              : (b.suggestedExpenseAccountId || defaultCatId),
          suggestedCategoryName: b.suggestedExpenseAccountName,
        });
      });
    } else if (draft.amountCents > 0) {
      extracted.push({
        id: `paste_single_${Date.now()}`,
        sourceLabel: '貼上文字',
        merchantName: draft.merchantName,
        amountCents: draft.amountCents,
        occurredAt: draft.occurredAt,
        hasExplicitDate: new Date(draft.occurredAt).getUTCMilliseconds() === 0,
        txKind: 'expense',
        suggestedCategoryId:
          draft.suggestedExpenseAccountName === '待分類'
            ? defaultCatId
            : (draft.suggestedExpenseAccountId || defaultCatId),
        suggestedCategoryName: draft.suggestedExpenseAccountName,
      });
    }

    appendExtractedPieces(extracted);
    if (extracted.length > 0) {
      setPastedText('');
      setShowTextPaste(false);
    }
  }

  const selectedProposals = useMemo(
    () => proposals.filter((p) => p.selected),
    [proposals],
  );

  async function handleCommitSelectedProposals() {
    if (selectedProposals.length === 0 || applying) return;
    setError(null);
    setApplying(true);
    try {
      const payload = selectedProposals.map((prop) => ({
        targetEntryId: prop.targetEntry.id,
        pieces: prop.pieces.map((p) => ({
          merchantName: p.merchantName.trim() || prop.targetEntry.merchantName,
          amountCents: p.amountCents,
          expenseAccountId: p.suggestedCategoryId || defaultCatId,
          receiptKey: p.receiptKey ?? null,
          sourceLabel: p.sourceLabel,
        })),
      }));
      const res = await api.applyPuzzleResolutions(payload);
      const consumedPieceIds = new Set(
        selectedProposals.flatMap((prop) => prop.pieces.map((p) => p.id)),
      );
      setPieces((prev) => prev.filter((p) => !consumedPieceIds.has(p.id)));
      const nextVault = await reloadVaultState();
      triggerHaptic('success');
      onResolved(res.resolvedCount);
      if (analyzeUncategorizedEntries(nextVault).length === 0) {
        onClose();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '套用拼圖合併失敗');
    } finally {
      setApplying(false);
    }
  }

  async function handleQuickResolveClue(
    targetEntryIds: string[],
    categoryId: string,
    newMerchantName?: string | null,
  ) {
    if (!categoryId || applying) return;
    setError(null);
    setApplying(true);
    try {
      const currentVault = vault ?? (await reloadVaultState());
      const items = targetEntryIds
        .map((id) => {
          const entry = currentVault.entries.find((e) => e.id === id);
          if (!entry) return null;
          return {
            targetEntryId: entry.id,
            pieces: [
              {
                merchantName: (newMerchantName?.trim() || entry.merchantName).slice(0, 120),
                amountCents: entry.amountCents,
                expenseAccountId: categoryId,
              },
            ],
          };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null);

      const res = await api.applyPuzzleResolutions(items);
      const nextVault = await reloadVaultState();
      triggerHaptic('success');
      onResolved(res.resolvedCount);
      if (analyzeUncategorizedEntries(nextVault).length === 0) {
        onClose();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新分類失敗');
    } finally {
      setApplying(false);
    }
  }

  const highConfidenceClues = useMemo(
    () => analyses.filter((a) => a.topSuggestion?.confidence === 'high'),
    [analyses],
  );

  async function handleBatchApplyHighConfidenceClues() {
    if (highConfidenceClues.length === 0 || applying) return;
    setError(null);
    setApplying(true);
    try {
      const res = await api.applyPuzzleResolutions(
        highConfidenceClues.map((a) => ({
          targetEntryId: a.entry.id,
          pieces: [
            {
              merchantName: a.topSuggestion!.merchantName || a.entry.merchantName,
              amountCents: a.entry.amountCents,
              expenseAccountId: a.topSuggestion!.categoryId,
            },
          ],
        })),
      );
      const nextVault = await reloadVaultState();
      triggerHaptic('success');
      onResolved(res.resolvedCount);
      if (analyzeUncategorizedEntries(nextVault).length === 0) {
        onClose();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '批量套用線索失敗');
    } finally {
      setApplying(false);
    }
  }

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      ariaLabel="待分類拼圖拆解與線索偵探"
      panelClassName="flex max-h-[92dvh] flex-col overflow-hidden"
    >
      {/* Header */}
      <div className="shrink-0 border-b border-black/[0.06] px-5 pt-3 pb-3 dark:border-white/[0.08]">
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-[#5856D6]/14 text-[#5856D6] dark:bg-[#5E5CE6]/22 dark:text-[#A5A4FF]">
              <Puzzle className="h-5 w-5" />
            </span>
            <div>
              <h2 className="text-[16.5px] font-bold text-[#1D1D1F] dark:text-white">
                待分類拼圖拆解台（剩餘 {analyses.length} 筆）
              </h2>
              <p className="text-[11px] text-[#8E8E93]">
                丟入錢包／外賣截圖自動拼合 FPS，或由本機線索查出每筆係咩消費
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="關閉"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#767680]/14 text-[#6E6E73] dark:bg-[#767680]/28 dark:text-[#AEAEB2]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="ios-segmented mt-3 grid grid-cols-2">
          <button
            type="button"
            onClick={() => setTab('puzzle')}
            className={`inline-flex items-center justify-center gap-1.5 py-1.5 text-[12px] font-bold transition ${
              tab === 'puzzle'
                ? 'ios-segmented-item-active'
                : 'text-[#6E6E73] dark:text-[#98989D]'
            }`}
          >
            <Puzzle className="h-3.5 w-3.5" />
            截圖拼圖合併
            {proposals.length > 0 && (
              <span className="rounded-full bg-[#34C759] px-1.5 text-[10px] text-white">
                {proposals.length}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setTab('clues')}
            className={`inline-flex items-center justify-center gap-1.5 py-1.5 text-[12px] font-bold transition ${
              tab === 'clues'
                ? 'ios-segmented-item-active'
                : 'text-[#6E6E73] dark:text-[#98989D]'
            }`}
          >
            <Search className="h-3.5 w-3.5" />
            逐筆查線索（{analyses.length}）
          </button>
        </div>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 space-y-3 overflow-y-auto px-4 py-3.5 safe-bottom">
        {error && (
          <div className="rounded-2xl bg-[#FF3B30]/12 px-3.5 py-2.5 text-[12px] font-medium text-[#FF3B30] dark:bg-[#FF453A]/18 dark:text-[#FF453A]">
            {error}
          </div>
        )}

        {analyses.length === 0 ? (
          <div className="ios-card p-8 text-center">
            <p className="text-[15px] font-bold text-[#34C759] dark:text-[#30D158]">
              帳本內已無任何「待分類」紀錄
            </p>
            <p className="mt-1 text-[12px] text-[#8E8E93]">
              所有銀行月結單與電子錢包消費均已分類清晰。
            </p>
          </div>
        ) : tab === 'puzzle' ? (
          <>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept="image/*,.pdf,.csv,application/pdf,text/csv,text/plain"
              className="hidden"
              onChange={(e) => {
                const fl = e.target.files ? Array.from(e.target.files) : [];
                e.target.value = '';
                if (fl.length > 0) void handleIngestFiles(fl);
              }}
            />

            {/* 拼圖投放區 */}
            <div className="space-y-2">
              <button
                type="button"
                disabled={parsing}
                onClick={() => fileInputRef.current?.click()}
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDragging(true);
                }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setIsDragging(false);
                  if (e.dataTransfer?.files?.length) {
                    void handleIngestFiles(e.dataTransfer.files);
                  }
                }}
                className={`flex w-full flex-col items-center justify-center gap-1.5 rounded-2xl border-2 border-dashed px-4 py-5 text-center transition active:scale-[0.99] ${
                  isDragging
                    ? 'border-[#5856D6] bg-[#5856D6]/10 dark:border-[#A5A4FF]'
                    : 'border-[#5856D6]/35 bg-white dark:border-[#5E5CE6]/45 dark:bg-[#2C2C2E]'
                }`}
              >
                <Upload className="h-6 w-6 text-[#5856D6] dark:text-[#A5A4FF]" />
                <p className="text-[13.5px] font-bold text-[#1D1D1F] dark:text-white">
                  {parsing
                    ? (progressText ?? '正在本機拆解拼圖碎片...')
                    : '丟入多張 AlipayHK／PayMe／Keeta／收據截圖或 CSV／PDF'}
                </p>
                <p className="max-w-[300px] text-[11px] leading-relaxed text-[#8E8E93]">
                  系統會像砌拼圖一樣，按「日期＋精確金額（或 2–3 筆子單加總）」自動配對中銀／滙豐月結單上的 FPS 與待分類項目（圖片不離機；首次讀單需下載繁中字庫後永久離線）
                </p>
              </button>

              <div className="flex items-center justify-between px-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => setShowTextPaste((v) => !v)}
                  className="inline-flex items-center gap-1 font-semibold text-[#5856D6] dark:text-[#A5A4FF]"
                >
                  <ClipboardPaste className="h-3.5 w-3.5" />
                  {showTextPaste ? '收起貼上文字框' : '或直接貼上錢包帳單／SMS／iOS 實況文字'}
                </button>
                {pieces.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setPieces([])}
                    className="inline-flex items-center gap-1 font-semibold text-[#FF3B30] dark:text-[#FF453A]"
                  >
                    <Trash2 className="h-3 w-3" />
                    清空碎片池（{pieces.length}）
                  </button>
                )}
              </div>

              {showTextPaste && (
                <div className="space-y-2 rounded-2xl bg-white p-3 dark:bg-[#2C2C2E]">
                  <textarea
                    rows={4}
                    value={pastedText}
                    onChange={(e) => setPastedText(e.target.value)}
                    placeholder={`直接貼上從 AlipayHK / PayMe / 電郵複製的文字，例如：\n2026-12-15 棋哥燒鵝 HK$94.70\n2026-12-14 譚仔三哥 HK$64.00`}
                    className="w-full rounded-xl bg-[#F2F2F7] p-2.5 text-[11.5px] text-[#1D1D1F] outline-none dark:bg-[#1C1C1E] dark:text-white"
                  />
                  <button
                    type="button"
                    disabled={!pastedText.trim()}
                    onClick={() => void handleIngestPastedText()}
                    className="lf-accent-bg w-full rounded-xl py-2 text-[12px] font-bold disabled:opacity-45"
                  >
                    加入拼圖池並自動配對
                  </button>
                </div>
              )}
            </div>

            {/* 拼圖配對結果面板 */}
            {pieces.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[#5856D6]/10 px-3 py-2 text-[11.5px] dark:bg-[#5E5CE6]/18">
                <span className="inline-flex items-center gap-1 font-semibold text-[#1D1D1F] dark:text-white">
                  <Puzzle className="h-3.5 w-3.5 shrink-0 text-[#5856D6] dark:text-[#A5A4FF]" />
                  <span>
                    已投入 {pieces.length} 塊碎片 · 成功拼出{' '}
                    <strong className="text-[#34C759] dark:text-[#30D158]">
                      {proposals.length} 組待分類交易
                    </strong>
                  </span>
                </span>
                {unmatchedCount > 0 && (
                  <span className="text-[10.5px] text-[#8E8E93]">
                    （另有 {unmatchedCount} 塊碎片未對應到待分類）
                  </span>
                )}
              </div>
            )}

            {proposals.length > 0 ? (
              <div className="space-y-2.5">
                {proposals.map((prop) => (
                  <div
                    key={prop.id}
                    className={`space-y-2 rounded-2xl border p-3 transition ${
                      prop.selected
                        ? 'border-[#34C759]/45 bg-white dark:border-[#30D158]/40 dark:bg-[#2C2C2E]'
                        : 'border-black/[0.06] bg-[#F2F2F7]/70 opacity-70 dark:border-white/[0.08] dark:bg-[#1C1C1E]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <label className="flex cursor-pointer items-center gap-2">
                        <input
                          type="checkbox"
                          checked={prop.selected}
                          onChange={(e) =>
                            setProposals((prev) =>
                              prev.map((p) =>
                                p.id === prop.id ? { ...p, selected: e.target.checked } : p,
                              ),
                            )
                          }
                          className="h-4 w-4 rounded accent-[#34C759]"
                        />
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                            prop.kind === 'combo_split'
                              ? 'bg-[#5856D6]/14 text-[#5856D6] dark:bg-[#5E5CE6]/25 dark:text-[#A5A4FF]'
                              : prop.confidence === 'high'
                                ? 'bg-[#34C759]/14 text-[#248A3D] dark:bg-[#30D158]/22 dark:text-[#30D158]'
                                : 'bg-[#007AFF]/12 text-[#007AFF] dark:bg-[#0A84FF]/22 dark:text-[#64D2FF]'
                          }`}
                        >
                          {prop.kind === 'combo_split'
                            ? `${prop.pieces.length} 筆組合拆帳`
                            : prop.confidence === 'high'
                              ? '精準吻合'
                              : '金額吻合'}
                        </span>
                        <span className="text-[10.5px] text-[#8E8E93]">{prop.matchReason}</span>
                      </label>
                      <span className="shrink-0 text-[13px] font-bold tabular-nums text-[#1D1D1F] dark:text-white">
                        -{displayHkd(prop.targetEntry.amountCents, hideAmounts)}
                      </span>
                    </div>

                    {prop.ambiguousCollision && (
                      <div className="flex items-center gap-1.5 rounded-lg bg-[#FF9500]/12 px-2.5 py-1 text-[10.5px] font-semibold text-[#C93400] dark:bg-[#FF9F0A]/18 dark:text-[#FF9F0A]">
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                        <span>同日有多筆相同金額待分類，請核對時間後再勾選確認</span>
                      </div>
                    )}

                    {/* 左塊（原月結單待分類） -> 右塊（截圖真實商戶） */}
                    <div className="rounded-xl bg-[#F2F2F7]/90 px-2.5 py-1.5 text-[11px] text-[#6E6E73] dark:bg-[#1C1C1E] dark:text-[#AEAEB2]">
                      原銀行紀錄：{formatHkDateTime(prop.targetEntry.occurredAt).slice(0, 16)} ·{' '}
                      <strong className="text-[#1D1D1F] dark:text-white">
                        {prop.targetEntry.merchantName}
                      </strong>{' '}
                      （待分類）
                    </div>

                    <div className="space-y-1.5 pl-1">
                      {prop.pieces.map((piece) => (
                        <div
                          key={piece.id}
                          className="flex flex-wrap items-center gap-1.5 rounded-xl border border-[#34C759]/25 bg-[#34C759]/6 px-2.5 py-1.5 dark:border-[#30D158]/25 dark:bg-[#30D158]/10"
                        >
                          <ArrowRight className="h-3.5 w-3.5 shrink-0 text-[#248A3D] dark:text-[#30D158]" />
                          <input
                            type="text"
                            value={piece.merchantName}
                            onChange={(e) => {
                              const val = e.target.value;
                              setPieces((prev) =>
                                prev.map((p) =>
                                  p.id === piece.id ? { ...p, merchantName: val } : p,
                                ),
                              );
                            }}
                            className="min-w-[110px] flex-1 rounded-lg bg-white px-2 py-0.5 text-[12px] font-bold text-[#1D1D1F] outline-none dark:bg-[#1C1C1E] dark:text-white"
                          />
                          {prop.pieces.length > 1 && (
                            <span className="text-[11px] font-semibold tabular-nums text-[#6E6E73] dark:text-[#AEAEB2]">
                              {displayHkd(piece.amountCents, hideAmounts)}
                            </span>
                          )}
                          <select
                            value={piece.suggestedCategoryId ?? defaultCatId}
                            onChange={(e) => {
                              const nextCatId = e.target.value;
                              setPieces((prev) =>
                                prev.map((p) =>
                                  p.id === piece.id
                                    ? { ...p, suggestedCategoryId: nextCatId }
                                    : p,
                                ),
                              );
                            }}
                            className="rounded-lg bg-white px-2 py-0.5 text-[11px] font-semibold text-[#1D1D1F] dark:bg-[#1C1C1E] dark:text-white"
                          >
                            {visibleExpenseAccounts.map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.name}
                              </option>
                            ))}
                          </select>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            ) : pieces.length === 0 ? (
              <div className="rounded-2xl bg-[#F2F2F7]/80 p-3.5 text-[11.5px] leading-relaxed text-[#6E6E73] dark:bg-[#2C2C2E]/70 dark:text-[#AEAEB2]">
                <p className="font-bold text-[#1D1D1F] dark:text-white">
                  點樣最快清走中銀／信用卡月結單上的「FPS／待分類」？
                </p>
                <ol className="mt-1.5 list-decimal space-y-1 pl-4">
                  <li>打開 <strong>AlipayHK「我的 → 賬單」</strong> 或 <strong>PayMe／Keeta</strong> 訂單列表，直接截圖（一頁有多筆都得，可一次截幾張）。</li>
                  <li>點上方虛線框一次過揀晒幾張截圖。</li>
                  <li>系統會自動將同日同金額（甚至 2 筆加埋同額）的 <code>FPS</code> 拼回真實商戶與分類，<strong>完全唔會重複扣減你現時銀行餘額</strong>！</li>
                </ol>
              </div>
            ) : null}
          </>
        ) : (
          /* Tab 2：逐筆查線索 */
          <div className="space-y-2.5">
            {highConfidenceClues.length > 0 && (
              <button
                type="button"
                disabled={applying}
                onClick={() => void handleBatchApplyHighConfidenceClues()}
                className="flex w-full items-center justify-center gap-1.5 rounded-2xl bg-[#34C759] py-2.5 text-[12.5px] font-bold text-white shadow-xs transition active:scale-[0.99] disabled:opacity-50 dark:bg-[#30D158] dark:text-[#1D1D1F]"
              >
                <Sparkles className="h-4 w-4" />
                一鍵套用全部 {highConfidenceClues.length} 筆高信心歷史線索
              </button>
            )}

            {analyses.map((item) => (
              <div
                key={item.entry.id}
                className="ios-card space-y-2 p-3"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate text-[13.5px] font-bold text-[#1D1D1F] dark:text-white">
                        {item.entry.merchantName}
                      </span>
                      {item.sameMerchantEntryIds.length > 1 && (
                        <span className="rounded-full bg-[#5856D6]/14 px-2 py-0.5 text-[10px] font-bold text-[#5856D6] dark:bg-[#5E5CE6]/22 dark:text-[#A5A4FF]">
                          同名共 {item.sameMerchantEntryIds.length} 筆（可一次過歸類）
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 text-[11px] text-[#8E8E93]">
                      {formatHkDateTime(item.entry.occurredAt)} · {item.paymentAccountName}
                    </p>
                  </div>
                  <span className="shrink-0 text-[14px] font-bold tabular-nums text-[#1D1D1F] dark:text-white">
                    -{displayHkd(item.entry.amountCents, hideAmounts)}
                  </span>
                </div>

                {/* 線索標籤與解釋 */}
                {item.clues.map((clue, idx) => (
                  <div
                    key={idx}
                    className={`rounded-xl px-2.5 py-1.5 text-[11px] ${
                      clue.confidence === 'high'
                        ? 'bg-[#34C759]/10 text-[#248A3D] dark:bg-[#30D158]/16 dark:text-[#30D158]'
                        : 'bg-[#007AFF]/8 text-[#007AFF] dark:bg-[#0A84FF]/16 dark:text-[#64D2FF]'
                    }`}
                  >
                    <span className="inline-flex items-center gap-1 font-bold">
                      <Search className="h-3 w-3 shrink-0" />
                      {maskAmountsInText(clue.badge, hideAmounts)}：
                    </span>
                    <span>{maskAmountsInText(clue.detail, hideAmounts)}</span>
                  </div>
                ))}

                {/* 去邊度查指引 */}
                <div className="flex items-start gap-1.5 rounded-xl bg-[#F2F2F7]/85 px-2.5 py-1.5 text-[10.5px] text-[#6E6E73] dark:bg-[#1C1C1E] dark:text-[#AEAEB2]">
                  <HelpCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#8E8E93]" />
                  <span>{maskAmountsInText(item.lookupGuide, hideAmounts)}</span>
                </div>

                {/* 一鍵建議按鈕 */}
                {item.topSuggestion && (
                  <button
                    type="button"
                    disabled={applying}
                    onClick={() =>
                      void handleQuickResolveClue(
                        item.sameMerchantEntryIds,
                        item.topSuggestion!.categoryId,
                        item.topSuggestion!.merchantName,
                      )
                    }
                    className="lf-accent-soft flex w-full items-center justify-center gap-1 rounded-xl py-1.5 text-[11.5px] font-bold transition active:scale-[0.99]"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    套用建議：
                    {item.topSuggestion.merchantName
                      ? `改名為「${item.topSuggestion.merchantName}」並`
                      : ''}
                    歸入「{item.topSuggestion.categoryName}」
                    {item.sameMerchantEntryIds.length > 1
                      ? `（一次清 ${item.sameMerchantEntryIds.length} 筆）`
                      : ''}
                  </button>
                )}

                {/* 快捷分類膠囊列 */}
                <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto pt-0.5">
                  {visibleExpenseAccounts.map((cat) => (
                    <button
                      key={cat.id}
                      type="button"
                      disabled={applying}
                      onClick={() =>
                        void handleQuickResolveClue(item.sameMerchantEntryIds, cat.id)
                      }
                      className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#F2F2F7] px-2.5 py-1 text-[11px] font-semibold text-[#1D1D1F] transition active:scale-95 dark:bg-[#2C2C2E] dark:text-white"
                    >
                      <EntityIcon icon={cat.icon} size={12} className="lf-accent-text" />
                      <span>{cat.name}</span>
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Footer CTA for Puzzle Tab */}
      {tab === 'puzzle' && proposals.length > 0 && (
        <div className="shrink-0 border-t border-black/[0.06] bg-white/95 px-4 py-3 safe-bottom dark:border-white/[0.08] dark:bg-[#1C1C1E]/95">
          <button
            type="button"
            disabled={applying || selectedProposals.length === 0}
            onClick={() => void handleCommitSelectedProposals()}
            className="flex h-11 w-full items-center justify-center gap-1.5 rounded-2xl bg-[#34C759] text-[14px] font-bold text-white shadow-xs transition active:scale-[0.98] disabled:opacity-45 dark:bg-[#30D158] dark:text-[#1D1D1F]"
          >
            <Check className="h-4.5 w-4.5" />
            {applying
              ? '正在拼合還原...'
              : `一鍵拼合已選 ${selectedProposals.length} 筆（保持現時餘額不變）`}
          </button>
        </div>
      )}
    </ModalSheet>
  );
}
