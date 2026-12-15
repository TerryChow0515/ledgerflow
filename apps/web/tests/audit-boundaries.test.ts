import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  centsToDecimalString,
  convertForeignCentsToHkdCents,
  DEFAULT_FX_RATES_TO_HKD,
  floorDivInt,
  formatHkd,
  fromHkDateTimeLocalValue,
  getHkBillingCycle,
  getHkBillingCycleByOffset,
  getHkDateKey,
  getHkMonthRangeIso,
  getNextMonthlyDayCountdown,
  isIncreaseOverPercent,
  manualTransactionSchema,
  parseHkdStringToCents,
  resolveBillingCycleDueDateKey,
  toSafeCents,
  type AccountDto,
} from '@ledgerflow/shared';

const lsMap = new Map<string, string>();

vi.stubGlobal('window', {
  localStorage: {
    getItem: (k: string) => (lsMap.has(k) ? lsMap.get(k)! : null),
    setItem: (k: string, v: string) => void lsMap.set(k, v),
    removeItem: (k: string) => void lsMap.delete(k),
    clear: () => void lsMap.clear(),
  },
  addEventListener: vi.fn(),
  removeEventListener: vi.fn(),
  dispatchEvent: vi.fn(),
  setTimeout: ((...args: Parameters<typeof setTimeout>) =>
    globalThis.setTimeout(...args)) as typeof setTimeout,
  clearTimeout: ((id: ReturnType<typeof setTimeout>) =>
    globalThis.clearTimeout(id)) as typeof clearTimeout,
});

import {
  localBatchTransactions,
  localBatchUpdateMarketValues,
  localCreateAccount,
  localCreateInstallmentPlan,
  localCreateManualTransaction,
  localDeleteTransaction,
  localPostNextInstallment,
  localReconcileAccount,
  localRestoreTrashedEntry,
  localSettleMaturedTimeDeposit,
  localUpdateTransaction,
} from '../src/lib/local-engine/vault-core';
import {
  computeLocalAnalytics,
  computeLocalAnnualSummary,
  computeLocalDashboardSummary,
  fetchLocalLedger,
} from '../src/lib/local-engine/vault-analytics';
import { parseCsvDateToUtcIso } from '../src/lib/local-engine/vault-data';
import {
  createStarterVault,
  loadVault,
  resetVaultCacheForTesting,
  saveVault,
  type InstallmentPlanRecord,
} from '../src/lib/local-engine/vault-store';
import {
  computeInstallmentPlanProgress,
  computeInstallmentsPortfolioSummary,
  getInstallmentAmountCents,
} from '../src/lib/installment-plans';
import {
  calculateHkSalariesTax,
  extractTaxYearVaultSnapshot,
  getCurrentHkTaxYearStart,
  HK_TAX_LIMITS,
} from '../src/lib/hk-tax-estimator';
import {
  computeForeignAccountValuation,
  computeMultiCurrencyPortfolioSummary,
  resolveLiveRateToHkd,
} from '../src/lib/fx-portfolio';
import { parseHkBankStatementLines } from '../src/lib/pdf-statement';
import { mergeDivergentVaults } from '../src/lib/google-drive';
import { inspectVaultIntegritySync, repairVaultHealth } from '../src/lib/vault-health';

function makeTaxInput(overrides: Partial<Parameters<typeof calculateHkSalariesTax>[0]> = {}) {
  return {
    annualIncomeCents: 0,
    maritalStatus: 'single' as const,
    dependentParentsCount: 0,
    childrenCount: 0,
    mpfMandatoryCents: 0,
    vhisCents: 0,
    tvcQdapCents: 0,
    rentOrMortgageCents: 0,
    donationsCents: 0,
    taxReductionCapCents: 0,
    ...overrides,
  };
}

describe('R2 邊界與極端條件審計（Boundary & Edge-Case Audit）', () => {
  beforeEach(async () => {
    lsMap.clear();
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(), { silentSync: true, bumpRevision: false });
  });

  describe('1. 複式記帳與整數港仙不變量（Double-Entry & Integer Cents）', () => {
    it('parseHkdStringToCents / toSafeCents 嚴格處理極端金額、小數四捨五入與非法輸入', () => {
      expect(parseHkdStringToCents('0')).toBe(0);
      expect(parseHkdStringToCents('0.01')).toBe(1);
      expect(parseHkdStringToCents('HK$1,234.50')).toBe(123_450);
      expect(parseHkdStringToCents('９９９９９９９９９．９９元')).toBe(99_999_999_999);
      expect(parseHkdStringToCents('-45.5')).toBe(-4_550);
      expect(parseHkdStringToCents('3.3333')).toBe(333);
      expect(parseHkdStringToCents('3.335')).toBe(334);
      expect(parseHkdStringToCents('9.999')).toBe(1_000);
      expect(centsToDecimalString(-123_450)).toBe('-1234.50');
      expect(toSafeCents(9_999_999_999_99n)).toBe(999_999_999_999);

      // 非法／溢位／浮點／科學記號必須拋錯
      for (const bad of ['', '   ', 'abc', '1e5', '12.34.56', '99999999999999']) {
        expect(() => parseHkdStringToCents(bad)).toThrow();
      }
      expect(() => parseHkdStringToCents(Number.NaN)).toThrow();
      expect(() => parseHkdStringToCents(Number.POSITIVE_INFINITY)).toThrow();
      expect(() => parseHkdStringToCents(1e21)).toThrow();
      expect(() => toSafeCents(1.5)).toThrow();
      expect(() => toSafeCents(Number.MAX_SAFE_INTEGER + 1)).toThrow();
      expect(() => toSafeCents(BigInt(Number.MAX_SAFE_INTEGER) + 2n)).toThrow();
    });

    it('floorDivInt / isIncreaseOverPercent（BigInt 與負數邊界）與零寬空白／科學記號清洗', () => {
      // 零寬空白（ZWSP / ZWNJ / ZWJ / BOM / NBSP / 全形空白）清洗
      expect(parseHkdStringToCents('HK$\u200B1,2\u200C34.\u200D5\uFEFF0\u00A0\u3000')).toBe(123_450);
      expect(parseHkdStringToCents('\u200B-88.5元')).toBe(-8_850);
      expect(formatHkd(-123_450, { showSign: true })).toBe('-HK$1,234.50');
      expect(formatHkd(5_000, { showPrefix: false, hideZeroCents: true, showSign: true })).toBe('+$50');

      // 科學記號字串一律拒絕（含正負指數與小數）
      for (const sci of ['1e5', '1.5E+3', '-2e-1', '.5e2', '1e-7']) {
        expect(() => parseHkdStringToCents(sci)).toThrow();
      }
      expect(() => parseHkdStringToCents(1e20)).toThrow();

      // floorDivInt 負數向下取整與分母邊界
      expect(floorDivInt(101, 2)).toBe(50);
      expect(floorDivInt(-101, 2)).toBe(-51);
      expect(floorDivInt(-1, 2)).toBe(-1);
      expect(floorDivInt(0, 5)).toBe(0);
      expect(floorDivInt(Number.MAX_SAFE_INTEGER, 1)).toBe(Number.MAX_SAFE_INTEGER);
      expect(() => floorDivInt(10, 0)).toThrow();
      expect(() => floorDivInt(10, -2)).toThrow();
      expect(() => floorDivInt(1.5, 2)).toThrow();

      // isIncreaseOverPercent：BigInt 大數精度與零／負數邊界
      expect(isIncreaseOverPercent(105, 100, 5)).toBe(false); // 剛好 5% 不算「超過」
      expect(isIncreaseOverPercent(106, 100, 5)).toBe(true);
      expect(isIncreaseOverPercent(10_000_000_000_000, 9_000_000_000_000, 10)).toBe(true);
      expect(isIncreaseOverPercent(9_900_000_000_000, 9_000_000_000_000, 10)).toBe(false);
      expect(isIncreaseOverPercent(500, 0, 5)).toBe(false);
      expect(isIncreaseOverPercent(500, -100, 5)).toBe(false);
      expect(isIncreaseOverPercent(-100, 100, 5)).toBe(false);
      expect(isIncreaseOverPercent(81, 100, -20)).toBe(true);
    });

    it('vault-analytics：非流動資產排除、信用卡超付淨值差異、pacing／cycleOffset／excludeFromBudget 與分頁彙總', async () => {
      const v0 = await loadVault();
      const bank = v0.accounts.find((a) => a.kind === 'asset' && a.subType === 'bank')!;
      const card = v0.accounts.find((a) => a.kind === 'liability')!;
      const food = v0.accounts.find((a) => a.kind === 'expense' && a.name === '餐飲')!;
      const transport = v0.accounts.find((a) => a.kind === 'expense' && a.name === '交通')!;

      const { account: tdAcc } = await localCreateAccount({
        name: '定期測試',
        kind: 'asset',
        subType: 'time_deposit',
        currency: 'HKD',
        initialBalanceCents: 100_000,
      });
      const { account: invAcc } = await localCreateAccount({
        name: '投資測試',
        kind: 'asset',
        subType: 'investment',
        currency: 'HKD',
        initialBalanceCents: 200_000,
      });
      const { account: mpfAcc } = await localCreateAccount({
        name: 'MPF測試',
        kind: 'asset',
        subType: 'mpf',
        currency: 'HKD',
        initialBalanceCents: 300_000,
      });
      expect([tdAcc.subType, invAcc.subType, mpfAcc.subType]).toEqual([
        'time_deposit',
        'investment',
        'mpf',
      ]);

      // 使用固定基準時間（2026-12-10 HK，payday=7 -> 2026-12 週期 2026-12-07..2027-01-06，已過 4 天）
      const now = new Date('2026-12-10T04:00:00Z');
      const curCycle = getHkBillingCycle(7, now);
      const prevCycle = getHkBillingCycleByOffset(7, -1, now);

      // 銀行存入 HK$10,000，並超付信用卡 HK$200（令信用卡餘額為 -20_000）
      await localCreateManualTransaction({
        txKind: 'income',
        merchantName: '十二月出糧',
        amountCents: 1_000_000,
        accountId: bank.id,
        occurredAt: curCycle.startIso,
        originalCurrency: 'HKD',
        fxRate: 1,
        excludeFromBudget: false,
        isRecurring: false,
      });
      await localCreateManualTransaction({
        txKind: 'transfer',
        merchantName: '信用卡溢繳測試',
        amountCents: 20_000,
        accountId: bank.id,
        counterAccountId: card.id,
        occurredAt: curCycle.startIso,
        originalCurrency: 'HKD',
        fxRate: 1,
        excludeFromBudget: false,
        isRecurring: false,
      });

      // 本週期支出 + 退款 + 不計預算支出
      await localCreateManualTransaction({
        txKind: 'expense',
        merchantName: '本週期聚餐',
        amountCents: 50_000,
        accountId: bank.id,
        expenseAccountId: food.id,
        occurredAt: '2026-12-08T04:00:00Z',
        originalCurrency: 'HKD',
        fxRate: 1,
        excludeFromBudget: false,
        isRecurring: false,
        tags: ['飯局'],
      });
      await localCreateManualTransaction({
        txKind: 'refund',
        merchantName: '本週期退款',
        amountCents: 10_000,
        accountId: bank.id,
        expenseAccountId: food.id,
        occurredAt: '2026-12-09T04:00:00Z',
        originalCurrency: 'HKD',
        fxRate: 1,
        excludeFromBudget: false,
        isRecurring: false,
      });
      await localCreateManualTransaction({
        txKind: 'expense',
        merchantName: '大額排除預算項',
        amountCents: 400_000,
        accountId: bank.id,
        expenseAccountId: transport.id,
        occurredAt: '2026-12-09T05:00:00Z',
        originalCurrency: 'HKD',
        fxRate: 1,
        excludeFromBudget: true,
        isRecurring: false,
      });

      // 1) computeLocalDashboardSummary：非流動資產排除於 liquid / safeToSpend 但計入 totalNetWorth
      const dash = await computeLocalDashboardSummary(now);
      expect(dash.safeToSpend.liquidAssetsCents).toBe(1_000_000 - 20_000 - 50_000 + 10_000 - 400_000);
      expect(dash.safeToSpend.nonLiquidAssetsCents).toBe(600_000);
      expect(dash.safeToSpend.creditDebtCents).toBe(0);
      expect(dash.pacing.netVariableSpendCents).toBe(40_000); // 50,000 - 10,000，已排除 400,000
      expect(['healthy', 'caution', 'fast']).toContain(dash.pacing.status);

      // [v4.2 FIX: AUD-R2-04] 信用卡溢繳（負負債 -20,000）時，儀表板、帳本與年度總覽之淨資產口徑 100% 一致
      const annual = await computeLocalAnnualSummary(0, now);
      expect(annual.currentNetWorthCents).toBe(dash.safeToSpend.totalNetWorthCents);

      // 2) computeLocalAnalytics：上期 0 支出 -> expenseDeltaPercent === null，且支援 cycleOffset
      const analyticsCur = await computeLocalAnalytics(0, now);
      expect(analyticsCur.totalExpenseCents).toBe(40_000);
      expect(analyticsCur.totalIncomeCents).toBe(1_000_000);
      expect(analyticsCur.prevCycleExpenseCents).toBe(0);
      expect(analyticsCur.expenseDeltaPercent).toBeNull();

      // 加入上一週期支出後驗證 cycleOffset = -1 與跨期對比
      await localCreateManualTransaction({
        txKind: 'expense',
        merchantName: '上週期交通',
        amountCents: 20_000,
        accountId: bank.id,
        expenseAccountId: transport.id,
        occurredAt: prevCycle.startIso,
        originalCurrency: 'HKD',
        fxRate: 1,
        excludeFromBudget: false,
        isRecurring: false,
      });
      const analyticsPrev = await computeLocalAnalytics(-1, now);
      expect(analyticsPrev.totalExpenseCents).toBe(20_000);
      const analyticsWithPrev = await computeLocalAnalytics(0, now);
      expect(analyticsWithPrev.prevCycleExpenseCents).toBe(20_000);
      expect(analyticsWithPrev.expenseDeltaPercent).toBe(100);

      // 3) fetchLocalLedger：搜尋、多重篩選與分頁 limit/offset 不影響全量 filteredSummary
      const paged = await fetchLocalLedger({
        accountId: bank.id,
        excludeFromBudget: false,
        dateFrom: curCycle.startHkDate,
        dateTo: curCycle.endHkDate,
        limit: 1,
        offset: 1,
      });
      expect(paged.entries).toHaveLength(1);
      expect(paged.totalCount).toBe(4);
      expect(paged.filteredSummary).toEqual({
        expenseCents: 50_000,
        incomeCents: 1_000_000,
        refundCents: 10_000,
        netCents: 1_000_000 + 10_000 - 50_000,
      });

      const tagSearch = await fetchLocalLedger({ q: '聚餐', tag: '飯局', categoryId: food.id });
      expect(tagSearch.totalCount).toBe(1);
      expect(tagSearch.entries[0]?.merchantName).toBe('本週期聚餐');
    });

    it('全交易類型（支出／拆帳／退款／收入／轉帳／還卡數／校準／定期結算）維持試算表借貸平衡與精確整數餘額', async () => {
      const v0 = await loadVault();
      const bank = v0.accounts.find((a) => a.kind === 'asset' && a.subType === 'bank')!;
      const cash = v0.accounts.find((a) => a.name === '現金')!;
      const card = v0.accounts.find((a) => a.kind === 'liability')!;
      const food = v0.accounts.find((a) => a.kind === 'expense' && a.name === '餐飲')!;
      const transport = v0.accounts.find((a) => a.kind === 'expense' && a.name === '交通')!;

      const { account: tdAcc } = await localCreateAccount({
        name: '半年港元定期',
        kind: 'asset',
        subType: 'time_deposit',
        currency: 'HKD',
        initialBalanceCents: 10_000_000,
      });

      // 1. 收入（出糧 HK$50,000）
      await localCreateManualTransaction({
        txKind: 'income',
        merchantName: '月薪',
        amountCents: 5_000_000,
        accountId: bank.id,
        originalCurrency: 'HKD',
        fxRate: 1,
        excludeFromBudget: false,
        isRecurring: false,
      });

      // 2. 一般支出（最小單位 1 港仙）與大額信用卡消費
      await localCreateManualTransaction({
        txKind: 'expense',
        merchantName: '1仙測試',
        amountCents: 1,
        accountId: cash.id,
        expenseAccountId: food.id,
        originalCurrency: 'HKD',
        fxRate: 1,
        excludeFromBudget: false,
        isRecurring: false,
      });
      await localCreateManualTransaction({
        txKind: 'expense',
        merchantName: '大額機票',
        amountCents: 1_234_567,
        accountId: card.id,
        expenseAccountId: transport.id,
        originalCurrency: 'HKD',
        fxRate: 1,
        excludeFromBudget: false,
        isRecurring: false,
      });

      // 3. 拆帳支出 & 拆帳退款
      await localCreateManualTransaction({
        txKind: 'expense',
        merchantName: '超市拆帳',
        amountCents: 10_000,
        accountId: card.id,
        originalCurrency: 'HKD',
        fxRate: 1,
        excludeFromBudget: false,
        isRecurring: false,
        splits: [
          { expenseAccountId: food.id, amountCents: 6_667 },
          { expenseAccountId: transport.id, amountCents: 3_333 },
        ],
      });
      await localCreateManualTransaction({
        txKind: 'refund',
        merchantName: '部分退款',
        amountCents: 3_333,
        accountId: card.id,
        expenseAccountId: transport.id,
        originalCurrency: 'HKD',
        fxRate: 1,
        excludeFromBudget: false,
        isRecurring: false,
      });

      // 4. 資產對資產轉帳 & 銀行還卡數
      await localCreateManualTransaction({
        txKind: 'transfer',
        merchantName: '提款',
        amountCents: 200_000,
        accountId: bank.id,
        counterAccountId: cash.id,
        originalCurrency: 'HKD',
        fxRate: 1,
        excludeFromBudget: false,
        isRecurring: false,
      });
      await localCreateManualTransaction({
        txKind: 'transfer',
        merchantName: '繳付卡數',
        amountCents: 500_000,
        accountId: bank.id,
        counterAccountId: card.id,
        originalCurrency: 'HKD',
        fxRate: 1,
        excludeFromBudget: false,
        isRecurring: false,
      });

      // 5. 餘額校準 + 定期存款到期結算
      await localReconcileAccount(cash.id, {
        actualBalanceCents: 250_000,
        mode: 'adjustment',
        note: '銀包實盤校準',
      });
      await localSettleMaturedTimeDeposit({
        timeDepositAccountId: tdAcc.id,
        targetBankAccountId: bank.id,
        interestCents: 185_000,
      });

      const vault = await loadVault();
      const health = inspectVaultIntegritySync(vault, 0);
      expect(health.status).toBe('healthy');
      expect(health.unbalancedEntriesCount).toBe(0);
      expect(health.balanceDriftAccountsCount).toBe(0);

      for (const e of vault.entries) {
        let debit = 0;
        let credit = 0;
        for (const l of e.lines) {
          expect(Number.isSafeInteger(l.deltaCents)).toBe(true);
          if (l.side === 'debit') debit += Math.abs(l.deltaCents);
          else credit += Math.abs(l.deltaCents);
        }
        expect(debit).toBe(credit);
      }
      for (const a of vault.accounts) {
        expect(Number.isSafeInteger(a.balanceCents)).toBe(true);
      }

      // 驗證定期結算後本金歸零、銀行收到本金 + 利息
      const tdAfter = vault.accounts.find((a) => a.id === tdAcc.id)!;
      const bankAfter = vault.accounts.find((a) => a.id === bank.id)!;
      expect(tdAfter.balanceCents).toBe(0);
      expect(bankAfter.balanceCents).toBe(5_000_000 - 200_000 - 500_000 + 10_000_000 + 185_000);
    });
  });

  describe('2. 拆帳與部分轉帳編輯防護（DE-04 Guards）與冪等防重', () => {
    it('攔截破壞拆帳總額、保留部分轉帳另一側帳戶、禁止編輯校準分錄與冪等去重', async () => {
      const vault = await loadVault();
      const bank = vault.accounts.find((a) => a.kind === 'asset' && a.subType === 'bank')!;
      const cash = vault.accounts.find((a) => a.name === '現金')!;
      const card = vault.accounts.find((a) => a.kind === 'liability')!;
      const food = vault.accounts.find((a) => a.kind === 'expense' && a.name === '餐飲')!;
      const transport = vault.accounts.find((a) => a.kind === 'expense' && a.name === '交通')!;

      // 建立拆帳交易
      const { entry: splitEntry } = await localCreateManualTransaction({
        txKind: 'expense',
        merchantName: '飯局拆帳',
        amountCents: 30_000,
        accountId: cash.id,
        originalCurrency: 'HKD',
        fxRate: 1,
        excludeFromBudget: false,
        isRecurring: false,
        splits: [
          { expenseAccountId: food.id, amountCents: 20_000 },
          { expenseAccountId: transport.id, amountCents: 10_000 },
        ],
      });

      // 只改總額而不提供新 splits -> 必須拒絕
      await expect(
        localUpdateTransaction(splitEntry.id, { amountCents: 40_000 }),
      ).rejects.toThrow('請同步更新拆帳明細金額');

      // 新 splits 總和不等於 amountCents -> 必須拒絕
      await expect(
        localUpdateTransaction(splitEntry.id, {
          amountCents: 40_000,
          splits: [
            { expenseAccountId: food.id, amountCents: 20_000 },
            { expenseAccountId: transport.id, amountCents: 15_000 },
          ],
        }),
      ).rejects.toThrow('拆帳金額總和必須等於交易總金額');

      // 只改備註 -> 完整保留拆帳分錄
      const { entry: updatedSplit } = await localUpdateTransaction(splitEntry.id, {
        note: '只更新備註',
      });
      expect(updatedSplit.isSplit).toBe(true);
      expect(updatedSplit.lines).toHaveLength(3);

      // 建立轉帳（銀行 -> 現金）
      const { entry: txTransfer } = await localCreateManualTransaction({
        txKind: 'transfer',
        merchantName: '銀行轉現金',
        amountCents: 50_000,
        accountId: bank.id,
        counterAccountId: cash.id,
        originalCurrency: 'HKD',
        fxRate: 1,
        excludeFromBudget: false,
        isRecurring: false,
      });

      // 只改轉入帳戶為信用卡 -> 保留原轉出帳戶（bank）
      const { entry: partialTransfer } = await localUpdateTransaction(txTransfer.id, {
        counterAccountId: card.id,
      });
      expect(partialTransfer.lines.find((l) => l.side === 'credit')?.accountId).toBe(bank.id);
      expect(partialTransfer.lines.find((l) => l.side === 'debit')?.accountId).toBe(card.id);

      // 嘗試將轉出改為與轉入相同 -> 必須拒絕
      await expect(
        localUpdateTransaction(txTransfer.id, { accountId: card.id }),
      ).rejects.toThrow('不可為空或與來源帳戶相同');

      // 校準分錄不可直接編輯
      const rec = await localReconcileAccount(cash.id, { actualBalanceCents: 99_900, mode: 'adjustment' });
      expect(rec.entry).not.toBeNull();
      await expect(
        localUpdateTransaction(rec.entry!.id, { merchantName: '篡改校準' }),
      ).rejects.toThrow('校準分錄僅支援刪除，不可直接編輯');

      // 冪等 clientDedupeKey 防重複寫入
      const first = await localCreateManualTransaction({
        txKind: 'expense',
        merchantName: '重複送出測試',
        amountCents: 4_800,
        accountId: cash.id,
        expenseAccountId: food.id,
        originalCurrency: 'HKD',
        fxRate: 1,
        excludeFromBudget: false,
        isRecurring: false,
        clientDedupeKey: 'idem_boundary_key_01',
      });
      const second = await localCreateManualTransaction({
        txKind: 'expense',
        merchantName: '重複送出測試',
        amountCents: 4_800,
        accountId: cash.id,
        expenseAccountId: food.id,
        originalCurrency: 'HKD',
        fxRate: 1,
        excludeFromBudget: false,
        isRecurring: false,
        clientDedupeKey: 'idem_boundary_key_01',
      });
      expect(second.entry.id).toBe(first.entry.id);
      expect(inspectVaultIntegritySync(await loadVault(), 0).status).toBe('healthy');
    });

    it('manualTransactionSchema 拒絕 0／負數／NaN／Infinity／浮點 amountCents；localBatchTransactions 保護分類誤充帳戶、adjustment、收入入負債與自轉', async () => {
      const vault = await loadVault();
      const bank = vault.accounts.find((a) => a.kind === 'asset' && a.subType === 'bank')!;
      const cash = vault.accounts.find((a) => a.name === '現金')!;
      const card = vault.accounts.find((a) => a.kind === 'liability')!;
      const food = vault.accounts.find((a) => a.kind === 'expense' && a.name === '餐飲')!;

      for (const badAmount of [0, -100, Number.NaN, Number.POSITIVE_INFINITY, 12.5]) {
        const res = manualTransactionSchema.safeParse({
          txKind: 'expense',
          merchantName: '無效金額',
          amountCents: badAmount,
          accountId: cash.id,
          expenseAccountId: food.id,
        });
        expect(res.success).toBe(false);
      }

      const { entry: incEntry } = await localCreateManualTransaction({
        txKind: 'income',
        merchantName: '批量測試收入',
        amountCents: 100_000,
        accountId: bank.id,
        originalCurrency: 'HKD',
        fxRate: 1,
        excludeFromBudget: false,
        isRecurring: false,
      });
      const { entry: trEntry } = await localCreateManualTransaction({
        txKind: 'transfer',
        merchantName: '批量測試轉帳',
        amountCents: 30_000,
        accountId: bank.id,
        counterAccountId: cash.id,
        originalCurrency: 'HKD',
        fxRate: 1,
        excludeFromBudget: false,
        isRecurring: false,
      });
      const rec = await localReconcileAccount(cash.id, {
        actualBalanceCents: 120_000,
        mode: 'adjustment',
      });

      // 拒絕以支出分類 ID 作付款帳戶
      await expect(
        localBatchTransactions({
          action: 'update',
          entryIds: [incEntry.id],
          updates: { accountId: food.id },
        }),
      ).rejects.toThrow('僅支援資產或負債帳戶');

      // 批量更新 accountId 為信用卡：跳過 adjustment、收入拒絕改入負債帳戶
      await localBatchTransactions({
        action: 'update',
        entryIds: [incEntry.id, rec.entry!.id],
        updates: { accountId: card.id, excludeFromBudget: true },
      });
      const afterCardBatch = await loadVault();
      const incAfter = afterCardBatch.entries.find((e) => e.id === incEntry.id)!;
      const recAfter = afterCardBatch.entries.find((e) => e.id === rec.entry!.id)!;
      expect(incAfter.lines.find((l) => l.side === 'debit')?.accountId).toBe(bank.id);
      expect(recAfter.lines.find((l) => l.accountId === cash.id)).toBeTruthy();

      // 批量將轉帳（bank -> cash）來源改為目標帳戶 cash -> 自轉保護應保持原來源 bank
      await localBatchTransactions({
        action: 'update',
        entryIds: [trEntry.id],
        updates: { accountId: cash.id },
      });
      const afterTransferBatch = await loadVault();
      const trAfter = afterTransferBatch.entries.find((e) => e.id === trEntry.id)!;
      expect(trAfter.lines.find((l) => l.side === 'credit')?.accountId).toBe(bank.id);
      expect(trAfter.lines.find((l) => l.side === 'debit')?.accountId).toBe(cash.id);
      expect(inspectVaultIntegritySync(afterTransferBatch, 0).status).toBe('healthy');
    });
  });

  describe('3. 閏年、月尾與 Asia/Hong_Kong (UTC+8) 午夜帳期邊界', () => {
    it('精確區分 HK 23:59:59.999 與 00:00:00.000 跨日與跨帳期切換', () => {
      // 2026-12-06 23:59:59.999+08:00 === 2026-12-06T15:59:59.999Z
      const beforeMidnight = new Date('2026-12-06T15:59:59.999Z');
      // 2026-12-07 00:00:00.000+08:00 === 2026-12-06T16:00:00.000Z
      const atMidnight = new Date('2026-12-06T16:00:00.000Z');

      expect(getHkDateKey(beforeMidnight)).toBe('2026-12-06');
      expect(getHkDateKey(atMidnight)).toBe('2026-12-07');

      const cBefore = getHkBillingCycle(7, beforeMidnight);
      const cAfter = getHkBillingCycle(7, atMidnight);
      expect(cBefore.cycleKey).toBe('2026-11');
      expect(cBefore.endHkDate).toBe('2026-12-06');
      expect(cAfter.cycleKey).toBe('2026-12');
      expect(cAfter.startHkDate).toBe('2026-12-07');
      expect(cAfter.endHkDate).toBe('2027-01-06');
      expect(cBefore.endExclusiveIso).toBe(cAfter.startIso);
    });

    it('閏年（2024-02-29）與平年（2026-02-28）搭配 paydayOfMonth = 1/7/28/29/30/31 連續無縫銜接', () => {
      for (const payday of [1, 7, 28, 29, 30, 31]) {
        for (const anchorIso of [
          '2024-02-29T04:00:00Z', // 閏年 2/29 中午 HK
          '2024-03-01T04:00:00Z',
          '2026-02-28T04:00:00Z', // 平年 2/28 中午 HK
          '2026-01-01T00:00:00Z', // 跨年
        ]) {
          const anchor = new Date(anchorIso);
          const cur = getHkBillingCycleByOffset(payday, 0, anchor);
          const prev = getHkBillingCycleByOffset(payday, -1, anchor);
          expect(prev.endExclusiveIso).toBe(cur.startIso);
          expect(cur.cycleDates).toHaveLength(cur.totalDaysInCycle);
          expect(cur.cycleDates[0]).toBe(cur.startHkDate);
          expect(cur.cycleDates[cur.cycleDates.length - 1]).toBe(cur.endHkDate);
          expect(cur.elapsedDays).toBeGreaterThanOrEqual(1);
          expect(cur.elapsedDays).toBeLessThanOrEqual(cur.totalDaysInCycle);
        }
      }

      // 2024 閏年 2 月應有 29 天；2026 平年 2 月應有 28 天
      const feb2024 = getHkBillingCycle(1, new Date('2024-02-15T04:00:00Z'));
      const feb2026 = getHkBillingCycle(1, new Date('2026-02-15T04:00:00Z'));
      expect(feb2024.totalDaysInCycle).toBe(29);
      expect(feb2024.endHkDate).toBe('2024-02-29');
      expect(feb2026.totalDaysInCycle).toBe(28);
      expect(feb2026.endHkDate).toBe('2026-02-28');

      // 非法 monthKey 拒絕
      expect(() => getHkMonthRangeIso('2026-2')).toThrow();
    });

    it('fromHkDateTimeLocalValue、resolveBillingCycleDueDateKey、getNextMonthlyDayCountdown 與 parseCsvDateToUtcIso 嚴格校驗閏日與月尾夾緊', () => {
      // fromHkDateTimeLocalValue
      expect(fromHkDateTimeLocalValue('2024-02-29T12:00')).toBe('2024-02-29T04:00:00.000Z');
      expect(fromHkDateTimeLocalValue('2026-12-07T00:00:00')).toBe('2026-12-06T16:00:00.000Z');
      for (const badDt of ['2025-02-29T12:00', '2026-02-30T12:00', '2026-04-31T00:00', '2026-12-01']) {
        expect(() => fromHkDateTimeLocalValue(badDt)).toThrow();
      }

      // resolveBillingCycleDueDateKey：2 月夾緊 & 無符合日期回傳 null
      const febLeapCycle = getHkBillingCycle(15, new Date('2024-02-20T04:00:00Z'));
      expect(resolveBillingCycleDueDateKey(31, febLeapCycle)).toBe('2024-02-29');
      const febNormalCycle = getHkBillingCycle(15, new Date('2026-02-20T04:00:00Z'));
      expect(resolveBillingCycleDueDateKey(31, febNormalCycle)).toBe('2026-02-28');
      const shortFebCycle = getHkBillingCycle(31, new Date('2026-02-10T04:00:00Z')); // 2026-01-31..2026-02-27
      expect(resolveBillingCycleDueDateKey(29, shortFebCycle)).toBeNull();

      // getNextMonthlyDayCountdown：月底夾緊、跨年與 NaN 防護
      expect(getNextMonthlyDayCountdown(31, new Date('2026-02-28T04:00:00Z'))).toEqual({
        nextDateKey: '2026-02-28',
        daysUntil: 0,
      });
      expect(getNextMonthlyDayCountdown(31, new Date('2024-02-28T04:00:00Z'))).toEqual({
        nextDateKey: '2024-02-29',
        daysUntil: 1,
      });
      expect(getNextMonthlyDayCountdown(15, new Date('2026-12-20T04:00:00Z'))).toEqual({
        nextDateKey: '2027-01-15',
        daysUntil: 26,
      });
      expect(getNextMonthlyDayCountdown(Number.NaN, new Date('2026-12-01T04:00:00Z'))).toEqual({
        nextDateKey: '2026-12-01',
        daysUntil: 0,
      });

      // parseCsvDateToUtcIso：接受 2024-02-29，拒絕 2025-02-29 / 2026-02-30
      expect(parseCsvDateToUtcIso('2024-02-29')).toBe('2024-02-29T04:00:00.000Z');
      expect(parseCsvDateToUtcIso('29/02/2024')).toBe('2024-02-29T04:00:00.000Z');
      expect(parseCsvDateToUtcIso('29 Feb 2024')).toBe('2024-02-29T04:00:00.000Z');
      for (const badCsvDate of ['2025-02-29', '2026-02-30', '29/02/2025', '29 Feb 2025', '']) {
        expect(parseCsvDateToUtcIso(badCsvDate)).toBeNull();
      }
    });
  });

  describe('4. 信用卡免息分期餘數分（Installment Remainder Cents）', () => {
    it('餘數全數併入第 1 期，1..N 期總和 100% 等於 totalAmountCents 且拒絕超額入帳', async () => {
      const cases: Array<[number, number]> = [
        [10_000, 3],
        [1, 12],
        [99_999, 7],
        [100, 3],
        [1_234_567, 24],
      ];
      for (const [total, n] of cases) {
        let sum = 0;
        for (let k = 1; k <= n; k++) {
          const amt = getInstallmentAmountCents(total, n, k);
          expect(Number.isInteger(amt)).toBe(true);
          expect(amt).toBeGreaterThanOrEqual(0);
          sum += amt;
        }
        expect(sum).toBe(total);
      }

      const vault = await loadVault();
      const card = vault.accounts.find((a) => a.kind === 'liability')!;
      const food = vault.accounts.find((a) => a.kind === 'expense')!;

      // 驗證非法參數攔截
      await expect(
        localCreateInstallmentPlan({
          title: '少於2期',
          totalAmountCents: 10_000,
          totalInstallments: 1,
          billingDay: 15,
          accountId: card.id,
        }),
      ).rejects.toThrow('2 至 120 期');
      await expect(
        localCreateInstallmentPlan({
          title: '超過120期',
          totalAmountCents: 10_000,
          totalInstallments: 121,
          billingDay: 15,
          accountId: card.id,
        }),
      ).rejects.toThrow('2 至 120 期');
      await expect(
        localCreateInstallmentPlan({
          title: '零元分期',
          totalAmountCents: 0,
          totalInstallments: 3,
          billingDay: 15,
          accountId: card.id,
        }),
      ).rejects.toThrow('大於 HK$0.00');

      // 完整跑完 3 期分期（HK$100.00 / 3 -> 3334 + 3333 + 3333）
      const plan = await localCreateInstallmentPlan({
        title: 'iPhone 17 Pro',
        totalAmountCents: 10_000,
        totalInstallments: 3,
        billingDay: 15,
        accountId: card.id,
        expenseAccountId: food.id,
      });

      const p1 = await localPostNextInstallment(plan.id);
      const p2 = await localPostNextInstallment(plan.id);
      const p3 = await localPostNextInstallment(plan.id);
      expect([p1.amountCents, p2.amountCents, p3.amountCents]).toEqual([3334, 3333, 3333]);
      expect(p3.plan.isActive).toBe(false);
      expect(p3.plan.paidInstallments).toBe(3);

      // 第 4 次入帳必須拒絕
      await expect(localPostNextInstallment(plan.id)).rejects.toThrow('此分期計劃已全數供完');

      const summary = computeInstallmentsPortfolioSummary([p3.plan]);
      expect(summary.completedCount).toBe(1);
      expect(summary.activeCount).toBe(0);
      expect(summary.totalRemainingDebtCents).toBe(0);

      // [v4.2 FIX: AUD-R2-01] getInstallmentAmountCents 對超界期數（<=0 或 >N）與 NaN 一律安全回傳 0
      expect(getInstallmentAmountCents(10_000, 3, 0)).toBe(0);
      expect(getInstallmentAmountCents(10_000, 3, 99)).toBe(0);
      expect(getInstallmentAmountCents(Number.NaN, 3, 1)).toBe(0);
      const prog = computeInstallmentPlanProgress({
        ...plan,
        paidInstallments: 1,
      } satisfies InstallmentPlanRecord);
      expect(prog.paidAmountCents + prog.remainingAmountCents).toBe(10_000);

      // billingDay 越界（0 / 32）必須拒絕
      await expect(
        localCreateInstallmentPlan({
          title: '扣帳日 0',
          totalAmountCents: 10_000,
          totalInstallments: 3,
          billingDay: 0,
          accountId: card.id,
        }),
      ).rejects.toThrow('1 至 31 日');
      await expect(
        localCreateInstallmentPlan({
          title: '扣帳日 32',
          totalAmountCents: 10_000,
          totalInstallments: 3,
          billingDay: 32,
          accountId: card.id,
        }),
      ).rejects.toThrow('1 至 31 日');

      // [v4.2 FIX: AUD-R2-05] localCreateInstallmentPlan 嚴格以 Number.isFinite 拒絕 paidInstallments: NaN 與 billingDay: NaN
      await expect(
        localCreateInstallmentPlan({
          title: 'NaN已供期數',
          totalAmountCents: 10_000,
          totalInstallments: 3,
          paidInstallments: Number.NaN,
          billingDay: 15,
          accountId: card.id,
        }),
      ).rejects.toThrow('有效整數');
      await expect(
        localCreateInstallmentPlan({
          title: 'NaN扣帳日',
          totalAmountCents: 10_000,
          totalInstallments: 3,
          billingDay: Number.NaN,
          accountId: card.id,
        }),
      ).rejects.toThrow('1 至 31 日');
    });
  });

  describe('5. 香港薪俸稅累進／兩級標準稅率與扣稅上限邊界', () => {
    it('驗證 0 收入、累進 5 階邊界、15% 標準稅率切換、$5M 以上 16% 兩級標準稅率與各項扣稅上限', () => {
      // 0 收入 & 低於基本免稅額
      const zero = calculateHkSalariesTax(makeTaxInput({ annualIncomeCents: 0 }));
      expect(zero.finalTaxCents).toBe(0);
      expect(zero.effectiveRatePct).toBe(0);

      const belowBasic = calculateHkSalariesTax(
        makeTaxInput({ annualIncomeCents: HK_TAX_LIMITS.BASIC_ALLOWANCE_CENTS }),
      );
      expect(belowBasic.netChargeableIncomeCents).toBe(0);
      expect(belowBasic.finalTaxCents).toBe(0);

      // 累進階梯精確邊界（單身免稅額 $132,000 + 應課稅實額 $50k / $100k / $150k / $200k / $250k）
      const b = HK_TAX_LIMITS.BASIC_ALLOWANCE_CENTS;
      expect(calculateHkSalariesTax(makeTaxInput({ annualIncomeCents: b + 5_000_000 })).grossTaxCents).toBe(100_000); // $1,000 (2%)
      expect(calculateHkSalariesTax(makeTaxInput({ annualIncomeCents: b + 10_000_000 })).grossTaxCents).toBe(400_000); // $4,000 (2%+6%)
      expect(calculateHkSalariesTax(makeTaxInput({ annualIncomeCents: b + 15_000_000 })).grossTaxCents).toBe(900_000); // $9,000 (+10%)
      expect(calculateHkSalariesTax(makeTaxInput({ annualIncomeCents: b + 20_000_000 })).grossTaxCents).toBe(1_600_000); // $16,000 (+14%)
      expect(calculateHkSalariesTax(makeTaxInput({ annualIncomeCents: b + 25_000_000 })).grossTaxCents).toBe(2_450_000); // $24,500 (+17%)

      // 切換至 15% 標準稅率（HK$2,500,000）
      const std15 = calculateHkSalariesTax(makeTaxInput({ annualIncomeCents: 250_000_000 }));
      expect(std15.usedMethod).toBe('standard');
      expect(std15.marginalRatePct).toBe(15);
      expect(std15.grossTaxCents).toBe(37_500_000); // HK$375,000

      // 兩級標準稅率（HK$6,000,000：$5M * 15% + $1M * 16% = $910,000）
      const std16 = calculateHkSalariesTax(makeTaxInput({ annualIncomeCents: 600_000_000 }));
      expect(std16.usedMethod).toBe('standard');
      expect(std16.marginalRatePct).toBe(16);
      expect(std16.grossTaxCents).toBe(91_000_000);

      // 扣稅上限與最低捐款額 $100 驗證 + 負數輸入鉗位
      const capped = calculateHkSalariesTax(
        makeTaxInput({
          annualIncomeCents: 100_000_000, // $1,000,000
          maritalStatus: 'married',
          dependentParentsCount: 99, // 上限 4
          childrenCount: 99, // 上限 9
          mpfMandatoryCents: 99_999_999,
          vhisCents: 99_999_999,
          tvcQdapCents: 99_999_999,
          rentOrMortgageCents: 99_999_999,
          donationsCents: 9_999, // HK$99.99 < HK$100 -> 忽略
          taxReductionCapCents: 150_000,
        }),
      );
      expect(capped.totalDeductionsCents).toBe(
        HK_TAX_LIMITS.MPF_CAP_CENTS +
          HK_TAX_LIMITS.VHIS_CAP_CENTS +
          HK_TAX_LIMITS.TVC_QDAP_CAP_CENTS +
          HK_TAX_LIMITS.RENT_OR_MORTGAGE_CAP_CENTS,
      );
      expect(capped.totalAllowancesCents).toBe(
        HK_TAX_LIMITS.MARRIED_ALLOWANCE_CENTS +
          4 * HK_TAX_LIMITS.PARENT_ALLOWANCE_CENTS +
          9 * HK_TAX_LIMITS.CHILD_ALLOWANCE_CENTS,
      );

      // 捐款超過入息減基本扣除額 35% 須封頂
      const highDon = calculateHkSalariesTax(
        makeTaxInput({
          annualIncomeCents: 100_000_000,
          donationsCents: 90_000_000,
        }),
      );
      expect(highDon.totalDeductionsCents).toBe(35_000_000);

      // 課稅年度起算日：3/31 屬上年度，4/1 屬新年度
      expect(getCurrentHkTaxYearStart(new Date('2026-03-31T15:59:59Z'))).toBe(2025);
      expect(getCurrentHkTaxYearStart(new Date('2026-03-31T16:00:00Z'))).toBe(2026);

      // [v4.2 FIX: AUD-R2-02] calculateHkSalariesTax 以 Number.isFinite 防護 NaN / Infinity，絕不級聯 NaN
      const nanRes = calculateHkSalariesTax(
        makeTaxInput({ annualIncomeCents: Number.NaN, mpfMandatoryCents: Number.POSITIVE_INFINITY }),
      );
      expect(nanRes.finalTaxCents).toBe(0);
      expect(nanRes.annualIncomeCents).toBe(0);
      expect(nanRes.effectiveRatePct).toBe(0);
    });

    it('extractTaxYearVaultSnapshot 精準套用 4/1–翌年 3/31 邊界並忽略 excludeFromBudget', async () => {
      const vault = await loadVault();
      const bank = vault.accounts.find((a) => a.kind === 'asset' && a.subType === 'bank')!;
      const food = vault.accounts.find((a) => a.kind === 'expense')!;

      await localCreateManualTransaction({
        txKind: 'income',
        merchantName: '年度出糧',
        amountCents: 4_000_000,
        accountId: bank.id,
        occurredAt: '2026-04-01T00:00:00+08:00',
        originalCurrency: 'HKD',
        fxRate: 1,
        excludeFromBudget: false,
        isRecurring: false,
      });
      await localCreateManualTransaction({
        txKind: 'income',
        merchantName: '上年度出糧（應排除）',
        amountCents: 9_999_999,
        accountId: bank.id,
        occurredAt: '2026-03-31T23:59:59+08:00',
        originalCurrency: 'HKD',
        fxRate: 1,
        excludeFromBudget: false,
        isRecurring: false,
      });
      await localCreateManualTransaction({
        txKind: 'expense',
        merchantName: '自願醫保 VHIS 保費',
        amountCents: 600_000,
        accountId: bank.id,
        expenseAccountId: food.id,
        occurredAt: '2026-10-15T12:00:00+08:00',
        originalCurrency: 'HKD',
        fxRate: 1,
        excludeFromBudget: false,
        isRecurring: false,
      });

      const snap = extractTaxYearVaultSnapshot(await loadVault(), 2026);
      expect(snap.detectedIncomeCents).toBe(4_000_000);
      expect(snap.detectedVhisCents).toBe(600_000);
      expect(snap.matchedIncomeCount).toBe(1);
    });
  });

  describe('6. 外幣投資組合邊界（FX Portfolio Edge Cases）', () => {
    it('0／負數／NaN 匯率回退預設值、未知幣種防崩潰、負債外幣盈虧反向、零餘額不除零', () => {
      expect(resolveLiveRateToHkd('HKD', { HKD: 99 })).toBe(1);
      expect(resolveLiveRateToHkd('USD', { USD: 0 })).toBe(DEFAULT_FX_RATES_TO_HKD.USD);
      expect(resolveLiveRateToHkd('USD', { USD: -7.8 })).toBe(DEFAULT_FX_RATES_TO_HKD.USD);
      expect(resolveLiveRateToHkd('USD', { USD: Number.NaN })).toBe(DEFAULT_FX_RATES_TO_HKD.USD);
      expect(resolveLiveRateToHkd('USD', { USD: Number.POSITIVE_INFINITY })).toBe(
        DEFAULT_FX_RATES_TO_HKD.USD,
      );
      expect(resolveLiveRateToHkd('ZZZ', {})).toBeGreaterThan(0);

      const usdAsset: AccountDto = {
        id: 'acc-usd-asset',
        name: '美金戶口',
        kind: 'asset',
        subType: 'bank',
        currency: 'USD',
        icon: '🇺🇸',
        sortOrder: 1,
        balanceCents: 780_000,
        isActive: true,
        statementDay: null,
        paymentDueDay: null,
        createdAt: '2026-01-01T00:00:00Z',
      };
      const usdCard: AccountDto = {
        ...usdAsset,
        id: 'acc-usd-card',
        name: '美金信用卡',
        kind: 'liability',
        subType: 'credit_card',
      };
      const zeroFx: AccountDto = {
        ...usdAsset,
        id: 'acc-jpy-zero',
        name: '零結餘日圓',
        currency: 'JPY',
      };
      const archivedFx: AccountDto = {
        ...usdAsset,
        id: 'acc-usd-arch',
        name: '已封存美金',
        isActive: false,
      };

      // USD 由 7.80 升至 8.00：資產賺 HK$200，負債蝕 HK$200
      const assetVal = computeForeignAccountValuation(
        usdAsset,
        { foreignBalanceCents: 100_000, fxCostRateToHkd: 7.8 },
        { USD: 8.0 },
      )!;
      expect(assetVal.liveHkdValueCents).toBe(800_000);
      expect(assetVal.fxGainCents).toBe(20_000);

      const cardVal = computeForeignAccountValuation(
        usdCard,
        { foreignBalanceCents: 100_000, fxCostRateToHkd: 7.8 },
        { USD: 8.0 },
      )!;
      expect(cardVal.fxGainCents).toBe(-20_000);

      // 零外幣餘額不除零
      const zeroVal = computeForeignAccountValuation(
        zeroFx,
        { foreignBalanceCents: 0, fxCostRateToHkd: 0.052 },
        { JPY: 0.055 },
      )!;
      expect(zeroVal.fxGainCents).toBeNull();
      expect(zeroVal.fxGainPercent).toBeNull();

      // 組合總計：資產 +800k，負債 -800k -> 淨外幣市值 0，封存帳戶不計入
      const summary = computeMultiCurrencyPortfolioSummary(
        [usdAsset, usdCard, zeroFx, archivedFx],
        {
          [usdAsset.id]: { foreignBalanceCents: 100_000, fxCostRateToHkd: 7.8 },
          [usdCard.id]: { foreignBalanceCents: 100_000, fxCostRateToHkd: 7.8 },
          [zeroFx.id]: { foreignBalanceCents: 0, fxCostRateToHkd: 0.052 },
          [archivedFx.id]: { foreignBalanceCents: 500_000, fxCostRateToHkd: 7.8 },
        },
        { USD: 8.0, JPY: 0.055 },
      );
      expect(summary.items).toHaveLength(3);
      expect(summary.totalLiveHkdCents).toBe(0);
      expect(summary.totalFxGainCents).toBe(0);

      // convertForeignCentsToHkdCents 嚴格整數分與匯率下界驗證
      expect(convertForeignCentsToHkdCents(10_000, 7.78)).toBe(77_800);
      expect(convertForeignCentsToHkdCents(1, 0.5)).toBe(1);
      for (const badAmt of [0, -100, 100.5, Number.NaN, Number.POSITIVE_INFINITY]) {
        expect(() => convertForeignCentsToHkdCents(badAmt, 7.8)).toThrow();
      }
      for (const badRate of [0, -7.8, Number.NaN, Number.POSITIVE_INFINITY]) {
        expect(() => convertForeignCentsToHkdCents(10_000, badRate)).toThrow();
      }
      // 換算結果 < 1 港仙必須拋錯
      expect(() => convertForeignCentsToHkdCents(1, 0.004)).toThrow('大於 HK$0.00');
    });
  });

  describe('7. 大型與異常 PDF 銀行月結單解析（pdf-statement.ts）', () => {
    it('處理 2,000+ 行大型月結單、跨年日期、退款 CR、雜訊過濾、重複偵測與非法日曆日期邊界', async () => {
      const vault = await loadVault();
      const expenseAccounts = vault.accounts.filter((a) => a.kind === 'expense');

      const lines: string[] = [
        'HSBC HONG KONG CREDIT CARD STATEMENT',
        'Statement Date: 05 JAN 2026',
        'Previous Balance 12,345.00',
        '本期結欠 12,345.00',
        'Page 1 of 45',
        // 跨年交易：1 月結單內的 12 月交易應歸入 2025 年
        '28 DEC 29 DEC TAMJAI SAMGOR HK HKD 68.00',
        // CR 退款與信用卡自動還款通知
        '02 JAN 03 JAN AMAZON REFUND 120.50 CR',
        '03 JAN 03 JAN AUTOPAY PAYMENT - THANK YOU 5,000.00 CR',
        // 零元與破損行應被忽略
        '04 JAN ZERO ITEM 0.00',
        'GARBAGE LINE WITHOUT DATE 999.00',
        // 非法日曆日期（測試 AUD-R2-03）
        '2026-02-31 INVALID CALENDAR CAFE 45.00',
      ];
      // 追加 2,000 筆交易模擬超大型月結單
      for (let i = 0; i < 2_000; i++) {
        lines.push(`04/01 STARBUCKS HK #${i} 42.50`);
      }

      const t0 = Date.now();
      const parsed = parseHkBankStatementLines(lines, {
        fallbackYear: 2026,
        expenseAccounts,
        existingEntries: [
          {
            id: 'existing-1',
            txKind: 'expense',
            merchantName: 'TAMJAI SAMGOR HK',
            amountCents: 6_800,
            originalCurrency: 'HKD',
            originalAmountCents: null,
            fxRate: 1,
            receiptKey: null,
            note: null,
            source: 'manual',
            status: 'confirmed',
            isRecurring: false,
            excludeFromBudget: false,
            isUserLocked: false,
            isSplit: false,
            occurredAt: '2025-12-28T12:00:00+08:00',
            createdAt: '2025-12-28T12:00:00+08:00',
            tags: [],
            lines: [],
          },
        ],
      });
      const elapsedMs = Date.now() - t0;

      expect(elapsedMs).toBeLessThan(1_500);
      // 跨年譚仔交易被正確解為 2025-12-28 且標記為重複並預設取消勾選
      const tamjai = parsed.find((r) => r.merchantName === 'TAMJAI SAMGOR HK')!;
      expect(tamjai.dateKey).toBe('2025-12-28');
      expect(tamjai.isDuplicate).toBe(true);
      expect(tamjai.selected).toBe(false);

      // 退款識別
      const refund = parsed.find((r) => r.merchantName === 'AMAZON REFUND')!;
      expect(refund.txKind).toBe('refund');
      expect(refund.amountCents).toBe(12_050);

      // 信用卡還款通知預設取消勾選
      const autopay = parsed.find((r) => r.merchantName.includes('AUTOPAY PAYMENT'))!;
      expect(autopay.isPaymentNotice).toBe(true);
      expect(autopay.selected).toBe(false);

      // 2,000 筆全數解析無遺漏
      expect(parsed.filter((r) => r.merchantName.startsWith('STARBUCKS HK #'))).toHaveLength(2_000);

      // [v4.2 FIX: AUD-R2-03] extractLeadingDate 校驗真實日曆日期，拒絕 2026-02-31
      const badDateRow = parsed.find((r) => r.merchantName === 'INVALID CALENDAR CAFE');
      expect(badDateRow).toBeUndefined();

      // [v4.2 FIX: AUD-R2-06] 支援無逗號 4 位數金額 (1234.50) 與空白千分位 (1 234.50)，並以 parseHkdStringToCents 精確轉港仙
      const fourDigitProbe = parseHkBankStatementLines([
        'Statement Date: 05 JAN 2026',
        '05 JAN SHOPPING 1234.50',
        '05 JAN SHOPPING 1 234.50',
      ]);
      expect(fourDigitProbe).toHaveLength(2);
      expect(fourDigitProbe[0]?.merchantName).toBe('SHOPPING');
      expect(fourDigitProbe[0]?.amountCents).toBe(123_450);
      expect(fourDigitProbe[1]?.merchantName).toBe('SHOPPING');
      expect(fourDigitProbe[1]?.amountCents).toBe(123_450);
    });

    it('extractTextLinesFromPdfFile 隔離模擬 >40 頁截斷、密碼保護與損毀 PDF（並還原 pdfjs-dist Mock）', async () => {
      try {
        vi.resetModules();
        const mockGetDocument = vi.fn();
        vi.doMock('pdfjs-dist', () => ({
          GlobalWorkerOptions: { workerSrc: '' },
          getDocument: mockGetDocument,
        }));
        vi.doMock('pdfjs-dist/build/pdf.worker.min.mjs?url', () => ({
          default: '/mock-pdf.worker.mjs',
        }));

        const { extractTextLinesFromPdfFile, PdfPasswordRequiredError } = await import(
          '../src/lib/pdf-statement'
        );
        const makeMockFile = (name: string) =>
          ({
            name,
            arrayBuffer: async () => new Uint8Array([0x25, 0x50, 0x44, 0x46]).buffer,
          }) as unknown as File;

        // 1) 45 頁 PDF -> 僅解析前 40 頁並標記 truncated: true
        mockGetDocument.mockReturnValueOnce({
          promise: Promise.resolve({
            numPages: 45,
            getPage: async (pageNum: number) => ({
              getTextContent: async () => ({
                items:
                  pageNum === 1
                    ? [
                        { str: '68.00', transform: [1, 0, 0, 1, 200, 700] },
                        { str: 'HSBC', transform: [1, 0, 0, 1, 10, 750] },
                        { str: '05 JAN TAMJAI', transform: [1, 0, 0, 1, 20, 700] },
                      ]
                    : [{ str: `06 JAN ITEM_${pageNum} 10.00`, transform: [1, 0, 0, 1, 20, 700] }],
              }),
            }),
          }),
        });
        const over40 = await extractTextLinesFromPdfFile(makeMockFile('hsbc-large.pdf'));
        expect(over40.pageCount).toBe(45);
        expect(over40.parsedPageCount).toBe(40);
        expect(over40.truncated).toBe(true);
        expect(over40.detectedBankHint).toBe('HSBC 滙豐');
        expect(over40.lines[0]).toBe('HSBC');
        expect(over40.lines[1]).toBe('05 JAN TAMJAI 68.00');
        expect(over40.lines).toHaveLength(41);

        // 2) 需要密碼（code: 1）與密碼錯誤（code: 2）
        mockGetDocument.mockImplementationOnce(() => ({
          promise: Promise.reject({ name: 'PasswordException', code: 1 }),
        }));
        await expect(extractTextLinesFromPdfFile(makeMockFile('locked.pdf'))).rejects.toMatchObject({
          name: 'PdfPasswordRequiredError',
          reason: 'need_password',
        });

        mockGetDocument.mockImplementationOnce(() => ({
          promise: Promise.reject({ name: 'PasswordException', code: 2 }),
        }));
        const wrongPwdErr = await extractTextLinesFromPdfFile(
          makeMockFile('locked.pdf'),
          'wrong',
        ).catch((e) => e);
        expect(wrongPwdErr).toBeInstanceOf(PdfPasswordRequiredError);
        expect((wrongPwdErr as InstanceType<typeof PdfPasswordRequiredError>).reason).toBe(
          'incorrect_password',
        );

        // 3) 損毀 PDF -> 包裝為友善中文錯誤
        mockGetDocument.mockImplementationOnce(() => ({
          promise: Promise.reject(new Error('Invalid PDF structure')),
        }));
        await expect(extractTextLinesFromPdfFile(makeMockFile('corrupt.pdf'))).rejects.toThrow(
          '無法讀取 PDF 檔案：Invalid PDF structure',
        );
      } finally {
        vi.doUnmock('pdfjs-dist');
        vi.doUnmock('pdfjs-dist/build/pdf.worker.min.mjs?url');
        vi.resetModules();
      }
    });
  });

  describe('8. 雙向衝突無損合併（mergeDivergentVaults）', () => {
    it('並發新增無損保留、刪除墓碑防復活、較新預算設定優先且餘額 100% 重算平衡', async () => {
      const base = await loadVault();
      const cash = base.accounts.find((a) => a.name === '現金')!;
      const food = base.accounts.find((a) => a.kind === 'expense' && a.name === '餐飲')!;

      // 建立一筆共同交易（稍後於 local 刪除，但 cloud 仍保留）
      const { entry: sharedToDelete } = await localCreateManualTransaction({
        txKind: 'expense',
        merchantName: '共同舊交易',
        amountCents: 2_000,
        accountId: cash.id,
        expenseAccountId: food.id,
        originalCurrency: 'HKD',
        fxRate: 1,
        excludeFromBudget: false,
        isRecurring: false,
      });
      const cloudSnapshot = structuredClone(await loadVault());

      // Local：刪除共同交易 + 新增 Local 交易
      await localDeleteTransaction(sharedToDelete.id);
      const { entry: localOnly } = await localCreateManualTransaction({
        txKind: 'expense',
        merchantName: '本機離線新增',
        amountCents: 5_000,
        accountId: cash.id,
        expenseAccountId: food.id,
        originalCurrency: 'HKD',
        fxRate: 1,
        excludeFromBudget: false,
        isRecurring: false,
      });
      const localVault = await loadVault();
      localVault.updatedAt = '2026-12-15T10:00:00.000Z';
      localVault.budgetSettings.updatedAt = '2026-12-15T08:00:00.000Z';
      localVault.budgetSettings.monthlyBudgetCents = 1_500_000;

      // Cloud：新增一筆 Cloud 獨有交易與較新預算設定
      const cloudOnlyEntry = structuredClone(localOnly);
      cloudOnlyEntry.id = 'cloud-only-entry-id';
      cloudOnlyEntry.merchantName = '雲端同步新增';
      cloudOnlyEntry.lines = cloudOnlyEntry.lines.map((l, idx) => ({
        ...l,
        id: `cloud-line-${idx}`,
        entryId: cloudOnlyEntry.id,
      }));
      cloudSnapshot.entries.unshift(cloudOnlyEntry);
      cloudSnapshot.revision = localVault.revision + 2;
      cloudSnapshot.updatedAt = '2026-12-15T09:00:00.000Z';
      cloudSnapshot.budgetSettings.updatedAt = '2026-12-15T11:00:00.000Z';
      cloudSnapshot.budgetSettings.monthlyBudgetCents = 2_200_000;

      const merged = mergeDivergentVaults(localVault, cloudSnapshot);

      expect(merged.revision).toBe(Math.max(localVault.revision, cloudSnapshot.revision) + 1);
      // 兩邊獨有交易皆保留
      expect(merged.entries.some((e) => e.id === localOnly.id)).toBe(true);
      expect(merged.entries.some((e) => e.id === cloudOnlyEntry.id)).toBe(true);
      // 已被刪除之交易受墓碑保護，不可復活
      expect(merged.entries.some((e) => e.id === sharedToDelete.id)).toBe(false);
      expect(merged.trashedEntries?.some((t) => t.entry.id === sharedToDelete.id)).toBe(true);
      // 較新的 budgetSettings 獲勝（即使 cloud vault.updatedAt 較舊）
      expect(merged.budgetSettings.monthlyBudgetCents).toBe(2_200_000);
      // 合併後餘額重算完全平衡
      expect(inspectVaultIntegritySync(merged, 0).status).toBe('healthy');
    });
  });

  describe('9. 批量市值更新原子回滾（localBatchUpdateMarketValues）', () => {
    it('全數有效時原子寫入；任一項無效則完全回滾零殘留', async () => {
      const { account: stock } = await localCreateAccount({
        name: '美股組合',
        kind: 'asset',
        subType: 'investment',
        currency: 'HKD',
        initialBalanceCents: 10_000_000,
      });
      const { account: mpf } = await localCreateAccount({
        name: '宏利 MPF',
        kind: 'asset',
        subType: 'mpf',
        currency: 'HKD',
        initialBalanceCents: 5_000_000,
      });
      const vaultBefore = await loadVault();
      const cash = vaultBefore.accounts.find((a) => a.name === '現金')!;
      const entryCountBefore = vaultBefore.entries.length;

      // 混合有效帳戶 + 非投資現金帳戶 -> 整批拒絕且完全無改動
      await expect(
        localBatchUpdateMarketValues([
          { accountId: stock.id, marketValueCents: 12_000_000 },
          { accountId: cash.id, marketValueCents: 1_000_000 },
        ]),
      ).rejects.toThrow();

      // 混合有效帳戶 + 負數市值 -> 整批拒絕且完全無改動
      await expect(
        localBatchUpdateMarketValues([
          { accountId: stock.id, marketValueCents: 12_000_000 },
          { accountId: mpf.id, marketValueCents: -1 },
        ]),
      ).rejects.toThrow();

      // 重複同一戶口 -> 拒絕
      await expect(
        localBatchUpdateMarketValues([
          { accountId: stock.id, marketValueCents: 12_000_000 },
          { accountId: stock.id, marketValueCents: 13_000_000 },
        ]),
      ).rejects.toThrow('同一戶口不可重複更新');

      const vaultAfterFailed = await loadVault();
      expect(vaultAfterFailed.entries.length).toBe(entryCountBefore);
      expect(vaultAfterFailed.accounts.find((a) => a.id === stock.id)!.balanceCents).toBe(10_000_000);
      expect(vaultAfterFailed.accounts.find((a) => a.id === mpf.id)!.balanceCents).toBe(5_000_000);

      // 全部有效 -> 原子更新兩個帳戶
      const okRes = await localBatchUpdateMarketValues([
        { accountId: stock.id, marketValueCents: 11_500_000 },
        { accountId: mpf.id, marketValueCents: 4_800_000 },
      ]);
      expect(okRes.updatedCount).toBe(2);
      expect(okRes.unchangedCount).toBe(0);
      expect(okRes.totalDiffCents).toBe(1_300_000);

      const vaultAfterOk = await loadVault();
      expect(vaultAfterOk.accounts.find((a) => a.id === stock.id)!.balanceCents).toBe(11_500_000);
      expect(vaultAfterOk.accounts.find((a) => a.id === mpf.id)!.balanceCents).toBe(4_800_000);
      expect(inspectVaultIntegritySync(vaultAfterOk, 0).status).toBe('healthy');
    });
  });

  describe('10. 對抗與確定性模糊雙式記帳不變量探測（Fuzz Double-Entry Probe）', () => {
    it('固定種子偽隨機 48 步混合交易／拆帳／退款／轉帳／校準／刪除還原／修復後零借貸失衡與零餘額漂移', async () => {
      // Mulberry32 確定性 PRNG（零非確定性）
      let seed = 0x4c454447;
      const rand = () => {
        seed = (seed + 0x6d2b79f5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
      const randInt = (min: number, max: number) => Math.floor(rand() * (max - min + 1)) + min;

      const v0 = await loadVault();
      const bank = v0.accounts.find((a) => a.kind === 'asset' && a.subType === 'bank')!;
      const cash = v0.accounts.find((a) => a.name === '現金')!;
      const card = v0.accounts.find((a) => a.kind === 'liability')!;
      const payAccounts = [bank, cash, card];
      const expAccounts = v0.accounts.filter((a) => a.kind === 'expense');
      const createdIds: string[] = [];
      const trashedIds: string[] = [];

      for (let step = 0; step < 48; step++) {
        const op = step % 7;
        const amt = randInt(1, 50_000);

        if (op === 0) {
          const { entry } = await localCreateManualTransaction({
            txKind: 'income',
            merchantName: `Fuzz收入#${step}`,
            amountCents: amt,
            accountId: rand() > 0.5 ? bank.id : cash.id,
            originalCurrency: 'HKD',
            fxRate: 1,
            excludeFromBudget: false,
            isRecurring: false,
          });
          createdIds.push(entry.id);
        } else if (op === 1) {
          const pay = payAccounts[randInt(0, payAccounts.length - 1)]!;
          const exp = expAccounts[randInt(0, expAccounts.length - 1)]!;
          const { entry } = await localCreateManualTransaction({
            txKind: 'expense',
            merchantName: `Fuzz支出#${step}`,
            amountCents: amt,
            accountId: pay.id,
            expenseAccountId: exp.id,
            originalCurrency: 'HKD',
            fxRate: 1,
            excludeFromBudget: false,
            isRecurring: false,
          });
          createdIds.push(entry.id);
        } else if (op === 2 && expAccounts.length >= 2) {
          const total = Math.max(2, amt);
          const part1 = randInt(1, total - 1);
          const part2 = total - part1;
          const { entry } = await localCreateManualTransaction({
            txKind: 'expense',
            merchantName: `Fuzz拆帳#${step}`,
            amountCents: total,
            accountId: payAccounts[randInt(0, payAccounts.length - 1)]!.id,
            originalCurrency: 'HKD',
            fxRate: 1,
            excludeFromBudget: false,
            isRecurring: false,
            splits: [
              { expenseAccountId: expAccounts[0]!.id, amountCents: part1 },
              { expenseAccountId: expAccounts[1]!.id, amountCents: part2 },
            ],
          });
          createdIds.push(entry.id);
        } else if (op === 3) {
          const { entry } = await localCreateManualTransaction({
            txKind: 'refund',
            merchantName: `Fuzz退款#${step}`,
            amountCents: amt,
            accountId: payAccounts[randInt(0, payAccounts.length - 1)]!.id,
            expenseAccountId: expAccounts[randInt(0, expAccounts.length - 1)]!.id,
            originalCurrency: 'HKD',
            fxRate: 1,
            excludeFromBudget: false,
            isRecurring: false,
          });
          createdIds.push(entry.id);
        } else if (op === 4) {
          const srcIdx = randInt(0, payAccounts.length - 1);
          const dstIdx = (srcIdx + 1) % payAccounts.length;
          const { entry } = await localCreateManualTransaction({
            txKind: 'transfer',
            merchantName: `Fuzz轉帳#${step}`,
            amountCents: amt,
            accountId: payAccounts[srcIdx]!.id,
            counterAccountId: payAccounts[dstIdx]!.id,
            originalCurrency: 'HKD',
            fxRate: 1,
            excludeFromBudget: false,
            isRecurring: false,
          });
          createdIds.push(entry.id);
        } else if (op === 5) {
          const target = payAccounts[randInt(0, payAccounts.length - 1)]!;
          const mode = step % 2 === 0 ? 'adjustment' : 'expense';
          await localReconcileAccount(target.id, {
            actualBalanceCents: randInt(-10_000, 80_000),
            mode,
            expenseAccountId: mode === 'expense' ? expAccounts[0]!.id : undefined,
          });
        } else if (createdIds.length > 0) {
          if (trashedIds.length > 0 && rand() > 0.5) {
            const restoreId = trashedIds.pop()!;
            await localRestoreTrashedEntry(restoreId);
            createdIds.push(restoreId);
          } else {
            const delId = createdIds.pop()!;
            await localDeleteTransaction(delId);
            trashedIds.push(delId);
          }
        }
      }

      const healthBeforeRepair = inspectVaultIntegritySync(await loadVault(), 0);
      expect(healthBeforeRepair.unbalancedEntriesCount).toBe(0);
      expect(healthBeforeRepair.balanceDriftAccountsCount).toBe(0);
      expect(healthBeforeRepair.status).toBe('healthy');

      const repaired = await repairVaultHealth();
      expect(repaired.report.unbalancedEntriesCount).toBe(0);
      expect(repaired.report.balanceDriftAccountsCount).toBe(0);
      expect(repaired.report.status).toBe('healthy');

      const finalVault = await loadVault();
      for (const acc of finalVault.accounts) {
        expect(Number.isSafeInteger(acc.balanceCents)).toBe(true);
      }
      for (const entry of finalVault.entries) {
        let debit = 0;
        let credit = 0;
        for (const line of entry.lines) {
          expect(Number.isSafeInteger(line.deltaCents)).toBe(true);
          if (line.side === 'debit') debit += Math.abs(line.deltaCents);
          else credit += Math.abs(line.deltaCents);
        }
        expect(debit).toBe(credit);
      }
    });
  });
});
