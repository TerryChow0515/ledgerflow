import 'fake-indexeddb/auto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it } from 'vitest';
import { getHkDateKey } from '@ledgerflow/shared';
import {
  maskAmountsInJsonValue,
  maskAmountsInText,
  privacyInputClass,
} from '../src/lib/privacy';
import { buildAiAssistantContextObject } from '../src/lib/byok-ai';
import { computeLocalDashboardSummary } from '../src/lib/local-engine/vault-analytics';
import { localCreateManualTransaction } from '../src/lib/local-engine/vault-core';
import {
  createStarterVault,
  loadVault,
  resetVaultCacheForTesting,
  saveVault,
} from '../src/lib/local-engine/vault-store';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SRC_ROOT = path.resolve(__dirname, '../src');

function collectTsxFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectTsxFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.tsx')) {
      results.push(full);
    }
  }
  return results;
}

describe('v9.6 full privacy mask sweep & duplicate alert date fix', () => {
  beforeEach(async () => {
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(), { silentSync: true, bumpRevision: false });
  });

  it('masks search-hint bare numbers and HK$ amounts while keeping dates intact', () => {
    const guide =
      '可於 Gmail／SMS 搜尋「100.00」或於 Google 搜尋「TEST HK」確認店舖類型';
    const maskedGuide = maskAmountsInText(guide, true);
    expect(maskedGuide).not.toContain('100.00');
    expect(maskedGuide).toContain('搜尋「••••」');
    expect(maskedGuide).toContain('TEST HK');

    const walletGuide = '打開 AlipayHK「我的 → 賬單」查 12月27日 的 HK$100.00';
    const maskedWallet = maskAmountsInText(walletGuide, true);
    expect(maskedWallet).toContain('12月27日');
    expect(maskedWallet).not.toContain('100.00');
    expect(maskedWallet).toContain('HK$••••');

    const dupMsg = '10 分鐘內出現兩筆相同金額 HK$100.00（2026-12-20）';
    const maskedDup = maskAmountsInText(dupMsg, true);
    expect(maskedDup).toContain('2026-12-20');
    expect(maskedDup).not.toContain('100.00');
    expect(maskedDup).toContain('HK$••••');
  });

  it('recursively masks sensitive numeric & string fields in AI preview JSON', async () => {
    const boot = await loadVault();
    const bank = boot.accounts.find((a) => a.kind === 'asset' && a.isActive)!;
    const food = boot.accounts.find((a) => a.kind === 'expense' && a.name !== '待分類')!;
    const rev = boot.accounts.find((a) => a.kind === 'revenue' && a.isActive)!;

    await localCreateManualTransaction({
      txKind: 'income',
      merchantName: 'Employer Salary',
      amountCents: 1_550_000,
      accountId: bank.id,
      revenueAccountId: rev.id,
      occurredAt: new Date().toISOString(),
    });
    await localCreateManualTransaction({
      txKind: 'expense',
      merchantName: 'TamJai Test',
      amountCents: 10_000,
      accountId: bank.id,
      expenseAccountId: food.id,
      occurredAt: new Date().toISOString(),
    });

    const ctxObj = await buildAiAssistantContextObject({
      includeMerchants: true,
      includeNotes: false,
    });
    const maskedJson = JSON.stringify(maskAmountsInJsonValue(ctxObj, true), null, 2);
    expect(maskedJson).not.toContain('100.00');
    expect(maskedJson).not.toContain('15500');
    expect(maskedJson).not.toContain('15,500');
    expect(maskedJson).not.toContain('15,400');
    expect(maskedJson).toContain('"HK$••••"');
    expect(maskedJson).toContain('TamJai Test');
    expect(maskedJson).toContain('todayHk');
    expect(maskedJson).toContain('"emergencyFundMonths": "••"');
  });

  it('reports actual transaction date (not today) in POSSIBLE_DUPLICATE alert', async () => {
    const boot = await loadVault();
    const bank = boot.accounts.find((a) => a.kind === 'asset' && a.isActive)!;
    const food = boot.accounts.find((a) => a.kind === 'expense' && a.name !== '待分類')!;

    const now = new Date('2026-12-27T12:00:00+08:00');
    const threeDaysAgo1 = new Date('2026-12-24T10:00:00+08:00');
    const threeDaysAgo2 = new Date('2026-12-24T10:05:00+08:00');
    const expectedDateKey = getHkDateKey(threeDaysAgo2.toISOString());
    const todayDateKey = getHkDateKey(now.toISOString());

    await localCreateManualTransaction({
      txKind: 'expense',
      merchantName: 'Duplicate Cafe',
      amountCents: 10_000,
      accountId: bank.id,
      expenseAccountId: food.id,
      occurredAt: threeDaysAgo1.toISOString(),
    });
    await localCreateManualTransaction({
      txKind: 'expense',
      merchantName: 'Duplicate Cafe',
      amountCents: 10_000,
      accountId: bank.id,
      expenseAccountId: food.id,
      occurredAt: threeDaysAgo2.toISOString(),
    });

    const summary = await computeLocalDashboardSummary(now);
    const dupAlert = summary.alerts.find((a) => a.type === 'POSSIBLE_DUPLICATE');
    expect(dupAlert).toBeDefined();
    expect(dupAlert!.message).toContain(expectedDateKey);
    expect(dupAlert!.message).not.toContain(todayDateKey);
    expect(dupAlert!.message).toContain('HK$100.00');
  });

  it('returns privacy blur classes only when hidden is true', () => {
    expect(privacyInputClass(true)).toContain('blur-[5px]');
    expect(privacyInputClass(true)).toContain('focus:blur-none');
    expect(privacyInputClass(false)).toBe('');
  });

  it('enforces zero raw formatHkd( or HK$${ template literals across all .tsx files', () => {
    const tsxFiles = collectTsxFiles(SRC_ROOT);
    const rawFormatHkdHits: string[] = [];
    const rawHkdTemplateHits: string[] = [];

    for (const file of tsxFiles) {
      const content = fs.readFileSync(file, 'utf8');
      const rel = path.relative(SRC_ROOT, file).replace(/\\/g, '/');
      if (/\bformatHkd\s*\(/.test(content)) {
        rawFormatHkdHits.push(rel);
      }
      if (/HK\$\$\{/.test(content)) {
        rawHkdTemplateHits.push(rel);
      }
    }

    expect(rawFormatHkdHits).toEqual([]);
    expect(rawHkdTemplateHits).toEqual([]);
  });

  it('wires masking & privacy blur into all Muse v9.5 audit targets', () => {
    const read = (rel: string) => fs.readFileSync(path.join(SRC_ROOT, rel), 'utf8');

    const dashboard = read('pages/DashboardPage.tsx');
    expect(dashboard).toContain('maskAmountsInText(alert.title, hideAmounts)');
    expect(dashboard).toContain('maskAmountsInText(alert.message, hideAmounts)');

    const puzzle = read('components/ledger/UncategorizedPuzzleModal.tsx');
    expect(puzzle).toContain('maskAmountsInText(clue.detail, hideAmounts)');
    expect(puzzle).toContain('maskAmountsInText(item.lookupGuide, hideAmounts)');

    const aiModal = read('components/AiAssistantModal.tsx');
    expect(aiModal).toContain('以下係將會傳送俾 AI 嘅真實金額，遮罩模式唔適用於此預覽');
    expect(aiModal).toContain('JSON.stringify(payloadPreviewObj, null, 2)');

    const privacyInput = read('components/PrivacyAmountInput.tsx');
    expect(privacyInput).toContain("type={hideAmounts && !editing ? 'password' : type}");

    for (const rel of [
      'components/PaydaySplitModal.tsx',
      'components/settings/SettingsHkTaxPanel.tsx',
      'components/settings/SettingsRecurringTab.tsx',
      'components/ReconcileModal.tsx',
      'components/ledger/BatchReconcileModal.tsx',
      'components/ledger/BatchMarketValueModal.tsx',
      'components/settings/SettingsCategoriesTab.tsx',
      'components/settings/SettingsGeneralTab.tsx',
      'components/SinkingFundModal.tsx',
      'components/edit-entry/EntrySplitEditor.tsx',
    ]) {
      expect(read(rel), `${rel} should use PrivacyAmountInput`).toContain('<PrivacyAmountInput');
    }

    const csvModal = read('components/CsvImportModal.tsx');
    expect(csvModal).toContain('blurCsvRaw');

    const sinkingSection = read('components/SinkingFundsSection.tsx');
    expect(sinkingSection).toContain('displayPercent(');
    expect(sinkingSection).toContain("width: hideAmounts ? '0%'");

    const quickEntry = read('components/QuickEntryModal.tsx');
    expect(quickEntry).toContain('displayHkd(tpl.amountCents, hideAmounts');

    for (const rel of [
      'components/ledger/ReceiptGalleryView.tsx',
      'components/edit-entry/EntryReceiptSection.tsx',
      'components/QuickEntryModal.tsx',
    ]) {
      expect(read(rel), `${rel} should support optional receipt blur`).toContain('blur-md');
    }
  });

  it('enforces Hallmark floor polish (:focus-visible, overflow-x: clip, zero transition-all)', () => {
    const css = fs.readFileSync(path.join(SRC_ROOT, 'index.css'), 'utf8');
    expect(css).toContain(':focus-visible');
    expect(css).toContain('overflow-x: clip');

    const hits: string[] = [];
    const scanDir = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) scanDir(full);
        else if (/\.(?:ts|tsx|css)$/.test(entry.name)) {
          const text = fs.readFileSync(full, 'utf8');
          if (/transition-all|transition:\s*all/.test(text)) {
            hits.push(path.relative(SRC_ROOT, full).replace(/\\/g, '/'));
          }
        }
      }
    };
    scanDir(SRC_ROOT);
    expect(hits).toEqual([]);
  });
});
