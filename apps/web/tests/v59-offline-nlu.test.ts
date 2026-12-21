import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  createStarterVault,
  loadVault,
  recomputeReservedFundFromSinkingFunds,
  resetVaultCacheForTesting,
  saveVault,
} from '../src/lib/local-engine/vault-store';
import {
  askOfflineLocalAssistant,
  classifyOfflineIntent,
  extractPriceCentsFromQuery,
} from '../src/lib/offline-assistant';
import { saveVaultTripBudgets } from '../src/lib/trip-budget';

describe('v5.9 Offline Cantonese Colloquial NLU Intent Scoring', () => {
  beforeEach(async () => {
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(), { silentSync: true, bumpRevision: false });
  });

  it('extracts Cantonese colloquial amounts like 萬二 and 兩萬五', () => {
    expect(extractPriceCentsFromQuery('想換部萬二蚊左右嘅電腦')).toBe(1_200_000);
    expect(extractPriceCentsFromQuery('兩萬五買唔買得起')).toBe(2_500_000);
    expect(extractPriceCentsFromQuery('大概 1.5 萬')).toBe(1_500_000);
  });

  it('understands colloquial purchase phrasing without rigid keywords and auto-links matching sinking fund', async () => {
    const v = await loadVault();
    v.sinkingFunds = [
      {
        id: 'sf-pc',
        name: '電腦儲蓄罐',
        icon: '💻',
        color: '#007AFF',
        targetAmountCents: 1_200_000,
        currentAmountCents: 500_000,
        targetDate: null,
        isActive: true,
        sortOrder: 0,
        createdAt: '2026-10-01T00:00:00Z',
        updatedAt: '2026-12-01T00:00:00Z',
      },
    ];
    recomputeReservedFundFromSinkingFunds(v);
    await saveVault(v, { silentSync: true, bumpRevision: false });

    const res = await askOfflineLocalAssistant('舊機好慢，想換部萬二蚊左右嘅頂唔頂得順？');
    expect(res.intent).toBe('qa_answer');
    expect(res.answer).toContain('電腦買前評估');
    expect(res.answer).toContain('電腦儲蓄罐');
    expect(res.answer).toContain('HK$12,000');
  });

  it('dynamically routes destination/currency colloquial queries to trip_budget', async () => {
    await saveVaultTripBudgets([
      {
        id: 'trip-osaka',
        name: '關西之旅',
        icon: '🇯🇵',
        tag: '日本旅行',
        currency: 'JPY',
        budgetHkdCents: 1_500_000,
        startDateKey: '2026-12-20',
        endDateKey: '2026-12-28',
        createdAt: '2026-12-01T00:00:00Z',
      },
    ]);

    const res = await askOfflineLocalAssistant('大阪仲可以洗幾多？');
    expect(res.intent).toBe('qa_answer');
    expect(res.answer).toContain('關西之旅');
    expect(res.answer).toContain('JPY');
    expect(res.answer).toContain('HK$15,000');
  });

  it('answers colloquial vault health and sinking fund / savings rate queries offline', async () => {
    const healthRes = await askOfflineLocalAssistant('我個帳本健唔健康？有冇重複扣款？');
    expect(healthRes.intent).toBe('qa_answer');
    expect(healthRes.answer).toContain('本機帳本健康體檢');
    expect(healthRes.answer).toContain('疑似重複扣款');

    const savingsRes = await askOfflineLocalAssistant('我近排儲蓄率點樣？');
    expect(savingsRes.intent).toBe('qa_answer');
    expect(savingsRes.answer).toContain('近 6 期');
  });

  it('keeps natural Cantonese transaction logging routed to entry_draft', async () => {
    const vault = await loadVault();
    const match = classifyOfflineIntent('今朝食譚仔 68 蚊', vault, []);
    expect(match.intent).toBe('entry_draft');

    const res = await askOfflineLocalAssistant('今朝食譚仔 68 蚊');
    expect(res.intent).toBe('entry_draft');
    expect(res.drafts.length).toBeGreaterThan(0);
    expect(res.drafts[0]?.amountCents).toBe(6_800);
  });
});
