import { useEffect, useMemo, useState } from 'react';
import { Eye, EyeOff, Trash2, X } from 'lucide-react';
import {
  centsToDecimalString,
  floorDivInt,
  formatForeignAmount,
  fromHkDateTimeLocalValue,
  normalizeTags,
  parseHkdStringToCents,
  toHkDateTimeLocalValue,
  type AccountDto,
  type JournalEntryDto,
  type TransactionKind,
  type UpdateTransactionInput,
} from '@ledgerflow/shared';
import { api } from '../lib/api';
import { localGetEntryWarranty } from '../lib/local-engine/vault-core';
import { displayHkd } from '../lib/privacy';
import { ModalSheet } from './ModalSheet';
import { TagInput } from './TagInput';
import { AdjustmentReadonlySheet } from './edit-entry/AdjustmentReadonlySheet';
import { EntryReceiptSection, ReceiptLightbox } from './edit-entry/EntryReceiptSection';
import { EntrySplitEditor, type SplitRowDraft } from './edit-entry/EntrySplitEditor';

interface EditEntryModalProps {
  entry: JournalEntryDto | null;
  hideAmounts?: boolean;
  assetAccounts: AccountDto[];
  liabilityAccounts: AccountDto[];
  archivedAccounts?: AccountDto[];
  expenseAccounts: AccountDto[];
  allExpenseAccounts?: AccountDto[];
  revenueAccounts?: AccountDto[];
  availableTags?: string[];
  onClose: () => void;
  onSuccess: () => void;
  onDeleted?: (entry: JournalEntryDto) => void;
}

const TX_KIND_OPTIONS: Array<{ value: Exclude<TransactionKind, 'adjustment'>; label: string }> = [
  { value: 'expense', label: '支出' },
  { value: 'refund', label: 'AA 退款' },
  { value: 'transfer', label: '轉帳' },
  { value: 'income', label: '收入' },
];

let splitKeySeq = 1;
function nextSplitKey(): string {
  splitKeySeq += 1;
  return `split-${splitKeySeq}`;
}

export function EditEntryModal({
  entry,
  hideAmounts = false,
  assetAccounts,
  liabilityAccounts,
  archivedAccounts = [],
  expenseAccounts,
  allExpenseAccounts = [],
  revenueAccounts = [],
  availableTags = [],
  onClose,
  onSuccess,
  onDeleted,
}: EditEntryModalProps) {
  const [txKind, setTxKind] = useState<Exclude<TransactionKind, 'adjustment'>>('expense');
  const [occurredAtLocal, setOccurredAtLocal] = useState('');
  const [merchantName, setMerchantName] = useState('');
  const [note, setNote] = useState('');
  const [amountText, setAmountText] = useState('');
  const [accountId, setAccountId] = useState('');
  const [expenseAccountId, setExpenseAccountId] = useState('');
  const [counterAccountId, setCounterAccountId] = useState('');
  const [revenueAccountId, setRevenueAccountId] = useState('');
  const [excludeFromBudget, setExcludeFromBudget] = useState(false);
  const [isRecurring, setIsRecurring] = useState(false);

  // Split editor state
  const [isSplitMode, setIsSplitMode] = useState(false);
  const [splitRows, setSplitRows] = useState<SplitRowDraft[]>([]);

  // Receipt photo state
  const [receiptKey, setReceiptKey] = useState<string | null>(null);
  const [lightboxOpen, setLightboxOpen] = useState(false);

  // v1.6: Tags state; v3.3: 保養期狀態
  const [tags, setTags] = useState<string[]>([]);
  const [warrantyMonths, setWarrantyMonths] = useState<number | null>(null);
  const [warrantyExpiresAt, setWarrantyExpiresAt] = useState<string | null>(null);

  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [revealAmountField, setRevealAmountField] = useState(false);
  const [confirmingLargeCents, setConfirmingLargeCents] = useState<number | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const activePaymentAccounts = useMemo(
    () => [...assetAccounts, ...liabilityAccounts],
    [assetAccounts, liabilityAccounts],
  );

  const effectiveAllExpenseAccounts = useMemo(() => {
    const byId = new Map<string, AccountDto>();
    for (const acc of allExpenseAccounts) byId.set(acc.id, acc);
    for (const acc of expenseAccounts) byId.set(acc.id, acc);
    return Array.from(byId.values());
  }, [allExpenseAccounts, expenseAccounts]);

  const fallbackActiveExpenseId = useMemo(() => {
    const nonPending = expenseAccounts.find((a) => a.name !== '待分類');
    return nonPending?.id ?? expenseAccounts[0]?.id ?? '';
  }, [expenseAccounts]);

  const secondActiveExpenseId = useMemo(() => {
    const nonPending = expenseAccounts.filter((a) => a.name !== '待分類');
    return nonPending[1]?.id ?? nonPending[0]?.id ?? expenseAccounts[0]?.id ?? '';
  }, [expenseAccounts]);

  useEffect(() => {
    if (!entry) return;
    let cancelled = false;
    setError(null);
    setConfirmingDelete(false);
    setRevealAmountField(false);
    setConfirmingLargeCents(null);
    setOccurredAtLocal(toHkDateTimeLocalValue(entry.occurredAt));
    setMerchantName(entry.merchantName);
    setNote(entry.note ?? '');
    setAmountText(centsToDecimalString(entry.amountCents));
    setExcludeFromBudget(entry.excludeFromBudget);
    setIsRecurring(entry.isRecurring);
    setReceiptKey(entry.receiptKey ?? null);
    setLightboxOpen(false);
    setTags(normalizeTags(entry.tags));
    setWarrantyMonths(null);
    setWarrantyExpiresAt(null);
    void localGetEntryWarranty(entry.id).then((w) => {
      if (cancelled) return;
      if (w) {
        setWarrantyMonths(w.months);
        setWarrantyExpiresAt(w.expiresAt);
      }
    });

    const finalize = () => {
      cancelled = true;
    };

    if (entry.txKind === 'adjustment') {
      setIsSplitMode(false);
      setSplitRows([]);
      return finalize;
    }

    setTxKind(entry.txKind);

    const creditLine = entry.lines.find((l) => l.side === 'credit');
    const debitLine = entry.lines.find((l) => l.side === 'debit');
    const paymentLine = entry.lines.find(
      (l) => l.accountKind === 'asset' || l.accountKind === 'liability',
    );
    const expenseLines = entry.lines.filter((l) => l.accountKind === 'expense');
    const revenueLine = entry.lines.find((l) => l.accountKind === 'revenue');

    if (entry.txKind === 'transfer') {
      const srcId = creditLine?.accountId ?? paymentLine?.accountId ?? assetAccounts[0]?.id ?? '';
      const dstId =
        debitLine?.accountId ??
        activePaymentAccounts.find((a) => a.id !== srcId)?.id ??
        '';
      setAccountId(srcId);
      setCounterAccountId(dstId);
      setExpenseAccountId(fallbackActiveExpenseId);
      setRevenueAccountId(revenueAccounts[0]?.id ?? '');
      setIsSplitMode(false);
      setSplitRows([]);
    } else if (entry.txKind === 'income') {
      setAccountId(paymentLine?.accountId ?? debitLine?.accountId ?? assetAccounts[0]?.id ?? '');
      setRevenueAccountId(revenueLine?.accountId ?? revenueAccounts[0]?.id ?? '');
      setCounterAccountId('');
      setExpenseAccountId(fallbackActiveExpenseId);
      setIsSplitMode(false);
      setSplitRows([]);
    } else {
      setAccountId(paymentLine?.accountId ?? activePaymentAccounts[0]?.id ?? '');
      setCounterAccountId(
        liabilityAccounts[0]?.id ??
          assetAccounts.find((a) => a.id !== paymentLine?.accountId)?.id ??
          '',
      );
      setRevenueAccountId(revenueAccounts[0]?.id ?? '');

      if (expenseLines.length >= 2 || entry.isSplit) {
        setIsSplitMode(true);
        setSplitRows(
          expenseLines.map((l) => ({
            key: nextSplitKey(),
            expenseAccountId: l.accountId,
            amountText: centsToDecimalString(Math.abs(l.deltaCents)),
            note: l.note ?? '',
          })),
        );
        setExpenseAccountId(expenseLines[0]?.accountId ?? fallbackActiveExpenseId);
      } else {
        setIsSplitMode(false);
        setSplitRows([]);
        setExpenseAccountId(expenseLines[0]?.accountId ?? fallbackActiveExpenseId);
      }
    }
  }, [entry]);

  const sourcePaymentOptions = useMemo(() => {
    const requiresAssetOnly = txKind === 'transfer' || txKind === 'income';
    const base = requiresAssetOnly ? assetAccounts : activePaymentAccounts;
    const result: Array<{ account: AccountDto; archived: boolean }> = base.map((account) => ({
      account,
      archived: false,
    }));
    const seen = new Set(base.map((a) => a.id));

    for (const arch of archivedAccounts) {
      if (seen.has(arch.id)) continue;
      if (requiresAssetOnly && arch.kind !== 'asset') continue;
      const isReferenced =
        arch.id === accountId ||
        entry?.lines.some((l) => l.accountId === arch.id);
      if (isReferenced) {
        result.push({ account: arch, archived: true });
        seen.add(arch.id);
      }
    }
    return result;
  }, [txKind, assetAccounts, activePaymentAccounts, archivedAccounts, accountId, entry]);

  const counterPaymentOptions = useMemo(() => {
    const result: Array<{ account: AccountDto; archived: boolean }> = activePaymentAccounts
      .filter((a) => a.id !== accountId)
      .map((account) => ({ account, archived: false }));
    const seen = new Set(activePaymentAccounts.map((a) => a.id));

    for (const arch of archivedAccounts) {
      if (seen.has(arch.id) || arch.id === accountId) continue;
      if (arch.id === counterAccountId || entry?.lines.some((l) => l.accountId === arch.id)) {
        result.push({ account: arch, archived: true });
        seen.add(arch.id);
      }
    }
    return result;
  }, [activePaymentAccounts, archivedAccounts, accountId, counterAccountId, entry]);

  const expenseCategoryOptions = useMemo(() => {
    const result: Array<{ account: AccountDto; disabled: boolean }> = expenseAccounts.map(
      (account) => ({ account, disabled: false }),
    );
    const seen = new Set(expenseAccounts.map((a) => a.id));

    const referencedIds = new Set<string>();
    if (expenseAccountId) referencedIds.add(expenseAccountId);
    for (const row of splitRows) {
      if (row.expenseAccountId) referencedIds.add(row.expenseAccountId);
    }
    for (const l of entry?.lines ?? []) {
      if (l.accountKind === 'expense') referencedIds.add(l.accountId);
    }

    for (const cat of effectiveAllExpenseAccounts) {
      if (seen.has(cat.id)) continue;
      if (!cat.isActive && referencedIds.has(cat.id)) {
        result.push({ account: cat, disabled: true });
        seen.add(cat.id);
      }
    }
    return result;
  }, [expenseAccounts, effectiveAllExpenseAccounts, expenseAccountId, splitRows, entry]);

  const totalCentsParsed = useMemo(() => {
    try {
      const c = parseHkdStringToCents(amountText);
      return c > 0 ? c : null;
    } catch {
      return null;
    }
  }, [amountText]);

  const splitStats = useMemo(() => {
    if (!isSplitMode) {
      return { allValid: true, sumCents: 0, remainingCents: 0 };
    }
    let allValid = splitRows.length >= 2;
    let sumCents = 0;
    for (const row of splitRows) {
      try {
        const c = parseHkdStringToCents(row.amountText);
        if (c <= 0) {
          allValid = false;
        } else {
          sumCents += c;
        }
      } catch {
        allValid = false;
      }
    }
    const remainingCents =
      totalCentsParsed !== null ? totalCentsParsed - sumCents : 0;
    return { allValid, sumCents, remainingCents };
  }, [isSplitMode, splitRows, totalCentsParsed]);

  useEffect(() => {
    if (!lightboxOpen) return;
    const handleLightboxEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setLightboxOpen(false);
      }
    };
    window.addEventListener('keydown', handleLightboxEscape, true);
    return () => window.removeEventListener('keydown', handleLightboxEscape, true);
  }, [lightboxOpen]);

  if (!entry) return null;

  function isLiabilityAccountId(id: string): boolean {
    if (liabilityAccounts.some((a) => a.id === id)) return true;
    const arch = archivedAccounts.find((a) => a.id === id);
    if (arch) return arch.kind === 'liability';
    const line = entry?.lines.find((l) => l.accountId === id);
    return line?.accountKind === 'liability';
  }

  function handleTxKindChange(nextKind: Exclude<TransactionKind, 'adjustment'>) {
    setError(null);
    setTxKind(nextKind);

    let nextAccountId = accountId;
    if (
      (nextKind === 'transfer' || nextKind === 'income') &&
      (!nextAccountId || isLiabilityAccountId(nextAccountId))
    ) {
      nextAccountId = assetAccounts[0]?.id ?? '';
      setAccountId(nextAccountId);
    }

    if (nextKind === 'transfer') {
      setIsSplitMode(false);
      if (!counterAccountId || counterAccountId === nextAccountId) {
        const fallbackCounter =
          liabilityAccounts[0]?.id ??
          activePaymentAccounts.find((a) => a.id !== nextAccountId)?.id ??
          '';
        setCounterAccountId(fallbackCounter);
      }
    } else if (nextKind === 'income') {
      setIsSplitMode(false);
      if (!revenueAccountId) {
        setRevenueAccountId(revenueAccounts[0]?.id ?? '');
      }
    } else if (!expenseAccountId) {
      setExpenseAccountId(fallbackActiveExpenseId);
    }
  }

  function handleToggleSplitMode(enable: boolean) {
    setError(null);
    if (!enable) {
      if (splitRows[0]?.expenseAccountId) {
        setExpenseAccountId(splitRows[0].expenseAccountId);
      }
      setIsSplitMode(false);
      return;
    }

    const total = totalCentsParsed ?? 0;
    if (splitRows.length >= 2) {
      setIsSplitMode(true);
      return;
    }

    const firstCat = expenseAccountId || fallbackActiveExpenseId;
    const secondCat =
      secondActiveExpenseId !== firstCat
        ? secondActiveExpenseId
        : expenseAccounts.find((a) => a.id !== firstCat)?.id ?? firstCat;

    if (total >= 2) {
      const half = floorDivInt(total, 2);
      const firstPart = total - half;
      setSplitRows([
        {
          key: nextSplitKey(),
          expenseAccountId: firstCat,
          amountText: centsToDecimalString(firstPart),
          note: '',
        },
        {
          key: nextSplitKey(),
          expenseAccountId: secondCat,
          amountText: centsToDecimalString(half),
          note: '',
        },
      ]);
    } else {
      setSplitRows([
        {
          key: nextSplitKey(),
          expenseAccountId: firstCat,
          amountText: total > 0 ? centsToDecimalString(total) : '',
          note: '',
        },
        {
          key: nextSplitKey(),
          expenseAccountId: secondCat,
          amountText: '',
          note: '',
        },
      ]);
    }
    setIsSplitMode(true);
  }

  function handleUpdateSplitRow(key: string, patch: Partial<Omit<SplitRowDraft, 'key'>>) {
    setSplitRows((prev) => prev.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  }

  function handleAddSplitRow() {
    setError(null);
    const usedIds = new Set(splitRows.map((r) => r.expenseAccountId));
    const nextCat =
      expenseAccounts.find((a) => a.name !== '待分類' && !usedIds.has(a.id))?.id ??
      fallbackActiveExpenseId;
    const rem = totalCentsParsed !== null ? totalCentsParsed - splitStats.sumCents : 0;
    setSplitRows((prev) => [
      ...prev,
      {
        key: nextSplitKey(),
        expenseAccountId: nextCat,
        amountText: rem > 0 ? centsToDecimalString(rem) : '',
        note: '',
      },
    ]);
  }

  function handleRemoveSplitRow(key: string) {
    if (splitRows.length <= 2) return;
    setSplitRows((prev) => prev.filter((r) => r.key !== key));
  }

  function handleAutoFillRow(targetKey: string) {
    setError(null);
    if (totalCentsParsed === null) {
      setError('請先輸入有效的交易總金額，再使用自動補齊');
      return;
    }
    let otherSum = 0;
    for (const row of splitRows) {
      if (row.key === targetKey) continue;
      const trimmed = row.amountText.trim();
      if (trimmed === '') continue;
      try {
        const c = parseHkdStringToCents(trimmed);
        if (c < 0) {
          setError('其他拆帳項目不可為負數');
          return;
        }
        otherSum += c;
      } catch {
        setError('其他拆帳項目金額格式無效');
        return;
      }
    }
    const remainder = totalCentsParsed - otherSum;
    if (remainder <= 0) {
      setError('其餘拆帳項目金額已達或超過總金額，無法自動補齊正數餘額');
      return;
    }
    setSplitRows((prev) =>
      prev.map((r) =>
        r.key === targetKey ? { ...r, amountText: centsToDecimalString(remainder) } : r,
      ),
    );
  }

  async function handleDelete() {
    if (!entry) return;
    setError(null);
    setDeleting(true);
    try {
      const deletedEntry = entry;
      await api.deleteTransaction(entry.id);
      onDeleted?.(deletedEntry);
      onSuccess();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '刪除失敗');
    } finally {
      setDeleting(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!entry) return;
    setError(null);

    if (!merchantName.trim()) {
      setError('商戶或交易描述不可為空');
      return;
    }

    let amountCents: number;
    try {
      amountCents = parseHkdStringToCents(amountText);
      if (amountCents <= 0) throw new Error('金額必須大於 HK$0.00');
    } catch (err) {
      setError(err instanceof Error ? err.message : '金額格式無效');
      return;
    }

    let occurredAtIso: string;
    try {
      occurredAtIso = fromHkDateTimeLocalValue(occurredAtLocal);
    } catch (err) {
      setError(err instanceof Error ? err.message : '交易日期時間格式無效');
      return;
    }

    if (!accountId) {
      setError('請選擇付款／入帳帳戶');
      return;
    }

    if (txKind === 'transfer') {
      if (!counterAccountId) {
        setError('轉帳必須指定轉入帳戶');
        return;
      }
      if (counterAccountId === accountId) {
        setError('轉出與轉入帳戶不可相同');
        return;
      }
    }

    if (amountCents >= 10_000_000 && confirmingLargeCents !== amountCents) {
      setConfirmingLargeCents(amountCents);
      return;
    }

    const payload: UpdateTransactionInput = {
      txKind,
      occurredAt: occurredAtIso,
      merchantName: merchantName.trim(),
      note: note.trim() ? note.trim() : null,
      receiptKey,
      amountCents,
      accountId,
      tags: normalizeTags(tags),
    };

    if (txKind === 'expense' || txKind === 'refund') {
      payload.excludeFromBudget = excludeFromBudget;
      payload.isRecurring = txKind === 'expense' ? isRecurring : false;

      if (isSplitMode) {
        if (splitRows.length < 2) {
          setError('拆帳至少需要 2 個分類項目');
          return;
        }
        const parsedSplits: Array<{
          expenseAccountId: string;
          amountCents: number;
          note: string | null;
        }> = [];
        for (let i = 0; i < splitRows.length; i += 1) {
          const row = splitRows[i]!;
          if (!row.expenseAccountId) {
            setError(`第 ${i + 1} 項拆帳請選擇分類`);
            return;
          }
          let lineCents: number;
          try {
            lineCents = parseHkdStringToCents(row.amountText);
            if (lineCents <= 0) throw new Error('金額必須大於 HK$0.00');
          } catch (err) {
            setError(
              `第 ${i + 1} 項拆帳金額無效：${err instanceof Error ? err.message : '格式錯誤'}`,
            );
            return;
          }
          parsedSplits.push({
            expenseAccountId: row.expenseAccountId,
            amountCents: lineCents,
            note: row.note.trim() ? row.note.trim() : null,
          });
        }
        const splitSum = parsedSplits.reduce((s, r) => s + r.amountCents, 0);
        if (splitSum !== amountCents) {
          setError(
            `拆帳金額總和 (${displayHkd(splitSum, hideAmounts)}) 必須等於交易總金額 (${displayHkd(amountCents, hideAmounts)})`,
          );
          return;
        }
        payload.splits = parsedSplits;
      } else {
        if (!expenseAccountId) {
          setError('請選擇支出分類');
          return;
        }
        payload.expenseAccountId = expenseAccountId;
      }
    } else if (txKind === 'transfer') {
      payload.counterAccountId = counterAccountId;
      payload.excludeFromBudget = false;
      payload.isRecurring = false;
    } else if (txKind === 'income') {
      payload.revenueAccountId = revenueAccountId || undefined;
      payload.excludeFromBudget = false;
      payload.isRecurring = false;
    }

    setSubmitting(true);
    try {
      await api.updateTransaction(entry.id, payload, {
        warrantyMonths: txKind === 'expense' ? warrantyMonths : null,
      });
      onSuccess();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新失敗');
    } finally {
      setSubmitting(false);
    }
  }

  if (entry.txKind === 'adjustment') {
    return (
      <AdjustmentReadonlySheet
        entry={entry}
        confirmingDelete={confirmingDelete}
        deleting={deleting}
        error={error}
        onSetConfirmingDelete={setConfirmingDelete}
        onDelete={() => void handleDelete()}
        onClose={onClose}
      />
    );
  }

  const isSplitDisabledForSubmit =
    (txKind === 'expense' || txKind === 'refund') &&
    isSplitMode &&
    (!splitStats.allValid || splitStats.remainingCents !== 0);

  return (
    <ModalSheet
      open={Boolean(entry)}
      onClose={onClose}
      closeOnEscape={!lightboxOpen}
      closeOnBackdrop={!lightboxOpen}
      ariaLabel="編輯交易"
      panelClassName="flex max-h-[94dvh] flex-col overflow-hidden"
      overlayChildren={
        lightboxOpen && receiptKey ? (
          <ReceiptLightbox receiptKey={receiptKey} onClose={() => setLightboxOpen(false)} />
        ) : null
      }
    >
      <div className="flex shrink-0 items-center justify-between border-b border-black/[0.06] px-5 pb-3 pt-2.5 dark:border-white/[0.08] sm:pt-4">
        <div>
          <h2 className="text-[17px] font-bold text-[#1D1D1F] dark:text-white">編輯交易</h2>
          <p className="text-[11px] text-[#8E8E93]">原子複式分錄更新</p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="關閉"
          className="flex h-10 w-10 items-center justify-center rounded-full bg-[#767680]/14 text-[#6E6E73] transition active:scale-95 dark:bg-[#767680]/28 dark:text-[#AEAEB2]"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <form onSubmit={handleSubmit} className="flex-1 space-y-3.5 overflow-y-auto px-5 py-4 safe-bottom">
        {/* 交易類型切換 */}
        <div>
          <label className="mb-1 block text-xs font-medium text-[#6E6E73] dark:text-[#98989D]">
            交易類型
          </label>
          <div className="ios-segmented grid grid-cols-4 gap-1">
            {TX_KIND_OPTIONS.map((opt) => {
              const active = txKind === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => handleTxKindChange(opt.value)}
                  className={`rounded-lg py-1.5 text-xs font-semibold transition ${
                    active
                      ? 'ios-segmented-item-active text-[#007AFF] dark:text-[#0A84FF]'
                      : 'text-[#6E6E73] dark:text-[#98989D]'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* 交易日期時間 (HKT) */}
        <div>
          <label className="mb-1 block text-xs font-medium text-[#6E6E73] dark:text-[#98989D]">
            交易時間（香港時間 UTC+8）
          </label>
          <input
            type="datetime-local"
            value={occurredAtLocal}
            onChange={(e) => setOccurredAtLocal(e.target.value)}
            className="w-full rounded-xl border border-black/[0.08] bg-white px-3 py-2 text-sm tabular-nums text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white dark:focus:border-[#0A84FF]"
          />
        </div>

        {/* 商戶 / 描述 & 金額 */}
        <div className="grid grid-cols-5 gap-2.5">
          <div className="col-span-3">
            <label className="mb-1 block text-xs font-medium text-[#6E6E73] dark:text-[#98989D]">
              商戶 / 交易名稱
            </label>
            <input
              type="text"
              value={merchantName}
              onChange={(e) => setMerchantName(e.target.value)}
              className="w-full rounded-xl border border-black/[0.08] bg-white px-3 py-2 text-sm text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white dark:focus:border-[#0A84FF]"
            />
          </div>
          <div className="col-span-2">
            <div className="mb-1 flex items-center justify-between">
              <label className="block text-xs font-medium text-[#6E6E73] dark:text-[#98989D]">
                金額 (HKD)
              </label>
              {hideAmounts && (
                <button
                  type="button"
                  onClick={() => setRevealAmountField((v) => !v)}
                  className="inline-flex items-center gap-0.5 text-[10px] font-semibold text-[#007AFF] dark:text-[#64D2FF]"
                >
                  {revealAmountField ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
                  {revealAmountField ? '遮蔽' : '顯示'}
                </button>
              )}
            </div>
            <input
              type={hideAmounts && !revealAmountField ? 'password' : 'text'}
              inputMode="decimal"
              value={amountText}
              onChange={(e) => {
                setAmountText(e.target.value);
                setConfirmingLargeCents(null);
              }}
              className="w-full rounded-xl border border-black/[0.08] bg-white px-3 py-2 text-right text-base font-bold tabular-nums text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white dark:focus:border-[#0A84FF]"
            />
          </div>
        </div>

        {/* 交易備註 */}
        <div>
          <label className="mb-1 block text-xs font-medium text-[#6E6E73] dark:text-[#98989D]">
            詳細備註（選填）
          </label>
          <input
            type="text"
            value={note}
            maxLength={240}
            onChange={(e) => setNote(e.target.value)}
            placeholder="例如：與朋友聚餐分帳、公司報銷憑證..."
            className="w-full rounded-xl border border-black/[0.08] bg-white px-3 py-2 text-xs text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white dark:focus:border-[#0A84FF]"
          />
        </div>

        {/* 付款 / 入帳帳戶 */}
        <div>
          <label className="mb-1 block text-xs font-medium text-[#6E6E73] dark:text-[#98989D]">
            {txKind === 'transfer'
              ? '轉出帳戶（僅資產帳戶）'
              : txKind === 'income'
                ? '入帳帳戶（僅資產帳戶）'
                : txKind === 'refund'
                  ? '退款收款帳戶'
                  : '付款帳戶'}
          </label>
          <select
            value={accountId}
            onChange={(e) => setAccountId(e.target.value)}
            className="w-full rounded-xl border border-black/[0.08] bg-white px-3 py-2 text-sm text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white dark:focus:border-[#0A84FF]"
          >
            {sourcePaymentOptions.map(({ account, archived }) => (
              <option key={account.id} value={account.id}>
                {account.icon ? `${account.icon} ` : ''}
                {account.name}
                {account.kind === 'liability' ? ' (信用卡)' : ''}
                {archived ? '（已封存）' : ''}
              </option>
            ))}
          </select>
        </div>

        {/* 轉入帳戶（transfer） */}
        {txKind === 'transfer' && (
          <div>
            <label className="mb-1 block text-xs font-medium text-[#6E6E73] dark:text-[#98989D]">
              轉入帳戶
            </label>
            <select
              value={counterAccountId}
              onChange={(e) => setCounterAccountId(e.target.value)}
              className="w-full rounded-xl border border-black/[0.08] bg-white px-3 py-2 text-sm text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white dark:focus:border-[#0A84FF]"
            >
              {counterPaymentOptions.map(({ account, archived }) => (
                <option key={account.id} value={account.id}>
                  {account.icon ? `${account.icon} ` : ''}
                  {account.name}
                  {account.kind === 'liability' ? ' (還卡數)' : ''}
                  {archived ? '（已封存）' : ''}
                </option>
              ))}
            </select>
          </div>
        )}

        {/* 收入來源分類（income） */}
        {txKind === 'income' && revenueAccounts.length > 0 && (
          <div>
            <label className="mb-1 block text-xs font-medium text-[#6E6E73] dark:text-[#98989D]">
              收入科目
            </label>
            <select
              value={revenueAccountId}
              onChange={(e) => setRevenueAccountId(e.target.value)}
              className="w-full rounded-xl border border-black/[0.08] bg-white px-3 py-2 text-sm text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white dark:focus:border-[#0A84FF]"
            >
              {revenueAccounts.map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {acc.icon ? `${acc.icon} ` : ''}
                  {acc.name}
                </option>
              ))}
            </select>
          </div>
        )}

        {/* 支出分類 / 多分類拆帳編輯器（expense / refund） */}
        {(txKind === 'expense' || txKind === 'refund') && (
          <EntrySplitEditor
            isSplitMode={isSplitMode}
            onToggleSplitMode={handleToggleSplitMode}
            expenseAccountId={expenseAccountId}
            onChangeExpenseAccountId={setExpenseAccountId}
            expenseCategoryOptions={expenseCategoryOptions}
            splitRows={splitRows}
            onUpdateSplitRow={handleUpdateSplitRow}
            onAutoFillRow={handleAutoFillRow}
            onRemoveSplitRow={handleRemoveSplitRow}
            onAddSplitRow={handleAddSplitRow}
            totalCentsParsed={totalCentsParsed}
            splitStats={splitStats}
          />
        )}

        {/* 計入收支 & 固定訂閱開關 */}
        {(txKind === 'expense' || txKind === 'refund') && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-black/[0.08] bg-white px-3.5 py-2.5 dark:border-white/[0.1] dark:bg-[#2C2C2E]">
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-[#1D1D1F] dark:text-white">
              <button
                type="button"
                role="switch"
                aria-checked={!excludeFromBudget}
                onClick={() => setExcludeFromBudget((v) => !v)}
                className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition ${
                  !excludeFromBudget
                    ? 'bg-[#34C759] dark:bg-[#30D158]'
                    : 'bg-[#767680]/30 dark:bg-[#767680]/50'
                }`}
              >
                <span
                  className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition ${
                    !excludeFromBudget ? 'translate-x-4.5' : 'translate-x-1'
                  }`}
                />
              </button>
              <span>{!excludeFromBudget ? '計入收支預算' : '不計收支（代買/報銷）'}</span>
            </label>

            {txKind === 'expense' && (
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-[#6E6E73] dark:text-[#98989D]">
                <input
                  type="checkbox"
                  checked={isRecurring}
                  onChange={(e) => setIsRecurring(e.target.checked)}
                  className="h-4 w-4 rounded accent-[#007AFF]"
                />
                固定帳單／訂閱
              </label>
            )}
          </div>
        )}

        {/* 外幣原幣資訊提示（若有） */}
        {entry.originalCurrency !== 'HKD' && entry.originalAmountCents !== null && (
          <div className="flex items-center justify-between rounded-2xl bg-[#007AFF]/10 px-3.5 py-2 text-[12px] text-[#007AFF] dark:bg-[#0A84FF]/18 dark:text-[#64D2FF]">
            <span className="font-semibold">
              原幣消費：{formatForeignAmount(entry.originalAmountCents, entry.originalCurrency)}{' '}
              ({entry.originalCurrency})
            </span>
            <span className="tabular-nums opacity-85">匯率 {entry.fxRate}</span>
          </div>
        )}

        {/* v1.6: 標籤 / 專案編輯 */}
        <TagInput
          tags={tags}
          onChange={setTags}
          suggestions={availableTags}
          disabled={submitting || deleting}
        />

        {/* v3.3: 保養期檢視與修改（僅支出交易） */}
        {txKind === 'expense' && (
          <div className="space-y-1.5 rounded-2xl bg-[#F2F2F7]/75 px-3.5 py-2.5 dark:bg-[#2C2C2E]/80">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[#6E6E73] dark:text-[#98989D]">
                🛡️ 保養期提醒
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
                    onClick={() => {
                      setWarrantyMonths(opt.months);
                      if (opt.months) {
                        const base = occurredAtLocal
                          ? new Date(`${occurredAtLocal}:00+08:00`)
                          : new Date(entry.occurredAt);
                        const safe = Number.isNaN(base.getTime()) ? new Date() : base;
                        const d = new Date(
                          Date.UTC(
                            safe.getUTCFullYear(),
                            safe.getUTCMonth() + opt.months,
                            safe.getUTCDate(),
                          ),
                        );
                        setWarrantyExpiresAt(
                          `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`,
                        );
                      } else {
                        setWarrantyExpiresAt(null);
                      }
                    }}
                    className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold transition ${
                      warrantyMonths === opt.months
                        ? 'lf-accent-bg'
                        : 'bg-white text-[#6E6E73] dark:bg-[#1C1C1E] dark:text-[#AEAEB2]'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
            {warrantyExpiresAt && warrantyMonths && (
              <p className="text-[11px] text-[#8E8E93]">
                目前到期日：<span className="font-mono font-semibold">{warrantyExpiresAt}</span>（到期前 30 天於主頁提醒）
              </p>
            )}
          </div>
        )}

        {/* 收據圖片預覽與上傳 */}
        <EntryReceiptSection
          receiptKey={receiptKey}
          onChangeReceiptKey={setReceiptKey}
          onOpenLightbox={() => setLightboxOpen(true)}
          onError={setError}
        />

        {confirmingLargeCents !== null && (
          <div className="space-y-2 rounded-2xl border border-[#FF9500]/45 bg-[#FF9500]/12 p-3 text-xs dark:border-[#FF9F0A]/45 dark:bg-[#FF9F0A]/18">
            <p className="font-bold text-[#C93400] dark:text-[#FF9F0A]">
              ⚠️ 大額修改確認：金額高達 {displayHkd(confirmingLargeCents, hideAmounts && !revealAmountField)}，請再次按下方「儲存修改」確認無誤。
            </p>
          </div>
        )}

        {error && (
          <p className="rounded-xl bg-[#FF3B30]/12 px-3 py-2 text-xs font-medium text-[#FF3B30] dark:bg-[#FF453A]/18 dark:text-[#FF453A]">
            {error}
          </p>
        )}

        {/* 儲存 & 刪除交易 */}
        <div className="space-y-2.5 pt-1">
          <button
            type="submit"
            disabled={submitting || deleting || isSplitDisabledForSubmit}
            className="w-full rounded-[14px] bg-[#007AFF] py-3 text-[15px] font-semibold text-white transition active:opacity-80 disabled:opacity-50 dark:bg-[#0A84FF]"
          >
            {submitting ? '儲存中...' : '儲存修改'}
          </button>

          {!confirmingDelete ? (
            <button
              type="button"
              onClick={() => setConfirmingDelete(true)}
              disabled={submitting || deleting}
              className="flex w-full items-center justify-center gap-1.5 rounded-[14px] bg-[#FF3B30]/10 py-2.5 text-[13px] font-semibold text-[#FF3B30] transition active:opacity-75 dark:bg-[#FF453A]/16 dark:text-[#FF453A]"
            >
              <Trash2 className="h-3.5 w-3.5" />
              刪除交易
            </button>
          ) : (
            <div className="rounded-2xl border border-[#FF3B30]/25 bg-[#FF3B30]/10 p-3 dark:border-[#FF453A]/30 dark:bg-[#FF453A]/15">
              <p className="mb-2 text-xs font-semibold text-[#FF3B30] dark:text-[#FF453A]">
                確定刪除「{entry.merchantName}」({displayHkd(entry.amountCents, hideAmounts)})？系統將自動原子回滾相關帳戶餘額。
              </p>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmingDelete(false)}
                  className="rounded-xl bg-white py-2 text-xs font-semibold text-[#1D1D1F] ring-1 ring-black/[0.08] dark:bg-[#2C2C2E] dark:text-white dark:ring-white/[0.1]"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={deleting}
                  onClick={() => void handleDelete()}
                  className="rounded-xl bg-[#FF3B30] py-2 text-xs font-semibold text-white transition active:opacity-80 disabled:opacity-50 dark:bg-[#FF453A]"
                >
                  {deleting ? '刪除中...' : '確認刪除並回滾'}
                </button>
              </div>
            </div>
          )}
        </div>
      </form>
    </ModalSheet>
  );
}
