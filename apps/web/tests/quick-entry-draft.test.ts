import { describe, expect, it } from 'vitest';
import type { AccountDto } from '@ledgerflow/shared';
import {
  prepareQuickEntrySubmission,
  type QuickEntryDraftInput,
} from '../src/lib/quick-entry-draft';

const FIXED_NOW_MS = new Date('2026-12-28T04:00:00Z').getTime(); // 2026-12-28 12:00 HKT

function makeAcc(partial: Partial<AccountDto> & Pick<AccountDto, 'id' | 'name' | 'kind'>): AccountDto {
  return {
    subType: partial.kind === 'asset' ? 'bank' : partial.kind === 'liability' ? 'credit_card' : 'general',
    currency: 'HKD',
    icon: '💰',
    isActive: true,
    sortOrder: 0,
    balanceCents: 0,
    creditLimitCents: null,
    statementDay: null,
    dueDay: null,
    ...partial,
  };
}

const FOOD = makeAcc({ id: 'exp_food', name: '餐飲', kind: 'expense' });
const HOME = makeAcc({ id: 'exp_home', name: '日用品', kind: 'expense' });
const SALARY = makeAcc({ id: 'rev_salary', name: '薪金', kind: 'revenue' });

function baseInput(overrides: Partial<QuickEntryDraftInput> = {}): QuickEntryDraftInput {
  return {
    txKind: 'expense',
    expr: '68',
    merchantName: '',
    note: '',
    accountId: 'acc_bank',
    counterAccountId: '',
    expenseAccountId: 'exp_food',
    revenueAccountId: '',
    includeInBudget: true,
    datePreset: 'today',
    customDateTimeLocal: '',
    currency: 'HKD',
    isForeign: false,
    parsedFxRate: 1,
    receiptKey: null,
    splitMode: false,
    splitRows: [],
    parsedSplitAmounts: [],
    hasInvalidSplitRow: false,
    splitSumCents: 0,
    tags: [],
    aaDraftRows: [],
    visibleExpenseAccounts: [FOOD, HOME],
    revenueAccounts: [SALARY],
    hideAmounts: false,
    bypassGuard: false,
    clientDedupeKey: 'qm_test_1',
    nowMs: FIXED_NOW_MS,
    ...overrides,
  };
}

describe('quick-entry-draft deep module', () => {
  it('builds a valid expense payload and falls back to category name when merchant is blank', () => {
    const res = prepareQuickEntrySubmission(baseInput({ expr: '34+34', tags: [' #午餐 ', '午餐'] }));
    expect(res.ok).toBe(true);
    if (!res.ok || res.needsGuardConfirm) return;
    expect(res.amountCents).toBe(6_800);
    expect(res.finalMerchant).toBe('餐飲');
    expect(res.isBackfillDate).toBe(false);
    expect(res.payload.tags).toEqual(['午餐']);
    expect(res.payload.clientDedupeKey).toBe('qm_test_1');
  });

  it('converts foreign currency amount to HKD cents cleanly', () => {
    const res = prepareQuickEntrySubmission(
      baseInput({
        expr: '1000',
        merchantName: 'Tokyo Ramen',
        currency: 'JPY',
        isForeign: true,
        parsedFxRate: 0.052,
      }),
    );
    expect(res.ok).toBe(true);
    if (!res.ok || res.needsGuardConfirm) return;
    expect(res.payload.originalCurrency).toBe('JPY');
    expect(res.payload.originalAmountCents).toBe(100_000);
    expect(res.payload.fxRate).toBe(0.052);
    expect(res.amountCents).toBe(5_200);
  });

  it('validates split entries and masks amounts in mismatch error when hideAmounts is true', () => {
    const mismatch = prepareQuickEntrySubmission(
      baseInput({
        expr: '100',
        splitMode: true,
        hideAmounts: true,
        splitRows: [
          { id: '1', expenseAccountId: 'exp_food', amountStr: '60', note: '' },
          { id: '2', expenseAccountId: 'exp_home', amountStr: '20', note: '' },
        ],
        parsedSplitAmounts: [6_000, 2_000],
        splitSumCents: 8_000,
      }),
    );
    expect(mismatch.ok).toBe(false);
    if (mismatch.ok) return;
    expect(mismatch.error).not.toContain('80.00');
    expect(mismatch.error).not.toContain('100.00');
    expect(mismatch.error).toContain('HK$••••');

    const ok = prepareQuickEntrySubmission(
      baseInput({
        expr: '100',
        splitMode: true,
        splitRows: [
          { id: '1', expenseAccountId: 'exp_food', amountStr: '60', note: '午餐' },
          { id: '2', expenseAccountId: 'exp_home', amountStr: '40', note: '' },
        ],
        parsedSplitAmounts: [6_000, 4_000],
        splitSumCents: 10_000,
      }),
    );
    expect(ok.ok).toBe(true);
    if (!ok.ok || ok.needsGuardConfirm) return;
    expect(ok.useSplits).toBe(true);
    expect(ok.payload.splits).toHaveLength(2);
    expect(ok.payload.expenseAccountId).toBeUndefined();
  });

  it('rejects transfer to the same account', () => {
    const res = prepareQuickEntrySubmission(
      baseInput({
        txKind: 'transfer',
        accountId: 'acc_bank',
        counterAccountId: 'acc_bank',
      }),
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toContain('不可相同');
  });

  it('validates AA receivables and blocks exceeding the transaction total', () => {
    const over = prepareQuickEntrySubmission(
      baseInput({
        expr: '100',
        aaDraftRows: [{ id: 'a1', counterpartyName: 'Alex', amountStr: '120', note: '' }],
      }),
    );
    expect(over.ok).toBe(false);
    if (!over.ok) expect(over.error).toContain('不可超過');

    const valid = prepareQuickEntrySubmission(
      baseInput({
        expr: '100',
        aaDraftRows: [{ id: 'a1', counterpartyName: 'Alex', amountStr: '50', note: '飯錢' }],
      }),
    );
    expect(valid.ok).toBe(true);
    if (!valid.ok || valid.needsGuardConfirm) return;
    expect(valid.payload.aaReceivables).toEqual([
      { counterpartyName: 'Alex', amountCents: 5_000, note: '飯錢' },
    ]);
  });

  it('triggers guard confirmation for large amounts (>= HK$100,000) unless bypassed', () => {
    const guarded = prepareQuickEntrySubmission(baseInput({ expr: '100000' }));
    expect(guarded.ok).toBe(true);
    if (!guarded.ok) return;
    expect(guarded.needsGuardConfirm).toBe(true);
    if (!guarded.needsGuardConfirm) return;
    expect(guarded.guard.isLarge).toBe(true);
    expect(guarded.guard.isFuture).toBe(false);

    const bypassed = prepareQuickEntrySubmission(baseInput({ expr: '100000', bypassGuard: true }));
    expect(bypassed.ok).toBe(true);
    if (!bypassed.ok) return;
    expect(bypassed.needsGuardConfirm).toBe(false);
  });

  it('triggers guard confirmation for future dates', () => {
    const res = prepareQuickEntrySubmission(
      baseInput({
        datePreset: 'custom',
        customDateTimeLocal: '2027-01-15T12:00',
      }),
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.needsGuardConfirm).toBe(true);
    if (!res.needsGuardConfirm) return;
    expect(res.guard.isFuture).toBe(true);
    expect(res.guard.dateKey).toBe('2027-01-15');
  });

  it('marks yesterday and historical custom dates as backfill', () => {
    const yest = prepareQuickEntrySubmission(baseInput({ datePreset: 'yesterday' }));
    expect(yest.ok).toBe(true);
    if (!yest.ok || yest.needsGuardConfirm) return;
    expect(yest.isBackfillDate).toBe(true);

    const past = prepareQuickEntrySubmission(
      baseInput({
        datePreset: 'custom',
        customDateTimeLocal: '2026-11-20T09:30',
      }),
    );
    expect(past.ok).toBe(true);
    if (!past.ok || past.needsGuardConfirm) return;
    expect(past.isBackfillDate).toBe(true);
  });
});
