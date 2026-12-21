import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const lsMap = new Map<string, string>();
const ssMap = new Map<string, string>();

vi.stubGlobal('navigator', { onLine: true });
vi.stubGlobal('window', {
  localStorage: {
    getItem: (k: string) => (lsMap.has(k) ? lsMap.get(k)! : null),
    setItem: (k: string, v: string) => void lsMap.set(k, v),
    removeItem: (k: string) => void lsMap.delete(k),
    clear: () => void lsMap.clear(),
  },
  sessionStorage: {
    getItem: (k: string) => (ssMap.has(k) ? ssMap.get(k)! : null),
    setItem: (k: string, v: string) => void ssMap.set(k, v),
    removeItem: (k: string) => void ssMap.delete(k),
    clear: () => void ssMap.clear(),
  },
  addEventListener: vi.fn(),
  removeEventListener: vi.fn(),
  dispatchEvent: vi.fn(),
  setTimeout: ((...args: Parameters<typeof setTimeout>) =>
    globalThis.setTimeout(...args)) as typeof setTimeout,
  clearTimeout: ((id: ReturnType<typeof setTimeout>) =>
    globalThis.clearTimeout(id)) as typeof clearTimeout,
});

import { api } from '../src/lib/api';
import { parseHkBankStatementLines } from '../src/lib/pdf-statement';
import {
  createStarterVault,
  loadVault,
  resetVaultCacheForTesting,
  saveVault,
} from '../src/lib/local-engine/vault-store';
import { ReceiptOcrPreview } from '../src/components/ReceiptOcrPreview';

describe('R3 UI Continual Learning Integration (Cross-Session & Markup)', () => {
  beforeEach(async () => {
    lsMap.clear();
    ssMap.clear();
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(), { silentSync: true, bumpRevision: false });
  });

  it('persists PDF/OCR correction feedback across sessions and applies learned category + canonical name on next parse', async () => {
    const v0 = await loadVault();
    const food = v0.accounts.find((a) => a.kind === 'expense' && a.name === '餐飲')!;
    const bank = v0.accounts.find((a) => a.kind === 'asset' && a.isActive)!;

    await api.recordLearningFeedback({
      rawMerchantName: 'MYSTERY CORNER SHOP HK',
      correctedMerchantName: '街角茶餐廳',
      txKind: 'expense',
      accountId: bank.id,
      expenseAccountId: food.id,
      bankHint: '中銀香港 BOC',
      wasCorrected: true,
      source: 'pdf_import',
    });

    // Simulate reload / fresh session
    resetVaultCacheForTesting();
    const v1 = await loadVault();
    expect(v1.learningMemory?.merchantRules.length).toBeGreaterThanOrEqual(1);

    const parsed = parseHkBankStatementLines(['15/12/2026 MYSTERY CORNER SHOP HK 52.00 9,948.00'], {
      fallbackYear: 2026,
      expenseAccounts: v1.accounts,
      merchantRules: v1.merchantRules,
      learningMemory: v1.learningMemory,
    });

    expect(parsed).toHaveLength(1);
    expect(parsed[0]!.expenseAccountId).toBe(food.id);
    expect(parsed[0]!.merchantName).toBe('街角茶餐廳');
    expect(parsed[0]!.learningMatched).toBe(true);
  });

  it('renders ReceiptOcrPreview multi-transaction batch markup with duplicate & payment notice badges cleanly', () => {
    const html = renderToStaticMarkup(
      createElement(ReceiptOcrPreview, {
        draft: {
          receiptKey: 'receipts/test.jpg',
          receiptType: 'general',
          merchantName: 'Uber B.V. Central & Wes HKG',
          occurredAt: '2026-12-12T12:00:00+08:00',
          originalCurrency: 'HKD',
          originalAmountCents: 12665,
          fxRate: 1,
          amountCents: 12665,
          suggestedExpenseAccountId: 'exp-1',
          suggestedExpenseAccountName: '交通',
          suggestedSplits: [],
          batchItems: [
            {
              merchantName: 'Uber B.V. Central & Wes HKG',
              occurredAt: '2026-12-12T12:00:00+08:00',
              amountCents: 12665,
              txKind: 'expense',
              suggestedExpenseAccountId: 'exp-1',
              suggestedExpenseAccountName: '交通',
              isPaymentNotice: false,
            },
            {
              merchantName: 'PAYMENT THANK YOU',
              occurredAt: '2026-12-11T12:00:00+08:00',
              amountCents: 347450,
              txKind: 'refund',
              suggestedExpenseAccountId: 'exp-1',
              suggestedExpenseAccountName: '交通',
              isPaymentNotice: true,
            },
          ],
          note: null,
          confidence: 'high',
          warnings: [],
        },
        paymentAccounts: [],
        expenseAccounts: [],
        existingEntries: [],
        defaultAccountId: '',
        posting: false,
        onApplyToForm: () => undefined,
        onConfirmPost: () => undefined,
        onConfirmBatchPost: () => undefined,
        onDismiss: () => undefined,
      }),
    );

    expect(html).toContain('AI 讀到 2 筆交易');
    expect(html).toContain('還卡數項（已略過）');
    expect(html).toContain('一鍵批次入帳');
  });
});
