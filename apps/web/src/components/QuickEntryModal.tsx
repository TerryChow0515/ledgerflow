import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookmarkPlus,
  Calendar,
  Camera,
  ChevronDown,
  ChevronUp,
  ClipboardPaste,
  Delete,
  ExternalLink,
  FileText,
  Mic,
  MicOff,
  Pencil,
  Plus,
  Repeat,
  ShieldCheck,
  Sparkles,
  Split,
  Trash2,
  X,
} from 'lucide-react';
import {
  convertForeignCentsToHkdCents,
  DEFAULT_FX_RATES_TO_HKD,
  fromHkDateTimeLocalValue,
  getCurrencyInfo,
  getHkDateKey,
  isNonLiquidAssetSubType,
  normalizeTags,
  parseHkdStringToCents,
  resolveCategoryIcon,
  SUPPORTED_CURRENCIES,
  toHkDateTimeLocalValue,
  type AccountDto,
  type AiTransactionDraftItemDto,
  type EnvelopeDto,
  type JournalEntryDto,
  type QuickTemplateDto,
  type ReceiptOcrBatchItemDto,
  type ReceiptOcrDraftDto,
} from '@ledgerflow/shared';
import { api } from '../lib/api';
import { EntityIcon, TEMPLATE_ICON_OPTIONS, VectorIconPicker } from './EntityIcon';
import {
  formatBpsAsPercent,
  recommendBestCardForExpense,
} from '../lib/hk-card-rewards';
import { rankCreditCardsByGracePeriod } from '../lib/card-grace-period';
import { findPotentialDuplicateForDraft } from '../lib/duplicate-entries';
import { findFpsPassThroughMatches } from '../lib/fps-passthrough';
import { readHomeGpuOcrConfig } from '../lib/home-gpu-ocr';
import {
  getOcrRoutingMode,
  learnOcrRuleFromUserCorrection,
  setOcrRoutingMode,
  type OcrRoutingMode,
} from '../lib/ocr-template-learning';
import { suggestFromMerchantHistory } from '../lib/merchant-history-suggest';
import {
  BYOK_PROVIDER_PRESETS,
  readByokAiSettingsSync,
  saveByokAiSettings,
} from '../lib/byok-ai';
import {
  deleteLocalReceipt,
  getActiveLedgerId,
  loadVault,
  nextUuid,
  toEpochMs,
  type LedgerVaultData,
} from '../lib/local-engine/vault-store';
import {
  evaluateCalculatorExpression,
  formatCalculatorExpressionWithCommas,
  hasCalculatorOperator,
  hasExcessDecimalPrecision,
} from '../lib/calculator';
import { compressReceiptImage } from '../lib/image';
import { captureReceiptNativeFile, isNativeApp, triggerHaptic } from '../lib/native';
import { displayHkd, maskAmountsInText, usePrivacyMode } from '../lib/privacy';
import { prepareQuickEntrySubmission } from '../lib/quick-entry-draft';
import {
  extractRecentFrequentMerchants,
  parsePastedQuickEntryText,
} from '../lib/quick-paste-draft';
import { useToast } from '../lib/useToast';
import { parseCantoneseVoiceInput } from '../lib/voice';
import { ModalSheet } from './ModalSheet';
import { ReceiptOcrPreview } from './ReceiptOcrPreview';
import { TagInput } from './TagInput';
import {
  createAaDraftRow,
  QuickEntryAaSection,
  type AaDraftRow,
} from './quick-entry/QuickEntryAaSection';

type EntryTabKind = 'expense' | 'transfer' | 'refund' | 'income';
type DatePreset = 'today' | 'yesterday' | 'custom';

interface SplitRowDraft {
  id: string;
  expenseAccountId: string;
  amountStr: string;
  note: string;
}

interface QuickEntryModalProps {
  open: boolean;
  onClose: () => void;
  onSuccess: () => void;
  onCreated?: (entry: JournalEntryDto) => void;
  assetAccounts: AccountDto[];
  liabilityAccounts: AccountDto[];
  expenseAccounts: AccountDto[];
  revenueAccounts: AccountDto[];
  envelopes: EnvelopeDto[];
  templates?: QuickTemplateDto[];
  onTemplatesChanged?: () => void;
  initialDraft?: AiTransactionDraftItemDto | null;
  availableTags?: string[];
  autoTriggerReceipt?: boolean;
  initialOcrFiles?: File[] | null;
  onInitialOcrFilesConsumed?: () => void;
}

const LAST_ACCOUNT_STORAGE_KEY = 'ledgerflow-last-account-id';

const TABS: Array<{ kind: EntryTabKind; label: string }> = [
  { kind: 'expense', label: '支出' },
  { kind: 'transfer', label: '轉帳還卡數' },
  { kind: 'refund', label: 'AA 退款' },
  { kind: 'income', label: '收入' },
];

const KEYPAD_ROWS: string[][] = [
  ['7', '8', '9', '÷'],
  ['4', '5', '6', '×'],
  ['1', '2', '3', '-'],
  ['00', '0', '.', '+'],
];

function readSavedLastAccountId(): string | null {
  try {
    return (
      window.localStorage.getItem(`${LAST_ACCOUNT_STORAGE_KEY}:${getActiveLedgerId()}`) ??
      window.localStorage.getItem(LAST_ACCOUNT_STORAGE_KEY)
    );
  } catch {
    return null;
  }
}

function saveLastAccountId(id: string): void {
  if (!id) return;
  try {
    window.localStorage.setItem(`${LAST_ACCOUNT_STORAGE_KEY}:${getActiveLedgerId()}`, id);
  } catch {
    // 忽略隱私瀏覽模式儲存失敗
  }
}

function centsToInputStr(cents: number): string {
  const abs = Math.abs(Math.trunc(cents));
  const major = Math.floor(abs / 100);
  const minor = abs % 100;
  return minor === 0 ? String(major) : `${major}.${String(minor).padStart(2, '0')}`;
}

function makeSplitDraftId(): string {
  return `sp_${Math.random().toString(36).slice(2, 9)}`;
}

export function QuickEntryModal({
  open,
  onClose,
  onSuccess,
  onCreated,
  assetAccounts,
  liabilityAccounts,
  expenseAccounts,
  revenueAccounts,
  envelopes,
  templates = [],
  onTemplatesChanged,
  initialDraft = null,
  availableTags = [],
  autoTriggerReceipt = false,
  initialOcrFiles = null,
  onInitialOcrFilesConsumed,
}: QuickEntryModalProps) {
  const [txKind, setTxKind] = useState<EntryTabKind>('expense');
  const [expr, setExpr] = useState('');
  const [merchantName, setMerchantName] = useState('');
  const [note, setNote] = useState('');
  const [showNoteInput, setShowNoteInput] = useState(false);
  const [accountId, setAccountId] = useState('');
  const [counterAccountId, setCounterAccountId] = useState('');
  const [expenseAccountId, setExpenseAccountId] = useState('');
  const [revenueAccountId, setRevenueAccountId] = useState('');
  const [includeInBudget, setIncludeInBudget] = useState(true);
  const [continuousMode, setContinuousMode] = useState(false);

  const [datePreset, setDatePreset] = useState<DatePreset>('today');
  const [customDateTimeLocal, setCustomDateTimeLocal] = useState('');

  // 外幣與即時匯率狀態
  const [currency, setCurrency] = useState<string>('HKD');
  const [fxRates, setFxRates] = useState<Record<string, number>>(DEFAULT_FX_RATES_TO_HKD);
  const [fxRateText, setFxRateText] = useState<string>('1');
  const fxLoadedRef = useRef(false);

  // 收據圖片與 AI 讀單狀態
  const [receiptKey, setReceiptKey] = useState<string | null>(null);
  const [receiptPreviewUrl, setReceiptPreviewUrl] = useState<string | null>(null);
  const [uploadingReceipt, setUploadingReceipt] = useState(false);
  const [parsingOcr, setParsingOcr] = useState(false);
  const [ocrProgressText, setOcrProgressText] = useState<string | null>(null);
  const [ocrDraft, setOcrDraft] = useState<ReceiptOcrDraftDto | null>(null);
  const [ocrRoutingMode, setOcrRoutingModeState] = useState<OcrRoutingMode>(() =>
    getOcrRoutingMode(),
  );
  const appliedOcrDraftRef = useRef<ReceiptOcrDraftDto | null>(null);
  const appliedOcrBaselineRef = useRef<{
    rawMerchantName: string;
    expenseAccountId: string | null;
    accountId: string | null;
    bankHint: string | null;
  } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const ocrFileInputRef = useRef<HTMLInputElement | null>(null);
  const ephemeralReceiptKeysRef = useRef<string[]>([]);

  const cleanupEphemeralReceipts = (keepKeys?: Iterable<string>) => {
    const keep = new Set(keepKeys ?? []);
    const pending = ephemeralReceiptKeysRef.current;
    if (pending.length === 0) return;
    const remaining: string[] = [];
    for (const k of pending) {
      if (keep.has(k)) {
        remaining.push(k);
      } else {
        void deleteLocalReceipt(k).catch(() => false);
      }
    }
    ephemeralReceiptKeysRef.current = remaining;
  };

  // 拆帳狀態
  const [splitMode, setSplitMode] = useState(false);
  const [splitRows, setSplitRows] = useState<SplitRowDraft[]>([]);

  // v1.6: 標籤與 AA 待收款草稿狀態；v3.1: 保養期（月數）
  const [tags, setTags] = useState<string[]>([]);
  const [aaOpen, setAaOpen] = useState(false);
  const [aaDraftRows, setAaDraftRows] = useState<AaDraftRow[]>([]);
  const [warrantyMonths, setWarrantyMonths] = useState<number | null>(null);
  const [preserveCurrentBalance, setPreserveCurrentBalance] = useState(false);
  const [showInlineByokSetup, setShowInlineByokSetup] = useState(false);
  const [inlineApiKey, setInlineApiKey] = useState('');
  const [savingInlineKey, setSavingInlineKey] = useState(false);
  const [pastePanelOpen, setPastePanelOpen] = useState(false);
  const [pasteInputText, setPasteInputText] = useState('');
  const [pastingBusy, setPastingBusy] = useState(false);
  const pasteInputRef = useRef<HTMLInputElement | null>(null);
  const autoReceiptTriggeredRef = useRef(false);

  useEffect(() => {
    if (!open) {
      autoReceiptTriggeredRef.current = false;
      setWarrantyMonths(null);
      setPastePanelOpen(false);
      setPasteInputText('');
      return;
    }
    if (autoTriggerReceipt && !autoReceiptTriggeredRef.current) {
      autoReceiptTriggeredRef.current = true;
      const timer = window.setTimeout(() => {
        void handleReceiptButtonClick();
      }, 240);
      return () => window.clearTimeout(timer);
    }
  }, [autoTriggerReceipt, open]);

  const [submitting, setSubmitting] = useState(false);
  const [hideAmounts] = usePrivacyMode();
  const [blurReceiptPreview, setBlurReceiptPreview] = useState(false);
  const [revealAppliedAmount, setRevealAppliedAmount] = useState(false);
  const [pendingGuardConfirm, setPendingGuardConfirm] = useState<{
    keepOpen: boolean;
    amountCents: number;
    dateKey: string;
    isLarge: boolean;
    isFuture: boolean;
  } | null>(null);
  const [vaultSnapshot, setVaultSnapshot] = useState<LedgerVaultData | null>(null);
  const [savingTemplate, setSavingTemplate] = useState(false);
  const [manageTemplatesMode, setManageTemplatesMode] = useState(false);
  const [tplEditorOpen, setTplEditorOpen] = useState(false);
  const [editingTplId, setEditingTplId] = useState<string | null>(null);
  const [tplDraftTitle, setTplDraftTitle] = useState('');
  const [tplDraftAmount, setTplDraftAmount] = useState('');
  const [tplDraftIcon, setTplDraftIcon] = useState('zap');
  const [showMoreOptions, setShowMoreOptions] = useState(false);
  const [listening, setListening] = useState(false);
  const { toast, showToast: showBriefToast, clearToast } = useToast(2200);
  const [error, setError] = useState<string | null>(null);

  const longPressTimer = useRef<number | null>(null);
  const didLongPress = useRef(false);
  const recognitionRef = useRef<any>(null);

  const paymentAccounts = useMemo(
    () => [...assetAccounts, ...liabilityAccounts],
    [assetAccounts, liabilityAccounts],
  );
  const visibleExpenseAccounts = useMemo(
    () => expenseAccounts.filter((a) => a.name !== '待分類'),
    [expenseAccounts],
  );
  const duplicateTemplateIds = useMemo(() => {
    const seen = new Set<string>();
    const dups: string[] = [];
    for (const tpl of templates) {
      const key = `${tpl.txKind}::${tpl.title.trim().toLowerCase()}`;
      if (seen.has(key)) dups.push(tpl.id);
      else seen.add(key);
    }
    return dups;
  }, [templates]);

  const iconByAccountId = useMemo(() => {
    const map = new Map<string, string>();
    for (const env of envelopes) {
      map.set(env.expenseAccountId, env.icon);
    }
    return map;
  }, [envelopes]);

  // v4.5: 追蹤用戶是否手動改過帳戶／分類，避免本機歷史智能預選覆蓋手動選擇
  const manualAccountOverrideRef = useRef(false);
  const manualCategoryOverrideRef = useRef(false);

  // 自動釋放暫存收據預覽 ObjectURL（替換、移除或元件卸載時）
  useEffect(() => {
    const currentUrl = receiptPreviewUrl;
    return () => {
      if (currentUrl) {
        URL.revokeObjectURL(currentUrl);
      }
    };
  }, [receiptPreviewUrl]);

  // 元件卸載時清除任何未入帳的暫存 OCR／收據圖片，避免孤兒收據殘留
  useEffect(() => {
    return () => {
      cleanupEphemeralReceipts();
    };
  }, []);

  // (a) 開啟彈窗時重設或套用 AI 草稿
  useEffect(() => {
    if (!open) {
      recognitionRef.current?.stop?.();
      setListening(false);
      cleanupEphemeralReceipts();
      return;
    }

    setError(null);
    setPendingGuardConfirm(null);
    setRevealAppliedAmount(false);
    setManageTemplatesMode(false);
    setTplEditorOpen(false);
    setEditingTplId(null);
    setShowMoreOptions(false);
    clearToast();
    setOcrDraft(null);
    setParsingOcr(false);
    setReceiptKey(null);
    setReceiptPreviewUrl(null);
    setPreserveCurrentBalance(false);
    setShowInlineByokSetup(false);
    setInlineApiKey('');
    manualAccountOverrideRef.current = Boolean(initialDraft?.accountId);
    manualCategoryOverrideRef.current = Boolean(initialDraft?.expenseAccountId);
    setRevenueAccountId(revenueAccounts[0]?.id ?? '');
    void loadVault().then(setVaultSnapshot).catch(() => null);

    if (initialDraft) {
      const draftCurrency = initialDraft.originalCurrency || 'HKD';
      const draftIsForeign = draftCurrency !== 'HKD';
      const draftInputCents =
        draftIsForeign && initialDraft.originalAmountCents && initialDraft.originalAmountCents > 0
          ? initialDraft.originalAmountCents
          : initialDraft.amountCents;
      const draftSplits = Array.isArray(initialDraft.splits) ? initialDraft.splits : [];
      const hasDraftSplits =
        !draftIsForeign &&
        draftSplits.length >= 2 &&
        (initialDraft.txKind === 'expense' || initialDraft.txKind === 'refund');

      setTxKind(initialDraft.txKind);
      setCurrency(draftCurrency);
      setFxRateText(
        draftIsForeign
          ? String(
              initialDraft.fxRate > 0
                ? initialDraft.fxRate
                : getCurrencyInfo(draftCurrency).defaultRateToHkd,
            )
          : '1',
      );
      setExpr(draftInputCents > 0 ? centsToInputStr(draftInputCents) : '');
      setMerchantName(initialDraft.merchantName || '');
      setNote(initialDraft.note ?? '');
      setShowNoteInput(Boolean(initialDraft.note));
      setIncludeInBudget(!initialDraft.excludeFromBudget);
      setDatePreset('custom');
      setCustomDateTimeLocal(
        toHkDateTimeLocalValue(initialDraft.occurredAt || new Date().toISOString()),
      );
      setAccountId(initialDraft.accountId || '');
      setCounterAccountId(initialDraft.counterAccountId ?? '');
      setExpenseAccountId(initialDraft.expenseAccountId ?? '');
      setTags(normalizeTags(initialDraft.tags));
      setAaOpen(false);
      setAaDraftRows([]);

      if (hasDraftSplits) {
        setSplitMode(true);
        setSplitRows(
          draftSplits.map((s) => ({
            id: makeSplitDraftId(),
            expenseAccountId: s.expenseAccountId,
            amountStr: centsToInputStr(s.amountCents),
            note: s.note ?? '',
          })),
        );
      } else {
        setSplitMode(false);
        setSplitRows([]);
      }
      return;
    }

    setTxKind('expense');
    setExpr('');
    setMerchantName('');
    setNote('');
    setShowNoteInput(false);
    setIncludeInBudget(true);
    setDatePreset('today');
    setCustomDateTimeLocal(toHkDateTimeLocalValue(new Date().toISOString()));
    setCurrency('HKD');
    setFxRateText('1');
    setSplitMode(false);
    setSplitRows([]);
    setTags([]);
    setAaOpen(false);
    setAaDraftRows([]);
    setAccountId('');
    setCounterAccountId('');
    setExpenseAccountId('');
  }, [open, initialDraft, clearToast]);

  function handleSwitchTxKind(nextKind: EntryTabKind) {
    if (nextKind === txKind) return;
    manualAccountOverrideRef.current = false;
    manualCategoryOverrideRef.current = false;
    setTxKind(nextKind);
    setError(null);
    setPendingGuardConfirm(null);
    setRevealAppliedAmount(false);
    setManageTemplatesMode(false);
    setTplEditorOpen(false);
    setEditingTplId(null);
    setShowMoreOptions(false);
    clearToast();
    setOcrDraft(null);
    setPreserveCurrentBalance(false);
    setSplitMode(false);
    setSplitRows([]);
    setAaOpen(false);
    setAaDraftRows([]);

    const savedId = readSavedLastAccountId();
    const firstLiquidAsset =
      assetAccounts.find((a) => !isNonLiquidAssetSubType(a.subType))?.id ?? '';
    const firstAsset = firstLiquidAsset || assetAccounts[0]?.id || '';
    const firstLiability = liabilityAccounts[0]?.id ?? '';
    if (nextKind === 'income') {
      const keepAsset = Boolean(accountId && assetAccounts.some((a) => a.id === accountId));
      const nextAsset = keepAsset
        ? accountId
        : savedId && assetAccounts.some((a) => a.id === savedId)
          ? savedId
          : firstAsset;
      setAccountId(nextAsset);
      setCounterAccountId('');
      setRevenueAccountId((prev) =>
        prev && revenueAccounts.some((r) => r.id === prev)
          ? prev
          : (revenueAccounts[0]?.id ?? ''),
      );
    } else if (nextKind === 'transfer') {
      const keepPay = Boolean(accountId && paymentAccounts.some((a) => a.id === accountId));
      const nextFrom = keepPay ? accountId : firstAsset || firstLiability;
      setAccountId(nextFrom);
      const nextTo =
        paymentAccounts.find((a) => a.id !== nextFrom && a.kind === 'liability')?.id ??
        paymentAccounts.find((a) => a.id !== nextFrom)?.id ??
        '';
      setCounterAccountId(nextTo);
    } else if (!accountId || !paymentAccounts.some((a) => a.id === accountId)) {
      setAccountId(firstAsset || firstLiability);
      setCounterAccountId('');
    }
  }

  // (b) 當帳戶／分類資料載入或切換帳本後，嚴格校驗所選 ID 是否存在於當前帳本有效清單，避免 HTML <select> 視覺顯示首項但提交失效舊 ID
  useEffect(() => {
    if (!open) return;

    const savedId = readSavedLastAccountId();
    const allPayment = [...assetAccounts, ...liabilityAccounts];
    const nonPendingExpenses = expenseAccounts.filter((a) => a.name !== '待分類');
    const firstLiquidAsset =
      assetAccounts.find((a) => !isNonLiquidAssetSubType(a.subType))?.id ?? '';
    const firstAsset = firstLiquidAsset || assetAccounts[0]?.id || '';
    const firstLiability = liabilityAccounts[0]?.id ?? '';
    const firstExpense = nonPendingExpenses[0]?.id ?? expenseAccounts[0]?.id ?? '';

    const isValidPayment = (id: string) => Boolean(id && allPayment.some((a) => a.id === id));
    const isValidAsset = (id: string) => Boolean(id && assetAccounts.some((a) => a.id === id));
    const isValidExpense = (id: string) => Boolean(id && expenseAccounts.some((a) => a.id === id));

    const hasSavedInPayment = Boolean(savedId && isValidPayment(savedId));
    const hasSavedInAsset = Boolean(savedId && isValidAsset(savedId));

    if (txKind === 'expense') {
      const defaultAcc = hasSavedInPayment ? savedId! : firstAsset || firstLiability;
      if (defaultAcc) setAccountId((prev) => (isValidPayment(prev) ? prev : defaultAcc));
      if (firstExpense) setExpenseAccountId((prev) => (isValidExpense(prev) ? prev : firstExpense));
    } else if (txKind === 'transfer') {
      const nextFrom = hasSavedInAsset ? savedId! : firstAsset || firstLiability;
      const resolvedFrom = isValidPayment(accountId) ? accountId : nextFrom;
      if (nextFrom && !isValidPayment(accountId)) {
        setAccountId(nextFrom);
      }
      const nextTo =
        allPayment.find((a) => a.id !== resolvedFrom && a.kind === 'liability')?.id ??
        allPayment.find((a) => a.id !== resolvedFrom)?.id ??
        '';
      if (nextTo) {
        setCounterAccountId((prev) =>
          isValidPayment(prev) && prev !== resolvedFrom ? prev : nextTo,
        );
      }
    } else if (txKind === 'refund') {
      const defaultRefundAcc =
        assetAccounts.find((a) => a.name.toLowerCase().includes('payme'))?.id ??
        (hasSavedInPayment ? savedId! : firstAsset || firstLiability);
      if (defaultRefundAcc) {
        setAccountId((prev) => (isValidPayment(prev) ? prev : defaultRefundAcc));
      }
      if (firstExpense) setExpenseAccountId((prev) => (isValidExpense(prev) ? prev : firstExpense));
    } else {
      const defaultIncomeAcc = hasSavedInAsset ? savedId! : firstAsset;
      if (defaultIncomeAcc) setAccountId((prev) => (isValidAsset(prev) ? prev : defaultIncomeAcc));
      if (revenueAccounts.length > 0) {
        setRevenueAccountId((prev) =>
          prev && revenueAccounts.some((r) => r.id === prev)
            ? prev
            : (revenueAccounts[0]?.id ?? ''),
        );
      }
    }
  }, [open, txKind, accountId, assetAccounts, liabilityAccounts, expenseAccounts, revenueAccounts]);

  // 切換至外幣時才惰性拉取最新參考匯率（避免平時多打請求）
  async function handleCurrencyChange(nextCode: string) {
    setCurrency(nextCode);
    setError(null);
    if (nextCode === 'HKD') {
      setFxRateText('1');
      return;
    }
    setSplitMode(false); // 外幣模式使用單一分類更清晰
    const initialRate = fxRates[nextCode] ?? getCurrencyInfo(nextCode).defaultRateToHkd;
    setFxRateText(String(initialRate));

    if (!fxLoadedRef.current) {
      fxLoadedRef.current = true;
      try {
        const res = await api.getFxRates();
        setFxRates(res.ratesToHkd);
        const liveRate = res.ratesToHkd[nextCode];
        if (liveRate && liveRate > 0) {
          setFxRateText(String(liveRate));
        }
      } catch {
        // 離線維持內建參考匯率
      }
    }
  }

  if (!open) return null;

  const isForeign = currency !== 'HKD';
  const curInfo = getCurrencyInfo(currency);
  const parsedFxRate = Number(fxRateText);
  const validFxRate = isForeign && Number.isFinite(parsedFxRate) && parsedFxRate > 0 ? parsedFxRate : 1;

  const evalValue = evaluateCalculatorExpression(expr);
  const enteredCents =
    evalValue !== null && evalValue > 0
      ? (() => {
          try {
            return parseHkdStringToCents(evalValue);
          } catch {
            return null;
          }
        })()
      : null;

  const convertedHkdCents =
    enteredCents !== null
      ? isForeign
        ? (() => {
            try {
              return convertForeignCentsToHkdCents(enteredCents, validFxRate);
            } catch {
              return null;
            }
          })()
        : enteredCents
      : null;

  const showEvalPreview = hasCalculatorOperator(expr) && enteredCents !== null && !isForeign;

  const parsedSplitAmounts = splitRows.map((r) => {
    const trimmed = r.amountStr.trim();
    if (!trimmed) return 0;
    try {
      const c = parseHkdStringToCents(trimmed);
      return c > 0 ? c : 0;
    } catch {
      return -1;
    }
  });
  const hasInvalidSplitRow = parsedSplitAmounts.some((v) => v < 0);
  const splitSumCents = parsedSplitAmounts.reduce((sum, v) => sum + (v > 0 ? v : 0), 0);
  const effectiveTargetCents =
    enteredCents ?? (splitMode && splitSumCents > 0 ? splitSumCents : 0);
  const splitDiffCents = effectiveTargetCents - splitSumCents;

  // v4.7: 記帳／掃描收據前即時偵測 24 小時內同金額同帳戶（或同日同金額）重複付款
  const possibleDuplicate = useMemo(() => {
    if (!vaultSnapshot || txKind !== 'expense' || isForeign || effectiveTargetCents <= 0) {
      return null;
    }
    let draftIso = new Date().toISOString();
    if (datePreset === 'yesterday') {
      draftIso = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    } else if (datePreset === 'custom' && customDateTimeLocal) {
      try {
        draftIso = fromHkDateTimeLocalValue(customDateTimeLocal);
      } catch {
        // fallback to now
      }
    }
    return findPotentialDuplicateForDraft(vaultSnapshot.entries, {
      txKind,
      amountCents: effectiveTargetCents,
      accountId,
      occurredAtIso: draftIso,
    });
  }, [vaultSnapshot, txKind, isForeign, effectiveTargetCents, accountId, datePreset, customDateTimeLocal]);

  async function handleMergeIntoExistingDuplicate() {
    if (!possibleDuplicate || submitting || uploadingReceipt) return;
    setError(null);
    setSubmitting(true);
    try {
      const typedMerchant = merchantName.trim();
      const nextMerchant =
        typedMerchant && typedMerchant.length > possibleDuplicate.merchantName.trim().length
          ? typedMerchant
          : possibleDuplicate.merchantName;
      const mergedNote = note.trim()
        ? possibleDuplicate.note
          ? `${possibleDuplicate.note} · ${note.trim()}`.slice(0, 240)
          : note.trim()
        : possibleDuplicate.note;

      await api.updateTransaction(possibleDuplicate.id, {
        merchantName: nextMerchant,
        receiptKey: receiptKey ?? possibleDuplicate.receiptKey ?? undefined,
        note: mergedNote ?? undefined,
      });
      triggerHaptic('success');
      onSuccess();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '合併至原記錄失敗');
    } finally {
      setSubmitting(false);
    }
  }

  function handleApplyTemplate(tpl: QuickTemplateDto) {
    setError(null);
    if (tpl.txKind !== txKind) {
      setTxKind(tpl.txKind);
    }
    setCurrency('HKD');
    setFxRateText('1');
    setSplitMode(false);
    setMerchantName(tpl.merchantName);
    setIncludeInBudget(!tpl.excludeFromBudget);
    if (tpl.note) {
      setNote(tpl.note);
      setShowNoteInput(true);
    } else {
      setNote('');
      setShowNoteInput(false);
    }
    if (tpl.amountCents && tpl.amountCents > 0) {
      setExpr(centsToInputStr(tpl.amountCents));
    }
    const allowedTplAccounts = tpl.txKind === 'income' ? assetAccounts : paymentAccounts;
    if (tpl.accountId && allowedTplAccounts.some((a) => a.id === tpl.accountId)) {
      manualAccountOverrideRef.current = true;
      setAccountId(tpl.accountId);
    }
    if (tpl.counterAccountId && paymentAccounts.some((a) => a.id === tpl.counterAccountId)) {
      setCounterAccountId(tpl.counterAccountId);
    }
    if (tpl.expenseAccountId && visibleExpenseAccounts.some((c) => c.id === tpl.expenseAccountId)) {
      manualCategoryOverrideRef.current = true;
      setExpenseAccountId(tpl.expenseAccountId);
    }
    showBriefToast(`已套用範本「${tpl.title}」`);
  }

  function openCreateTemplateEditor() {
    setError(null);
    const cat = visibleExpenseAccounts.find((c) => c.id === expenseAccountId);
    const defaultTitle = (merchantName.trim() || cat?.name || '常用記帳').slice(0, 20);
    const defaultIcon =
      txKind === 'transfer'
        ? 'card'
        : txKind === 'income'
          ? 'salary'
          : (cat && (iconByAccountId.get(cat.id) || cat.icon)) || 'zap';
    setEditingTplId(null);
    setTplDraftTitle(defaultTitle);
    setTplDraftAmount(
      !isForeign && enteredCents && enteredCents > 0 ? centsToInputStr(enteredCents) : '',
    );
    setTplDraftIcon(defaultIcon);
    setTplEditorOpen(true);
  }

  function openEditTemplateEditor(tpl: QuickTemplateDto) {
    setError(null);
    setEditingTplId(tpl.id);
    setTplDraftTitle(tpl.title);
    setTplDraftAmount(tpl.amountCents && tpl.amountCents > 0 ? centsToInputStr(tpl.amountCents) : '');
    setTplDraftIcon(tpl.icon || 'zap');
    setTplEditorOpen(true);
  }

  async function handleCommitTemplateEditor() {
    setError(null);
    const title = tplDraftTitle.trim().slice(0, 24);
    if (!title) {
      setError('請輸入範本名稱');
      return;
    }
    let amountCents: number | null = null;
    if (tplDraftAmount.trim()) {
      try {
        amountCents = parseHkdStringToCents(tplDraftAmount.trim());
        if (amountCents <= 0) throw new Error('預設金額須大於 HK$0.00（或留空）');
      } catch (err) {
        setError(err instanceof Error ? err.message : '預設金額格式無效');
        return;
      }
    }
    const icon = tplDraftIcon.trim() || 'zap';

    setSavingTemplate(true);
    try {
      if (editingTplId) {
        await api.updateTemplate(editingTplId, {
          title,
          icon,
          merchantName: title,
          amountCents,
        });
        showBriefToast(`已更新範本「${title}」`);
      } else {
        const existingSame = templates.find(
          (t) => t.txKind === txKind && t.title.trim().toLowerCase() === title.toLowerCase(),
        );
        if (existingSame) {
          await api.updateTemplate(existingSame.id, {
            title,
            icon,
            merchantName: title,
            amountCents,
            accountId: accountId || null,
            counterAccountId: txKind === 'transfer' ? counterAccountId || null : null,
            expenseAccountId:
              txKind === 'expense' || txKind === 'refund' ? expenseAccountId || null : null,
            note: note.trim() ? note.trim() : null,
            excludeFromBudget: !includeInBudget,
          });
          showBriefToast(`已更新同名範本「${title}」`);
        } else {
          await api.createTemplate({
            title,
            icon,
            txKind,
            merchantName: title,
            amountCents,
            accountId: accountId || null,
            counterAccountId: txKind === 'transfer' ? counterAccountId || null : null,
            expenseAccountId:
              txKind === 'expense' || txKind === 'refund' ? expenseAccountId || null : null,
            note: note.trim() ? note.trim() : null,
            excludeFromBudget: !includeInBudget,
          });
          showBriefToast(`已儲存常用範本「${title}」`);
        }
      }
      setTplEditorOpen(false);
      setEditingTplId(null);
      onTemplatesChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : '儲存範本失敗');
    } finally {
      setSavingTemplate(false);
    }
  }

  async function handleDeleteTemplateById(tpl: QuickTemplateDto) {
    setError(null);
    setSavingTemplate(true);
    try {
      await api.deleteTemplate(tpl.id);
      if (editingTplId === tpl.id) {
        setTplEditorOpen(false);
        setEditingTplId(null);
      }
      onTemplatesChanged?.();
      showBriefToast(`已刪除範本「${tpl.title}」`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '刪除範本失敗');
    } finally {
      setSavingTemplate(false);
    }
  }

  async function handleDeduplicateTemplates() {
    if (duplicateTemplateIds.length === 0) return;
    setError(null);
    setSavingTemplate(true);
    try {
      for (const id of duplicateTemplateIds) {
        await api.deleteTemplate(id);
      }
      onTemplatesChanged?.();
      showBriefToast(`已清理 ${duplicateTemplateIds.length} 個重複範本`);
      setManageTemplatesMode(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : '清理重複範本失敗');
    } finally {
      setSavingTemplate(false);
    }
  }

  async function processSelectedReceiptFile(file: File) {
    setError(null);
    setOcrDraft(null);
    setUploadingReceipt(true);
    try {
      const compressed = await compressReceiptImage(file);
      const res = await api.uploadReceipt(compressed);
      ephemeralReceiptKeysRef.current.push(res.receiptKey);
      setReceiptKey(res.receiptKey);
      setReceiptPreviewUrl(URL.createObjectURL(compressed));
      triggerHaptic('success');
      showBriefToast('收據已附加 — 點「一鍵讀單」即可自動辨識金額與商戶');
    } catch (err) {
      setError(err instanceof Error ? err.message : '儲存收據圖片失敗');
    } finally {
      setUploadingReceipt(false);
    }
  }

  async function handleReceiptButtonClick() {
    if (uploadingReceipt || parsingOcr) return;
    if (isNativeApp()) {
      try {
        const nativeFile = await captureReceiptNativeFile();
        if (nativeFile) {
          await processSelectedReceiptFile(nativeFile);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if (!msg.toLowerCase().includes('cancel')) {
          setError(msg || '無法開啟原生相機');
        }
      }
      return;
    }
    fileInputRef.current?.click();
  }

  async function handleReceiptFileSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    await processSelectedReceiptFile(file);
  }

  async function runOcrForReceiptKey(targetKey: string, overrideMode?: OcrRoutingMode) {
    setError(null);
    setParsingOcr(true);
    setOcrProgressText('正在準備讀單...');
    try {
      const activeMode = overrideMode ?? ocrRoutingMode;
      const draft = await api.parseReceiptOcr(targetKey, {
        routingMode: activeMode,
        onProgress: (msg) => setOcrProgressText(msg),
      });
      setOcrDraft(draft);
      triggerHaptic('success');
      showBriefToast(
        draft.ocrEngine === 'local_ocr'
          ? '本機離線讀單完成（免 Key），請確認草稿'
          : 'AI 讀單完成，請確認草稿內容',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : '讀單識別失敗，請手動輸入或重試');
    } finally {
      setParsingOcr(false);
      setOcrProgressText(null);
    }
  }

  async function processSelectedOcrFiles(files: File[]) {
    if (files.length === 0) return;
    setError(null);
    setOcrDraft(null);

    if (files.length === 1) {
      const file = files[0]!;
      setUploadingReceipt(true);
      try {
        const compressed = await compressReceiptImage(file);
        const res = await api.uploadReceipt(compressed);
        ephemeralReceiptKeysRef.current.push(res.receiptKey);
        setReceiptKey(res.receiptKey);
        setReceiptPreviewUrl(URL.createObjectURL(compressed));
        setUploadingReceipt(false);
        await runOcrForReceiptKey(res.receiptKey);
      } catch (err) {
        setUploadingReceipt(false);
        setError(err instanceof Error ? err.message : '上傳收據或讀單失敗');
      }
      return;
    }

    // v8.0: 多張收據／截圖一次過排隊壓縮、上傳與批次讀單
    setParsingOcr(true);
    try {
      const mergedItems: ReceiptOcrBatchItemDto[] = [];
      let firstReceiptKey = '';
      let firstAccountHint: string | null = null;
      let usedEngine: ReceiptOcrDraftDto['ocrEngine'] = 'local_ocr';

      for (let i = 0; i < files.length; i++) {
        const f = files[i]!;
        setOcrProgressText(`正在處理第 ${i + 1} / ${files.length} 張收據圖片...`);
        const compressed = await compressReceiptImage(f);
        const uploaded = await api.uploadReceipt(compressed);
        ephemeralReceiptKeysRef.current.push(uploaded.receiptKey);
        if (!firstReceiptKey) {
          firstReceiptKey = uploaded.receiptKey;
          setReceiptKey(uploaded.receiptKey);
          setReceiptPreviewUrl(URL.createObjectURL(compressed));
        }
        const draft = await api.parseReceiptOcr(uploaded.receiptKey, {
          onProgress: (msg) => setOcrProgressText(`(${i + 1}/${files.length}) ${msg}`),
        });
        if (draft.ocrEngine === 'byok_ai') usedEngine = 'byok_ai';
        if (!firstAccountHint && draft.accountHint) firstAccountHint = draft.accountHint;

        if (draft.batchItems && draft.batchItems.length >= 2) {
          for (const b of draft.batchItems) {
            mergedItems.push({
              ...b,
              receiptKey: b.receiptKey ?? uploaded.receiptKey,
              sourceLabel: f.name,
            });
          }
        } else {
          mergedItems.push({
            merchantName: draft.merchantName,
            occurredAt: draft.occurredAt,
            amountCents: draft.amountCents,
            txKind: 'expense',
            suggestedExpenseAccountId: draft.suggestedExpenseAccountId,
            suggestedExpenseAccountName: draft.suggestedExpenseAccountName,
            isPaymentNotice: false,
            receiptKey: uploaded.receiptKey,
            sourceLabel: f.name,
            note: draft.note,
          });
        }
      }

      if (mergedItems.length > 0) {
        const primary = mergedItems[0]!;
        setOcrDraft({
          receiptKey: firstReceiptKey,
          receiptType: 'general',
          merchantName: primary.merchantName,
          occurredAt: primary.occurredAt,
          originalCurrency: 'HKD',
          originalAmountCents: primary.amountCents,
          fxRate: 1,
          amountCents: primary.amountCents,
          suggestedExpenseAccountId: primary.suggestedExpenseAccountId,
          suggestedExpenseAccountName: primary.suggestedExpenseAccountName,
          suggestedSplits: [],
          batchItems: mergedItems,
          accountHint: firstAccountHint,
          ocrEngine: usedEngine,
          note: `一次過批次讀單共 ${files.length} 張圖片（${mergedItems.length} 筆交易）`,
          confidence: 'high',
          warnings: [],
        });
        triggerHaptic('success');
        showBriefToast(`已完成 ${files.length} 張圖片批次讀單（共 ${mergedItems.length} 筆）`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '批次讀單失敗');
    } finally {
      setUploadingReceipt(false);
      setParsingOcr(false);
      setOcrProgressText(null);
    }
  }

  useEffect(() => {
    if (!open || !initialOcrFiles || initialOcrFiles.length === 0) return;
    const imgs = initialOcrFiles.filter((f) => f.type.startsWith('image/'));
    onInitialOcrFilesConsumed?.();
    if (imgs.length > 0) {
      void processSelectedOcrFiles(imgs);
    }
  }, [open, initialOcrFiles]);

  async function handleAiOcrButtonClick() {
    if (uploadingReceipt || parsingOcr) return;
    setError(null);
    setShowInlineByokSetup(false);
    if (receiptKey) {
      await runOcrForReceiptKey(receiptKey);
      return;
    }
    if (isNativeApp()) {
      try {
        const nativeFile = await captureReceiptNativeFile();
        if (nativeFile) {
          await processSelectedOcrFiles([nativeFile]);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if (!msg.toLowerCase().includes('cancel')) {
          setError(msg || '無法開啟原生相機');
        }
      }
      return;
    }
    ocrFileInputRef.current?.click();
  }

  async function handleSaveInlineByokKey() {
    const trimmed = inlineApiKey.trim();
    if (!trimmed) {
      setError('請先貼上 API Key（例如 AIza... 或 sk-or-...）');
      return;
    }
    setError(null);
    setSavingInlineKey(true);
    try {
      const provider = trimmed.startsWith('sk-or-') ? 'openrouter' : 'gemini';
      const preset = BYOK_PROVIDER_PRESETS[provider];
      await saveByokAiSettings({
        provider,
        apiKey: trimmed,
        model: preset.defaultModel,
        baseUrl: preset.defaultBaseUrl,
      });
      setInlineApiKey('');
      setShowInlineByokSetup(false);
      triggerHaptic('success');
      showBriefToast('已啟用 AI 讀單');
      if (receiptKey) {
        await runOcrForReceiptKey(receiptKey);
      } else if (!isNativeApp()) {
        ocrFileInputRef.current?.click();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '儲存 API Key 失敗');
    } finally {
      setSavingInlineKey(false);
    }
  }

  async function handleOcrFileSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const files = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = '';
    if (files.length === 0) return;
    await processSelectedOcrFiles(files);
  }

  function handleApplyOcrDraft(draft: ReceiptOcrDraftDto, targetAccountId: string) {
    setError(null);
    setTxKind('expense');
    const draftIsForeign = draft.originalCurrency !== 'HKD';
    setCurrency(draft.originalCurrency || 'HKD');
    setFxRateText(draftIsForeign ? String(draft.fxRate || 1) : '1');
    setExpr(
      draftIsForeign
        ? centsToInputStr(draft.originalAmountCents)
        : centsToInputStr(draft.amountCents),
    );
    setMerchantName(draft.merchantName);
    if (targetAccountId) {
      setAccountId(targetAccountId);
    }
    if (draft.note) {
      setNote(draft.note);
      setShowNoteInput(true);
    }
    setDatePreset('custom');
    setCustomDateTimeLocal(toHkDateTimeLocalValue(draft.occurredAt));
    if (
      draft.occurredAt &&
      getHkDateKey(draft.occurredAt) < getHkDateKey(new Date().toISOString())
    ) {
      setPreserveCurrentBalance(true);
    }

    if (!draftIsForeign && draft.suggestedSplits.length >= 2) {
      setSplitMode(true);
      setSplitRows(
        draft.suggestedSplits.map((s) => ({
          id: makeSplitDraftId(),
          expenseAccountId: s.expenseAccountId,
          amountStr: centsToInputStr(s.amountCents),
          note: s.note ?? s.name,
        })),
      );
    } else {
      setSplitMode(false);
      setSplitRows([]);
      if (draft.suggestedExpenseAccountId) {
        setExpenseAccountId(draft.suggestedExpenseAccountId);
      }
    }

    appliedOcrDraftRef.current = draft;
    appliedOcrBaselineRef.current = {
      rawMerchantName: draft.merchantName,
      expenseAccountId: draft.suggestedExpenseAccountId || null,
      accountId: targetAccountId || null,
      bankHint: draft.accountHint ?? null,
    };
    setOcrDraft(null);
    setRevealAppliedAmount(false);
    showBriefToast('已將 AI 讀單結果套用至表單，請檢查後按完成');
  }

  async function handleConfirmOcrBatchPost(
    items: ReceiptOcrBatchItemDto[],
    targetAccountId: string,
    preserveBalance = true,
  ) {
    if (!targetAccountId) {
      setError('請選擇付款帳戶');
      return;
    }
    if (items.length === 0) return;
    setError(null);
    setSubmitting(true);
    try {
      const uncatAcc = expenseAccounts.find((a) => a.name === '待分類');
      const defaultExp = uncatAcc?.id ?? visibleExpenseAccounts[0]?.id ?? expenseAccounts[0]?.id ?? null;
      const existingEntries = vaultSnapshot?.entries ?? (await loadVault()).entries;
      const fpsMatches = findFpsPassThroughMatches(
        existingEntries,
        items.map((item, idx) => ({
          id: String(idx),
          occurredAt: item.occurredAt || new Date().toISOString(),
          merchantName: item.merchantName.trim() || '收據消費',
          amountCents: item.amountCents,
          txKind: item.txKind,
          expenseAccountId: item.suggestedExpenseAccountId || defaultExp,
          receiptKey: item.receiptKey ?? null,
        })),
        { windowHours: 48 },
      );

      const toUpgrade: Array<{
        targetEntryId: string;
        merchantName: string;
        expenseAccountId?: string | null;
        receiptKey?: string | null;
        noteSuffix?: string | null;
      }> = [];
      const toInsertByAccount = new Map<string, ReceiptOcrBatchItemDto[]>();

      items.forEach((item, idx) => {
        const matchedFps = fpsMatches.upgradeTargetsByIncomingId.get(String(idx));
        if (matchedFps && (item.txKind === 'expense' || item.txKind === 'transfer')) {
          toUpgrade.push({
            targetEntryId: matchedFps.id,
            merchantName: item.merchantName.trim() || '收據消費',
            expenseAccountId:
              item.txKind === 'expense'
                ? (item.suggestedExpenseAccountId || defaultExp)
                : defaultExp,
            receiptKey: item.receiptKey ?? null,
            noteSuffix: '批次收據穿透配對',
          });
        } else {
          const effAccId = item.overrideAccountId || targetAccountId;
          const bucket = toInsertByAccount.get(effAccId) ?? [];
          bucket.push(item);
          toInsertByAccount.set(effAccId, bucket);
        }
      });

      if (toUpgrade.length > 0) {
        await api.applyFpsPassThroughUpgrades(toUpgrade);
      }

      const fallbackBankForTransfer = (excludeId: string) =>
        assetAccounts.find((a) => a.id !== excludeId && a.subType === 'bank')?.id ??
        assetAccounts.find((a) => a.id !== excludeId)?.id ??
        null;

      for (const [accId, groupItems] of toInsertByAccount.entries()) {
        await api.commitCsvImport(
          {
            accountId: accId,
            rows: groupItems.map((item) => {
              const isTransfer = item.txKind === 'transfer';
              const resolvedCounter = isTransfer
                ? (item.counterAccountId && item.counterAccountId !== accId
                    ? item.counterAccountId
                    : fallbackBankForTransfer(accId))
                : null;
              const finalTxKind: 'expense' | 'income' | 'refund' | 'transfer' =
                isTransfer && !resolvedCounter ? 'expense' : item.txKind;
              return {
                occurredAt: item.occurredAt || new Date().toISOString(),
                merchantName: item.merchantName.trim() || '銀行截圖消費',
                txKind: finalTxKind,
                amountCents: item.amountCents,
                counterAccountId: finalTxKind === 'transfer' ? resolvedCounter : null,
                expenseAccountId:
                  finalTxKind === 'expense' || finalTxKind === 'refund'
                    ? (item.suggestedExpenseAccountId || defaultExp)
                    : null,
                receiptKey: item.receiptKey ?? null,
                excludeFromBudget: false,
                note: item.note ?? '批次讀單匯入',
              };
            }),
          },
          { preserveCurrentBalance: preserveBalance },
        );
      }
      for (const item of items) {
        try {
          const effAccId = item.overrideAccountId || targetAccountId;
          await api.recordLearningFeedback({
            rawMerchantName: item.merchantName.trim() || '銀行截圖消費',
            txKind: item.txKind,
            accountId: effAccId,
            expenseAccountId:
              item.txKind === 'expense' || item.txKind === 'refund'
                ? (item.suggestedExpenseAccountId || defaultExp)
                : null,
            bankHint: ocrDraft?.accountHint ?? null,
            wasCorrected: false,
            source: 'ocr_draft',
          });
        } catch {
          // ignore non-fatal learning error
        }
      }
      saveLastAccountId(targetAccountId);
      // 移除已成功入帳的收據鍵，避免關閉彈窗時誤刪已引用收據；未引用之暫存圖仍會自動清理
      const savedKeys = items
        .map((it) => it.receiptKey)
        .filter((k): k is string => Boolean(k));
      if (savedKeys.length > 0) {
        const savedSet = new Set(savedKeys);
        ephemeralReceiptKeysRef.current = ephemeralReceiptKeysRef.current.filter(
          (k) => !savedSet.has(k),
        );
      }
      cleanupEphemeralReceipts();
      triggerHaptic('success');
      onSuccess();
      setOcrDraft(null);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '批次入帳失敗');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleUpgradeExistingFpsFromOcr(
    targetEntryId: string,
    draft: ReceiptOcrDraftDto,
  ) {
    if (submitting) return;
    setError(null);
    setSubmitting(true);
    try {
      const defaultExp = visibleExpenseAccounts[0]?.id ?? expenseAccounts[0]?.id ?? null;
      await api.applyFpsPassThroughUpgrades([
        {
          targetEntryId,
          merchantName: draft.merchantName,
          expenseAccountId: draft.suggestedExpenseAccountId || defaultExp,
          receiptKey: draft.receiptKey || null,
          noteSuffix: '收據穿透配對',
        },
      ]);
      triggerHaptic('success');
      onSuccess();
      setOcrDraft(null);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '升級原銀行 FPS 紀錄失敗');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleConfirmOcrPost(
    draft: ReceiptOcrDraftDto,
    targetAccountId: string,
    preserveBalance = false,
  ) {
    if (!targetAccountId) {
      setError('請選擇付款帳戶');
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      const isDraftForeign = draft.originalCurrency !== 'HKD';
      const hasSplits = !isDraftForeign && draft.suggestedSplits.length >= 2;
      const normalizedTags = normalizeTags(tags);
      await api.createManualTransaction(
        {
          txKind: 'expense',
          merchantName: draft.merchantName,
          amountCents: draft.amountCents,
          originalCurrency: draft.originalCurrency || 'HKD',
          originalAmountCents:
            isDraftForeign && draft.originalAmountCents > 0
              ? draft.originalAmountCents
              : undefined,
          fxRate: isDraftForeign && draft.fxRate > 0 ? draft.fxRate : undefined,
          receiptKey: draft.receiptKey,
          accountId: targetAccountId,
          expenseAccountId: hasSplits ? undefined : draft.suggestedExpenseAccountId || undefined,
          splits: hasSplits
            ? draft.suggestedSplits.map((s) => ({
                expenseAccountId: s.expenseAccountId,
                amountCents: s.amountCents,
                note: s.note ?? s.name ?? null,
              }))
            : undefined,
          note: draft.note ?? null,
          isRecurring: false,
          excludeFromBudget: false,
          occurredAt: draft.occurredAt || new Date().toISOString(),
          clientDedupeKey: `qm_${nextUuid()}`,
          tags: normalizedTags.length > 0 ? normalizedTags : undefined,
        },
        { preserveCurrentBalance: preserveBalance },
      );

      try {
        await api.recordLearningFeedback({
          rawMerchantName: draft.merchantName,
          txKind: 'expense',
          accountId: targetAccountId,
          expenseAccountId: hasSplits ? null : draft.suggestedExpenseAccountId || null,
          bankHint: draft.accountHint ?? null,
          wasCorrected: false,
          source: 'ocr_draft',
        });
      } catch {
        // ignore non-fatal learning error
      }

      try {
        learnOcrRuleFromUserCorrection({
          redactedOcrText: draft.redactedOcrText,
          ocrDraft: draft,
          finalMerchantName: draft.merchantName,
          finalAmountCents: draft.amountCents,
          finalCategoryName: draft.suggestedExpenseAccountName,
          finalAccountName: paymentAccounts.find((a) => a.id === targetAccountId)?.name ?? null,
        });
      } catch {
        // ignore non-fatal template learning error
      }
      saveLastAccountId(targetAccountId);
      onSuccess();

      if (continuousMode) {
        setOcrDraft(null);
        setExpr('');
        setMerchantName('');
        setNote('');
        setReceiptKey(null);
        setReceiptPreviewUrl(null);
        setTags([]);
        setAaOpen(false);
        setAaDraftRows([]);
        showBriefToast(`已確認入帳 ${draft.merchantName} ${displayHkd(draft.amountCents, hideAmounts)}！`);
      } else {
        onClose();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '確認入帳失敗');
    } finally {
      setSubmitting(false);
    }
  }

  const [suggestedLastAmountCents, setSuggestedLastAmountCents] = useState<number | null>(null);

  // v4.5 + v7.2: 本機歷史智能預選 — 輸入商戶名稱時依過往習慣靜默預選常用分類、付款戶口與上次金額快捷帶入
  useEffect(() => {
    if (!open || !vaultSnapshot || splitMode || txKind === 'transfer') {
      setSuggestedLastAmountCents(null);
      return;
    }
    const trimmed = merchantName.trim();
    if (trimmed.length < 2) {
      setSuggestedLastAmountCents(null);
      return;
    }

    const timer = window.setTimeout(() => {
      const suggestion = suggestFromMerchantHistory(trimmed, vaultSnapshot, txKind);
      if (!suggestion) {
        setSuggestedLastAmountCents(null);
        return;
      }
      setSuggestedLastAmountCents(suggestion.lastAmountCents);
      if (
        !manualCategoryOverrideRef.current &&
        suggestion.expenseAccountId &&
        (txKind === 'expense' || txKind === 'refund')
      ) {
        setExpenseAccountId(suggestion.expenseAccountId);
      }
      if (!manualAccountOverrideRef.current && suggestion.accountId) {
        setAccountId(suggestion.accountId);
      }
    }, 180);
    return () => window.clearTimeout(timer);
  }, [open, merchantName, txKind, splitMode, vaultSnapshot]);

  function handleSelectAccount(nextId: string) {
    manualAccountOverrideRef.current = true;
    setAccountId(nextId);
    if (txKind === 'expense') {
      saveLastAccountId(nextId);
    }
    if (txKind === 'transfer' && counterAccountId === nextId) {
      const alt = paymentAccounts.find((a) => a.id !== nextId)?.id ?? '';
      setCounterAccountId(alt);
    }
  }

  function handleToggleSplitMode() {
    setError(null);
    if (splitMode) {
      setSplitMode(false);
      return;
    }
    if (isForeign) {
      setCurrency('HKD');
      setFxRateText('1');
    }
    const primaryCat = expenseAccountId || visibleExpenseAccounts[0]?.id || '';
    const secondCat = visibleExpenseAccounts.find((c) => c.id !== primaryCat)?.id ?? primaryCat;
    setSplitRows([
      {
        id: makeSplitDraftId(),
        expenseAccountId: primaryCat,
        amountStr: enteredCents && enteredCents > 0 ? centsToInputStr(enteredCents) : '',
        note: '',
      },
      {
        id: makeSplitDraftId(),
        expenseAccountId: secondCat,
        amountStr: '',
        note: '',
      },
    ]);
    setSplitMode(true);
  }

  function handleAutoFillSplitRemainder() {
    if (splitRows.length < 2) return;
    if (!enteredCents || enteredCents <= 0) {
      if (splitSumCents > 0) {
        setExpr(centsToInputStr(splitSumCents));
      }
      return;
    }
    const lastIdx = splitRows.length - 1;
    const sumBeforeLast = parsedSplitAmounts
      .slice(0, lastIdx)
      .reduce((acc, v) => acc + (v > 0 ? v : 0), 0);
    const remain = enteredCents - sumBeforeLast;
    if (remain <= 0) {
      setError('前面分項的金額已大於或等於總金額，無法自動補齊最後一項');
      return;
    }
    setError(null);
    setSplitRows((prev) =>
      prev.map((row, idx) =>
        idx === lastIdx ? { ...row, amountStr: centsToInputStr(remain) } : row,
      ),
    );
  }

  function handleKeyPress(key: string) {
    setError(null);
    setRevealAppliedAmount(true);
    if (key === 'AC') {
      setExpr('');
      return;
    }
    if (key === 'BACK') {
      setExpr((prev) => prev.slice(0, -1));
      return;
    }

    const isOp = '+-×÷'.includes(key);
    setExpr((prev) => {
      if (isOp) {
        if (!prev) return prev;
        if ('+-×÷'.includes(prev[prev.length - 1]!)) {
          return prev.slice(0, -1) + key;
        }
        return prev + key;
      }
      if (key === '.') {
        const lastSegment = prev.split(/[+\-×÷]/).pop() ?? '';
        if (lastSegment.includes('.')) return prev;
        return prev === '' || '+-×÷'.includes(prev[prev.length - 1]!) ? `${prev}0.` : `${prev}.`;
      }
      if (key === '00' && (prev === '' || '+-×÷'.includes(prev[prev.length - 1]!))) {
        return `${prev}0`;
      }
      return prev + key;
    });
  }

  function handleVoiceToggle() {
    setError(null);
    if (listening) {
      recognitionRef.current?.stop?.();
      setListening(false);
      return;
    }

    const SpeechRec =
      (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRec) {
      setError('此瀏覽器暫不支援粵語語音輸入（請使用 Chrome 或新版 Safari）');
      return;
    }

    try {
      const rec = new SpeechRec();
      rec.lang = 'zh-HK';
      rec.interimResults = false;
      rec.maxAlternatives = 1;

      rec.onstart = () => setListening(true);
      rec.onend = () => setListening(false);
      rec.onerror = (ev: any) => {
        setListening(false);
        setError(`語音辨識失敗：${ev?.error ?? '請檢查麥克風權限'}`);
      };
      rec.onresult = (event: any) => {
        const transcript: string = event?.results?.[0]?.[0]?.transcript ?? '';
        if (!transcript) return;
        const parsed = parseCantoneseVoiceInput(transcript);
        if (parsed.amountText) {
          setExpr(parsed.amountText);
        }
        if (parsed.merchantName) {
          setMerchantName(parsed.merchantName);
          const lower = parsed.merchantName.toLowerCase();
          const matchedCat = visibleExpenseAccounts.find((c) =>
            lower.includes(c.name.toLowerCase()),
          );
          if (matchedCat) {
            setExpenseAccountId(matchedCat.id);
          }
        }
        showBriefToast(`語音辨識：「${transcript}」`);
      };

      recognitionRef.current = rec;
      rec.start();
    } catch {
      setListening(false);
      setError('無法啟動麥克風語音辨識');
    }
  }

  async function submitEntry(keepOpen: boolean, bypassGuard = false) {
    setError(null);

    const effectiveAssetAccounts =
      assetAccounts.length > 0
        ? assetAccounts
        : (vaultSnapshot?.accounts.filter((a) => a.kind === 'asset' && a.isActive) ?? []);

    const prepared = prepareQuickEntrySubmission({
      txKind,
      expr,
      merchantName,
      note,
      accountId,
      counterAccountId,
      expenseAccountId,
      revenueAccountId,
      includeInBudget,
      datePreset,
      customDateTimeLocal,
      currency,
      isForeign,
      parsedFxRate,
      receiptKey,
      splitMode,
      splitRows,
      parsedSplitAmounts,
      hasInvalidSplitRow,
      splitSumCents,
      tags,
      aaDraftRows,
      visibleExpenseAccounts,
      revenueAccounts,
      assetAccounts: effectiveAssetAccounts,
      hideAmounts,
      bypassGuard,
      clientDedupeKey: `qm_${nextUuid()}`,
    });

    if (!prepared.ok) {
      setError(prepared.error);
      return;
    }

    if (prepared.needsGuardConfirm) {
      setPendingGuardConfirm({
        keepOpen,
        ...prepared.guard,
      });
      return;
    }
    setPendingGuardConfirm(null);

    const { payload, amountCents, finalMerchant, useSplits, isBackfillDate } = prepared;

    const resetContinuousFields = (toastMessage: string) => {
      manualAccountOverrideRef.current = false;
      manualCategoryOverrideRef.current = false;
      setExpr('');
      setMerchantName('');
      setNote('');
      setReceiptKey(null);
      setReceiptPreviewUrl(null);
      setTags([]);
      setAaOpen(false);
      setAaDraftRows([]);
      setWarrantyMonths(null);
      setPreserveCurrentBalance(false);
      if (useSplits) {
        setSplitRows((prev) => prev.map((r) => ({ ...r, amountStr: '', note: '' })));
      }
      showBriefToast(toastMessage);
    };

    setSubmitting(true);
    try {
      const created = await api.createManualTransaction(payload, {
        warrantyMonths: txKind === 'expense' ? warrantyMonths : null,
        preserveCurrentBalance: isBackfillDate && preserveCurrentBalance,
      });
      if (created?.entry) {
        onCreated?.(created.entry);
      }
      triggerHaptic('success');

      const appliedOcr = appliedOcrDraftRef.current;
      appliedOcrDraftRef.current = null;
      const ocrBaseline = appliedOcrBaselineRef.current;
      appliedOcrBaselineRef.current = null;
      if (appliedOcr && txKind === 'expense' && finalMerchant) {
        try {
          learnOcrRuleFromUserCorrection({
            redactedOcrText: appliedOcr.redactedOcrText,
            ocrDraft: appliedOcr,
            finalMerchantName: finalMerchant,
            finalAmountCents: amountCents,
            finalCategoryName:
              !useSplits && expenseAccountId
                ? (expenseAccounts.find((c) => c.id === expenseAccountId)?.name ?? null)
                : null,
            finalAccountName: paymentAccounts.find((a) => a.id === accountId)?.name ?? null,
          });
        } catch {
          // ignore non-fatal template learning error
        }
      }
      if (finalMerchant && (ocrBaseline || (txKind === 'expense' && !useSplits && expenseAccountId))) {
        const rawMerchant = ocrBaseline?.rawMerchantName ?? finalMerchant;
        const wasCorrected = Boolean(
          ocrBaseline &&
            (ocrBaseline.rawMerchantName !== finalMerchant ||
              ocrBaseline.expenseAccountId !== (expenseAccountId || null) ||
              ocrBaseline.accountId !== (accountId || null)),
        );
        try {
          await api.recordLearningFeedback({
            rawMerchantName: rawMerchant,
            correctedMerchantName: finalMerchant !== rawMerchant ? finalMerchant : null,
            txKind,
            accountId,
            counterAccountId: txKind === 'transfer' ? counterAccountId : null,
            expenseAccountId:
              !useSplits && (txKind === 'expense' || txKind === 'refund')
                ? expenseAccountId
                : null,
            bankHint: ocrBaseline?.bankHint ?? null,
            wasCorrected,
            source: ocrBaseline ? 'ocr_draft' : 'quick_entry',
          });
        } catch {
          // ignore non-fatal learning error
        }
      }

      if (txKind === 'expense') {
        saveLastAccountId(accountId);
      }

      if (receiptKey) {
        ephemeralReceiptKeysRef.current = ephemeralReceiptKeysRef.current.filter(
          (k) => k !== receiptKey,
        );
      }
      cleanupEphemeralReceipts();

      onSuccess();

      if (keepOpen) {
        resetContinuousFields(`已記帳 ${finalMerchant} ${displayHkd(amountCents, hideAmounts)}！請繼續下一筆`);
      } else {
        onClose();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '寫入失敗');
    } finally {
      setSubmitting(false);
    }
  }

  function handleDonePointerDown() {
    if (submitting || uploadingReceipt) return;
    if (longPressTimer.current !== null) {
      window.clearTimeout(longPressTimer.current);
    }
    didLongPress.current = false;
    longPressTimer.current = window.setTimeout(() => {
      longPressTimer.current = null;
      if (submitting || uploadingReceipt) return;
      didLongPress.current = true;
      setContinuousMode(true);
      void submitEntry(true);
    }, 500);
  }

  function handleDonePointerCancel() {
    if (longPressTimer.current !== null) {
      window.clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
    }
  }

  function handleDoneClick() {
    if (submitting || uploadingReceipt) return;
    if (didLongPress.current) {
      didLongPress.current = false;
      return;
    }
    void submitEntry(continuousMode);
  }

  function handleDoneKeyDown(e: React.KeyboardEvent<HTMLButtonElement>) {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (submitting || uploadingReceipt) return;
      void submitEntry(continuousMode);
    }
  }

  function applyPastedDraftToForm(draft: AiTransactionDraftItemDto) {
    const draftCurrency = draft.originalCurrency || 'HKD';
    const draftIsForeign = draftCurrency !== 'HKD';
    const draftInputCents =
      draftIsForeign && draft.originalAmountCents && draft.originalAmountCents > 0
        ? draft.originalAmountCents
        : draft.amountCents;
    setTxKind(draft.txKind);
    setCurrency(draftCurrency);
    setFxRateText(
      draftIsForeign
        ? String(
            draft.fxRate > 0 ? draft.fxRate : getCurrencyInfo(draftCurrency).defaultRateToHkd,
          )
        : '1',
    );
    setExpr(draftInputCents > 0 ? centsToInputStr(draftInputCents) : '');
    setMerchantName(draft.merchantName || '');
    setNote(draft.note ?? '');
    setShowNoteInput(Boolean(draft.note));
    setIncludeInBudget(!draft.excludeFromBudget);
    setDatePreset('custom');
    setCustomDateTimeLocal(toHkDateTimeLocalValue(draft.occurredAt || new Date().toISOString()));
    if (draft.accountId) setAccountId(draft.accountId);
    if (draft.counterAccountId) setCounterAccountId(draft.counterAccountId);
    if (draft.expenseAccountId) setExpenseAccountId(draft.expenseAccountId);
    if (draft.revenueAccountId) setRevenueAccountId(draft.revenueAccountId);
    setTags(normalizeTags(draft.tags));
    setSplitMode(false);
    setSplitRows([]);
    setRevealAppliedAmount(true);
  }

  async function handleParsePastedText(rawText: string) {
    if (pastingBusy) return;
    setError(null);
    setPastingBusy(true);
    try {
      const vault = vaultSnapshot ?? (await loadVault());
      const res = await parsePastedQuickEntryText(rawText, vault);
      if (res.kind === 'draft') {
        applyPastedDraftToForm(res.draft);
        setPastePanelOpen(false);
        setPasteInputText('');
        triggerHaptic('success');
        showBriefToast(
          res.source === 'shortcut_url'
            ? '已載入捷徑草稿，請核對後按完成'
            : res.source === 'hk_sms'
              ? '已本機解析短訊草稿，請核對後按完成'
              : '已解析消費草稿，請核對後按完成',
        );
      } else {
        setError(res.message);
        setPastePanelOpen(true);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '解析剪貼簿內容失敗');
      setPastePanelOpen(true);
    } finally {
      setPastingBusy(false);
    }
  }

  async function handlePasteFromClipboard() {
    setError(null);
    if (pastePanelOpen) {
      setPastePanelOpen(false);
      return;
    }
    // 立即展開內嵌貼上欄並聚焦，絕不因瀏覽器剪貼簿權限彈窗卡死 UI
    setPastePanelOpen(true);
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(() => pasteInputRef.current?.focus());
    }

    if (typeof navigator === 'undefined' || typeof navigator.clipboard?.readText !== 'function') {
      return;
    }
    try {
      if (typeof navigator.permissions?.query === 'function') {
        const perm = await navigator.permissions
          .query({ name: 'clipboard-read' as PermissionName })
          .catch(() => null);
        if (perm?.state === 'denied') return;
      }
      const clipText = await Promise.race([
        navigator.clipboard
          .readText()
          .then((t) => (t ?? '').trim())
          .catch(() => ''),
        new Promise<string>((resolve) => {
          window.setTimeout(() => resolve(''), 350);
        }),
      ]);
      if (clipText) {
        setPasteInputText(clipText);
        await handleParsePastedText(clipText);
      }
    } catch {
      // ignore permission or timeout errors; user can paste directly into the open input
    }
  }

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      ariaLabel="快速記帳"
      panelClassName="flex max-h-[94dvh] w-full flex-col overflow-hidden"
    >
      {/* 頂部標題與 iOS Segmented Control 4 模式切換 */}
      <div className="w-full min-w-0 shrink-0 border-b border-black/[0.06] px-4 pb-2.5 pt-1.5 dark:border-white/[0.08] sm:pt-4">
        <div className="mb-2 flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <h2 className="truncate text-[17px] font-bold tracking-tight text-[#1D1D1F] dark:text-white">
              快速記帳
            </h2>
            <button
              type="button"
              onClick={() => setContinuousMode((v) => !v)}
              className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold transition ${
                continuousMode
                  ? 'bg-[#007AFF]/14 text-[#007AFF] dark:bg-[#0A84FF]/22 dark:text-[#0A84FF]'
                  : 'bg-[#767680]/12 text-[#8E8E93] dark:bg-[#767680]/28'
              }`}
              title="啟用連續記帳模式（或長按「完成」掣）"
            >
              <Repeat className="h-3 w-3" />
              {continuousMode ? '連續記帳中' : '單筆'}
            </button>
            <button
              type="button"
              disabled={pastingBusy}
              onClick={() => void handlePasteFromClipboard()}
              className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#007AFF]/10 px-2.5 py-0.5 text-[11px] font-semibold text-[#007AFF] transition active:opacity-75 disabled:opacity-50 dark:bg-[#0A84FF]/20 dark:text-[#64D2FF]"
              title="貼上 Siri AI 捷徑網址、銀行短訊或消費句"
            >
              <ClipboardPaste className="h-3 w-3" />
              {pastingBusy ? '解析中' : '貼上'}
            </button>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#767680]/14 text-[#6E6E73] transition active:scale-95 dark:bg-[#767680]/28 dark:text-[#AEAEB2]"
            aria-label="關閉"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="ios-segmented grid grid-cols-4">
          {TABS.map((tab) => {
            const active = txKind === tab.kind;
            return (
              <button
                key={tab.kind}
                type="button"
                onClick={() => handleSwitchTxKind(tab.kind)}
                className={`py-1.5 text-[12px] font-semibold transition ${
                  active
                    ? 'ios-segmented-item-active'
                    : 'text-[#6E6E73] dark:text-[#98989D]'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {pastePanelOpen && (
          <div className="mt-2 flex w-full min-w-0 items-center gap-1.5 rounded-xl bg-[#F2F2F7] p-1.5 dark:bg-[#2C2C2E]">
            <input
              ref={pasteInputRef}
              type="text"
              value={pasteInputText}
              onChange={(e) => setPasteInputText(e.target.value)}
              onPaste={(e) => {
                const pasted = e.clipboardData?.getData('text')?.trim() ?? '';
                if (!pasted) return;
                if (
                  /auto=1|action=auto-entry/i.test(pasted) ||
                  (pasted.length >= 12 && /\d/.test(pasted))
                ) {
                  e.preventDefault();
                  setPasteInputText(pasted);
                  void handleParsePastedText(pasted);
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && pasteInputText.trim()) {
                  e.preventDefault();
                  void handleParsePastedText(pasteInputText);
                }
              }}
              placeholder="貼上 Siri AI 捷徑網址、銀行短訊或消費句..."
              className="min-w-0 flex-1 rounded-lg bg-white px-2.5 py-1.5 text-xs text-[#1D1D1F] outline-none dark:bg-[#1C1C1E] dark:text-white"
            />
            <button
              type="button"
              disabled={pastingBusy || !pasteInputText.trim()}
              onClick={() => void handleParsePastedText(pasteInputText)}
              className="lf-accent-bg shrink-0 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold disabled:opacity-50"
            >
              解析
            </button>
            <button
              type="button"
              onClick={() => setPastePanelOpen(false)}
              aria-label="關閉貼上列"
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[#8E8E93] active:opacity-70"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* 1 秒入帳常用範本列（支援編輯、刪除與一鍵清理重複） */}
        <div className="no-scrollbar mt-2 flex w-full min-w-0 items-center gap-1.5 overflow-x-auto pb-0.5">
          {templates.map((tpl) =>
            manageTemplatesMode ? (
              <div
                key={tpl.id}
                className="inline-flex shrink-0 items-center gap-1 rounded-full bg-white py-1 pl-2.5 pr-1 text-[11px] font-semibold text-[#1D1D1F] shadow-[0_1px_2px_rgba(0,0,0,0.04)] ring-1 ring-black/[0.08] dark:bg-[#2C2C2E] dark:text-white dark:ring-white/[0.12]"
              >
                <button
                  type="button"
                  onClick={() => openEditTemplateEditor(tpl)}
                  className="inline-flex items-center gap-1 active:opacity-70"
                >
                  <EntityIcon icon={tpl.icon || 'zap'} size={13} className="lf-accent-text" />
                  <span>{tpl.title}</span>
                  <Pencil className="h-2.5 w-2.5 text-[#8E8E93]" />
                </button>
                <button
                  type="button"
                  disabled={savingTemplate}
                  onClick={() => void handleDeleteTemplateById(tpl)}
                  aria-label={`刪除範本 ${tpl.title}`}
                  className="flex h-4.5 w-4.5 items-center justify-center rounded-full bg-[#FF3B30]/14 text-[#FF3B30] dark:bg-[#FF453A]/20 dark:text-[#FF453A]"
                >
                  <X className="h-2.5 w-2.5" />
                </button>
              </div>
            ) : (
              <button
                key={tpl.id}
                type="button"
                onClick={() => handleApplyTemplate(tpl)}
                className="inline-flex shrink-0 items-center gap-1 rounded-full bg-white px-2.5 py-1 text-[11px] font-semibold text-[#1D1D1F] shadow-[0_1px_2px_rgba(0,0,0,0.04)] transition active:scale-95 dark:bg-[#2C2C2E] dark:text-white"
              >
                <EntityIcon icon={tpl.icon || 'zap'} size={13} className="lf-accent-text" />
                <span>{tpl.title}</span>
                {tpl.amountCents ? (
                  <span className="tabular-nums text-[#8E8E93]">
                    {displayHkd(tpl.amountCents, hideAmounts, {
                      showPrefix: false,
                      hideZeroCents: true,
                    })}
                  </span>
                ) : null}
              </button>
            ),
          )}

          {duplicateTemplateIds.length > 0 && (
            <button
              type="button"
              disabled={savingTemplate}
              onClick={() => void handleDeduplicateTemplates()}
              className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#FF9500]/16 px-2.5 py-1 text-[11px] font-semibold text-[#C93400] transition active:opacity-75 disabled:opacity-50 dark:bg-[#FF9F0A]/22 dark:text-[#FF9F0A]"
            >
              清理重複 ({duplicateTemplateIds.length})
            </button>
          )}

          {templates.length > 0 && (
            <button
              type="button"
              onClick={() => setManageTemplatesMode((v) => !v)}
              className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold transition active:opacity-75 ${
                manageTemplatesMode
                  ? 'lf-accent-bg'
                  : 'bg-[#767680]/12 text-[#6E6E73] dark:bg-[#767680]/28 dark:text-[#AEAEB2]'
              }`}
            >
              <Pencil className="h-3 w-3" />
              {manageTemplatesMode ? '完成管理' : '管理'}
            </button>
          )}

          <button
            type="button"
            disabled={savingTemplate}
            onClick={openCreateTemplateEditor}
            className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#007AFF]/10 px-2.5 py-1 text-[11px] font-semibold text-[#007AFF] transition active:opacity-70 dark:bg-[#0A84FF]/18 dark:text-[#64D2FF]"
          >
            <BookmarkPlus className="h-3 w-3" />
            存為範本
          </button>
        </div>

        {/* 內嵌範本新增／編輯卡（防止重覆建立同名範本） */}
        {tplEditorOpen && (
          <div className="mt-2 space-y-2 rounded-2xl border border-black/[0.06] bg-white p-3 shadow-xs dark:border-white/[0.1] dark:bg-[#2C2C2E]">
            <div className="flex items-center justify-between">
              <span className="text-[12px] font-bold text-[#1D1D1F] dark:text-white">
                {editingTplId ? '編輯常用範本' : '存為常用範本'}
              </span>
              <button
                type="button"
                onClick={() => {
                  setTplEditorOpen(false);
                  setEditingTplId(null);
                }}
                aria-label="關閉範本編輯"
                className="flex h-6 w-6 items-center justify-center rounded-full bg-[#767680]/12 text-[#6E6E73] dark:text-[#AEAEB2]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="lf-icon-squircle flex h-9 w-9 shrink-0 items-center justify-center rounded-xl">
                <EntityIcon icon={tplDraftIcon} size={15} />
              </span>
              <input
                type="text"
                value={tplDraftTitle}
                onChange={(e) => setTplDraftTitle(e.target.value)}
                maxLength={24}
                placeholder="範本名稱（例：午餐 / 港鐵）"
                className="min-w-0 flex-1 rounded-xl bg-[#F2F2F7] px-2.5 py-1.5 text-xs font-semibold text-[#1D1D1F] outline-none dark:bg-[#1C1C1E] dark:text-white"
              />
              <input
                type="text"
                inputMode="decimal"
                value={tplDraftAmount}
                onChange={(e) => setTplDraftAmount(e.target.value)}
                placeholder="金額(選填)"
                className="w-24 shrink-0 rounded-xl bg-[#F2F2F7] px-2 py-1.5 text-right text-xs font-semibold tabular-nums text-[#1D1D1F] outline-none dark:bg-[#1C1C1E] dark:text-white"
              />
            </div>
            <VectorIconPicker
              value={tplDraftIcon}
              options={TEMPLATE_ICON_OPTIONS}
              onChange={(next) => setTplDraftIcon(next)}
              columns={4}
              compact
            />
            <div className="flex items-center justify-between gap-2 pt-0.5">
              {editingTplId ? (
                <button
                  type="button"
                  disabled={savingTemplate}
                  onClick={() => {
                    const target = templates.find((t) => t.id === editingTplId);
                    if (target) void handleDeleteTemplateById(target);
                  }}
                  className="inline-flex items-center gap-1 rounded-xl bg-[#FF3B30]/12 px-2.5 py-1.5 text-[11px] font-semibold text-[#FF3B30] disabled:opacity-50"
                >
                  <Trash2 className="h-3 w-3" />
                  刪除
                </button>
              ) : (
                <span className="text-[10px] text-[#8E8E93]">同名範本會自動覆蓋更新</span>
              )}
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setTplEditorOpen(false);
                    setEditingTplId(null);
                  }}
                  className="rounded-xl bg-[#767680]/12 px-3 py-1.5 text-[11px] font-semibold text-[#6E6E73] dark:text-[#AEAEB2]"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={savingTemplate}
                  onClick={() => void handleCommitTemplateEditor()}
                  className="lf-accent-bg rounded-xl px-3 py-1.5 text-[11px] font-bold disabled:opacity-50"
                >
                  {savingTemplate ? '儲存中...' : editingTplId ? '更新範本' : '儲存範本'}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* 中段可捲動區域：統一金額＋帳戶商戶卡 + 4 欄向量分類 + 工具列 + 折疊進階 */}
      <div className="w-full min-w-0 flex-1 space-y-2.5 overflow-y-auto overflow-x-hidden overscroll-contain px-4 pb-3 pt-2.5">
        {/* 統一金額與帳戶商戶主卡（移除 nested transform 動畫防 iOS 18 移位） */}
        <div className="ios-card w-full min-w-0 space-y-2.5 overflow-hidden p-3.5">
          <div className="flex w-full min-w-0 items-center justify-between gap-2">
            <select
              aria-label="選擇幣種"
              value={currency}
              onChange={(e) => void handleCurrencyChange(e.target.value)}
              className="shrink-0 rounded-xl bg-[#F2F2F7] px-2.5 py-1.5 text-[12px] font-bold text-[#1D1D1F] outline-none transition active:scale-95 dark:bg-[#3A3A3C] dark:text-white"
            >
              {SUPPORTED_CURRENCIES.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.code}
                </option>
              ))}
            </select>

            <div className="min-w-0 flex-1 text-right">
              <p
                className={`min-h-[2.25rem] truncate text-[30px] font-bold leading-tight tracking-[-0.03em] tabular-nums transition-colors ${
                  !expr && !(splitMode && splitSumCents > 0)
                    ? 'text-[#8E8E93]/70'
                    : txKind === 'income' || txKind === 'refund'
                      ? 'text-[#34C759] dark:text-[#30D158]'
                      : txKind === 'transfer'
                        ? 'text-[#007AFF] dark:text-[#0A84FF]'
                        : 'text-[#1D1D1F] dark:text-white'
                }`}
              >
                {hideAmounts && !revealAppliedAmount && (expr || (splitMode && splitSumCents > 0))
                  ? 'HK$••••'
                  : (
                    <>
                      {isForeign ? `${curInfo.symbol}` : ''}
                      {expr
                        ? formatCalculatorExpressionWithCommas(expr)
                        : splitMode && splitSumCents > 0
                          ? formatCalculatorExpressionWithCommas(centsToInputStr(splitSumCents))
                          : '0.00'}
                    </>
                  )}
              </p>
              {hideAmounts && !revealAppliedAmount && (expr || (splitMode && splitSumCents > 0)) && (
                <button
                  type="button"
                  onClick={() => setRevealAppliedAmount(true)}
                  className="mt-0.5 rounded-full bg-[#767680]/12 px-2 py-0.5 text-[10px] font-semibold text-[#6E6E73] dark:bg-[#767680]/28 dark:text-[#AEAEB2]"
                >
                  顯示金額
                </button>
              )}
              {showEvalPreview && enteredCents !== null && !(hideAmounts && !revealAppliedAmount) && (
                <p className="text-[12px] font-semibold tabular-nums text-[#007AFF] dark:text-[#0A84FF]">
                  = {displayHkd(enteredCents, hideAmounts)}
                </p>
              )}
              {hasExcessDecimalPrecision(expr, evalValue) && enteredCents !== null && (
                <p className="mt-0.5 text-[10px] font-semibold tabular-nums text-[#C93400] dark:text-[#FF9F0A]">
                  已自動四捨五入至兩位小數（
                  {hideAmounts && !revealAppliedAmount
                    ? 'HK$••••'
                    : isForeign
                      ? `${curInfo.symbol}${(enteredCents / 100).toLocaleString('en-US', {
                          minimumFractionDigits: 2,
                          maximumFractionDigits: 2,
                        })}`
                      : displayHkd(enteredCents, hideAmounts)}
                  ）
                </p>
              )}
              {!expr && !splitMode && !isForeign && suggestedLastAmountCents && suggestedLastAmountCents > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    triggerHaptic('light');
                    setExpr(centsToInputStr(suggestedLastAmountCents));
                  }}
                  className="mt-1 inline-flex items-center gap-1 rounded-full bg-[#007AFF]/12 px-2.5 py-0.5 text-[11px] font-semibold tabular-nums text-[#007AFF] transition active:scale-95 dark:bg-[#0A84FF]/20 dark:text-[#64D2FF]"
                >
                  <Sparkles className="h-3 w-3" />
                  帶入上次 {displayHkd(suggestedLastAmountCents, hideAmounts, { hideZeroCents: true })}
                </button>
              )}
            </div>
          </div>

          {isForeign && (
            <div className="flex w-full min-w-0 items-center justify-between gap-2 border-t border-black/[0.06] pt-2 text-[11px] dark:border-white/[0.08]">
              <label className="inline-flex min-w-0 items-center gap-1.5 text-[#8E8E93]">
                <span>1 {currency} =</span>
                <input
                  type="text"
                  inputMode="decimal"
                  value={fxRateText}
                  onChange={(e) => setFxRateText(e.target.value)}
                  className="w-18 rounded-lg bg-[#F2F2F7] px-2 py-0.5 text-right font-semibold tabular-nums text-[#1D1D1F] outline-none dark:bg-[#3A3A3C] dark:text-white"
                />
                <span>HKD</span>
              </label>
              <span className="shrink-0 font-bold tabular-nums text-[#007AFF] dark:text-[#0A84FF]">
                {convertedHkdCents !== null ? `≈ ${displayHkd(convertedHkdCents, hideAmounts)}` : '輸入外幣金額'}
              </span>
            </div>
          )}

          {/* 內嵌帳戶與商戶列（min-w-0 w-full 防撐開視窗） */}
          <div className="grid w-full min-w-0 grid-cols-2 gap-2 border-t border-black/[0.06] pt-2.5 dark:border-white/[0.08]">
            <select
              value={accountId}
              onChange={(e) => {
                const nextId = e.target.value;
                handleSelectAccount(nextId);
                if (txKind === 'transfer' && counterAccountId === nextId) {
                  const fallbackTo = paymentAccounts.find((a) => a.id !== nextId)?.id ?? '';
                  setCounterAccountId(fallbackTo);
                }
              }}
              className="min-w-0 w-full truncate rounded-xl bg-[#F2F2F7] px-2.5 py-2 text-xs font-medium text-[#1D1D1F] outline-none dark:bg-[#2C2C2E] dark:text-white"
            >
              {(txKind === 'income' ? assetAccounts : paymentAccounts).map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {acc.name} {acc.kind === 'liability' ? '(卡)' : ''}
                </option>
              ))}
            </select>

            {txKind === 'transfer' ? (
              <select
                value={counterAccountId}
                onChange={(e) => setCounterAccountId(e.target.value)}
                className="min-w-0 w-full truncate rounded-xl bg-[#F2F2F7] px-2.5 py-2 text-xs font-medium text-[#1D1D1F] outline-none dark:bg-[#2C2C2E] dark:text-white"
              >
                {paymentAccounts
                  .filter((a) => a.id !== accountId)
                  .map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      → {acc.name}
                    </option>
                  ))}
              </select>
            ) : (
              <input
                type="text"
                value={merchantName}
                onChange={(e) => setMerchantName(e.target.value)}
                placeholder={
                  txKind === 'refund'
                    ? '商戶 / 朋友夾錢'
                    : txKind === 'income'
                      ? '來源：出糧 / 獎金'
                      : '商戶名稱（選填）'
                }
                className="min-w-0 w-full rounded-xl bg-[#F2F2F7] px-2.5 py-2 text-xs text-[#1D1D1F] outline-none dark:bg-[#2C2C2E] dark:text-white"
              />
            )}
          </div>

          {txKind === 'transfer' && (
            <input
              type="text"
              value={merchantName}
              onChange={(e) => setMerchantName(e.target.value)}
              placeholder="轉帳說明（例：還 Mox 卡數 / 增值八達通）"
              className="min-w-0 w-full rounded-xl bg-[#F2F2F7] px-3 py-2 text-xs text-[#1D1D1F] outline-none dark:bg-[#2C2C2E] dark:text-white"
            />
          )}

          {txKind === 'expense' && !merchantName.trim() && vaultSnapshot && (() => {
            const recentList = extractRecentFrequentMerchants(vaultSnapshot.entries, {
              lookbackDays: 45,
              limit: 6,
            });
            if (recentList.length === 0) return null;
            return (
              <div className="no-scrollbar flex w-full min-w-0 items-center gap-1.5 overflow-x-auto pt-0.5">
                <span className="shrink-0 text-[10px] font-semibold text-[#8E8E93]">最近常用：</span>
                {recentList.map((item) => (
                  <button
                    key={item.merchantName}
                    type="button"
                    onClick={() => {
                      setMerchantName(item.merchantName);
                      if (
                        item.lastExpenseAccountId &&
                        expenseAccounts.some((a) => a.id === item.lastExpenseAccountId)
                      ) {
                        setExpenseAccountId(item.lastExpenseAccountId);
                      }
                      if (
                        item.lastAccountId &&
                        paymentAccounts.some((a) => a.id === item.lastAccountId)
                      ) {
                        setAccountId(item.lastAccountId);
                      }
                      triggerHaptic('light');
                    }}
                    className="shrink-0 rounded-full bg-[#F2F2F7] px-2.5 py-1 text-[10.5px] font-medium text-[#1D1D1F] active:opacity-70 dark:bg-[#3A3A3C] dark:text-[#EBEBF5]"
                  >
                    {item.merchantName}
                  </button>
                ))}
              </div>
            );
          })()}
        </div>

          {/* 收入分類快選（v8.6：支援薪金、獎金、股息、兼職、其他收入） */}
          {txKind === 'income' && revenueAccounts.length > 0 && (
            <div className="space-y-1">
              <p className="px-0.5 text-[10px] font-semibold text-[#8E8E93]">收入分類</p>
              <div className="flex flex-wrap gap-1.5">
                {revenueAccounts.map((rev) => {
                  const selectedId = revenueAccountId || revenueAccounts[0]?.id;
                  const active = selectedId === rev.id;
                  return (
                    <button
                      key={rev.id}
                      type="button"
                      onClick={() => setRevenueAccountId(rev.id)}
                      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1.5 text-[11px] font-semibold transition active:scale-95 ${
                        active
                          ? 'bg-[#34C759]/16 text-[#248A3D] ring-1.5 ring-[#34C759] dark:bg-[#30D158]/24 dark:text-[#30D158] dark:ring-[#30D158]'
                          : 'bg-white text-[#1D1D1F] shadow-[0_1px_2px_rgba(0,0,0,0.03)] dark:bg-[#2C2C2E] dark:text-[#EBEBF5]'
                      }`}
                    >
                      <EntityIcon icon={rev.icon || 'salary'} size={13} />
                      <span>{rev.name}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* 4 欄分類圖示網格 或 內嵌多分類拆帳編輯器（支出 / AA 退款） */}
          {(txKind === 'expense' || txKind === 'refund') &&
            (!splitMode ? (
              <div className="grid w-full min-w-0 grid-cols-4 gap-2">
                {visibleExpenseAccounts.map((cat) => {
                  const active = expenseAccountId === cat.id;
                  const icon = resolveCategoryIcon(
                    cat.name,
                    iconByAccountId.get(cat.id) || cat.icon,
                  );
                  return (
                    <button
                      key={cat.id}
                      type="button"
                      onClick={() => {
                        manualCategoryOverrideRef.current = true;
                        setExpenseAccountId(cat.id);
                      }}
                      className={`flex min-w-0 flex-col items-center justify-center rounded-[14px] px-1 py-2 text-center transition active:scale-95 ${
                        active
                          ? 'bg-[#007AFF]/12 text-[#007AFF] ring-1.5 ring-[#007AFF] dark:bg-[#0A84FF]/22 dark:text-[#64D2FF] dark:ring-[#0A84FF]'
                          : 'bg-white text-[#1D1D1F] shadow-[0_1px_2px_rgba(0,0,0,0.03)] dark:bg-[#2C2C2E] dark:text-[#EBEBF5]'
                      }`}
                    >
                      <span
                        className={`flex h-7 w-7 items-center justify-center rounded-[9px] ${
                          active
                            ? 'lf-accent-bg'
                            : 'bg-[#F2F2F7] text-[#1D1D1F] dark:bg-[#3A3A3C] dark:text-white'
                        }`}
                      >
                        <EntityIcon icon={icon} size={15} />
                      </span>
                      <span className="mt-1 w-full truncate text-[10.5px] font-semibold">
                        {cat.name}
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="space-y-2 rounded-2xl bg-white p-3 shadow-[0_1px_2px_rgba(0,0,0,0.03)] dark:bg-[#2C2C2E]">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-semibold text-[#007AFF] dark:text-[#0A84FF]">
                    單筆多分類拆帳（已填 {displayHkd(splitSumCents, hideAmounts)}）
                  </span>
                  {enteredCents !== null && splitDiffCents !== 0 && (
                    <button
                      type="button"
                      onClick={handleAutoFillSplitRemainder}
                      className="rounded-full bg-[#007AFF] px-2.5 py-0.5 text-[10px] font-semibold text-white active:opacity-80 dark:bg-[#0A84FF]"
                    >
                      自動補齊餘額
                    </button>
                  )}
                </div>

                {splitRows.map((row, idx) => (
                  <div key={row.id} className="grid grid-cols-12 items-center gap-1.5">
                    <select
                      value={row.expenseAccountId}
                      onChange={(e) =>
                        setSplitRows((prev) =>
                          prev.map((r) =>
                            r.id === row.id ? { ...r, expenseAccountId: e.target.value } : r,
                          ),
                        )
                      }
                      className="col-span-5 rounded-xl bg-[#F2F2F7] px-2 py-1.5 text-xs font-medium text-[#1D1D1F] outline-none dark:bg-[#3A3A3C] dark:text-white"
                    >
                      {visibleExpenseAccounts.map((cat) => (
                        <option key={cat.id} value={cat.id}>
                          {cat.name}
                        </option>
                      ))}
                    </select>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={row.amountStr}
                      onChange={(e) =>
                        setSplitRows((prev) =>
                          prev.map((r) =>
                            r.id === row.id ? { ...r, amountStr: e.target.value } : r,
                          ),
                        )
                      }
                      placeholder={`第${idx + 1}項 HK$`}
                      className="col-span-4 rounded-xl bg-[#F2F2F7] px-2 py-1.5 text-right text-xs font-semibold tabular-nums text-[#1D1D1F] outline-none dark:bg-[#3A3A3C] dark:text-white"
                    />
                    <input
                      type="text"
                      value={row.note}
                      onChange={(e) =>
                        setSplitRows((prev) =>
                          prev.map((r) => (r.id === row.id ? { ...r, note: e.target.value } : r)),
                        )
                      }
                      placeholder="細項"
                      className="col-span-2 rounded-xl bg-[#F2F2F7] px-1.5 py-1.5 text-[11px] text-[#1D1D1F] outline-none dark:bg-[#3A3A3C] dark:text-white"
                    />
                    <button
                      type="button"
                      disabled={splitRows.length <= 2}
                      onClick={() => setSplitRows((prev) => prev.filter((r) => r.id !== row.id))}
                      className="col-span-1 flex items-center justify-center rounded-lg p-1 text-[#8E8E93] hover:text-[#FF3B30] disabled:opacity-30"
                      aria-label="刪除此分項"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}

                <div className="flex items-center justify-between pt-0.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() =>
                      setSplitRows((prev) => [
                        ...prev,
                        {
                          id: makeSplitDraftId(),
                          expenseAccountId: visibleExpenseAccounts[0]?.id ?? '',
                          amountStr: '',
                          note: '',
                        },
                      ])
                    }
                    className="inline-flex items-center gap-1 font-semibold text-[#007AFF] dark:text-[#0A84FF]"
                  >
                    <Plus className="h-3 w-3" />
                    新增分項
                  </button>
                  {enteredCents !== null && (
                    <span
                      className={`font-semibold tabular-nums ${
                        splitDiffCents === 0
                          ? 'text-[#34C759] dark:text-[#30D158]'
                          : 'text-[#FF9500] dark:text-[#FF9F0A]'
                      }`}
                    >
                      {splitDiffCents === 0
                        ? '已完全平帳'
                        : `尚差 ${displayHkd(splitDiffCents, hideAmounts)}`}
                    </span>
                  )}
                </div>
              </div>
            ))}

          {/* v4.4: 合併為單一焦點信用卡提示（優先顯示最高回贈並內嵌免息天數，否則顯示今日最長免息期，永不疊加兩條橫幅） */}
          {txKind === 'expense' &&
            (() => {
              const rankedGrace = rankCreditCardsByGracePeriod(paymentAccounts);
              const graceById = new Map(rankedGrace.map((g) => [g.accountId, g]));

              if (vaultSnapshot) {
                const previewAmtCents =
                  enteredCents && enteredCents > 0
                    ? isForeign && Number.isFinite(parsedFxRate) && parsedFxRate > 0
                      ? convertForeignCentsToHkdCents(enteredCents, parsedFxRate)
                      : enteredCents
                    : 10_000;
                const recs = recommendBestCardForExpense(vaultSnapshot, {
                  expenseAccountId: splitMode ? splitRows[0]?.expenseAccountId : expenseAccountId,
                  amountCents: previewAmtCents,
                });
                const top = recs[0];
                if (top) {
                  const isSelectedBest = accountId === top.accountId;
                  const hasEnteredAmt = Boolean(enteredCents && enteredCents > 0);
                  const topGrace = graceById.get(top.accountId);
                  const graceSuffix = topGrace ? ` · ${topGrace.graceDays}日免息` : '';
                  return (
                    <button
                      type="button"
                      onClick={() => {
                        if (!isSelectedBest) {
                          handleSelectAccount(top.accountId);
                          triggerHaptic('light');
                          showBriefToast(`已切換至最高回贈卡「${top.accountName}」`);
                        }
                      }}
                      className={`flex w-full items-center justify-between gap-2 rounded-xl px-3 py-1.5 text-left text-[11px] font-semibold transition active:scale-[0.99] ${
                        isSelectedBest
                          ? 'bg-[#34C759]/12 text-[#248A3D] dark:bg-[#30D158]/18 dark:text-[#30D158]'
                          : 'bg-[#FF9500]/12 text-[#C93400] dark:bg-[#FF9F0A]/18 dark:text-[#FF9F0A]'
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-1.5 truncate">
                        <Sparkles className="h-3.5 w-3.5 shrink-0" />
                        <span className="truncate">
                          {isSelectedBest
                            ? `最佳卡：${top.accountName}（${formatBpsAsPercent(top.rateBps)}${
                                hasEnteredAmt ? ` · +${displayHkd(top.estimatedRewardCents, hideAmounts)}` : ''
                              }${graceSuffix}）`
                            : `改用「${top.accountName}」更抵（${formatBpsAsPercent(top.rateBps)}${
                                hasEnteredAmt ? ` · +${displayHkd(top.estimatedRewardCents, hideAmounts)}` : ''
                              }${graceSuffix}）`}
                        </span>
                      </span>
                      {!isSelectedBest && (
                        <span className="shrink-0 rounded-full bg-white/80 px-2 py-0.5 text-[10px] font-bold text-[#C93400] dark:bg-black/30 dark:text-[#FF9F0A]">
                          一鍵切換
                        </span>
                      )}
                    </button>
                  );
                }
              }

              const bestGrace = rankedGrace[0];
              if (!bestGrace) return null;
              const isSelectedGrace = accountId === bestGrace.accountId;
              return (
                <button
                  type="button"
                  onClick={() => {
                    if (!isSelectedGrace) {
                      handleSelectAccount(bestGrace.accountId);
                      triggerHaptic('light');
                      showBriefToast(
                        `已切換至最長免息期卡「${bestGrace.accountName}」（${bestGrace.graceDays} 日）`,
                      );
                    }
                  }}
                  className={`flex w-full items-center justify-between gap-2 rounded-xl px-3 py-1.5 text-left text-[11px] font-semibold transition active:scale-[0.99] ${
                    isSelectedGrace
                      ? 'bg-[#007AFF]/12 text-[#007AFF] dark:bg-[#0A84FF]/20 dark:text-[#64D2FF]'
                      : 'bg-[#767680]/10 text-[#6E6E73] dark:bg-[#2C2C2E] dark:text-[#AEAEB2]'
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-1.5 truncate">
                    <Calendar className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">
                      {isSelectedGrace
                        ? `免息期最長：${bestGrace.accountName}（${bestGrace.graceDays} 日 · ${bestGrace.paymentDueDateKey.slice(5)} 還款）`
                        : `今日新簽最長免息：${bestGrace.accountName}（${bestGrace.graceDays} 日 · ${bestGrace.paymentDueDateKey.slice(5)} 還款）`}
                    </span>
                  </span>
                  {!isSelectedGrace && (
                    <span className="shrink-0 rounded-full bg-white/90 px-2 py-0.5 text-[10px] font-bold text-[#007AFF] dark:bg-black/35 dark:text-[#0A84FF]">
                      改用此卡
                    </span>
                  )}
                </button>
              );
            })()}

          {/* 帳戶與商戶列已整合至上方統一金額卡，避免重複顯示 */}

          {/* 快捷工具列：iOS Segmented 日期選擇 + 拆帳 + 備註 + 拍照收據 */}
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <div className="ios-segmented inline-flex items-center text-[11px] font-semibold">
              {(
                [
                  { id: 'today', label: '今天' },
                  { id: 'yesterday', label: '昨天' },
                  { id: 'custom', label: '自選' },
                ] as const
              ).map((item) => {
                const active = datePreset === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setDatePreset(item.id);
                      if (item.id === 'custom' && !customDateTimeLocal) {
                        setCustomDateTimeLocal(toHkDateTimeLocalValue(new Date().toISOString()));
                      }
                    }}
                    className={`inline-flex items-center gap-1 px-2 py-1 transition ${
                      active
                        ? 'ios-segmented-item-active'
                        : 'text-[#6E6E73] dark:text-[#98989D]'
                    }`}
                  >
                    {item.id === 'custom' && <Calendar className="h-3 w-3" />}
                    {item.label}
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-1">
              {(txKind === 'expense' || txKind === 'refund') && !isForeign && (
                <button
                  type="button"
                  onClick={handleToggleSplitMode}
                  className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold transition ${
                    splitMode
                      ? 'bg-[#007AFF] text-white dark:bg-[#0A84FF]'
                      : 'bg-white text-[#1D1D1F] shadow-[0_1px_2px_rgba(0,0,0,0.04)] dark:bg-[#2C2C2E] dark:text-[#EBEBF5]'
                  }`}
                >
                  <Split className="h-3 w-3" />
                  {splitMode ? '取消拆帳' : '拆帳'}
                </button>
              )}

              <button
                type="button"
                disabled={uploadingReceipt || parsingOcr}
                onClick={() => void handleReceiptButtonClick()}
                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold transition ${
                  receiptKey
                    ? 'bg-[#34C759] text-white dark:bg-[#30D158]'
                    : 'bg-white text-[#1D1D1F] shadow-[0_1px_2px_rgba(0,0,0,0.04)] dark:bg-[#2C2C2E] dark:text-[#EBEBF5]'
                }`}
              >
                <Camera className="h-3 w-3" />
                {uploadingReceipt ? '上傳中...' : receiptKey ? '已附單' : '收據'}
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => void handleReceiptFileSelected(e)}
              />

              <button
                type="button"
                disabled={uploadingReceipt || parsingOcr}
                onClick={() => void handleAiOcrButtonClick()}
                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold transition active:scale-95 disabled:opacity-50 ${
                  ocrDraft
                    ? 'bg-[#007AFF] text-white dark:bg-[#0A84FF]'
                    : 'bg-[#007AFF]/12 text-[#007AFF] dark:bg-[#0A84FF]/20 dark:text-[#0A84FF]'
                }`}
              >
                <Sparkles className="h-3 w-3" />
                {parsingOcr ? '讀單中...' : '讀單'}
              </button>
              <input
                ref={ocrFileInputRef}
                type="file"
                accept="image/*"
                multiple
                className="hidden"
                onChange={(e) => void handleOcrFileSelected(e)}
              />

              <button
                type="button"
                onClick={() => setShowNoteInput((v) => !v)}
                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold transition ${
                  showNoteInput || note.trim()
                    ? 'bg-[#1D1D1F] text-white dark:bg-white dark:text-black'
                    : 'bg-white text-[#1D1D1F] shadow-[0_1px_2px_rgba(0,0,0,0.04)] dark:bg-[#2C2C2E] dark:text-[#EBEBF5]'
                }`}
              >
                <FileText className="h-3 w-3" />
                備註
              </button>
            </div>
          </div>

          {datePreset === 'custom' && (
            <input
              type="datetime-local"
              value={customDateTimeLocal}
              onChange={(e) => setCustomDateTimeLocal(e.target.value)}
              className="w-full rounded-xl bg-white px-3 py-1.5 text-xs font-medium text-[#1D1D1F] shadow-[0_1px_2px_rgba(0,0,0,0.03)] outline-none dark:bg-[#2C2C2E] dark:text-white"
            />
          )}

          {(() => {
            if (datePreset === 'today') return null;
            let draftIso = new Date().toISOString();
            if (datePreset === 'yesterday') {
              draftIso = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
            } else if (customDateTimeLocal) {
              try {
                draftIso = fromHkDateTimeLocalValue(customDateTimeLocal);
              } catch {
                return null;
              }
            }
            const todayKey = getHkDateKey(new Date().toISOString());
            const draftKey = getHkDateKey(draftIso);
            if (draftKey > todayKey) {
              return (
                <div className="flex items-center gap-1.5 rounded-xl border border-[#5856D6]/30 bg-[#5856D6]/10 px-3 py-1.5 text-[11px] font-semibold text-[#5856D6] dark:border-[#5E5CE6]/35 dark:bg-[#5E5CE6]/16 dark:text-[#A5A4FF]">
                  <Calendar className="h-3.5 w-3.5 shrink-0" />
                  <span>
                    未來預定日期（{draftKey}）：到期前唔會扣減現時帳戶餘額與安全餘額
                  </span>
                </div>
              );
            }
            const isPastDay = datePreset === 'yesterday' || draftKey < todayKey;
            if (!isPastDay) return null;

            const trashedIds = new Set(
              (vaultSnapshot?.trashedEntries ?? []).map((t) => t.entry.id),
            );
            const anchor = accountId ? vaultSnapshot?.balanceAnchors?.[accountId] : undefined;
            const coveredByAnchor = Boolean(
              anchor &&
                !trashedIds.has(anchor.anchorEntryId) &&
                toEpochMs(draftIso) < toEpochMs(anchor.anchorAt) &&
                (txKind !== 'transfer' ||
                  (counterAccountId &&
                    vaultSnapshot?.balanceAnchors?.[counterAccountId] &&
                    !trashedIds.has(
                      vaultSnapshot.balanceAnchors[counterAccountId]!.anchorEntryId,
                    ) &&
                    toEpochMs(draftIso) <
                      toEpochMs(vaultSnapshot.balanceAnchors[counterAccountId]!.anchorAt))),
            );

            if (coveredByAnchor) {
              return (
                <div className="flex items-center gap-1.5 rounded-xl bg-[#34C759]/10 px-3 py-1.5 text-[11px] font-semibold text-[#248A3D] dark:bg-[#30D158]/16 dark:text-[#30D158]">
                  <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                  <span>早於餘額基準：只補齊舊紀錄與圖表，不會改變現時餘額</span>
                </div>
              );
            }

            return (
              <div className="flex items-center justify-between gap-2 rounded-xl border border-[#34C759]/30 bg-[#34C759]/8 px-3 py-1.5 dark:border-[#30D158]/28 dark:bg-[#30D158]/12">
                <span className="flex items-center gap-1.5 text-[11px] font-semibold text-[#1D1D1F] dark:text-white">
                  <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-[#34C759] dark:text-[#30D158]" />
                  只補齊舊紀錄（保持現時戶口餘額不變）
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={preserveCurrentBalance}
                  onClick={() => setPreserveCurrentBalance((v) => !v)}
                  className={`relative inline-flex h-[22px] w-[38px] shrink-0 items-center rounded-full transition-colors ${
                    preserveCurrentBalance
                      ? 'bg-[#34C759] dark:bg-[#30D158]'
                      : 'bg-[#767680]/30 dark:bg-[#39393D]'
                  }`}
                >
                  <span
                    className={`inline-block h-[18px] w-[18px] transform rounded-full bg-white shadow-xs transition-transform ${
                      preserveCurrentBalance ? 'translate-x-[18px]' : 'translate-x-[2px]'
                    }`}
                  />
                </button>
              </div>
            );
          })()}

          {showInlineByokSetup && (
            <div className="space-y-2 rounded-2xl border border-[#007AFF]/25 bg-white p-3 shadow-xs animate-fade-in dark:border-[#0A84FF]/35 dark:bg-[#2C2C2E]">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="flex items-center gap-1 text-[12px] font-bold text-[#1D1D1F] dark:text-white">
                    <Sparkles className="h-3.5 w-3.5 text-[#007AFF] dark:text-[#0A84FF]" />
                    2 步免費啟用 AI 自動讀單
                  </p>
                  <p className="mt-0.5 text-[11px] leading-relaxed text-[#6E6E73] dark:text-[#AEAEB2]">
                    智帳通零伺服器、零月費，只需貼上你個人的免費 API Key（僅存於本機）：
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowInlineByokSetup(false)}
                  aria-label="關閉 AI 設定提示"
                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#767680]/12 text-[#6E6E73] dark:text-[#AEAEB2]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-[11px]">
                <a
                  href="https://aistudio.google.com/apikey"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 rounded-lg bg-[#007AFF]/10 px-2.5 py-1 font-semibold text-[#007AFF] dark:bg-[#0A84FF]/20 dark:text-[#64D2FF]"
                >
                  1. 免費領取 Gemini Key（免信用卡）
                  <ExternalLink className="h-3 w-3" />
                </a>
                <a
                  href="https://openrouter.ai/keys"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 rounded-lg bg-[#767680]/12 px-2.5 py-1 font-semibold text-[#6E6E73] dark:bg-[#767680]/28 dark:text-[#EBEBF5]"
                >
                  或 OpenRouter（香港免 VPN）
                  <ExternalLink className="h-3 w-3" />
                </a>
              </div>
              <div className="flex items-center gap-1.5">
                <input
                  type="password"
                  value={inlineApiKey}
                  onChange={(e) => setInlineApiKey(e.target.value)}
                  placeholder="2. 貼上 AIza... 或 sk-or-..."
                  className="min-w-0 flex-1 rounded-xl border border-black/[0.08] bg-[#F2F2F7] px-2.5 py-1.5 text-[12px] text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.12] dark:bg-[#1C1C1E] dark:text-white"
                />
                <button
                  type="button"
                  disabled={savingInlineKey || !inlineApiKey.trim()}
                  onClick={() => void handleSaveInlineByokKey()}
                  className="lf-accent-bg shrink-0 rounded-xl px-3 py-1.5 text-[12px] font-bold disabled:opacity-50"
                >
                  {savingInlineKey ? '啟用中...' : '啟用並讀單'}
                </button>
              </div>
            </div>
          )}

          {showNoteInput && (
            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              maxLength={240}
              placeholder="詳細備註（選填，例如：同朋友食飯 / 公司報銷單號）"
              className="w-full rounded-xl bg-white px-3 py-1.5 text-xs text-[#1D1D1F] shadow-[0_1px_2px_rgba(0,0,0,0.03)] outline-none dark:bg-[#2C2C2E] dark:text-white"
            />
          )}

          {receiptKey && receiptPreviewUrl && (
            <div className="flex items-center justify-between rounded-2xl bg-white p-2 shadow-[0_1px_2px_rgba(0,0,0,0.03)] dark:bg-[#2C2C2E]">
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    if (hideAmounts) setBlurReceiptPreview((v) => !v);
                  }}
                  title={hideAmounts ? (blurReceiptPreview ? '點擊顯示原圖' : '點擊模糊原圖') : undefined}
                  className="shrink-0 overflow-hidden rounded-lg"
                >
                  <img
                    src={receiptPreviewUrl}
                    alt="收據預覽"
                    className={`h-10 w-10 rounded-lg object-cover transition-[filter] duration-150 ${
                      hideAmounts && blurReceiptPreview ? 'blur-md scale-110' : ''
                    }`}
                  />
                </button>
                <div className="min-w-0">
                  <span className="block text-[12px] font-semibold text-[#34C759] dark:text-[#30D158]">
                    {hideAmounts && blurReceiptPreview
                      ? '已附收據（已模糊）'
                      : ocrDraft
                        ? '已附上收據圖片'
                        : '已附上收據圖片（尚未自動讀單）'}
                  </span>
                  {!ocrDraft && !parsingOcr && (
                    <span className="block text-[10px] text-[#8E8E93]">
                      點右側「一鍵讀單」可自動辨識金額與商戶
                    </span>
                  )}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  disabled={parsingOcr || uploadingReceipt}
                  onClick={() => void handleAiOcrButtonClick()}
                  className={
                    ocrDraft
                      ? 'lf-accent-soft rounded-full px-2.5 py-1 text-[11px] font-semibold'
                      : 'lf-accent-bg rounded-full px-3 py-1 text-[11px] font-bold shadow-xs'
                  }
                >
                  {parsingOcr ? '辨識中...' : ocrDraft ? '重新讀單' : '一鍵讀單'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setReceiptKey(null);
                    setReceiptPreviewUrl(null);
                    setOcrDraft(null);
                  }}
                  className="rounded-full bg-[#FF3B30]/10 px-2.5 py-1 text-[11px] font-semibold text-[#FF3B30]"
                >
                  移除
                </button>
              </div>
            </div>
          )}

          {parsingOcr && ocrProgressText && (
            <div className="rounded-xl bg-[#007AFF]/10 px-3 py-2 text-[11px] font-semibold text-[#007AFF] animate-pulse dark:bg-[#0A84FF]/18 dark:text-[#64D2FF]">
              {ocrProgressText}
            </div>
          )}

          {ocrDraft && (
            <ReceiptOcrPreview
              draft={ocrDraft}
              paymentAccounts={paymentAccounts}
              expenseAccounts={expenseAccounts}
              existingEntries={vaultSnapshot?.entries ?? []}
              defaultAccountId={accountId}
              posting={submitting}
              onApplyToForm={handleApplyOcrDraft}
              onConfirmPost={(d, accId, preserveBal) =>
                void handleConfirmOcrPost(d, accId, preserveBal)
              }
              onConfirmBatchPost={(items, accId, preserveBal) =>
                void handleConfirmOcrBatchPost(items, accId, preserveBal)
              }
              onUpgradeExistingFps={(entryId, d) =>
                void handleUpgradeExistingFpsFromOcr(entryId, d)
              }
              onOpenAiKeySetup={() => setShowInlineByokSetup(true)}
              hasByokKey={Boolean(readByokAiSettingsSync()?.apiKey)}
              hasHomeGpu={Boolean(readHomeGpuOcrConfig()?.enabled && readHomeGpuOcrConfig()?.baseUrl)}
              activeRoutingMode={ocrRoutingMode}
              onChangeRoutingMode={(next) => {
                setOcrRoutingMode(next);
                setOcrRoutingModeState(next);
                if (ocrDraft?.receiptKey && !parsingOcr) {
                  void runOcrForReceiptKey(ocrDraft.receiptKey, next);
                }
              }}
              onRetryLocal={() => {
                if (!ocrDraft?.receiptKey || parsingOcr) return;
                const targetKey = ocrDraft.receiptKey;
                setError(null);
                setParsingOcr(true);
                setOcrProgressText('正在純本機離線重讀...');
                void api
                  .parseReceiptOcr(targetKey, {
                    preferLocal: true,
                    onProgress: (msg) => setOcrProgressText(msg),
                  })
                  .then((nextDraft) => {
                    setOcrDraft(nextDraft);
                    showBriefToast('已完成本機離線重讀');
                  })
                  .catch((err) => {
                    setError(err instanceof Error ? err.message : '本機離線重讀失敗');
                  })
                  .finally(() => {
                    setParsingOcr(false);
                    setOcrProgressText(null);
                  });
              }}
              onRetryWithHomeGpu={() => {
                if (!ocrDraft?.receiptKey || parsingOcr) return;
                const targetKey = ocrDraft.receiptKey;
                setError(null);
                setParsingOcr(true);
                setOcrProgressText('正在連接屋企電腦 GPU 伺服器...');
                void api
                  .parseReceiptOcr(targetKey, {
                    forceHomeGpu: true,
                    onProgress: (msg) => setOcrProgressText(msg),
                  })
                  .then((nextDraft) => {
                    setOcrDraft(nextDraft);
                    showBriefToast('已完成屋企 GPU 重讀');
                  })
                  .catch((err) => {
                    setError(err instanceof Error ? err.message : '屋企 GPU 重讀失敗');
                  })
                  .finally(() => {
                    setParsingOcr(false);
                    setOcrProgressText(null);
                  });
              }}
              onRetryWithAiText={() => {
                if (!ocrDraft?.receiptKey || parsingOcr) return;
                const targetKey = ocrDraft.receiptKey;
                setError(null);
                setParsingOcr(true);
                setOcrProgressText('正在以個人 AI 重讀去敏文字（不傳原圖）...');
                void api
                  .parseReceiptOcr(targetKey, {
                    forceAiRedactedText: true,
                    onProgress: (msg) => setOcrProgressText(msg),
                  })
                  .then((nextDraft) => {
                    setOcrDraft(nextDraft);
                    showBriefToast('已完成 AI 去敏文字重讀');
                  })
                  .catch((err) => {
                    setError(err instanceof Error ? err.message : 'AI 去敏文字重讀失敗');
                  })
                  .finally(() => {
                    setParsingOcr(false);
                    setOcrProgressText(null);
                  });
              }}
              onRetryWithCloudVision={() => {
                if (!ocrDraft?.receiptKey || parsingOcr) return;
                const targetKey = ocrDraft.receiptKey;
                setError(null);
                setParsingOcr(true);
                setOcrProgressText('正在以個人 AI 視覺重讀收據圖片...');
                void api
                  .parseReceiptOcr(targetKey, {
                    forceCloudVision: true,
                    onProgress: (msg) => setOcrProgressText(msg),
                  })
                  .then((nextDraft) => {
                    setOcrDraft(nextDraft);
                    showBriefToast('已完成 AI 視覺重讀');
                  })
                  .catch((err) => {
                    setError(err instanceof Error ? err.message : 'AI 視覺重讀失敗');
                  })
                  .finally(() => {
                    setParsingOcr(false);
                    setOcrProgressText(null);
                  });
              }}
              onDismiss={() => setOcrDraft(null)}
            />
          )}

          {/* 折疊進階選項（標籤 / AA 追數 / 保養期）保持主畫面清爽 */}
          {(() => {
            const activeExtraCount =
              (tags.length > 0 ? 1 : 0) +
              (txKind === 'expense' && aaOpen ? 1 : 0) +
              (txKind === 'expense' && warrantyMonths !== null ? 1 : 0);
            const expanded = showMoreOptions || activeExtraCount > 0;
            return (
              <div className="space-y-2">
                <button
                  type="button"
                  onClick={() => setShowMoreOptions((v) => !v)}
                  className="flex w-full items-center justify-between rounded-2xl bg-white px-3 py-2 text-[11.5px] font-semibold text-[#6E6E73] shadow-[0_1px_2px_rgba(0,0,0,0.03)] dark:bg-[#2C2C2E] dark:text-[#AEAEB2]"
                >
                  <span className="inline-flex items-center gap-1.5">
                    <span>{txKind === 'expense' ? '更多選項（標籤・AA 夾錢・保養期）' : '更多選項（標籤／專案）'}</span>
                    {activeExtraCount > 0 && (
                      <span className="lf-accent-soft rounded-full px-1.5 py-0.5 text-[10px] font-bold">
                        {activeExtraCount} 項已設
                      </span>
                    )}
                  </span>
                  {expanded ? (
                    <ChevronUp className="h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <ChevronDown className="h-3.5 w-3.5 shrink-0" />
                  )}
                </button>

                {expanded && (
                  <div className="space-y-2">
                    <TagInput
                      tags={tags}
                      onChange={setTags}
                      suggestions={availableTags}
                      disabled={submitting}
                    />

                    {txKind === 'expense' && (
                      <>
                        <QuickEntryAaSection
                          open={aaOpen}
                          onToggle={() =>
                            setAaOpen((prev) => {
                              const next = !prev;
                              if (next && aaDraftRows.length === 0) {
                                setAaDraftRows([createAaDraftRow()]);
                              }
                              return next;
                            })
                          }
                          items={aaDraftRows}
                          maxTotalCents={convertedHkdCents}
                          onChangeItems={setAaDraftRows}
                        />

                        <div className="flex items-center justify-between gap-2 rounded-2xl bg-white px-3 py-2 shadow-[0_1px_2px_rgba(0,0,0,0.03)] dark:bg-[#2C2C2E]">
                          <span className="text-[11px] font-semibold text-[#6E6E73] dark:text-[#98989D]">
                            保養期提醒
                          </span>
                          <div className="flex items-center gap-1">
                            {(
                              [
                                { label: '無', months: null },
                                { label: '1 年', months: 12 },
                                { label: '2 年', months: 24 },
                                { label: '3 年', months: 36 },
                              ] as const
                            ).map((opt) => (
                              <button
                                key={opt.label}
                                type="button"
                                onClick={() => setWarrantyMonths(opt.months)}
                                className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold transition ${
                                  warrantyMonths === opt.months
                                    ? 'lf-accent-bg'
                                    : 'bg-[#F2F2F7] text-[#6E6E73] dark:bg-[#1C1C1E] dark:text-[#AEAEB2]'
                                }`}
                              >
                                {opt.label}
                              </button>
                            ))}
                          </div>
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>
            );
          })()}

          {toast && (
            <div className="rounded-xl bg-[#34C759] px-3 py-1.5 text-center text-xs font-semibold text-white">
              {toast}
            </div>
          )}
          {possibleDuplicate && (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-[#FF9500]/30 bg-[#FF9500]/12 px-3 py-2 text-[11px] dark:border-[#FF9F0A]/30 dark:bg-[#FF9F0A]/16">
              <div className="min-w-0 flex-1">
                <p className="font-bold text-[#C93400] dark:text-[#FF9F0A]">
                  疑似重複付款（同金額 {displayHkd(possibleDuplicate.amountCents, hideAmounts)}）
                </p>
                <p className="truncate text-[#6E6E73] dark:text-[#EBEBF5]/80">
                  已有記錄：{possibleDuplicate.merchantName}
                </p>
              </div>
              <button
                type="button"
                disabled={submitting || uploadingReceipt}
                onClick={() => void handleMergeIntoExistingDuplicate()}
                className="shrink-0 rounded-full bg-[#FF9500] px-2.5 py-1 text-[11px] font-bold text-white transition active:scale-95 disabled:opacity-50 dark:bg-[#FF9F0A] dark:text-[#1D1D1F]"
              >
                合併至原記錄
              </button>
            </div>
          )}
          {pendingGuardConfirm && (
            <div className="space-y-2 rounded-2xl border border-[#FF9500]/45 bg-[#FF9500]/12 p-3 text-[12px] dark:border-[#FF9F0A]/45 dark:bg-[#FF9F0A]/18">
              {pendingGuardConfirm.isLarge && (
                <p className="font-bold text-[#C93400] dark:text-[#FF9F0A]">
                  大額入帳二次確認：即將儲存 {displayHkd(pendingGuardConfirm.amountCents, hideAmounts)}，請確認千分位與小數點無誤。
                </p>
              )}
              {pendingGuardConfirm.isFuture && (
                <p className="font-semibold text-[#1D1D1F] dark:text-white">
                  未來預定日期（{pendingGuardConfirm.dateKey}）：將標記為「預定未到期」，到期前唔會污染或扣減現時帳戶總額。
                </p>
              )}
              <div className="grid grid-cols-2 gap-2 pt-0.5">
                <button
                  type="button"
                  onClick={() => setPendingGuardConfirm(null)}
                  className="rounded-xl bg-white py-1.5 text-[12px] font-semibold text-[#1D1D1F] shadow-xs dark:bg-[#2C2C2E] dark:text-white"
                >
                  返回修改
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => {
                    const keep = pendingGuardConfirm.keepOpen;
                    setPendingGuardConfirm(null);
                    void submitEntry(keep, true);
                  }}
                  className="rounded-xl bg-[#FF9500] py-1.5 text-[12px] font-bold text-white shadow-xs dark:bg-[#FF9F0A] dark:text-[#1D1D1F]"
                >
                  確認無誤，儲存
                </button>
              </div>
            </div>
          )}
          {error && (
            <div className="rounded-xl bg-[#FF3B30]/12 px-3 py-1.5 text-center text-xs font-medium text-[#FF3B30] dark:bg-[#FF453A]/18 dark:text-[#FF453A]">
              {maskAmountsInText(error, hideAmounts)}
            </div>
          )}
        </div>

        {/* iOS 鍵盤區：計入收支 iOS Switch + 粵語語音 + Apple Calculator 鍵盤 */}
        <div className="w-full min-w-0 shrink-0 border-t border-black/[0.06] bg-[#E5E5EA]/70 px-3 pb-3 pt-2.5 dark:border-white/[0.08] dark:bg-black/60 safe-bottom">
          <div className="mb-2 flex items-center justify-between gap-2 px-0.5">
            {txKind === 'expense' || txKind === 'refund' ? (
              <label className="inline-flex cursor-pointer items-center gap-2 text-[12px] font-medium text-[#1D1D1F] dark:text-[#EBEBF5]">
                <button
                  type="button"
                  role="switch"
                  aria-checked={includeInBudget}
                  onClick={() => setIncludeInBudget((v) => !v)}
                  className={`relative inline-flex h-[24px] w-[42px] shrink-0 items-center rounded-full transition-colors ${
                    includeInBudget
                      ? 'bg-[#34C759] dark:bg-[#30D158]'
                      : 'bg-[#767680]/30 dark:bg-[#39393D]'
                  }`}
                >
                  <span
                    className={`inline-block h-[20px] w-[20px] transform rounded-full bg-white shadow-xs transition-transform ${
                      includeInBudget ? 'translate-x-[20px]' : 'translate-x-[2px]'
                    }`}
                  />
                </button>
                <span>{includeInBudget ? '計入收支' : '不計收支'}</span>
              </label>
            ) : (
              <span className="text-[11px] text-[#8E8E93]">長按「完成」啟用連續記帳</span>
            )}

            <button
              type="button"
              onClick={handleVoiceToggle}
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[12px] font-semibold transition active:scale-95 ${
                listening
                  ? 'animate-pulse bg-[#FF3B30] text-white'
                  : 'bg-white text-[#1D1D1F] shadow-[0_1px_2px_rgba(0,0,0,0.06)] dark:bg-[#2C2C2E] dark:text-white'
              }`}
            >
              {listening ? (
                <MicOff className="h-3.5 w-3.5" />
              ) : (
                <Mic className="h-3.5 w-3.5 text-[#007AFF] dark:text-[#0A84FF]" />
              )}
              {listening ? '聆聽粵語中...' : '粵語語音'}
            </button>
          </div>

          {/* 4x4 Apple Calculator 風格鍵盤（v7.1 彈簧觸感鍵帽） */}
          <div className="grid grid-cols-4 gap-1.5">
            {KEYPAD_ROWS.flat().map((key) => {
              const isOp = '+-×÷'.includes(key);
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => handleKeyPress(key)}
                  className={`flex h-11 items-center justify-center rounded-[13px] text-[18px] font-semibold transition duration-100 active:scale-[0.92] ${
                    isOp
                      ? 'bg-[#FF9500]/16 text-[#FF9500] shadow-[inset_0_1px_0_rgba(255,255,255,0.45)] dark:bg-[#FF9F0A]/22 dark:text-[#FF9F0A] dark:shadow-none'
                      : 'bg-white text-[#1D1D1F] shadow-[0_1px_2px_rgba(0,0,0,0.08),inset_0_1px_0_rgba(255,255,255,0.9)] dark:bg-[#2C2C2E] dark:text-white dark:shadow-[inset_0_0.5px_0_rgba(255,255,255,0.1)]'
                  }`}
                >
                  {key}
                </button>
              );
            })}

            <button
              type="button"
              onClick={() => handleKeyPress('AC')}
              className="flex h-11 items-center justify-center rounded-[13px] bg-[#D1D1D6]/85 text-[13px] font-semibold text-[#1D1D1F] transition duration-100 active:scale-[0.92] dark:bg-[#3A3A3C] dark:text-white"
            >
              AC
            </button>
            <button
              type="button"
              onClick={() => handleKeyPress('BACK')}
              className="flex h-11 items-center justify-center rounded-[13px] bg-[#D1D1D6]/85 text-[#1D1D1F] transition duration-100 active:scale-[0.92] dark:bg-[#3A3A3C] dark:text-white"
              aria-label="退格"
            >
              <Delete className="h-4 w-4" />
            </button>
            <button
              type="button"
              disabled={submitting || uploadingReceipt}
              onPointerDown={handleDonePointerDown}
              onPointerUp={handleDonePointerCancel}
              onPointerLeave={handleDonePointerCancel}
              onPointerCancel={handleDonePointerCancel}
              onClick={handleDoneClick}
              onKeyDown={handleDoneKeyDown}
              className="lf-accent-cta col-span-2 flex h-11 flex-col items-center justify-center rounded-[13px] transition duration-150 active:scale-[0.96] disabled:opacity-50"
            >
              <span className="text-[15px] font-bold leading-none">
                {submitting ? '記帳中...' : continuousMode ? '完成並續記' : '完成'}
              </span>
              <span className="mt-0.5 text-[9px] text-white/85">長按連續記帳</span>
            </button>
          </div>
        </div>
    </ModalSheet>
  );
}
