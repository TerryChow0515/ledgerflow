import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeftRight,
  Check,
  Eye,
  FileText,
  Lock,
  ShieldCheck,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import {
  formatHkd,
  getHkDateKey,
  normalizeMerchantName,
  type AccountDto,
} from '@ledgerflow/shared';
import { api } from '../lib/api';
import { parseBankStatementWithByokAi, readByokAiSettingsSync } from '../lib/byok-ai';
import { loadVault } from '../lib/local-engine/vault-store';
import { triggerHaptic } from '../lib/native';
import { redactStatementLinesForAi } from '../lib/pii-redact';
import {
  detectGenericFpsTransfer,
  extractTextLinesFromPdfFile,
  matchAccountForBankHint,
  matchWalletAccountForFps,
  parseHkBankStatementLines,
  PdfPasswordRequiredError,
  type ParsedStatementRow,
} from '../lib/pdf-statement';
import { ModalSheet } from './ModalSheet';

interface PdfImportModalProps {
  open: boolean;
  onClose: () => void;
  onSuccess: () => void;
  assetAccounts: AccountDto[];
  liabilityAccounts: AccountDto[];
  expenseAccounts: AccountDto[];
  revenueAccounts: AccountDto[];
}

export function PdfImportModal({
  open,
  onClose,
  onSuccess,
  assetAccounts,
  liabilityAccounts,
  expenseAccounts,
  revenueAccounts: _revenueAccounts,
}: PdfImportModalProps) {
  const paymentAccounts = useMemo(
    () => [...liabilityAccounts, ...assetAccounts],
    [assetAccounts, liabilityAccounts],
  );
  const visibleExpenseAccounts = useMemo(
    () => expenseAccounts.filter((a) => a.name !== '待分類'),
    [expenseAccounts],
  );

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [needsPassword, setNeedsPassword] = useState(false);
  const [pdfPassword, setPdfPassword] = useState('');
  const [parsing, setParsing] = useState(false);
  const [aiParsing, setAiParsing] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [pageCount, setPageCount] = useState(0);
  const [truncated, setTruncated] = useState(false);
  const [bankHint, setBankHint] = useState<string | null>(null);
  const [rawLines, setRawLines] = useState<string[]>([]);
  const [targetAccountId, setTargetAccountId] = useState<string>('');
  const [rows, setRows] = useState<ParsedStatementRow[]>([]);
  const initialRowsRef = useRef<Map<string, ParsedStatementRow>>(new Map());
  const [rowFilter, setRowFilter] = useState<'all' | 'uncat' | 'fps'>('all');
  const [fpsTargetWalletId, setFpsTargetWalletId] = useState<string>('');
  const [bulkCategoryId, setBulkCategoryId] = useState<string>('');
  const [showRedactionPreview, setShowRedactionPreview] = useState(false);
  const hasByokAi = Boolean(readByokAiSettingsSync());

  const redactionPreview = useMemo(
    () => (showRedactionPreview && rawLines.length > 0 ? redactStatementLinesForAi(rawLines) : null),
    [showRedactionPreview, rawLines],
  );

  const transferCandidates = useMemo(
    () => paymentAccounts.filter((a) => a.id !== targetAccountId),
    [paymentAccounts, targetAccountId],
  );
  const uncatAccountId = useMemo(
    () => expenseAccounts.find((a) => a.name === '待分類')?.id ?? null,
    [expenseAccounts],
  );

  useEffect(() => {
    if (!open) return;
    setSelectedFile(null);
    setNeedsPassword(false);
    setPdfPassword('');
    setPageCount(0);
    setTruncated(false);
    setBankHint(null);
    setRawLines([]);
    setShowRedactionPreview(false);
    setRows([]);
    setRowFilter('all');
    setError(null);
    const defaultTarget = paymentAccounts[0]?.id ?? '';
    setTargetAccountId(defaultTarget);
    setFpsTargetWalletId(matchWalletAccountForFps(assetAccounts, defaultTarget));
    setBulkCategoryId(visibleExpenseAccounts[0]?.id ?? expenseAccounts[0]?.id ?? '');
  }, [open, paymentAccounts, assetAccounts, visibleExpenseAccounts, expenseAccounts]);

  useEffect(() => {
    if (!targetAccountId) return;
    setFpsTargetWalletId((prev) => {
      if (prev && prev !== targetAccountId && paymentAccounts.some((a) => a.id === prev)) {
        return prev;
      }
      return (
        matchWalletAccountForFps(assetAccounts, targetAccountId) ||
        paymentAccounts.find((a) => a.id !== targetAccountId)?.id ||
        ''
      );
    });
  }, [targetAccountId, assetAccounts, paymentAccounts]);

  async function decodeAndParse(file: File, password?: string) {
    setError(null);
    setParsing(true);
    try {
      const extracted = await extractTextLinesFromPdfFile(file, password);
      setNeedsPassword(false);
      setPdfPassword('');
      setPageCount(extracted.pageCount);
      setTruncated(extracted.truncated);
      setBankHint(extracted.detectedBankHint);
      setRawLines(extracted.lines);

      const vault = await loadVault();
      const suggestedAccId = matchAccountForBankHint(
        extracted.detectedBankHint,
        paymentAccounts,
        vault.learningMemory,
      );
      if (suggestedAccId) setTargetAccountId(suggestedAccId);

      const parsed = parseHkBankStatementLines(extracted.lines, {
        existingEntries: vault.entries,
        merchantRules: vault.merchantRules,
        expenseAccounts: vault.accounts,
        learningMemory: vault.learningMemory,
      });

      initialRowsRef.current = new Map(parsed.map((r) => [r.id, { ...r }]));
      setRows(parsed);
      setRowFilter('all');
      if (parsed.length === 0) {
        if (extracted.lines.length === 0) {
          setError('此 PDF 似乎為純掃描圖片（沒有可選取文字層），建議直接拍攝單張收據或改匯出銀行 CSV。');
        } else {
          setError(
            hasByokAi
              ? '本機規則未能自動識別交易明細，請點下方「使用個人 AI 精準解析」再試！'
              : '本機規則未能自動識別此月結單版面；可先於「設定 → 個人 AI 金鑰」填入免費 OpenRouter Key 以啟用 AI 智能解析。',
          );
        }
      } else {
        triggerHaptic('success');
      }
    } catch (err) {
      if (err instanceof PdfPasswordRequiredError) {
        setNeedsPassword(true);
        setError(err.message);
      } else {
        setError(err instanceof Error ? err.message : '無法解析此 PDF 月結單');
      }
    } finally {
      setParsing(false);
    }
  }

  async function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.pdf') && file.type !== 'application/pdf') {
      setError('請選擇 .pdf 格式的銀行或信用卡月結單');
      return;
    }
    setSelectedFile(file);
    await decodeAndParse(file);
  }

  async function handleUnlockSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedFile) return;
    if (!pdfPassword.trim()) {
      setError('請輸入 PDF 月結單密碼');
      return;
    }
    await decodeAndParse(selectedFile, pdfPassword.trim());
  }

  async function handleByokAiParse() {
    if (rawLines.length === 0 || aiParsing) return;
    setError(null);
    setShowRedactionPreview(false);
    setAiParsing(true);
    try {
      const vault = await loadVault();
      const aiRows = await parseBankStatementWithByokAi(rawLines, {
        learningMemory: vault.learningMemory,
      });
      const catById = new Map(vault.accounts.map((a) => [a.id, a]));
      const fallbackCat = visibleExpenseAccounts[0] ?? expenseAccounts[0] ?? null;

      const existingSet = new Set(
        vault.entries.map(
          (e) =>
            `${getHkDateKey(e.occurredAt)}|${e.amountCents}|${normalizeMerchantName(e.merchantName)}`,
        ),
      );
      const existingDateAmountSet = new Set(
        vault.entries
          .filter((e) => e.txKind === 'expense')
          .map((e) => `${getHkDateKey(e.occurredAt)}|${e.amountCents}`),
      );
      const paymentNoticeRe =
        /payment\s*[-–]?\s*thank\s+you|autopay\s+payment|pps\s+payment|fps\s+payment\s+received|繳付卡數|自動轉帳還款|多謝付款|繳款多謝|信用卡還款/i;

      const mapped: ParsedStatementRow[] = aiRows.map((r, idx) => {
        const expId =
          r.txKind === 'expense' || r.txKind === 'refund'
            ? (r.suggestedExpenseAccountId ?? fallbackCat?.id ?? null)
            : null;
        const fp = `${r.date}|${r.amountCents}|${normalizeMerchantName(r.merchantName)}`;
        const isDuplicate =
          existingSet.has(fp) ||
          (r.txKind === 'expense' && existingDateAmountSet.has(`${r.date}|${r.amountCents}`));
        const isPaymentNotice = paymentNoticeRe.test(r.merchantName);
        return {
          id: `ai_pdf_${idx}_${r.date}_${r.amountCents}`,
          dateKey: r.date,
          occurredAt: `${r.date}T12:00:00+08:00`,
          merchantName: r.merchantName,
          amountCents: r.amountCents,
          txKind: r.txKind,
          expenseAccountId: expId,
          expenseAccountName: expId ? (catById.get(expId)?.name ?? null) : null,
          counterAccountId: null,
          isDuplicate,
          isPaymentNotice,
          isGenericFpsTransfer: !isPaymentNotice && detectGenericFpsTransfer(r.merchantName),
          selected: !isDuplicate && !isPaymentNotice,
          rawLine: r.note ?? r.merchantName,
        };
      });

      initialRowsRef.current = new Map(mapped.map((r) => [r.id, { ...r }]));
      setRows(mapped);
      setRowFilter('all');
      if (mapped.length === 0) {
        setError('AI 未能從此 PDF 文字中辨識到有效交易紀錄');
      } else {
        triggerHaptic('success');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'AI 月結單解析失敗');
    } finally {
      setAiParsing(false);
    }
  }

  const selectedRows = useMemo(() => rows.filter((r) => r.selected), [rows]);
  const selectedTransferCount = useMemo(
    () => selectedRows.filter((r) => r.txKind === 'transfer').length,
    [selectedRows],
  );
  const selectedTotalExpenseCents = useMemo(
    () =>
      selectedRows.reduce(
        (sum, r) =>
          r.txKind === 'expense'
            ? sum + r.amountCents
            : r.txKind === 'refund'
              ? sum - r.amountCents
              : sum,
        0,
      ),
    [selectedRows],
  );

  const fpsRowsCount = useMemo(
    () => rows.filter((r) => r.isGenericFpsTransfer).length,
    [rows],
  );
  const uncatRowsCount = useMemo(
    () =>
      rows.filter(
        (r) =>
          (r.txKind === 'expense' || r.txKind === 'refund') &&
          (!r.expenseAccountId || r.expenseAccountId === uncatAccountId),
      ).length,
    [rows, uncatAccountId],
  );
  const filteredRows = useMemo(() => {
    if (rowFilter === 'fps') return rows.filter((r) => r.isGenericFpsTransfer);
    if (rowFilter === 'uncat') {
      return rows.filter(
        (r) =>
          (r.txKind === 'expense' || r.txKind === 'refund') &&
          (!r.expenseAccountId || r.expenseAccountId === uncatAccountId),
      );
    }
    return rows;
  }, [rows, rowFilter, uncatAccountId]);

  function handleConvertAllFpsToTransfer() {
    if (!fpsTargetWalletId || fpsTargetWalletId === targetAccountId) {
      setError('請先選擇與匯入帳戶不同的目標錢包／帳戶');
      return;
    }
    setError(null);
    setRows((prev) =>
      prev.map((r) =>
        r.isGenericFpsTransfer
          ? {
              ...r,
              txKind: 'transfer',
              counterAccountId: fpsTargetWalletId,
              selected: !r.isDuplicate,
            }
          : r,
      ),
    );
    triggerHaptic('success');
  }

  function handleSkipAllFps() {
    setError(null);
    setRows((prev) =>
      prev.map((r) => (r.isGenericFpsTransfer ? { ...r, selected: false } : r)),
    );
    triggerHaptic('light');
  }

  function handleBulkAssignUncat() {
    if (!bulkCategoryId) return;
    const catName = expenseAccounts.find((a) => a.id === bulkCategoryId)?.name ?? null;
    setError(null);
    setRows((prev) =>
      prev.map((r) => {
        const isExpenseLike = r.txKind === 'expense' || r.txKind === 'refund';
        const isUncat = !r.expenseAccountId || r.expenseAccountId === uncatAccountId;
        const shouldApply =
          rowFilter === 'fps' ? isExpenseLike && r.isGenericFpsTransfer : isExpenseLike && isUncat;
        if (!shouldApply) return r;
        return {
          ...r,
          expenseAccountId: bulkCategoryId,
          expenseAccountName: catName,
        };
      }),
    );
    triggerHaptic('success');
  }

  async function handleCommitImport() {
    if (selectedRows.length === 0 || committing) return;
    if (!targetAccountId) {
      setError('請先選擇要匯入的銀行或信用卡帳戶');
      return;
    }
    const invalidTransfer = selectedRows.find(
      (r) =>
        r.txKind === 'transfer' &&
        (!r.counterAccountId || r.counterAccountId === targetAccountId),
    );
    if (invalidTransfer) {
      setError(`轉帳項目「${invalidTransfer.merchantName}」必須指定不同的目標帳戶`);
      return;
    }
    setError(null);
    setCommitting(true);
    try {
      const defaultExp = visibleExpenseAccounts[0]?.id ?? expenseAccounts[0]?.id ?? null;

      await api.commitCsvImport({
        accountId: targetAccountId,
        rows: selectedRows.map((r) => ({
          occurredAt: r.occurredAt,
          merchantName: r.merchantName.trim() || '月結單消費',
          txKind: r.txKind,
          amountCents: r.amountCents,
          expenseAccountId:
            r.txKind === 'expense' || r.txKind === 'refund'
              ? (r.expenseAccountId ?? defaultExp)
              : null,
          counterAccountId: r.txKind === 'transfer' ? (r.counterAccountId ?? null) : null,
          excludeFromBudget: false,
          note: `PDF 月結單匯入${bankHint ? `（${bankHint}）` : ''}`,
        })),
      });
      for (const r of selectedRows) {
        const orig = initialRowsRef.current.get(r.id);
        const rawMerchant = orig?.merchantName ?? r.merchantName;
        const finalMerchant = r.merchantName.trim() || '月結單消費';
        const finalExpId =
          r.txKind === 'expense' || r.txKind === 'refund'
            ? (r.expenseAccountId ?? defaultExp)
            : null;
        const wasCorrected = Boolean(
          orig &&
            (orig.merchantName !== finalMerchant ||
              orig.expenseAccountId !== finalExpId ||
              orig.txKind !== r.txKind ||
              (orig.counterAccountId ?? null) !== (r.counterAccountId ?? null)),
        );
        try {
          await api.recordLearningFeedback({
            rawMerchantName: rawMerchant,
            correctedMerchantName: finalMerchant !== rawMerchant ? finalMerchant : null,
            txKind: r.txKind,
            accountId: targetAccountId,
            counterAccountId: r.txKind === 'transfer' ? (r.counterAccountId ?? null) : null,
            expenseAccountId: finalExpId,
            bankHint: bankHint ?? null,
            wasCorrected,
            source: 'pdf_import',
          });
        } catch {
          // ignore non-fatal learning error
        }
      }

      triggerHaptic('success');
      onSuccess();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '批次匯入交易失敗');
    } finally {
      setCommitting(false);
    }
  }

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      ariaLabel="匯入 PDF 銀行月結單"
      panelClassName="max-h-[90dvh] overflow-y-auto p-5 pt-2.5 sm:pt-5 safe-bottom"
    >
      <div className="space-y-4">
        {/* Header */}
        <div className="flex items-start justify-between gap-2">
          <div>
            <h2 className="text-[19px] font-bold tracking-tight text-[#1D1D1F] dark:text-white">
              匯入整份 PDF 月結單
            </h2>
            <p className="mt-0.5 flex items-center gap-1 text-[11px] text-[#34C759] dark:text-[#30D158]">
              <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
              100% 本機瀏覽器解碼 · 月結單檔案永不離開你的裝置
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

        {truncated && (
          <div className="flex items-start gap-2 rounded-xl bg-[#FF9500]/14 px-3 py-2 text-[11px] font-medium text-[#C93400] dark:bg-[#FF9F0A]/18 dark:text-[#FF9F0A]">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>
              此月結單共有 {pageCount} 頁，為維持流暢效能僅解析前 40 頁；如有需要請拆檔匯入其餘頁面。
            </span>
          </div>
        )}

        <input
          ref={fileInputRef}
          type="file"
          accept=".pdf,application/pdf"
          className="hidden"
          onChange={(e) => void handleFileChange(e)}
        />

        {/* Upload Dropzone */}
        {!selectedFile || (rows.length === 0 && !needsPassword) ? (
          <div className="space-y-3">
            <button
              type="button"
              disabled={parsing}
              onClick={() => fileInputRef.current?.click()}
              className="flex w-full flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-black/[0.12] bg-white px-4 py-7 text-center transition active:scale-[0.99] dark:border-white/[0.16] dark:bg-[#2C2C2E]"
            >
              <span className="lf-accent-soft flex h-12 w-12 items-center justify-center rounded-2xl">
                {parsing ? (
                  <FileText className="h-6 w-6 animate-pulse" />
                ) : (
                  <Upload className="h-6 w-6" />
                )}
              </span>
              <p className="text-[14px] font-bold text-[#1D1D1F] dark:text-white">
                {parsing ? '正在本機解碼 PDF 月結單...' : '點擊選擇香港銀行／信用卡 PDF 月結單'}
              </p>
              <p className="max-w-[280px] text-[11px] leading-relaxed text-[#8E8E93]">
                支援 HSBC、恒生、中銀、Mox、Citi、渣打、DBS 等電子結單（含密碼保護 PDF 及自動去重）
              </p>
            </button>

            {rawLines.length > 0 && hasByokAi && !showRedactionPreview && (
              <button
                type="button"
                disabled={aiParsing}
                onClick={() => setShowRedactionPreview(true)}
                title="送出至個人 AI 前會於本機自動遮蔽姓名、戶口／卡號、身份證、電話與地址"
                className="lf-accent-bg flex w-full items-center justify-center gap-1.5 rounded-[14px] py-3 text-[13px] font-semibold"
              >
                <Eye className="h-4 w-4" />
                {aiParsing
                  ? '正在本機去敏並以 AI 精準解析...'
                  : `預覽去敏文字並以 AI 精準解析（${rawLines.length} 行）`}
              </button>
            )}
          </div>
        ) : null}

        {/* Password Unlock Form */}
        {needsPassword && selectedFile && (
          <form
            onSubmit={(e) => void handleUnlockSubmit(e)}
            className="space-y-3 rounded-2xl bg-[#F2F2F7]/85 p-4 dark:bg-[#2C2C2E]"
          >
            <div className="flex items-center gap-2 text-[13px] font-semibold text-[#1D1D1F] dark:text-white">
              <Lock className="h-4 w-4 text-[#FF9500]" />
              <span className="truncate">{selectedFile.name}</span>
            </div>
            <input
              type="password"
              value={pdfPassword}
              onChange={(e) => setPdfPassword(e.target.value)}
              placeholder="輸入此月結單的 PDF 密碼（僅於本機解鎖，不會儲存）"
              autoFocus
              className="w-full rounded-xl border border-black/[0.1] bg-white px-3 py-2.5 text-[14px] text-[#1D1D1F] outline-none dark:border-white/[0.12] dark:bg-[#1C1C1E] dark:text-white"
            />
            <div className="flex gap-2">
              <button
                type="submit"
                disabled={parsing}
                className="lf-accent-bg flex-1 rounded-xl py-2.5 text-[13px] font-semibold disabled:opacity-50"
              >
                {parsing ? '解鎖解析中...' : '本機解鎖並讀取明細'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setSelectedFile(null);
                  setNeedsPassword(false);
                  setError(null);
                }}
                className="rounded-xl bg-[#767680]/14 px-3.5 py-2.5 text-[12px] font-semibold text-[#6E6E73] dark:text-[#AEAEB2]"
              >
                重選
              </button>
            </div>
          </form>
        )}

        {error && (
          <div className="flex items-start gap-2 rounded-2xl bg-[#FF3B30]/12 px-3.5 py-2.5 text-[12px] font-medium text-[#FF3B30] dark:bg-[#FF453A]/18 dark:text-[#FF453A]">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {/* Pre-Send Local PII Redaction Preview Drawer */}
        {showRedactionPreview && redactionPreview && (
          <div className="space-y-2.5 rounded-2xl border border-[#34C759]/30 bg-[#34C759]/8 p-3.5 dark:border-[#30D158]/30 dark:bg-[#30D158]/10">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="flex items-center gap-1.5 text-[12px] font-bold text-[#1D1D1F] dark:text-white">
                  <ShieldCheck className="h-4 w-4 shrink-0 text-[#34C759] dark:text-[#30D158]" />
                  送出 AI 前去敏預覽（以下為實際會傳送之全部文字）
                </p>
                <p className="mt-0.5 text-[11px] text-[#248A3D] dark:text-[#30D158]">
                  本機已移除 {redactionPreview.droppedHeaderLines} 行個資頁首 · 遮蔽{' '}
                  {redactionPreview.redactedTokens} 處卡號／戶口／電話（共{' '}
                  {redactionPreview.sanitizedLines.length} 行）
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowRedactionPreview(false)}
                aria-label="關閉去敏預覽"
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-black/[0.06] text-[#6E6E73] dark:bg-white/[0.1] dark:text-[#AEAEB2]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            <pre className="max-h-44 overflow-auto whitespace-pre-wrap break-all rounded-xl border border-black/[0.08] bg-white p-2.5 font-mono text-[10px] leading-relaxed text-[#1D1D1F] dark:border-white/[0.1] dark:bg-[#1C1C1E] dark:text-[#EBEBF5]">
              {redactionPreview.sanitizedLines.length > 0
                ? redactionPreview.sanitizedLines.slice(0, 320).join('\n')
                : '（無可送出文字）'}
            </pre>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setShowRedactionPreview(false)}
                className="rounded-xl bg-white py-2 text-[12px] font-semibold text-[#6E6E73] transition active:scale-[0.98] dark:bg-[#1C1C1E] dark:text-[#AEAEB2]"
              >
                取消（維持純本機）
              </button>
              <button
                type="button"
                disabled={aiParsing || redactionPreview.sanitizedLines.length === 0}
                onClick={() => void handleByokAiParse()}
                className="lf-accent-bg flex items-center justify-center gap-1 rounded-xl py-2 text-[12px] font-bold transition active:scale-[0.98] disabled:opacity-50"
              >
                <Sparkles className="h-3.5 w-3.5" />
                {aiParsing ? 'AI 解析中...' : '確認送出至個人 AI'}
              </button>
            </div>
          </div>
        )}

        {/* Parsed Transactions Review & Batch Commit */}
        {rows.length > 0 && (
          <div className="space-y-3">
            {/* Meta & Account Selector */}
            <div className="space-y-2 rounded-2xl bg-[#F2F2F7]/85 p-3 dark:bg-[#2C2C2E]">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <span className="font-semibold text-[#1D1D1F] dark:text-white">
                  📄 {selectedFile?.name}（{pageCount} 頁 · 偵測 {rows.length} 筆）
                </span>
                <div className="flex items-center gap-1.5">
                  {bankHint && (
                    <span className="lf-accent-soft rounded-full px-2 py-0.5 text-[10px] font-bold">
                      {bankHint}
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="rounded-full bg-white px-2.5 py-0.5 text-[10px] font-semibold text-[#6E6E73] dark:bg-[#1C1C1E] dark:text-[#AEAEB2]"
                  >
                    換一份
                  </button>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <span className="shrink-0 text-[11px] font-medium text-[#6E6E73] dark:text-[#98989D]">
                  匯入至帳戶：
                </span>
                <select
                  value={targetAccountId}
                  onChange={(e) => setTargetAccountId(e.target.value)}
                  className="min-w-0 flex-1 rounded-xl bg-white px-2.5 py-1.5 text-[12px] font-semibold text-[#1D1D1F] dark:bg-[#1C1C1E] dark:text-white"
                >
                  {paymentAccounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {acc.icon} {acc.name}（{acc.kind === 'liability' ? '信用卡' : '資產'}）
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Contextual FPS / AlipayHK Auto-Debit Helper (only when generic FPS rows exist) */}
            {fpsRowsCount > 0 && (
              <div className="space-y-2 rounded-2xl border border-[#FF9500]/25 bg-[#FF9500]/10 p-3 dark:border-[#FF9F0A]/25 dark:bg-[#FF9F0A]/12">
                <div className="flex items-start gap-2">
                  <ArrowLeftRight className="mt-0.5 h-4 w-4 shrink-0 text-[#C93400] dark:text-[#FF9F0A]" />
                  <div className="min-w-0 flex-1">
                    <p className="text-[12px] font-bold text-[#1D1D1F] dark:text-white">
                      偵測到 {fpsRowsCount} 筆 FPS／電子錢包自動轉帳
                    </p>
                    <p className="mt-0.5 text-[11px] leading-relaxed text-[#6E6E73] dark:text-[#AEAEB2]">
                      銀行月結單不會顯示 AlipayHK 內的實際商戶，因此會歸入「待分類」。建議一鍵轉為內部轉帳（避免重複計支出）或略過：
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {transferCandidates.length > 0 ? (
                    <>
                      <select
                        value={fpsTargetWalletId}
                        onChange={(e) => setFpsTargetWalletId(e.target.value)}
                        aria-label="FPS 轉帳目標帳戶"
                        className="min-w-0 max-w-[140px] rounded-xl bg-white px-2 py-1 text-[11px] font-semibold text-[#1D1D1F] dark:bg-[#1C1C1E] dark:text-white"
                      >
                        {transferCandidates.map((acc) => (
                          <option key={acc.id} value={acc.id}>
                            → {acc.icon} {acc.name}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={handleConvertAllFpsToTransfer}
                        className="rounded-xl bg-[#007AFF] px-2.5 py-1 text-[11px] font-bold text-white transition active:scale-[0.98]"
                      >
                        全部 FPS 轉內部轉帳
                      </button>
                    </>
                  ) : (
                    <span className="text-[11px] text-[#6E6E73] dark:text-[#AEAEB2]">
                      （於帳本新增「AlipayHK」帳戶後即可轉為內部轉帳）
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={handleSkipAllFps}
                    className="rounded-xl bg-white px-2.5 py-1 text-[11px] font-semibold text-[#6E6E73] transition active:scale-[0.98] dark:bg-[#1C1C1E] dark:text-[#AEAEB2]"
                  >
                    略過全部 FPS
                  </button>
                </div>
              </div>
            )}

            {/* Contextual 1-tap Batch Categorize Bar (only when uncategorized rows exist) */}
            {uncatRowsCount > 0 && visibleExpenseAccounts.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-[#F2F2F7]/85 px-3 py-2 dark:bg-[#2C2C2E]">
                <span className="text-[11px] font-semibold text-[#6E6E73] dark:text-[#AEAEB2]">
                  {rowFilter === 'fps'
                    ? `批量分類 FPS 支出：`
                    : `尚有 ${uncatRowsCount} 筆待分類：`}
                </span>
                <div className="flex items-center gap-1.5">
                  <select
                    value={bulkCategoryId}
                    onChange={(e) => setBulkCategoryId(e.target.value)}
                    aria-label="批量指定支出分類"
                    className="rounded-xl bg-white px-2 py-1 text-[11px] font-semibold text-[#1D1D1F] dark:bg-[#1C1C1E] dark:text-white"
                  >
                    {visibleExpenseAccounts.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.icon} {c.name}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={handleBulkAssignUncat}
                    className="lf-accent-soft rounded-xl px-2.5 py-1 text-[11px] font-bold transition active:scale-[0.98]"
                  >
                    一鍵套用
                  </button>
                </div>
              </div>
            )}

            {/* Bulk Controls & Contextual Filter Pills */}
            <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() =>
                    setRows((prev) =>
                      prev.map((r) => ({
                        ...r,
                        selected: selectedRows.length < prev.length,
                      })),
                    )
                  }
                  className="lf-accent-text text-[12px] font-semibold"
                >
                  {selectedRows.length === rows.length ? '取消全選' : '全選全部'}
                </button>
                {(fpsRowsCount > 0 || uncatRowsCount > 0) && (
                  <div className="flex items-center gap-1 rounded-full bg-[#F2F2F7] p-0.5 dark:bg-[#2C2C2E]">
                    <button
                      type="button"
                      onClick={() => setRowFilter('all')}
                      className={`rounded-full px-2 py-0.5 text-[10px] font-bold transition ${
                        rowFilter === 'all'
                          ? 'bg-white text-[#1D1D1F] shadow-sm dark:bg-[#1C1C1E] dark:text-white'
                          : 'text-[#6E6E73] dark:text-[#AEAEB2]'
                      }`}
                    >
                      全部 {rows.length}
                    </button>
                    {uncatRowsCount > 0 && (
                      <button
                        type="button"
                        onClick={() => setRowFilter('uncat')}
                        className={`rounded-full px-2 py-0.5 text-[10px] font-bold transition ${
                          rowFilter === 'uncat'
                            ? 'bg-white text-[#1D1D1F] shadow-sm dark:bg-[#1C1C1E] dark:text-white'
                            : 'text-[#6E6E73] dark:text-[#AEAEB2]'
                        }`}
                      >
                        待分類 {uncatRowsCount}
                      </button>
                    )}
                    {fpsRowsCount > 0 && (
                      <button
                        type="button"
                        onClick={() => setRowFilter('fps')}
                        className={`rounded-full px-2 py-0.5 text-[10px] font-bold transition ${
                          rowFilter === 'fps'
                            ? 'bg-white text-[#1D1D1F] shadow-sm dark:bg-[#1C1C1E] dark:text-white'
                            : 'text-[#6E6E73] dark:text-[#AEAEB2]'
                        }`}
                      >
                        FPS {fpsRowsCount}
                      </button>
                    )}
                  </div>
                )}
                {hasByokAi && (
                  <button
                    type="button"
                    disabled={aiParsing}
                    onClick={() => setShowRedactionPreview((v) => !v)}
                    title="送出至個人 AI 前檢視本機去敏後的實際文字"
                    className="inline-flex items-center gap-1 rounded-full bg-[#5856D6]/14 px-2.5 py-0.5 text-[11px] font-semibold text-[#5856D6] dark:bg-[#5E5CE6]/22 dark:text-[#A5A4FF]"
                  >
                    <Eye className="h-3 w-3" />
                    {aiParsing ? '去敏解析中...' : showRedactionPreview ? '隱藏去敏預覽' : 'AI 去敏重析'}
                  </button>
                )}
              </div>
              <span className="text-[12px] font-bold tabular-nums text-[#1D1D1F] dark:text-white">
                已選 {selectedRows.length} 筆
                {selectedTransferCount > 0 ? `（含 ${selectedTransferCount} 轉帳）` : ''} · 支出{' '}
                {formatHkd(selectedTotalExpenseCents)}
              </span>
            </div>

            {/* Scrollable Preview List */}
            <div className="max-h-64 space-y-2 overflow-y-auto pr-0.5">
              {filteredRows.map((row) => (
                <div
                  key={row.id}
                  className={`space-y-1.5 rounded-2xl border p-2.5 transition ${
                    row.selected
                      ? 'border-black/[0.08] bg-white dark:border-white/[0.1] dark:bg-[#2C2C2E]'
                      : 'border-transparent bg-[#F2F2F7]/60 opacity-60 dark:bg-[#1C1C1E]/60'
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={row.selected}
                      onChange={(e) =>
                        setRows((prev) =>
                          prev.map((r) =>
                            r.id === row.id ? { ...r, selected: e.target.checked } : r,
                          ),
                        )
                      }
                      className="h-4 w-4 shrink-0 rounded accent-[#007AFF]"
                    />
                    <span className="shrink-0 font-mono text-[11px] text-[#8E8E93]">
                      {row.dateKey.slice(5)}
                    </span>
                    <input
                      type="text"
                      value={row.merchantName}
                      onChange={(e) =>
                        setRows((prev) =>
                          prev.map((r) =>
                            r.id === row.id ? { ...r, merchantName: e.target.value } : r,
                          ),
                        )
                      }
                      className="min-w-0 flex-1 truncate rounded-lg bg-[#F2F2F7]/70 px-2 py-0.5 text-[12px] font-semibold text-[#1D1D1F] outline-none dark:bg-[#1C1C1E] dark:text-white"
                    />
                    <span
                      className={`shrink-0 text-[12px] font-bold tabular-nums ${
                        row.txKind === 'expense'
                          ? 'text-[#1D1D1F] dark:text-white'
                          : row.txKind === 'transfer'
                            ? 'text-[#007AFF] dark:text-[#0A84FF]'
                            : 'text-[#34C759] dark:text-[#30D158]'
                      }`}
                    >
                      {row.txKind === 'expense' ? '-' : row.txKind === 'transfer' ? '⇄' : '+'}
                      {formatHkd(row.amountCents)}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-1.5 pl-6">
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          setRows((prev) =>
                            prev.map((r) => {
                              if (r.id !== row.id) return r;
                              const canTransfer = transferCandidates.length > 0;
                              const nextKind: ParsedStatementRow['txKind'] =
                                r.txKind === 'expense'
                                  ? canTransfer
                                    ? 'transfer'
                                    : 'refund'
                                  : r.txKind === 'transfer'
                                    ? 'refund'
                                    : r.txKind === 'refund'
                                      ? 'income'
                                      : 'expense';
                              return {
                                ...r,
                                txKind: nextKind,
                                counterAccountId:
                                  nextKind === 'transfer'
                                    ? (r.counterAccountId ??
                                      fpsTargetWalletId ??
                                      transferCandidates[0]?.id ??
                                      null)
                                    : null,
                              };
                            }),
                          )
                        }
                        className={`rounded-md px-1.5 py-0.5 text-[10px] font-bold ${
                          row.txKind === 'expense'
                            ? 'bg-[#FF3B30]/12 text-[#FF3B30]'
                            : row.txKind === 'transfer'
                              ? 'bg-[#007AFF]/14 text-[#007AFF] dark:text-[#0A84FF]'
                              : row.txKind === 'refund'
                                ? 'bg-[#FF9500]/14 text-[#C93400] dark:text-[#FF9F0A]'
                                : 'bg-[#34C759]/14 text-[#248A3D] dark:text-[#30D158]'
                        }`}
                      >
                        {row.txKind === 'expense'
                          ? '支出'
                          : row.txKind === 'transfer'
                            ? '內部轉帳'
                            : row.txKind === 'refund'
                              ? '退款/CR'
                              : '收入'}
                      </button>

                      {row.learningMatched && (
                        <span className="rounded-md bg-[#5856D6]/14 px-1.5 py-0.5 text-[10px] font-bold text-[#5856D6] dark:bg-[#5E5CE6]/22 dark:text-[#A5A4FF]">
                          已套用學習記憶
                        </span>
                      )}
                      {row.isGenericFpsTransfer && row.txKind !== 'transfer' && (
                        <span className="rounded-md bg-[#FF9500]/14 px-1.5 py-0.5 text-[10px] font-bold text-[#C93400] dark:text-[#FF9F0A]">
                          FPS
                        </span>
                      )}
                      {row.isOctopusAavs && (
                        <span className="rounded-md bg-[#34C759]/14 px-1.5 py-0.5 text-[10px] font-bold text-[#248A3D] dark:bg-[#30D158]/20 dark:text-[#30D158]">
                          八達通包乾
                        </span>
                      )}
                      {row.isDuplicate && (
                        <span className="rounded-md bg-[#FF9500]/16 px-1.5 py-0.5 text-[10px] font-bold text-[#C93400] dark:text-[#FF9F0A]">
                          疑似重複
                        </span>
                      )}
                      {row.isPaymentNotice && (
                        <span className="rounded-md bg-[#5856D6]/14 px-1.5 py-0.5 text-[10px] font-bold text-[#5856D6] dark:text-[#A5A4FF]">
                          還卡數項
                        </span>
                      )}
                    </div>

                    {(row.txKind === 'expense' || row.txKind === 'refund') && (
                      <select
                        value={row.expenseAccountId ?? ''}
                        onChange={(e) =>
                          setRows((prev) =>
                            prev.map((r) =>
                              r.id === row.id ? { ...r, expenseAccountId: e.target.value } : r,
                            ),
                          )
                        }
                        className="rounded-lg bg-[#F2F2F7] px-2 py-0.5 text-[11px] text-[#1D1D1F] dark:bg-[#1C1C1E] dark:text-white"
                      >
                        {expenseAccounts.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.icon} {c.name}
                          </option>
                        ))}
                      </select>
                    )}

                    {row.txKind === 'transfer' && (
                      <select
                        value={row.counterAccountId ?? ''}
                        onChange={(e) =>
                          setRows((prev) =>
                            prev.map((r) =>
                              r.id === row.id ? { ...r, counterAccountId: e.target.value } : r,
                            ),
                          )
                        }
                        className="rounded-lg bg-[#007AFF]/10 px-2 py-0.5 text-[11px] font-semibold text-[#007AFF] dark:bg-[#0A84FF]/18 dark:text-[#64D2FF]"
                      >
                        {transferCandidates.map((acc) => (
                          <option key={acc.id} value={acc.id}>
                            轉入：{acc.icon} {acc.name}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                </div>
              ))}
            </div>

            <button
              type="button"
              disabled={committing || selectedRows.length === 0}
              onClick={() => void handleCommitImport()}
              className="lf-accent-bg lf-accent-pill-shadow flex w-full items-center justify-center gap-1.5 rounded-[14px] py-3.5 text-[14px] font-bold transition active:scale-[0.98] disabled:opacity-50"
            >
              <Check className="h-4.5 w-4.5" />
              {committing
                ? '正在批次匯入...'
                : `確認匯入已選交易（${selectedRows.length} 筆）`}
            </button>
          </div>
        )}
      </div>
    </ModalSheet>
  );
}
