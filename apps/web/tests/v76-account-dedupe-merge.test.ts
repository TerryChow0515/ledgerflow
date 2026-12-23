import { describe, expect, it } from 'vitest';
import type { AccountDto, JournalEntryDto } from '@ledgerflow/shared';
import { mergeDivergentVaults } from '../src/lib/google-drive';
import type { LedgerVaultData } from '../src/lib/local-engine/vault-store';
import {
  findDuplicateAccountGroups,
  remapAndDeduplicateVaultAccountsInPlace,
} from '../src/lib/vault-account-dedupe';

function mkAcc(id: string, name: string, kind: AccountDto['kind'], subType: AccountDto['subType']): AccountDto {
  return {
    id,
    name,
    kind,
    subType,
    currency: 'HKD',
    icon: '🏦',
    sortOrder: 10,
    balanceCents: 0,
    isActive: true,
    statementDay: null,
    paymentDueDay: null,
    createdAt: '2026-12-01T00:00:00.000Z',
  };
}

function mkVault(prefix: string, bankDeltaCents: number): LedgerVaultData {
  const bank = mkAcc(`${prefix}-bank`, '銀行戶口', 'asset', 'bank');
  const card = mkAcc(`${prefix}-card`, '信用卡', 'liability', 'credit_card');
  const oct = mkAcc(`${prefix}-oct`, '八達通', 'asset', 'octopus');
  const eq = mkAcc(`${prefix}-eq`, '期初餘額', 'equity', 'adjustment');
  const food = mkAcc(`${prefix}-food`, '餐飲', 'expense', 'general');

  const entries: JournalEntryDto[] =
    bankDeltaCents > 0
      ? [
          {
            id: `${prefix}-entry-1`,
            txKind: 'adjustment',
            status: 'confirmed',
            merchantName: '初始餘額',
            amountCents: bankDeltaCents,
            originalCurrency: 'HKD',
            originalAmountCents: bankDeltaCents,
            fxRate: 1,
            excludeFromBudget: true,
            isSplit: false,
            note: '新手引導初始餘額設定',
            receiptKey: null,
            tags: [],
            occurredAt: '2026-12-20T04:00:00.000Z',
            lines: [
              {
                id: `${prefix}-l1`,
                accountId: bank.id,
                accountName: bank.name,
                accountKind: 'asset',
                side: 'debit',
                amountCents: bankDeltaCents,
                deltaCents: bankDeltaCents,
                note: null,
              },
              {
                id: `${prefix}-l2`,
                accountId: eq.id,
                accountName: eq.name,
                accountKind: 'equity',
                side: 'credit',
                amountCents: bankDeltaCents,
                deltaCents: -bankDeltaCents,
                note: null,
              },
            ],
          },
        ]
      : [];

  return {
    version: '3.0',
    revision: 1,
    updatedAt: '2026-12-22T00:00:00.000Z',
    budgetSettings: {
      paydayOfMonth: 7,
      monthlySavingsGoalCents: 0,
      reservedFundCents: 0,
      updatedAt: '2026-12-22T00:00:00.000Z',
    },
    accounts: [bank, card, oct, eq, food],
    envelopes: [
      {
        id: `${prefix}-env-food`,
        expenseAccountId: food.id,
        expenseAccountName: food.name,
        monthKey: '2026-12',
        icon: '🍜',
        allocatedCents: 450_000,
        spentCents: 0,
        remainingCents: 450_000,
        isEssential: true,
      },
    ],
    merchantRules: [],
    recurringRules: [],
    quickTemplates: [],
    sinkingFunds: [],
    sinkingFundEvents: [],
    aaReceivables: [],
    entries,
    dedupeKeys: {},
    trashedEntries: [],
  } as unknown as LedgerVaultData;
}

describe('v7.6 Duplicate Account Prevention & Lossless Merger', () => {
  it('deduplicates same-name default accounts during cross-device mergeDivergentVaults without losing entries', () => {
    const deviceA = mkVault('devA', 1_000_000);
    const deviceB = mkVault('devB', 500_000);

    const merged = mergeDivergentVaults(deviceA, deviceB);

    const banks = merged.accounts.filter((a) => a.name === '銀行戶口');
    const cards = merged.accounts.filter((a) => a.name === '信用卡');
    const octs = merged.accounts.filter((a) => a.name === '八達通');
    expect(banks).toHaveLength(1);
    expect(cards).toHaveLength(1);
    expect(octs).toHaveLength(1);

    // Both entries preserved and remapped to the single canonical bank account
    expect(merged.entries).toHaveLength(2);
    expect(banks[0]?.balanceCents).toBe(1_500_000);
    // Duplicate envelopes collapsed to 1
    expect(merged.envelopes).toHaveLength(1);
  });

  it('merges 3x existing duplicate accounts cleanly via remapAndDeduplicateVaultAccountsInPlace', () => {
    const vault = mkVault('v1', 200_000);
    vault.accounts.push(
      mkAcc('v2-bank', '銀行戶口', 'asset', 'bank'),
      mkAcc('v3-bank', '銀行戶口', 'asset', 'bank'),
      mkAcc('v2-oct', '八達通', 'asset', 'octopus'),
      mkAcc('v3-oct', '八達通', 'asset', 'octopus'),
    );

    const groupsBefore = findDuplicateAccountGroups(vault.accounts);
    expect(groupsBefore).toHaveLength(2);

    const res = remapAndDeduplicateVaultAccountsInPlace(vault);
    expect(res.mergedAccountsCount).toBe(4);
    expect(findDuplicateAccountGroups(vault.accounts)).toHaveLength(0);
    expect(vault.accounts.filter((a) => a.name === '銀行戶口')).toHaveLength(1);
    expect(vault.accounts.filter((a) => a.name === '八達通')).toHaveLength(1);
  });
});
