import { ChevronDown, ChevronUp, Plus, Trash2, Users } from 'lucide-react';
import {
  centsToDecimalString,
  floorDivInt,
  parseHkdStringToCents,
} from '@ledgerflow/shared';
import { displayHkd, usePrivacyMode } from '../../lib/privacy';

export interface AaDraftRow {
  id: string;
  counterpartyName: string;
  amountStr: string;
  note: string;
}

export function createAaDraftRow(initialAmountStr = ''): AaDraftRow {
  return {
    id: `aa_${Math.random().toString(36).slice(2, 9)}`,
    counterpartyName: '',
    amountStr: initialAmountStr,
    note: '',
  };
}

interface QuickEntryAaSectionProps {
  open: boolean;
  onToggle: () => void;
  items: AaDraftRow[];
  maxTotalCents: number | null;
  onChangeItems: (rows: AaDraftRow[]) => void;
}

export function QuickEntryAaSection({
  open,
  onToggle,
  items,
  maxTotalCents,
  onChangeItems,
}: QuickEntryAaSectionProps) {
  const [hideAmounts] = usePrivacyMode();
  const parsedTotalCents = items.reduce((sum, row) => {
    const trimmed = row.amountStr.trim();
    if (!trimmed) return sum;
    try {
      const c = parseHkdStringToCents(trimmed);
      return c > 0 ? sum + c : sum;
    } catch {
      return sum;
    }
  }, 0);

  const activeCount = items.filter(
    (r) => r.counterpartyName.trim() !== '' || r.amountStr.trim() !== '',
  ).length;
  const exceedsMax =
    maxTotalCents !== null && maxTotalCents > 0 && parsedTotalCents > maxTotalCents;

  function handleSplitHalf() {
    if (maxTotalCents === null || maxTotalCents <= 0) return;
    const halfCents = floorDivInt(maxTotalCents, 2);
    const halfStr = halfCents > 0 ? centsToDecimalString(halfCents) : '';
    if (!halfStr) return;

    if (items.length === 0) {
      onChangeItems([createAaDraftRow(halfStr)]);
      return;
    }
    onChangeItems(
      items.map((row, idx) => (idx === 0 ? { ...row, amountStr: halfStr } : row)),
    );
  }

  return (
    <div className="rounded-2xl bg-white p-2.5 shadow-[0_1px_2px_rgba(0,0,0,0.03)] dark:bg-[#2C2C2E]">
      <button
        type="button"
        onClick={onToggle}
        className="flex w-full items-center justify-between gap-2 text-left"
      >
        <div className="flex items-center gap-1.5">
          <Users className="h-3.5 w-3.5 text-[#FF9500] dark:text-[#FF9F0A]" />
          <span className="text-[12px] font-semibold text-[#1D1D1F] dark:text-white">
            記錄誰未找數（AA 夾錢／墊支追數）
          </span>
          {activeCount > 0 && (
            <span className="rounded-full bg-[#FF9500]/14 px-2 py-0.5 text-[10px] font-bold tabular-nums text-[#C93400] dark:bg-[#FF9F0A]/20 dark:text-[#FF9F0A]">
              {activeCount} 人 · {displayHkd(parsedTotalCents, hideAmounts)}
            </span>
          )}
        </div>
        {open ? (
          <ChevronUp className="h-4 w-4 shrink-0 text-[#8E8E93]" />
        ) : (
          <ChevronDown className="h-4 w-4 shrink-0 text-[#8E8E93]" />
        )}
      </button>

      {open && (
        <div className="mt-2.5 space-y-2 border-t border-black/[0.06] pt-2.5 dark:border-white/[0.08]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] text-[#8E8E93]">
              入帳時會同步加入「AA 待收款清單」，日後一按即平帳
            </span>
            {maxTotalCents !== null && maxTotalCents > 0 && (
              <button
                type="button"
                onClick={handleSplitHalf}
                className="rounded-full bg-[#FF9500]/14 px-2.5 py-0.5 text-[11px] font-semibold text-[#C93400] transition active:scale-95 dark:bg-[#FF9F0A]/20 dark:text-[#FF9F0A]"
              >
                平分 1/2
              </button>
            )}
          </div>

          {items.map((row, idx) => (
            <div
              key={row.id}
              className="space-y-1.5 rounded-xl bg-[#F2F2F7] p-2 dark:bg-[#1C1C1E]"
            >
              <div className="grid grid-cols-12 items-center gap-1.5">
                <input
                  type="text"
                  value={row.counterpartyName}
                  maxLength={60}
                  onChange={(e) =>
                    onChangeItems(
                      items.map((r) =>
                        r.id === row.id ? { ...r, counterpartyName: e.target.value } : r,
                      ),
                    )
                  }
                  placeholder={`對象 ${idx + 1}（例：Alex）`}
                  className="col-span-6 rounded-xl bg-white px-2.5 py-1.5 text-xs font-medium text-[#1D1D1F] outline-none dark:bg-[#2C2C2E] dark:text-white"
                />
                <input
                  type="text"
                  inputMode="decimal"
                  value={row.amountStr}
                  onChange={(e) =>
                    onChangeItems(
                      items.map((r) =>
                        r.id === row.id ? { ...r, amountStr: e.target.value } : r,
                      ),
                    )
                  }
                  placeholder="應收 HK$"
                  className="col-span-5 rounded-xl bg-white px-2.5 py-1.5 text-right text-xs font-semibold tabular-nums text-[#1D1D1F] outline-none dark:bg-[#2C2C2E] dark:text-white"
                />
                <button
                  type="button"
                  onClick={() => onChangeItems(items.filter((r) => r.id !== row.id))}
                  aria-label="移除此 AA 對象"
                  className="col-span-1 flex items-center justify-center rounded-lg p-1 text-[#8E8E93] hover:text-[#FF3B30]"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
              <input
                type="text"
                value={row.note}
                maxLength={200}
                onChange={(e) =>
                  onChangeItems(
                    items.map((r) => (r.id === row.id ? { ...r, note: e.target.value } : r)),
                  )
                }
                placeholder="備註（選填，例：燒肉夾錢）"
                className="w-full rounded-xl bg-white px-2.5 py-1 text-[11px] text-[#1D1D1F] outline-none dark:bg-[#2C2C2E] dark:text-white"
              />
            </div>
          ))}

          <div className="flex items-center justify-between gap-2 pt-0.5">
            <button
              type="button"
              onClick={() => onChangeItems([...items, createAaDraftRow()])}
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#007AFF] dark:text-[#0A84FF]"
            >
              <Plus className="h-3.5 w-3.5" />
              新增欠款人
            </button>
            {parsedTotalCents > 0 && (
              <span
                className={`text-[11px] font-semibold tabular-nums ${
                  exceedsMax
                    ? 'text-[#FF3B30] dark:text-[#FF453A]'
                    : 'text-[#6E6E73] dark:text-[#98989D]'
                }`}
              >
                待收合計 {displayHkd(parsedTotalCents, hideAmounts)}
                {exceedsMax ? '（不可超過總金額）' : ''}
              </span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
