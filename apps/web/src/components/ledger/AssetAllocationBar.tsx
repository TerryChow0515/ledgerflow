import { useMemo } from 'react';
import { isNonLiquidAssetSubType, type AccountDto } from '@ledgerflow/shared';
import { displayHkd } from '../../lib/privacy';

interface AssetAllocationBarProps {
  assetAccounts: AccountDto[];
  creditDebtCents: number;
  hideAmounts: boolean;
}

interface AllocationSlice {
  key: string;
  label: string;
  amountCents: number;
  pct: number;
  colorClass: string;
  dotClass: string;
}

export function AssetAllocationBar({
  assetAccounts,
  creditDebtCents,
  hideAmounts,
}: AssetAllocationBarProps) {
  const { slices, totalPositiveAssetsCents, debtRatioPct } = useMemo(() => {
    let liquidCents = 0;
    let timeDepositCents = 0;
    let investmentCents = 0;
    let mpfCents = 0;

    for (const acc of assetAccounts) {
      if (!acc.isActive || acc.balanceCents <= 0) continue;
      if (acc.subType === 'time_deposit') timeDepositCents += acc.balanceCents;
      else if (acc.subType === 'investment') investmentCents += acc.balanceCents;
      else if (acc.subType === 'mpf') mpfCents += acc.balanceCents;
      else if (!isNonLiquidAssetSubType(acc.subType)) liquidCents += acc.balanceCents;
    }

    const total = liquidCents + timeDepositCents + investmentCents + mpfCents;
    const raw: Array<Omit<AllocationSlice, 'pct'>> = [
      {
        key: 'liquid',
        label: '流動現金',
        amountCents: liquidCents,
        colorClass: 'bg-[#34C759] dark:bg-[#30D158]',
        dotClass: 'bg-[#34C759] dark:bg-[#30D158]',
      },
      {
        key: 'time_deposit',
        label: '定期存款',
        amountCents: timeDepositCents,
        colorClass: 'bg-[#007AFF] dark:bg-[#0A84FF]',
        dotClass: 'bg-[#007AFF] dark:bg-[#0A84FF]',
      },
      {
        key: 'investment',
        label: '股票投資',
        amountCents: investmentCents,
        colorClass: 'bg-[#5856D6] dark:bg-[#A5A4FF]',
        dotClass: 'bg-[#5856D6] dark:bg-[#A5A4FF]',
      },
      {
        key: 'mpf',
        label: '強積金',
        amountCents: mpfCents,
        colorClass: 'bg-[#FF9500] dark:bg-[#FF9F0A]',
        dotClass: 'bg-[#FF9500] dark:bg-[#FF9F0A]',
      },
    ];

    const activeSlices: AllocationSlice[] = raw
      .filter((r) => r.amountCents > 0)
      .map((r) => ({
        ...r,
        pct: total > 0 ? Math.max(1, Math.round((r.amountCents / total) * 100)) : 0,
      }));

    const ratio =
      total > 0 && creditDebtCents > 0
        ? Number(((creditDebtCents / total) * 100).toFixed(1))
        : null;

    return {
      slices: activeSlices,
      totalPositiveAssetsCents: total,
      debtRatioPct: ratio,
    };
  }, [assetAccounts, creditDebtCents]);

  if (totalPositiveAssetsCents <= 0 || slices.length === 0) return null;

  return (
    <div className="mt-3.5 border-t border-black/[0.06] pt-3 dark:border-white/[0.08]">
      <div className="mb-1.5 flex items-center justify-between text-[11px]">
        <span className="font-semibold text-[#6E6E73] dark:text-[#98989D]">資產配置分佈</span>
        {debtRatioPct !== null && (
          <span
            className={`font-semibold tabular-nums ${
              !hideAmounts && debtRatioPct >= 30
                ? 'text-[#FF3B30] dark:text-[#FF453A]'
                : 'text-[#8E8E93]'
            }`}
          >
            負債資產比 {hideAmounts ? '••%' : `${debtRatioPct}%`}
          </span>
        )}
      </div>

      <div className="flex h-2 w-full overflow-hidden rounded-full bg-[#767680]/15 dark:bg-[#767680]/30">
        {hideAmounts ? (
          <div className="h-full w-full bg-[#767680]/25 dark:bg-[#767680]/40" />
        ) : (
          slices.map((s) => (
            <div
              key={s.key}
              className={`${s.colorClass} h-full transition-colors duration-300`}
              style={{ width: `${s.pct}%` }}
              title={`${s.label} ${s.pct}% (${displayHkd(s.amountCents, false)})`}
            />
          ))
        )}
      </div>

      <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[10px] tabular-nums text-[#6E6E73] dark:text-[#AEAEB2]">
        {slices.map((s) => (
          <span key={s.key} className="inline-flex items-center gap-1">
            <span className={`h-2 w-2 rounded-full ${s.dotClass}`} />
            {s.label}{' '}
            <strong className="font-semibold text-[#1D1D1F] dark:text-white">
              {hideAmounts ? '••%' : `${s.pct}%`}
            </strong>
          </span>
        ))}
      </div>
    </div>
  );
}
