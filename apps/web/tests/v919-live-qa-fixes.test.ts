import 'fake-indexeddb/auto';
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import type { JournalEntryDto } from '@ledgerflow/shared';
import {
  clearDismissedDuplicateGroups,
  dismissDuplicateGroup,
} from '../src/lib/duplicate-entries';
import {
  createStarterVault,
  resetVaultCacheForTesting,
  saveVault,
} from '../src/lib/local-engine/vault-store';
import { computeLocalDashboardSummary } from '../src/lib/local-engine/vault-analytics';
import {
  BYOK_PROVIDER_MODELS,
  BYOK_PROVIDER_PRESETS,
} from '../src/lib/byok-ai';

function makeVaultEntry(overrides: {
  id: string;
  txKind: 'expense' | 'refund';
  merchantName: string;
  amountCents: number;
  occurredAt: string;
  accountId: string;
  accountName: string;
  expenseId: string;
  expenseName: string;
}): JournalEntryDto {
  const isExpense = overrides.txKind === 'expense';
  return {
    id: overrides.id,
    txKind: overrides.txKind,
    merchantName: overrides.merchantName,
    amountCents: overrides.amountCents,
    originalCurrency: 'HKD',
    originalAmountCents: null,
    fxRate: 1,
    receiptKey: null,
    note: null,
    source: 'manual',
    status: 'confirmed',
    isRecurring: false,
    excludeFromBudget: false,
    isUserLocked: true,
    isSplit: false,
    occurredAt: overrides.occurredAt,
    createdAt: overrides.occurredAt,
    tags: [],
    lines: isExpense
      ? [
          {
            id: `${overrides.id}_l1`,
            entryId: overrides.id,
            accountId: overrides.expenseId,
            accountName: overrides.expenseName,
            accountKind: 'expense',
            deltaCents: overrides.amountCents,
          },
          {
            id: `${overrides.id}_l2`,
            entryId: overrides.id,
            accountId: overrides.accountId,
            accountName: overrides.accountName,
            accountKind: 'asset',
            deltaCents: -overrides.amountCents,
          },
        ]
      : [
          {
            id: `${overrides.id}_l1`,
            entryId: overrides.id,
            accountId: overrides.accountId,
            accountName: overrides.accountName,
            accountKind: 'asset',
            deltaCents: overrides.amountCents,
          },
          {
            id: `${overrides.id}_l2`,
            entryId: overrides.id,
            accountId: overrides.expenseId,
            accountName: overrides.expenseName,
            accountKind: 'expense',
            deltaCents: -overrides.amountCents,
          },
        ],
  };
}

describe('v9.19 Live Browser QA fixes (4 bugs + 2 UX polish)', () => {
  beforeEach(() => {
    clearDismissedDuplicateGroups();
    resetVaultCacheForTesting();
  });

  it('Bug #1: Dashboard 10-minute POSSIBLE_DUPLICATE alert respects dismiss and refund-and-repay exclusion', async () => {
    const now = new Date('2026-12-29T12:05:00+08:00');
    const vault = createStarterVault();
    const bank = vault.accounts.find((a) => a.kind === 'asset' && a.subType === 'bank')!;
    const exp = vault.accounts.find((a) => a.kind === 'expense')!;

    const e1 = makeVaultEntry({
      id: 'dup-test-1',
      txKind: 'expense',
      merchantName: '轉賬交易',
      amountCents: 633787,
      occurredAt: '2026-12-29T12:00:00+08:00',
      accountId: bank.id,
      accountName: bank.name,
      expenseId: exp.id,
      expenseName: exp.name,
    });
    const e2 = makeVaultEntry({
      id: 'dup-test-2',
      txKind: 'expense',
      merchantName: '轉賬交易',
      amountCents: 633787,
      occurredAt: '2026-12-29T12:01:00+08:00',
      accountId: bank.id,
      accountName: bank.name,
      expenseId: exp.id,
      expenseName: exp.name,
    });

    vault.entries = [e1, e2];
    await saveVault(vault, { silentSync: true, bumpRevision: false });

    const beforeDismiss = await computeLocalDashboardSummary(now);
    expect(beforeDismiss.alerts.filter((a) => a.type === 'POSSIBLE_DUPLICATE')).toHaveLength(1);

    dismissDuplicateGroup([e1.id, e2.id]);
    const afterDismiss = await computeLocalDashboardSummary(now);
    expect(afterDismiss.alerts.filter((a) => a.type === 'POSSIBLE_DUPLICATE')).toHaveLength(0);

    // Clear dismiss and verify refund-and-repay auto-excludes without manual dismiss
    clearDismissedDuplicateGroups();
    const refund = makeVaultEntry({
      id: 'dup-test-refund',
      txKind: 'refund',
      merchantName: '退款退回',
      amountCents: 633787,
      occurredAt: '2026-12-29T12:00:30+08:00',
      accountId: bank.id,
      accountName: bank.name,
      expenseId: exp.id,
      expenseName: exp.name,
    });
    vault.entries = [e1, e2, refund];
    await saveVault(vault, { silentSync: true, bumpRevision: false });

    const withRefund = await computeLocalDashboardSummary(now);
    expect(withRefund.alerts.filter((a) => a.type === 'POSSIBLE_DUPLICATE')).toHaveLength(0);

    const dashboardSrc = fs.readFileSync(
      path.resolve(__dirname, '../src/pages/DashboardPage.tsx'),
      'utf8',
    );
    expect(dashboardSrc).toContain('visibleAlerts');
    expect(dashboardSrc).toContain("a.type !== 'POSSIBLE_DUPLICATE'");
  });

  it('Bug #2: Analytics views mask percentages, pace index, runway months and ratios in Privacy Mode', () => {
    const srcRoot = path.resolve(__dirname, '../src');
    const annual = fs.readFileSync(path.join(srcRoot, 'components/AnnualSummaryView.tsx'), 'utf8');
    const savings = fs.readFileSync(
      path.join(srcRoot, 'components/analytics/SavingsRateTrendCard.tsx'),
      'utf8',
    );
    const forecast = fs.readFileSync(
      path.join(srcRoot, 'components/analytics/CashflowForecastView.tsx'),
      'utf8',
    );
    const cycle = fs.readFileSync(
      path.join(srcRoot, 'components/analytics/CycleComparisonCard.tsx'),
      'utf8',
    );
    const anomaly = fs.readFileSync(
      path.join(srcRoot, 'components/analytics/SpendingAnomalyCard.tsx'),
      'utf8',
    );

    expect(annual).toContain("hideAmounts ? '••%'");
    expect(annual).toMatch(/儲蓄率 \{hideAmounts \? '••%'/);

    expect(savings).toContain("hideAmounts ? '••%'");
    expect(savings).toContain('(••%)');

    expect(forecast).toContain('maskHealthDetail');
    expect(forecast).toContain('進度指數 ••x');
    expect(forecast).toContain('可覆蓋約 •• 個月開支');

    expect(cycle).toContain("hideAmounts ? '••%'");
    expect(anomaly).toContain("hideAmounts ? '••' : sp.increasePct");
    expect(anomaly).toContain("hideAmounts ? '••' : out.multiple");
  });

  it('Bug #3: CSV & PDF 1-click missing-account creation refreshes Settings accounts immediately', () => {
    const srcRoot = path.resolve(__dirname, '../src');
    const csvSrc = fs.readFileSync(path.join(srcRoot, 'components/CsvImportModal.tsx'), 'utf8');
    const pdfSrc = fs.readFileSync(path.join(srcRoot, 'components/PdfImportModal.tsx'), 'utf8');
    const appSrc = fs.readFileSync(path.join(srcRoot, 'App.tsx'), 'utf8');

    expect(csvSrc).toContain('onAccountCreated?.()');
    expect(pdfSrc).toContain('onAccountCreated?.()');
    expect(appSrc).toContain("onAccountCreated={() => void refreshCore('accounts')}");
  });

  it('Bug #4: OpenRouter BYOK presets upgraded to Gemini 3.5–3.8 and retired 2.0/2.5 entries removed', () => {
    expect(BYOK_PROVIDER_PRESETS.openrouter.defaultModel).toBe('google/gemini-3.5-flash-lite');
    const ids = BYOK_PROVIDER_MODELS.openrouter.map((m) => m.id);
    expect(ids).toContain('google/gemini-3.5-flash-lite');
    expect(ids).toContain('google/gemini-3.8-flash');
    expect(ids).toContain('google/gemini-3.6-flash');
    expect(ids).not.toContain('google/gemini-2.0-flash-exp:free');
    expect(ids).not.toContain('google/gemini-2.5-flash-lite');

    const cloudSrc = fs.readFileSync(
      path.resolve(__dirname, '../src/components/settings/SettingsCloudSyncSection.tsx'),
      'utf8',
    );
    expect(cloudSrc).not.toContain('gemini-2.5-flash-lite');
  });

  it('UX #5 & #6: Settings backup includes Screenshot Account Setup shortcut & bottom clearance, meeting Hallmark guards', () => {
    const srcRoot = path.resolve(__dirname, '../src');
    const generalTab = fs.readFileSync(
      path.join(srcRoot, 'components/settings/SettingsGeneralTab.tsx'),
      'utf8',
    );
    const settingsPage = fs.readFileSync(path.join(srcRoot, 'pages/SettingsPage.tsx'), 'utf8');

    expect(generalTab).toContain('ScreenshotAccountSetupPanel');
    expect(generalTab).toContain('截圖一鍵開戶／對齊餘額');
    expect(settingsPage).toContain('space-y-4 pb-24');

    const filesToCheck = [
      'components/AnnualSummaryView.tsx',
      'components/analytics/SavingsRateTrendCard.tsx',
      'components/analytics/CashflowForecastView.tsx',
      'components/analytics/CycleComparisonCard.tsx',
      'components/analytics/SpendingAnomalyCard.tsx',
      'components/settings/SettingsGeneralTab.tsx',
      'components/settings/SettingsCloudSyncSection.tsx',
      'pages/SettingsPage.tsx',
      'pages/DashboardPage.tsx',
    ];
    for (const rel of filesToCheck) {
      const content = fs.readFileSync(path.join(srcRoot, rel), 'utf8');
      expect(content, `${rel} should not use emerald-/slate-/transition-all`).not.toMatch(
        /\b(emerald|slate)-|\btransition-all\b/,
      );
    }
  });
});
