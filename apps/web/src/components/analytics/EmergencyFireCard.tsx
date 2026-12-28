import { useEffect, useState } from 'react';
import { Compass, ShieldCheck } from 'lucide-react';
import {
  computeFinancialFreedomMetrics,
  type FinancialFreedomMetrics,
} from '../../lib/financial-freedom';
import { loadVault } from '../../lib/local-engine/vault-store';
import { displayHkd } from '../../lib/privacy';

interface EmergencyFireCardProps {
  hideAmounts: boolean;
  refreshNonce?: number;
}

const FIRE_PREF_KEY = 'ledgerflow-fire-rate-bps-v43';

function readSavedWithdrawalRateBps(): number {
  if (typeof window === 'undefined') return 400;
  try {
    const v = Number(window.localStorage.getItem(FIRE_PREF_KEY));
    return v === 350 ? 350 : 400;
  } catch {
    return 400;
  }
}

export function EmergencyFireCard({ hideAmounts, refreshNonce = 0 }: EmergencyFireCardProps) {
  const [rateBps, setRateBps] = useState<number>(() => readSavedWithdrawalRateBps());
  const [metrics, setMetrics] = useState<FinancialFreedomMetrics | null>(null);

  useEffect(() => {
    let active = true;
    void loadVault().then((vault) => {
      if (!active) return;
      setMetrics(computeFinancialFreedomMetrics(vault, { withdrawalRateBps: rateBps }));
    });
    return () => {
      active = false;
    };
  }, [rateBps, refreshNonce]);

  function handleSelectRate(nextBps: number) {
    setRateBps(nextBps);
    try {
      window.localStorage.setItem(FIRE_PREF_KEY, String(nextBps));
    } catch {
      // ignore
    }
  }

  if (!metrics) return null;

  const levelMeta =
    metrics.emergencyLevel === 'abundant'
      ? {
          label: '充裕 (12+月)',
          cls: 'bg-[#34C759]/14 text-[#248A3D] dark:bg-[#30D158]/20 dark:text-[#30D158]',
          bar: 'bg-[#34C759] dark:bg-[#30D158]',
        }
      : metrics.emergencyLevel === 'healthy'
        ? {
            label: '穩健 (6+月)',
            cls: 'bg-[#007AFF]/14 text-[#007AFF] dark:bg-[#0A84FF]/22 dark:text-[#64D2FF]',
            bar: 'bg-[#007AFF] dark:bg-[#0A84FF]',
          }
        : metrics.emergencyLevel === 'building'
          ? {
              label: '達標 (3–6月)',
              cls: 'bg-[#FF9500]/14 text-[#C93400] dark:bg-[#FF9F0A]/22 dark:text-[#FF9F0A]',
              bar: 'bg-[#FF9500] dark:bg-[#FF9F0A]',
            }
          : {
              label: '偏緊 (<3月)',
              cls: 'bg-[#FF3B30]/14 text-[#D70015] dark:bg-[#FF453A]/22 dark:text-[#FF453A]',
              bar: 'bg-[#FF3B30] dark:bg-[#FF453A]',
            };

  const emergencyBarPct = Math.min(100, Math.round((metrics.emergencyMonths / 6) * 100));

  return (
    <section>
      <div className="mb-2 flex items-center justify-between px-1.5">
        <h2 className="flex items-center gap-1.5 text-[13px] font-semibold text-[#6E6E73] dark:text-[#8E8E93]">
          <Compass className="h-3.5 w-3.5 text-[#007AFF] dark:text-[#0A84FF]" />
          緊急備用金 & FIRE 財務自由進度
        </h2>
        <div className="flex items-center gap-1 rounded-full bg-[#767680]/12 p-0.5 text-[10px] font-semibold dark:bg-[#2C2C2E]">
          {[
            { bps: 400, label: '4% 標準' },
            { bps: 350, label: '3.5% 保守' },
          ].map((opt) => (
            <button
              key={opt.bps}
              type="button"
              onClick={() => handleSelectRate(opt.bps)}
              className={`rounded-full px-2 py-0.5 transition ${
                rateBps === opt.bps
                  ? 'bg-white text-[#1D1D1F] shadow-sm dark:bg-[#3A3A3C] dark:text-white'
                  : 'text-[#6E6E73] dark:text-[#98989D]'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      <div className="ios-card space-y-4 p-4">
        {/* 1. 緊急備用金月數 */}
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="flex h-7 w-7 items-center justify-center rounded-xl bg-[#007AFF]/12 text-[#007AFF] dark:bg-[#0A84FF]/20 dark:text-[#0A84FF]">
                <ShieldCheck className="h-4 w-4" />
              </span>
              <div>
                <p className="text-[13px] font-semibold text-[#1D1D1F] dark:text-white">
                  緊急備用金可撐{' '}
                  <span className="tabular-nums text-[15px] font-bold">
                    {hideAmounts ? '••' : metrics.emergencyMonths}
                  </span>{' '}
                  個月
                </p>
                <p className="text-[11px] tabular-nums text-[#8E8E93]">
                  自由流動資金 {displayHkd(metrics.freeLiquidCents, hideAmounts)} ÷ 月均開支{' '}
                  {displayHkd(metrics.monthlyExpenseBaselineCents, hideAmounts)}
                </p>
              </div>
            </div>
            <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${levelMeta.cls}`}>
              {levelMeta.label}
            </span>
          </div>

          <div className="h-2 w-full overflow-hidden rounded-full bg-[#F2F2F7] dark:bg-[#2C2C2E]">
            <div
              className={`h-full rounded-full transition-colors ${levelMeta.bar}`}
              style={{ width: hideAmounts ? '0%' : `${emergencyBarPct}%` }}
            />
          </div>
          <div className="flex items-center justify-between text-[10px] tabular-nums text-[#8E8E93]">
            <span>3 個月基本線：{displayHkd(metrics.monthlyExpenseBaselineCents * 3, hideAmounts)}</span>
            <span>6 個月安全線：{displayHkd(metrics.sixMonthTargetCents, hideAmounts)}</span>
          </div>
        </div>

        {/* 2. FIRE 財務自由進度 */}
        <div className="space-y-2 border-t border-black/[0.06] pt-3.5 dark:border-white/[0.08]">
          <div className="flex items-baseline justify-between gap-2">
            <div>
              <p className="text-[13px] font-semibold text-[#1D1D1F] dark:text-white">
                FIRE 財務自由達標率（{(rateBps / 100).toFixed(1)}% 法則）
              </p>
              <p className="text-[11px] tabular-nums text-[#8E8E93]">
                總淨資產（含 MPF／定期／投資）{displayHkd(metrics.totalNetWorthCents, hideAmounts)} / 目標{' '}
                {displayHkd(metrics.fireTargetCents, hideAmounts)}
              </p>
            </div>
            <span className="shrink-0 text-[16px] font-bold tabular-nums text-[#007AFF] dark:text-[#0A84FF]">
              {hideAmounts ? '••%' : `${metrics.fireProgressPct}%`}
            </span>
          </div>

          <div className="h-2.5 w-full overflow-hidden rounded-full bg-[#F2F2F7] dark:bg-[#2C2C2E]">
            <div
              className="h-full rounded-full bg-[#5856D6] transition-colors dark:bg-[#5E5CE6]"
              style={{
                width: hideAmounts
                  ? '0%'
                  : `${Math.max(metrics.fireProgressPct > 0 ? 2 : 0, metrics.fireProgressPct)}%`,
              }}
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] tabular-nums text-[#6E6E73] dark:text-[#98989D]">
            <span>
              {metrics.fireGapCents === 0
                ? '已達成財務自由目標！'
                : `尚距目標 ${displayHkd(metrics.fireGapCents, hideAmounts)}`}
            </span>
            <span>
              {metrics.estimatedYearsToFire === 0
                ? '已達標'
                : metrics.estimatedYearsToFire !== null
                  ? hideAmounts
                    ? '已隱藏預計達標年數'
                    : `按月均儲蓄 + 5% 年回報估算：約 ${metrics.estimatedYearsToFire} 年`
                  : '累積收支紀錄後即可估算年數'}
            </span>
          </div>
        </div>
      </div>
    </section>
  );
}
