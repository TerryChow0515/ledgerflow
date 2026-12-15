import { getHkDateKey, getHkDateParts } from '@ledgerflow/shared';
import type { LedgerVaultData } from './local-engine/vault-store';

export const HK_TAX_LIMITS = {
  BASIC_ALLOWANCE_CENTS: 13_200_000, // HK$132,000
  MARRIED_ALLOWANCE_CENTS: 26_400_000, // HK$264,000
  PARENT_ALLOWANCE_CENTS: 5_000_000, // HK$50,000 / 位（60歲以上基本供養）
  CHILD_ALLOWANCE_CENTS: 13_000_000, // HK$130,000 / 名
  MPF_CAP_CENTS: 1_800_000, // HK$18,000
  VHIS_CAP_CENTS: 800_000, // HK$8,000
  TVC_QDAP_CAP_CENTS: 6_000_000, // HK$60,000
  RENT_OR_MORTGAGE_CAP_CENTS: 10_000_000, // HK$100,000
  DEFAULT_REDUCTION_CAP_CENTS: 150_000, // HK$1,500（財政預算案退稅參考上限）
} as const;

export interface HkTaxVaultAutoScan {
  taxYearStart: number;
  taxYearLabel: string;
  startDate: string;
  endDate: string;
  detectedIncomeCents: number;
  detectedVhisCents: number;
  detectedTvcQdapCents: number;
  detectedRentCents: number;
  detectedDonationCents: number;
  matchedIncomeCount: number;
}

export interface HkSalariesTaxInput {
  annualIncomeCents: number;
  maritalStatus: 'single' | 'married';
  dependentParentsCount: number;
  childrenCount: number;
  mpfMandatoryCents: number;
  vhisCents: number;
  tvcQdapCents: number;
  rentOrMortgageCents: number;
  donationsCents: number;
  taxReductionCapCents?: number;
}

export interface HkSalariesTaxResult {
  annualIncomeCents: number;
  totalDeductionsCents: number;
  totalAllowancesCents: number;
  netIncomeAfterDeductionsCents: number;
  netChargeableIncomeCents: number;
  progressiveTaxCents: number;
  standardTaxCents: number;
  usedMethod: 'progressive' | 'standard';
  grossTaxCents: number;
  taxReductionAppliedCents: number;
  finalTaxCents: number;
  monthlyReserveCents: number;
  effectiveRatePct: number;
  marginalRatePct: number;
  unusedTvcQdapCents: number;
  unusedVhisCents: number;
  potentialExtraTaxSavingCents: number;
}

/** 取得目前香港課稅年度起始年（香港課稅年度為每年 4 月 1 日至翌年 3 月 31 日） */
export function getCurrentHkTaxYearStart(now = new Date()): number {
  const hk = getHkDateParts(now);
  return hk.month >= 4 ? hk.year : hk.year - 1;
}

export function formatHkTaxYearLabel(startYear: number): string {
  return `${startYear}/${String((startYear + 1) % 100).padStart(2, '0')}`;
}

/**
 * 自動掃描本機帳本內指定香港課稅年度（4月1日–翌年3月31日）的薪金收入與常見扣稅支出。
 */
export function extractTaxYearVaultSnapshot(
  vault: LedgerVaultData,
  taxYearStart: number,
): HkTaxVaultAutoScan {
  const startDate = `${taxYearStart}-04-01`;
  const endDate = `${taxYearStart + 1}-03-31`;

  let detectedIncomeCents = 0;
  let detectedVhisCents = 0;
  let detectedTvcQdapCents = 0;
  let detectedRentCents = 0;
  let detectedDonationCents = 0;
  let matchedIncomeCount = 0;

  for (const e of vault.entries) {
    if (e.excludeFromBudget) continue;
    const dk = getHkDateKey(e.occurredAt);
    if (dk < startDate || dk > endDate) continue;

    if (e.txKind === 'income') {
      detectedIncomeCents += e.amountCents;
      matchedIncomeCount += 1;
      continue;
    }

    if (e.txKind !== 'expense') continue;
    const text = [e.merchantName, e.note ?? '', ...(e.tags ?? [])].join(' ').toLowerCase();

    if (/vhis|自願醫保/.test(text)) {
      detectedVhisCents += e.amountCents;
    } else if (/tvc|qdap|扣稅年金|可扣稅自願|延期年金/.test(text)) {
      detectedTvcQdapCents += e.amountCents;
    } else if (/租金|交租|按揭利息|居所貸款/.test(text)) {
      detectedRentCents += e.amountCents;
    } else if (/捐款|慈善|公益金|紅十字|樂施會|宣明會|unicef|wwf/.test(text)) {
      detectedDonationCents += e.amountCents;
    }
  }

  return {
    taxYearStart,
    taxYearLabel: formatHkTaxYearLabel(taxYearStart),
    startDate,
    endDate,
    detectedIncomeCents,
    detectedVhisCents,
    detectedTvcQdapCents,
    detectedRentCents,
    detectedDonationCents,
    matchedIncomeCount,
  };
}

function computeProgressiveTax(netChargeableCents: number): {
  taxCents: number;
  marginalRatePct: number;
} {
  if (netChargeableCents <= 0) {
    return { taxCents: 0, marginalRatePct: 0 };
  }
  const bands: Array<{ limitCents: number; ratePct: number }> = [
    { limitCents: 5_000_000, ratePct: 2 },
    { limitCents: 5_000_000, ratePct: 6 },
    { limitCents: 5_000_000, ratePct: 10 },
    { limitCents: 5_000_000, ratePct: 14 },
  ];
  let remaining = netChargeableCents;
  let taxCents = 0;
  let marginalRatePct = 2;

  for (const band of bands) {
    if (remaining <= 0) break;
    const chunk = Math.min(remaining, band.limitCents);
    taxCents += Math.round((chunk * band.ratePct) / 100);
    remaining -= chunk;
    marginalRatePct = band.ratePct;
  }
  if (remaining > 0) {
    taxCents += Math.round((remaining * 17) / 100);
    marginalRatePct = 17;
  }
  return { taxCents, marginalRatePct };
}

function computeStandardRateTax(netIncomeCents: number): {
  taxCents: number;
  marginalRatePct: number;
} {
  if (netIncomeCents <= 0) return { taxCents: 0, marginalRatePct: 0 };
  const tier1Limit = 500_000_000; // HK$5,000,000
  if (netIncomeCents <= tier1Limit) {
    return { taxCents: Math.round((netIncomeCents * 15) / 100), marginalRatePct: 15 };
  }
  const t1 = Math.round((tier1Limit * 15) / 100);
  const t2 = Math.round(((netIncomeCents - tier1Limit) * 16) / 100);
  return { taxCents: t1 + t2, marginalRatePct: 16 };
}

function safeNonNegInt(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0;
}

function safeBoundedCount(value: number, max: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.min(max, Math.trunc(value))) : 0;
}

/**
 * 香港薪俸稅純整數港仙計算引擎（累進稅率 2/6/10/14/17% vs 兩級標準稅率 15%/16%，自動取較低者）。
 */
export function calculateHkSalariesTax(input: HkSalariesTaxInput): HkSalariesTaxResult {
  const annualIncomeCents = safeNonNegInt(input.annualIncomeCents);
  const mpf = Math.min(HK_TAX_LIMITS.MPF_CAP_CENTS, safeNonNegInt(input.mpfMandatoryCents));
  const vhis = Math.min(HK_TAX_LIMITS.VHIS_CAP_CENTS, safeNonNegInt(input.vhisCents));
  const tvcQdap = Math.min(HK_TAX_LIMITS.TVC_QDAP_CAP_CENTS, safeNonNegInt(input.tvcQdapCents));
  const rentOrMortgage = Math.min(
    HK_TAX_LIMITS.RENT_OR_MORTGAGE_CAP_CENTS,
    safeNonNegInt(input.rentOrMortgageCents),
  );
  const baseDeductions = mpf + vhis + tvcQdap + rentOrMortgage;
  const maxDonationCents = Math.round(Math.max(0, annualIncomeCents - baseDeductions) * 0.35);
  const rawDon = safeNonNegInt(input.donationsCents);
  const donations = rawDon >= 10_000 ? Math.min(rawDon, maxDonationCents) : 0; // 最低 HK$100

  const totalDeductionsCents = Math.min(annualIncomeCents, baseDeductions + donations);
  const netIncomeAfterDeductionsCents = Math.max(0, annualIncomeCents - totalDeductionsCents);

  const baseAllowance =
    input.maritalStatus === 'married'
      ? HK_TAX_LIMITS.MARRIED_ALLOWANCE_CENTS
      : HK_TAX_LIMITS.BASIC_ALLOWANCE_CENTS;
  const parentAllowance =
    safeBoundedCount(input.dependentParentsCount, 4) * HK_TAX_LIMITS.PARENT_ALLOWANCE_CENTS;
  const childAllowance =
    safeBoundedCount(input.childrenCount, 9) * HK_TAX_LIMITS.CHILD_ALLOWANCE_CENTS;
  const totalAllowancesCents = baseAllowance + parentAllowance + childAllowance;

  const netChargeableIncomeCents = Math.max(0, netIncomeAfterDeductionsCents - totalAllowancesCents);

  const prog = computeProgressiveTax(netChargeableIncomeCents);
  const std = computeStandardRateTax(netIncomeAfterDeductionsCents);
  const usedMethod: 'progressive' | 'standard' =
    prog.taxCents <= std.taxCents ? 'progressive' : 'standard';
  const grossTaxCents = usedMethod === 'progressive' ? prog.taxCents : std.taxCents;
  const marginalRatePct = usedMethod === 'progressive' ? prog.marginalRatePct : std.marginalRatePct;

  const reductionCap = safeNonNegInt(
    input.taxReductionCapCents ?? HK_TAX_LIMITS.DEFAULT_REDUCTION_CAP_CENTS,
  );
  const taxReductionAppliedCents = Math.min(grossTaxCents, reductionCap);
  const finalTaxCents = Math.max(0, grossTaxCents - taxReductionAppliedCents);
  const monthlyReserveCents = Math.ceil(finalTaxCents / 12);
  const effectiveRatePct =
    annualIncomeCents > 0 ? Number(((finalTaxCents / annualIncomeCents) * 100).toFixed(2)) : 0;

  const unusedTvcQdapCents = Math.max(0, HK_TAX_LIMITS.TVC_QDAP_CAP_CENTS - tvcQdap);
  const unusedVhisCents = Math.max(0, HK_TAX_LIMITS.VHIS_CAP_CENTS - vhis);
  // 估算把剩餘扣稅三寶額度用盡後實際可再慳稅額
  const withFullExtra =
    unusedTvcQdapCents + unusedVhisCents > 0 && finalTaxCents > 0
      ? (() => {
          const extra = unusedTvcQdapCents + unusedVhisCents;
          const nextNetIncome = Math.max(0, netIncomeAfterDeductionsCents - extra);
          const nextChargeable = Math.max(0, nextNetIncome - totalAllowancesCents);
          const nextGross = Math.min(
            computeProgressiveTax(nextChargeable).taxCents,
            computeStandardRateTax(nextNetIncome).taxCents,
          );
          const nextFinal = Math.max(0, nextGross - Math.min(nextGross, reductionCap));
          return Math.max(0, finalTaxCents - nextFinal);
        })()
      : 0;

  return {
    annualIncomeCents,
    totalDeductionsCents,
    totalAllowancesCents,
    netIncomeAfterDeductionsCents,
    netChargeableIncomeCents,
    progressiveTaxCents: prog.taxCents,
    standardTaxCents: std.taxCents,
    usedMethod,
    grossTaxCents,
    taxReductionAppliedCents,
    finalTaxCents,
    monthlyReserveCents,
    effectiveRatePct,
    marginalRatePct,
    unusedTvcQdapCents,
    unusedVhisCents,
    potentialExtraTaxSavingCents: withFullExtra,
  };
}
