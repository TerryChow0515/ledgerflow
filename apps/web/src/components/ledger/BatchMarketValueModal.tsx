import { useEffect, useMemo, useState } from 'react';
import { TrendingUp, X } from 'lucide-react';
import { EntityIcon } from '../EntityIcon';
import {
  centsToDecimalString,
  parseHkdStringToCents,
  type AccountDto,
} from '@ledgerflow/shared';
import { computeInvestmentPnL } from '../../lib/asset-portfolio';
import { localBatchUpdateMarketValues } from '../../lib/local-engine/vault-core';
import type { AssetPortfolioMeta } from '../../lib/local-engine/vault-store';
import { displayHkd, usePrivacyMode } from '../../lib/privacy';
import { ModalSheet } from '../ModalSheet';
import { PrivacyAmountInput } from '../PrivacyAmountInput';

interface BatchMarketValueModalProps {
  open: boolean;
  accounts: AccountDto[];
  assetMeta: Record<string, AssetPortfolioMeta> | undefined;
  onClose: () => void;
  onSuccess: () => void;
}

export function BatchMarketValueModal({
  open,
  accounts,
  assetMeta,
  onClose,
  onSuccess,
}: BatchMarketValueModalProps) {
  const [hideAmounts] = usePrivacyMode();
  const holdings = useMemo(
    () => accounts.filter((a) => a.kind === 'asset' && (a.subType === 'investment' || a.subType === 'mpf')),
    [accounts],
  );
  const [texts, setTexts] = useState<Record<string, string>>({});
  const [pctText, setPctText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setTexts(Object.fromEntries(holdings.map((h) => [h.id, centsToDecimalString(h.balanceCents)])));
    setPctText('');
    setError(null);
  }, [open, holdings]);

  const rows = holdings.map((h) => {
    let nextCents: number | null = null;
    try {
      nextCents = parseHkdStringToCents(texts[h.id] ?? '');
    } catch {
      nextCents = null;
    }
    const pnl = nextCents === null ? null : computeInvestmentPnL(nextCents, assetMeta?.[h.id]);
    return { account: h, nextCents, pnl, diff: nextCents === null ? null : nextCents - h.balanceCents };
  });
  const changed = rows.filter((r) => r.diff !== null && r.diff !== 0);
  const hasInvalid = rows.some((r) => r.nextCents === null || r.nextCents < 0);
  const totalDiff = changed.reduce((s, r) => s + (r.diff ?? 0), 0);

  function applyPercent() {
    const pct = Number(pctText);
    if (!Number.isFinite(pct) || pct <= -100 || pct > 1000) {
      setError('百分比必須介乎 -100% 至 1000%');
      return;
    }
    setError(null);
    setTexts(
      Object.fromEntries(
        holdings.map((h) => [h.id, centsToDecimalString(Math.round((h.balanceCents * (100 + pct)) / 100))]),
      ),
    );
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (busy || hasInvalid || changed.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      await localBatchUpdateMarketValues(
        changed.map((r) => ({ accountId: r.account.id, marketValueCents: r.nextCents! })),
      );
      onSuccess();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '批量更新失敗');
    } finally {
      setBusy(false);
    }
  }

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      ariaLabel="批量更新市值"
      panelClassName="max-h-[88vh] overflow-y-auto px-5 pb-5 pt-2.5 sm:pt-5 safe-bottom"
    >
      <div className="mb-3 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <TrendingUp className="h-5 w-5 text-[#007AFF] dark:text-[#0A84FF]" />
          <h2 className="text-[17px] font-bold text-[#1D1D1F] dark:text-white">批量更新市值</h2>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="關閉"
          className="flex h-10 w-10 items-center justify-center rounded-full bg-[#767680]/14 text-[#6E6E73] transition active:scale-95 dark:bg-[#767680]/28 dark:text-[#AEAEB2]"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <p className="mb-3 text-[11px] leading-relaxed text-[#8E8E93]">
        逐個填入最新市值（HKD），或用下方百分比一鍵全部調整。只會為有變動的戶口寫入「餘額校準」分錄，不計入收支預算。
      </p>

      <div className="mb-3 flex items-center gap-2 rounded-2xl bg-white p-2.5 dark:bg-[#2C2C2E]">
        <span className="shrink-0 text-[12px] font-medium text-[#6E6E73] dark:text-[#98989D]">全部按</span>
        <input
          type="text"
          inputMode="decimal"
          value={pctText}
          onChange={(e) => setPctText(e.target.value)}
          placeholder="例如 3.5 或 -2"
          className="min-w-0 flex-1 rounded-xl border border-black/[0.08] bg-white px-2.5 py-1.5 text-[13px] tabular-nums text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#1C1C1E] dark:text-white"
        />
        <span className="shrink-0 text-[12px] text-[#6E6E73] dark:text-[#98989D]">%</span>
        <button
          type="button"
          onClick={applyPercent}
          disabled={!pctText.trim()}
          className="lf-accent-soft shrink-0 rounded-full px-3 py-1.5 text-[12px] font-semibold disabled:opacity-45"
        >
          套用
        </button>
      </div>

      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-2.5">
        {rows.map(({ account, nextCents, pnl, diff }) => (
          <div key={account.id} className="rounded-2xl bg-white p-3 dark:bg-[#2C2C2E]">
            <div className="flex items-center justify-between gap-2">
              <p className="flex min-w-0 items-center gap-1.5 truncate text-[13px] font-semibold text-[#1D1D1F] dark:text-white">
                <EntityIcon icon={account.icon} size={14} className="lf-accent-text" />
                <span className="truncate">{account.name}</span>
              </p>
              <p className="shrink-0 text-[11px] tabular-nums text-[#8E8E93]">
                帳面 {displayHkd(account.balanceCents, hideAmounts)}
              </p>
            </div>
            <PrivacyAmountInput
              hideAmounts={hideAmounts}
              type="text"
              inputMode="decimal"
              value={texts[account.id] ?? ''}
              onChange={(e) => setTexts((prev) => ({ ...prev, [account.id]: e.target.value }))}
              aria-label={`${account.name} 新市值`}
              className="mt-2 w-full rounded-xl border border-black/[0.08] bg-white px-3 py-2 text-[16px] font-bold tabular-nums text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#1C1C1E] dark:text-white"
            />
            <p className="mt-1.5 text-[11px] tabular-nums text-[#8E8E93]">
              {nextCents === null || nextCents < 0 ? (
                <span className="text-[#FF3B30] dark:text-[#FF453A]">金額格式無效</span>
              ) : (
                <>
                  變動{' '}
                  <span
                    className={
                      diff === 0
                        ? ''
                        : (diff ?? 0) > 0
                          ? 'text-[#248A3D] dark:text-[#30D158]'
                          : 'text-[#D70015] dark:text-[#FF453A]'
                    }
                  >
                    {displayHkd(diff ?? 0, hideAmounts, { showSign: true })}
                  </span>
                  {pnl?.gainPercent !== null && pnl?.gainPercent !== undefined
                    ? hideAmounts
                      ? ' · 相對成本 ••%'
                      : ` · 相對成本 ${pnl.gainPercent >= 0 ? '+' : ''}${pnl.gainPercent}%`
                    : ''}
                </>
              )}
            </p>
          </div>
        ))}

        {holdings.length === 0 && (
          <p className="rounded-2xl bg-white p-4 text-center text-[12px] text-[#8E8E93] dark:bg-[#2C2C2E]">
            未有股票／ETF／強積金戶口。
          </p>
        )}

        {error && <p className="text-[12px] text-[#FF3B30] dark:text-[#FF453A]">{error}</p>}

        <button
          type="submit"
          disabled={busy || hasInvalid || changed.length === 0}
          className="lf-accent-bg w-full rounded-[12px] py-3 text-[14px] font-semibold transition active:opacity-80 disabled:opacity-45"
        >
          {busy
            ? '更新中...'
            : changed.length === 0
              ? '未有變動'
              : `套用 ${changed.length} 個戶口（總變動 ${displayHkd(totalDiff, hideAmounts, { showSign: true })}）`}
        </button>
      </form>
    </ModalSheet>
  );
}
