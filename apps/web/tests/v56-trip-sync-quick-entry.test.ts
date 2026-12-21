import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildLocalExportFile,
  localCommitJsonRestore,
} from '../src/lib/local-engine/vault-data';
import {
  createStarterVault,
  loadVault,
  onVaultMutated,
  resetVaultCacheForTesting,
  saveVault,
} from '../src/lib/local-engine/vault-store';
import {
  buildTripQuickExpenseDraft,
  loadVaultTripBudgets,
  saveTripBudgets,
  saveVaultTripBudgets,
  type TripBudgetConfig,
} from '../src/lib/trip-budget';

describe('v5.6 Trip Budget Cloud Sync, Backup & Quick Expense Draft', () => {
  const sampleTrip: TripBudgetConfig = {
    id: 'trip_tokyo_2026',
    name: '東京秋遊',
    icon: '🇯🇵',
    tag: '日本旅行',
    currency: 'JPY',
    budgetHkdCents: 1_500_000,
    startDateKey: '2026-12-22',
    endDateKey: '2026-12-28',
    createdAt: '2026-12-22T00:00:00.000Z',
  };

  beforeEach(async () => {
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(), { silentSync: true, bumpRevision: false });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('persists trip budgets inside Vault and notifies cloud-sync listeners', async () => {
    const mutated = vi.fn();
    const off = onVaultMutated(mutated);
    try {
      const beforeRev = (await loadVault()).revision;
      await saveVaultTripBudgets([sampleTrip]);
      const vault = await loadVault();

      expect(vault.revision).toBeGreaterThan(beforeRev);
      expect(vault.tripBudgets).toHaveLength(1);
      expect(vault.tripBudgets?.[0]?.name).toBe('東京秋遊');
      expect(mutated).toHaveBeenCalledTimes(1);
    } finally {
      off();
    }
  });

  it('migrates legacy localStorage trip budgets into Vault on first load', async () => {
    const store = new Map<string, string>();
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
      },
    });

    saveTripBudgets([sampleTrip]);
    const loaded = await loadVaultTripBudgets();

    expect(loaded).toHaveLength(1);
    expect(loaded[0]?.id).toBe('trip_tokyo_2026');
    expect((await loadVault()).tripBudgets).toHaveLength(1);
  });

  it('round-trips tripBudgets through full JSON export and restore', async () => {
    await saveVaultTripBudgets([sampleTrip]);

    const exported = await buildLocalExportFile('json', 'all');
    const jsonPayload = JSON.parse(await exported.blob.text());
    expect(jsonPayload.tripBudgets).toHaveLength(1);
    expect(jsonPayload.tripBudgets[0].currency).toBe('JPY');

    // Wipe to fresh starter vault, then restore from backup JSON
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(), { silentSync: true, bumpRevision: false });
    expect((await loadVault()).tripBudgets ?? []).toHaveLength(0);

    const res = await localCommitJsonRestore(jsonPayload);
    expect(res.restored).toBe(true);

    const restoredVault = await loadVault();
    expect(restoredVault.tripBudgets).toHaveLength(1);
    expect(restoredVault.tripBudgets?.[0]?.name).toBe('東京秋遊');
    expect(restoredVault.tripBudgets?.[0]?.budgetHkdCents).toBe(1_500_000);
  });

  it('builds a clean prefilled foreign-currency + tag draft for QuickEntryModal', () => {
    const draft = buildTripQuickExpenseDraft(sampleTrip);

    expect(draft.txKind).toBe('expense');
    expect(draft.originalCurrency).toBe('JPY');
    expect(draft.fxRate).toBe(0);
    expect(draft.amountCents).toBe(0);
    expect(draft.accountId).toBe('');
    expect(draft.expenseAccountId).toBeNull();
    expect(draft.tags).toEqual(['日本旅行']);
  });
});
