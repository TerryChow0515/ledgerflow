import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import {
  CalendarDays,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  CopyCheck,
  CreditCard,
  Image as ImageIcon,
  List,
  Puzzle,
  Scale,
  SlidersHorizontal,
  Users,
  Wallet,
} from 'lucide-react';
import {
  getHkDateKey,
  parseHkdStringToCents,
  type AccountDto,
  type DashboardSummaryDto,
  type JournalEntryDto,
  type LedgerResponseDto,
  type TransactionKind,
} from '@ledgerflow/shared';
import { AaReceivablesSection } from '../components/AaReceivablesSection';
import { AssetAllocationBar } from '../components/ledger/AssetAllocationBar';
import { DuplicateMergeModal } from '../components/ledger/DuplicateMergeModal';
import { LedgerAccountsSection } from '../components/ledger/LedgerAccountsSection';
import { LedgerDialogs, type BatchActionDialog } from '../components/ledger/LedgerDialogs';
import { LedgerEntryList } from '../components/ledger/LedgerEntryList';
import { LedgerFilterBar } from '../components/ledger/LedgerFilterBar';
import { LedgerHeatmap } from '../components/ledger/LedgerHeatmap';
import { ReceiptGalleryView } from '../components/ledger/ReceiptGalleryView';
import { api, type FetchLedgerParams, type RefreshScope } from '../lib/api';
import { computeMerchantInsight } from '../lib/cashflow-guard';
import {
  findSamePaymentDuplicateGroups,
  onDismissedDuplicateGroupsChanged,
} from '../lib/duplicate-entries';
import { useFeatureModules } from '../lib/feature-modules';
import { localRestoreTrashedEntry } from '../lib/local-engine/vault-core';
import { displayHkd } from '../lib/privacy';
import { isEntryUncategorized } from '../lib/uncategorized-puzzle';
import { useToast } from '../lib/useToast';
import {
  findDuplicateAccountGroups,
  localDeduplicateAccounts,
} from '../lib/vault-account-dedupe';

const BatchReconcileModal = lazy(() =>
  import('../components/ledger/BatchReconcileModal').then((m) => ({
    default: m.BatchReconcileModal,
  })),
);
const UncategorizedPuzzleModal = lazy(() =>
  import('../components/ledger/UncategorizedPuzzleModal').then((m) => ({
    default: m.UncategorizedPuzzleModal,
  })),
);

interface LedgerPageProps {
  ledger: LedgerResponseDto | null;
  summary: DashboardSummaryDto | null;
  loading: boolean;
  hideAmounts: boolean;
  onToggleHideAmounts: () => void;
  onReconcile: (account: AccountDto) => void;
  onEditEntry: (entry: JournalEntryDto) => void;
  onDuplicateEntry?: (entry: JournalEntryDto) => void;
  onOpenCsvImport?: () => void;
  onRepayCreditCard?: (accountId: string, amountCents: number) => void;
  onShowUndoBanner?: (message: string, onUndo: () => Promise<void>) => void;
  initialSearchQuery?: string;
  onInitialSearchConsumed?: () => void;
  onChanged: (scope?: RefreshScope) => void;
}

const PAGE_SIZE = 100;

function parseFilterAmountInput(raw: string): {
  cents: number | undefined;
  invalid: boolean;
} {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '.') {
    return { cents: undefined, invalid: false };
  }
  const normalized = /^\d+\.$/.test(trimmed) ? trimmed.slice(0, -1) : trimmed;
  try {
    const cents = parseHkdStringToCents(normalized);
    if (cents < 0) {
      return { cents: undefined, invalid: true };
    }
    return { cents, invalid: false };
  } catch {
    return { cents: undefined, invalid: true };
  }
}

export function LedgerPage({
  ledger,
  summary,
  loading,
  hideAmounts,
  onReconcile,
  onEditEntry,
  onDuplicateEntry,
  onOpenCsvImport,
  onRepayCreditCard,
  onShowUndoBanner,
  initialSearchQuery,
  onInitialSearchConsumed,
  onChanged,
}: LedgerPageProps) {
  const [featureModules] = useFeatureModules();
  const [viewMode, setViewMode] = useState<'list' | 'accounts' | 'heatmap' | 'gallery'>('list');
  const [batchReconcileOpen, setBatchReconcileOpen] = useState(false);
  const [puzzleModalOpen, setPuzzleModalOpen] = useState(false);
  const [cleanupDrawerOpen, setCleanupDrawerOpen] = useState(false);
  const [mergingDupAccounts, setMergingDupAccounts] = useState(false);
  const [showAaHistory, setShowAaHistory] = useState(false);
  const [selectedDateKey, setSelectedDateKey] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [pendingDeleteEntry, setPendingDeleteEntry] = useState<JournalEntryDto | null>(null);
  const [pendingArchiveAccount, setPendingArchiveAccount] = useState<AccountDto | null>(null);
  const [pendingDeleteAccount, setPendingDeleteAccount] = useState<{
    account: AccountDto;
    usageCount: number;
  } | null>(null);
  const [deleteAccountMode, setDeleteAccountMode] = useState<'archive' | 'reassign' | 'purge'>(
    'archive',
  );
  const [deleteAccountTargetId, setDeleteAccountTargetId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const { toast, showToast } = useToast(2600);

  // Account management state
  const [accountModalOpen, setAccountModalOpen] = useState(false);
  const [editingAccount, setEditingAccount] = useState<AccountDto | null>(null);
  const [manageAccountsMode, setManageAccountsMode] = useState(false);
  const [showArchivedAccounts, setShowArchivedAccounts] = useState(false);
  const [accountBusyId, setAccountBusyId] = useState<string | null>(null);

  // Search & multi-filter state (isolated from App.tsx unfiltered ledger)
  const [searchInput, setSearchInput] = useState('');
  const [debouncedQ, setDebouncedQ] = useState('');
  const [filterOpen, setFilterOpen] = useState(false);
  const [txKindFilter, setTxKindFilter] = useState<'' | TransactionKind>('');
  const [accountFilter, setAccountFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [budgetFilter, setBudgetFilter] = useState<'all' | 'included' | 'excluded'>('all');
  const [splitFilter, setSplitFilter] = useState<'all' | 'split' | 'single'>('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [tagFilter, setTagFilter] = useState('');
  const [minAmountText, setMinAmountText] = useState('');
  const [maxAmountText, setMaxAmountText] = useState('');
  const [debouncedMinAmountText, setDebouncedMinAmountText] = useState('');
  const [debouncedMaxAmountText, setDebouncedMaxAmountText] = useState('');
  const [hasReceiptFilter, setHasReceiptFilter] = useState<'all' | 'yes' | 'no'>('all');
  const [foreignOnly, setForeignOnly] = useState(false);
  const [pageOffset, setPageOffset] = useState(0);

  const [filteredResult, setFilteredResult] = useState<{
    entries: JournalEntryDto[];
    totalCount: number;
    filteredSummary?: LedgerResponseDto['filteredSummary'];
  } | null>(null);
  const [loadingFilter, setLoadingFilter] = useState(false);

  // Batch management state
  const [batchMode, setBatchMode] = useState(false);
  const [duplicateMergeOpen, setDuplicateMergeOpen] = useState(false);
  const [dupDismissNonce, setDupDismissNonce] = useState(0);
  useEffect(() => onDismissedDuplicateGroupsChanged(() => setDupDismissNonce((n) => n + 1)), []);
  const duplicateGroups = useMemo(() => {
    void dupDismissNonce;
    return findSamePaymentDuplicateGroups(ledger?.entries ?? [], { lookbackDays: 60 });
  }, [ledger?.entries, dupDismissNonce]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [batchDialog, setBatchDialog] = useState<BatchActionDialog>(null);
  const [batchCategoryId, setBatchCategoryId] = useState('');
  const [batchAccountId, setBatchAccountId] = useState('');
  const [batchExcludeBudget, setBatchExcludeBudget] = useState(true);
  const [batchSubmitting, setBatchSubmitting] = useState(false);

  // v4.1: 接收外部（如報表商戶排行）跳轉過來的搜尋關鍵字
  useEffect(() => {
    if (!initialSearchQuery) return;
    setViewMode('list');
    setSearchInput(initialSearchQuery);
    setDebouncedQ(initialSearchQuery.trim());
    setPageOffset(0);
    onInitialSearchConsumed?.();
  }, [initialSearchQuery, onInitialSearchConsumed]);

  // Debounce search query
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQ(searchInput.trim());
      setPageOffset(0);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  // Debounce amount range filters
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedMinAmountText(minAmountText);
      setPageOffset(0);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [minAmountText]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedMaxAmountText(maxAmountText);
      setPageOffset(0);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [maxAmountText]);

  const parsedAmountRange = useMemo(() => {
    const minParsed = parseFilterAmountInput(debouncedMinAmountText);
    const maxParsed = parseFilterAmountInput(debouncedMaxAmountText);
    const liveMinParsed = parseFilterAmountInput(minAmountText);
    const liveMaxParsed = parseFilterAmountInput(maxAmountText);

    let rangeError: string | null = null;
    if (liveMinParsed.invalid || liveMaxParsed.invalid) {
      rangeError = '請輸入有效非負金額（例如 100 或 120.50）';
    } else if (
      liveMinParsed.cents !== undefined &&
      liveMaxParsed.cents !== undefined &&
      liveMinParsed.cents > liveMaxParsed.cents
    ) {
      rangeError = '最低金額不可高於最高金額';
    }

    const conflict =
      minParsed.cents !== undefined &&
      maxParsed.cents !== undefined &&
      minParsed.cents > maxParsed.cents;

    return {
      minAmountCents: conflict ? undefined : minParsed.cents,
      maxAmountCents: conflict ? undefined : maxParsed.cents,
      rangeError,
    };
  }, [debouncedMinAmountText, debouncedMaxAmountText, minAmountText, maxAmountText]);

  const activeFilterCount = useMemo(() => {
    let count = 0;
    if (txKindFilter) count += 1;
    if (accountFilter) count += 1;
    if (categoryFilter) count += 1;
    if (budgetFilter !== 'all') count += 1;
    if (splitFilter !== 'all') count += 1;
    if (hasReceiptFilter !== 'all') count += 1;
    if (foreignOnly) count += 1;
    if (tagFilter) count += 1;
    if (!hideAmounts && parsedAmountRange.minAmountCents !== undefined) count += 1;
    if (!hideAmounts && parsedAmountRange.maxAmountCents !== undefined) count += 1;
    if (dateFrom) count += 1;
    if (dateTo) count += 1;
    return count;
  }, [
    txKindFilter,
    accountFilter,
    categoryFilter,
    budgetFilter,
    splitFilter,
    hasReceiptFilter,
    foreignOnly,
    tagFilter,
    parsedAmountRange.minAmountCents,
    parsedAmountRange.maxAmountCents,
    hideAmounts,
    dateFrom,
    dateTo,
  ]);

  const isFilterActive = Boolean(debouncedQ || activeFilterCount > 0 || pageOffset > 0);

  const buildFilterParams = useCallback((): FetchLedgerParams => {
    return {
      q: debouncedQ || undefined,
      txKind: txKindFilter || undefined,
      accountId: accountFilter || undefined,
      categoryId: categoryFilter || undefined,
      excludeFromBudget:
        budgetFilter === 'all' ? undefined : budgetFilter === 'excluded',
      isSplit: splitFilter === 'all' ? undefined : splitFilter === 'split',
      hasReceipt:
        hasReceiptFilter === 'all' ? undefined : hasReceiptFilter === 'yes',
      foreignOnly: foreignOnly ? true : undefined,
      tag: tagFilter || undefined,
      minAmountCents: hideAmounts ? undefined : parsedAmountRange.minAmountCents,
      maxAmountCents: hideAmounts ? undefined : parsedAmountRange.maxAmountCents,
      maskAmountSearch: hideAmounts || undefined,
      dateFrom: dateFrom || undefined,
      dateTo: dateTo || undefined,
      limit: PAGE_SIZE,
      offset: pageOffset,
    };
  }, [
    debouncedQ,
    txKindFilter,
    accountFilter,
    categoryFilter,
    budgetFilter,
    splitFilter,
    hasReceiptFilter,
    foreignOnly,
    tagFilter,
    parsedAmountRange.minAmountCents,
    parsedAmountRange.maxAmountCents,
    hideAmounts,
    dateFrom,
    dateTo,
    pageOffset,
  ]);

  const loadFilteredLedger = useCallback(async () => {
    if (!isFilterActive) {
      setFilteredResult(null);
      return;
    }
    setLoadingFilter(true);
    setError(null);
    try {
      const res = await api.fetchLedger(buildFilterParams());
      setFilteredResult({
        entries: res.entries,
        totalCount: res.totalCount,
        filteredSummary: res.filteredSummary,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : '搜尋篩選交易失敗');
    } finally {
      setLoadingFilter(false);
    }
  }, [isFilterActive, buildFilterParams]);

  // Refresh isolated filtered list whenever filters change OR parent unfiltered ledger refreshes
  useEffect(() => {
    void loadFilteredLedger();
  }, [loadFilteredLedger, ledger]);

  const displayedEntries = useMemo(() => {
    if (viewMode === 'heatmap') {
      const all = ledger?.entries ?? [];
      if (selectedDateKey) {
        return all.filter((e) => getHkDateKey(e.occurredAt) === selectedDateKey);
      }
      return all;
    }
    if (isFilterActive && filteredResult) {
      return filteredResult.entries;
    }
    return ledger?.entries ?? [];
  }, [viewMode, selectedDateKey, isFilterActive, filteredResult, ledger?.entries]);

  const displayedTotalCount = useMemo(() => {
    if (viewMode === 'heatmap') return displayedEntries.length;
    if (isFilterActive && filteredResult) return filteredResult.totalCount;
    return ledger?.totalCount ?? ledger?.entries.length ?? 0;
  }, [viewMode, displayedEntries.length, isFilterActive, filteredResult, ledger]);

  const activePaymentAccounts = useMemo(() => {
    if (!ledger) return [];
    return [...ledger.assetAccounts, ...ledger.liabilityAccounts].sort(
      (a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0),
    );
  }, [ledger]);

  const archivedAccounts = ledger?.archivedAccounts ?? [];

  const selectedEntries = useMemo(() => {
    const idSet = new Set(selectedIds);
    return displayedEntries.filter((e) => idSet.has(e.id));
  }, [displayedEntries, selectedIds]);

  const batchConstraints = useMemo(() => {
    const hasAdjustment = selectedEntries.some((e) => e.txKind === 'adjustment');
    const hasSplit = selectedEntries.some(
      (e) => e.isSplit || e.lines.filter((l) => l.accountKind === 'expense').length >= 2,
    );
    const hasNonExpenseRefund = selectedEntries.some(
      (e) => e.txKind !== 'expense' && e.txKind !== 'refund',
    );
    const requiresAssetForAccountChange = selectedEntries.some(
      (e) => e.txKind === 'transfer' || e.txKind === 'income',
    );
    return {
      hasAdjustment,
      hasSplit,
      hasNonExpenseRefund,
      requiresAssetForAccountChange,
    };
  }, [selectedEntries]);

  if (loading && !ledger) {
    return (
      <div className="space-y-4">
        <div className="h-32 animate-pulse rounded-[20px] bg-black/5 dark:bg-white/10" />
        <div className="h-64 animate-pulse rounded-[20px] bg-black/5 dark:bg-white/10" />
      </div>
    );
  }

  if (!ledger) return null;

  function resetAllFilters() {
    setSearchInput('');
    setDebouncedQ('');
    setTxKindFilter('');
    setAccountFilter('');
    setCategoryFilter('');
    setBudgetFilter('all');
    setSplitFilter('all');
    setHasReceiptFilter('all');
    setForeignOnly(false);
    setTagFilter('');
    setMinAmountText('');
    setMaxAmountText('');
    setDebouncedMinAmountText('');
    setDebouncedMaxAmountText('');
    setDateFrom('');
    setDateTo('');
    setPageOffset(0);
  }

  async function confirmDeleteEntry() {
    if (!pendingDeleteEntry) return;
    const entry = pendingDeleteEntry;
    setDeletingId(entry.id);
    setError(null);
    try {
      await api.deleteTransaction(entry.id);
      setPendingDeleteEntry(null);
      onChanged('transactions');
      if (onShowUndoBanner) {
        onShowUndoBanner(`已移至最近刪除：${entry.merchantName}（30 天內可還原）`, async () => {
          await localRestoreTrashedEntry(entry.id);
        });
      } else {
        showToast('已移至最近刪除（30 天內可還原）');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '刪除失敗');
    } finally {
      setDeletingId(null);
    }
  }

  async function handleReorderAccount(index: number, direction: -1 | 1) {
    const targetIdx = index + direction;
    if (targetIdx < 0 || targetIdx >= activePaymentAccounts.length) return;

    const nextList = [...activePaymentAccounts];
    const [moved] = nextList.splice(index, 1);
    if (!moved) return;
    nextList.splice(targetIdx, 0, moved);

    setAccountBusyId(moved.id);
    setError(null);
    try {
      await api.reorderAccounts(nextList.map((a) => a.id));
      onChanged('accounts');
    } catch (err) {
      setError(err instanceof Error ? err.message : '調整帳戶排序失敗');
    } finally {
      setAccountBusyId(null);
    }
  }

  async function handleArchiveAccount(acc: AccountDto, archive: boolean) {
    if (archive) {
      setPendingArchiveAccount(acc);
      return;
    }
    setAccountBusyId(acc.id);
    setError(null);
    try {
      await api.updateAccount(acc.id, { isActive: true });
      onChanged('accounts');
      showToast(`已解除封存「${acc.name}」`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新帳戶狀態失敗');
    } finally {
      setAccountBusyId(null);
    }
  }

  async function confirmArchiveAccount() {
    if (!pendingArchiveAccount) return;
    const acc = pendingArchiveAccount;
    setAccountBusyId(acc.id);
    setError(null);
    try {
      await api.updateAccount(acc.id, { isActive: false });
      setPendingArchiveAccount(null);
      onChanged('accounts');
      showToast(`已封存「${acc.name}」`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新帳戶狀態失敗');
    } finally {
      setAccountBusyId(null);
    }
  }

  async function handleRequestDeleteAccount(acc: AccountDto) {
    setError(null);
    setAccountBusyId(acc.id);
    try {
      const { usageCount } = await api.getAccountUsage(acc.id);
      const candidates = [...activePaymentAccounts, ...archivedAccounts].filter(
        (a) => a.kind === acc.kind && a.id !== acc.id,
      );
      const defaultMode: 'archive' | 'reassign' | 'purge' =
        usageCount === 0
          ? 'purge'
          : acc.isActive
            ? 'archive'
            : candidates.length > 0
              ? 'reassign'
              : 'purge';
      setDeleteAccountMode(defaultMode);
      setDeleteAccountTargetId(candidates[0]?.id ?? '');
      setPendingDeleteAccount({ account: acc, usageCount });
    } catch (err) {
      setError(err instanceof Error ? err.message : '讀取帳戶紀錄失敗');
    } finally {
      setAccountBusyId(null);
    }
  }

  async function confirmDeleteAccount() {
    if (!pendingDeleteAccount) return;
    const { account: acc, usageCount } = pendingDeleteAccount;
    setAccountBusyId(acc.id);
    setError(null);
    try {
      const res = await api.deleteAccount(
        acc.id,
        usageCount === 0
          ? undefined
          : {
              mode: deleteAccountMode,
              reassignToAccountId:
                deleteAccountMode === 'reassign' ? deleteAccountTargetId : undefined,
            },
      );
      setPendingDeleteAccount(null);
      onChanged('all');
      if (res.mode === 'archived') {
        showToast(`已封存帳戶「${acc.name}」`);
      } else if (res.mode === 'reassigned') {
        showToast(`已將交易轉移並刪除帳戶「${acc.name}」`);
      } else if (res.mode === 'purged') {
        showToast(`已連同歷史交易刪除帳戶「${acc.name}」`);
      } else {
        showToast(`已永久刪除帳戶「${acc.name}」`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '刪除帳戶失敗');
    } finally {
      setAccountBusyId(null);
    }
  }

  function toggleSelectEntry(id: string) {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  }

  function handleSelectAllDisplayed() {
    if (selectedIds.length === displayedEntries.length && displayedEntries.length > 0) {
      setSelectedIds([]);
    } else {
      setSelectedIds(displayedEntries.map((e) => e.id));
    }
  }

  function openBatchDialog(type: NonNullable<BatchActionDialog>['type']) {
    setError(null);
    if (type === 'category') {
      const firstCat =
        ledger?.expenseAccounts.find((a) => a.name !== '待分類')?.id ??
        ledger?.expenseAccounts[0]?.id ??
        '';
      setBatchCategoryId(firstCat);
    } else if (type === 'account') {
      const candidates = batchConstraints.requiresAssetForAccountChange
        ? ledger?.assetAccounts ?? []
        : activePaymentAccounts;
      setBatchAccountId(candidates[0]?.id ?? '');
    } else if (type === 'budget') {
      setBatchExcludeBudget(true);
    }
    setBatchDialog({ type });
  }

  async function executeBatchAction() {
    if (!batchDialog || selectedIds.length === 0) return;
    setError(null);
    setBatchSubmitting(true);

    try {
      if (batchDialog.type === 'delete') {
        const deletedIds = [...selectedIds];
        await api.batchTransactions({ action: 'delete', entryIds: deletedIds });
        if (onShowUndoBanner) {
          onShowUndoBanner(
            `已移至最近刪除：${deletedIds.length} 筆交易（30 天內可還原）`,
            async () => {
              for (const id of deletedIds) {
                await localRestoreTrashedEntry(id).catch(() => null);
              }
            },
          );
        } else {
          showToast(`已移至最近刪除（共 ${deletedIds.length} 筆）`);
        }
      } else if (batchDialog.type === 'category') {
        if (!batchCategoryId) {
          throw new Error('請選擇目標分類');
        }
        await api.batchTransactions({
          action: 'update',
          entryIds: selectedIds,
          updates: { expenseAccountId: batchCategoryId },
        });
        showToast(`已批量修改 ${selectedIds.length} 筆交易分類`);
      } else if (batchDialog.type === 'budget') {
        await api.batchTransactions({
          action: 'update',
          entryIds: selectedIds,
          updates: { excludeFromBudget: batchExcludeBudget },
        });
        showToast(
          `已將 ${selectedIds.length} 筆交易設為「${batchExcludeBudget ? '不計收支' : '計入收支'}」`,
        );
      } else if (batchDialog.type === 'account') {
        if (!batchAccountId) {
          throw new Error('請選擇目標帳戶');
        }
        await api.batchTransactions({
          action: 'update',
          entryIds: selectedIds,
          updates: { accountId: batchAccountId },
        });
        showToast(`已批量更換 ${selectedIds.length} 筆交易帳戶`);
      }

      setBatchDialog(null);
      setSelectedIds([]);
      setBatchMode(false);
      onChanged('transactions');
    } catch (err) {
      setError(err instanceof Error ? err.message : '批量操作失敗');
    } finally {
      setBatchSubmitting(false);
    }
  }

  const batchAccountCandidates = batchConstraints.requiresAssetForAccountChange
    ? ledger.assetAccounts
    : activePaymentAccounts;

  const openAaCount = summary?.aaReceivables?.length ?? 0;

  return (
    <div className="space-y-4">
      {toast && (
        <div className="rounded-xl bg-[#34C759] px-4 py-2.5 text-xs font-semibold text-white shadow-sm dark:bg-[#30D158]">
          {toast}
        </div>
      )}

      {/* iOS Segmented Control：流水 ｜ 帳戶 ｜ 日曆 ｜ 相簿 */}
      <div className="ios-segmented grid grid-cols-4">
        <button
          type="button"
          onClick={() => {
            setViewMode('list');
            setSelectedDateKey(null);
          }}
          className={`inline-flex items-center justify-center gap-1 py-1.5 text-[11.5px] font-semibold transition ${
            viewMode === 'list'
              ? 'ios-segmented-item-active'
              : 'text-[#6E6E73] dark:text-[#98989D]'
          }`}
        >
          <List className="h-3.5 w-3.5" />
          流水
        </button>
        <button
          type="button"
          onClick={() => {
            setViewMode('accounts');
            setSelectedDateKey(null);
            setBatchMode(false);
            setSelectedIds([]);
          }}
          className={`inline-flex items-center justify-center gap-1 py-1.5 text-[11.5px] font-semibold transition ${
            viewMode === 'accounts'
              ? 'ios-segmented-item-active'
              : 'text-[#6E6E73] dark:text-[#98989D]'
          }`}
        >
          <Wallet className="h-3.5 w-3.5" />
          帳戶
          {openAaCount > 0 && (
            <span className="h-1.5 w-1.5 rounded-full bg-[#FF9500] dark:bg-[#FF9F0A]" />
          )}
        </button>
        <button
          type="button"
          onClick={() => {
            setViewMode('heatmap');
            setBatchMode(false);
            setSelectedIds([]);
          }}
          className={`inline-flex items-center justify-center gap-1 py-1.5 text-[11.5px] font-semibold transition ${
            viewMode === 'heatmap'
              ? 'ios-segmented-item-active'
              : 'text-[#6E6E73] dark:text-[#98989D]'
          }`}
        >
          <CalendarDays className="h-3.5 w-3.5" />
          日曆
        </button>
        <button
          type="button"
          onClick={() => {
            setViewMode('gallery');
            setSelectedDateKey(null);
            setBatchMode(false);
            setSelectedIds([]);
          }}
          className={`inline-flex items-center justify-center gap-1 py-1.5 text-[11.5px] font-semibold transition ${
            viewMode === 'gallery'
              ? 'ios-segmented-item-active'
              : 'text-[#6E6E73] dark:text-[#98989D]'
          }`}
        >
          <ImageIcon className="h-3.5 w-3.5" />
          相簿
        </button>
      </div>

      {/* 統一帳本整理與對數單一入口（取代原本分散多處嘅橫額與按鈕） */}
      {(() => {
        if (viewMode === 'gallery') return null;
        const uncatCount = ledger.entries.filter(isEntryUncategorized).length;
        const dupAccGroups = findDuplicateAccountGroups([
          ...activePaymentAccounts,
          ...ledger.expenseAccounts,
        ]);
        const dupAccExtraCount = dupAccGroups.reduce((s, g) => s + (g.accounts.length - 1), 0);
        const canQuickReconcile =
          featureModules.billingReconcile && activePaymentAccounts.length > 0;
        const attentionParts: string[] = [];
        if (uncatCount > 0) attentionParts.push(`${uncatCount} 筆待分類`);
        if (duplicateGroups.length > 0) attentionParts.push(`${duplicateGroups.length} 組疑似重複`);
        if (dupAccExtraCount > 0) attentionParts.push(`${dupAccExtraCount} 個重複帳戶`);
        const attentionCount =
          (uncatCount > 0 ? 1 : 0) +
          (duplicateGroups.length > 0 ? 1 : 0) +
          (dupAccExtraCount > 0 ? 1 : 0);
        if (!canQuickReconcile && attentionCount === 0) return null;

        return (
          <section className="ios-card overflow-hidden">
            <button
              type="button"
              onClick={() => setCleanupDrawerOpen((v) => !v)}
              aria-expanded={cleanupDrawerOpen}
              className="flex w-full items-center justify-between gap-2.5 px-4 py-3 text-left transition active:opacity-80"
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <span
                  className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${
                    attentionCount > 0
                      ? 'bg-[#FF9500]/14 text-[#C93400] dark:bg-[#FF9F0A]/22 dark:text-[#FF9F0A]'
                      : 'bg-[#007AFF]/12 text-[#007AFF] dark:bg-[#0A84FF]/20 dark:text-[#64D2FF]'
                  }`}
                >
                  <SlidersHorizontal className="h-4 w-4" />
                </span>
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-[13px] font-bold text-[#1D1D1F] dark:text-white">
                      帳本整理與對數
                    </span>
                    {attentionCount > 0 && (
                      <span className="rounded-full bg-[#FF9500]/16 px-1.5 py-0.5 text-[10px] font-bold tabular-nums text-[#C93400] dark:bg-[#FF9F0A]/22 dark:text-[#FF9F0A]">
                        {attentionCount} 項待處理
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 truncate text-[11px] text-[#8E8E93]">
                    {attentionParts.length > 0
                      ? attentionParts.join(' · ')
                      : '快速對數 · 待分類整理 · 查重合併'}
                  </p>
                </div>
              </div>
              {cleanupDrawerOpen ? (
                <ChevronUp className="h-4 w-4 shrink-0 text-[#8E8E93]" />
              ) : (
                <ChevronDown className="h-4 w-4 shrink-0 text-[#8E8E93]" />
              )}
            </button>

            {cleanupDrawerOpen && (
              <div className="divide-y divide-black/[0.06] border-t border-black/[0.06] px-4 py-1 dark:divide-white/[0.08] dark:border-white/[0.08]">
                {canQuickReconcile && (
                  <button
                    type="button"
                    onClick={() => {
                      setCleanupDrawerOpen(false);
                      setBatchReconcileOpen(true);
                    }}
                    className="flex w-full items-center justify-between gap-2.5 py-2.5 text-left"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <Scale className="h-4 w-4 shrink-0 text-[#007AFF] dark:text-[#64D2FF]" />
                      <div className="min-w-0">
                        <p className="text-[12.5px] font-semibold text-[#1D1D1F] dark:text-white">
                          30 秒一頁快速對數
                        </p>
                        <p className="truncate text-[10.5px] text-[#8E8E93]">
                          核對全部 {activePaymentAccounts.length} 個銀行／錢包／信用卡結餘
                        </p>
                      </div>
                    </div>
                    <ChevronRight className="h-4 w-4 shrink-0 text-[#C7C7CC] dark:text-[#636366]" />
                  </button>
                )}

                {uncatCount > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setCleanupDrawerOpen(false);
                      setPuzzleModalOpen(true);
                    }}
                    className="flex w-full items-center justify-between gap-2.5 py-2.5 text-left"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <Puzzle className="h-4 w-4 shrink-0 text-[#5856D6] dark:text-[#A5A4FF]" />
                      <div className="min-w-0">
                        <p className="text-[12.5px] font-semibold text-[#1D1D1F] dark:text-white">
                          待分類拼圖拆解（{uncatCount} 筆）
                        </p>
                        <p className="truncate text-[10.5px] text-[#8E8E93]">
                          查閱同金額歷史線索，或丟入截圖拼圖合併
                        </p>
                      </div>
                    </div>
                    <ChevronRight className="h-4 w-4 shrink-0 text-[#C7C7CC] dark:text-[#636366]" />
                  </button>
                )}

                {duplicateGroups.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setCleanupDrawerOpen(false);
                      setDuplicateMergeOpen(true);
                    }}
                    className="flex w-full items-center justify-between gap-2.5 py-2.5 text-left"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <CopyCheck className="h-4 w-4 shrink-0 text-[#C93400] dark:text-[#FF9F0A]" />
                      <div className="min-w-0">
                        <p className="text-[12.5px] font-semibold text-[#1D1D1F] dark:text-white">
                          合併疑似重複付款（{duplicateGroups.length} 組）
                        </p>
                        <p className="truncate text-[10.5px] text-[#8E8E93]">
                          {duplicateGroups[0]!.merchantSummary} ·{' '}
                          {displayHkd(duplicateGroups[0]!.amountCents, hideAmounts)} ×{' '}
                          {duplicateGroups[0]!.entries.length}
                        </p>
                      </div>
                    </div>
                    <ChevronRight className="h-4 w-4 shrink-0 text-[#C7C7CC] dark:text-[#636366]" />
                  </button>
                )}

                {dupAccExtraCount > 0 && (
                  <button
                    type="button"
                    disabled={mergingDupAccounts}
                    onClick={async () => {
                      if (mergingDupAccounts) return;
                      setMergingDupAccounts(true);
                      try {
                        const res = await localDeduplicateAccounts();
                        onChanged('all');
                        showToast(
                          res.mergedAccountsCount > 0
                            ? `已無損合併 ${res.mergedAccountsCount} 個重複帳戶並重算餘額`
                            : '目前沒有需要合併的重複帳戶',
                        );
                      } finally {
                        setMergingDupAccounts(false);
                      }
                    }}
                    className="flex w-full items-center justify-between gap-2.5 py-2.5 text-left disabled:opacity-50"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <Wallet className="h-4 w-4 shrink-0 text-[#C93400] dark:text-[#FF9F0A]" />
                      <div className="min-w-0">
                        <p className="text-[12.5px] font-semibold text-[#1D1D1F] dark:text-white">
                          一鍵合併重複同名帳戶（{dupAccExtraCount} 個）
                        </p>
                        <p className="truncate text-[10.5px] text-[#8E8E93]">
                          {dupAccGroups.slice(0, 3).map((g) => g.name).join('、')}
                        </p>
                      </div>
                    </div>
                    <span className="shrink-0 rounded-full bg-[#FF9500]/14 px-2.5 py-1 text-[10.5px] font-bold text-[#C93400] dark:bg-[#FF9F0A]/22 dark:text-[#FF9F0A]">
                      {mergingDupAccounts ? '合併中...' : '合併'}
                    </span>
                  </button>
                )}
              </div>
            )}
          </section>
        );
      })()}

      {/* 流水頁頂部：精簡一行淨資產摘要（點擊直達「帳戶」分頁） */}
      {viewMode === 'list' && (
        <button
          type="button"
          onClick={() => {
            setViewMode('accounts');
            setSelectedDateKey(null);
            setBatchMode(false);
            setSelectedIds([]);
          }}
          className="ios-card flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition active:scale-[0.99]"
        >
          <div className="min-w-0">
            <p className="text-[11px] font-medium text-[#8E8E93]">
              {(ledger.nonLiquidAssetsCents ?? 0) > 0 ? '總資產淨值' : '淨流動資產'}
            </p>
            <p
              className={`mt-0.5 text-[20px] font-bold leading-tight tracking-[-0.02em] tabular-nums ${
                ledger.netWorthCents < 0
                  ? 'text-[#FF3B30] dark:text-[#FF453A]'
                  : 'text-[#1D1D1F] dark:text-white'
              }`}
            >
              {displayHkd(ledger.netWorthCents, hideAmounts)}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <div className="text-right text-[11px] tabular-nums">
              <p className="text-[#6E6E73] dark:text-[#98989D]">
                流動{' '}
                <strong className="font-semibold text-[#1D1D1F] dark:text-white">
                  {displayHkd(ledger.liquidAssetsCents, hideAmounts, {
                    showPrefix: false,
                    hideZeroCents: true,
                  })}
                </strong>
              </p>
              <p
                className={
                  ledger.creditDebtCents > 0
                    ? 'text-[#FF3B30] dark:text-[#FF453A]'
                    : 'text-[#8E8E93]'
                }
              >
                卡數{' '}
                <strong className="font-semibold">
                  {displayHkd(ledger.creditDebtCents, hideAmounts, {
                    showPrefix: false,
                    hideZeroCents: true,
                  })}
                </strong>
              </p>
            </div>
            <ChevronRight className="h-4 w-4 text-[#C7C7CC] dark:text-[#48484A]" />
          </div>
        </button>
      )}

      {/* 帳戶頁：完整 Apple Card 淨資產主卡 ＋ 帳戶清單 ＋ AA 追數 */}
      {viewMode === 'accounts' && (
        <>
          <section className="apple-card-hero p-5">
            <div>
              <p className="text-[13px] font-semibold text-[#6E6E73] dark:text-[#98989D]">
                {(ledger.nonLiquidAssetsCents ?? 0) > 0 ? '總資產淨值' : '淨流動資產'}
              </p>
              <p
                className={`mt-1 text-[30px] font-bold leading-tight tracking-[-0.03em] tabular-nums ${
                  ledger.netWorthCents < 0
                    ? 'text-[#FF3B30] dark:text-[#FF453A]'
                    : 'text-[#1D1D1F] dark:text-white'
                }`}
              >
                {displayHkd(ledger.netWorthCents, hideAmounts)}
              </p>
            </div>

            <div
              className={`mt-4 grid gap-3 border-t border-black/[0.06] pt-3.5 dark:border-white/[0.08] ${
                (ledger.nonLiquidAssetsCents ?? 0) > 0 ? 'grid-cols-3' : 'grid-cols-2'
              }`}
            >
              <div>
                <div className="flex items-center gap-1 text-[11px] font-medium text-[#8E8E93]">
                  <Wallet className="h-3 w-3 text-[#34C759] dark:text-[#30D158]" />
                  流動資產
                </div>
                <p
                  className={`mt-0.5 text-[14px] font-semibold tabular-nums ${
                    ledger.liquidAssetsCents < 0
                      ? 'text-[#FF3B30] dark:text-[#FF453A]'
                      : 'text-[#1D1D1F] dark:text-white'
                  }`}
                >
                  {displayHkd(ledger.liquidAssetsCents, hideAmounts, { hideZeroCents: (ledger.nonLiquidAssetsCents ?? 0) > 0 })}
                </p>
              </div>
              {(ledger.nonLiquidAssetsCents ?? 0) > 0 && (
                <div className="border-l border-black/[0.06] pl-2.5 dark:border-white/[0.08]">
                  <div className="flex items-center gap-1 text-[11px] font-medium text-[#8E8E93]">
                    <span className="h-2 w-2 rounded-full bg-[#5856D6] dark:bg-[#A5A4FF]" />
                    定期・投資
                  </div>
                  <p className="mt-0.5 text-[14px] font-semibold tabular-nums text-[#5856D6] dark:text-[#A5A4FF]">
                    {displayHkd(ledger.nonLiquidAssetsCents ?? 0, hideAmounts, { hideZeroCents: true })}
                  </p>
                </div>
              )}
              <div className="border-l border-black/[0.06] pl-2.5 dark:border-white/[0.08]">
                <div className="flex items-center gap-1 text-[11px] font-medium text-[#8E8E93]">
                  <CreditCard className="h-3 w-3 text-[#FF3B30] dark:text-[#FF453A]" />
                  未還卡數
                </div>
                <p
                  className={`mt-0.5 text-[14px] font-semibold tabular-nums ${
                    ledger.creditDebtCents > 0
                      ? 'text-[#FF3B30] dark:text-[#FF453A]'
                      : 'text-[#1D1D1F] dark:text-white'
                  }`}
                >
                  {displayHkd(ledger.creditDebtCents, hideAmounts, { hideZeroCents: (ledger.nonLiquidAssetsCents ?? 0) > 0 })}
                </p>
              </div>
            </div>

            <AssetAllocationBar
              assetAccounts={ledger.assetAccounts}
              creditDebtCents={ledger.creditDebtCents}
              hideAmounts={hideAmounts}
            />
          </section>

          <LedgerAccountsSection
            activePaymentAccounts={activePaymentAccounts}
            archivedAccounts={archivedAccounts}
            manageAccountsMode={manageAccountsMode}
            showArchivedAccounts={showArchivedAccounts}
            accountBusyId={accountBusyId}
            hideAmounts={hideAmounts}
            onToggleManageMode={() => setManageAccountsMode((v) => !v)}
            onToggleShowArchived={() => setShowArchivedAccounts((v) => !v)}
            onAddAccount={() => {
              setEditingAccount(null);
              setAccountModalOpen(true);
            }}
            onEditAccount={(acc) => {
              setEditingAccount(acc);
              setAccountModalOpen(true);
            }}
            onReconcile={onReconcile}
            onRepayCreditCard={onRepayCreditCard}
            onReorderAccount={(idx, dir) => void handleReorderAccount(idx, dir)}
            onArchiveAccount={(acc, archive) => void handleArchiveAccount(acc, archive)}
            onDeleteAccount={(acc) => void handleRequestDeleteAccount(acc)}
            onPortfolioChanged={(message) => {
              showToast(message ?? '已完成定期本息結算並轉回流動銀行');
              onChanged('transactions');
            }}
          />

          {featureModules.aaCouple &&
            (openAaCount > 0 || showAaHistory ? (
              <AaReceivablesSection
                receivables={summary?.aaReceivables ?? []}
                totalPendingCents={summary?.aaReceivablesSummary?.totalPendingCents ?? 0}
                paymentAccounts={activePaymentAccounts}
                hideAmounts={hideAmounts}
                showSettledToggle={true}
                onChanged={() => onChanged('transactions')}
              />
            ) : (
              <button
                type="button"
                onClick={() => setShowAaHistory(true)}
                className="ios-card flex w-full items-center justify-between px-4 py-3 text-left transition active:scale-[0.99]"
              >
                <div className="flex items-center gap-2.5">
                  <div className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-[#FF9500]/12 text-[#FF9500] dark:bg-[#FF9F0A]/20 dark:text-[#FF9F0A]">
                    <Users className="h-4 w-4" />
                  </div>
                  <div>
                    <p className="text-[14px] font-semibold text-[#1D1D1F] dark:text-white">
                      AA 待收款清單
                    </p>
                    <p className="text-[11px] text-[#8E8E93]">目前沒有未結清項目 · 點擊查閱紀錄</p>
                  </div>
                </div>
                <ChevronRight className="h-4 w-4 text-[#C7C7CC] dark:text-[#48484A]" />
              </button>
            ))}
        </>
      )}

      {viewMode === 'heatmap' && (
        <LedgerHeatmap
          summary={summary}
          entries={ledger.entries}
          selectedDateKey={selectedDateKey}
          hideAmounts={hideAmounts}
          onSelectDateKey={setSelectedDateKey}
        />
      )}

      {error && (
        <div className="rounded-xl bg-[#FF3B30]/12 px-3.5 py-2.5 text-xs font-medium text-[#FF3B30] dark:bg-[#FF453A]/18 dark:text-[#FF453A]">
          {error}
        </div>
      )}

      {viewMode === 'list' && (
        <LedgerFilterBar
          searchInput={searchInput}
          onSearchInputChange={setSearchInput}
          onSearchSubmit={() => {
            setDebouncedQ(searchInput.trim());
            setPageOffset(0);
          }}
          onClearSearch={() => {
            setSearchInput('');
            setDebouncedQ('');
            setPageOffset(0);
          }}
          filterOpen={filterOpen}
          onToggleFilterOpen={() => setFilterOpen((v) => !v)}
          activeFilterCount={activeFilterCount}
          isFilterActive={isFilterActive}
          txKindFilter={txKindFilter}
          onTxKindFilterChange={(v) => {
            setTxKindFilter(v);
            setPageOffset(0);
          }}
          accountFilter={accountFilter}
          onAccountFilterChange={(v) => {
            setAccountFilter(v);
            setPageOffset(0);
          }}
          categoryFilter={categoryFilter}
          onCategoryFilterChange={(v) => {
            setCategoryFilter(v);
            setPageOffset(0);
          }}
          budgetFilter={budgetFilter}
          onBudgetFilterChange={(v) => {
            setBudgetFilter(v);
            setPageOffset(0);
          }}
          splitFilter={splitFilter}
          onSplitFilterChange={(v) => {
            setSplitFilter(v);
            setPageOffset(0);
          }}
          dateFrom={dateFrom}
          onDateFromChange={(v) => {
            setDateFrom(v);
            setPageOffset(0);
          }}
          dateTo={dateTo}
          onDateToChange={(v) => {
            setDateTo(v);
            setPageOffset(0);
          }}
          tagFilter={tagFilter}
          onTagFilterChange={(v) => {
            setTagFilter(v);
            setPageOffset(0);
          }}
          minAmountText={minAmountText}
          onMinAmountTextChange={setMinAmountText}
          maxAmountText={maxAmountText}
          onMaxAmountTextChange={setMaxAmountText}
          hasReceiptFilter={hasReceiptFilter}
          onHasReceiptFilterChange={(v) => {
            setHasReceiptFilter(v);
            setPageOffset(0);
          }}
          foreignOnly={foreignOnly}
          onForeignOnlyChange={(v) => {
            setForeignOnly(v);
            setPageOffset(0);
          }}
          matchedCount={displayedTotalCount}
          filteredSummary={filteredResult?.filteredSummary ?? null}
          hideAmounts={hideAmounts}
          availableTags={ledger.availableTags ?? []}
          amountRangeError={parsedAmountRange.rangeError}
          onResetAllFilters={resetAllFilters}
          activePaymentAccounts={activePaymentAccounts}
          archivedAccounts={archivedAccounts}
          expenseAccounts={ledger.expenseAccounts}
        />
      )}

      {viewMode === 'list' &&
        (() => {
          const insight = computeMerchantInsight(displayedEntries, debouncedQ);
          if (!insight) return null;
          return (
            <section className="ios-card grid grid-cols-3 gap-2 p-3 text-center">
              <div className="rounded-xl bg-[#F2F2F7]/85 px-2 py-1.5 dark:bg-[#2C2C2E]">
                <p className="truncate text-[10px] text-[#8E8E93]">「{insight.query}」次數</p>
                <p className="mt-0.5 text-[13px] font-bold tabular-nums text-[#1D1D1F] dark:text-white">
                  {insight.visitCount} 次
                </p>
              </div>
              <div className="rounded-xl bg-[#F2F2F7]/85 px-2 py-1.5 dark:bg-[#2C2C2E]">
                <p className="text-[10px] text-[#8E8E93]">平均每次</p>
                <p className="mt-0.5 text-[13px] font-bold tabular-nums text-[#007AFF] dark:text-[#64D2FF]">
                  {displayHkd(insight.avgTicketCents, hideAmounts, { hideZeroCents: true })}
                </p>
              </div>
              <div className="rounded-xl bg-[#F2F2F7]/85 px-2 py-1.5 dark:bg-[#2C2C2E]">
                <p className="text-[10px] text-[#8E8E93]">近 30 日 ({insight.last30DaysCount}次)</p>
                <p className="mt-0.5 text-[13px] font-bold tabular-nums text-[#FF9500] dark:text-[#FF9F0A]">
                  {displayHkd(insight.last30DaysSpentCents, hideAmounts, { hideZeroCents: true })}
                </p>
              </div>
            </section>
          );
        })()}

      {viewMode === 'gallery' && (
        <ReceiptGalleryView hideAmounts={hideAmounts} onEditEntry={onEditEntry} />
      )}

      {(viewMode === 'list' || viewMode === 'heatmap') && (
        <LedgerEntryList
          viewMode={viewMode}
          selectedDateKey={selectedDateKey}
          displayedEntries={displayedEntries}
          displayedTotalCount={displayedTotalCount}
          expenseAccounts={ledger.expenseAccounts}
          loadingFilter={loadingFilter}
          isFilterActive={isFilterActive}
          hideAmounts={hideAmounts}
          pageOffset={pageOffset}
          pageSize={PAGE_SIZE}
          onChangePageOffset={setPageOffset}
          onOpenCsvImport={onOpenCsvImport}
          batchMode={batchMode}
          onToggleBatchMode={() => {
            setBatchMode((v) => !v);
            setSelectedIds([]);
            setBatchDialog(null);
          }}
          selectedIds={selectedIds}
          onToggleSelectEntry={toggleSelectEntry}
          onSelectAllDisplayed={handleSelectAllDisplayed}
          onClearSelection={() => setSelectedIds([])}
          batchConstraints={batchConstraints}
          onOpenBatchDialog={openBatchDialog}
          expandedId={expandedId}
          onToggleExpandedId={(id) => setExpandedId((prev) => (prev === id ? null : id))}
          deletingId={deletingId}
          onEditEntry={onEditEntry}
          onDuplicateEntry={onDuplicateEntry}
          onDeleteEntry={(entry) => setPendingDeleteEntry(entry)}
        />
      )}

      <DuplicateMergeModal
        open={duplicateMergeOpen}
        groups={duplicateGroups}
        onClose={() => setDuplicateMergeOpen(false)}
        onMerged={(removedCount) => {
          onChanged('transactions');
          showToast(`已合併重複付款，移走 ${removedCount} 筆（可於最近刪除還原）`);
        }}
        onDismissed={(count) => {
          setDupDismissNonce((n) => n + 1);
          showToast(`已將 ${count} 組標記為「並非重複」，全部記錄已保留`);
        }}
      />

      <LedgerDialogs
        accountModalOpen={accountModalOpen}
        editingAccount={editingAccount}
        onCloseAccountModal={() => setAccountModalOpen(false)}
        onAccountSaved={() => {
          onChanged('accounts');
          showToast(editingAccount ? '已更新帳戶設定' : '已建立新帳戶');
        }}
        batchDialog={batchDialog}
        selectedCount={selectedIds.length}
        batchCategoryId={batchCategoryId}
        onChangeBatchCategoryId={setBatchCategoryId}
        batchExcludeBudget={batchExcludeBudget}
        onChangeBatchExcludeBudget={setBatchExcludeBudget}
        batchAccountId={batchAccountId}
        onChangeBatchAccountId={setBatchAccountId}
        batchAccountCandidates={batchAccountCandidates}
        requiresAssetForAccountChange={batchConstraints.requiresAssetForAccountChange}
        expenseAccounts={ledger.expenseAccounts}
        batchSubmitting={batchSubmitting}
        onCloseBatchDialog={() => setBatchDialog(null)}
        onExecuteBatchAction={() => void executeBatchAction()}
        pendingDeleteEntry={pendingDeleteEntry}
        deletingId={deletingId}
        onCloseDeleteDialog={() => setPendingDeleteEntry(null)}
        onConfirmDeleteEntry={() => void confirmDeleteEntry()}
        pendingArchiveAccount={pendingArchiveAccount}
        accountBusyId={accountBusyId}
        onCloseArchiveDialog={() => setPendingArchiveAccount(null)}
        onConfirmArchiveAccount={() => void confirmArchiveAccount()}
        pendingDeleteAccount={pendingDeleteAccount}
        deleteAccountMode={deleteAccountMode}
        onChangeDeleteAccountMode={setDeleteAccountMode}
        deleteAccountTargetId={deleteAccountTargetId}
        onChangeDeleteAccountTargetId={setDeleteAccountTargetId}
        deleteAccountReassignCandidates={
          pendingDeleteAccount
            ? [...activePaymentAccounts, ...archivedAccounts].filter(
                (a) =>
                  a.kind === pendingDeleteAccount.account.kind &&
                  a.id !== pendingDeleteAccount.account.id,
              )
            : []
        }
        onCloseDeleteAccountDialog={() => setPendingDeleteAccount(null)}
        onConfirmDeleteAccount={() => void confirmDeleteAccount()}
      />

      <Suspense fallback={null}>
        {batchReconcileOpen && (
          <BatchReconcileModal
            open={batchReconcileOpen}
            accounts={activePaymentAccounts}
            onClose={() => setBatchReconcileOpen(false)}
            onSuccess={(count) => {
              onChanged('transactions');
              showToast(`已完成 ${count} 個戶口快速對數校準`);
            }}
          />
        )}
        {puzzleModalOpen && (
          <UncategorizedPuzzleModal
            open={puzzleModalOpen}
            onClose={() => setPuzzleModalOpen(false)}
            onResolved={(count) => {
              onChanged('transactions');
              showToast(`已成功拆解 ${count} 筆待分類紀錄（現時戶口餘額保持不變）`);
            }}
          />
        )}
      </Suspense>
    </div>
  );
}
