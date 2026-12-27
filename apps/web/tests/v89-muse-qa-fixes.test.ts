import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { localCreateManualTransaction, localReconcileAccount } from '../src/lib/local-engine/vault-core';
import { localPreviewCsvImport } from '../src/lib/local-engine/vault-data';
import {
  createStarterVault,
  loadVault,
  resetVaultCacheForTesting,
  saveVault,
} from '../src/lib/local-engine/vault-store';
import { parseHkReceiptOrScreenshotOcrText } from '../src/lib/local-ocr';
import { computeNetWorthTrend } from '../src/lib/net-worth-trend';
import { parseHkBankStatementLines } from '../src/lib/pdf-statement';
import { runFullVaultHealthCheck } from '../src/lib/vault-health';

describe('v8.9 Muse v8.8 QA Fixes Suite', () => {
  beforeEach(async () => {
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(), { silentSync: true, bumpRevision: false });
  });

  it('Fix 1 (OCR): repairs dropped decimal dot (HK$10000 -> HK$100.00), space-separated cents, and preserves genuine HK$100 / HK$10,000', async () => {
    const vault = await loadVault();
    const cats = vault.accounts
      .filter((a) => a.kind === 'expense')
      .map((a) => ({ id: a.id, name: a.name }));

    // Dropped dot without line items (e.g. DUMIY SHOP / TOTAL HK$10000)
    const droppedNoItems = parseHkReceiptOrScreenshotOcrText('DUMIY SHOP\nTOTAL HK$10000', {
      receiptKey: 'd1',
      categories: cats,
    });
    expect(droppedNoItems.amountCents).toBe(10_000);
    expect(droppedNoItems.warnings.length).toBeGreaterThan(0);

    // Dropped dot with line items summing to HK$100.00
    const droppedWithItems = parseHkReceiptOrScreenshotOcrText(
      'Shop ABC\nItem A 60\nItem B 40\nTOTAL HK$10000',
      { receiptKey: 'd2', categories: cats },
    );
    expect(droppedWithItems.amountCents).toBe(10_000);
    expect(droppedWithItems.warnings.length).toBeGreaterThan(0);

    // Space-separated cents
    const spaced = parseHkReceiptOrScreenshotOcrText('Shop ABC\nTOTAL HK$100 00', {
      receiptKey: 'd3',
      categories: cats,
    });
    expect(spaced.amountCents).toBe(10_000);

    // Regression guards
    const clean100 = parseHkReceiptOrScreenshotOcrText('Shop ABC\nTOTAL HK$100', {
      receiptKey: 'd4',
      categories: cats,
    });
    expect(clean100.amountCents).toBe(10_000);
    expect(clean100.confidence).toBe('high');

    const comma10k = parseHkReceiptOrScreenshotOcrText('Shop ABC\nTOTAL HK$10,000', {
      receiptKey: 'd5',
      categories: cats,
    });
    expect(comma10k.amountCents).toBe(1_000_000);
  });

  it('Fix 2 (RECEIVED priority): classifies PAYME RECEIVED and FPS RECEIVED as income even when CSV/PDF carries negative sign', async () => {
    const vault = await loadVault();
    const bank = vault.accounts.find((a) => a.name === '銀行戶口')!;

    const csv = [
      'Date,Description,Amount',
      '2026-12-05,PAYME RECEIVED,-120.00',
      '2026-12-05,FPS RECEIVED,-300.00',
    ].join('\n');
    const prev = await localPreviewCsvImport({ accountId: bank.id, csvText: csv });
    expect(prev.rows.map((r) => [r.merchantName, r.txKind, r.amountCents, r.expenseAccountId])).toEqual([
      ['PAYME RECEIVED', 'income', 12_000, null],
      ['FPS RECEIVED', 'income', 30_000, null],
    ]);

    const pdfRows = parseHkBankStatementLines(
      ['Monthly Account Statement', 'Date Description Amount', '2026-12-05 PAYME RECEIVED -120.00'],
      { fallbackYear: 2026, expenseAccounts: vault.accounts, targetAccountId: bank.id },
    );
    expect(pdfRows).toHaveLength(1);
    expect(pdfRows[0]!.txKind).toBe('income');
    expect(pdfRows[0]!.amountCents).toBe(12_000);
  });

  it('Fix 3 (NetWorthTrend): excludes adjustment calibrations and future 2027 entries so periodDeltaCents never double-counts', async () => {
    const v0 = await loadVault();
    const bank = v0.accounts.find((a) => a.name === '銀行戶口')!;
    const food = v0.accounts.find((a) => a.name === '餐飲')!;
    // Reconcile bank to HK$12,264 (creates an adjustment entry and balance anchor)
    await localReconcileAccount(bank.id, {
      actualBalanceCents: 1_226_400,
      mode: 'adjustment',
      note: '初始化校準',
    });
    const postAnchorTime = new Date(Date.now() + 1000);
    const futureIso = new Date(postAnchorTime.getTime() + 180 * 86400_000).toISOString();
    // Real post-anchor income +HK$15,000, real post-anchor expense -HK$836 => net real flow +HK$14,164
    await localCreateManualTransaction({
      txKind: 'income',
      merchantName: '12 月出糧',
      amountCents: 1_500_000,
      accountId: bank.id,
      occurredAt: postAnchorTime.toISOString(),
    });
    await localCreateManualTransaction({
      txKind: 'expense',
      merchantName: '超市消費',
      amountCents: 83_600,
      accountId: bank.id,
      expenseAccountId: food.id,
      occurredAt: postAnchorTime.toISOString(),
    });
    // Future expense -HK$3,000 must NOT affect current balance or historical trend delta
    await localCreateManualTransaction({
      txKind: 'expense',
      merchantName: '2027 預定機票',
      amountCents: 300_000,
      accountId: bank.id,
      expenseAccountId: food.id,
      occurredAt: futureIso,
    });

    const v1 = await loadVault();
    const report = computeNetWorthTrend(v1, {
      months: 6,
      now: new Date(postAnchorTime.getTime() + 1000),
    });
    expect(report.currentNetWorthCents).toBe(2_642_800); // 12,264 + 14,164
    expect(report.periodDeltaCents).toBe(1_416_400); // real flow only, NOT +26,428!
  });

  it('Fix 4 (VaultHealth): calibrations do not create orphan receipts or stale dedupe keys', async () => {
    const v0 = await loadVault();
    const bank = v0.accounts.find((a) => a.name === '銀行戶口')!;
    await localReconcileAccount(bank.id, {
      actualBalanceCents: 1_226_400,
      mode: 'adjustment',
      note: '初始化校準',
    });
    const health = await runFullVaultHealthCheck();
    expect(health.orphanReceiptsCount).toBe(0);
    expect(health.staleDedupeKeysCount).toBe(0);
    expect(health.status).toBe('healthy');
  });

  it('Fix 5 (SW update prompt): vite.config.ts uses prompt mode and sw.ts listens for SKIP_WAITING instead of unconditional skipWaiting', () => {
    const viteConfig = readFileSync(resolve(__dirname, '../vite.config.ts'), 'utf8');
    const swSource = readFileSync(resolve(__dirname, '../src/sw.ts'), 'utf8');
    expect(viteConfig).toContain("registerType: 'prompt'");
    expect(swSource).toContain("event.data.type === 'SKIP_WAITING'");
    expect(swSource).not.toMatch(/^self\.skipWaiting\(\);/m);
  });
});
