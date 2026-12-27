import { AlertCircle, CheckCircle2, Plus, Scissors, Trash2, Wand2 } from 'lucide-react';
import type { AccountDto } from '@ledgerflow/shared';
import { displayHkd, usePrivacyMode } from '../../lib/privacy';
import { PrivacyAmountInput } from '../PrivacyAmountInput';

export interface SplitRowDraft {
  key: string;
  expenseAccountId: string;
  amountText: string;
  note: string;
}

interface EntrySplitEditorProps {
  isSplitMode: boolean;
  onToggleSplitMode: (enable: boolean) => void;
  expenseAccountId: string;
  onChangeExpenseAccountId: (id: string) => void;
  expenseCategoryOptions: Array<{ account: AccountDto; disabled: boolean }>;
  splitRows: SplitRowDraft[];
  onUpdateSplitRow: (key: string, patch: Partial<Omit<SplitRowDraft, 'key'>>) => void;
  onAutoFillRow: (key: string) => void;
  onRemoveSplitRow: (key: string) => void;
  onAddSplitRow: () => void;
  totalCentsParsed: number | null;
  splitStats: {
    allValid: boolean;
    sumCents: number;
    remainingCents: number;
  };
}

export function EntrySplitEditor({
  isSplitMode,
  onToggleSplitMode,
  expenseAccountId,
  onChangeExpenseAccountId,
  expenseCategoryOptions,
  splitRows,
  onUpdateSplitRow,
  onAutoFillRow,
  onRemoveSplitRow,
  onAddSplitRow,
  totalCentsParsed,
  splitStats,
}: EntrySplitEditorProps) {
  const [hideAmounts] = usePrivacyMode();
  return (
    <div className="space-y-2.5 rounded-2xl border border-black/[0.08] bg-white p-3 dark:border-white/[0.1] dark:bg-[#2C2C2E]">
      <div className="flex items-center justify-between">
        <span className="flex items-center gap-1.5 text-xs font-semibold text-[#1D1D1F] dark:text-white">
          <Scissors className="h-3.5 w-3.5 text-[#007AFF] dark:text-[#0A84FF]" />
          分類歸屬
        </span>
        <div className="ios-segmented inline-flex text-[11px] font-semibold">
          <button
            type="button"
            onClick={() => onToggleSplitMode(false)}
            className={`rounded-lg px-2.5 py-1 transition ${
              !isSplitMode
                ? 'ios-segmented-item-active text-[#007AFF] dark:text-[#0A84FF]'
                : 'text-[#6E6E73] dark:text-[#98989D]'
            }`}
          >
            單一分類
          </button>
          <button
            type="button"
            onClick={() => onToggleSplitMode(true)}
            className={`rounded-lg px-2.5 py-1 transition ${
              isSplitMode
                ? 'ios-segmented-item-active text-[#007AFF] dark:text-[#0A84FF]'
                : 'text-[#6E6E73] dark:text-[#98989D]'
            }`}
          >
            多分類拆帳
          </button>
        </div>
      </div>

      {!isSplitMode ? (
        <select
          value={expenseAccountId}
          onChange={(e) => onChangeExpenseAccountId(e.target.value)}
          className="w-full rounded-xl border border-black/[0.08] bg-[#F2F2F7] px-3 py-2 text-sm text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#1C1C1E] dark:text-white dark:focus:border-[#0A84FF]"
        >
          {expenseCategoryOptions.map(({ account, disabled }) => (
            <option key={account.id} value={account.id}>
              {account.icon ? `${account.icon} ` : ''}
              {account.name}
              {disabled ? '（已停用）' : ''}
            </option>
          ))}
        </select>
      ) : (
        <div className="space-y-2.5">
          {splitRows.map((row, index) => (
            <div
              key={row.key}
              className="space-y-1.5 rounded-xl border border-black/[0.08] bg-[#F2F2F7] p-2.5 dark:border-white/[0.1] dark:bg-[#1C1C1E]"
            >
              <div className="flex items-center gap-1.5">
                <span className="w-4 text-center text-[10px] font-bold text-[#8E8E93]">
                  {index + 1}
                </span>
                <select
                  aria-label={`拆帳第 ${index + 1} 項分類`}
                  value={row.expenseAccountId}
                  onChange={(e) =>
                    onUpdateSplitRow(row.key, { expenseAccountId: e.target.value })
                  }
                  className="min-w-0 flex-1 rounded-lg border border-black/[0.08] bg-white px-2 py-1.5 text-xs text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white dark:focus:border-[#0A84FF]"
                >
                  {expenseCategoryOptions.map(({ account, disabled }) => (
                    <option key={account.id} value={account.id}>
                      {account.icon ? `${account.icon} ` : ''}
                      {account.name}
                      {disabled ? '（已停用）' : ''}
                    </option>
                  ))}
                </select>

                <PrivacyAmountInput
                  hideAmounts={hideAmounts}
                  type="text"
                  inputMode="decimal"
                  aria-label={`拆帳第 ${index + 1} 項金額`}
                  placeholder="0.00"
                  value={row.amountText}
                  onChange={(e) => onUpdateSplitRow(row.key, { amountText: e.target.value })}
                  className="w-24 rounded-lg border border-black/[0.08] bg-white px-2 py-1.5 text-right text-xs font-bold tabular-nums text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white dark:focus:border-[#0A84FF]"
                />

                <button
                  type="button"
                  onClick={() => onAutoFillRow(row.key)}
                  title="自動補齊餘額至此項"
                  className="inline-flex shrink-0 items-center gap-0.5 rounded-lg bg-[#007AFF]/12 px-2 py-1.5 text-[10px] font-semibold text-[#007AFF] transition active:opacity-75 dark:bg-[#0A84FF]/20 dark:text-[#0A84FF]"
                >
                  <Wand2 className="h-3 w-3" />
                  自動補齊餘額
                </button>

                <button
                  type="button"
                  disabled={splitRows.length <= 2}
                  onClick={() => onRemoveSplitRow(row.key)}
                  aria-label={`刪除第 ${index + 1} 項拆帳`}
                  className="rounded-lg p-1.5 text-[#8E8E93] transition hover:bg-[#FF3B30]/12 hover:text-[#FF3B30] disabled:opacity-30 dark:hover:bg-[#FF453A]/18 dark:hover:text-[#FF453A]"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>

              <input
                type="text"
                maxLength={120}
                placeholder="子項目備註（選填，例：日用品 / 餐費）"
                value={row.note}
                onChange={(e) => onUpdateSplitRow(row.key, { note: e.target.value })}
                className="w-full rounded-lg border border-black/[0.06] bg-white px-2.5 py-1 text-[11px] text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.08] dark:bg-[#2C2C2E] dark:text-white dark:focus:border-[#0A84FF]"
              />
            </div>
          ))}

          <div className="flex items-center justify-between gap-2 pt-0.5">
            <button
              type="button"
              onClick={onAddSplitRow}
              disabled={splitRows.length >= 20}
              className="inline-flex items-center gap-1 rounded-lg bg-[#767680]/12 px-2.5 py-1.5 text-[11px] font-semibold text-[#1D1D1F] transition active:opacity-75 disabled:opacity-40 dark:bg-[#767680]/28 dark:text-white"
            >
              <Plus className="h-3 w-3" />
              新增拆帳項目
            </button>

            {totalCentsParsed !== null && (
              <div
                className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-semibold tabular-nums ${
                  splitStats.allValid && splitStats.remainingCents === 0
                    ? 'bg-[#34C759]/14 text-[#248A3D] dark:bg-[#30D158]/20 dark:text-[#30D158]'
                    : 'bg-[#FF9500]/14 text-[#C93400] dark:bg-[#FF9F0A]/20 dark:text-[#FF9F0A]'
                }`}
              >
                {splitStats.allValid && splitStats.remainingCents === 0 ? (
                  <>
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    剩餘未分配 HK$0.00
                  </>
                ) : (
                  <>
                    <AlertCircle className="h-3.5 w-3.5" />
                    剩餘未分配 {displayHkd(splitStats.remainingCents, hideAmounts)}
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
