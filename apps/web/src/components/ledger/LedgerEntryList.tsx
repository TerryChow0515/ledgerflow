import { useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckSquare,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  FileSpreadsheet,
  Paperclip,
  Pencil,
  Scale,
  Square,
  Trash2,
} from 'lucide-react';
import { EntityIcon } from '../EntityIcon';
import {
  formatForeignAmount,
  formatHkDateTime,
  type AccountDto,
  type JournalEntryDto,
} from '@ledgerflow/shared';
import { triggerHaptic } from '../../lib/native';
import { displayHkd } from '../../lib/privacy';
import type { BatchActionDialog } from './LedgerDialogs';

const KIND_BADGE: Record<JournalEntryDto['txKind'], { label: string; cls: string }> = {
  expense: {
    label: '支出',
    cls: 'bg-[#767680]/12 text-[#6E6E73] dark:bg-[#767680]/24 dark:text-[#AEAEB2]',
  },
  income: {
    label: '收入',
    cls: 'bg-[#34C759]/14 text-[#248A3D] dark:bg-[#30D158]/20 dark:text-[#30D158]',
  },
  transfer: {
    label: '轉帳',
    cls: 'bg-[#007AFF]/12 text-[#007AFF] dark:bg-[#0A84FF]/20 dark:text-[#0A84FF]',
  },
  refund: {
    label: 'AA 抵銷',
    cls: 'bg-[#34C759]/14 text-[#248A3D] dark:bg-[#30D158]/20 dark:text-[#30D158]',
  },
  adjustment: {
    label: '校準',
    cls: 'bg-[#FF9500]/14 text-[#C93400] dark:bg-[#FF9F0A]/20 dark:text-[#FF9F0A]',
  },
};

interface LedgerEntryListProps {
  viewMode: 'list' | 'heatmap';
  selectedDateKey: string | null;
  displayedEntries: JournalEntryDto[];
  displayedTotalCount: number;
  expenseAccounts: AccountDto[];
  loadingFilter: boolean;
  isFilterActive: boolean;
  hideAmounts: boolean;
  pageOffset: number;
  pageSize: number;
  onChangePageOffset: (nextOffset: number) => void;
  onOpenCsvImport?: () => void;
  batchMode: boolean;
  onToggleBatchMode: () => void;
  selectedIds: string[];
  onToggleSelectEntry: (id: string) => void;
  onSelectAllDisplayed: () => void;
  onClearSelection: () => void;
  batchConstraints: {
    hasAdjustment: boolean;
    hasSplit: boolean;
    hasNonExpenseRefund: boolean;
  };
  onOpenBatchDialog: (type: NonNullable<BatchActionDialog>['type']) => void;
  expandedId: string | null;
  onToggleExpandedId: (id: string) => void;
  deletingId: string | null;
  onEditEntry: (entry: JournalEntryDto) => void;
  onDuplicateEntry?: (entry: JournalEntryDto) => void;
  onDeleteEntry: (entry: JournalEntryDto) => void;
}

export function LedgerEntryList({
  viewMode,
  selectedDateKey,
  displayedEntries,
  displayedTotalCount,
  expenseAccounts,
  loadingFilter,
  isFilterActive,
  hideAmounts,
  pageOffset,
  pageSize,
  onChangePageOffset,
  onOpenCsvImport,
  batchMode,
  onToggleBatchMode,
  selectedIds,
  onToggleSelectEntry,
  onSelectAllDisplayed,
  onClearSelection,
  batchConstraints,
  onOpenBatchDialog,
  expandedId,
  onToggleExpandedId,
  deletingId,
  onEditEntry,
  onDuplicateEntry,
  onDeleteEntry,
}: LedgerEntryListProps) {
  const [swipedEntryId, setSwipedEntryId] = useState<string | null>(null);
  const [showAdjustments, setShowAdjustments] = useState(false);
  const [visibleLimit, setVisibleLimit] = useState(60);
  const touchStartRef = useRef<{ x: number; y: number; id: string } | null>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const didLongPressRef = useRef(false);

  const shouldCollapseAdjustments = viewMode === 'list' && !isFilterActive && !selectedDateKey;
  const hiddenAdjustmentCount = shouldCollapseAdjustments
    ? displayedEntries.filter((e) => e.txKind === 'adjustment').length
    : 0;
  const allVisibleEntries =
    shouldCollapseAdjustments && !showAdjustments
      ? displayedEntries.filter((e) => e.txKind !== 'adjustment')
      : displayedEntries;
  const visibleEntries = allVisibleEntries.slice(0, visibleLimit);
  const hasMoreInWindow = allVisibleEntries.length > visibleLimit;

  const clearLongPress = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  return (
    <section className="ios-card lf-card-rise lf-stagger-1 p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-[#1D1D1F] dark:text-white">
            {selectedDateKey ? `${selectedDateKey} 交易明細` : '複式交易流水'}
          </h3>
          <p className="text-[11px] text-[#8E8E93]">
            {loadingFilter
              ? '正在搜尋篩選...'
              : hiddenAdjustmentCount > 0 && !showAdjustments
                ? `顯示 ${allVisibleEntries.length} 筆收支（另有 ${hiddenAdjustmentCount} 筆校準已收合）`
                : `顯示 ${displayedEntries.length} / 共 ${displayedTotalCount} 筆`}
          </p>
        </div>

        {viewMode === 'list' && (
          <div className="flex items-center gap-1.5">
            {onOpenCsvImport && (
              <button
                type="button"
                onClick={onOpenCsvImport}
                className="inline-flex items-center gap-1 rounded-full bg-[#007AFF]/10 px-2.5 py-1 text-[11px] font-semibold text-[#007AFF] transition active:opacity-70 dark:bg-[#0A84FF]/18 dark:text-[#0A84FF]"
              >
                <FileSpreadsheet className="h-3 w-3" />
                匯入 CSV
              </button>
            )}
            {displayedEntries.length > 0 && (
              <button
                type="button"
                onClick={onToggleBatchMode}
                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold transition ${
                  batchMode
                    ? 'bg-[#1D1D1F] text-white dark:bg-white dark:text-black'
                    : 'bg-[#767680]/12 text-[#1D1D1F] dark:bg-[#767680]/28 dark:text-white'
                }`}
              >
                <CheckSquare className="h-3 w-3" />
                {batchMode ? '退出批量' : '批量'}
              </button>
            )}
          </div>
        )}
      </div>

      {/* 批量選擇工具列 */}
      {batchMode && viewMode === 'list' && (
        <div className="mb-3 space-y-2 rounded-xl border border-[#007AFF]/25 bg-[#007AFF]/8 p-2.5 dark:border-[#0A84FF]/30 dark:bg-[#0A84FF]/14">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-[#007AFF] dark:text-[#0A84FF]">
              已選擇 {selectedIds.length} 筆交易
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onSelectAllDisplayed}
                className="font-semibold text-[#007AFF] hover:underline dark:text-[#0A84FF]"
              >
                {selectedIds.length === displayedEntries.length ? '取消全選' : '全選本頁'}
              </button>
              {selectedIds.length > 0 && (
                <button
                  type="button"
                  onClick={onClearSelection}
                  className="text-[#6E6E73] hover:underline dark:text-[#98989D]"
                >
                  清空
                </button>
              )}
            </div>
          </div>

          {selectedIds.length > 0 && (
            <div className="space-y-2 border-t border-[#007AFF]/20 pt-2 dark:border-[#0A84FF]/25">
              <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
                <button
                  type="button"
                  disabled={
                    batchConstraints.hasAdjustment ||
                    batchConstraints.hasNonExpenseRefund ||
                    batchConstraints.hasSplit
                  }
                  onClick={() => onOpenBatchDialog('category')}
                  className="rounded-lg bg-white px-2 py-1.5 text-[11px] font-semibold text-[#1D1D1F] ring-1 ring-black/[0.08] transition hover:bg-[#F2F2F7] disabled:opacity-40 dark:bg-[#2C2C2E] dark:text-white dark:ring-white/[0.1]"
                >
                  批量改分類
                </button>
                <button
                  type="button"
                  disabled={
                    batchConstraints.hasAdjustment || batchConstraints.hasNonExpenseRefund
                  }
                  onClick={() => onOpenBatchDialog('budget')}
                  className="rounded-lg bg-white px-2 py-1.5 text-[11px] font-semibold text-[#1D1D1F] ring-1 ring-black/[0.08] transition hover:bg-[#F2F2F7] disabled:opacity-40 dark:bg-[#2C2C2E] dark:text-white dark:ring-white/[0.1]"
                >
                  計入／不計收支
                </button>
                <button
                  type="button"
                  disabled={batchConstraints.hasAdjustment}
                  onClick={() => onOpenBatchDialog('account')}
                  className="rounded-lg bg-white px-2 py-1.5 text-[11px] font-semibold text-[#1D1D1F] ring-1 ring-black/[0.08] transition hover:bg-[#F2F2F7] disabled:opacity-40 dark:bg-[#2C2C2E] dark:text-white dark:ring-white/[0.1]"
                >
                  改付款帳戶
                </button>
                <button
                  type="button"
                  onClick={() => onOpenBatchDialog('delete')}
                  className="rounded-lg bg-[#FF3B30] px-2 py-1.5 text-[11px] font-semibold text-white transition active:opacity-80 dark:bg-[#FF453A]"
                >
                  批量刪除
                </button>
              </div>

              {(batchConstraints.hasSplit ||
                batchConstraints.hasAdjustment ||
                batchConstraints.hasNonExpenseRefund) && (
                <p className="flex items-start gap-1 text-[10px] text-[#C93400] dark:text-[#FF9F0A]">
                  <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
                  <span>
                    {batchConstraints.hasAdjustment
                      ? '已選項目包含「校準」紀錄，僅支援批量刪除。'
                      : batchConstraints.hasSplit
                        ? '已選項目包含「拆帳」交易，「批量改分類」已停用（可單獨編輯拆帳，或使用改帳戶／計入收支／刪除）。'
                        : '已選項目包含「轉帳／收入」，改分類與計入收支僅適用於支出／AA 退款。'}
                  </span>
                </p>
              )}
            </div>
          )}
        </div>
      )}

      {hiddenAdjustmentCount > 0 && (
        <div className="mb-2.5 flex items-center justify-between rounded-xl bg-[#F2F2F7]/85 px-3 py-1.5 text-[11px] dark:bg-[#2C2C2E]/85">
          <span className="inline-flex items-center gap-1.5 text-[#6E6E73] dark:text-[#AEAEB2]">
            <Scale className="h-3.5 w-3.5 shrink-0 text-[#FF9500] dark:text-[#FF9F0A]" />
            {showAdjustments
              ? `已顯示 ${hiddenAdjustmentCount} 筆餘額基準／校準紀錄`
              : `已自動收合 ${hiddenAdjustmentCount} 筆餘額基準／校準紀錄`}
          </span>
          <button
            type="button"
            onClick={() => setShowAdjustments((v) => !v)}
            className="font-semibold text-[#007AFF] dark:text-[#64D2FF]"
          >
            {showAdjustments ? '收合' : '展開檢視'}
          </button>
        </div>
      )}

      {visibleEntries.length === 0 ? (
        <p className="py-6 text-center text-xs text-[#8E8E93]">
          {selectedDateKey
            ? '當日沒有交易紀錄。'
            : isFilterActive
              ? '沒有符合搜尋或篩選條件的交易紀錄。'
              : hiddenAdjustmentCount > 0
                ? '目前僅有餘額基準校準紀錄（可點上方「展開檢視」），點擊底部「＋記帳」新增第一筆收支。'
                : '暫時未有交易紀錄，點擊底部中央「+」開始記帳。'}
        </p>
      ) : (
        <div className="divide-y divide-black/[0.06] dark:divide-white/[0.08]">
          {visibleEntries.map((entry) => {
            const badge = KIND_BADGE[entry.txKind];
            const isExpanded = expandedId === entry.id;
            const isSelected = selectedIds.includes(entry.id);
            const expenseLines = entry.lines.filter((l) => l.accountKind === 'expense');
            const isSplitEntry = entry.isSplit || expenseLines.length >= 2;
            const firstExpAcc = expenseLines[0]
              ? expenseAccounts.find((a) => a.id === expenseLines[0]!.accountId)
              : undefined;
            const avatarIcon =
              entry.txKind === 'income'
                ? 'salary'
                : entry.txKind === 'transfer'
                  ? 'repeat'
                  : entry.txKind === 'adjustment'
                    ? 'transfer'
                    : isSplitEntry
                      ? 'scissors'
                      : firstExpAcc?.icon || (entry.txKind === 'refund' ? 'refund' : 'receipt');
            const avatarBg =
              entry.txKind === 'income' || entry.txKind === 'refund'
                ? 'bg-[#34C759]/14 text-[#248A3D] dark:bg-[#30D158]/20 dark:text-[#30D158]'
                : entry.txKind === 'transfer'
                  ? 'bg-[#007AFF]/12 text-[#007AFF] dark:bg-[#0A84FF]/20 dark:text-[#64D2FF]'
                  : entry.txKind === 'adjustment'
                    ? 'bg-[#FF9500]/14 text-[#C93400] dark:bg-[#FF9F0A]/20 dark:text-[#FF9F0A]'
                    : isSplitEntry
                      ? 'bg-[#5856D6]/14 text-[#5856D6] dark:bg-[#5E5CE6]/22 dark:text-[#A5A4FF]'
                      : 'bg-[#F2F2F7] text-[#1D1D1F] dark:bg-[#2C2C2E] dark:text-white';
            const amountColor =
              entry.txKind === 'income' || entry.txKind === 'refund'
                ? 'text-[#34C759] dark:text-[#30D158]'
                : entry.txKind === 'transfer' || entry.txKind === 'adjustment'
                  ? 'text-[#6E6E73] dark:text-[#98989D]'
                  : 'text-[#1D1D1F] dark:text-white';
            const signPrefix =
              entry.txKind === 'income' || entry.txKind === 'refund'
                ? '+'
                : entry.txKind === 'expense'
                  ? '-'
                  : '';

            const isSwiped = !batchMode && swipedEntryId === entry.id;
            const canQuickEdit = entry.txKind !== 'adjustment';

            return (
              <div
                key={entry.id}
                className="py-3 first:pt-0 last:pb-0"
                onTouchStart={(e) => {
                  if (batchMode || e.touches.length !== 1) return;
                  const t = e.touches[0]!;
                  touchStartRef.current = { x: t.clientX, y: t.clientY, id: entry.id };
                  didLongPressRef.current = false;
                  if (canQuickEdit) {
                    clearLongPress();
                    longPressTimerRef.current = window.setTimeout(() => {
                      longPressTimerRef.current = null;
                      didLongPressRef.current = true;
                      triggerHaptic('light');
                      onEditEntry(entry);
                    }, 520);
                  }
                }}
                onTouchMove={(e) => {
                  const start = touchStartRef.current;
                  if (!start || start.id !== entry.id || e.touches.length !== 1) return;
                  const t = e.touches[0]!;
                  const dx = t.clientX - start.x;
                  const dy = t.clientY - start.y;
                  if (Math.abs(dx) > 10 || Math.abs(dy) > 10) {
                    clearLongPress();
                  }
                  if (Math.abs(dx) > 42 && Math.abs(dx) > Math.abs(dy) * 1.35) {
                    if (dx < 0 && swipedEntryId !== entry.id) {
                      triggerHaptic('light');
                      setSwipedEntryId(entry.id);
                    } else if (dx > 0 && swipedEntryId === entry.id) {
                      setSwipedEntryId(null);
                    }
                    touchStartRef.current = null;
                  }
                }}
                onTouchEnd={() => {
                  clearLongPress();
                  touchStartRef.current = null;
                }}
                onTouchCancel={() => {
                  clearLongPress();
                  touchStartRef.current = null;
                }}
              >
                <div className="flex items-center gap-2">
                  {batchMode && (
                    <button
                      type="button"
                      onClick={() => onToggleSelectEntry(entry.id)}
                      aria-label={`選擇 ${entry.merchantName}`}
                      className="-ml-2 flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center p-2 text-[#8E8E93] hover:text-[#007AFF] dark:hover:text-[#0A84FF]"
                    >
                      {isSelected ? (
                        <CheckSquare className="h-5 w-5 text-[#007AFF] dark:text-[#0A84FF]" />
                      ) : (
                        <Square className="h-5 w-5" />
                      )}
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      if (didLongPressRef.current) {
                        didLongPressRef.current = false;
                        return;
                      }
                      if (isSwiped) {
                        setSwipedEntryId(null);
                        return;
                      }
                      if (swipedEntryId) {
                        setSwipedEntryId(null);
                      }
                      if (batchMode) {
                        onToggleSelectEntry(entry.id);
                      } else {
                        onToggleExpandedId(entry.id);
                      }
                    }}
                    className="flex min-w-0 flex-1 items-center gap-2.5 text-left transition duration-150 active:scale-[0.99]"
                  >
                    <div
                      className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-[12px] ${avatarBg}`}
                    >
                      <EntityIcon icon={avatarIcon} size={17} />
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-[13px] font-bold text-[#1D1D1F] dark:text-white">
                          {entry.merchantName}
                        </span>
                        {entry.txKind !== 'expense' && (
                          <span className={`rounded-md px-1.5 py-0.5 text-[9px] font-bold ${badge.cls}`}>
                            {badge.label}
                          </span>
                        )}
                        {isSplitEntry && (
                          <span className="rounded-md bg-[#5856D6]/12 px-1.5 py-0.5 text-[9px] font-bold text-[#5856D6] dark:bg-[#5E5CE6]/22 dark:text-[#A5A4FF]">
                            拆帳
                          </span>
                        )}
                        {entry.originalCurrency !== 'HKD' && entry.originalAmountCents !== null && (
                          <span className="rounded-md bg-[#007AFF]/10 px-1.5 py-0.5 text-[9px] font-semibold tabular-nums text-[#007AFF] dark:bg-[#0A84FF]/18 dark:text-[#64D2FF]">
                            {formatForeignAmount(entry.originalAmountCents, entry.originalCurrency)}
                          </span>
                        )}
                        {entry.receiptKey && (
                          <Paperclip className="h-3 w-3 shrink-0 text-[#8E8E93]" aria-label="附有收據圖片" />
                        )}
                        {entry.excludeFromBudget && (
                          <span className="rounded-md bg-[#767680]/12 px-1.5 py-0.5 text-[9px] text-[#6E6E73] dark:bg-[#2C2C2E] dark:text-[#98989D]">
                            不計收支
                          </span>
                        )}
                        {entry.status === 'pending_review' && (
                          <span className="rounded-md bg-[#FF9500]/14 px-1.5 py-0.5 text-[9px] font-bold text-[#C93400] dark:bg-[#FF9F0A]/20 dark:text-[#FF9F0A]">
                            待確認（未扣餘額）
                          </span>
                        )}
                        {entry.txKind !== 'adjustment' &&
                          entry.occurredAt.slice(0, 10) >
                            new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10) && (
                            <span className="inline-flex items-center gap-0.5 rounded-md bg-[#5856D6]/14 px-1.5 py-0.5 text-[9px] font-bold text-[#5856D6] dark:bg-[#5E5CE6]/22 dark:text-[#A5A4FF]">
                              <Clock className="h-2.5 w-2.5" />
                              預定未到期
                            </span>
                          )}
                        {entry.tags &&
                          entry.tags.length > 0 &&
                          entry.tags.map((tag) => (
                            <span
                              key={tag}
                              className="rounded-md bg-[#007AFF]/10 px-1.5 py-0.5 text-[9px] font-semibold text-[#007AFF] dark:bg-[#0A84FF]/18 dark:text-[#64D2FF]"
                            >
                              #{tag}
                            </span>
                          ))}
                      </div>
                      <p className="mt-0.5 truncate text-[11px] text-[#8E8E93]">
                        {formatHkDateTime(entry.occurredAt)} ·{' '}
                        {isSplitEntry
                          ? `${expenseLines.map((l) => l.accountName).join(' + ')} ⇄ ${
                              entry.lines.find(
                                (l) => l.accountKind === 'asset' || l.accountKind === 'liability',
                              )?.accountName ?? ''
                            }`
                          : entry.lines.map((l) => l.accountName).join(' ⇄ ')}
                      </p>
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      <span className={`text-[13px] font-extrabold tabular-nums ${amountColor}`}>
                        {hideAmounts
                          ? 'HK$••••'
                          : `${signPrefix}${displayHkd(entry.amountCents, false)}`}
                      </span>
                      {!batchMode &&
                        (isExpanded ? (
                          <ChevronUp className="h-3.5 w-3.5 text-[#8E8E93]" />
                        ) : (
                          <ChevronDown className="h-3.5 w-3.5 text-[#8E8E93]" />
                        ))}
                    </div>
                  </button>

                  {isSwiped && (
                    <div className="flex shrink-0 items-center gap-1 animate-fade-in">
                      {canQuickEdit && onDuplicateEntry && (
                        <button
                          type="button"
                          onClick={() => {
                            setSwipedEntryId(null);
                            triggerHaptic('light');
                            onDuplicateEntry(entry);
                          }}
                          className="flex h-9 items-center gap-1 rounded-xl bg-[#34C759] px-2.5 text-[11px] font-bold text-white transition active:scale-95 dark:bg-[#30D158] dark:text-[#1D1D1F]"
                          aria-label={`複製 ${entry.merchantName}`}
                        >
                          <Copy className="h-3.5 w-3.5" />
                          複製
                        </button>
                      )}
                      {canQuickEdit && (
                        <button
                          type="button"
                          onClick={() => {
                            setSwipedEntryId(null);
                            onEditEntry(entry);
                          }}
                          className="flex h-9 items-center gap-1 rounded-xl bg-[#007AFF] px-2.5 text-[11px] font-bold text-white transition active:scale-95 dark:bg-[#0A84FF]"
                          aria-label={`編輯 ${entry.merchantName}`}
                        >
                          <Pencil className="h-3.5 w-3.5" />
                          編輯
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={deletingId === entry.id}
                        onClick={() => {
                          setSwipedEntryId(null);
                          onDeleteEntry(entry);
                        }}
                        className="flex h-9 items-center gap-1 rounded-xl bg-[#FF3B30] px-2.5 text-[11px] font-bold text-white transition active:scale-95 disabled:opacity-50 dark:bg-[#FF453A]"
                        aria-label={`刪除 ${entry.merchantName}`}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        刪除
                      </button>
                    </div>
                  )}
                </div>

                {isExpanded && !batchMode && (
                  <div className="mt-2.5 rounded-xl bg-[#F2F2F7] p-3 text-xs dark:bg-[#2C2C2E]">
                    {entry.note && (
                      <p className="mb-2 rounded-lg bg-white px-2.5 py-1.5 text-[11px] text-[#6E6E73] ring-1 ring-black/[0.06] dark:bg-[#1C1C1E] dark:text-[#AEAEB2] dark:ring-white/[0.08]">
                        備註：{entry.note}
                      </p>
                    )}
                    <p className="mb-1.5 text-[11px] font-semibold text-[#6E6E73] dark:text-[#98989D]">
                      複式借貸明細 (Journal Lines){isSplitEntry ? ' · 多分類拆帳' : ''}
                    </p>
                    <div className="space-y-1.5">
                      {entry.lines.map((line) => (
                        <div key={line.id} className="space-y-0.5">
                          <div className="flex items-center justify-between font-mono text-[11px] text-[#1D1D1F] dark:text-white">
                            <span>
                              <span
                                className={`mr-1.5 inline-block w-11 rounded px-1 py-0.5 text-center text-[10px] font-bold uppercase ${
                                  line.side === 'debit'
                                    ? 'bg-[#34C759]/14 text-[#248A3D] dark:bg-[#30D158]/20 dark:text-[#30D158]'
                                    : 'bg-[#007AFF]/12 text-[#007AFF] dark:bg-[#0A84FF]/20 dark:text-[#0A84FF]'
                                }`}
                              >
                                {line.side}
                              </span>
                              {line.accountName}
                            </span>
                            <span className="tabular-nums font-semibold">
                              {displayHkd(line.deltaCents, hideAmounts, { showSign: true })}
                            </span>
                          </div>
                          {line.note && (
                            <p className="pl-12 text-[10px] text-[#6E6E73] dark:text-[#98989D]">
                              ↳ {line.note}
                            </p>
                          )}
                        </div>
                      ))}
                    </div>

                    <div className="mt-3 flex justify-end gap-2 border-t border-black/[0.06] pt-2.5 dark:border-white/[0.08]">
                      {canQuickEdit && onDuplicateEntry && (
                        <button
                          type="button"
                          onClick={() => {
                            triggerHaptic('light');
                            onDuplicateEntry(entry);
                          }}
                          className="inline-flex items-center gap-1 rounded-lg bg-[#34C759]/12 px-2.5 py-1.5 text-[11px] font-semibold text-[#248A3D] transition active:opacity-75 dark:bg-[#30D158]/20 dark:text-[#30D158]"
                        >
                          <Copy className="h-3 w-3" />
                          再記一筆
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onEditEntry(entry)}
                        className="inline-flex items-center gap-1 rounded-lg bg-white px-2.5 py-1.5 text-[11px] font-semibold text-[#1D1D1F] shadow-2xs ring-1 ring-black/[0.08] transition hover:bg-[#F2F2F7] dark:bg-[#1C1C1E] dark:text-white dark:ring-white/[0.1]"
                      >
                        <Pencil className="h-3 w-3" />
                        {entry.txKind === 'adjustment' ? '檢視校準' : '編輯'}
                      </button>
                      <button
                        type="button"
                        disabled={deletingId === entry.id}
                        onClick={() => onDeleteEntry(entry)}
                        className="inline-flex items-center gap-1 rounded-lg bg-[#FF3B30]/12 px-2.5 py-1.5 text-[11px] font-semibold text-[#FF3B30] transition active:opacity-75 disabled:opacity-50 dark:bg-[#FF453A]/18 dark:text-[#FF453A]"
                      >
                        <Trash2 className="h-3 w-3" />
                        {deletingId === entry.id ? '回滾中...' : '刪除並回滾'}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* 千筆效能：漸進式視窗載入（避免一次掛載大量 DOM 節點） */}
      {hasMoreInWindow && (
        <div className="mt-2.5 flex justify-center">
          <button
            type="button"
            onClick={() => setVisibleLimit((prev) => prev + 60)}
            className="rounded-xl bg-[#767680]/12 px-4 py-2 text-[12px] font-semibold text-[#1D1D1F] transition active:scale-[0.98] dark:bg-[#2C2C2E] dark:text-white"
          >
            顯示更多（尚餘 {allVisibleEntries.length - visibleLimit} 筆）
          </button>
        </div>
      )}

      {/* 分頁導覽（當篩選結果超過單頁上限時） */}
      {viewMode === 'list' && isFilterActive && displayedTotalCount > pageSize && (
        <div className="mt-3 flex items-center justify-between border-t border-black/[0.06] pt-3 text-xs dark:border-white/[0.08]">
          <button
            type="button"
            disabled={pageOffset === 0 || loadingFilter}
            onClick={() => onChangePageOffset(Math.max(0, pageOffset - pageSize))}
            className="rounded-xl bg-[#767680]/12 px-3 py-1.5 font-semibold text-[#1D1D1F] disabled:opacity-40 dark:bg-[#2C2C2E] dark:text-white"
          >
            上一頁
          </button>
          <span className="text-[11px] text-[#8E8E93]">
            第 {Math.floor(pageOffset / pageSize) + 1} / {Math.ceil(displayedTotalCount / pageSize)}{' '}
            頁
          </span>
          <button
            type="button"
            disabled={pageOffset + pageSize >= displayedTotalCount || loadingFilter}
            onClick={() => onChangePageOffset(pageOffset + pageSize)}
            className="rounded-xl bg-[#767680]/12 px-3 py-1.5 font-semibold text-[#1D1D1F] disabled:opacity-40 dark:bg-[#2C2C2E] dark:text-white"
          >
            下一頁
          </button>
        </div>
      )}
    </section>
  );
}
