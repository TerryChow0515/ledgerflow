import { useEffect, useMemo, useState } from 'react';
import { Coins, RefreshCw } from 'lucide-react';
import {
  formatForeignAmount,
  getCurrencyInfo,
  type FxRatesResponseDto,
} from '@ledgerflow/shared';
import { api } from '../../lib/api';
import { computeMultiCurrencyPortfolioSummary } from '../../lib/fx-portfolio';
import { loadVault, type LedgerVaultData } from '../../lib/local-engine/vault-store';
import { displayHkd } from '../../lib/privacy';

interface FxPortfolioSectionProps {
  hideAmounts: boolean;
  refreshNonce?: number;
}

export function FxPortfolioSection({
  hideAmounts,
  refreshNonce = 0,
}: FxPortfolioSectionProps) {
  const [vault, setVault] = useState<LedgerVaultData | null>(null);
  const [fxRates, setFxRates] = useState<FxRatesResponseDto | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  async function loadAll(forceClearFxCache = false) {
    if (forceClearFxCache && typeof window !== 'undefined') {
      try {
        window.localStorage.removeItem('ledgerflow-fx-cache-v3');
      } catch {
        // ignore
      }
    }
    const [v, rates] = await Promise.all([loadVault(), api.getFxRates()]);
    setVault(v);
    setFxRates(rates);
  }

  useEffect(() => {
    let active = true;
    void Promise.all([loadVault(), api.getFxRates()]).then(([v, rates]) => {
      if (!active) return;
      setVault(v);
      setFxRates(rates);
    });
    return () => {
      active = false;
    };
  }, [refreshNonce]);

  const summary = useMemo(() => {
    if (!vault) return null;
    return computeMultiCurrencyPortfolioSummary(
      vault.accounts,
      vault.assetMeta,
      fxRates?.ratesToHkd,
    );
  }, [vault, fxRates]);

  async function handleRefreshRates() {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await loadAll(true);
    } finally {
      setRefreshing(false);
    }
  }

  if (!summary) return null;

  return (
    <section>
      <div className="mb-2 flex items-center justify-between px-1.5">
        <div className="flex items-center gap-1.5">
          <Coins className="h-3.5 w-3.5 text-[#5856D6] dark:text-[#A5A4FF]" />
          <h2 className="text-[13px] font-semibold text-[#6E6E73] dark:text-[#8E8E93]">
            外幣戶口與即時匯兌損益
          </h2>
        </div>
        <button
          type="button"
          onClick={() => void handleRefreshRates()}
          disabled={refreshing}
          className="inline-flex items-center gap-1 text-[11px] font-medium text-[#007AFF] active:opacity-60 disabled:opacity-50 dark:text-[#0A84FF]"
        >
          <RefreshCw className={`h-3 w-3 ${refreshing ? 'animate-spin' : ''}`} />
          {fxRates?.source === 'live' ? '即時匯率' : '參考匯率'}
        </button>
      </div>

      {summary.items.length === 0 ? (
        <div className="ios-card p-4 text-center text-[12px] leading-relaxed text-[#8E8E93]">
          暫無設定原幣持倉的外幣帳戶。可在「帳本 → 帳戶 → 新增／編輯」將幣種設為 USD、JPY、GBP 等並填入原幣結餘與買入匯率，即可追蹤即時市值與匯兌盈虧。
        </div>
      ) : (
        <div className="ios-card overflow-hidden">
          <div className="grid grid-cols-2 gap-3 border-b border-black/[0.06] bg-[#5856D6]/6 px-4 py-3 dark:border-white/[0.08] dark:bg-[#5E5CE6]/12">
            <div>
              <p className="text-[11px] text-[#8E8E93]">外幣組合即時估值</p>
              <p className="mt-0.5 text-[18px] font-bold tabular-nums text-[#1D1D1F] dark:text-white">
                {displayHkd(summary.totalLiveHkdCents, hideAmounts)}
              </p>
            </div>
            <div className="text-right">
              <p className="text-[11px] text-[#8E8E93]">累計匯兌損益</p>
              {summary.totalFxGainCents !== null ? (
                <p
                  className={`mt-0.5 text-[16px] font-bold tabular-nums ${
                    summary.totalFxGainCents >= 0
                      ? 'text-[#248A3D] dark:text-[#30D158]'
                      : 'text-[#D70015] dark:text-[#FF453A]'
                  }`}
                >
                  {summary.totalFxGainCents >= 0 ? '+' : ''}
                  {displayHkd(summary.totalFxGainCents, hideAmounts)}
                  {summary.totalFxGainPercent !== null
                    ? ` (${summary.totalFxGainPercent >= 0 ? '+' : ''}${summary.totalFxGainPercent}%)`
                    : ''}
                </p>
              ) : (
                <p className="mt-0.5 text-[13px] font-semibold text-[#8E8E93]">未填買入匯率</p>
              )}
            </div>
          </div>

          <div className="divide-y divide-black/[0.06] dark:divide-white/[0.08]">
            {summary.items.map((item) => {
              const info = getCurrencyInfo(item.currency);
              return (
                <div
                  key={item.accountId}
                  className="flex items-center justify-between gap-3 px-4 py-3"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[11px] bg-[#F2F2F7] text-[18px] dark:bg-[#2C2C2E]">
                      {info.flag}
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-[14px] font-semibold text-[#1D1D1F] dark:text-white">
                          {item.accountName}
                        </span>
                        <span className="shrink-0 rounded-md bg-[#5856D6]/12 px-1.5 py-0.5 text-[10px] font-semibold text-[#5856D6] dark:bg-[#5E5CE6]/22 dark:text-[#A5A4FF]">
                          {item.currency}
                        </span>
                      </div>
                      <p className="mt-0.5 text-[11px] tabular-nums text-[#8E8E93]">
                        原幣{' '}
                        {hideAmounts
                          ? `${info.symbol}••••`
                          : formatForeignAmount(item.foreignBalanceCents, item.currency)}
                        {' · '}現價 {item.liveRateToHkd.toFixed(item.liveRateToHkd < 0.2 ? 4 : 3)}
                        {item.costRateToHkd !== null
                          ? `（成本 ${item.costRateToHkd.toFixed(item.costRateToHkd < 0.2 ? 4 : 3)}）`
                          : ''}
                      </p>
                    </div>
                  </div>

                  <div className="shrink-0 text-right">
                    <p className="text-[14px] font-bold tabular-nums text-[#1D1D1F] dark:text-white">
                      {displayHkd(item.liveHkdValueCents, hideAmounts)}
                    </p>
                    {item.fxGainCents !== null && (
                      <p
                        className={`text-[10px] font-semibold tabular-nums ${
                          item.fxGainCents >= 0
                            ? 'text-[#248A3D] dark:text-[#30D158]'
                            : 'text-[#D70015] dark:text-[#FF453A]'
                        }`}
                      >
                        匯兌 {item.fxGainCents >= 0 ? '+' : ''}
                        {displayHkd(item.fxGainCents, hideAmounts, { hideZeroCents: true })}
                        {item.fxGainPercent !== null
                          ? ` (${item.fxGainPercent >= 0 ? '+' : ''}${item.fxGainPercent}%)`
                          : ''}
                      </p>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
