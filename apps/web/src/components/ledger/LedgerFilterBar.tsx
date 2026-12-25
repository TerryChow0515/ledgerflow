import { Filter, RotateCcw, Search, X } from 'lucide-react';
import { getHkDateParts, type AccountDto, type TransactionKind } from '@ledgerflow/shared';
import { displayHkd } from '../../lib/privacy';

interface LedgerFilterBarProps {
  searchInput: string;
  onSearchInputChange: (value: string) => void;
  onSearchSubmit: () => void;
  onClearSearch: () => void;
  filterOpen: boolean;
  onToggleFilterOpen: () => void;
  activeFilterCount: number;
  isFilterActive: boolean;
  txKindFilter: '' | TransactionKind;
  onTxKindFilterChange: (value: '' | TransactionKind) => void;
  accountFilter: string;
  onAccountFilterChange: (value: string) => void;
  categoryFilter: string;
  onCategoryFilterChange: (value: string) => void;
  budgetFilter: 'all' | 'included' | 'excluded';
  onBudgetFilterChange: (value: 'all' | 'included' | 'excluded') => void;
  splitFilter: 'all' | 'split' | 'single';
  onSplitFilterChange: (value: 'all' | 'split' | 'single') => void;
  dateFrom: string;
  onDateFromChange: (value: string) => void;
  dateTo: string;
  onDateToChange: (value: string) => void;
  tagFilter: string;
  onTagFilterChange: (value: string) => void;
  minAmountText: string;
  onMinAmountTextChange: (value: string) => void;
  maxAmountText: string;
  onMaxAmountTextChange: (value: string) => void;
  hasReceiptFilter: 'all' | 'yes' | 'no';
  onHasReceiptFilterChange: (value: 'all' | 'yes' | 'no') => void;
  foreignOnly: boolean;
  onForeignOnlyChange: (value: boolean) => void;
  matchedCount?: number;
  filteredSummary?: {
    expenseCents: number;
    incomeCents: number;
    refundCents: number;
    netCents: number;
  } | null;
  hideAmounts?: boolean;
  availableTags: string[];
  amountRangeError?: string | null;
  onResetAllFilters: () => void;
  activePaymentAccounts: AccountDto[];
  archivedAccounts: AccountDto[];
  expenseAccounts: AccountDto[];
}

export function LedgerFilterBar({
  searchInput,
  onSearchInputChange,
  onSearchSubmit,
  onClearSearch,
  filterOpen,
  onToggleFilterOpen,
  activeFilterCount,
  isFilterActive,
  txKindFilter,
  onTxKindFilterChange,
  accountFilter,
  onAccountFilterChange,
  categoryFilter,
  onCategoryFilterChange,
  budgetFilter,
  onBudgetFilterChange,
  splitFilter,
  onSplitFilterChange,
  dateFrom,
  onDateFromChange,
  dateTo,
  onDateToChange,
  tagFilter,
  onTagFilterChange,
  minAmountText,
  onMinAmountTextChange,
  maxAmountText,
  onMaxAmountTextChange,
  hasReceiptFilter,
  onHasReceiptFilterChange,
  foreignOnly,
  onForeignOnlyChange,
  matchedCount,
  filteredSummary,
  hideAmounts = false,
  availableTags,
  amountRangeError,
  onResetAllFilters,
  activePaymentAccounts,
  archivedAccounts,
  expenseAccounts,
}: LedgerFilterBarProps) {
  const hkNow = getHkDateParts();
  const thisMonthStart = `${hkNow.year}-${String(hkNow.month).padStart(2, '0')}-01`;
  const lastDay = new Date(Date.UTC(hkNow.year, hkNow.month, 0)).getUTCDate();
  const thisMonthEnd = `${hkNow.year}-${String(hkNow.month).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
  const isThisMonthActive = dateFrom === thisMonthStart && dateTo === thisMonthEnd;
  const isLargeActive = minAmountText.trim() === '500' && maxAmountText.trim() === '';

  return (
    <section className="ios-card lf-card-rise space-y-2.5 p-3.5">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onSearchSubmit();
        }}
        className="flex items-center gap-2"
      >
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#8E8E93]" />
          <input
            type="search"
            value={searchInput}
            onChange={(e) => onSearchInputChange(e.target.value)}
            placeholder={
              hideAmounts
                ? '搜尋商戶、#標籤、外幣或分類（隱藏金額時已停用金額搜尋）...'
                : '搜尋商戶、金額 (如 68)、#標籤、外幣或分類...'
            }
            className="w-full rounded-xl border border-black/[0.08] bg-[#F2F2F7] py-2 pl-8 pr-8 text-xs text-[#1D1D1F] outline-none focus:border-[#007AFF] focus:bg-white dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white dark:focus:border-[#0A84FF] dark:focus:bg-[#1C1C1E]"
          />
          {searchInput && (
            <button
              type="button"
              onClick={onClearSearch}
              aria-label="清除搜尋"
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#8E8E93] hover:text-[#1D1D1F] dark:hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        <button
          type="button"
          onClick={onToggleFilterOpen}
          className={`inline-flex shrink-0 items-center gap-1 rounded-xl border px-3 py-2 text-xs font-semibold transition ${
            filterOpen || activeFilterCount > 0
              ? 'border-[#007AFF] bg-[#007AFF]/10 text-[#007AFF] dark:border-[#0A84FF] dark:bg-[#0A84FF]/18 dark:text-[#0A84FF]'
              : 'border-black/[0.08] bg-white text-[#6E6E73] hover:bg-[#F2F2F7] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-[#98989D]'
          }`}
        >
          <Filter className="h-3.5 w-3.5" />
          篩選
          {activeFilterCount > 0 && (
            <span className="rounded-full bg-[#007AFF] px-1.5 py-0.2 text-[10px] text-white dark:bg-[#0A84FF]">
              {activeFilterCount}
            </span>
          )}
        </button>
      </form>

      {/* v3.7: 一鍵深度篩選快捷膠囊（v7.1 彈簧觸感切換） */}
      <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto pb-0.5">
        <button
          type="button"
          onClick={() => {
            if (isThisMonthActive) {
              onDateFromChange('');
              onDateToChange('');
            } else {
              onDateFromChange(thisMonthStart);
              onDateToChange(thisMonthEnd);
            }
          }}
          className={`shrink-0 rounded-full px-2.5 py-1 text-[11px] font-semibold transition duration-150 active:scale-92 ${
            isThisMonthActive
              ? 'lf-accent-bg lf-accent-pill-shadow'
              : 'bg-[#767680]/12 text-[#6E6E73] dark:bg-[#2C2C2E] dark:text-[#AEAEB2]'
          }`}
        >
          本月
        </button>
        {!hideAmounts && (
        <button
          type="button"
          onClick={() => {
            if (isLargeActive) {
              onMinAmountTextChange('');
            } else {
              onMinAmountTextChange('500');
              onMaxAmountTextChange('');
            }
          }}
          className={`shrink-0 rounded-full px-2.5 py-1 text-[11px] font-semibold transition duration-150 active:scale-92 ${
            isLargeActive
              ? 'lf-accent-bg lf-accent-pill-shadow'
              : 'bg-[#767680]/12 text-[#6E6E73] dark:bg-[#2C2C2E] dark:text-[#AEAEB2]'
          }`}
        >
          大額 ≥$500
        </button>
        )}
        <button
          type="button"
          onClick={() => onForeignOnlyChange(!foreignOnly)}
          className={`shrink-0 rounded-full px-2.5 py-1 text-[11px] font-semibold transition duration-150 active:scale-92 ${
            foreignOnly
              ? 'lf-accent-bg lf-accent-pill-shadow'
              : 'bg-[#767680]/12 text-[#6E6E73] dark:bg-[#2C2C2E] dark:text-[#AEAEB2]'
          }`}
        >
          外幣消費
        </button>
        <button
          type="button"
          onClick={() =>
            onHasReceiptFilterChange(hasReceiptFilter === 'yes' ? 'all' : 'yes')
          }
          className={`shrink-0 rounded-full px-2.5 py-1 text-[11px] font-semibold transition duration-150 active:scale-92 ${
            hasReceiptFilter === 'yes'
              ? 'lf-accent-bg lf-accent-pill-shadow'
              : 'bg-[#767680]/12 text-[#6E6E73] dark:bg-[#2C2C2E] dark:text-[#AEAEB2]'
          }`}
        >
          附收據
        </button>
        <button
          type="button"
          onClick={() => onSplitFilterChange(splitFilter === 'split' ? 'all' : 'split')}
          className={`shrink-0 rounded-full px-2.5 py-1 text-[11px] font-semibold transition duration-150 active:scale-92 ${
            splitFilter === 'split'
              ? 'lf-accent-bg lf-accent-pill-shadow'
              : 'bg-[#767680]/12 text-[#6E6E73] dark:bg-[#2C2C2E] dark:text-[#AEAEB2]'
          }`}
        >
          已拆帳
        </button>
        {isFilterActive && (
          <button
            type="button"
            onClick={onResetAllFilters}
            className="shrink-0 inline-flex items-center gap-0.5 rounded-full bg-[#FF3B30]/12 px-2.5 py-1 text-[11px] font-semibold text-[#D70015] transition duration-150 active:scale-92 dark:bg-[#FF453A]/18 dark:text-[#FF453A]"
          >
            <RotateCcw className="h-2.5 w-2.5" />
            重設
          </button>
        )}
      </div>

      {/* v3.7: 即時搜尋／篩選結果彙總條 */}
      {isFilterActive && filteredSummary && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[#007AFF]/8 px-3 py-2 text-[11px] tabular-nums dark:bg-[#0A84FF]/14">
          <span className="font-semibold text-[#007AFF] dark:text-[#64D2FF]">
            找到 {matchedCount ?? 0} 筆符合條件
          </span>
          <div className="flex items-center gap-2.5 font-semibold">
            {filteredSummary.expenseCents > 0 && (
              <span className="text-[#1D1D1F] dark:text-white">
                支出 -{displayHkd(filteredSummary.expenseCents, hideAmounts, { showPrefix: false, hideZeroCents: true })}
              </span>
            )}
            {filteredSummary.incomeCents > 0 && (
              <span className="text-[#248A3D] dark:text-[#30D158]">
                收入 +{displayHkd(filteredSummary.incomeCents, hideAmounts, { showPrefix: false, hideZeroCents: true })}
              </span>
            )}
            <span
              className={
                filteredSummary.netCents >= 0
                  ? 'text-[#248A3D] dark:text-[#30D158]'
                  : 'text-[#D70015] dark:text-[#FF453A]'
              }
            >
              淨額 {filteredSummary.netCents >= 0 ? '+' : ''}
              {displayHkd(filteredSummary.netCents, hideAmounts, { showPrefix: false, hideZeroCents: true })}
            </span>
          </div>
        </div>
      )}

      {filterOpen && (
        <div className="space-y-2.5 border-t border-black/[0.06] pt-2.5 dark:border-white/[0.08]">
          <div className="grid grid-cols-2 gap-2">
            <select
              aria-label="篩選交易類型"
              value={txKindFilter}
              onChange={(e) => onTxKindFilterChange(e.target.value as '' | TransactionKind)}
              className="rounded-xl border border-black/[0.08] bg-[#F2F2F7] px-2.5 py-1.5 text-xs text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white dark:focus:border-[#0A84FF]"
            >
              <option value="">全部交易類型</option>
              <option value="expense">支出</option>
              <option value="income">收入</option>
              <option value="transfer">轉帳</option>
              <option value="refund">AA 抵銷</option>
              <option value="adjustment">餘額校準</option>
            </select>

            <select
              aria-label="篩選帳戶"
              value={accountFilter}
              onChange={(e) => onAccountFilterChange(e.target.value)}
              className="rounded-xl border border-black/[0.08] bg-[#F2F2F7] px-2.5 py-1.5 text-xs text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white dark:focus:border-[#0A84FF]"
            >
              <option value="">全部付款帳戶</option>
              {activePaymentAccounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.icon ? `${a.icon} ` : ''}
                  {a.name}
                </option>
              ))}
              {archivedAccounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.icon ? `${a.icon} ` : ''}
                  {a.name}（已封存）
                </option>
              ))}
            </select>

            <select
              aria-label="篩選分類"
              value={categoryFilter}
              onChange={(e) => onCategoryFilterChange(e.target.value)}
              className="rounded-xl border border-black/[0.08] bg-[#F2F2F7] px-2.5 py-1.5 text-xs text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white dark:focus:border-[#0A84FF]"
            >
              <option value="">全部分類</option>
              {expenseAccounts.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.icon ? `${c.icon} ` : ''}
                  {c.name}
                </option>
              ))}
            </select>

            <select
              aria-label="篩選計入收支狀態"
              value={budgetFilter}
              onChange={(e) =>
                onBudgetFilterChange(e.target.value as 'all' | 'included' | 'excluded')
              }
              className="rounded-xl border border-black/[0.08] bg-[#F2F2F7] px-2.5 py-1.5 text-xs text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white dark:focus:border-[#0A84FF]"
            >
              <option value="all">全部收支狀態</option>
              <option value="included">僅計入收支</option>
              <option value="excluded">僅不計收支</option>
            </select>

            <select
              aria-label="篩選拆帳狀態"
              value={splitFilter}
              onChange={(e) => onSplitFilterChange(e.target.value as 'all' | 'split' | 'single')}
              className="rounded-xl border border-black/[0.08] bg-[#F2F2F7] px-2.5 py-1.5 text-xs text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white dark:focus:border-[#0A84FF]"
            >
              <option value="all">全部拆帳／單一分類</option>
              <option value="split">僅已拆帳交易</option>
              <option value="single">僅未拆帳交易</option>
            </select>

            <select
              aria-label="篩選收據狀態"
              value={hasReceiptFilter}
              onChange={(e) =>
                onHasReceiptFilterChange(e.target.value as 'all' | 'yes' | 'no')
              }
              className="rounded-xl border border-black/[0.08] bg-[#F2F2F7] px-2.5 py-1.5 text-xs text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white dark:focus:border-[#0A84FF]"
            >
              <option value="all">全部收據狀態</option>
              <option value="yes">僅附有收據</option>
              <option value="no">僅無收據</option>
            </select>

            <select
              aria-label="篩選標籤"
              value={tagFilter}
              onChange={(e) => onTagFilterChange(e.target.value)}
              className="col-span-2 rounded-xl border border-black/[0.08] bg-[#F2F2F7] px-2.5 py-1.5 text-xs text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white dark:focus:border-[#0A84FF]"
            >
              <option value="">全部 #標籤</option>
              {availableTags.map((tag) => (
                <option key={tag} value={tag}>
                  #{tag}
                </option>
              ))}
            </select>
          </div>

          {availableTags.length > 0 && (
            <div className="flex gap-1.5 overflow-x-auto pb-0.5 no-scrollbar">
              {availableTags.slice(0, 12).map((tag) => {
                const active = tagFilter.toLowerCase() === tag.toLowerCase();
                return (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => onTagFilterChange(active ? '' : tag)}
                    className={`shrink-0 rounded-full px-2.5 py-1 text-[11px] font-semibold transition ${
                      active
                        ? 'bg-[#007AFF] text-white dark:bg-[#0A84FF]'
                        : 'bg-[#767680]/12 text-[#6E6E73] hover:bg-[#767680]/20 dark:bg-[#2C2C2E] dark:text-[#AEAEB2]'
                    }`}
                  >
                    #{tag}
                  </button>
                );
              })}
            </div>
          )}

          {!hideAmounts && (
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="mb-0.5 block text-[10px] text-[#8E8E93]">最低金額 (HK$)</label>
              <input
                type="text"
                inputMode="decimal"
                aria-label="最低金額"
                value={minAmountText}
                onChange={(e) => onMinAmountTextChange(e.target.value)}
                placeholder="例如：100"
                className="w-full rounded-xl border border-black/[0.08] bg-[#F2F2F7] px-2.5 py-1.5 text-xs tabular-nums text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white dark:focus:border-[#0A84FF]"
              />
            </div>
            <div>
              <label className="mb-0.5 block text-[10px] text-[#8E8E93]">最高金額 (HK$)</label>
              <input
                type="text"
                inputMode="decimal"
                aria-label="最高金額"
                value={maxAmountText}
                onChange={(e) => onMaxAmountTextChange(e.target.value)}
                placeholder="例如：5000"
                className="w-full rounded-xl border border-black/[0.08] bg-[#F2F2F7] px-2.5 py-1.5 text-xs tabular-nums text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white dark:focus:border-[#0A84FF]"
              />
            </div>
          </div>
          )}

          {amountRangeError && (
            <p className="text-[11px] font-medium text-[#FF3B30] dark:text-[#FF453A]">
              {amountRangeError}
            </p>
          )}

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="mb-0.5 block text-[10px] text-[#8E8E93]">開始日期 (HK)</label>
              <input
                type="date"
                value={dateFrom}
                onChange={(e) => onDateFromChange(e.target.value)}
                className="w-full rounded-xl border border-black/[0.08] bg-[#F2F2F7] px-2.5 py-1.5 text-xs text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white dark:focus:border-[#0A84FF]"
              />
            </div>
            <div>
              <label className="mb-0.5 block text-[10px] text-[#8E8E93]">結束日期 (HK)</label>
              <input
                type="date"
                value={dateTo}
                onChange={(e) => onDateToChange(e.target.value)}
                className="w-full rounded-xl border border-black/[0.08] bg-[#F2F2F7] px-2.5 py-1.5 text-xs text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white dark:focus:border-[#0A84FF]"
              />
            </div>
          </div>

          {isFilterActive && (
            <div className="flex justify-end">
              <button
                type="button"
                onClick={onResetAllFilters}
                className="inline-flex items-center gap-1 rounded-lg bg-[#767680]/12 px-2.5 py-1 text-[11px] font-semibold text-[#1D1D1F] transition hover:bg-[#767680]/20 dark:bg-[#2C2C2E] dark:text-white"
              >
                <RotateCcw className="h-3 w-3" />
                重設全部篩選
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
