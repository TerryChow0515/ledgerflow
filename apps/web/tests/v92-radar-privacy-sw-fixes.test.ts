import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { computeUpcomingBillGuard } from '../src/lib/cashflow-guard';
import { computeLocalDashboardSummary } from '../src/lib/local-engine/vault-analytics';
import {
  localCreateManualTransaction,
  localGetSettings,
  localUpdateSettings,
} from '../src/lib/local-engine/vault-core';
import {
  createStarterVault,
  loadVault,
  resetVaultCacheForTesting,
  saveVault,
} from '../src/lib/local-engine/vault-store';
import {
  applyPwaUpdate,
  bindPwaUpdateRegistration,
  checkForPwaUpdateNow,
  resetPwaUpdateStateForTesting,
} from '../src/lib/pwa-update';
import { computeSubscriptionRadar } from '../src/lib/subscription-radar';

describe('v9.2 Muse v9.1 Final 3 Fixes — Radar Paid Detection, Toast/Radar Masking & 1-Click PWA Update', () => {
  beforeEach(async () => {
    resetPwaUpdateStateForTesting();
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(), { silentSync: true, bumpRevision: false });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('1) unifies subscription paid detection across Dashboard, 14-day guard, and Settings radar', async () => {
    const v0 = await loadVault();
    const bank = v0.accounts.find((a) => a.name === '銀行戶口')!;
    const bills = v0.accounts.find((a) => a.name === '固定訂閱')!;

    await localUpdateSettings({
      upsertRecurringRule: {
        title: 'Netflix',
        merchantPattern: 'Netflix',
        amountCents: 7_800,
        dayOfMonth: 28,
        accountId: bank.id,
        expenseAccountId: bills.id,
        isActive: true,
      },
    });

    // 未付前：四處皆顯示待付
    const settingsBefore = await localGetSettings();
    const radarBefore = computeSubscriptionRadar(settingsBefore.recurringRules);
    const guardBefore = computeUpcomingBillGuard(await loadVault(), {
      horizonDays: 14,
      now: new Date('2026-12-27T04:00:00Z'),
    });
    expect(settingsBefore.recurringRules[0]!.isPaidThisMonth).toBe(false);
    expect(radarBefore.paidCount).toBe(0);
    expect(radarBefore.unpaidCentsThisCycle).toBe(7_800);
    expect(guardBefore.items).toHaveLength(1);

    // 記錄本週期內 Netflix 支出（使用今日日期以確保落在當前出糧週期）
    await localCreateManualTransaction({
      txKind: 'expense',
      merchantName: 'NETFLIX.COM',
      amountCents: 7_800,
      accountId: bank.id,
      expenseAccountId: bills.id,
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: false,
      isRecurring: false,
    });

    const settingsAfter = await localGetSettings();
    const radarAfter = computeSubscriptionRadar(settingsAfter.recurringRules);
    const guardAfter = computeUpcomingBillGuard(await loadVault(), {
      horizonDays: 14,
    });
    const dashAfter = await computeLocalDashboardSummary();

    expect(settingsAfter.recurringRules[0]!.isPaidThisMonth).toBe(true);
    expect(radarAfter.paidCount).toBe(1);
    expect(radarAfter.unpaidCentsThisCycle).toBe(0);
    expect(guardAfter.items).toHaveLength(0);
    expect(dashAfter.upcomingBills[0]!.isPaidThisMonth).toBe(true);
  });

  it('2) masks amounts in useToast, App banners, and SettingsRecurringTab with zero raw formatHkd leaks', () => {
    const useToastSrc = readFileSync(resolve(__dirname, '../src/lib/useToast.ts'), 'utf8');
    expect(useToastSrc).toContain('usePrivacyMode');
    expect(useToastSrc).toContain('maskAmountsInText');

    const appSrc = readFileSync(resolve(__dirname, '../src/App.tsx'), 'utf8');
    expect(appSrc).toContain('maskAmountsInText(undoBanner.message, hideAmounts)');
    expect(appSrc).toContain('maskAmountsInText(shortcutToast, hideAmounts)');

    const settingsPageSrc = readFileSync(resolve(__dirname, '../src/pages/SettingsPage.tsx'), 'utf8');
    expect(settingsPageSrc).toMatch(/<SettingsRecurringTab[\s\S]*hideAmounts=\{hideAmounts\}/);

    const recurringTabSrc = readFileSync(
      resolve(__dirname, '../src/components/settings/SettingsRecurringTab.tsx'),
      'utf8',
    );
    expect(recurringTabSrc).toContain('displayHkd(');
    expect(recurringTabSrc).not.toContain('formatHkd(');
    expect(recurringTabSrc).toContain("hideAmounts ? '0%'");
  });

  it('3) applies version.json update in ONE click by clearing stale caches and unregistering stale SW when waiting is null', async () => {
    const deletedKeys: string[] = [];
    const reloadSpy = vi.fn();
    const unregisterSpy = vi.fn().mockResolvedValue(true);
    const updateSpy = vi.fn().mockResolvedValue(undefined);

    vi.stubGlobal('window', { location: { reload: reloadSpy } });
    vi.stubGlobal('caches', {
      keys: vi.fn().mockResolvedValue(['workbox-precache-v2-old', 'ledgerflow-pages-old', 'other-cache']),
      delete: vi.fn().mockImplementation(async (k: string) => {
        deletedKeys.push(k);
        return true;
      }),
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ version: '9.3.0' }),
      }),
    );

    const fakeReg = {
      waiting: null,
      installing: null,
      update: updateSpy,
      unregister: unregisterSpy,
    } as unknown as ServiceWorkerRegistration;
    bindPwaUpdateRegistration(fakeReg, () => undefined);

    const check = await checkForPwaUpdateNow({
      force: true,
      currentVersion: '9.2.0',
      baseUrl: '/ledgerflow/',
    });
    expect(check).toBe('update_found');

    await applyPwaUpdate();

    expect(deletedKeys).toContain('workbox-precache-v2-old');
    expect(deletedKeys).toContain('ledgerflow-pages-old');
    expect(deletedKeys).not.toContain('other-cache');
    expect(unregisterSpy).toHaveBeenCalledTimes(1);
    expect(reloadSpy).toHaveBeenCalledTimes(1);
  });
});
