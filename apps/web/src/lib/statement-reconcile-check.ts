import { formatHkd } from '@ledgerflow/shared';

export interface ReconcileCheckRow {
  id: string;
  selected: boolean;
  txKind: 'expense' | 'income' | 'refund' | 'transfer';
  amountCents: number;
  transferDirection?: 'out' | 'in';
  merchantName: string;
}

export interface StatementReconciliationResult {
  ready: boolean;
  isBalanced: boolean;
  expectedNetDeltaCents: number;
  selectedNetDeltaCents: number;
  diffCents: number;
  hint: string | null;
}

/**
 * 純整數港仙月結單「結餘對平驗算」：
 * - 銀行戶口：預期淨變動 = 期末結餘 − 期初結餘；比對已勾選交易淨額
 * - 信用卡：預期總額 = 本期應繳總額；比對已勾選消費 − 退款
 */
export function computeStatementReconciliation(params: {
  isCreditCard: boolean;
  openingBalanceCents: number | null;
  closingBalanceCents: number | null;
  targetStatementTotalCents?: number | null;
  rows: ReconcileCheckRow[];
}): StatementReconciliationResult {
  const { isCreditCard, openingBalanceCents, closingBalanceCents, targetStatementTotalCents, rows } = params;

  if (isCreditCard) {
    if (targetStatementTotalCents === null || targetStatementTotalCents === undefined) {
      return {
        ready: false,
        isBalanced: false,
        expectedNetDeltaCents: 0,
        selectedNetDeltaCents: 0,
        diffCents: 0,
        hint: null,
      };
    }
    const selectedNet = rows
      .filter((r) => r.selected)
      .reduce(
        (sum, r) => (r.txKind === 'expense' ? sum + r.amountCents : r.txKind === 'refund' ? sum - r.amountCents : sum),
        0,
      );
    const diffCents = selectedNet - targetStatementTotalCents;
    const isBalanced = diffCents === 0;
    return {
      ready: true,
      isBalanced,
      expectedNetDeltaCents: targetStatementTotalCents,
      selectedNetDeltaCents: selectedNet,
      diffCents,
      hint: isBalanced ? null : buildMismatchHint(rows, diffCents),
    };
  }

  if (openingBalanceCents === null || closingBalanceCents === null) {
    return {
      ready: false,
      isBalanced: false,
      expectedNetDeltaCents: 0,
      selectedNetDeltaCents: 0,
      diffCents: 0,
      hint: null,
    };
  }

  const expectedNetDeltaCents = closingBalanceCents - openingBalanceCents;
  const selectedNetDeltaCents = rows
    .filter((r) => r.selected)
    .reduce((sum, r) => {
      if (r.txKind === 'income' || r.txKind === 'refund') return sum + r.amountCents;
      if (r.txKind === 'transfer') {
        return r.transferDirection === 'in' ? sum + r.amountCents : sum - r.amountCents;
      }
      return sum - r.amountCents;
    }, 0);
  const diffCents = selectedNetDeltaCents - expectedNetDeltaCents;
  const isBalanced = diffCents === 0;

  return {
    ready: true,
    isBalanced,
    expectedNetDeltaCents,
    selectedNetDeltaCents,
    diffCents,
    hint: isBalanced ? null : buildMismatchHint(rows, diffCents),
  };
}

function buildMismatchHint(rows: ReconcileCheckRow[], diffCents: number): string | null {
  const absDiff = Math.abs(diffCents);
  const missing = rows.find((r) => !r.selected && r.amountCents === absDiff);
  if (missing) {
    return `疑似漏勾「${missing.merchantName}」（${formatHkd(missing.amountCents)}）`;
  }
  const flipped = rows.find((r) => r.selected && r.amountCents * 2 === absDiff);
  if (flipped) {
    return `疑似「${flipped.merchantName}」方向相反（差額剛好為 2 倍 ${formatHkd(flipped.amountCents)}）`;
  }
  return '請檢查是否有漏勾項目、重複項或收支方向相反';
}
