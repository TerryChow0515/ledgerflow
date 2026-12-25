import { beforeEach, describe, expect, it } from 'vitest';
import { fetchLocalLedger } from '../src/lib/local-engine/vault-analytics';
import { localCommitCsvImport, localPreviewCsvImport } from '../src/lib/local-engine/vault-data';
import {
  createStarterVault,
  resetVaultCacheForTesting,
  saveVault,
} from '../src/lib/local-engine/vault-store';
import { parseHkBankStatementLines } from '../src/lib/pdf-statement';

describe('v8.2 PDF balance column, CSV shared classifier & learning', () => {
  beforeEach(async () => {
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(), { silentSync: true, bumpRevision: false });
  });

  it('never uses the Balance column as the transaction amount and infers direction from balance deltas', () => {
    const lines = [
      'Savings Account Statement',
      'Date Description Withdrawal Deposit Balance',
      'BALANCE B/F 4,500.00',
      '03 DEC 2026 SALARY 15,500.00 20,000.00',
      '05 DEC 2026 OCTOPUS AAVS 500.00 19,500.00',
      '06 DEC 2026 ALIPAYHK 250.00 19,250.00',
      '07 DEC 2026 FPS 1,000.00 0.00 18,250.00',
      '08 DEC 2026 REFUND WELLCOME 80.00 18,330.00',
    ];
    const rows = parseHkBankStatementLines(lines, { fallbackYear: 2026 });
    const by = (m: string) => rows.find((r) => r.merchantName.includes(m))!;
    expect(by('SALARY').amountCents).toBe(1_550_000);
    expect(by('SALARY').txKind).toBe('income');
    expect(by('OCTOPUS').amountCents).toBe(50_000);
    expect(by('OCTOPUS').txKind).toBe('expense');
    expect(by('ALIPAYHK').amountCents).toBe(25_000);
    expect(by('ALIPAYHK').txKind).toBe('expense');
    expect(by('FPS').amountCents).toBe(100_000);
    expect(by('FPS').txKind).toBe('expense');
    expect(by('WELLCOME').amountCents).toBe(8_000);
    expect(by('WELLCOME').txKind).toBe('refund');
  });

  it('CSV import shares the statement classifier and learns confirmed categories', async () => {
    const ledger = await fetchLocalLedger();
    const bank = ledger.assetAccounts.find((a) => a.name === '銀行戶口')!;
    const daily = ledger.expenseAccounts.find((a) => a.name === '日常雜費')!;

    const csv = [
      'Date,Description,Amount',
      '2026-12-03,WELLCOME 123,-80.00',
      '2026-12-04,KUNG FU TEA XYZ,-30.00',
    ].join('\n');
    const first = await localPreviewCsvImport({ accountId: bank.id, csvText: csv });
    expect(first.rows[0]!.expenseAccountName).not.toBe('待分類');
    expect(first.rows[1]!.expenseAccountName).toBe('待分類');

    await localCommitCsvImport({
      accountId: bank.id,
      rows: [
        {
          txKind: 'expense',
          merchantName: 'KUNG FU TEA XYZ',
          amountCents: 3_000,
          expenseAccountId: daily.id,
          occurredAt: first.rows[1]!.occurredAt,
        },
      ],
    });

    const second = await localPreviewCsvImport({
      accountId: bank.id,
      csvText: 'Date,Description,Amount\n2026-12-20,KUNG FU TEA XYZ,-31.00',
    });
    expect(second.rows[0]!.expenseAccountName).toBe('日常雜費');
  });
});
