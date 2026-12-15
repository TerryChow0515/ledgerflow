import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountDto } from '@ledgerflow/shared';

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

import { computeCardGracePeriod, rankCreditCardsByGracePeriod } from '../src/lib/card-grace-period';
import { detectSpendingAnomalies } from '../src/lib/spending-anomalies';
import { computeFinancialFreedomMetrics } from '../src/lib/financial-freedom';
import { getByokKeyStorageMode, saveByokAiSettings } from '../src/lib/byok-ai';
import { getSavedUiMode, saveUiMode, subscribeUiMode } from '../src/lib/ui-mode';
import {
  disableLocalEncryption,
  enableLocalEncryption,
} from '../src/lib/local-data-encryption';
import { resetLocalCryptStateForTesting } from '../src/lib/local-crypto';
import {
  localCreateAccount,
  localCreateManualTransaction,
} from '../src/lib/local-engine/vault-core';
import {
  createStarterVault,
  loadVault,
  resetVaultCacheForTesting,
  saveVault,
} from '../src/lib/local-engine/vault-store';

function makeCard(overrides: Partial<AccountDto> = {}): AccountDto {
  return {
    id: 'card-1',
    name: 'HSBC Red',
    kind: 'liability',
    subType: 'credit_card',
    currency: 'HKD',
    icon: '💳',
    sortOrder: 1,
    balanceCents: 0,
    isActive: true,
    statementDay: 10,
    paymentDueDay: 5,
    createdAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

describe('LedgerFlow v4.3 新功能核心測試', () => {
  beforeEach(async () => {
    lsMap.clear();
    resetLocalCryptStateForTesting();
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(), { silentSync: true, bumpRevision: false });
    await saveByokAiSettings(null);
  });

  describe('1. 信用卡今日最長免息期（card-grace-period.ts）', () => {
    it('剛過截數日享最長 50+ 天黃金免息期；截數日當日落入本月結單', () => {
      const card = makeCard({ statementDay: 10, paymentDueDay: 5 });

      // 2026-12-11 HK 中午（剛過 10 號截數日 -> 計入 2027-01-10 結單，2027-02-05 還款，共 56 日）
      const afterStmt = computeCardGracePeriod(card, new Date('2026-12-11T04:00:00Z'))!;
      expect(afterStmt.nextStatementDateKey).toBe('2027-01-10');
      expect(afterStmt.paymentDueDateKey).toBe('2027-02-05');
      expect(afterStmt.graceDays).toBe(56);
      expect(afterStmt.isOptimalWindow).toBe(true);

      // 2026-12-10 HK 中午（截數日當日 -> 落入 2026-12-10 結單，2027-01-05 還款，共 26 日）
      const onStmt = computeCardGracePeriod(card, new Date('2026-12-10T04:00:00Z'))!;
      expect(onStmt.nextStatementDateKey).toBe('2026-12-10');
      expect(onStmt.paymentDueDateKey).toBe('2027-01-05');
      expect(onStmt.graceDays).toBe(26);
      expect(onStmt.isOptimalWindow).toBe(false);
    });

    it('支援同月還款日、2 月月尾 31 號鉗位及多卡免息期降序排名', () => {
      // 同月還款（每月 5 號截數、28 號還款）於 12 月 6 日消費 -> 2027-01-05 截數，2027-01-28 還款（53 日）
      const sameMonthDue = makeCard({
        id: 'card-same',
        name: 'Mox Credit',
        statementDay: 5,
        paymentDueDay: 28,
      });
      const resSame = computeCardGracePeriod(sameMonthDue, new Date('2026-12-06T04:00:00Z'))!;
      expect(resSame.nextStatementDateKey).toBe('2027-01-05');
      expect(resSame.paymentDueDateKey).toBe('2027-01-28');
      expect(resSame.graceDays).toBe(53);

      // 2026 平年 2 月底 31 號鉗位至 2026-02-28
      const endOfMonthCard = makeCard({
        id: 'card-31',
        name: 'Citi Cash Back',
        statementDay: 31,
        paymentDueDay: 25,
      });
      const febRes = computeCardGracePeriod(endOfMonthCard, new Date('2026-02-10T04:00:00Z'))!;
      expect(febRes.nextStatementDateKey).toBe('2026-02-28');
      expect(febRes.paymentDueDateKey).toBe('2026-03-25');
      expect(febRes.graceDays).toBe(43);

      // 排名過濾非信用卡／已停用／未設截數日之帳戶並按免息天數降序
      const archived = makeCard({ id: 'card-arch', isActive: false, statementDay: 5, paymentDueDay: 28 });
      const missingDays = makeCard({ id: 'card-none', statementDay: null, paymentDueDay: null });
      const ranked = rankCreditCardsByGracePeriod(
        [
          makeCard({ id: 'card-short', name: '短免息卡', statementDay: 20, paymentDueDay: 15 }),
          sameMonthDue,
          archived,
          missingDays,
        ],
        new Date('2026-12-06T04:00:00Z'),
      );
      expect(ranked).toHaveLength(2);
      expect(ranked[0]!.accountId).toBe('card-same');
      expect(ranked[0]!.graceDays).toBeGreaterThan(ranked[1]!.graceDays);
    });
  });

  describe('2. 消費異常與重複扣款雷達（spending-anomalies.ts）', () => {
    it('準確偵測 48 小時內重複扣款、分類開支飆升 >50% 與單筆大額異常', async () => {
      const v0 = await loadVault();
      const cash = v0.accounts.find((a) => a.name === '現金')!;
      const food = v0.accounts.find((a) => a.kind === 'expense' && a.name === '餐飲')!;
      const now = new Date('2026-12-15T04:00:00Z'); // 2026-12 週期（12/07–01/06）

      // 前 2 期餐飲各 HK$600（均值 HK$600）
      await localCreateManualTransaction({
        txKind: 'expense',
        merchantName: '十月餐飲',
        amountCents: 60_000,
        accountId: cash.id,
        expenseAccountId: food.id,
        occurredAt: '2026-10-15T12:00:00+08:00',
        originalCurrency: 'HKD',
        fxRate: 1,
        excludeFromBudget: false,
        isRecurring: false,
      });
      await localCreateManualTransaction({
        txKind: 'expense',
        merchantName: '十一月餐飲',
        amountCents: 60_000,
        accountId: cash.id,
        expenseAccountId: food.id,
        occurredAt: '2026-11-15T12:00:00+08:00',
        originalCurrency: 'HKD',
        fxRate: 1,
        excludeFromBudget: false,
        isRecurring: false,
      });

      // 本期重複扣款（12 小時內兩筆同額 HK$68 譚仔）+ 4 筆日常小額 + 1 筆 HK$1,500 大額異常
      await localCreateManualTransaction({
        txKind: 'expense',
        merchantName: '譚仔三哥',
        amountCents: 6_800,
        accountId: cash.id,
        expenseAccountId: food.id,
        occurredAt: '2026-12-14T12:00:00+08:00',
        originalCurrency: 'HKD',
        fxRate: 1,
        excludeFromBudget: false,
        isRecurring: false,
      });
      await localCreateManualTransaction({
        txKind: 'expense',
        merchantName: '譚仔三哥',
        amountCents: 6_800,
        accountId: cash.id,
        expenseAccountId: food.id,
        occurredAt: '2026-12-15T00:00:00+08:00',
        originalCurrency: 'HKD',
        fxRate: 1,
        excludeFromBudget: false,
        isRecurring: false,
      });
      for (let i = 0; i < 4; i++) {
        await localCreateManualTransaction({
          txKind: 'expense',
          merchantName: `咖啡 #${i}`,
          amountCents: 4_000,
          accountId: cash.id,
          expenseAccountId: food.id,
          occurredAt: `2026-12-1${i}T09:00:00+08:00`,
          originalCurrency: 'HKD',
          fxRate: 1,
          excludeFromBudget: false,
          isRecurring: false,
        });
      }
      await localCreateManualTransaction({
        txKind: 'expense',
        merchantName: 'Omakase 慶祝',
        amountCents: 150_000,
        accountId: cash.id,
        expenseAccountId: food.id,
        occurredAt: '2026-12-14T20:00:00+08:00',
        originalCurrency: 'HKD',
        fxRate: 1,
        excludeFromBudget: false,
        isRecurring: false,
      });

      const report = detectSpendingAnomalies(await loadVault(), 0, now);
      expect(report.duplicates).toHaveLength(1);
      expect(report.duplicates[0]!.merchantName).toBe('譚仔三哥');
      expect(report.duplicates[0]!.gapHours).toBe(12);

      expect(report.categorySpikes).toHaveLength(1);
      expect(report.categorySpikes[0]!.expenseAccountId).toBe(food.id);
      expect(report.categorySpikes[0]!.increasePct).toBeGreaterThan(50);

      expect(report.largeOutliers).toHaveLength(1);
      expect(report.largeOutliers[0]!.merchantName).toBe('Omakase 慶祝');
      expect(report.totalAlerts).toBe(3);
    });
  });

  describe('3. 緊急備用金月數 & FIRE 財務自由進度（financial-freedom.ts）', () => {
    it('精準計算 6 個月緊急備用金、4%/3.5% FIRE 目標與達標年數', async () => {
      const v0 = await loadVault();
      const bank = v0.accounts.find((a) => a.kind === 'asset' && a.subType === 'bank')!;
      const food = v0.accounts.find((a) => a.kind === 'expense')!;
      const now = new Date('2026-12-15T04:00:00Z');

      // 銀行入帳 HK$150,000，另建 MPF 戶口 HK$450,000；本期支出 HK$20,000、收入 HK$50,000
      await localCreateAccount({
        name: '強積金 MPF',
        kind: 'asset',
        subType: 'mpf',
        currency: 'HKD',
        initialBalanceCents: 45_000_000,
      });
      await localCreateManualTransaction({
        txKind: 'income',
        merchantName: '月薪',
        amountCents: 5_000_000,
        accountId: bank.id,
        occurredAt: '2026-12-08T10:00:00+08:00',
        originalCurrency: 'HKD',
        fxRate: 1,
        excludeFromBudget: false,
        isRecurring: false,
      });
      await localCreateManualTransaction({
        txKind: 'income',
        merchantName: '花紅（排除預算）',
        amountCents: 10_000_000,
        accountId: bank.id,
        occurredAt: '2026-12-09T10:00:00+08:00',
        originalCurrency: 'HKD',
        fxRate: 1,
        excludeFromBudget: true,
        isRecurring: false,
      });
      await localCreateManualTransaction({
        txKind: 'expense',
        merchantName: '本月總開支',
        amountCents: 2_000_000,
        accountId: bank.id,
        expenseAccountId: food.id,
        occurredAt: '2026-12-10T10:00:00+08:00',
        originalCurrency: 'HKD',
        fxRate: 1,
        excludeFromBudget: false,
        isRecurring: false,
      });

      const vault = await loadVault();
      // 自由流動 = 130,000 HKD，月均開支 = 20,000 HKD -> 緊急備用金 6.5 個月（healthy）
      // 總淨資產 = 130,000 + 450,000 = 580,000 HKD；4% FIRE 目標 = 20,000 * 300 = 6,000,000 HKD
      const m4 = computeFinancialFreedomMetrics(vault, { withdrawalRateBps: 400, now });
      expect(m4.monthlyExpenseBaselineCents).toBe(2_000_000);
      expect(m4.freeLiquidCents).toBe(13_000_000);
      expect(m4.emergencyMonths).toBe(6.5);
      expect(m4.emergencyLevel).toBe('healthy');
      expect(m4.totalNetWorthCents).toBe(58_000_000);
      expect(m4.fireTargetCents).toBe(600_000_000);
      expect(m4.fireProgressPct).toBe(9.7);
      expect(m4.estimatedYearsToFire).not.toBeNull();
      expect(m4.estimatedYearsToFire!).toBeGreaterThan(0);

      // 保守 3.5% 法則目標金額高於 4%
      const m35 = computeFinancialFreedomMetrics(vault, { withdrawalRateBps: 350, now });
      expect(m35.fireTargetCents).toBeGreaterThan(m4.fireTargetCents);
    });
  });

  describe('4. BYOK 金鑰安全儲存模式狀態（getByokKeyStorageMode）', () => {
    it('準確辨識 none / session_only / local_storage / local_encrypted 四種 Web 狀態', async () => {
      expect(getByokKeyStorageMode()).toBe('none');

      await saveByokAiSettings({
        provider: 'openrouter',
        apiKey: 'sk-or-session',
        model: 'google/gemini-2.0-flash-exp:free',
        baseUrl: 'https://openrouter.ai/api/v1/chat/completions',
        sessionOnly: true,
      });
      expect(getByokKeyStorageMode()).toBe('session_only');

      await saveByokAiSettings({
        provider: 'openrouter',
        apiKey: 'sk-or-plain',
        model: 'google/gemini-2.0-flash-exp:free',
        baseUrl: 'https://openrouter.ai/api/v1/chat/completions',
      });
      expect(getByokKeyStorageMode()).toBe('local_storage');

      await enableLocalEncryption('2468');
      await saveByokAiSettings({
        provider: 'openrouter',
        apiKey: 'sk-or-sealed',
        model: 'google/gemini-2.0-flash-exp:free',
        baseUrl: 'https://openrouter.ai/api/v1/chat/completions',
      });
      expect(getByokKeyStorageMode()).toBe('local_encrypted');
      await disableLocalEncryption('2468');
    }, 30_000);
  });

  describe('5. v4.4 精簡模式 / 專業模式偏好切換（ui-mode.ts）', () => {
    it('預設為精簡模式（simple），支援持久化與即時訂閱廣播', () => {
      expect(getSavedUiMode()).toBe('simple');
      const seen: string[] = [];
      const unsub = subscribeUiMode((m) => seen.push(m));

      saveUiMode('pro');
      expect(getSavedUiMode()).toBe('pro');
      saveUiMode('simple');
      expect(getSavedUiMode()).toBe('simple');
      expect(seen).toEqual(['pro', 'simple']);

      unsub();
      saveUiMode('pro');
      expect(seen).toEqual(['pro', 'simple']);
    });
  });
});
