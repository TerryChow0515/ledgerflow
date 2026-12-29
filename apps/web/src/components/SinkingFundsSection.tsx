import { lazy, Suspense, useState } from 'react';
import { Calculator, Calendar, Minus, Pencil, PiggyBank, Plus, Sparkles } from 'lucide-react';
import type { SinkingFundDto } from '@ledgerflow/shared';
import { displayHkd, displayPercent } from '../lib/privacy';
import { EntityIcon } from './EntityIcon';
import { SinkingFundModal, type SinkingFundModalState } from './SinkingFundModal';

const PaydaySplitModal = lazy(() =>
  import('./PaydaySplitModal').then((m) => ({ default: m.PaydaySplitModal })),
);
const PurchasePlannerModal = lazy(() =>
  import('./PurchasePlannerModal').then((m) => ({ default: m.PurchasePlannerModal })),
);

interface SinkingFundsSectionProps {
  funds: SinkingFundDto[];
  reservedFundCents: number;
  hideAmounts?: boolean;
  showInactive?: boolean;
  embedded?: boolean;
  onChanged: () => void;
}

export function SinkingFundsSection({
  funds,
  reservedFundCents,
  hideAmounts = false,
  showInactive = false,
  embedded = false,
  onChanged,
}: SinkingFundsSectionProps) {
  const [modalState, setModalState] = useState<SinkingFundModalState | null>(null);
  const [plannerOpen, setPlannerOpen] = useState(false);
  const [paydaySplitOpen, setPaydaySplitOpen] = useState(false);

  const visibleFunds = showInactive ? funds : funds.filter((f) => f.isActive);
  const cardSurfaceCls = embedded
    ? 'rounded-2xl bg-[#F2F2F7]/85 p-3.5 dark:bg-[#2C2C2E]/75'
    : 'ios-card p-4';

  return (
    <section>
      {embedded ? (
        <div className="mb-2.5 flex items-center justify-between gap-2">
          <span className="text-[11px] font-medium tabular-nums text-[#8E8E93]">
            已鎖定 {displayHkd(reservedFundCents, hideAmounts, { hideZeroCents: true })}（計入安全餘額扣減）
          </span>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => setPaydaySplitOpen(true)}
              className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#34C759]/14 px-2.5 py-1 text-[11px] font-semibold text-[#248A3D] active:opacity-70 dark:bg-[#30D158]/20 dark:text-[#30D158]"
            >
              <Sparkles className="h-3 w-3" />
              出糧分帳
            </button>
            <button
              type="button"
              onClick={() => setPlannerOpen(true)}
              className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#5856D6]/12 px-2.5 py-1 text-[11px] font-semibold text-[#5856D6] active:opacity-70 dark:bg-[#5E5CE6]/20 dark:text-[#A5A4FF]"
            >
              <Calculator className="h-3 w-3" />
              買前評估
            </button>
            <button
              type="button"
              onClick={() => setModalState({ mode: 'create' })}
              className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#007AFF]/12 px-2.5 py-1 text-[11px] font-semibold text-[#007AFF] active:opacity-70 dark:bg-[#0A84FF]/20 dark:text-[#0A84FF]"
            >
              <Plus className="h-3 w-3" />
              新增目標
            </button>
          </div>
        </div>
      ) : (
        <div className="mb-2 flex items-center justify-between px-1.5">
          <div className="flex items-center gap-1.5">
            <h2 className="text-[13px] font-semibold text-[#6E6E73] dark:text-[#8E8E93]">
              大額目標儲蓄罐
            </h2>
            <span className="rounded-full bg-[#007AFF]/10 px-2 py-0.5 text-[10px] font-semibold tabular-nums text-[#007AFF] dark:bg-[#0A84FF]/18 dark:text-[#0A84FF]">
              已鎖定 {displayHkd(reservedFundCents, hideAmounts, { hideZeroCents: true })}
            </span>
          </div>
          <button
            type="button"
            onClick={() => setModalState({ mode: 'create' })}
            className="inline-flex items-center gap-1 text-[13px] font-medium text-[#007AFF] active:opacity-60 dark:text-[#0A84FF]"
          >
            <Plus className="h-3.5 w-3.5" />
            新增目標
          </button>
        </div>
      )}

      {visibleFunds.length === 0 ? (
        <div className={`${embedded ? 'rounded-2xl bg-[#F2F2F7]/85 p-4 dark:bg-[#2C2C2E]/75' : 'ios-card p-5'} text-center`}>
          <div className="mx-auto mb-2 flex h-10 w-10 items-center justify-center rounded-full bg-[#007AFF]/10 text-[#007AFF] dark:bg-[#0A84FF]/18 dark:text-[#0A84FF]">
            <PiggyBank className="h-5 w-5" />
          </div>
          <p className="text-[14px] font-semibold text-[#1D1D1F] dark:text-white">
            建立專屬儲蓄罐（交稅／旅行／保險／備用金）
          </p>
          <p className="mt-1 text-[12px] text-[#8E8E93]">
            存入儲蓄罐會自動從 Safe-to-Spend 鎖定額度，幫你預留大額開支
          </p>
          <button
            type="button"
            onClick={() => setModalState({ mode: 'create' })}
            className="mt-3 inline-flex items-center gap-1 rounded-full bg-[#007AFF] px-4 py-1.5 text-[12px] font-semibold text-white active:opacity-80 dark:bg-[#0A84FF]"
          >
            <Plus className="h-3.5 w-3.5" />
            新增第一個儲蓄罐
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-2.5">
          {visibleFunds.map((fund) => {
            const pctWidth = Math.min(100, Math.max(0, fund.completionPercent));
            const isCompleted = fund.currentAmountCents >= fund.targetAmountCents;

            return (
              <div
                key={fund.id}
                className={`${cardSurfaceCls} transition ${
                  fund.isActive ? '' : 'opacity-65'
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-3">
                    <div
                      className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[12px]"
                      style={{ backgroundColor: `${fund.color}1F`, color: fund.color }}
                    >
                      <EntityIcon icon={fund.icon} size={20} />
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <p className="truncate text-[15px] font-semibold text-[#1D1D1F] dark:text-white">
                          {fund.name}
                        </p>
                        {!fund.isActive && (
                          <span className="shrink-0 rounded-md bg-[#767680]/15 px-1.5 py-0.5 text-[10px] font-medium text-[#8E8E93]">
                            已停用
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-[#8E8E93]">
                        <span className="tabular-nums">
                          {isCompleted
                            ? '已達標'
                            : `還差 ${displayHkd(fund.remainingAmountCents, hideAmounts, { hideZeroCents: true })}`}
                        </span>
                        {fund.targetDate && (
                          <span className="inline-flex items-center gap-0.5 tabular-nums">
                            <Calendar className="h-3 w-3" />
                            {fund.targetDate}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    <span
                      className="rounded-full px-2 py-0.5 text-[11px] font-bold tabular-nums"
                      style={{
                        backgroundColor: `${fund.color}1F`,
                        color: fund.color,
                      }}
                    >
                      {displayPercent(
                        fund.completionPercent.toFixed(fund.completionPercent % 1 === 0 ? 0 : 1),
                        hideAmounts,
                      )}
                    </span>
                    <button
                      type="button"
                      onClick={() => setModalState({ mode: 'edit', fund })}
                      className="flex h-8 w-8 items-center justify-center rounded-full bg-[#767680]/10 text-[#6E6E73] active:scale-95 dark:bg-[#767680]/25 dark:text-[#AEAEB2]"
                      aria-label={`編輯 ${fund.name}`}
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {/* Progress bar */}
                <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-[#767680]/15 dark:bg-[#767680]/30">
                  <div
                    className="h-full rounded-full transition-colors duration-300"
                    style={{
                      width: hideAmounts ? '0%' : `${pctWidth}%`,
                      backgroundColor: fund.color,
                    }}
                  />
                </div>

                <div className="mt-2.5 flex items-center justify-between gap-2">
                  <div className="text-[13px] tabular-nums">
                    <strong className="font-bold text-[#1D1D1F] dark:text-white">
                      {displayHkd(fund.currentAmountCents, hideAmounts, { hideZeroCents: true })}
                    </strong>
                    <span className="text-[12px] text-[#8E8E93]">
                      {' / '}
                      {displayHkd(fund.targetAmountCents, hideAmounts, { hideZeroCents: true })}
                    </span>
                  </div>

                  {fund.isActive && (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={fund.currentAmountCents <= 0}
                        onClick={() =>
                          setModalState({
                            mode: 'event',
                            fund,
                            initialType: 'withdrawal',
                          })
                        }
                        className="inline-flex items-center gap-0.5 rounded-full bg-[#767680]/12 px-2.5 py-1 text-[11px] font-semibold text-[#1D1D1F] transition active:opacity-75 disabled:opacity-35 dark:bg-[#767680]/28 dark:text-white"
                      >
                        <Minus className="h-3 w-3" />
                        提取
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setModalState({
                            mode: 'event',
                            fund,
                            initialType: 'contribution',
                          })
                        }
                        className="inline-flex items-center gap-0.5 rounded-full bg-[#34C759]/14 px-2.5 py-1 text-[11px] font-semibold text-[#248A3D] transition active:opacity-75 dark:bg-[#30D158]/22 dark:text-[#30D158]"
                      >
                        <Plus className="h-3 w-3" />
                        存入
                      </button>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      <SinkingFundModal
        state={modalState}
        onClose={() => setModalState(null)}
        onSaved={onChanged}
      />

      <Suspense fallback={null}>
        {plannerOpen && (
          <PurchasePlannerModal
            open={plannerOpen}
            hideAmounts={hideAmounts}
            onClose={() => setPlannerOpen(false)}
            onFundCreated={onChanged}
          />
        )}

        {paydaySplitOpen && (
          <PaydaySplitModal
            open={paydaySplitOpen}
            hideAmounts={hideAmounts}
            onClose={() => setPaydaySplitOpen(false)}
            onApplied={onChanged}
          />
        )}
      </Suspense>
    </section>
  );
}
