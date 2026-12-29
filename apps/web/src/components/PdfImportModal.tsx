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
  getHkDateKey,
  normalizeMerchantName,
  type AccountDto,
} from '@ledgerflow/shared';
import { displayHkd, usePrivacyMode } from '../lib/privacy';
import { api } from '../lib/api';
import { parseBankStatementWithByokAi, readByokAiSettingsSync } from '../lib/byok-ai';
import { findFpsPassThroughMatches } from '../lib/fps-passthrough';
import { loadVault } from '../lib/local-engine/vault-store';
import { triggerHaptic } from '../lib/native';
import {
  redactStatementLinesForAi,
  type DroppedPiiCategory,
} from '../lib/pii-redact';

const DROPPED_CATEGORY_LABEL: Record<DroppedPiiCategory, string> = {
  address: '已刪地址',
  name: '已刪姓名',
  account: '已刪戶口',
  id: '已刪證件',
};

const PII_TOKEN_SPLIT_RE = /(\[(?:ADDRESS|CARD|ACCT|PHONE|NAME|HKID|EMAIL|PASSPORT|FPS_ID)\])/g;
const PII_TOKEN_EXACT_RE = /^\[(?:ADDRESS|CARD|ACCT|PHONE|NAME|HKID|EMAIL|PASSPORT|FPS_ID)\]$/;

function renderHighlightedRedactedText(text: string) {
  const parts = text.split(PII_TOKEN_SPLIT_RE);
  return parts.map((part, idx) =>
    PII_TOKEN_EXACT_RE.test(part) ? (
      <span
        key={idx}
        className="mx-0.5 inline-block rounded bg-[#34C759]/20 px-1 py-0.2 font-bold text-[#248A3D] dark:bg-[#30D158]/25 dark:text-[#30D158]"
      >
        {part}
      </span>
    ) : (
      <span key={idx}>{part}</span>
    ),
  );
}
import {
  applySharedStatementSemantics,
  detectGenericFpsTransfer,
  extractTextLinesFromPdfFile,
  findExactAccountForHint,
  findOtherBankAccountForFps,
  getRecommendedAccountSpecForHint,
  isLikelyCreditCardStatement,
  markStatementDuplicates,
  matchAccountForBankHint,
  parseHkBankStatementLines,
  PdfPasswordRequiredError,
  resolveRevenueAccountForIncome,
  type ParsedStatementRow,
} from '../lib/pdf-statement';
import { ModalSheet } from './ModalSheet';
import { StatementReconcileBar } from './StatementReconcileBar';

interface PdfImportModalProps {
  open: boolean;
  onClose: () => void;
  onSuccess: () => void;
  onAccountCreated?: () => void;
  assetAccounts: AccountDto[];
  liabilityAccounts: AccountDto[];
  expenseAccounts: AccountDto[];
  revenueAccounts: AccountDto[];
  initialFiles?: File[] | null;
  onInitialFilesConsumed?: () => void;
}

type EnrichedStatementRow = ParsedStatementRow & {
  sourceFileName?: string;
  matchedFpsUpgradeEntryId?: string | null;
  matchedFpsUpgradeMerchant?: string | null;
  coveredByRealMerchant?: string | null;
};

export function PdfImportModal({
  open,
  onClose,
  onSuccess,
  onAccountCreated,
  assetAccounts,
  liabilityAccounts,
  expenseAccounts,
  revenueAccounts,
  initialFiles = null,
  onInitialFilesConsumed,
}: PdfImportModalProps) {
  const [createdAccounts, setCreatedAccounts] = useState<AccountDto[]>([]);
  const [hideAmounts] = usePrivacyMode();
  const effectiveAssetAccounts = useMemo(() => {
    const map = new Map<string, AccountDto>();
    for (const a of assetAccounts) map.set(a.id, a);
    for (const a of createdAccounts) if (a.kind === 'asset') map.set(a.id, a);
    return Array.from(map.values());
  }, [assetAccounts, createdAccounts]);
  const effectiveLiabilityAccounts = useMemo(() => {
    const map = new Map<string, AccountDto>();
    for (const a of liabilityAccounts) map.set(a.id, a);
    for (const a of createdAccounts) if (a.kind === 'liability') map.set(a.id, a);
    return Array.from(map.values());
  }, [liabilityAccounts, createdAccounts]);
  // 預設先資產（銀行戶口），再信用卡
  const paymentAccounts = useMemo(
    () => [...effectiveAssetAccounts, ...effectiveLiabilityAccounts],
    [effectiveAssetAccounts, effectiveLiabilityAccounts],
  );
  const visibleExpenseAccounts = useMemo(
    () => expenseAccounts.filter((a) => a.name !== '待分類'),
    [expenseAccounts],
  );
  const defaultBankAccountId = useMemo(() => {
    const bank = effectiveAssetAccounts.find(
      (a) =>
        a.kind === 'asset' &&
        (a.subType === 'bank' || /銀行|bank|儲蓄|往來|戶口/i.test(a.name)),
    );
    return bank?.id ?? effectiveAssetAccounts[0]?.id ?? paymentAccounts[0]?.id ?? '';
  }, [effectiveAssetAccounts, paymentAccounts]);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const aiAbortRef = useRef<AbortController | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [selectedFilesCount, setSelectedFilesCount] = useState<number>(0);
  const [pendingLockedFiles, setPendingLockedFiles] = useState<File[]>([]);
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [needsPassword, setNeedsPassword] = useState(false);
  const [pdfPassword, setPdfPassword] = useState('');
  const [parsing, setParsing] = useState(false);
  const [parsingProgressText, setParsingProgressText] = useState<string | null>(null);
  const [aiParsing, setAiParsing] = useState(false);
  const [aiProgressText, setAiProgressText] = useState<string | null>(null);
  const [committing, setCommitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [pageCount, setPageCount] = useState(0);
  const [truncated, setTruncated] = useState(false);
  const [bankHint, setBankHint] = useState<string | null>(null);
  const [missingFileAccountHint, setMissingFileAccountHint] = useState<string | null>(null);
  const [creatingHint, setCreatingHint] = useState<string | null>(null);
  const [missingPickByHint, setMissingPickByHint] = useState<Record<string, string>>({});
  const [confirmedLargeBatchSig, setConfirmedLargeBatchSig] = useState<string | null>(null);
  const [rawLines, setRawLines] = useState<string[]>([]);
  const [targetAccountId, setTargetAccountId] = useState<string>('');
  const [rows, setRows] = useState<EnrichedStatementRow[]>([]);
  const initialRowsRef = useRef<Map<string, EnrichedStatementRow>>(new Map());
  const [rowFilter, setRowFilter] = useState<'all' | 'uncat' | 'fps'>('all');
  const [fpsTargetWalletId, setFpsTargetWalletId] = useState<string>('');
  const [bulkCategoryId, setBulkCategoryId] = useState<string>('');
  const [showRedactionPreview, setShowRedactionPreview] = useState(false);
  const [redactionTab, setRedactionTab] = useState<'removed' | 'outbound'>('removed');
  const [manualExcludedLines, setManualExcludedLines] = useState<Set<number>>(() => new Set());
  const [preserveCurrentBalance, setPreserveCurrentBalance] = useState(false);
  const [preserveManuallyToggled, setPreserveManuallyToggled] = useState(false);
  const [anchoredAccountIds, setAnchoredAccountIds] = useState<Set<string>>(() => new Set());
  const [autoPairFpsUpgrades, setAutoPairFpsUpgrades] = useState(true);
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
    aiAbortRef.current?.abort();
    aiAbortRef.current = null;
    setCreatedAccounts([]);
    setSelectedFile(null);
    setSelectedFilesCount(0);
    setPendingLockedFiles([]);
    setIsDraggingOver(false);
    setNeedsPassword(false);
    setPdfPassword('');
    setParsingProgressText(null);
    setAiParsing(false);
    setAiProgressText(null);
    setPageCount(0);
    setTruncated(false);
    setBankHint(null);
    setMissingFileAccountHint(null);
    setCreatingHint(null);
    setMissingPickByHint({});
    setConfirmedLargeBatchSig(null);
    setRawLines([]);
    setShowRedactionPreview(false);
    setRedactionTab('removed');
    setManualExcludedLines(new Set());
    setPreserveCurrentBalance(false);
    setPreserveManuallyToggled(false);
    let active = true;
    void loadVault().then((v) => {
      if (!active) return;
      setAnchoredAccountIds(new Set(Object.keys(v.balanceAnchors ?? {})));
    });
    setAutoPairFpsUpgrades(true);
    setRows([]);
    setRowFilter('all');
    setError(null);
    // 預設銀行資產帳戶（避免含收入或通用月結單被誤預設為信用卡或 PayMe）
    const bank = assetAccounts.find(
      (a) =>
        a.kind === 'asset' &&
        (a.subType === 'bank' || /銀行|bank|儲蓄|往來|戶口/i.test(a.name)),
    );
    const defaultTarget = bank?.id ?? assetAccounts[0]?.id ?? liabilityAccounts[0]?.id ?? '';
    setTargetAccountId(defaultTarget);
    // v9.0: 僅於存在另一間銀行戶口時預設 FPS 目標；絕不臆測 PayMe 或八達通
    setFpsTargetWalletId(findOtherBankAccountForFps(assetAccounts, defaultTarget)?.id ?? '');
    setBulkCategoryId(visibleExpenseAccounts[0]?.id ?? expenseAccounts[0]?.id ?? '');
    return () => {
      active = false;
    };
  }, [open, assetAccounts, liabilityAccounts, visibleExpenseAccounts, expenseAccounts]);

  useEffect(() => {
    if (!open || preserveManuallyToggled || !targetAccountId) return;
    const acc = paymentAccounts.find((a) => a.id === targetAccountId);
    setPreserveCurrentBalance(
      Boolean(acc && (acc.balanceCents !== 0 || anchoredAccountIds.has(acc.id))),
    );
  }, [open, targetAccountId, paymentAccounts, anchoredAccountIds, preserveManuallyToggled]);

  useEffect(() => {
    if (!targetAccountId) return;
    setFpsTargetWalletId((prev) => {
      if (prev && prev !== targetAccountId && paymentAccounts.some((a) => a.id === prev)) {
        return prev;
      }
      return findOtherBankAccountForFps(effectiveAssetAccounts, targetAccountId)?.id ?? '';
    });
  }, [targetAccountId, effectiveAssetAccounts, paymentAccounts]);

  async function decodeAndParseFiles(
    files: File[],
    password?: string,
    appendExisting = false,
  ) {
    if (files.length === 0) return;
    setError(null);
    setParsing(true);
    setSelectedFile(files[0]!);
    if (!appendExisting) {
      setSelectedFilesCount(files.length);
    }

    try {
      const vault = await loadVault();
      let totalPages = appendExisting ? pageCount : 0;
      let anyTruncated = appendExisting ? truncated : false;
      let detectedHint = appendExisting ? bankHint : null;
      const combinedRawLines: string[] = appendExisting ? [...rawLines] : [];
      const combinedRows: EnrichedStatementRow[] = appendExisting ? [...rows] : [];
      const previousFilesFp = new Set<string>(
        combinedRows.map(
          (r) =>
            `${r.dateKey}|${r.amountCents}|${r.txKind}|${r.transferDirection ?? ''}|${normalizeMerchantName(r.merchantName)}`,
        ),
      );
      const lockedRemainder: File[] = [];

      for (let i = 0; i < files.length; i++) {
        const file = files[i]!;
        setParsingProgressText(
          files.length > 1
            ? `正在本機解碼第 ${i + 1} / ${files.length} 份月結單（${file.name}）...`
            : `正在本機解碼 ${file.name}...`,
        );
        try {
          const extracted = await extractTextLinesFromPdfFile(file, password);
          totalPages += extracted.pageCount;
          anyTruncated = anyTruncated || extracted.truncated;
          if (!detectedHint && extracted.detectedBankHint) {
            detectedHint = extracted.detectedBankHint;
          }
          combinedRawLines.push(...extracted.lines);

          const isCardPdf = isLikelyCreditCardStatement(extracted.lines);
          const exactHintAcc = findExactAccountForHint(
            extracted.detectedBankHint,
            paymentAccounts,
            vault.learningMemory,
            { isCreditCardStatement: isCardPdf },
          );
          if (extracted.detectedBankHint && !exactHintAcc && !isCardPdf) {
            setMissingFileAccountHint(extracted.detectedBankHint);
          } else {
            setMissingFileAccountHint(null);
          }
          const effectiveHintAccId =
            exactHintAcc?.id ||
            (isCardPdf
              ? matchAccountForBankHint(
                  extracted.detectedBankHint,
                  paymentAccounts,
                  vault.learningMemory,
                  { isCreditCardStatement: true },
                )
              : targetAccountId || defaultBankAccountId) ||
            null;
          const parsed = parseHkBankStatementLines(extracted.lines, {
            existingEntries: vault.entries,
            merchantRules: vault.merchantRules,
            expenseAccounts: vault.accounts,
            targetAccountId: effectiveHintAccId,
            learningMemory: vault.learningMemory,
          });

          const currentFileFps: string[] = [];
          for (const row of parsed) {
            const fp = `${row.dateKey}|${row.amountCents}|${row.txKind}|${row.transferDirection ?? ''}|${normalizeMerchantName(row.merchantName)}`;
            // v9.1: 僅比對跨檔案重複，避免同份月結單同日成對 FPS ±$1,000 被誤判為重複
            const isCrossFileDup = previousFilesFp.has(fp);
            currentFileFps.push(fp);
            combinedRows.push({
              ...row,
              id: `${file.name}_${i}_${row.id}`,
              sourceFileName: files.length > 1 || appendExisting ? file.name : undefined,
              isDuplicate: row.isDuplicate || isCrossFileDup,
              selected: row.selected && !isCrossFileDup,
            });
          }
          for (const fp of currentFileFps) previousFilesFp.add(fp);
        } catch (fileErr) {
          if (fileErr instanceof PdfPasswordRequiredError) {
            lockedRemainder.push(file, ...files.slice(i + 1));
            setSelectedFile(file);
            setPendingLockedFiles(lockedRemainder);
            setNeedsPassword(true);
            setError(
              files.length > 1
                ? `「${file.name}」受密碼保護：輸入密碼後將一併自動解鎖其餘同密碼月結單`
                : fileErr.message,
            );
            break;
          }
          throw fileErr;
        }
      }

      if (lockedRemainder.length === 0) {
        setNeedsPassword(false);
        setPendingLockedFiles([]);
        setPdfPassword('');
      }

      // v8.0: 雙向偵測「銀行籠統 FPS ⇄ 真實商戶消費」穿透配對
      const fpsMatches = findFpsPassThroughMatches(
        vault.entries,
        combinedRows.map((r) => ({
          id: r.id,
          occurredAt: r.occurredAt,
          merchantName: r.merchantName,
          amountCents: r.amountCents,
          txKind: r.txKind,
          expenseAccountId: r.expenseAccountId,
        })),
      );

      const enrichedRows: EnrichedStatementRow[] = combinedRows.map((r) => {
        const upgradeTarget = fpsMatches.upgradeTargetsByIncomingId.get(r.id);
        const coveredByReal = fpsMatches.alreadyCoveredByRealEntryId.get(r.id);
        return {
          ...r,
          matchedFpsUpgradeEntryId: upgradeTarget?.id ?? null,
          matchedFpsUpgradeMerchant: upgradeTarget?.merchantName ?? null,
          coveredByRealMerchant: coveredByReal?.merchantName ?? null,
          selected: coveredByReal ? false : r.selected,
        };
      });

      setPageCount(totalPages);
      setTruncated(anyTruncated);
      setBankHint(detectedHint);
      setRawLines(combinedRawLines);

      const isCardCombined = isLikelyCreditCardStatement(combinedRawLines);
      if (detectedHint) {
        const exactAcc = findExactAccountForHint(
          detectedHint,
          paymentAccounts,
          vault.learningMemory,
          { isCreditCardStatement: isCardCombined },
        );
        if (exactAcc) {
          setTargetAccountId(exactAcc.id);
          setMissingFileAccountHint(null);
        } else if (isCardCombined) {
          const cardFallback = matchAccountForBankHint(
            detectedHint,
            paymentAccounts,
            vault.learningMemory,
            { isCreditCardStatement: true },
          );
          if (cardFallback) setTargetAccountId(cardFallback);
        } else if (defaultBankAccountId) {
          setTargetAccountId(defaultBankAccountId);
          setMissingFileAccountHint(detectedHint);
        }
      } else if (isCardCombined) {
        const cardFallback = matchAccountForBankHint(null, paymentAccounts, vault.learningMemory, {
          isCreditCardStatement: true,
        });
        if (cardFallback) setTargetAccountId(cardFallback);
      } else if (defaultBankAccountId) {
        setTargetAccountId(defaultBankAccountId);
        setMissingFileAccountHint(null);
      }

      setConfirmedLargeBatchSig(null);
      initialRowsRef.current = new Map(enrichedRows.map((r) => [r.id, { ...r }]));
      setRows(enrichedRows);
      setRowFilter('all');

      if (enrichedRows.length === 0 && lockedRemainder.length === 0) {
        if (combinedRawLines.length === 0) {
          setError('此 PDF 似乎為純掃描圖片（沒有可選取文字層），建議直接於快速記帳使用「讀單」OCR 或匯出銀行 CSV。');
        } else {
          setError(
            hasByokAi
              ? '本機規則未能自動識別交易明細，請點下方「預覽去敏文字並以 AI 精準解析」再試！'
              : '本機規則未能自動識別此月結單版面；可選填免費 Gemini / OpenRouter Key 啟用 AI 智能解析。',
          );
        }
      } else if (enrichedRows.length > 0) {
        triggerHaptic('success');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '無法解析此 PDF 月結單');
    } finally {
      setParsing(false);
      setParsingProgressText(null);
    }
  }

  useEffect(() => {
    if (!open || !initialFiles || initialFiles.length === 0) return;
    const pdfs = initialFiles.filter(
      (f) => f.name.toLowerCase().endsWith('.pdf') || f.type === 'application/pdf',
    );
    onInitialFilesConsumed?.();
    if (pdfs.length > 0) {
      void decodeAndParseFiles(pdfs);
    }
  }, [open, initialFiles]);

  async function acceptIncomingFiles(fileList: FileList | File[]) {
    const arr = Array.from(fileList);
    if (arr.length === 0) return;
    const pdfs = arr.filter(
      (f) => f.name.toLowerCase().endsWith('.pdf') || f.type === 'application/pdf',
    );
    if (pdfs.length === 0) {
      setError('請選擇或拖入 .pdf 格式的銀行／信用卡月結單');
      return;
    }
    await decodeAndParseFiles(pdfs);
  }

  async function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const files = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = '';
    if (files.length === 0) return;
    await acceptIncomingFiles(files);
  }

  async function handleUnlockSubmit(e: React.FormEvent) {
    e.preventDefault();
    const queue = pendingLockedFiles.length > 0 ? pendingLockedFiles : selectedFile ? [selectedFile] : [];
    if (queue.length === 0) return;
    if (!pdfPassword.trim()) {
      setError('請輸入 PDF 月結單密碼');
      return;
    }
    await decodeAndParseFiles(queue, pdfPassword.trim(), rows.length > 0);
  }

  async function handleByokAiParse() {
    if (rawLines.length === 0 || aiParsing) return;
    setError(null);
    setShowRedactionPreview(false);
    setAiParsing(true);
    setAiProgressText('正在本機去敏文字...');
    const controller = new AbortController();
    aiAbortRef.current = controller;
    try {
      const vault = await loadVault();
      const filteredRawLines =
        manualExcludedLines.size > 0
          ? rawLines.filter((_, idx) => !manualExcludedLines.has(idx + 1))
          : rawLines;
      const aiRows = await parseBankStatementWithByokAi(filteredRawLines, {
        learningMemory: vault.learningMemory,
        signal: controller.signal,
        onProgress: (msg) => setAiProgressText(msg),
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
      setAiProgressText(null);
      aiAbortRef.current = null;
    }
  }

  async function handleTargetAccountChange(nextId: string) {
    setTargetAccountId(nextId);
    setConfirmedLargeBatchSig(null);
    if (rows.length === 0 || !nextId) return;
    try {
      const vault = await loadVault();
      const allAccounts = [...vault.accounts];
      for (const ca of createdAccounts) {
        if (!allAccounts.some((a) => a.id === ca.id)) allAccounts.push(ca);
      }
      const resetBase = rows.map((r) => {
        if (
          r.txKind === 'transfer' &&
          (r.semanticTag === 'atm' ||
            r.semanticTag === 'card_payment' ||
            r.semanticTag === 'topup' ||
            r.semanticTag === 'self_transfer' ||
            r.semanticTag === 'paired_self_transfer')
        ) {
          return {
            ...r,
            txKind: r.transferDirection === 'in' ? ('income' as const) : ('expense' as const),
            counterAccountId: null,
            semanticTag: null,
            unmatchedAccountHint: null,
          };
        }
        return r.counterAccountId === nextId ? { ...r, counterAccountId: null } : r;
      });
      const reEvaluated = applySharedStatementSemantics(resetBase, {
        accounts: allAccounts,
        targetAccountId: nextId,
        merchantRules: vault.merchantRules,
        learningMemory: vault.learningMemory,
      });
      const dupFlags = markStatementDuplicates(reEvaluated, vault.entries, nextId);
      setRows(
        reEvaluated.map((r, idx) => {
          const isDuplicate = Boolean(dupFlags[idx]);
          return {
            ...r,
            isDuplicate,
            selected: !isDuplicate && !r.isPaymentNotice && !r.coveredByRealMerchant,
          };
        }),
      );
    } catch {
      setRows((prev) =>
        prev.map((r) => (r.counterAccountId === nextId ? { ...r, counterAccountId: null } : r)),
      );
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
  const selectedHighAmountRows = useMemo(
    () => selectedRows.filter((r) => r.amountCents >= 10_000_000),
    [selectedRows],
  );
  const hasLargeBatchWarning =
    selectedHighAmountRows.length > 0 || selectedTotalExpenseCents >= 20_000_000;
  const largeBatchSig = `${selectedRows.length}|${selectedTotalExpenseCents}|${selectedHighAmountRows.map((r) => `${r.id}:${r.amountCents}`).join(',')}`;
  const missingRowHints = useMemo(() => {
    const hints = new Set<string>();
    for (const r of selectedRows) {
      if (r.unmatchedAccountHint && !r.counterAccountId) {
        hints.add(r.unmatchedAccountHint);
      }
    }
    return Array.from(hints);
  }, [selectedRows]);

  async function handleQuickCreateMissingAccount(hint: string, scope: 'file' | 'rows') {
    setError(null);
    setCreatingHint(hint);
    try {
      const spec = getRecommendedAccountSpecForHint(hint);
      const { account } = await api.createAccount({
        name: spec.name,
        kind: spec.kind,
        subType: spec.subType,
        icon: spec.icon,
        currency: 'HKD',
        initialBalanceCents: 0,
        institutionKey: spec.institutionKey ?? null,
      });
      setCreatedAccounts((prev) => [...prev, account]);
      onAccountCreated?.();
      if (scope === 'file') {
        setMissingFileAccountHint(null);
        await handleTargetAccountChange(account.id);
      } else {
        setRows((prev) =>
          prev.map((r) =>
            r.unmatchedAccountHint === hint
              ? { ...r, counterAccountId: account.id, unmatchedAccountHint: null, confidence: 'high' }
              : r,
          ),
        );
      }
      triggerHaptic('success');
    } catch (err) {
      setError(err instanceof Error ? err.message : `建立「${hint}」帳戶失敗`);
    } finally {
      setCreatingHint(null);
    }
  }

  function handleBindExistingMissingAccount(hint: string, accId: string, scope: 'file' | 'rows') {
    if (!accId) return;
    setError(null);
    if (scope === 'file') {
      setMissingFileAccountHint(null);
      void handleTargetAccountChange(accId);
    } else {
      setRows((prev) =>
        prev.map((r) =>
          r.unmatchedAccountHint === hint
            ? { ...r, counterAccountId: accId, unmatchedAccountHint: null, confidence: 'high' }
            : r,
        ),
      );
    }
    triggerHaptic('light');
  }

  const fpsUpgradeCandidateRows = useMemo(
    () => selectedRows.filter((r) => Boolean(r.matchedFpsUpgradeEntryId) && r.txKind === 'expense'),
    [selectedRows],
  );
  const coveredFpsSkippedCount = useMemo(
    () => rows.filter((r) => Boolean(r.coveredByRealMerchant)).length,
    [rows],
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
      prev.map((r) => {
        if (
          !r.isGenericFpsTransfer ||
          r.semanticTag === 'topup' ||
          r.semanticTag === 'paired_self_transfer'
        ) {
          return r;
        }
        const dir: 'in' | 'out' =
          r.txKind === 'income' || (r.txKind === 'transfer' && r.transferDirection === 'in')
            ? 'in'
            : 'out';
        return {
          ...r,
          txKind: 'transfer',
          transferDirection: dir,
          counterAccountId: fpsTargetWalletId,
          unmatchedAccountHint: null,
          expenseAccountId: null,
          expenseAccountName: null,
          selected: !r.isDuplicate,
        };
      }),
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
    const missingHintRow = selectedRows.find((r) => r.unmatchedAccountHint && !r.counterAccountId);
    if (missingHintRow) {
      setError(
        `尚未為「${missingHintRow.unmatchedAccountHint}」建立或指定帳戶，請先在上方提示卡處理，避免誤入錯帳`,
      );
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
    if (hasLargeBatchWarning && confirmedLargeBatchSig !== largeBatchSig) {
      setConfirmedLargeBatchSig(largeBatchSig);
      setError('偵測到大額異常金額，請先核對黃色警告項目，再按一次「確認無誤，仍要匯入」');
      return;
    }
    setError(null);
    setCommitting(true);
    try {
      const defaultExp = visibleExpenseAccounts[0]?.id ?? expenseAccounts[0]?.id ?? null;
      const rowsToUpgrade =
        autoPairFpsUpgrades && fpsUpgradeCandidateRows.length > 0 ? fpsUpgradeCandidateRows : [];
      const upgradeIds = new Set(rowsToUpgrade.map((r) => r.id));
      const rowsToInsert = selectedRows.filter((r) => !upgradeIds.has(r.id));

      if (rowsToUpgrade.length > 0) {
        await api.applyFpsPassThroughUpgrades(
          rowsToUpgrade.map((r) => ({
            targetEntryId: r.matchedFpsUpgradeEntryId!,
            merchantName: r.merchantName.trim() || '月結單消費',
            expenseAccountId: r.expenseAccountId ?? defaultExp,
            noteSuffix: `PDF 月結單配對${bankHint ? `（${bankHint}）` : ''}`,
          })),
        );
      }

      if (rowsToInsert.length > 0) {
        await api.commitCsvImport(
          {
            accountId: targetAccountId,
            rows: rowsToInsert.map((r) => ({
              occurredAt: r.occurredAt,
              merchantName: r.merchantName.trim() || '月結單消費',
              txKind: r.txKind,
              amountCents: r.amountCents,
              expenseAccountId:
                r.txKind === 'expense' || r.txKind === 'refund'
                  ? (r.expenseAccountId ?? defaultExp)
                  : null,
              counterAccountId: r.txKind === 'transfer' ? (r.counterAccountId ?? null) : null,
              revenueAccountId:
                r.txKind === 'income'
                  ? (r.revenueAccountId ??
                    resolveRevenueAccountForIncome(r.merchantName, revenueAccounts)?.id ??
                    null)
                  : null,
              transferDirection: r.txKind === 'transfer' ? r.transferDirection : undefined,
              excludeFromBudget: false,
              note: `PDF 月結單匯入${bankHint ? `（${bankHint}）` : ''}`,
            })),
          },
          { preserveCurrentBalance },
        );
      }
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
          multiple
          className="hidden"
          onChange={(e) => void handleFileChange(e)}
        />

        {/* Upload Dropzone（支援多份 PDF 一次選取或直接拖放） */}
        {!selectedFile || (rows.length === 0 && !needsPassword) ? (
          <div className="space-y-3">
            {/* 上傳前先顯示預設匯入帳戶（預設銀行戶口，而非信用卡或 PayMe） */}
            <div className="flex items-center gap-2 rounded-2xl bg-[#F2F2F7]/85 px-3 py-2.5 dark:bg-[#2C2C2E]">
              <span className="shrink-0 text-[11px] font-medium text-[#6E6E73] dark:text-[#98989D]">
                匯入至帳戶：
              </span>
              <select
                value={targetAccountId}
                onChange={(e) => void handleTargetAccountChange(e.target.value)}
                aria-label="匯入至帳戶"
                className="min-w-0 flex-1 rounded-xl bg-white px-2.5 py-1.5 text-[12px] font-semibold text-[#1D1D1F] dark:bg-[#1C1C1E] dark:text-white"
              >
                {paymentAccounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.name}（{acc.kind === 'liability' ? '信用卡' : '資產'}）
                  </option>
                ))}
              </select>
            </div>

            <button
              type="button"
              disabled={parsing}
              onClick={() => fileInputRef.current?.click()}
              onDragOver={(e) => {
                e.preventDefault();
                setIsDraggingOver(true);
              }}
              onDragLeave={() => setIsDraggingOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDraggingOver(false);
                if (e.dataTransfer.files?.length) {
                  void acceptIncomingFiles(e.dataTransfer.files);
                }
              }}
              className={`flex w-full flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed px-4 py-7 text-center transition active:scale-[0.99] ${
                isDraggingOver
                  ? 'border-[#007AFF] bg-[#007AFF]/8 dark:border-[#0A84FF] dark:bg-[#0A84FF]/14'
                  : 'border-black/[0.12] bg-white dark:border-white/[0.16] dark:bg-[#2C2C2E]'
              }`}
            >
              <span className="lf-accent-soft flex h-12 w-12 items-center justify-center rounded-2xl">
                {parsing ? (
                  <FileText className="h-6 w-6 animate-pulse" />
                ) : (
                  <Upload className="h-6 w-6" />
                )}
              </span>
              <p className="text-[14px] font-bold text-[#1D1D1F] dark:text-white">
                {parsing
                  ? (parsingProgressText ?? '正在本機解碼 PDF 月結單...')
                  : '點擊或拖入 1 至多份香港銀行／信用卡 PDF 月結單'}
              </p>
              <p className="max-w-[290px] text-[11px] leading-relaxed text-[#8E8E93]">
                支援一次過選取半年／全年多份 HSBC、恒生、中銀、Mox、Citi、渣打、DBS 電子結單（跨檔自動去重＋密碼一次解鎖）
              </p>
            </button>

            {rawLines.length > 0 && hasByokAi && !showRedactionPreview && (
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={aiParsing}
                  onClick={() => setShowRedactionPreview(true)}
                  title="送出至個人 AI 前會於本機自動遮蔽姓名、戶口／卡號、身份證、電話與地址"
                  className="lf-accent-bg flex flex-1 items-center justify-center gap-1.5 rounded-[14px] py-3 text-[13px] font-semibold"
                >
                  <Eye className="h-4 w-4" />
                  {aiParsing
                    ? (aiProgressText ?? '正在本機去敏並以 AI 精準解析...')
                    : `預覽去敏文字並以 AI 精準解析（${rawLines.length} 行）`}
                </button>
                {aiParsing && (
                  <button
                    type="button"
                    onClick={() => {
                      aiAbortRef.current?.abort();
                      setAiParsing(false);
                      setAiProgressText(null);
                    }}
                    className="rounded-[14px] bg-[#FF3B30]/14 px-3.5 py-3 text-[12px] font-bold text-[#FF3B30] dark:bg-[#FF453A]/20 dark:text-[#FF453A]"
                  >
                    取消解析
                  </button>
                )}
              </div>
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

        {/* Pre-Send Local PII Redaction Preview Drawer (v7.5 Clear Before/After Inspector) */}
        {showRedactionPreview && redactionPreview && (() => {
          const totalRemovedChanges =
            redactionPreview.droppedEntries.length +
            redactionPreview.modifiedEntries.length +
            manualExcludedLines.size;
          const activeOutboundEntries = redactionPreview.sanitizedEntries.filter(
            (e) => !manualExcludedLines.has(e.lineNumber),
          );
          const { address, name, accountCard, contactId } = redactionPreview.summaryByCategory;

          return (
            <div className="space-y-3 rounded-2xl border border-[#34C759]/35 bg-[#34C759]/8 p-3.5 dark:border-[#30D158]/30 dark:bg-[#30D158]/10">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="flex items-center gap-1.5 text-[13px] font-bold text-[#1D1D1F] dark:text-white">
                    <ShieldCheck className="h-4 w-4 shrink-0 text-[#34C759] dark:text-[#30D158]" />
                    送出 AI 前本機去敏對照
                  </p>
                  <p className="mt-0.5 text-[11px] text-[#248A3D] dark:text-[#30D158]">
                    已整行移除 {redactionPreview.droppedHeaderLines + manualExcludedLines.size} 行 ·
                    行內遮蔽 {redactionPreview.redactedTokens} 處 · 將送出{' '}
                    {activeOutboundEntries.length} 行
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

              {/* 分類統計膠囊：一眼睇清去掉咗邊幾類敏感資料 */}
              <div className="flex flex-wrap gap-1.5 text-[11px] font-semibold">
                <span className="rounded-full bg-white/90 px-2.5 py-0.5 text-[#1D1D1F] shadow-2xs dark:bg-[#1C1C1E] dark:text-white">
                  地址 {address}
                </span>
                <span className="rounded-full bg-white/90 px-2.5 py-0.5 text-[#1D1D1F] shadow-2xs dark:bg-[#1C1C1E] dark:text-white">
                  姓名 {name}
                </span>
                <span className="rounded-full bg-white/90 px-2.5 py-0.5 text-[#1D1D1F] shadow-2xs dark:bg-[#1C1C1E] dark:text-white">
                  戶口／卡號 {accountCard}
                </span>
                <span className="rounded-full bg-white/90 px-2.5 py-0.5 text-[#1D1D1F] shadow-2xs dark:bg-[#1C1C1E] dark:text-white">
                  電話／電郵／證件 {contactId}
                </span>
              </div>

              {/* 雙分頁切換：已去除項目 vs 將送出全文 */}
              <div className="ios-segmented grid grid-cols-2">
                <button
                  type="button"
                  onClick={() => setRedactionTab('removed')}
                  className={`py-1.5 text-[11px] font-bold transition ${
                    redactionTab === 'removed'
                      ? 'ios-segmented-item-active'
                      : 'text-[#6E6E73] dark:text-[#98989D]'
                  }`}
                >
                  已去除項目（{totalRemovedChanges}）
                </button>
                <button
                  type="button"
                  onClick={() => setRedactionTab('outbound')}
                  className={`py-1.5 text-[11px] font-bold transition ${
                    redactionTab === 'outbound'
                      ? 'ios-segmented-item-active'
                      : 'text-[#6E6E73] dark:text-[#98989D]'
                  }`}
                >
                  將送出全文（{activeOutboundEntries.length} 行）
                </button>
              </div>

              {redactionTab === 'removed' ? (
                <div className="max-h-60 space-y-2 overflow-y-auto rounded-xl border border-black/[0.08] bg-white p-2.5 text-[11px] dark:border-white/[0.1] dark:bg-[#1C1C1E]">
                  {totalRemovedChanges === 0 ? (
                    <p className="py-4 text-center text-[#8E8E93]">
                      此份文件未偵測到姓名、地址或卡號等個資。如需手動隱藏特定行，請切到「將送出全文」逐行移除。
                    </p>
                  ) : (
                    <>
                      {redactionPreview.droppedEntries.map((item) => (
                        <div
                          key={`drop-${item.lineNumber}`}
                          className="rounded-lg border border-[#FF3B30]/20 bg-[#FF3B30]/6 px-2.5 py-1.5 dark:border-[#FF453A]/25 dark:bg-[#FF453A]/10"
                        >
                          <div className="mb-0.5 flex items-center justify-between gap-2">
                            <span className="rounded bg-[#FF3B30]/15 px-1.5 py-0.5 text-[10px] font-bold text-[#D70015] dark:bg-[#FF453A]/25 dark:text-[#FF453A]">
                              {DROPPED_CATEGORY_LABEL[item.category]}（整行不會送出）
                            </span>
                            <span className="font-mono text-[10px] text-[#8E8E93]">
                              第 {item.lineNumber} 行
                            </span>
                          </div>
                          <p className="break-all font-mono text-[11px] text-[#FF3B30]/85 line-through dark:text-[#FF453A]/85">
                            {item.original}
                          </p>
                        </div>
                      ))}

                      {redactionPreview.modifiedEntries.map((item) => (
                        <div
                          key={`mod-${item.lineNumber}`}
                          className="rounded-lg border border-[#FF9500]/25 bg-[#FF9500]/6 px-2.5 py-1.5 dark:border-[#FF9F0A]/25 dark:bg-[#FF9F0A]/10"
                        >
                          <div className="mb-1 flex items-center justify-between gap-2">
                            <span className="rounded bg-[#FF9500]/18 px-1.5 py-0.5 text-[10px] font-bold text-[#C93400] dark:bg-[#FF9F0A]/25 dark:text-[#FF9F0A]">
                              行內遮蔽 {item.tags.join(' ')}
                            </span>
                            <span className="font-mono text-[10px] text-[#8E8E93]">
                              第 {item.lineNumber} 行
                            </span>
                          </div>
                          <p className="break-all font-mono text-[10px] text-[#8E8E93] line-through">
                            原：{item.original}
                          </p>
                          <p className="mt-0.5 break-all font-mono text-[11px] text-[#1D1D1F] dark:text-[#EBEBF5]">
                            改：{renderHighlightedRedactedText(item.sanitized)}
                          </p>
                        </div>
                      ))}

                      {manualExcludedLines.size > 0 && (
                        <div className="rounded-lg border border-[#5856D6]/20 bg-[#5856D6]/8 px-2.5 py-1.5 text-[11px] text-[#5856D6] dark:text-[#A5A4FF]">
                          已手動排除 {manualExcludedLines.size} 行（可於「將送出全文」還原）
                        </div>
                      )}
                    </>
                  )}
                </div>
              ) : (
                <div className="max-h-60 divide-y divide-black/[0.05] overflow-y-auto rounded-xl border border-black/[0.08] bg-white px-2.5 py-1 font-mono text-[11px] leading-relaxed dark:divide-white/[0.08] dark:border-white/[0.1] dark:bg-[#1C1C1E]">
                  {redactionPreview.sanitizedEntries.length === 0 ? (
                    <p className="py-4 text-center font-sans text-[#8E8E93]">（無可送出文字）</p>
                  ) : (
                    redactionPreview.sanitizedEntries.slice(0, 320).map((entry) => {
                      const excluded = manualExcludedLines.has(entry.lineNumber);
                      return (
                        <div
                          key={`out-${entry.lineNumber}`}
                          className={`flex items-start justify-between gap-2 py-1.5 ${
                            excluded ? 'opacity-45' : ''
                          }`}
                        >
                          <div className="min-w-0 flex-1 break-all text-[#1D1D1F] dark:text-[#EBEBF5]">
                            <span className="mr-1.5 select-none text-[10px] text-[#8E8E93]">
                              {entry.lineNumber}.
                            </span>
                            <span className={excluded ? 'line-through' : ''}>
                              {renderHighlightedRedactedText(entry.text)}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              setManualExcludedLines((prev) => {
                                const next = new Set(prev);
                                if (next.has(entry.lineNumber)) next.delete(entry.lineNumber);
                                else next.add(entry.lineNumber);
                                return next;
                              });
                            }}
                            className={`shrink-0 rounded-md px-1.5 py-0.5 font-sans text-[10px] font-semibold transition active:scale-95 ${
                              excluded
                                ? 'bg-[#007AFF]/12 text-[#007AFF] dark:bg-[#0A84FF]/20 dark:text-[#64D2FF]'
                                : 'bg-[#FF3B30]/10 text-[#FF3B30] dark:bg-[#FF453A]/18 dark:text-[#FF453A]'
                            }`}
                          >
                            {excluded ? '還原' : '移除'}
                          </button>
                        </div>
                      );
                    })
                  )}
                </div>
              )}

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
                  disabled={aiParsing || activeOutboundEntries.length === 0}
                  onClick={() => void handleByokAiParse()}
                  className="lf-accent-bg flex items-center justify-center gap-1 rounded-xl py-2 text-[12px] font-bold transition active:scale-[0.98] disabled:opacity-50"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  {aiParsing ? 'AI 解析中...' : '確認送出至個人 AI'}
                </button>
              </div>
            </div>
          );
        })()}

        {/* Parsed Transactions Review & Batch Commit */}
        {rows.length > 0 && (
          <div className="space-y-3">
            {/* Meta & Account Selector */}
            <div className="space-y-2 rounded-2xl bg-[#F2F2F7]/85 p-3 dark:bg-[#2C2C2E]">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <span className="inline-flex items-center gap-1 font-semibold text-[#1D1D1F] dark:text-white">
                  <FileText className="h-3.5 w-3.5 shrink-0 lf-accent-text" />
                  <span>
                    {selectedFilesCount > 1
                      ? `已合併 ${selectedFilesCount} 份月結單`
                      : selectedFile?.name}
                    （共 {pageCount} 頁 · 偵測 {rows.length} 筆）
                  </span>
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
                    重選／批量選檔
                  </button>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <span className="shrink-0 text-[11px] font-medium text-[#6E6E73] dark:text-[#98989D]">
                  匯入至帳戶：
                </span>
                <select
                  value={targetAccountId}
                  onChange={(e) => void handleTargetAccountChange(e.target.value)}
                  aria-label="匯入至帳戶"
                  className="min-w-0 flex-1 rounded-xl bg-white px-2.5 py-1.5 text-[12px] font-semibold text-[#1D1D1F] dark:bg-[#1C1C1E] dark:text-white"
                >
                  {paymentAccounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {acc.name}（{acc.kind === 'liability' ? '信用卡' : '資產'}）
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* P0-1: 缺帳戶提示卡（禁止靜默跌入 PayMe / 其他帳戶） */}
            {(missingFileAccountHint || missingRowHints.length > 0) && (
              <div className="space-y-2 rounded-2xl border border-[#FF9500]/40 bg-[#FF9500]/12 p-3 text-[11px] dark:border-[#FF9F0A]/35 dark:bg-[#FF9F0A]/16">
                <p className="font-bold text-[#C93400] dark:text-[#FF9F0A]">
                  帳本未找到對應帳戶（已暫停自動歸帳，避免跌入錯帳戶）
                </p>
                {missingFileAccountHint && (
                  <div className="space-y-1.5 rounded-xl bg-white/85 p-2.5 dark:bg-[#1C1C1E]">
                    <p className="font-semibold text-[#1D1D1F] dark:text-white">
                      此月結單辨識為「{missingFileAccountHint}」：
                    </p>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        disabled={creatingHint === missingFileAccountHint}
                        onClick={() =>
                          void handleQuickCreateMissingAccount(missingFileAccountHint, 'file')
                        }
                        className="rounded-lg bg-[#007AFF] px-2.5 py-1 font-bold text-white disabled:opacity-50"
                      >
                        ＋ 一鍵建立「{getRecommendedAccountSpecForHint(missingFileAccountHint).name}」
                      </button>
                      <select
                        value={missingPickByHint[`file:${missingFileAccountHint}`] ?? ''}
                        onChange={(e) =>
                          setMissingPickByHint((prev) => ({
                            ...prev,
                            [`file:${missingFileAccountHint}`]: e.target.value,
                          }))
                        }
                        className="rounded-lg bg-[#F2F2F7] px-2 py-1 font-semibold text-[#1D1D1F] dark:bg-[#2C2C2E] dark:text-white"
                      >
                        <option value="">改揀現有帳戶...</option>
                        {paymentAccounts.map((acc) => (
                          <option key={acc.id} value={acc.id}>
                            {acc.name}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={() =>
                          handleBindExistingMissingAccount(
                            missingFileAccountHint,
                            missingPickByHint[`file:${missingFileAccountHint}`] ?? '',
                            'file',
                          )
                        }
                        className="rounded-lg bg-[#767680]/16 px-2 py-1 font-semibold text-[#1D1D1F] dark:text-white"
                      >
                        套用
                      </button>
                    </div>
                  </div>
                )}
                {missingRowHints.map((hint) => (
                  <div
                    key={hint}
                    className="space-y-1.5 rounded-xl bg-white/85 p-2.5 dark:bg-[#1C1C1E]"
                  >
                    <p className="font-semibold text-[#1D1D1F] dark:text-white">
                      交易涉及「{hint}」轉帳／增值，帳本尚未建立：
                    </p>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        disabled={creatingHint === hint}
                        onClick={() => void handleQuickCreateMissingAccount(hint, 'rows')}
                        className="rounded-lg bg-[#007AFF] px-2.5 py-1 font-bold text-white disabled:opacity-50"
                      >
                        ＋ 一鍵建立「{getRecommendedAccountSpecForHint(hint).name}」並套用
                      </button>
                      <select
                        value={missingPickByHint[`row:${hint}`] ?? ''}
                        onChange={(e) =>
                          setMissingPickByHint((prev) => ({
                            ...prev,
                            [`row:${hint}`]: e.target.value,
                          }))
                        }
                        className="rounded-lg bg-[#F2F2F7] px-2 py-1 font-semibold text-[#1D1D1F] dark:bg-[#2C2C2E] dark:text-white"
                      >
                        <option value="">改揀現有帳戶...</option>
                        {transferCandidates.map((acc) => (
                          <option key={acc.id} value={acc.id}>
                            {acc.name}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={() =>
                          handleBindExistingMissingAccount(
                            hint,
                            missingPickByHint[`row:${hint}`] ?? '',
                            'rows',
                          )
                        }
                        className="rounded-lg bg-[#767680]/16 px-2 py-1 font-semibold text-[#1D1D1F] dark:text-white"
                      >
                        指定現有帳戶套用
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* 大額異常警告橫幅 */}
            {hasLargeBatchWarning && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-2xl border border-[#FF9500]/45 bg-[#FF9500]/14 px-3.5 py-2.5 text-[11px] font-medium text-[#C93400] dark:border-[#FF9F0A]/40 dark:bg-[#FF9F0A]/18 dark:text-[#FF9F0A]"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>
                  大額異常提示：
                  {selectedHighAmountRows.length > 0
                    ? `預覽中有 ${selectedHighAmountRows.length} 筆單筆達 HK$100,000 以上`
                    : ''}
                  {selectedHighAmountRows.length > 0 && selectedTotalExpenseCents >= 20_000_000
                    ? '，且'
                    : ''}
                  {selectedTotalExpenseCents >= 20_000_000
                    ? `總支出高達 ${displayHkd(selectedTotalExpenseCents, hideAmounts)}`
                    : ''}
                  ，請核對是否誤讀結餘或大額轉帳後再匯入。
                </span>
              </div>
            )}

            {coveredFpsSkippedCount > 0 && (
              <div className="rounded-2xl border border-[#007AFF]/25 bg-[#007AFF]/8 px-3.5 py-2.5 text-[11px] text-[#007AFF] dark:border-[#0A84FF]/30 dark:bg-[#0A84FF]/14 dark:text-[#64D2FF]">
                已自動識別並取消勾選 <strong>{coveredFpsSkippedCount} 筆銀行 FPS 扣款</strong>（帳本內已有同額真實商戶收據／記錄，避免重複計算）。
              </div>
            )}

            <StatementReconcileBar
              isCreditCard={paymentAccounts.find((a) => a.id === targetAccountId)?.kind === 'liability'}
              rows={rows.map((r) => ({
                id: r.id,
                selected: r.selected,
                txKind: r.txKind,
                amountCents: r.amountCents,
                transferDirection: r.transferDirection,
                merchantName: r.merchantName,
              }))}
            />

            {fpsUpgradeCandidateRows.length > 0 && (
              <div className="flex items-center justify-between gap-3 rounded-2xl border border-[#007AFF]/30 bg-[#007AFF]/8 px-3.5 py-2.5 dark:border-[#0A84FF]/30 dark:bg-[#0A84FF]/14">
                <div className="min-w-0 flex-1">
                  <p className="text-[12px] font-bold text-[#1D1D1F] dark:text-white">
                    穿透配對 {fpsUpgradeCandidateRows.length} 筆銀行「FPS」待分類紀錄
                  </p>
                  <p className="mt-0.5 text-[10.5px] leading-snug text-[#6E6E73] dark:text-[#AEAEB2]">
                    自動把帳本原有的籠統 FPS 升級為真實商戶名稱與分類，不重複扣數
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={autoPairFpsUpgrades}
                  onClick={() => setAutoPairFpsUpgrades((v) => !v)}
                  className={`relative inline-flex h-[24px] w-[42px] shrink-0 items-center rounded-full transition-colors ${
                    autoPairFpsUpgrades
                      ? 'bg-[#007AFF] dark:bg-[#0A84FF]'
                      : 'bg-[#767680]/30 dark:bg-[#39393D]'
                  }`}
                >
                  <span
                    className={`inline-block h-[20px] w-[20px] transform rounded-full bg-white shadow-xs transition-transform ${
                      autoPairFpsUpgrades ? 'translate-x-[20px]' : 'translate-x-[2px]'
                    }`}
                  />
                </button>
              </div>
            )}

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
                        className="min-w-0 max-w-[150px] rounded-xl bg-white px-2 py-1 text-[11px] font-semibold text-[#1D1D1F] dark:bg-[#1C1C1E] dark:text-white"
                      >
                        {!fpsTargetWalletId && (
                          <option value="">請選擇目標帳戶...</option>
                        )}
                        {transferCandidates.map((acc) => (
                          <option key={acc.id} value={acc.id}>
                            → {acc.name}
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
                        {c.name}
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
                {displayHkd(selectedTotalExpenseCents, hideAmounts)}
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
                      {row.txKind === 'expense'
                        ? '-'
                        : row.txKind === 'transfer'
                          ? row.transferDirection === 'in'
                            ? '⇄ +'
                            : '⇄ -'
                          : '+'}
                      {displayHkd(row.amountCents, hideAmounts)}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-1.5 pl-6">
                    <div className="flex flex-wrap items-center gap-1.5">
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
                                    ? (r.counterAccountId ?? (fpsTargetWalletId || null))
                                    : null,
                                revenueAccountId:
                                  nextKind === 'income'
                                    ? (r.revenueAccountId ??
                                      resolveRevenueAccountForIncome(r.merchantName, revenueAccounts)?.id ??
                                      null)
                                    : null,
                                unmatchedAccountHint: null,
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
                            ? row.transferDirection === 'in'
                              ? '內部轉入'
                              : '內部轉出'
                            : row.txKind === 'refund'
                              ? '退款/CR'
                              : '收入'}
                      </button>

                      {row.amountCents >= 10_000_000 && (
                        <span className="rounded-md bg-[#FF9500]/20 px-1.5 py-0.5 text-[10px] font-bold text-[#C93400] dark:text-[#FF9F0A]">
                          大額
                        </span>
                      )}
                      {row.semanticTag === 'paired_self_transfer' && (
                        <span className="rounded-md bg-[#007AFF]/14 px-1.5 py-0.5 text-[10px] font-bold text-[#007AFF] dark:text-[#64D2FF]">
                          同額互轉淨額化
                        </span>
                      )}
                      {row.semanticTag === 'topup' && (
                        <span className="rounded-md bg-[#007AFF]/14 px-1.5 py-0.5 text-[10px] font-bold text-[#007AFF] dark:text-[#64D2FF]">
                          錢包增值
                        </span>
                      )}
                      {row.semanticTag === 'atm' && (
                        <span className="rounded-md bg-[#007AFF]/14 px-1.5 py-0.5 text-[10px] font-bold text-[#007AFF] dark:text-[#64D2FF]">
                          ATM 提款
                        </span>
                      )}
                      {row.semanticTag === 'card_payment' && (
                        <span className="rounded-md bg-[#5856D6]/14 px-1.5 py-0.5 text-[10px] font-bold text-[#5856D6] dark:text-[#A5A4FF]">
                          繳付卡數
                        </span>
                      )}
                      {row.semanticTag === 'refund' && (
                        <span className="rounded-md bg-[#34C759]/14 px-1.5 py-0.5 text-[10px] font-bold text-[#248A3D] dark:text-[#30D158]">
                          退款沖銷
                        </span>
                      )}

                      {row.sourceFileName && (
                        <span className="max-w-[110px] truncate rounded-md bg-black/[0.05] px-1.5 py-0.5 text-[10px] font-medium text-[#6E6E73] dark:bg-white/[0.08] dark:text-[#AEAEB2]">
                          {row.sourceFileName}
                        </span>
                      )}
                      {row.coveredByRealMerchant && (
                        <span className="rounded-md bg-[#007AFF]/14 px-1.5 py-0.5 text-[10px] font-bold text-[#007AFF] dark:bg-[#0A84FF]/22 dark:text-[#64D2FF]">
                          已配對：{row.coveredByRealMerchant}
                        </span>
                      )}
                      {row.matchedFpsUpgradeEntryId && autoPairFpsUpgrades && (
                        <span className="rounded-md bg-[#34C759]/14 px-1.5 py-0.5 text-[10px] font-bold text-[#248A3D] dark:bg-[#30D158]/22 dark:text-[#30D158]">
                          升級原銀行 FPS
                        </span>
                      )}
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
                            {c.name}
                          </option>
                        ))}
                      </select>
                    )}

                    {row.txKind === 'income' && (
                      <select
                        value={
                          row.revenueAccountId ??
                          resolveRevenueAccountForIncome(row.merchantName, revenueAccounts)?.id ??
                          revenueAccounts[0]?.id ??
                          ''
                        }
                        onChange={(e) =>
                          setRows((prev) =>
                            prev.map((r) =>
                              r.id === row.id ? { ...r, revenueAccountId: e.target.value || null } : r,
                            ),
                          )
                        }
                        className="rounded-lg bg-[#34C759]/14 px-2 py-0.5 text-[11px] font-semibold text-[#248A3D] dark:bg-[#30D158]/20 dark:text-[#30D158]"
                      >
                        {revenueAccounts.length > 0 ? (
                          revenueAccounts.map((rev) => (
                            <option key={rev.id} value={rev.id}>
                              {rev.name}
                            </option>
                          ))
                        ) : (
                          <option value="">薪金／一般收入</option>
                        )}
                      </select>
                    )}

                    {row.txKind === 'transfer' && (
                      <select
                        value={row.counterAccountId ?? ''}
                        onChange={(e) =>
                          setRows((prev) =>
                            prev.map((r) =>
                              r.id === row.id
                                ? {
                                    ...r,
                                    counterAccountId: e.target.value || null,
                                    unmatchedAccountHint: e.target.value ? null : r.unmatchedAccountHint,
                                  }
                                : r,
                            ),
                          )
                        }
                        className="rounded-lg bg-[#007AFF]/10 px-2 py-0.5 text-[11px] font-semibold text-[#007AFF] dark:bg-[#0A84FF]/18 dark:text-[#64D2FF]"
                      >
                        {!row.counterAccountId && (
                          <option value="">請選擇目標帳戶...</option>
                        )}
                        {transferCandidates.map((acc) => (
                          <option key={acc.id} value={acc.id}>
                            {row.transferDirection === 'in' ? '轉自：' : '轉入：'}
                            {acc.name}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                </div>
              ))}
            </div>

            <div className="flex items-center justify-between gap-3 rounded-2xl border border-[#34C759]/30 bg-[#34C759]/8 px-3.5 py-2.5 dark:border-[#30D158]/28 dark:bg-[#30D158]/10">
              <div className="min-w-0 flex-1">
                <p className="flex items-center gap-1.5 text-[12px] font-bold text-[#1D1D1F] dark:text-white">
                  <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-[#34C759] dark:text-[#30D158]" />
                  <span>僅補齊歷史資料（保持現時戶口餘額不變）</span>
                </p>
                <p className="mt-0.5 text-[10.5px] leading-snug text-[#6E6E73] dark:text-[#AEAEB2]">
                  {preserveCurrentBalance
                    ? '只新增流水明細與分析圖表，自動保護並維持戶口現時結餘／欠款'
                    : '已關閉保護：每筆匯入交易將直接增減戶口現時結餘'}
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={preserveCurrentBalance}
                aria-label="僅補齊歷史資料（保持現時戶口餘額不變）"
                onClick={() => {
                  setPreserveManuallyToggled(true);
                  setPreserveCurrentBalance((v) => !v);
                }}
                className={`relative inline-flex h-[26px] w-[46px] shrink-0 items-center rounded-full transition-colors ${
                  preserveCurrentBalance
                    ? 'bg-[#34C759] dark:bg-[#30D158]'
                    : 'bg-[#767680]/30 dark:bg-[#39393D]'
                }`}
              >
                <span
                  className={`inline-block h-[22px] w-[22px] transform rounded-full bg-white shadow-xs transition-transform ${
                    preserveCurrentBalance ? 'translate-x-[22px]' : 'translate-x-[2px]'
                  }`}
                />
              </button>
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
                : hasLargeBatchWarning && confirmedLargeBatchSig === largeBatchSig
                  ? `確認無誤，仍要匯入（${selectedRows.length} 筆）`
                  : `確認匯入已選交易（${selectedRows.length} 筆）`}
            </button>
          </div>
        )}
      </div>
    </ModalSheet>
  );
}
