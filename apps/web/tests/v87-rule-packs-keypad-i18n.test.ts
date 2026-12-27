import { beforeEach, describe, expect, it } from 'vitest';
import {
  formatCalculatorExpressionWithCommas,
  hasExcessDecimalPrecision,
} from '../src/lib/calculator';
import { formatFriendlyErrorMessage } from '../src/lib/error-i18n';
import {
  applyRulePackToVault,
  HK_BUILTIN_RULE_PACKS,
  parseImportedRulePackJson,
} from '../src/lib/hk-rule-packs';
import { buildDeidentifiedLearningPayload } from '../src/lib/learning-sync';
import {
  createStarterVault,
  loadVault,
  resetVaultCacheForTesting,
  saveVault,
} from '../src/lib/local-engine/vault-store';
import { inspectVaultIntegritySync } from '../src/lib/vault-health';

describe('v8.7 HK Rule Packs, Keypad Thousands & Rounding Hint, Error i18n', () => {
  beforeEach(async () => {
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(), { silentSync: true, bumpRevision: false });
  });

  it('formats calculator expressions with thousands commas and detects >2 decimal precision', () => {
    expect(formatCalculatorExpressionWithCommas('123456.78')).toBe('123,456.78');
    expect(formatCalculatorExpressionWithCommas('12000+5500.5')).toBe('12,000+5,500.5');
    expect(formatCalculatorExpressionWithCommas('1000.')).toBe('1,000.');
    expect(formatCalculatorExpressionWithCommas('')).toBe('');

    expect(hasExcessDecimalPrecision('12.345', 12.345)).toBe(true);
    expect(hasExcessDecimalPrecision('10÷3', 10 / 3)).toBe(true);
    expect(hasExcessDecimalPrecision('12.34', 12.34)).toBe(false);
    expect(hasExcessDecimalPrecision('10÷2', 5)).toBe(false);
  });

  it('translates raw English runtime/network/storage/JSON errors into HK Traditional Chinese', () => {
    expect(formatFriendlyErrorMessage(new TypeError('Failed to fetch'))).toContain('網絡連線失敗');
    expect(formatFriendlyErrorMessage(new Error('QuotaExceededError: storage full'))).toContain('本機儲存空間不足');
    expect(formatFriendlyErrorMessage(new Error('AbortError: signal is aborted'))).toContain('逾時');
    expect(formatFriendlyErrorMessage(new SyntaxError('Unexpected token x in JSON'))).toContain('格式損毀');
    expect(formatFriendlyErrorMessage(new Error('帳戶名稱不可為空'))).toBe('帳戶名稱不可為空');
  });

  it('applies built-in HK rule packs idempotently without duplicating rules', async () => {
    const diningPack = HK_BUILTIN_RULE_PACKS.find((p) => p.id === 'hk-dining')!;
    const first = await applyRulePackToVault(diningPack.rules);
    expect(first.addedCount).toBeGreaterThan(0);
    expect(first.addedCount + first.skippedExistingCount).toBe(diningPack.rules.length);
    expect(first.unmatchedCategoryCount).toBe(0);

    const second = await applyRulePackToVault(diningPack.rules);
    expect(second.addedCount).toBe(0);
    expect(second.skippedExistingCount).toBe(diningPack.rules.length);

    const vAfter = await loadVault();
    expect(inspectVaultIntegritySync(vAfter, 0).status).toBe('healthy');
  });

  it('parses both DeidentifiedLearningBatchDto and community rule pack JSON while stripping PII entries', async () => {
    const vault = await loadVault();
    const food = vault.accounts.find((a) => a.name === '餐飲')!;
    const batch = buildDeidentifiedLearningPayload(
      {
        version: 1,
        merchantRules: [
          {
            id: 'mr-1',
            normalizedPattern: 'bakehouse',
            displayPattern: 'Bakehouse',
            canonicalMerchantName: 'Bakehouse',
            txKind: 'expense',
            expenseAccountId: food.id,
            expenseAccountName: '餐飲',
            confidence: 0.9,
            confirmCount: 3,
            correctionCount: 0,
            overrideCount: 0,
            source: 'quick_entry',
            isActive: true,
            updatedAt: '2026-12-27T00:00:00.000Z',
          },
        ],
        bankHints: [],
        updatedAt: '2026-12-27T00:00:00.000Z',
      },
      vault.accounts,
    );

    const parsedBatch = parseImportedRulePackJson(JSON.stringify(batch));
    expect(parsedBatch.rules).toHaveLength(1);
    expect(parsedBatch.rules[0]!.keyword).toBe('Bakehouse');
    expect(parsedBatch.rules[0]!.categoryHint).toBe('餐飲');

    const communityJson = JSON.stringify({
      name: '社群茶餐廳包',
      rules: [
        { keyword: '華星冰室', category: '餐飲' },
        { keyword: 'HKID A123456(7)', category: '餐飲' },
        { keyword: '012-875-1-012345-6', category: '餐飲' },
        { keyword: '敏華冰廳', categoryHint: '餐飲' },
      ],
    });
    const parsedComm = parseImportedRulePackJson(communityJson);
    expect(parsedComm.packName).toBe('社群茶餐廳包');
    expect(parsedComm.skippedPiiCount).toBe(2);
    expect(parsedComm.rules.map((r) => r.keyword)).toEqual(['華星冰室', '敏華冰廳']);
  });
});
