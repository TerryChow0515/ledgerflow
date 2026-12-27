import {
  getHkBillingCycleByOffset,
  getHkDateParts,
  isNonLiquidAssetSubType,
} from '@ledgerflow/shared';
import {
  isEntryEffectiveForBalance,
  toEpochMs,
  type LedgerVaultData,
} from './local-engine/vault-store';

export interface NetWorthTrendPoint {
  cycleOffset: number;
  cycleKey: string;
  shortLabel: string;
  liquidAssetsCents: number;
  nonLiquidAssetsCents: number;
  creditDebtCents: number;
  netLiquidCents: number;
  netWorthCents: number;
}

export interface NetWorthTrendReport {
  points: NetWorthTrendPoint[];
  currentNetWorthCents: number;
  currentLiquidCents: number;
  currentDebtCents: number;
  periodDeltaCents: number;
  periodDeltaPct: number | null;
  lastCycleDeltaCents: number;
}

/**
 * 純整數港仙計算過去 N 個出糧週期的「總淨資產／流動存款／信用卡欠款」成長走勢：
 * 自動相容 v7.8「現時餘額基準錨點（balanceAnchors）」，由現時已知實際餘額精準反推各期期末水位，
 * 避免因補錄舊月結單而令歷史月份出現失真負數斷崖。
 */
export function computeNetWorthTrend(
  vault: LedgerVaultData,
  options?: { months?: number; now?: Date },
): NetWorthTrendReport {
  const count = Math.max(3, Math.min(12, options?.months ?? 6));
  const now = options?.now ?? new Date();
  const payday = vault.budgetSettings.paydayOfMonth;

  const activePaymentAccounts = vault.accounts.filter(
    (a) => a.isActive && (a.kind === 'asset' || a.kind === 'liability'),
  );
  const anchorEntryIds = new Set(
    Object.values(vault.balanceAnchors ?? {}).map((a) => a.anchorEntryId),
  );

  // 預先擷取所有非錨點、非校準且已生效之分錄的毫秒時間與各戶口變動，避免重複計算校準差額與未來預定交易
  const todayHkKey = getHkDateParts(now).dateKey;
  const effectiveFlowEntries = vault.entries
    .filter(
      (e) =>
        !anchorEntryIds.has(e.id) &&
        e.txKind !== 'adjustment' &&
        isEntryEffectiveForBalance(e, todayHkKey),
    )
    .map((e) => ({
      ms: toEpochMs(e.occurredAt),
      lines: e.lines,
    }));

  const points: NetWorthTrendPoint[] = [];

  for (let offset = -(count - 1); offset <= 0; offset++) {
    const cycle = getHkBillingCycleByOffset(payday, offset, now);
    const cutoffMs = toEpochMs(cycle.endExclusiveIso);

    const postCutoffDeltaByAcc = new Map<string, number>();
    if (offset < 0) {
      for (const item of effectiveFlowEntries) {
        if (item.ms >= cutoffMs) {
          for (const line of item.lines) {
            postCutoffDeltaByAcc.set(
              line.accountId,
              (postCutoffDeltaByAcc.get(line.accountId) ?? 0) + line.deltaCents,
            );
          }
        }
      }
    }

    let liquidAssetsCents = 0;
    let nonLiquidAssetsCents = 0;
    let signedLiabilityCents = 0;
    let creditDebtCents = 0;

    for (const acc of activePaymentAccounts) {
      const balAtPoint =
        offset === 0
          ? acc.balanceCents
          : acc.balanceCents - (postCutoffDeltaByAcc.get(acc.id) ?? 0);

      if (acc.kind === 'asset') {
        if (isNonLiquidAssetSubType(acc.subType)) {
          nonLiquidAssetsCents += balAtPoint;
        } else {
          liquidAssetsCents += balAtPoint;
        }
      } else if (acc.kind === 'liability') {
        signedLiabilityCents += balAtPoint;
        creditDebtCents += Math.max(0, balAtPoint);
      }
    }

    const netLiquidCents = liquidAssetsCents - signedLiabilityCents;
    const netWorthCents = liquidAssetsCents + nonLiquidAssetsCents - signedLiabilityCents;
    const monthNum = Number(cycle.cycleKey.split('-')[1] ?? 1);

    points.push({
      cycleOffset: offset,
      cycleKey: cycle.cycleKey,
      shortLabel: `${monthNum}月`,
      liquidAssetsCents,
      nonLiquidAssetsCents,
      creditDebtCents,
      netLiquidCents,
      netWorthCents,
    });
  }

  const first = points[0]!;
  const latest = points[points.length - 1]!;
  const prev = points.length >= 2 ? points[points.length - 2]! : first;

  const periodDeltaCents = latest.netWorthCents - first.netWorthCents;
  const lastCycleDeltaCents = latest.netWorthCents - prev.netWorthCents;
  const periodDeltaPct =
    first.netWorthCents > 0
      ? Number(((periodDeltaCents / first.netWorthCents) * 100).toFixed(1))
      : null;

  return {
    points,
    currentNetWorthCents: latest.netWorthCents,
    currentLiquidCents: latest.liquidAssetsCents,
    currentDebtCents: latest.creditDebtCents,
    periodDeltaCents,
    periodDeltaPct,
    lastCycleDeltaCents,
  };
}
