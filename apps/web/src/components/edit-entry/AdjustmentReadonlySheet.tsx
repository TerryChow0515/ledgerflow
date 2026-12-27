import { Trash2, X } from 'lucide-react';
import { formatHkDateTime, type JournalEntryDto } from '@ledgerflow/shared';
import { displayHkd, maskAmountsInText, usePrivacyMode } from '../../lib/privacy';
import { ModalSheet } from '../ModalSheet';

interface AdjustmentReadonlySheetProps {
  entry: JournalEntryDto;
  confirmingDelete: boolean;
  deleting: boolean;
  error: string | null;
  onSetConfirmingDelete: (confirming: boolean) => void;
  onDelete: () => void;
  onClose: () => void;
}

export function AdjustmentReadonlySheet({
  entry,
  confirmingDelete,
  deleting,
  error,
  onSetConfirmingDelete,
  onDelete,
  onClose,
}: AdjustmentReadonlySheetProps) {
  const [hideAmounts] = usePrivacyMode();
  return (
    <ModalSheet
      open={Boolean(entry)}
      onClose={onClose}
      ariaLabel="餘額校準紀錄（唯讀）"
      panelClassName="max-h-[92dvh] overflow-y-auto px-5 pb-5 pt-2.5 sm:pt-5 safe-bottom"
    >
      <div className="mb-4 flex items-center justify-between">
        <h2 className="text-[17px] font-bold text-[#1D1D1F] dark:text-white">
          餘額校準紀錄（唯讀）
        </h2>
        <button
          type="button"
          onClick={onClose}
          aria-label="關閉"
          className="flex h-10 w-10 items-center justify-center rounded-full bg-[#767680]/14 text-[#6E6E73] transition active:scale-95 dark:bg-[#767680]/28 dark:text-[#AEAEB2]"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="space-y-3 rounded-2xl bg-white p-4 text-xs shadow-[0_1px_2px_rgba(0,0,0,0.03)] dark:bg-[#2C2C2E]">
        <div className="flex items-center justify-between">
          <span className="font-semibold text-[#1D1D1F] dark:text-white">
            {entry.merchantName}
          </span>
          <span className="text-base font-bold tabular-nums text-[#FF9500] dark:text-[#FF9F0A]">
            {displayHkd(entry.amountCents, hideAmounts)}
          </span>
        </div>
        <p className="text-[#6E6E73] dark:text-[#98989D]">
          香港時間：{formatHkDateTime(entry.occurredAt)}
        </p>
        {entry.note && (
          <p className="text-[#6E6E73] dark:text-[#AEAEB2]">
            備註：{maskAmountsInText(entry.note, hideAmounts)}
          </p>
        )}
        <div className="space-y-1 border-t border-black/[0.06] pt-2 font-mono text-[11px] text-[#1D1D1F] dark:border-white/[0.08] dark:text-white">
          {entry.lines.map((line) => (
            <div key={line.id} className="flex justify-between">
              <span>
                {line.side.toUpperCase()} · {line.accountName}
              </span>
              <span className="tabular-nums font-semibold">
                {displayHkd(line.deltaCents, hideAmounts, { showSign: true })}
              </span>
            </div>
          ))}
        </div>
      </div>

      <p className="mt-3 text-[11px] text-[#8E8E93]">
        餘額校準分錄不可直接修改欄位；如要撤銷此校準，請按下方「刪除並回滾」。
      </p>

      {error && (
        <p className="mt-3 rounded-xl bg-[#FF3B30]/12 px-3 py-2 text-xs font-medium text-[#FF3B30] dark:bg-[#FF453A]/18 dark:text-[#FF453A]">
          {error}
        </p>
      )}

      <div className="mt-4 space-y-2">
        {!confirmingDelete ? (
          <button
            type="button"
            onClick={() => onSetConfirmingDelete(true)}
            className="flex w-full items-center justify-center gap-1.5 rounded-[14px] bg-[#FF3B30]/10 py-3 text-sm font-semibold text-[#FF3B30] transition active:opacity-75 dark:bg-[#FF453A]/16 dark:text-[#FF453A]"
          >
            <Trash2 className="h-4 w-4" />
            刪除並回滾此校準
          </button>
        ) : (
          <div className="rounded-2xl border border-[#FF3B30]/25 bg-[#FF3B30]/10 p-3 dark:border-[#FF453A]/30 dark:bg-[#FF453A]/15">
            <p className="mb-2 text-xs font-semibold text-[#FF3B30] dark:text-[#FF453A]">
              確定刪除此校準紀錄並原子回滾帳戶餘額？
            </p>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => onSetConfirmingDelete(false)}
                className="rounded-xl bg-white py-2 text-xs font-semibold text-[#1D1D1F] ring-1 ring-black/[0.08] dark:bg-[#2C2C2E] dark:text-white dark:ring-white/[0.1]"
              >
                取消
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={onDelete}
                className="rounded-xl bg-[#FF3B30] py-2 text-xs font-semibold text-white transition active:opacity-80 disabled:opacity-50 dark:bg-[#FF453A]"
              >
                {deleting ? '回滾中...' : '確認刪除'}
              </button>
            </div>
          </div>
        )}
      </div>
    </ModalSheet>
  );
}
