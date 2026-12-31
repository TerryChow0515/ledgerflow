import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  askByokAiAssistant,
  readByokAiSettingsSync,
  saveByokAiSettings,
  validateByokAiBaseUrl,
} from '../src/lib/byok-ai';
import { fetchLocalLedger } from '../src/lib/local-engine/vault-analytics';
import {
  localCreateAccount,
  localCreateManualTransaction,
  localCreateTemplate,
  localDeletePaymentAccount,
  localDeleteTransaction,
  localGetPaymentAccountUsage,
} from '../src/lib/local-engine/vault-core';
import {
  createStarterVault,
  loadVault,
  resetVaultCacheForTesting,
  saveVault,
} from '../src/lib/local-engine/vault-store';

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

describe('v11.11 safe payment account deletion & Home GPU AI provider', () => {
  const originalWindow = globalThis.window;
  const originalFetch = globalThis.fetch;

  beforeEach(async () => {
    const ls = createMemoryStorage();
    const ss = createMemoryStorage();
    vi.stubGlobal('window', {
      localStorage: ls,
      sessionStorage: ss,
      location: { origin: 'https://terrychow0515.github.io' },
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    });
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(new Date('2026-12-12T04:00:00Z')), {
      silentSync: true,
      bumpRevision: false,
    });
  });

  afterEach(async () => {
    await saveByokAiSettings(null).catch(() => undefined);
    vi.stubGlobal('window', originalWindow);
    vi.stubGlobal('fetch', originalFetch);
    vi.restoreAllMocks();
  });

  describe('localDeletePaymentAccount', () => {
    it('hard-deletes an unused payment account and cleans linked templates & metadata', async () => {
      const { account: tempBank } = await localCreateAccount({
        name: '臨時銀行戶口',
        kind: 'asset',
        subType: 'bank',
        currency: 'HKD',
        icon: 'bank',
        initialBalanceCents: 0,
      });
      await localCreateTemplate({
        title: '臨時範本',
        icon: 'zap',
        txKind: 'expense',
        merchantName: '測試',
        accountId: tempBank.id,
        excludeFromBudget: false,
      });

      const usage = await localGetPaymentAccountUsage(tempBank.id);
      expect(usage.usageCount).toBe(0);

      const res = await localDeletePaymentAccount(tempBank.id);
      expect(res).toEqual({ deleted: true, mode: 'hard_delete', usageCount: 0 });

      const vault = await loadVault();
      expect(vault.accounts.some((a) => a.id === tempBank.id)).toBe(false);
      expect(vault.quickTemplates.find((t) => t.title === '臨時範本')?.accountId).toBeNull();
    });

    it('blocks deleting the very last active payment account', async () => {
      const led = await fetchLocalLedger();
      const all = [...led.assetAccounts, ...led.liabilityAccounts];
      for (const acc of all.slice(0, -1)) {
        await localDeletePaymentAccount(acc.id);
      }
      const last = all[all.length - 1]!;
      await expect(localDeletePaymentAccount(last.id)).rejects.toThrow(/至少須保留 1 個使用中帳戶/);
    });

    it('requires resolution (409) when history exists, and supports archive mode', async () => {
      const led = await fetchLocalLedger();
      const bank = led.assetAccounts.find((a) => a.name === '銀行戶口')!;
      const food = led.expenseAccounts.find((a) => a.name === '餐飲')!;
      await localCreateManualTransaction({
        txKind: 'expense',
        merchantName: '早餐',
        amountCents: 4500,
        accountId: bank.id,
        expenseAccountId: food.id,
        originalCurrency: 'HKD',
        fxRate: 1,
        excludeFromBudget: false,
        isRecurring: false,
      });

      await expect(localDeletePaymentAccount(bank.id)).rejects.toThrow(/1 筆歷史交易紀錄/);

      const archived = await localDeletePaymentAccount(bank.id, { mode: 'archive' });
      expect(archived).toEqual({ deleted: false, mode: 'archived', usageCount: 1 });
      const vault = await loadVault();
      expect(vault.accounts.find((a) => a.id === bank.id)?.isActive).toBe(false);
    });

    it('reassigns active + trashed entries to same-kind account and rejects cross-kind target', async () => {
      const led = await fetchLocalLedger();
      const bank = led.assetAccounts.find((a) => a.name === '銀行戶口')!;
      const cash = led.assetAccounts.find((a) => a.name === '現金')!;
      const card = led.liabilityAccounts.find((a) => a.name === '信用卡')!;
      const food = led.expenseAccounts.find((a) => a.name === '餐飲')!;

      await localCreateManualTransaction({
        txKind: 'expense',
        merchantName: '午餐',
        amountCents: 6800,
        accountId: bank.id,
        expenseAccountId: food.id,
        originalCurrency: 'HKD',
        fxRate: 1,
        excludeFromBudget: false,
        isRecurring: false,
      });
      const toTrash = await localCreateManualTransaction({
        txKind: 'expense',
        merchantName: '廢棄交易',
        amountCents: 1200,
        accountId: bank.id,
        expenseAccountId: food.id,
        originalCurrency: 'HKD',
        fxRate: 1,
        excludeFromBudget: false,
        isRecurring: false,
      });
      await localDeleteTransaction(toTrash.entry.id);

      await expect(
        localDeletePaymentAccount(bank.id, {
          mode: 'reassign',
          reassignToAccountId: card.id,
        }),
      ).rejects.toThrow(/同類型目標帳戶/);

      const res = await localDeletePaymentAccount(bank.id, {
        mode: 'reassign',
        reassignToAccountId: cash.id,
      });
      expect(res.deleted).toBe(true);
      expect(res.mode).toBe('reassigned');
      expect(res.usageCount).toBe(2);

      const vault = await loadVault();
      expect(vault.accounts.some((a) => a.id === bank.id)).toBe(false);
      expect(vault.accounts.find((a) => a.id === cash.id)?.balanceCents).toBe(-6800);
      expect(vault.entries[0]?.lines.some((l) => l.accountId === cash.id)).toBe(true);
      expect(vault.trashedEntries?.[0]?.entry.lines.some((l) => l.accountId === cash.id)).toBe(
        true,
      );
    });

    it('purges account and its associated entries while recomputing unaffected accounts', async () => {
      const led = await fetchLocalLedger();
      const bank = led.assetAccounts.find((a) => a.name === '銀行戶口')!;
      const cash = led.assetAccounts.find((a) => a.name === '現金')!;
      const food = led.expenseAccounts.find((a) => a.name === '餐飲')!;

      await localCreateManualTransaction({
        txKind: 'expense',
        merchantName: '現金咖啡',
        amountCents: 3800,
        accountId: cash.id,
        expenseAccountId: food.id,
        originalCurrency: 'HKD',
        fxRate: 1,
        excludeFromBudget: false,
        isRecurring: false,
      });
      await localCreateManualTransaction({
        txKind: 'transfer',
        merchantName: '提款',
        amountCents: 100_000,
        accountId: bank.id,
        counterAccountId: cash.id,
        originalCurrency: 'HKD',
        fxRate: 1,
        excludeFromBudget: false,
        isRecurring: false,
      });

      const res = await localDeletePaymentAccount(bank.id, { mode: 'purge' });
      expect(res).toEqual({ deleted: true, mode: 'purged', usageCount: 1 });

      const vault = await loadVault();
      expect(vault.accounts.some((a) => a.id === bank.id)).toBe(false);
      expect(vault.entries.length).toBe(1);
      // After purging bank->cash transfer, cash only reflects the -HK$38 coffee entry
      expect(vault.accounts.find((a) => a.id === cash.id)?.balanceCents).toBe(-3800);
    });
  });

  describe('home_gpu BYOK AI provider', () => {
    it('supports HTTPS relay and private LAN URLs for home_gpu while keeping default validation strict', async () => {
      expect(() => validateByokAiBaseUrl('http://api.openai.com/v1')).toThrow();
      expect(() => validateByokAiBaseUrl('http://192.168.1.50:8787/v1')).toThrow();
      expect(
        validateByokAiBaseUrl('http://192.168.1.50:8787/v1', { allowLan: true }),
      ).toBe('http://192.168.1.50:8787/v1');

      await saveByokAiSettings({
        provider: 'home_gpu',
        apiKey: 'gpu-test-token',
        model: 'qwen2.5vl:7b',
        baseUrl: 'https://ledgerflow-ocr-relay.terry-hk-app.workers.dev/v1/chat/completions',
      });
      const restored = readByokAiSettingsSync();
      expect(restored?.provider).toBe('home_gpu');
      expect(restored?.model).toBe('qwen2.5vl:7b');
    });

    it('calls /v1/chat/completions when Home GPU is online and returns parsed response', async () => {
      await saveByokAiSettings({
        provider: 'home_gpu',
        apiKey: 'gpu-test-token',
        model: 'qwen2.5vl:7b',
        baseUrl: 'http://192.168.1.88:8787',
      });

      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  intent: 'qa_answer',
                  answer: '屋企 GPU 測試回覆正常',
                  drafts: [],
                }),
              },
            },
          ],
        }),
      });
      vi.stubGlobal('fetch', fetchMock);

      const res = await askByokAiAssistant({
        message: '今期洗咗幾多？',
        history: [],
        includeMerchants: true,
        includeNotes: false,
      });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock.mock.calls[0]?.[0]).toBe('http://192.168.1.88:8787/v1/chat/completions');
      expect(res.answer).toBe('屋企 GPU 測試回覆正常');
    });

    it('gracefully falls back to offline local assistant when Home GPU is offline', async () => {
      await saveByokAiSettings({
        provider: 'home_gpu',
        apiKey: 'gpu-test-token',
        model: 'qwen2.5vl:7b',
        baseUrl: 'https://ledgerflow-ocr-relay.terry-hk-app.workers.dev',
      });

      const fetchMock = vi.fn().mockResolvedValue({
        ok: false,
        status: 503,
        json: async () => ({ error: { message: 'Home GPU offline' } }),
      });
      vi.stubGlobal('fetch', fetchMock);

      const res = await askByokAiAssistant({
        message: '今期洗咗幾多？',
        history: [],
        includeMerchants: true,
        includeNotes: false,
      });

      expect(res.intent).toBe('qa_answer');
      expect(res.answer).toContain('屋企 GPU 目前離線或未回應');
    });
  });
});
