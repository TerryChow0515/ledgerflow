import { useEffect, useState } from 'react';
import { Check, CheckCheck, CopyCheck, Paperclip, X } from 'lucide-react';
import { formatHkDateTime, type JournalEntryDto } from '@ledgerflow/shared';
import { api } from '../../lib/api';
import { displayHkd, usePrivacyMode } from '../../lib/privacy';
import { triggerHaptic } from '../../lib/native';
import {
  dismissDuplicateGroup,
  dismissDuplicateGroups,
  type SamePaymentDuplicateGroup,
} from '../../lib/duplicate-entries';
import { ModalSheet } from '../ModalSheet';

interface DuplicateMergeModalProps {
  open: boolean;
  groups: SamePaymentDuplicateGroup[];
  onClose: () => void;
  onMerged: (removedCount: number) => void;
  onDismissed?: (dismissedGroupCount: number) => void;
}

function getPaymentAccountName(entry: JournalEntryDto): string {
  return (
    entry.lines.find((l) => l.accountKind === 'asset' || l.accountKind === 'liability')
      ?.accountName ?? ''
  );
}

function getExpenseCategoryName(entry: JournalEntryDto): string {
  return entry.lines.find((l) => l.accountKind === 'expense')?.accountName ?? '';
}

export function DuplicateMergeModal({
  open,
  groups,
  onClose,
  onMerged,
  onDismissed,
}: DuplicateMergeModalProps) {
  const [hideAmounts] = usePrivacyMode();
  const [keepByGroupId, setKeepByGroupId] = useState<Record<string, string>>({});
  const [mergingId, setMergingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    const next: Record<string, string> = {};
    for (const g of groups) {
      next[g.id] = g.recommendedKeepId;
    }
    setKeepByGroupId(next);
  }, [open, groups]);

  async function mergeSingleGroup(group: SamePaymentDuplicateGroup) {
    if (mergingId) return;
    const keepId = keepByGroupId[group.id] ?? group.recommendedKeepId;
    const kept = group.entries.find((e) => e.id === keepId) ?? group.entries[0];
    if (!kept) return;
    const extras = group.entries.filter((e) => e.id !== kept.id);
    if (extras.length === 0) return;

    setError(null);
    setMergingId(group.id);
    try {
      // 若保留的記錄未附收據，但被合併的重複項有收據，自動把收據移轉到保留記錄上
      if (!kept.receiptKey) {
        const donorReceipt = extras.find((e) => e.receiptKey)?.receiptKey;
        if (donorReceipt) {
          await api.updateTransaction(kept.id, { receiptKey: donorReceipt });
        }
      }
      await api.batchTransactions({
        action: 'delete',
        entryIds: extras.map((e) => e.id),
      });
      triggerHaptic('success');
      onMerged(extras.length);
      if (groups.length <= 1) {
        onClose();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '合併重複交易失敗');
    } finally {
      setMergingId(null);
    }
  }

  async function mergeAllGroups() {
    if (mergingId || groups.length === 0) return;
    setError(null);
    setMergingId('__ALL__');
    try {
      const removeIds: string[] = [];
      for (const group of groups) {
        const keepId = keepByGroupId[group.id] ?? group.recommendedKeepId;
        const kept = group.entries.find((e) => e.id === keepId) ?? group.entries[0];
        if (!kept) continue;
        const extras = group.entries.filter((e) => e.id !== kept.id);
        if (!kept.receiptKey) {
          const donorReceipt = extras.find((e) => e.receiptKey)?.receiptKey;
          if (donorReceipt) {
            await api.updateTransaction(kept.id, { receiptKey: donorReceipt });
          }
        }
        for (const ex of extras) {
          removeIds.push(ex.id);
        }
      }
      if (removeIds.length > 0) {
        await api.batchTransactions({
          action: 'delete',
          entryIds: removeIds,
        });
        triggerHaptic('success');
        onMerged(removeIds.length);
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '批量合併重複交易失敗');
    } finally {
      setMergingId(null);
    }
  }

  function dismissSingleGroup(group: SamePaymentDuplicateGroup) {
    if (mergingId) return;
    setError(null);
    dismissDuplicateGroup(group.entries.map((e) => e.id));
    triggerHaptic('light');
    onDismissed?.(1);
    if (groups.length <= 1) {
      onClose();
    }
  }

  function dismissAllGroups() {
    if (mergingId || groups.length === 0) return;
    setError(null);
    const count = dismissDuplicateGroups(groups);
    triggerHaptic('light');
    onDismissed?.(count || groups.length);
    onClose();
  }

  const totalRemovable = groups.reduce((s, g) => s + Math.max(0, g.entries.length - 1), 0);

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      ariaLabel="合併疑似重複付款"
      panelClassName="max-h-[88dvh] overflow-y-auto p-5 pt-2.5 sm:pt-5 safe-bottom"
    >
      <div className="space-y-4">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-1.5 text-[18px] font-bold tracking-tight text-[#1D1D1F] dark:text-white">
              <CopyCheck className="h-5 w-5 text-[#FF9500]" />
              合併疑似同一筆付款
            </h2>
            <p className="mt-0.5 text-[12px] text-[#6E6E73] dark:text-[#AEAEB2]">
              選擇每組要保留的 1 筆記錄（例如保留餐廳詳名），其餘重複項將安全移至「最近刪除」；若屬退錢再俾或兩筆獨立付款，可點「並非重複・全部保留」。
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

        {error && (
          <div className="rounded-xl bg-[#FF3B30]/12 px-3 py-2 text-[12px] font-medium text-[#FF3B30] dark:bg-[#FF453A]/18 dark:text-[#FF453A]">
            {error}
          </div>
        )}

        <div className="space-y-3">
          {groups.map((group) => {
            const selectedKeepId = keepByGroupId[group.id] ?? group.recommendedKeepId;
            const extraCount = Math.max(0, group.entries.length - 1);
            return (
              <div
                key={group.id}
                className="space-y-2 rounded-2xl border border-black/[0.08] bg-[#F2F2F7]/75 p-3 dark:border-white/[0.1] dark:bg-[#2C2C2E]"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[13px] font-bold text-[#1D1D1F] dark:text-white">
                    {displayHkd(group.amountCents, hideAmounts)} · {group.entries.length} 筆疑似重複
                  </span>
                  <span className="text-[11px] text-[#8E8E93]">
                    相距 {group.gapHours} 小時
                  </span>
                </div>

                <div className="space-y-1.5">
                  {group.entries.map((entry) => {
                    const isKeep = entry.id === selectedKeepId;
                    const accName = getPaymentAccountName(entry);
                    const catName = getExpenseCategoryName(entry);
                    return (
                      <button
                        key={entry.id}
                        type="button"
                        onClick={() =>
                          setKeepByGroupId((prev) => ({ ...prev, [group.id]: entry.id }))
                        }
                        className={`flex w-full items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left transition ${
                          isKeep
                            ? 'border-[#007AFF] bg-white shadow-xs dark:border-[#0A84FF] dark:bg-[#1C1C1E]'
                            : 'border-transparent bg-white/60 opacity-75 dark:bg-[#1C1C1E]/60'
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                                isKeep
                                  ? 'border-[#007AFF] bg-[#007AFF] text-white dark:border-[#0A84FF] dark:bg-[#0A84FF]'
                                  : 'border-[#8E8E93]/50'
                              }`}
                            >
                              {isKeep && <Check className="h-2.5 w-2.5" />}
                            </span>
                            <span className="truncate text-[13px] font-semibold text-[#1D1D1F] dark:text-white">
                              {entry.merchantName}
                            </span>
                            {entry.receiptKey && (
                              <Paperclip className="h-3 w-3 shrink-0 text-[#8E8E93]" />
                            )}
                          </div>
                          <p className="mt-0.5 pl-5.5 text-[11px] text-[#8E8E93]">
                            {formatHkDateTime(entry.occurredAt)}
                            {catName ? ` · ${catName}` : ''}
                            {accName ? ` ⇄ ${accName}` : ''}
                          </p>
                        </div>
                        <span
                          className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold ${
                            isKeep
                              ? 'bg-[#007AFF]/12 text-[#007AFF] dark:bg-[#0A84FF]/20 dark:text-[#64D2FF]'
                              : 'bg-[#FF3B30]/10 text-[#FF3B30] dark:text-[#FF453A]'
                          }`}
                        >
                          {isKeep ? '保留' : '移走'}
                        </span>
                      </button>
                    );
                  })}
                </div>

                <button
                  type="button"
                  disabled={mergingId !== null}
                  onClick={() => void mergeSingleGroup(group)}
                  className="lf-accent-bg flex w-full items-center justify-center gap-1.5 rounded-xl py-2 text-[12px] font-bold transition active:scale-[0.98] disabled:opacity-50"
                >
                  {mergingId === group.id
                    ? '合併中...'
                    : `合併此組（只保留已選 1 筆，移走 ${extraCount} 筆）`}
                </button>
                <button
                  type="button"
                  disabled={mergingId !== null}
                  onClick={() => dismissSingleGroup(group)}
                  className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-black/[0.08] bg-white py-2 text-[12px] font-semibold text-[#1D1D1F] transition active:scale-[0.98] disabled:opacity-50 dark:border-white/[0.12] dark:bg-[#1C1C1E] dark:text-white"
                >
                  <CheckCheck className="h-3.5 w-3.5 text-[#34C759] dark:text-[#30D158]" />
                  並非重複・全部保留（例如退錢再俾）
                </button>
              </div>
            );
          })}
        </div>

        {groups.length > 1 && (
          <div className="space-y-2">
            <button
              type="button"
              disabled={mergingId !== null}
              onClick={() => void mergeAllGroups()}
              className="flex w-full items-center justify-center gap-1.5 rounded-[14px] bg-[#1D1D1F] py-3 text-[13px] font-bold text-white transition active:scale-[0.98] disabled:opacity-50 dark:bg-white dark:text-[#1D1D1F]"
            >
              <CopyCheck className="h-4 w-4" />
              {mergingId === '__ALL__'
                ? '正在全部合併...'
                : `一鍵合併全部 ${groups.length} 組（共移走 ${totalRemovable} 筆重複）`}
            </button>
            <button
              type="button"
              disabled={mergingId !== null}
              onClick={dismissAllGroups}
              className="flex w-full items-center justify-center gap-1.5 rounded-[14px] border border-black/[0.08] bg-white py-2.5 text-[12px] font-semibold text-[#1D1D1F] transition active:scale-[0.98] disabled:opacity-50 dark:border-white/[0.12] dark:bg-[#1C1C1E] dark:text-white"
            >
              <CheckCheck className="h-4 w-4 text-[#34C759] dark:text-[#30D158]" />
              全部並非重複・不再提示（全部保留）
            </button>
          </div>
        )}
      </div>
    </ModalSheet>
  );
}
