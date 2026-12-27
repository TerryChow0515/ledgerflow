import { useMemo, useState } from 'react';
import { CheckCircle2, ChevronDown, ChevronUp, Scale, AlertTriangle } from 'lucide-react';
import { parseHkdStringToCents } from '@ledgerflow/shared';
import { displayHkd, maskAmountsInText, usePrivacyMode } from '../lib/privacy';
import {
  computeStatementReconciliation,
  type ReconcileCheckRow,
} from '../lib/statement-reconcile-check';

interface StatementReconcileBarProps {
  isCreditCard: boolean;
  rows: ReconcileCheckRow[];
}

function tryParseSignedHkdCents(raw: string): number | null {
  const cleaned = raw.trim().replace(/[HK$,\s]/gi, '');
  if (!cleaned || cleaned === '-' || cleaned === '+') return null;
  const isNeg = cleaned.startsWith('-');
  try {
    const abs = parseHkdStringToCents(cleaned.replace(/^[+-]/, ''));
    return isNeg ? -abs : abs;
  } catch {
    return null;
  }
}

export function StatementReconcileBar({ isCreditCard, rows }: StatementReconcileBarProps) {
  const [hideAmounts] = usePrivacyMode();
  const [expanded, setExpanded] = useState(false);
  const [openingText, setOpeningText] = useState('');
  const [closingText, setClosingText] = useState('');
  const [cardTotalText, setCardTotalText] = useState('');

  const result = useMemo(
    () =>
      computeStatementReconciliation({
        isCreditCard,
        openingBalanceCents: tryParseSignedHkdCents(openingText),
        closingBalanceCents: tryParseSignedHkdCents(closingText),
        targetStatementTotalCents: tryParseSignedHkdCents(cardTotalText),
        rows,
      }),
    [isCreditCard, openingText, closingText, cardTotalText, rows],
  );

  return (
    <div className="rounded-2xl border border-black/[0.08] bg-[#F2F2F7]/70 px-3 py-2 dark:border-white/[0.1] dark:bg-[#2C2C2E]/80">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center justify-between gap-2 text-left text-[11px] font-semibold text-[#1D1D1F] dark:text-white"
      >
        <span className="flex items-center gap-1.5">
          <Scale className="h-3.5 w-3.5 text-[#007AFF] dark:text-[#64D2FF]" />
          <span>月結單結餘對平驗算（選填）</span>
          {result.ready && (
            <span
              className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold tabular-nums ${
                result.isBalanced
                  ? 'bg-[#34C759]/16 text-[#248A3D] dark:bg-[#30D158]/22 dark:text-[#30D158]'
                  : 'bg-[#FF9500]/16 text-[#C93400] dark:bg-[#FF9F0A]/22 dark:text-[#FF9F0A]'
              }`}
            >
              {result.isBalanced
                ? hideAmounts
                  ? '✓ 已對平'
                  : '✓ 差額 HK$0.00'
                : `差額 ${displayHkd(result.diffCents, hideAmounts)}`}
            </span>
          )}
        </span>
        {expanded ? (
          <ChevronUp className="h-3.5 w-3.5 text-[#8E8E93]" />
        ) : (
          <ChevronDown className="h-3.5 w-3.5 text-[#8E8E93]" />
        )}
      </button>

      {expanded && (
        <div className="mt-2.5 space-y-2 border-t border-black/[0.06] pt-2.5 text-[11px] dark:border-white/[0.08]">
          {isCreditCard ? (
            <label className="block">
              <span className="mb-1 block text-[10px] text-[#6E6E73] dark:text-[#AEAEB2]">
                本期信用卡結單應繳總額（HK$）
              </span>
              <input
                type="text"
                inputMode="decimal"
                value={cardTotalText}
                onChange={(e) => setCardTotalText(e.target.value)}
                placeholder="例如：3,474.50"
                className="w-full rounded-xl bg-white px-2.5 py-1.5 text-[12px] tabular-nums text-[#1D1D1F] outline-none dark:bg-[#1C1C1E] dark:text-white"
              />
            </label>
          ) : (
            <div className="grid grid-cols-2 gap-2">
              <label className="block">
                <span className="mb-1 block text-[10px] text-[#6E6E73] dark:text-[#AEAEB2]">
                  期初結餘（HK$）
                </span>
                <input
                  type="text"
                  inputMode="decimal"
                  value={openingText}
                  onChange={(e) => setOpeningText(e.target.value)}
                  placeholder="例如：4,500.00"
                  className="w-full rounded-xl bg-white px-2.5 py-1.5 text-[12px] tabular-nums text-[#1D1D1F] outline-none dark:bg-[#1C1C1E] dark:text-white"
                />
              </label>
              <label className="block">
                <span className="mb-1 block text-[10px] text-[#6E6E73] dark:text-[#AEAEB2]">
                  期末結餘（HK$）
                </span>
                <input
                  type="text"
                  inputMode="decimal"
                  value={closingText}
                  onChange={(e) => setClosingText(e.target.value)}
                  placeholder="例如：18,805.50"
                  className="w-full rounded-xl bg-white px-2.5 py-1.5 text-[12px] tabular-nums text-[#1D1D1F] outline-none dark:bg-[#1C1C1E] dark:text-white"
                />
              </label>
            </div>
          )}

          {result.ready && (
            <div
              className={`rounded-xl px-2.5 py-2 text-[11px] ${
                result.isBalanced
                  ? 'bg-[#34C759]/12 text-[#248A3D] dark:bg-[#30D158]/18 dark:text-[#30D158]'
                  : 'bg-[#FF9500]/12 text-[#C93400] dark:bg-[#FF9F0A]/18 dark:text-[#FF9F0A]'
              }`}
            >
              <p className="flex items-center gap-1 font-bold tabular-nums">
                {result.isBalanced ? (
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                ) : (
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                )}
                {result.isBalanced
                  ? hideAmounts
                    ? '✓ 月結單完全對平'
                    : '✓ 月結單完全對平 · 差額 HK$0.00'
                  : `驗算差額 ${displayHkd(result.diffCents, hideAmounts)}（已勾選 ${displayHkd(result.selectedNetDeltaCents, hideAmounts)} vs 應為 ${displayHkd(result.expectedNetDeltaCents, hideAmounts)}）`}
              </p>
              {result.hint && (
                <p className="mt-0.5 text-[10.5px] opacity-90">
                  {maskAmountsInText(result.hint, hideAmounts)}
                </p>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
