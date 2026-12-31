import { beforeEach, describe, expect, it } from 'vitest';
import { fetchLocalLedger } from '../src/lib/local-engine/vault-analytics';
import { localCreateManualTransaction } from '../src/lib/local-engine/vault-core';
import {
  createStarterVault,
  loadVault,
  resetVaultCacheForTesting,
  saveVault,
} from '../src/lib/local-engine/vault-store';
import {
  distributeMonthlyBudgetAcrossEnvelopes,
  extractRecentFrequentMerchants,
  parsePastedQuickEntryText,
} from '../src/lib/quick-paste-draft';

const FIXED_NOW = new Date('2026-12-20T04:00:00Z');

describe('v11.12 Stage 1 UX speed, PWA clipboard paste, and budget onboarding', () => {
  beforeEach(async () => {
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(FIXED_NOW), {
      silentSync: true,
      bumpRevision: false,
    });
  });

  describe('parsePastedQuickEntryText', () => {
    it('parses ledgerflow:// shortcut URL into needs_confirmation draft without committing even if token is present', async () => {
      const vault = await loadVault();
      const raw =
        'ledgerflow://?auto=1&token=fake-should-be-stripped&merchant=Sushiro%20Jordan%20JD%20Mall&amount=9400&currency=JPY';
      const res = await parsePastedQuickEntryText(raw, vault);
      expect(res.kind).toBe('draft');
      if (res.kind === 'draft') {
        expect(res.source).toBe('shortcut_url');
        expect(res.draft.merchantName).toBe('壽司郎');
        expect(res.draft.originalCurrency).toBe('JPY');
        expect(res.draft.originalAmountCents).toBe(940_000);
        expect(res.draft.expenseAccountName).toBe('餐飲');
        expect(res.draft.note).toContain('分店：Jordan JD Mall');
      }
      const after = await loadVault();
      expect(after.entries.length).toBe(0);
    });

    it('extracts https:// shortcut URL wrapped inside surrounding text', async () => {
      const vault = await loadVault();
      const raw =
        '核對資料後點擊連結：https://terrychow0515.github.io/ledgerflow/?auto=1&review=1&merchant=Cafe&amount=58';
      const res = await parsePastedQuickEntryText(raw, vault);
      expect(res.kind).toBe('draft');
      if (res.kind === 'draft') {
        expect(res.source).toBe('shortcut_url');
        expect(res.draft.merchantName).toBe('Cafe');
        expect(res.draft.amountCents).toBe(5800);
        expect(res.draft.expenseAccountName).toBe('餐飲');
      }
    });

    it('blocks OTP verification SMS messages', async () => {
      const vault = await loadVault();
      const res = await parsePastedQuickEntryText(
        '您的銀行一次性驗證碼為 583921，請勿向他人透露。',
        vault,
      );
      expect(res.kind).toBe('otp_blocked');
    });

    it('parses real HK bank spending SMS locally', async () => {
      const vault = await loadVault();
      const res = await parsePastedQuickEntryText(
        'HSBC: 您已於 2026-12-20 於 壽司郎 消費 HKD 378.00。',
        vault,
      );
      expect(res.kind).toBe('draft');
      if (res.kind === 'draft') {
        expect(res.source).toBe('hk_sms');
        expect(res.draft.amountCents).toBe(37_800);
      }
    });

    it('parses Cantonese natural-language expense text', async () => {
      const vault = await loadVault();
      const res = await parsePastedQuickEntryText('用 現金 食譚仔 68 蚊', vault);
      expect(res.kind).toBe('draft');
      if (res.kind === 'draft') {
        expect(res.source).toBe('cantonese_text');
        expect(res.draft.amountCents).toBe(6800);
      }
    });
  });

  describe('extractRecentFrequentMerchants', () => {
    it('returns empty array when vault has no entries (strict zero fake data)', () => {
      expect(extractRecentFrequentMerchants([], { now: FIXED_NOW })).toEqual([]);
    });

    it('ranks frequent real expense merchants within last 45 days and carries last account/category', async () => {
      const led = await fetchLocalLedger();
      const bank = led.assetAccounts.find((a) => a.name === '銀行戶口')!;
      const cash = led.assetAccounts.find((a) => a.name === '現金')!;
      const food = led.expenseAccounts.find((a) => a.name === '餐飲')!;
      const transport = led.expenseAccounts.find((a) => a.name === '交通')!;

      // 2 recent entries for 譚仔
      await localCreateManualTransaction({
        txKind: 'expense',
        merchantName: '譚仔三哥',
        amountCents: 6800,
        accountId: bank.id,
        expenseAccountId: food.id,
        occurredAt: '2026-12-10T12:00:00Z',
        originalCurrency: 'HKD',
        fxRate: 1,
        excludeFromBudget: false,
        isRecurring: false,
      });
      await localCreateManualTransaction({
        txKind: 'expense',
        merchantName: '譚仔三哥',
        amountCents: 7200,
        accountId: cash.id,
        expenseAccountId: food.id,
        occurredAt: '2026-12-18T12:00:00Z',
        originalCurrency: 'HKD',
        fxRate: 1,
        excludeFromBudget: false,
        isRecurring: false,
      });
      // 1 recent entry for 港鐵
      await localCreateManualTransaction({
        txKind: 'expense',
        merchantName: '港鐵',
        amountCents: 1400,
        accountId: bank.id,
        expenseAccountId: transport.id,
        occurredAt: '2026-12-19T12:00:00Z',
        originalCurrency: 'HKD',
        fxRate: 1,
        excludeFromBudget: false,
        isRecurring: false,
      });
      // 1 stale entry > 45 days old (should be excluded)
      await localCreateManualTransaction({
        txKind: 'expense',
        merchantName: '很久以前商戶',
        amountCents: 9900,
        accountId: bank.id,
        expenseAccountId: food.id,
        occurredAt: '2026-10-01T12:00:00Z',
        originalCurrency: 'HKD',
        fxRate: 1,
        excludeFromBudget: false,
        isRecurring: false,
      });

      const vault = await loadVault();
      const top = extractRecentFrequentMerchants(vault.entries, {
        lookbackDays: 45,
        limit: 6,
        now: FIXED_NOW,
      });
      expect(top.length).toBe(2);
      expect(top[0]?.merchantName).toBe('譚仔三哥');
      expect(top[0]?.count).toBe(2);
      expect(top[0]?.lastAccountId).toBe(cash.id);
      expect(top[0]?.lastExpenseAccountId).toBe(food.id);
      expect(top[1]?.merchantName).toBe('港鐵');
    });
  });

  describe('distributeMonthlyBudgetAcrossEnvelopes', () => {
    it('distributes HK$10,000 across 6 envelopes with exact integer-cent sum', () => {
      const envs = [
        { expenseAccountId: 'a', expenseAccountName: '餐飲', allocatedCents: 450_000 },
        { expenseAccountId: 'b', expenseAccountName: '交通', allocatedCents: 120_000 },
        { expenseAccountId: 'c', expenseAccountName: '日常雜費', allocatedCents: 150_000 },
        { expenseAccountId: 'd', expenseAccountName: '娛樂購物', allocatedCents: 150_000 },
        { expenseAccountId: 'e', expenseAccountName: '固定訂閱', allocatedCents: 50_000 },
        { expenseAccountId: 'f', expenseAccountName: '醫療保健', allocatedCents: 50_000 },
      ];
      const dist = distributeMonthlyBudgetAcrossEnvelopes(1_000_000, envs);
      const values = Object.values(dist);
      expect(values.every((v) => v >= 0 && Number.isInteger(v))).toBe(true);
      expect(values.reduce((s, v) => s + v, 0)).toBe(1_000_000);
    });

    it('handles zero total and zero-weight envelopes cleanly using default HK ratios', () => {
      const envs = [
        { expenseAccountId: 'a', expenseAccountName: '餐飲', allocatedCents: 0 },
        { expenseAccountId: 'b', expenseAccountName: '交通', allocatedCents: 0 },
        { expenseAccountId: 'c', expenseAccountName: '日常雜費', allocatedCents: 0 },
      ];
      expect(distributeMonthlyBudgetAcrossEnvelopes(0, envs)).toEqual({
        a: 0,
        b: 0,
        c: 0,
      });

      const dist = distributeMonthlyBudgetAcrossEnvelopes(600_000, envs);
      expect(Object.values(dist).reduce((s, v) => s + v, 0)).toBe(600_000);
      expect(dist.a!).toBeGreaterThan(dist.b!);
    });
  });
});
