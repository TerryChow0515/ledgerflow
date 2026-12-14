import {
  DEFAULT_FX_RATES_TO_HKD,
  getCurrencyInfo,
  type AccountDto,
} from '@ledgerflow/shared';
import type { AssetPortfolioMeta } from './local-engine/vault-store';

export interface ForeignAccountValuation {
  accountId: string;
  accountName: string;
  accountIcon: string;
  accountKind: 'asset' | 'liability';
  currency: string;
  /** 原幣餘額（整數分） */
  foreignBalanceCents: number;
  /** 1 單位外幣兌 HKD 的即時／參考匯率 */
  liveRateToHkd: number;
  /** 按即時匯率折合的港幣市值（港幣分） */
  liveHkdValueCents: number;
  /** 帳面港幣餘額（港幣分） */
  bookHkdCents: number;
  /** 市值與帳面差額（港幣分，正數代表市值高於帳面） */
  marketDeltaFromBookCents: number;
  /** 平均買入成本匯率（1 單位外幣兌 HKD） */
  costRateToHkd: number | null;
  /** 按買入匯率計的港幣成本（港幣分） */
  costHkdCents: number | null;
  /** 未實現匯兌盈虧（港幣分） */
  fxGainCents: number | null;
  /** 未實現匯兌盈虧百分比（如 +2.4 / -1.8） */
  fxGainPercent: number | null;
}

export interface MultiCurrencyPortfolioSummary {
  items: ForeignAccountValuation[];
  totalLiveHkdCents: number;
  totalCostHkdCents: number | null;
  totalFxGainCents: number | null;
  totalFxGainPercent: number | null;
}

export function resolveLiveRateToHkd(
  currency: string,
  ratesToHkd?: Record<string, number> | null,
): number {
  const code = currency.trim().toUpperCase();
  if (code === 'HKD') return 1;
  const live = ratesToHkd?.[code];
  if (typeof live === 'number' && Number.isFinite(live) && live > 0) {
    return live;
  }
  const fallback = DEFAULT_FX_RATES_TO_HKD[code];
  if (typeof fallback === 'number' && Number.isFinite(fallback) && fallback > 0) {
    return fallback;
  }
  return getCurrencyInfo(code).defaultRateToHkd;
}

/**
 * 計算單一外幣帳戶的即時港幣市值與匯兌損益（純整數分換算）。
 */
export function computeForeignAccountValuation(
  account: AccountDto,
  meta: AssetPortfolioMeta | null | undefined,
  ratesToHkd?: Record<string, number> | null,
): ForeignAccountValuation | null {
  const code = (account.currency || 'HKD').trim().toUpperCase();
  if (code === 'HKD') return null;

  const liveRateToHkd = resolveLiveRateToHkd(code, ratesToHkd);
  const foreignBalanceCents =
    typeof meta?.foreignBalanceCents === 'number' && Number.isFinite(meta.foreignBalanceCents)
      ? Math.round(meta.foreignBalanceCents)
      : null;

  if (foreignBalanceCents === null) {
    return null;
  }

  const liveHkdValueCents = Math.round(foreignBalanceCents * liveRateToHkd);
  const bookHkdCents = account.balanceCents;
  const marketDeltaFromBookCents = liveHkdValueCents - bookHkdCents;

  const costRateToHkd =
    typeof meta?.fxCostRateToHkd === 'number' &&
    Number.isFinite(meta.fxCostRateToHkd) &&
    meta.fxCostRateToHkd > 0
      ? meta.fxCostRateToHkd
      : null;

  let costHkdCents: number | null = null;
  let fxGainCents: number | null = null;
  let fxGainPercent: number | null = null;

  if (costRateToHkd !== null && foreignBalanceCents !== 0) {
    costHkdCents = Math.round(foreignBalanceCents * costRateToHkd);
    // 對於負債帳戶（例如外幣信用卡），匯率下跌反而減輕還款負擔
    const rawDiff = liveHkdValueCents - costHkdCents;
    fxGainCents = account.kind === 'liability' ? -rawDiff : rawDiff;
    if (Math.abs(costHkdCents) > 0) {
      fxGainPercent = Number(((fxGainCents / Math.abs(costHkdCents)) * 100).toFixed(2));
    }
  }

  return {
    accountId: account.id,
    accountName: account.name,
    accountIcon: account.icon || getCurrencyInfo(code).flag,
    accountKind: account.kind === 'liability' ? 'liability' : 'asset',
    currency: code,
    foreignBalanceCents,
    liveRateToHkd,
    liveHkdValueCents,
    bookHkdCents,
    marketDeltaFromBookCents,
    costRateToHkd,
    costHkdCents,
    fxGainCents,
    fxGainPercent,
  };
}

/**
 * 彙總帳本中所有啟用中的外幣持倉帳戶之總港幣市值與累計匯兌損益。
 */
export function computeMultiCurrencyPortfolioSummary(
  accounts: AccountDto[],
  assetMeta: Record<string, AssetPortfolioMeta> | undefined,
  ratesToHkd?: Record<string, number> | null,
): MultiCurrencyPortfolioSummary {
  const items: ForeignAccountValuation[] = [];
  for (const acc of accounts) {
    if (!acc.isActive) continue;
    if (acc.kind !== 'asset' && acc.kind !== 'liability') continue;
    const val = computeForeignAccountValuation(acc, assetMeta?.[acc.id], ratesToHkd);
    if (val) items.push(val);
  }

  items.sort((a, b) => Math.abs(b.liveHkdValueCents) - Math.abs(a.liveHkdValueCents));

  let totalLiveHkdCents = 0;
  let totalCostHkdCents = 0;
  let totalFxGainCents = 0;
  let hasCostBasis = false;

  for (const item of items) {
    const signedLive = item.accountKind === 'liability' ? -item.liveHkdValueCents : item.liveHkdValueCents;
    totalLiveHkdCents += signedLive;
    if (item.costHkdCents !== null && item.fxGainCents !== null) {
      hasCostBasis = true;
      totalCostHkdCents += Math.abs(item.costHkdCents);
      totalFxGainCents += item.fxGainCents;
    }
  }

  return {
    items,
    totalLiveHkdCents,
    totalCostHkdCents: hasCostBasis ? totalCostHkdCents : null,
    totalFxGainCents: hasCostBasis ? totalFxGainCents : null,
    totalFxGainPercent:
      hasCostBasis && totalCostHkdCents > 0
        ? Number(((totalFxGainCents / totalCostHkdCents) * 100).toFixed(2))
        : null,
  };
}
