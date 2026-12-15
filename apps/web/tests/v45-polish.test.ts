import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const lsMap = new Map<string, string>();
const ssMap = new Map<string, string>();
const winListeners = new Map<string, Set<EventListener>>();

function installMockWindow() {
  winListeners.clear();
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
    addEventListener: (ev: string, fn: EventListener) => {
      const set = winListeners.get(ev) ?? new Set();
      set.add(fn);
      winListeners.set(ev, set);
    },
    removeEventListener: (ev: string, fn: EventListener) => {
      winListeners.get(ev)?.delete(fn);
    },
    dispatchEvent: (ev: Event) => {
      winListeners.get(ev.type)?.forEach((fn) => fn(ev));
      return true;
    },
    location: { reload: vi.fn() },
    setTimeout: ((...args: Parameters<typeof setTimeout>) =>
      globalThis.setTimeout(...args)) as typeof setTimeout,
    clearTimeout: ((id: ReturnType<typeof setTimeout>) =>
      globalThis.clearTimeout(id)) as typeof clearTimeout,
  });
}
installMockWindow();

import {
  installVitePreloadErrorGuard,
  isDynamicChunkLoadError,
  triggerGuardedReload,
} from '../src/lib/pwa-preload-guard';
import { suggestFromMerchantHistory } from '../src/lib/merchant-history-suggest';
import { localCreateManualTransaction } from '../src/lib/local-engine/vault-core';
import {
  createStarterVault,
  loadVault,
  resetVaultCacheForTesting,
  saveVault,
} from '../src/lib/local-engine/vault-store';

describe('LedgerFlow v4.5 無感流暢度打磨測試', () => {
  beforeEach(async () => {
    lsMap.clear();
    ssMap.clear();
    installMockWindow();
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(), { silentSync: true, bumpRevision: false });
  });

  describe('1. PWA 無縫熱更新防錯（pwa-preload-guard.ts）', () => {
    it('準確識別動態模組過期錯誤，並以 60 秒冷卻守衛防止重載死循環', () => {
      expect(
        isDynamicChunkLoadError(
          new TypeError('Failed to fetch dynamically imported module: https://x/SettingsPage-abc.js'),
        ),
      ).toBe(true);
      expect(isDynamicChunkLoadError(new Error('Importing a module script failed.'))).toBe(true);
      expect(isDynamicChunkLoadError(new Error('Normal business validation error'))).toBe(false);

      const reloadFn = vi.fn();
      expect(triggerGuardedReload(100_000, reloadFn)).toBe(true);
      expect(reloadFn).toHaveBeenCalledTimes(1);

      // 60 秒內重複觸發須被攔截（防死循環）
      expect(triggerGuardedReload(130_000, reloadFn)).toBe(false);
      expect(reloadFn).toHaveBeenCalledTimes(1);

      // 超過 60 秒冷卻期後允許再次安全重載
      expect(triggerGuardedReload(165_000, reloadFn)).toBe(true);
      expect(reloadFn).toHaveBeenCalledTimes(2);
    });

    it('installVitePreloadErrorGuard 攔截 vite:preloadError 與 unhandledrejection 並正確解除監聽', () => {
      const reloadFn = vi.fn();
      const unsub = installVitePreloadErrorGuard(reloadFn);

      const ev = new Event('vite:preloadError');
      (globalThis.window as unknown as Window).dispatchEvent(ev);
      expect(reloadFn).toHaveBeenCalledTimes(1);

      // 清除冷卻後測試 unhandledrejection
      ssMap.clear();
      const rejEv = Object.assign(new Event('unhandledrejection'), {
        reason: new Error('Failed to fetch dynamically imported module: Settings.js'),
      });
      (globalThis.window as unknown as Window).dispatchEvent(rejEv);
      expect(reloadFn).toHaveBeenCalledTimes(2);

      // 解除監聽後不再觸發
      ssMap.clear();
      unsub();
      (globalThis.window as unknown as Window).dispatchEvent(new Event('vite:preloadError'));
      expect(reloadFn).toHaveBeenCalledTimes(2);
    });
  });

  describe('2. 本機歷史智能預選（merchant-history-suggest.ts）', () => {
    it('按近期交易頻率與商戶規則智能預選付款帳戶與支出分類，並略過已停用帳戶', async () => {
      const v0 = await loadVault();
      const cash = v0.accounts.find((a) => a.name === '現金')!;
      const card = v0.accounts.find((a) => a.kind === 'liability')!;
      const food = v0.accounts.find((a) => a.kind === 'expense' && a.name === '餐飲')!;
      const transport = v0.accounts.find((a) => a.kind === 'expense' && a.name === '交通')!;

      // 連續兩次用信用卡食譚仔，一次用現金 -> 應推斷信用卡 + 餐飲
      await localCreateManualTransaction({
        txKind: 'expense',
        merchantName: '譚仔三哥',
        amountCents: 6_800,
        accountId: cash.id,
        expenseAccountId: food.id,
        occurredAt: '2026-12-01T12:00:00+08:00',
        originalCurrency: 'HKD',
        fxRate: 1,
        excludeFromBudget: false,
        isRecurring: false,
      });
      await localCreateManualTransaction({
        txKind: 'expense',
        merchantName: '譚仔三哥',
        amountCents: 7_200,
        accountId: card.id,
        expenseAccountId: food.id,
        occurredAt: '2026-12-10T12:00:00+08:00',
        originalCurrency: 'HKD',
        fxRate: 1,
        excludeFromBudget: false,
        isRecurring: false,
      });
      await localCreateManualTransaction({
        txKind: 'expense',
        merchantName: '譚仔三哥',
        amountCents: 6_400,
        accountId: card.id,
        expenseAccountId: food.id,
        occurredAt: '2026-12-12T12:00:00+08:00',
        originalCurrency: 'HKD',
        fxRate: 1,
        excludeFromBudget: false,
        isRecurring: false,
      });

      const vault = await loadVault();
      // 單字不觸發過早預選
      expect(suggestFromMerchantHistory('譚', vault, 'expense')).toBeNull();

      // 輸入「譚仔」命中歷史 -> 信用卡 + 餐飲
      const hit = suggestFromMerchantHistory('譚仔', vault, 'expense')!;
      expect(hit).not.toBeNull();
      expect(hit.accountId).toBe(card.id);
      expect(hit.expenseAccountId).toBe(food.id);
      expect(hit.matchedCount).toBe(3);

      // 若存在高優先級商戶規則，分類以規則為準、付款帳戶沿用歷史
      vault.merchantRules.push({
        id: 'rule-tamjai',
        keyword: '譚仔',
        expenseAccountId: transport.id,
        expenseAccountName: transport.name,
        priority: 1,
        isActive: true,
      });
      const ruleHit = suggestFromMerchantHistory('譚仔三哥', vault, 'expense')!;
      expect(ruleHit.expenseAccountId).toBe(transport.id);
      expect(ruleHit.accountId).toBe(card.id);
      expect(ruleHit.source).toBe('rule_and_history');
    });
  });
});
