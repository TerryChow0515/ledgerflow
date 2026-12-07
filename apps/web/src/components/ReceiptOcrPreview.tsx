import { useState } from 'react';
import { AlertTriangle, CheckCircle2, Sparkles, X } from 'lucide-react';
import {
  formatForeignAmount,
  formatHkDateTime,
  formatHkd,
  type AccountDto,
  type ReceiptOcrDraftDto,
} from '@ledgerflow/shared';

interface ReceiptOcrPreviewProps {
  draft: ReceiptOcrDraftDto;
  paymentAccounts: AccountDto[];
  defaultAccountId: string;
  posting: boolean;
  onApplyToForm: (draft: ReceiptOcrDraftDto, accountId: string) => void;
  onConfirmPost: (draft: ReceiptOcrDraftDto, accountId: string) => void;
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

export function ReceiptOcrPreview({
  draft,
  paymentAccounts,
  defaultAccountId,
  posting,
  onApplyToForm,
  onConfirmPost,
  onDismiss,
}: ReceiptOcrPreviewProps) {
  const [selectedAccountId, setSelectedAccountId] = useState<string>(
    defaultAccountId || paymentAccounts[0]?.id || '',
  );

  const isForeign = draft.originalCurrency !== 'HKD';
  const hasSplits = draft.suggestedSplits.length >= 2 && !isForeign;
  const badge = CONFIDENCE_BADGE[draft.confidence];

  return (
    <div className="space-y-2.5 rounded-2xl border border-[#007AFF]/25 bg-white p-3 shadow-[0_2px_10px_rgba(0,122,255,0.08)] animate-fade-in dark:border-[#0A84FF]/35 dark:bg-[#2C2C2E]">
      <div className="flex items-start justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1 rounded-full bg-[#007AFF]/12 px-2 py-0.5 text-[11px] font-semibold text-[#007AFF] dark:bg-[#0A84FF]/22 dark:text-[#0A84FF]">
            <Sparkles className="h-3 w-3" />
            AI 讀單草稿（未入帳）
          </span>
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
            {formatHkd(draft.amountCents)}
          </p>
          {isForeign && (
            <p className="text-[10px] font-medium tabular-nums text-[#007AFF] dark:text-[#0A84FF]">
              {formatForeignAmount(draft.originalAmountCents, draft.originalCurrency)} ×{' '}
              {draft.fxRate}
            </p>
          )}
        </div>
      </div>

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
                {formatHkd(item.amountCents)}
              </span>
            </div>
          ))}
        </div>
      )}

      {draft.note && (
        <p className="truncate text-[11px] text-[#6E6E73] dark:text-[#98989D]">
          備註：{draft.note}
        </p>
      )}

      {draft.warnings.length > 0 && (
        <div className="space-y-1 rounded-xl bg-[#FF9500]/10 px-2.5 py-2 text-[11px] text-[#C93400] dark:bg-[#FF9F0A]/15 dark:text-[#FF9F0A]">
          {draft.warnings.map((w, i) => (
            <div key={i} className="flex items-start gap-1.5">
              <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
              <span>{w}</span>
            </div>
          ))}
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
          onClick={() => onConfirmPost(draft, selectedAccountId)}
          className="inline-flex items-center justify-center gap-1 rounded-xl bg-[#34C759] py-2 text-[12px] font-semibold text-white transition active:opacity-80 disabled:opacity-50 dark:bg-[#30D158]"
        >
          <CheckCircle2 className="h-3.5 w-3.5" />
          {posting ? '入帳中...' : '一鍵確認入帳'}
        </button>
      </div>
    </div>
  );
}
