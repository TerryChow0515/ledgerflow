import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ShieldCheck,
  Sparkles,
  X,
  Zap,
} from 'lucide-react';
import {
  doesAccountMatchInstitutionKey,
  formatForeignAmount,
  formatHkDateTime,
  getHkDateKey,
  inferInstitutionKeyFromText,
  normalizeMerchantName,
  type AccountDto,
  type JournalEntryDto,
  type ReceiptOcrBatchItemDto,
  type ReceiptOcrDraftDto,
} from '@ledgerflow/shared';
import { findFpsPassThroughMatches } from '../lib/fps-passthrough';
import { OCR_ROUTING_SCHEMES, type OcrRoutingMode } from '../lib/ocr-template-learning';
import { displayHkd, maskAmountsInText, usePrivacyMode } from '../lib/privacy';

interface ReceiptOcrPreviewProps {
  draft: ReceiptOcrDraftDto;
  paymentAccounts: AccountDto[];
  expenseAccounts?: AccountDto[];
  existingEntries?: JournalEntryDto[];
  defaultAccountId: string;
  posting: boolean;
  onApplyToForm: (draft: ReceiptOcrDraftDto, accountId: string) => void;
  onConfirmPost: (
    draft: ReceiptOcrDraftDto,
    accountId: string,
    preserveCurrentBalance?: boolean,
  ) => void;
  onConfirmBatchPost?: (
    items: ReceiptOcrBatchItemDto[],
    accountId: string,
    preserveCurrentBalance?: boolean,
  ) => void;
  onUpgradeExistingFps?: (targetEntryId: string, draft: ReceiptOcrDraftDto) => void;
  onOpenAiKeySetup?: () => void;
  onRetryLocal?: () => void;
  onRetryWithAiText?: () => void;
  onRetryWithCloudVision?: () => void;
  hasByokKey?: boolean;
  hasHomeGpu?: boolean;
  onRetryWithHomeGpu?: () => void;
  activeRoutingMode?: OcrRoutingMode;
  onChangeRoutingMode?: (mode: OcrRoutingMode) => void;
  onDismiss: () => void;
}

const RECEIPT_TYPE_LABELS: Record<ReceiptOcrDraftDto['receiptType'], string> = {
  restaurant: '餐廳飲食',
  supermarket: '超市拆帳',
  travel: '外幣旅遊',
  general: '一般收據',
};

const CONFIDENCE_BADGE: Record<
  ReceiptOcrDraftDto['confidence'],
  { label: string; cls: string }
> = {
  high: {
    label: '高可信度',
    cls: 'bg-[#34C759]/12 text-[#248A3D] dark:bg-[#30D158]/20 dark:text-[#30D158]',
  },
  medium: {
    label: '中可信度',
    cls: 'bg-[#FF9500]/12 text-[#C93400] dark:bg-[#FF9F0A]/20 dark:text-[#FF9F0A]',
  },
  low: {
    label: '低可信度',
    cls: 'bg-[#FF3B30]/12 text-[#D70015] dark:bg-[#FF453A]/20 dark:text-[#FF453A]',
  },
};

export function resolveDefaultOcrAccountId(params: {
  draft: Pick<ReceiptOcrDraftDto, 'accountHint' | 'suggestedExpenseAccountName'>;
  paymentAccounts: AccountDto[];
  defaultAccountId?: string;
}): string {
  const { draft, paymentAccounts, defaultAccountId } = params;
  if (paymentAccounts.length === 0) return '';

  // 1) 收據文字明確提到銀行／錢包／八達通品牌時，優先以香港機構 key 對齊（支援用戶改名如「支付寶」→ AlipayHK）
  const hint = draft.accountHint?.trim();
  if (hint) {
    const instKey = inferInstitutionKeyFromText(hint);
    if (instKey) {
      const keyHit = paymentAccounts.find((acc) =>
        doesAccountMatchInstitutionKey(acc, instKey, { allowParentFallback: false }),
      );
      if (keyHit) return keyHit.id;
    }
    const lowerHint = hint.toLowerCase();
    const tokens = lowerHint.split(/[\s/()（）-]+/).filter((t) => t.length >= 2);
    const hit = paymentAccounts.find((acc) => {
      const lower = acc.name.toLowerCase();
      return lower.includes(lowerHint) || tokens.some((tok) => lower.includes(tok));
    });
    if (hit) return hit.id;
  }

  // 2) 若預設帳戶有效且非八達通（或收據本身屬交通分類），沿用預設帳戶
  const isTransportReceipt = Boolean(
    draft.suggestedExpenseAccountName && /交通|出行/.test(draft.suggestedExpenseAccountName),
  );
  const defaultAcc = defaultAccountId
    ? paymentAccounts.find((a) => a.id === defaultAccountId)
    : undefined;
  if (defaultAcc && (defaultAcc.subType !== 'octopus' || isTransportReceipt)) {
    return defaultAcc.id;
  }

  // 3) 避免非交通類一般收據誤預設為八達通：優先銀行戶口 → 信用卡 → 現金 → 其他非八達通帳戶
  const isOctopus = (a: AccountDto) => a.subType === 'octopus' || /八達通|octopus/i.test(a.name);
  return (
    paymentAccounts.find((a) => a.kind === 'asset' && a.subType === 'bank')?.id ??
    paymentAccounts.find((a) => a.kind === 'liability')?.id ??
    paymentAccounts.find((a) => a.kind === 'asset' && a.subType === 'cash')?.id ??
    paymentAccounts.find((a) => !isOctopus(a))?.id ??
    paymentAccounts[0]!.id
  );
}

export function ReceiptOcrPreview({
  draft,
  paymentAccounts,
  expenseAccounts = [],
  existingEntries = [],
  defaultAccountId,
  posting,
  onApplyToForm,
  onConfirmPost,
  onConfirmBatchPost,
  onUpgradeExistingFps,
  onOpenAiKeySetup,
  onRetryLocal,
  onRetryWithAiText,
  onRetryWithCloudVision,
  hasByokKey = false,
  hasHomeGpu = false,
  onRetryWithHomeGpu,
  activeRoutingMode,
  onChangeRoutingMode,
  onDismiss,
}: ReceiptOcrPreviewProps) {
  const [hideAmounts] = usePrivacyMode();
  const [showEngineSwitcher, setShowEngineSwitcher] = useState(false);
  const batchFpsMatches = useMemo(() => {
    const items = draft.batchItems ?? [];
    if (items.length < 2) return new Map<string, JournalEntryDto>();
    return findFpsPassThroughMatches(
      existingEntries,
      items.map((item, idx) => ({
        id: String(idx),
        occurredAt: item.occurredAt,
        merchantName: item.merchantName,
        amountCents: item.amountCents,
        txKind: item.txKind,
        expenseAccountId: item.suggestedExpenseAccountId,
        receiptKey: item.receiptKey ?? null,
      })),
      { windowHours: 48 },
    ).upgradeTargetsByIncomingId;
  }, [draft.batchItems, existingEntries]);

  const matchedBankEntryIds = useMemo(() => {
    const ids = new Set<string>();
    for (const entry of batchFpsMatches.values()) ids.add(entry.id);
    return ids;
  }, [batchFpsMatches]);

  const existingFingerprints = useMemo(() => {
    const exact = new Set<string>();
    const dateAmount = new Set<string>();
    for (const e of existingEntries) {
      if (matchedBankEntryIds.has(e.id)) continue;
      const dk = getHkDateKey(e.occurredAt);
      exact.add(`${dk}|${e.amountCents}|${normalizeMerchantName(e.merchantName)}`);
      if (e.txKind === 'expense') {
        dateAmount.add(`${dk}|${e.amountCents}`);
      }
    }
    return { exact, dateAmount };
  }, [existingEntries, matchedBankEntryIds]);

  const primaryBankAccountId = useMemo(
    () => paymentAccounts.find((a) => a.kind === 'asset' && a.subType === 'bank')?.id ?? null,
    [paymentAccounts],
  );

  const buildInitialBatchRows = useMemo(
    () =>
      (draft.batchItems ?? []).map((item, idx) => {
        const matchedBankEntry = batchFpsMatches.get(String(idx)) ?? null;
        const dk = getHkDateKey(item.occurredAt);
        const fp = `${dk}|${item.amountCents}|${normalizeMerchantName(item.merchantName)}`;
        const isDuplicate =
          !matchedBankEntry &&
          (existingFingerprints.exact.has(fp) ||
            (item.txKind === 'expense' &&
              existingFingerprints.dateAmount.has(`${dk}|${item.amountCents}`)));
        const bankPayAccName =
          matchedBankEntry?.lines.find((l) => l.accountKind === 'asset' || l.accountKind === 'liability')
            ?.accountName ?? null;
        return {
          ...item,
          counterAccountId:
            item.counterAccountId ??
            (item.txKind === 'transfer' ? primaryBankAccountId : null),
          matchedBankEntryId: matchedBankEntry?.id ?? null,
          matchedBankAccountName: bankPayAccName,
          isDuplicate,
          selected: matchedBankEntry ? true : !item.isPaymentNotice && !isDuplicate,
        };
      }),
    [draft.batchItems, batchFpsMatches, existingFingerprints, primaryBankAccountId],
  );

  const matchedHintAccountId = useMemo(() => {
    const hint = draft.accountHint?.trim();
    if (!hint) return '';
    const instKey = inferInstitutionKeyFromText(hint);
    if (instKey) {
      const keyHit = paymentAccounts.find((acc) =>
        doesAccountMatchInstitutionKey(acc, instKey, { allowParentFallback: false }),
      );
      if (keyHit) return keyHit.id;
    }
    const lowerHint = hint.toLowerCase();
    const tokens = lowerHint.split(/[\s/()（）-]+/).filter((t) => t.length >= 2);
    const hit = paymentAccounts.find((acc) => {
      const lower = acc.name.toLowerCase();
      return lower.includes(lowerHint) || tokens.some((tok) => lower.includes(tok));
    });
    return hit?.id ?? '';
  }, [draft.accountHint, paymentAccounts]);

  const [selectedAccountId, setSelectedAccountId] = useState<string>(() =>
    resolveDefaultOcrAccountId({ draft, paymentAccounts, defaultAccountId }),
  );

  const selectedAccount = useMemo(
    () => paymentAccounts.find((a) => a.id === selectedAccountId) ?? null,
    [paymentAccounts, selectedAccountId],
  );

  const isSelectedAccountWallet = useMemo(() => {
    if (!selectedAccount || selectedAccount.kind !== 'asset') return false;
    const walletKeys = ['alipayhk', 'payme', 'wechat_pay_hk', 'tap_and_go', 'boc_pay'];
    if (
      walletKeys.some((k) =>
        doesAccountMatchInstitutionKey(selectedAccount, k, { allowParentFallback: false }),
      )
    ) {
      return true;
    }
    return /alipay|支付寶|payme|wechat|微信|tap\s*(?:&|and)\s*go|拍住賞|boc\s*pay/i.test(
      selectedAccount.name,
    );
  }, [selectedAccount]);

  const isAlipayBatch = useMemo(() => {
    if (draft.accountHint === 'AlipayHK') return true;
    return Boolean(
      selectedAccount &&
        doesAccountMatchInstitutionKey(selectedAccount, 'alipayhk', { allowParentFallback: false }),
    );
  }, [draft.accountHint, selectedAccount]);

  const isBatch = Boolean(draft.batchItems && draft.batchItems.length >= 2);
  const isPastDraft = useMemo(() => {
    const todayHk = getHkDateKey(new Date().toISOString());
    return Boolean(draft.occurredAt && getHkDateKey(draft.occurredAt) < todayHk);
  }, [draft.occurredAt]);
  const [preserveCurrentBalance, setPreserveCurrentBalance] = useState<boolean>(
    isBatch || isPastDraft,
  );
  const [batchRows, setBatchRows] = useState<
    Array<
      ReceiptOcrBatchItemDto & {
        isDuplicate: boolean;
        selected: boolean;
        matchedBankEntryId: string | null;
        matchedBankAccountName: string | null;
      }
    >
  >(buildInitialBatchRows);

  useEffect(() => {
    setPreserveCurrentBalance(isBatch || isPastDraft);
  }, [draft.receiptKey, isBatch, isPastDraft]);

  useEffect(() => {
    setSelectedAccountId(
      resolveDefaultOcrAccountId({ draft, paymentAccounts, defaultAccountId }),
    );
  }, [draft.receiptKey, draft.accountHint, draft.suggestedExpenseAccountName, matchedHintAccountId]);

  useEffect(() => {
    setBatchRows(buildInitialBatchRows);
  }, [buildInitialBatchRows]);

  const selectedBatchItems = useMemo(
    () => batchRows.filter((r) => r.selected),
    [batchRows],
  );

  const isForeign = draft.originalCurrency !== 'HKD';
  const hasSplits = draft.suggestedSplits.length >= 2 && !isForeign;
  const badge = CONFIDENCE_BADGE[draft.confidence];
  const isLocalOcr = draft.ocrEngine === 'local_ocr';
  const hasPrivacyShieldBlock = draft.warnings.some((w) => w.includes('自動私隱防護'));

  const singleFpsMatch = useMemo(() => {
    if (isBatch || isForeign || draft.amountCents <= 0) return null;
    const res = findFpsPassThroughMatches(existingEntries, [
      {
        id: 'single_ocr',
        occurredAt: draft.occurredAt,
        merchantName: draft.merchantName,
        amountCents: draft.amountCents,
        txKind: 'expense',
        expenseAccountId: draft.suggestedExpenseAccountId,
        receiptKey: draft.receiptKey,
      },
    ]);
    return res.upgradeTargetsByIncomingId.get('single_ocr') ?? null;
  }, [isBatch, isForeign, existingEntries, draft]);

  return (
    <div className="space-y-2.5 rounded-2xl border border-[#007AFF]/25 bg-white p-3 shadow-[0_2px_10px_rgba(0,122,255,0.08)] animate-fade-in dark:border-[#0A84FF]/35 dark:bg-[#2C2C2E]">
      <div className="flex items-start justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1 rounded-full bg-[#007AFF]/12 px-2 py-0.5 text-[11px] font-semibold text-[#007AFF] dark:bg-[#0A84FF]/22 dark:text-[#0A84FF]">
            {isLocalOcr ? <Zap className="h-3 w-3" /> : <Sparkles className="h-3 w-3" />}
            {isBatch
              ? `${isLocalOcr ? '本機讀到' : 'AI 讀到'} ${batchRows.length} 筆交易（未入帳）`
              : draft.ocrTier === 'home_gpu_vision'
                ? '屋企 GPU 視覺解析（$0）'
                : draft.ocrTier === 'home_gpu_text'
                  ? '屋企 GPU 去敏解析（$0）'
                  : draft.ocrTier === 'ai_redacted_text'
                    ? 'AI 去敏文字精準解析（不傳原圖）'
                    : draft.ocrTier === 'ai_vision'
                      ? 'AI 視覺讀單（未入帳）'
                      : isLocalOcr
                        ? '本機離線讀單（免 Key）'
                        : 'AI 讀單草稿（未入帳）'}
          </span>
          {draft.ocrTier === 'local_template' && draft.matchedTemplateRuleName && (
            <span className="rounded-full bg-[#34C759]/12 px-2 py-0.5 text-[10px] font-semibold text-[#248A3D] dark:bg-[#30D158]/20 dark:text-[#30D158]">
              已學版式「{draft.matchedTemplateRuleName}」· 0 Token
            </span>
          )}
          {isLocalOcr && !hasByokKey && onOpenAiKeySetup && !hasPrivacyShieldBlock && (
            <button
              type="button"
              onClick={onOpenAiKeySetup}
              className="rounded-full bg-[#5856D6]/12 px-2 py-0.5 text-[10px] font-semibold text-[#5856D6] dark:bg-[#5E5CE6]/22 dark:text-[#A5A4FF]"
            >
              選填免費 AI Key
            </button>
          )}
          <span className="rounded-full bg-[#767680]/12 px-2 py-0.5 text-[10px] font-semibold text-[#6E6E73] dark:bg-[#767680]/28 dark:text-[#AEAEB2]">
            {RECEIPT_TYPE_LABELS[draft.receiptType]}
          </span>
          <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${badge.cls}`}>
            {badge.label}
          </span>
        </div>

        <button
          type="button"
          onClick={onDismiss}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#767680]/12 text-[#6E6E73] active:scale-95 dark:bg-[#767680]/28 dark:text-[#AEAEB2]"
          aria-label="關閉 AI 讀單預覽"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* 快捷切換分流方案／改用其他引擎重讀同一張單（預設收合保持預覽清爽） */}
      {(onChangeRoutingMode || onRetryLocal || (hasHomeGpu && onRetryWithHomeGpu) || (hasByokKey && (onRetryWithAiText || onRetryWithCloudVision))) && (
        <div className="space-y-1.5">
          <button
            type="button"
            disabled={posting}
            onClick={() => setShowEngineSwitcher((v) => !v)}
            className="inline-flex items-center gap-1 rounded-full bg-[#F2F2F7] px-2.5 py-1 text-[10px] font-semibold text-[#6E6E73] disabled:opacity-50 dark:bg-[#1C1C1E] dark:text-[#AEAEB2]"
          >
            <span>換個方式重讀</span>
            {showEngineSwitcher ? (
              <ChevronUp className="h-3 w-3" />
            ) : (
              <ChevronDown className="h-3 w-3" />
            )}
          </button>
          {showEngineSwitcher && (
            <div className="flex flex-wrap items-center gap-1.5 rounded-xl bg-[#F2F2F7]/75 px-2.5 py-1.5 dark:bg-[#1C1C1E]/85">
              {activeRoutingMode && onChangeRoutingMode && (
                <select
                  aria-label="選擇 OCR 分流方案"
                  value={activeRoutingMode}
                  disabled={posting}
                  onChange={(e) => {
                    setShowEngineSwitcher(false);
                    onChangeRoutingMode(e.target.value as OcrRoutingMode);
                  }}
                  className="rounded-lg bg-white px-2 py-0.5 text-[10px] font-semibold text-[#1D1D1F] outline-none disabled:opacity-50 dark:bg-[#2C2C2E] dark:text-white"
                >
                  {OCR_ROUTING_SCHEMES.map((s) => (
                    <option key={s.value} value={s.value}>
                      方案：{s.shortLabel}
                    </option>
                  ))}
                </select>
              )}
              <span className="text-[9.5px] font-medium text-[#8E8E93]">重讀：</span>
              {!isLocalOcr && onRetryLocal && (
                <button
                  type="button"
                  disabled={posting}
                  onClick={() => {
                    setShowEngineSwitcher(false);
                    onRetryLocal();
                  }}
                  className="rounded-full bg-white px-2 py-0.5 text-[10px] font-semibold text-[#6E6E73] disabled:opacity-50 dark:bg-[#2C2C2E] dark:text-[#AEAEB2]"
                >
                  本機離線
                </button>
              )}
              {hasHomeGpu &&
                onRetryWithHomeGpu &&
                draft.ocrTier !== 'home_gpu_vision' &&
                draft.ocrTier !== 'home_gpu_text' && (
                  <button
                    type="button"
                    disabled={posting}
                    onClick={() => {
                      setShowEngineSwitcher(false);
                      onRetryWithHomeGpu();
                    }}
                    className="rounded-full bg-[#007AFF]/14 px-2 py-0.5 text-[10px] font-semibold text-[#007AFF] disabled:opacity-50 dark:bg-[#0A84FF]/22 dark:text-[#64D2FF]"
                  >
                    屋企 GPU
                  </button>
                )}
              {hasByokKey && onRetryWithAiText && draft.ocrTier !== 'ai_redacted_text' && (
                <button
                  type="button"
                  disabled={posting}
                  onClick={() => {
                    setShowEngineSwitcher(false);
                    onRetryWithAiText();
                  }}
                  className="rounded-full bg-[#5856D6]/14 px-2 py-0.5 text-[10px] font-semibold text-[#5856D6] disabled:opacity-50 dark:bg-[#5E5CE6]/22 dark:text-[#A5A4FF]"
                >
                  AI 去敏文字
                </button>
              )}
              {hasByokKey &&
                !hasPrivacyShieldBlock &&
                onRetryWithCloudVision &&
                draft.ocrTier !== 'ai_vision' && (
                  <button
                    type="button"
                    disabled={posting}
                    onClick={() => {
                      setShowEngineSwitcher(false);
                      onRetryWithCloudVision();
                    }}
                    className="rounded-full bg-[#FF9500]/14 px-2 py-0.5 text-[10px] font-semibold text-[#C93400] disabled:opacity-50 dark:bg-[#FF9F0A]/20 dark:text-[#FF9F0A]"
                  >
                    AI 視覺
                  </button>
                )}
            </div>
          )}
        </div>
      )}

      {isLocalOcr && draft.confidence !== 'high' && onOpenAiKeySetup && !hasPrivacyShieldBlock && (
        <div className="flex items-center gap-1.5 rounded-xl bg-[#5856D6]/10 px-2.5 py-1.5 text-[10px] font-medium text-[#5856D6] dark:bg-[#5E5CE6]/18 dark:text-[#A5A4FF]">
          <Sparkles className="h-3.5 w-3.5 shrink-0" />
          <span>
            本機離線辨識信心偏低？可直接微調金額／商戶，或按上方「選填免費 AI Key」改用 AI 讀單提升準確度。
          </span>
        </div>
      )}

      {isBatch && isAlipayBatch && (
        <div className="flex items-start gap-2 rounded-xl border border-[#007AFF]/20 bg-[#007AFF]/8 px-2.5 py-2 text-[10.5px] leading-relaxed text-[#0055B3] dark:border-[#0A84FF]/30 dark:bg-[#0A84FF]/14 dark:text-[#64D2FF]">
          <ArrowLeftRight className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            {batchFpsMatches.size > 0
              ? `已自動配對 ${batchFpsMatches.size} 筆銀行「轉賬交易／FPS」紀錄（將就地升級免重計）。`
              : '未見同額銀行扣款？'}
            提示：於 AlipayHK 頂部按「餘額」分頁可只睇餘額扣款；右上角「申請匯出」可取得含付款方式嘅官方紀錄。
          </span>
        </div>
      )}

      {isBatch ? (
        <div className="space-y-1.5">
          {batchRows.length >= 2 && (
            <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-semibold">
              <button
                type="button"
                onClick={() =>
                  setBatchRows((prev) => prev.map((r) => ({ ...r, selected: true })))
                }
                className="rounded-full bg-[#767680]/14 px-2.5 py-1 text-[#1D1D1F] active:opacity-70 dark:bg-[#767680]/28 dark:text-white"
              >
                全選
              </button>
              <button
                type="button"
                onClick={() =>
                  setBatchRows((prev) =>
                    prev.map((r) => ({
                      ...r,
                      selected: r.matchedBankEntryId ? true : !r.isDuplicate && !r.isPaymentNotice,
                    })),
                  )
                }
                className="rounded-full bg-[#007AFF]/10 px-2.5 py-1 text-[#007AFF] active:opacity-70 dark:bg-[#0A84FF]/20 dark:text-[#64D2FF]"
              >
                只選未重複
              </button>
              <button
                type="button"
                onClick={() =>
                  setBatchRows((prev) => prev.map((r) => ({ ...r, selected: false })))
                }
                className="rounded-full bg-[#767680]/14 px-2.5 py-1 text-[#6E6E73] active:opacity-70 dark:bg-[#767680]/28 dark:text-[#AEAEB2]"
              >
                全不選
              </button>
            </div>
          )}
          <div className="max-h-60 space-y-1.5 overflow-y-auto pr-0.5">
          {batchRows.map((row, idx) => {
            const uncatAcc = expenseAccounts.find((c) => c.name === '待分類');
            const exceedsWalletBalance =
              !row.matchedBankEntryId &&
              isSelectedAccountWallet &&
              selectedAccount !== null &&
              selectedAccount.balanceCents >= 0 &&
              row.txKind !== 'income' &&
              row.amountCents > selectedAccount.balanceCents;
            const amountSign =
              row.txKind === 'income' || row.txKind === 'refund' ? '+' : '-';
            return (
              <div
                key={`${row.merchantName}-${row.amountCents}-${idx}`}
                className={`space-y-1.5 rounded-xl border px-2.5 py-2 transition ${
                  row.selected
                    ? 'border-black/[0.08] bg-[#F2F2F7]/75 dark:border-white/[0.1] dark:bg-[#1C1C1E]'
                    : 'border-transparent bg-[#F2F2F7]/40 opacity-55 dark:bg-[#1C1C1E]/40'
                }`}
              >
                <div className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={row.selected}
                    onChange={(e) =>
                      setBatchRows((prev) =>
                        prev.map((r, i) => (i === idx ? { ...r, selected: e.target.checked } : r)),
                      )
                    }
                    className="h-4 w-4 shrink-0 rounded accent-[#007AFF]"
                  />
                  <span className="shrink-0 font-mono text-[10px] text-[#8E8E93]">
                    {getHkDateKey(row.occurredAt).slice(5)}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-[12px] font-semibold text-[#1D1D1F] dark:text-white">
                    {row.merchantName}
                  </span>
                  <span
                    className={`shrink-0 text-[12px] font-bold tabular-nums ${
                      row.txKind === 'income' || row.txKind === 'refund'
                        ? 'text-[#34C759] dark:text-[#30D158]'
                        : row.txKind === 'transfer'
                          ? 'text-[#5856D6] dark:text-[#A5A4FF]'
                          : 'text-[#1D1D1F] dark:text-white'
                    }`}
                  >
                    {amountSign}
                    {displayHkd(row.amountCents, hideAmounts)}
                  </span>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-1.5 pl-6">
                  <div className="flex flex-wrap items-center gap-1">
                    {row.matchedBankEntryId && (
                      <span className="inline-flex items-center gap-1 rounded-md bg-[#007AFF]/14 px-1.5 py-0.5 text-[10px] font-bold text-[#007AFF] dark:bg-[#0A84FF]/22 dark:text-[#64D2FF]">
                        <ArrowLeftRight className="h-2.5 w-2.5" />
                        銀行自動轉帳 · 已配對「{row.matchedBankAccountName || '銀行'}」（將升級原紀錄免重計）
                      </span>
                    )}
                    {exceedsWalletBalance && (
                      <span className="rounded-md bg-[#FF9500]/16 px-1.5 py-0.5 text-[10px] font-bold text-[#C93400] dark:text-[#FF9F0A]">
                        高於餘額 · 疑為銀行自動轉帳
                      </span>
                    )}
                    {row.txKind === 'income' && (
                      <span className="rounded-md bg-[#34C759]/14 px-1.5 py-0.5 text-[10px] font-bold text-[#248A3D] dark:text-[#30D158]">
                        收款／收入
                      </span>
                    )}
                    {row.txKind === 'transfer' && (
                      <span className="rounded-md bg-[#5856D6]/14 px-1.5 py-0.5 text-[10px] font-bold text-[#5856D6] dark:text-[#A5A4FF]">
                        過數／轉帳
                      </span>
                    )}
                    {row.isDuplicate && (
                      <span className="rounded-md bg-[#FF9500]/16 px-1.5 py-0.5 text-[10px] font-bold text-[#C93400] dark:text-[#FF9F0A]">
                        已入帳（自動略過）
                      </span>
                    )}
                    {row.isPaymentNotice && (
                      <span className="rounded-md bg-[#5856D6]/14 px-1.5 py-0.5 text-[10px] font-bold text-[#5856D6] dark:text-[#A5A4FF]">
                        還卡數項（已略過）
                      </span>
                    )}
                    {row.txKind === 'refund' && !row.isPaymentNotice && (
                      <span className="rounded-md bg-[#FF9500]/14 px-1.5 py-0.5 text-[10px] font-bold text-[#C93400] dark:text-[#FF9F0A]">
                        退款/CR
                      </span>
                    )}
                  </div>

                  {row.txKind === 'transfer' && (
                    <div className="flex items-center gap-1">
                      <select
                        value={row.counterAccountId ?? ''}
                        onChange={(e) =>
                          setBatchRows((prev) =>
                            prev.map((r, i) =>
                              i === idx ? { ...r, counterAccountId: e.target.value || null } : r,
                            ),
                          )
                        }
                        className="rounded-lg bg-white px-1.5 py-0.5 text-[10px] font-medium text-[#1D1D1F] dark:bg-[#2C2C2E] dark:text-white"
                      >
                        <option value="">揀對方帳戶</option>
                        {paymentAccounts
                          .filter((a) => a.id !== (row.overrideAccountId || selectedAccountId))
                          .map((a) => (
                            <option key={a.id} value={a.id}>
                              → {a.name}
                            </option>
                          ))}
                      </select>
                      <button
                        type="button"
                        onClick={() =>
                          setBatchRows((prev) =>
                            prev.map((r, i) =>
                              i === idx
                                ? {
                                    ...r,
                                    txKind: 'expense',
                                    suggestedExpenseAccountId:
                                      r.suggestedExpenseAccountId || uncatAcc?.id || '',
                                    suggestedExpenseAccountName:
                                      r.suggestedExpenseAccountName || uncatAcc?.name || '待分類',
                                  }
                                : r,
                            ),
                          )
                        }
                        className="rounded-lg bg-[#767680]/14 px-1.5 py-0.5 text-[10px] font-semibold text-[#6E6E73] dark:text-[#AEAEB2]"
                      >
                        改為支出
                      </button>
                    </div>
                  )}

                  {expenseAccounts.length > 0 && (row.txKind === 'expense' || row.txKind === 'refund') && (
                    <div className="flex flex-wrap items-center gap-1">
                      {row.isP2pTransfer && row.txKind === 'expense' && (
                        <button
                          type="button"
                          onClick={() =>
                            setBatchRows((prev) =>
                              prev.map((r, i) =>
                                i === idx
                                  ? {
                                      ...r,
                                      txKind: 'transfer',
                                      counterAccountId:
                                        r.counterAccountId ??
                                        paymentAccounts.find(
                                          (a) =>
                                            a.kind === 'asset' &&
                                            a.subType === 'bank' &&
                                            a.id !== (r.overrideAccountId || selectedAccountId),
                                        )?.id ??
                                        null,
                                    }
                                  : r,
                              ),
                            )
                          }
                          className="rounded-lg bg-[#5856D6]/14 px-1.5 py-0.5 text-[10px] font-semibold text-[#5856D6] dark:bg-[#5E5CE6]/22 dark:text-[#A5A4FF]"
                        >
                          轉帳
                        </button>
                      )}
                      {!row.matchedBankEntryId && paymentAccounts.length > 1 && (
                        <select
                          aria-label="付款來源覆寫"
                          value={row.overrideAccountId ?? ''}
                          onChange={(e) =>
                            setBatchRows((prev) =>
                              prev.map((r, i) =>
                                i === idx ? { ...r, overrideAccountId: e.target.value || null } : r,
                              ),
                            )
                          }
                          className="rounded-lg bg-white px-1.5 py-0.5 text-[10px] font-medium text-[#6E6E73] dark:bg-[#2C2C2E] dark:text-[#AEAEB2]"
                        >
                          <option value="">跟隨上方帳戶</option>
                          {paymentAccounts
                            .filter((a) => a.id !== selectedAccountId)
                            .map((a) => (
                              <option key={a.id} value={a.id}>
                                改由 {a.name}
                              </option>
                            ))}
                        </select>
                      )}
                      <select
                        value={row.suggestedExpenseAccountId}
                        onChange={(e) => {
                          const nextId = e.target.value;
                          const nextName =
                            expenseAccounts.find((c) => c.id === nextId)?.name ??
                            row.suggestedExpenseAccountName;
                          setBatchRows((prev) =>
                            prev.map((r, i) =>
                              i === idx
                                ? {
                                    ...r,
                                    suggestedExpenseAccountId: nextId,
                                    suggestedExpenseAccountName: nextName,
                                  }
                                : r,
                            ),
                          );
                        }}
                        className="rounded-lg bg-white px-2 py-0.5 text-[10px] font-medium text-[#1D1D1F] dark:bg-[#2C2C2E] dark:text-white"
                      >
                        {expenseAccounts.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
          </div>
        </div>
      ) : (
        <div className="flex items-baseline justify-between gap-2 rounded-xl bg-[#F2F2F7] px-3 py-2 dark:bg-[#1C1C1E]">
          <div className="min-w-0">
            <p className="truncate text-[14px] font-bold text-[#1D1D1F] dark:text-white">
              {draft.merchantName}
            </p>
            <p className="mt-0.5 text-[11px] text-[#8E8E93]">
              {formatHkDateTime(draft.occurredAt)}
              {!hasSplits ? ` · ${draft.suggestedExpenseAccountName}` : ' · 超市多分類拆帳'}
            </p>
          </div>
          <div className="shrink-0 text-right">
            <p className="text-[16px] font-bold tabular-nums text-[#1D1D1F] dark:text-white">
              {displayHkd(draft.amountCents, hideAmounts)}
            </p>
            {isForeign && (
              <p className="text-[10px] font-medium tabular-nums text-[#007AFF] dark:text-[#0A84FF]">
                {hideAmounts
                  ? '••••'
                  : `${formatForeignAmount(draft.originalAmountCents, draft.originalCurrency)} × ${draft.fxRate}`}
              </p>
            )}
          </div>
        </div>
      )}

      {hasSplits && (
        <div className="space-y-1 rounded-xl bg-[#F2F2F7]/80 p-2.5 dark:bg-[#1C1C1E]/80">
          <p className="text-[10px] font-semibold text-[#6E6E73] dark:text-[#98989D]">
            建議拆帳明細（共 {draft.suggestedSplits.length} 項）
          </p>
          {draft.suggestedSplits.map((item, idx) => (
            <div
              key={`${item.expenseAccountId}-${idx}`}
              className="flex items-center justify-between gap-2 text-[11px]"
            >
              <div className="min-w-0 truncate text-[#1D1D1F] dark:text-[#EBEBF5]">
                <span className="font-semibold">{item.name}</span>
                <span className="ml-1.5 text-[#8E8E93]">({item.expenseAccountName})</span>
              </div>
              <span className="shrink-0 font-semibold tabular-nums text-[#1D1D1F] dark:text-white">
                {displayHkd(item.amountCents, hideAmounts)}
              </span>
            </div>
          ))}
        </div>
      )}

      {draft.note && (
        <p className="truncate text-[11px] text-[#6E6E73] dark:text-[#98989D]">
          備註：{maskAmountsInText(draft.note, hideAmounts)}
        </p>
      )}

      {draft.suggestedTemplateRule && (
        <div className="flex items-start gap-1.5 rounded-xl bg-[#5856D6]/10 px-2.5 py-1.5 text-[10.5px] font-medium text-[#5856D6] dark:bg-[#5E5CE6]/18 dark:text-[#A5A4FF]">
          <Sparkles className="mt-0.5 h-3 w-3 shrink-0" />
          <span>
            已自動蒸餾並學習「{draft.suggestedTemplateRule.name}」版式規則，下次免 Token 秒速辨識（可於設定上傳分享俾社群）。
          </span>
        </div>
      )}

      {draft.warnings.length > 0 && (
        <div className="space-y-1.5">
          {draft.warnings.map((w, i) => {
            const isShieldWarning = w.includes('自動私隱防護');
            return isShieldWarning ? (
              <div
                key={i}
                className="flex items-start gap-1.5 rounded-xl bg-[#34C759]/12 px-2.5 py-2 text-[11px] font-medium text-[#248A3D] dark:bg-[#30D158]/20 dark:text-[#30D158]"
              >
                <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{maskAmountsInText(w, hideAmounts)}</span>
              </div>
            ) : (
              <div
                key={i}
                className="flex items-start gap-1.5 rounded-xl bg-[#FF9500]/10 px-2.5 py-2 text-[11px] text-[#C93400] dark:bg-[#FF9F0A]/15 dark:text-[#FF9F0A]"
              >
                <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
                <span>{maskAmountsInText(w, hideAmounts)}</span>
              </div>
            );
          })}
        </div>
      )}

      <div className="flex items-center justify-between gap-2">
        <label className="text-[11px] font-medium text-[#6E6E73] dark:text-[#98989D]">
          付款帳戶
        </label>
        <select
          value={selectedAccountId}
          onChange={(e) => setSelectedAccountId(e.target.value)}
          className="min-w-0 flex-1 rounded-xl bg-[#F2F2F7] px-2.5 py-1.5 text-[12px] font-medium text-[#1D1D1F] outline-none dark:bg-[#1C1C1E] dark:text-white"
        >
          {paymentAccounts.map((acc) => (
            <option key={acc.id} value={acc.id}>
              {acc.name} {acc.kind === 'liability' ? '(卡)' : ''}
            </option>
          ))}
        </select>
      </div>

      {singleFpsMatch && onUpgradeExistingFps && (
        <div className="space-y-1.5 rounded-xl border border-[#007AFF]/30 bg-[#007AFF]/8 p-2.5 dark:border-[#0A84FF]/35 dark:bg-[#0A84FF]/14">
          <p className="flex items-center gap-1.5 text-[11.5px] font-bold text-[#007AFF] dark:text-[#64D2FF]">
            <ArrowLeftRight className="h-3.5 w-3.5 shrink-0" />
            偵測到同額銀行「{singleFpsMatch.merchantName}」({displayHkd(singleFpsMatch.amountCents, hideAmounts)}) 待分類紀錄
          </p>
          <button
            type="button"
            disabled={posting}
            onClick={() => onUpgradeExistingFps(singleFpsMatch.id, draft)}
            className="w-full rounded-lg bg-[#007AFF] py-1.5 text-[11.5px] font-bold text-white transition active:scale-[0.99] disabled:opacity-50 dark:bg-[#0A84FF]"
          >
            一鍵升級原 FPS 為「{draft.merchantName}」並附上收據（免重計）
          </button>
        </div>
      )}

      {(isBatch || isPastDraft) && (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-[#34C759]/30 bg-[#34C759]/8 px-2.5 py-2 dark:border-[#30D158]/28 dark:bg-[#30D158]/12">
          <span className="flex items-center gap-1.5 text-[11px] font-semibold text-[#1D1D1F] dark:text-white">
            <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-[#34C759] dark:text-[#30D158]" />
            只補齊舊單資料（保持現時餘額不變）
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
      )}

      {!isBatch && draft.confidence === 'low' && (
        <div className="space-y-1.5 rounded-xl bg-[#FF9500]/10 px-2.5 py-2 text-[10.5px] text-[#C93400] dark:bg-[#FF9F0A]/15 dark:text-[#FF9F0A]">
          <p className="leading-relaxed">
            辨識信心偏低：點「套用至表單」修正商戶或分類並入帳，系統會自動記住版式，下次免 Token 秒速讀單。
          </p>
          {hasHomeGpu && onRetryWithHomeGpu && draft.ocrTier !== 'home_gpu_vision' ? (
            <button
              type="button"
              disabled={posting}
              onClick={onRetryWithHomeGpu}
              className="rounded-lg bg-[#007AFF] px-2.5 py-1 text-[10.5px] font-semibold text-white active:opacity-80 disabled:opacity-50 dark:bg-[#0A84FF]"
            >
              改用屋企 GPU 視覺重讀 ($0)
            </button>
          ) : hasByokKey && onRetryWithAiText ? (
            <button
              type="button"
              disabled={posting}
              onClick={onRetryWithAiText}
              className="rounded-lg bg-[#5856D6] px-2.5 py-1 text-[10.5px] font-semibold text-white active:opacity-80 disabled:opacity-50 dark:bg-[#5E5CE6]"
            >
              改用 AI 去敏重讀
            </button>
          ) : null}
        </div>
      )}

      {isBatch && onConfirmBatchPost ? (
        <button
          type="button"
          disabled={posting || !selectedAccountId || selectedBatchItems.length === 0}
          onClick={() =>
            onConfirmBatchPost(selectedBatchItems, selectedAccountId, preserveCurrentBalance)
          }
          className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-[#34C759] py-2.5 text-[12px] font-bold text-white transition active:opacity-80 disabled:opacity-50 dark:bg-[#30D158]"
        >
          <CheckCircle2 className="h-4 w-4" />
          {posting
            ? '批次入帳中...'
            : `一鍵批次入帳（已選 ${selectedBatchItems.length} 筆）`}
        </button>
      ) : (
        <div className="grid grid-cols-2 gap-2 pt-0.5">
          <button
            type="button"
            disabled={posting}
            onClick={() => onApplyToForm(draft, selectedAccountId)}
            className="rounded-xl bg-[#767680]/12 py-2 text-[12px] font-semibold text-[#1D1D1F] transition active:opacity-75 disabled:opacity-50 dark:bg-[#767680]/28 dark:text-white"
          >
            套用至表單
          </button>
          <button
            type="button"
            disabled={posting || !selectedAccountId}
            onClick={() => onConfirmPost(draft, selectedAccountId, preserveCurrentBalance)}
            className="inline-flex items-center justify-center gap-1 rounded-xl bg-[#34C759] py-2 text-[12px] font-semibold text-white transition active:opacity-80 disabled:opacity-50 dark:bg-[#30D158]"
          >
            <CheckCircle2 className="h-3.5 w-3.5" />
            {posting ? '入帳中...' : '一鍵確認入帳'}
          </button>
        </div>
      )}
    </div>
  );
}
