import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const lsMap = new Map<string, string>();
const ssMap = new Map<string, string>();

vi.stubGlobal('navigator', { onLine: true });
vi.stubGlobal('window', {
  localStorage: {
    getItem: (k: string) => (lsMap.has(k) ? lsMap.get(k)! : null),
    setItem: (k: string, v: string) => void lsMap.set(k, v),
    removeItem: (k: string) => void lsMap.delete(k),
    clear: () => void lsMap.clear(),
  },
  sessionStorage: {
    getItem: (k: string) => (ssMap.has(k) ? ssMap.get(k)! : null),
    setItem: (k: string, v: string) => void ssMap.set(k, v),
    removeItem: (k: string) => void ssMap.delete(k),
    clear: () => void ssMap.clear(),
  },
  addEventListener: vi.fn(),
  removeEventListener: vi.fn(),
  dispatchEvent: vi.fn(),
  setTimeout: ((...args: Parameters<typeof setTimeout>) =>
    globalThis.setTimeout(...args)) as typeof setTimeout,
  clearTimeout: ((id: ReturnType<typeof setTimeout>) =>
    globalThis.clearTimeout(id)) as typeof clearTimeout,
});

import { askByokAiAssistant, saveByokAiSettings } from '../src/lib/byok-ai';
import {
  extractPriceCentsFromQuery,
  extractPurchaseItemName,
} from '../src/lib/offline-assistant';
import { localCreateManualTransaction } from '../src/lib/local-engine/vault-core';
import {
  createStarterVault,
  loadVault,
  resetVaultCacheForTesting,
  saveVault,
} from '../src/lib/local-engine/vault-store';

describe('v5.4 Offline-First Cantonese Assistant Fallback', () => {
  beforeEach(async () => {
    lsMap.clear();
    ssMap.clear();
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(), { silentSync: true, bumpRevision: false });
    await saveByokAiSettings(null);
  });

  it('extracts HKD prices (萬/千/$,) and item names cleanly', () => {
    expect(extractPriceCentsFromQuery('我想買一部 $10,000 電腦')).toBe(1_000_000);
    expect(extractPriceCentsFromQuery('想買 1.5萬 MacBook')).toBe(1_500_000);
    expect(extractPriceCentsFromQuery('想買 8千 新手機')).toBe(800_000);
    expect(extractPriceCentsFromQuery('我想買一部電腦')).toBeNull();
    expect(extractPurchaseItemName('我想買一部 $10,000 電腦')).toBe('電腦');
    expect(extractPurchaseItemName('想買 1.5萬 MacBook')).toBe('MacBook');
  });

  it('answers computer purchase affordability locally when no BYOK AI Key is configured', async () => {
    const res = await askByokAiAssistant({
      message: '我想買一部 $10,000 電腦，幫我計下買唔買得起同點儲錢',
    });

    expect(res.intent).toBe('qa_answer');
    expect(res.answer).toContain('電腦買前評估');
    expect(res.answer).toContain('建議價位參考');
    expect(res.answer).toContain('12 期免息分期');
  });

  it('answers credit card balances and parses Cantonese voice drafts without an API key', async () => {
    const v0 = await loadVault();
    const card = v0.accounts.find((a) => a.kind === 'liability' && a.isActive)!;
    const food = v0.accounts.find((a) => a.kind === 'expense' && a.name === '餐飲')!;
    await localCreateManualTransaction({
      txKind: 'expense',
      merchantName: '譚仔',
      amountCents: 6_800,
      accountId: card.id,
      expenseAccountId: food.id,
      occurredAt: new Date().toISOString(),
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: false,
      isRecurring: false,
    });

    const cardRes = await askByokAiAssistant({ message: '我而家各張信用卡爭幾多錢？' });
    expect(cardRes.intent).toBe('qa_answer');
    expect(cardRes.answer).toContain('HK$68.00');

    const draftRes = await askByokAiAssistant({ message: '食譚仔 68 蚊' });
    expect(draftRes.intent).toBe('entry_draft');
    expect(draftRes.drafts).toHaveLength(1);
    expect(draftRes.drafts[0]!.amountCents).toBe(6_800);
  });
});
