import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { computeUpcomingBillGuard } from '../src/lib/cashflow-guard';
import {
  localCreateManualTransaction,
  localUpdateSettings,
} from '../src/lib/local-engine/vault-core';
import {
  createStarterVault,
  loadVault,
  resetVaultCacheForTesting,
  saveVault,
} from '../src/lib/local-engine/vault-store';
import { maskAmountsInText } from '../src/lib/privacy';

describe('v9.3 Seal Release — Zero-Bill Guard Fix & Global Preview Privacy Masking', () => {
  beforeEach(async () => {
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(), { silentSync: true, bumpRevision: false });
  });

  it('1) does not falsely report shortfall when liquid balance is negative (-HK$223) and 14-day upcoming bills = $0', async () => {
    const v0 = await loadVault();
    const bank = v0.accounts.find((a) => a.name === '銀行戶口')!;
    const bills = v0.accounts.find((a) => a.name === '固定訂閱')!;

    // 製造負流動資產 (-HK$223)
    await localCreateManualTransaction({
      txKind: 'expense',
      merchantName: 'Netflix',
      amountCents: 22_300,
      accountId: bank.id,
      expenseAccountId: bills.id,
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: false,
      isRecurring: false,
      occurredAt: '2026-12-27T02:00:00Z',
    });

    // 同名訂閱已付 -> 未來 14 日無待扣項目
    await localUpdateSettings({
      upsertRecurringRule: {
        title: 'Netflix',
        merchantPattern: 'Netflix',
        amountCents: 22_300,
        dayOfMonth: 28,
        accountId: bank.id,
        expenseAccountId: bills.id,
        isActive: true,
      },
    });

    const guardNoBills = computeUpcomingBillGuard(await loadVault(), {
      horizonDays: 14,
      now: new Date('2026-12-27T04:00:00Z'),
    });
    expect(guardNoBills.liquidBalanceCents).toBe(-22_300);
    expect(guardNoBills.items).toHaveLength(0);
    expect(guardNoBills.upcomingTotalCents).toBe(0);
    expect(guardNoBills.shortfallCents).toBe(0);
    expect(guardNoBills.isSafe).toBe(true);

    // 若未來 14 日真的有一筆未付帳單 HK$100，則必須正確報警尚差 HK$323
    await localUpdateSettings({
      upsertRecurringRule: {
        title: 'iCloud+',
        merchantPattern: 'iCloud',
        amountCents: 10_000,
        dayOfMonth: 29,
        accountId: bank.id,
        expenseAccountId: bills.id,
        isActive: true,
      },
    });
    const guardWithBill = computeUpcomingBillGuard(await loadVault(), {
      horizonDays: 14,
      now: new Date('2026-12-27T04:00:00Z'),
    });
    expect(guardWithBill.items).toHaveLength(1);
    expect(guardWithBill.upcomingTotalCents).toBe(10_000);
    expect(guardWithBill.shortfallCents).toBe(32_300);
    expect(guardWithBill.isSafe).toBe(false);
  });

  it('2) ensures all 11 preview components follow global usePrivacyMode() with zero raw formatHkd leaks', () => {
    const previewFiles = [
      '../src/components/ReceiptOcrPreview.tsx',
      '../src/components/CsvImportModal.tsx',
      '../src/components/PdfImportModal.tsx',
      '../src/components/GmailImportModal.tsx',
      '../src/components/SmsImportModal.tsx',
      '../src/components/StatementReconcileBar.tsx',
      '../src/components/settings/JsonRestoreModal.tsx',
      '../src/components/ledger/UncategorizedPuzzleModal.tsx',
      '../src/components/ledger/DuplicateMergeModal.tsx',
      '../src/components/VoiceQuickEntryModal.tsx',
      '../src/components/ScreenshotAccountSetupPanel.tsx',
    ];
    for (const rel of previewFiles) {
      const src = readFileSync(resolve(__dirname, rel), 'utf8');
      expect(src, `${rel} must call usePrivacyMode`).toContain('usePrivacyMode');
      expect(src, `${rel} must use displayHkd`).toContain('displayHkd(');
      expect(src, `${rel} must not contain raw formatHkd(`).not.toContain('formatHkd(');
    }

    // v9.4 + v9.5: OCR 預覽修正提示、備註、原文數字與 QuickEntryModal 全流程金額皆須遮蔽
    const ocrSrc = readFileSync(
      resolve(__dirname, '../src/components/ReceiptOcrPreview.tsx'),
      'utf8',
    );
    expect(ocrSrc).toContain('maskAmountsInText(draft.note, hideAmounts)');
    expect(ocrSrc).toContain('maskAmountsInText(w, hideAmounts)');
    const maskedRepair = maskAmountsInText(
      'OCR 疑漏讀小數點（原文 10000），已自動修正為 HK$100.00，請核對確認。',
      true,
    );
    expect(maskedRepair).toContain('原文 ••••');
    expect(maskedRepair).toContain('HK$••••');
    expect(maskedRepair).not.toContain('10000');
    expect(maskedRepair).not.toContain('100');

    const maskedInt = maskAmountsInText(
      'OCR 辨識為無千分位整數「10000」，請核對是否漏讀小數點。',
      true,
    );
    expect(maskedInt).toContain('整數「••••」');
    expect(maskedInt).not.toContain('10000');

    const qeSrc = readFileSync(
      resolve(__dirname, '../src/components/QuickEntryModal.tsx'),
      'utf8',
    );
    expect(qeSrc).toContain('usePrivacyMode');
    expect(qeSrc).not.toContain('formatHkd(');
  });
});
