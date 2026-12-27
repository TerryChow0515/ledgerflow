import { beforeEach, describe, expect, it } from 'vitest';
import { parseInlineMarkdownTokens } from '../src/components/SafeMarkdownText';
import { localCreateManualTransaction } from '../src/lib/local-engine/vault-core';
import {
  createStarterVault,
  loadVault,
  resetVaultCacheForTesting,
  saveVault,
} from '../src/lib/local-engine/vault-store';
import { detectPaydayRitual } from '../src/lib/payday-ritual';
import { maskAmountsInText } from '../src/lib/privacy';
import { inspectVaultIntegritySync } from '../src/lib/vault-health';

describe('v8.6 Privacy Masking, Safe AI Markdown, Income Categories & Payday Ritual', () => {
  beforeEach(async () => {
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(), { silentSync: true, bumpRevision: false });
  });

  it('masks emergency fund ratios, FIRE years, pacing multipliers, HK$ amounts, and percentages in hidden mode', () => {
    expect(maskAmountsInText('本期餐飲支出 HK$1,234.50，佔總預算 42.5%', true)).toBe(
      '本期餐飲支出 HK$••••，佔總預算 ••%',
    );
    expect(maskAmountsInText('41.8 / 3 個月', true)).toBe('•• / • 個月');
    expect(maskAmountsInText('按月均儲蓄 + 5% 年回報估算：約 42.3 年', true)).toBe(
      '按月均儲蓄 + ••% 年回報估算：約 •• 年',
    );
    expect(maskAmountsInText('節奏健康 · 0.04x', true)).toBe('節奏健康 · ••x');
    expect(maskAmountsInText('41.8 / 3 個月', false)).toBe('41.8 / 3 個月');
  });

  it('parses inline bold and code Markdown tokens without leaking raw ** asterisks', () => {
    const tokens = parseInlineMarkdownTokens('1. **餐飲**：`HK$291.50`（95%）');
    expect(tokens).toEqual([
      { type: 'text', value: '1. ' },
      { type: 'bold', value: '餐飲' },
      { type: 'text', value: '：' },
      { type: 'code', value: 'HK$291.50' },
      { type: 'text', value: '（95%）' },
    ]);
  });

  it('seeds all 5 HK revenue categories keeping 薪金收入 first and posts non-salary income cleanly', async () => {
    const vault0 = await loadVault();
    const revAccs = vault0.accounts
      .filter((a) => a.kind === 'revenue' && a.isActive)
      .sort((a, b) => a.sortOrder - b.sortOrder);

    expect(revAccs.map((a) => a.name)).toEqual([
      '薪金收入',
      '獎金／花紅',
      '股息／利息',
      '兼職／副業',
      '其他收入',
    ]);

    const bank = vault0.accounts.find((a) => a.name === '銀行戶口')!;
    const dividend = revAccs.find((a) => a.name === '股息／利息')!;
    await localCreateManualTransaction({
      txKind: 'income',
      merchantName: 'HSBC 派息',
      amountCents: 350_000,
      accountId: bank.id,
      revenueAccountId: dividend.id,
      occurredAt: '2026-12-27T09:00:00+08:00',
    });

    const v1 = await loadVault();
    expect(inspectVaultIntegritySync(v1, 0).status).toBe('healthy');
    const divEntry = v1.entries.find((e) => e.merchantName === 'HSBC 派息')!;
    expect(divEntry.lines.some((l) => l.accountId === dividend.id && l.accountName === '股息／利息')).toBe(
      true,
    );

    // Non-salary income (>= HK$3,000) must NOT falsely trigger salary_logged payday ritual
    const ritualDiv = detectPaydayRitual({
      entries: v1.entries,
      paydayOfMonth: 7,
      cycleKey: '2026-12',
      asOfDateKey: '2026-12-27',
    });
    expect(ritualDiv.shouldShow).toBe(false);

    // Explicit salary income STILL triggers payday ritual
    const salary = revAccs[0]!;
    await localCreateManualTransaction({
      txKind: 'income',
      merchantName: '12 月出糧',
      amountCents: 2_500_000,
      accountId: bank.id,
      revenueAccountId: salary.id,
      occurredAt: '2026-12-27T10:00:00+08:00',
    });
    const v2 = await loadVault();
    const ritualSal = detectPaydayRitual({
      entries: v2.entries,
      paydayOfMonth: 7,
      cycleKey: '2026-12',
      asOfDateKey: '2026-12-27',
    });
    expect(ritualSal.shouldShow).toBe(true);
    expect(ritualSal.reason).toBe('salary_logged');
    expect(ritualSal.suggestedIncomeCents).toBe(2_500_000);
  });
});
