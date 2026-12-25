import { beforeEach, describe, expect, it } from 'vitest';
import { fetchLocalLedger } from '../src/lib/local-engine/vault-analytics';
import { localCreateManualTransaction } from '../src/lib/local-engine/vault-core';
import {
  createStarterVault,
  loadVault,
  resetVaultCacheForTesting,
  saveVault,
  SYSTEM_UNCAT_NAME,
} from '../src/lib/local-engine/vault-store';
import { parseHkReceiptOrScreenshotOcrText } from '../src/lib/local-ocr';
import {
  analyzeUncategorizedEntries,
  localApplyPuzzleResolutions,
  solveUncategorizedPuzzle,
  type PuzzlePiece,
} from '../src/lib/uncategorized-puzzle';
import { inspectVaultIntegritySync } from '../src/lib/vault-health';

async function ctx() {
  const ledger = await fetchLocalLedger();
  return {
    bank: ledger.assetAccounts.find((a) => a.name === '銀行戶口')!,
    uncat: ledger.expenseAccounts.find((a) => a.name === SYSTEM_UNCAT_NAME)!,
    food: ledger.expenseAccounts.find((a) => a.name === '餐飲')!,
    daily: ledger.expenseAccounts.find((a) => a.name === '日常雜費')!,
  };
}

async function addExpense(
  merchantName: string,
  amountCents: number,
  accountId: string,
  expenseAccountId: string,
  occurredAt: string,
) {
  const { entry } = await localCreateManualTransaction({
    txKind: 'expense',
    merchantName,
    amountCents,
    accountId,
    expenseAccountId,
    occurredAt,
    originalCurrency: 'HKD',
    fxRate: 1,
    excludeFromBudget: false,
    isRecurring: false,
  });
  return entry;
}

function piece(
  id: string,
  merchantName: string,
  amountCents: number,
  occurredAt: string,
  catId: string,
): PuzzlePiece {
  return {
    id,
    sourceLabel: 'shot.png',
    merchantName,
    amountCents,
    occurredAt,
    hasExplicitDate: true,
    txKind: 'expense',
    suggestedCategoryId: catId,
    suggestedCategoryName: null,
  };
}

describe('v8.1 Uncategorized Clue Detective & Puzzle Merger', () => {
  beforeEach(async () => {
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(), { silentSync: true, bumpRevision: false });
  });

  it('maps expanded HK legal names and falls back honestly to 待分類 for opaque merchants', async () => {
    const vault = await loadVault();
    const categories = vault.accounts
      .filter((a) => a.kind === 'expense' && a.isActive)
      .map((a) => ({ id: a.id, name: a.name }));
    const run = (name: string) =>
      parseHkReceiptOrScreenshotOcrText(`${name}\n2026年12月15日 14:03\n實付 HK$50.00`, {
        receiptKey: 'receipts/x.jpg',
        categories,
        accounts: vault.accounts,
        merchantRules: vault.merchantRules,
        now: new Date('2026-12-24T12:00:00+08:00'),
      });

    expect(run("MAXIM'S CATERERS").suggestedExpenseAccountName).toBe('餐飲');
    expect(run('HKETOLL').suggestedExpenseAccountName).toBe('交通');
    expect(run('XYZ HOLDING LTD').suggestedExpenseAccountName).toBe(SYSTEM_UNCAT_NAME);
  });

  it('clue detective surfaces same-amount history, decoded codes, recurring and clusters', async () => {
    const { bank, uncat, food, daily } = await ctx();
    const vault0 = await loadVault();
    const bills = vault0.accounts.find((a) => a.name === '固定訂閱')!;

    await addExpense('棋哥燒鵝', 9_470, bank.id, food.id, '2026-12-01T13:00:00+08:00');
    await addExpense('棋哥燒鵝', 9_470, bank.id, food.id, '2026-12-03T13:00:00+08:00');
    await addExpense('Netflix', 7_800, bank.id, bills.id, '2026-10-15T09:00:00+08:00');
    await addExpense('Netflix', 7_800, bank.id, bills.id, '2026-11-15T09:00:00+08:00');
    await addExpense('FPS', 9_470, bank.id, uncat.id, '2026-12-15T14:05:00+08:00');
    await addExpense('APPLE.COM/BILL', 7_800, bank.id, uncat.id, '2026-12-15T09:00:00+08:00');
    await addExpense('CHOP CHOP HKG', 3_300, bank.id, uncat.id, '2026-12-10T20:00:00+08:00');
    await addExpense('CHOP CHOP HKG', 4_100, bank.id, uncat.id, '2026-12-11T20:00:00+08:00');
    void daily;

    const analyses = analyzeUncategorizedEntries(await loadVault());
    expect(analyses).toHaveLength(4);

    const fps = analyses.find((a) => a.entry.merchantName === 'FPS')!;
    expect(fps.isPassThroughFps).toBe(true);
    expect(fps.clues.some((c) => c.kind === 'same_amount_history')).toBe(true);
    expect(fps.lookupGuide).toContain('AlipayHK');

    const apple = analyses.find((a) => a.entry.merchantName.startsWith('APPLE'))!;
    expect(apple.clues.some((c) => c.kind === 'decoded_code')).toBe(true);
    expect(apple.clues.some((c) => c.kind === 'recurring_pattern')).toBe(true);
    expect(apple.topSuggestion?.categoryName).toBe('固定訂閱');

    const chop = analyses.filter((a) => a.entry.merchantName === 'CHOP CHOP HKG');
    expect(chop[0]!.sameMerchantEntryIds).toHaveLength(2);
  });

  it('pairs 1-to-1 safely, guards same-day duplicate amounts, and upgrades in place with zero balance drift', async () => {
    const { bank, uncat, food } = await ctx();
    const fpsEntry = await addExpense('FPS', 9_470, bank.id, uncat.id, '2026-12-15T14:05:00+08:00');
    const twinA = await addExpense('FPS', 3_800, bank.id, uncat.id, '2026-12-16T10:00:00+08:00');
    const twinB = await addExpense('FPS', 3_800, bank.id, uncat.id, '2026-12-16T18:00:00+08:00');

    const solved = solveUncategorizedPuzzle(
      [fpsEntry, twinA, twinB],
      [
        piece('p1', '棋哥燒鵝', 9_470, '2026-12-15T14:03:00+08:00', food.id),
        piece('p2', '某茶餐廳', 3_800, '2026-12-16T10:00:00+08:00', food.id),
      ],
    );
    const single = solved.matches.find((m) => m.targetEntry.id === fpsEntry.id)!;
    expect(single.kind).toBe('single');
    expect(single.confidence).toBe('high');
    expect(single.selected).toBe(true);
    const twin = solved.matches.find((m) => m.pieces[0]!.id === 'p2')!;
    expect(twin.ambiguousCollision).toBe(true);
    expect(twin.selected).toBe(false);

    const balBefore = (await loadVault()).accounts.find((a) => a.id === bank.id)!.balanceCents;
    const res = await localApplyPuzzleResolutions([
      {
        targetEntryId: fpsEntry.id,
        pieces: [
          {
            merchantName: '棋哥燒鵝',
            amountCents: 9_470,
            expenseAccountId: food.id,
            receiptKey: 'receipts/keeta.jpg',
          },
        ],
      },
    ]);
    expect(res.resolvedCount).toBe(1);
    const after = await loadVault();
    const upgraded = after.entries.find((e) => e.id === fpsEntry.id)!;
    expect(upgraded.merchantName).toBe('棋哥燒鵝');
    expect(upgraded.receiptKey).toBe('receipts/keeta.jpg');
    expect(upgraded.lines.find((l) => l.accountKind === 'expense')!.accountId).toBe(food.id);
    expect(after.accounts.find((a) => a.id === bank.id)!.balanceCents).toBe(balBefore);
    expect(after.entries.filter((e) => e.id === fpsEntry.id)).toHaveLength(1);
  });

  it('combo-splits a bank row from 2 pieces without changing the bank balance', async () => {
    const { bank, uncat, food, daily } = await ctx();
    const fps = await addExpense('FPS', 20_000, bank.id, uncat.id, '2026-12-15T15:00:00+08:00');

    const solved = solveUncategorizedPuzzle(
      [fps],
      [
        piece('a', '百佳超市', 12_800, '2026-12-15T14:50:00+08:00', daily.id),
        piece('b', '譚仔三哥', 7_200, '2026-12-15T14:55:00+08:00', food.id),
      ],
    );
    expect(solved.matches).toHaveLength(1);
    expect(solved.matches[0]!.kind).toBe('combo_split');

    const balBefore = (await loadVault()).accounts.find((a) => a.id === bank.id)!.balanceCents;
    await localApplyPuzzleResolutions([
      {
        targetEntryId: fps.id,
        pieces: solved.matches[0]!.pieces.map((p) => ({
          merchantName: p.merchantName,
          amountCents: p.amountCents,
          expenseAccountId: p.suggestedCategoryId!,
        })),
      },
    ]);

    const after = await loadVault();
    const e = after.entries.find((x) => x.id === fps.id)!;
    expect(e.isSplit).toBe(true);
    expect(e.lines.filter((l) => l.accountKind === 'expense')).toHaveLength(2);
    expect(after.accounts.find((a) => a.id === bank.id)!.balanceCents).toBe(balBefore);
    expect(inspectVaultIntegritySync(after, 0).status).toBe('healthy');
  });
});
