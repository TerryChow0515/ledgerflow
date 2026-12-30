import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const lsMap = new Map<string, string>();
vi.stubGlobal('window', {
  localStorage: {
    getItem: (k: string) => (lsMap.has(k) ? lsMap.get(k)! : null),
    setItem: (k: string, v: string) => void lsMap.set(k, v),
    removeItem: (k: string) => void lsMap.delete(k),
    clear: () => void lsMap.clear(),
  },
  addEventListener: vi.fn(),
  removeEventListener: vi.fn(),
  setTimeout: ((...args: Parameters<typeof setTimeout>) =>
    globalThis.setTimeout(...args)) as typeof setTimeout,
  clearTimeout: ((id: ReturnType<typeof setTimeout>) =>
    globalThis.clearTimeout(id)) as typeof clearTimeout,
  location: { origin: 'https://terrychow0515.github.io', pathname: '/ledgerflow/', search: '' },
});

import { convertForeignCentsToHkdCents, getCurrencyInfo } from '@ledgerflow/shared';
import {
  buildReceiptOcrPrompt,
  parseReceiptOcrResponsePayload,
} from '../src/lib/byok-ai';
import {
  detectReceiptCurrency,
  parseHkReceiptOrScreenshotOcrText,
} from '../src/lib/local-ocr';
import { clearOcrTemplateLearningForTesting } from '../src/lib/ocr-template-learning';

const SAMPLE_CATEGORIES = [
  { id: 'cat-food', name: '餐飲' },
  { id: 'cat-fun', name: '娛樂購物' },
  { id: 'cat-shop', name: '日常雜費' },
  { id: 'cat-uncat', name: '待分類' },
];

describe('v11.3 Foreign currency AI cents fix & USJ JPY OCR regression', () => {
  beforeEach(() => {
    lsMap.clear();
    clearOcrTemplateLearningForTesting();
  });

  it('removes the buggy JPY 3200 = 3200 rule and instructs originalAmount + *100 cents', () => {
    const { systemPrompt } = buildReceiptOcrPrompt(SAMPLE_CATEGORIES, {
      dateKey: '2026-12-31',
      year: 2026,
    });

    expect(systemPrompt).not.toContain('JPY 3200 = 3200');
    expect(systemPrompt).toContain('"originalAmount"');
    expect(systemPrompt).toContain('940000');
    expect(systemPrompt).toContain('JPY');
    expect(systemPrompt).toContain('originalAmount × 100');
  });

  it('prefers originalAmount face value to eliminate 100x LLM multiplication errors on JPY', () => {
    const jpyRate = getCurrencyInfo('JPY').defaultRateToHkd;
    const draft = parseReceiptOcrResponsePayload(
      {
        receiptType: 'travel',
        merchantName: 'Universal Studios Japan',
        occurredAt: '2026-10-10T12:00:00+08:00',
        originalCurrency: 'JPY',
        originalAmount: 9400,
        originalAmountCents: 9400, // 模擬 7B 模型仍誤填未乘 100 嘅舊值
        suggestedExpenseAccountId: 'travel', // 非 UUID，應靠關鍵字配對娛樂購物
        confidence: 'high',
      },
      'receipts/v113-usj-ai.jpg',
      SAMPLE_CATEGORIES,
      '2026-12-31T03:16:00+08:00',
    );

    expect(draft.originalCurrency).toBe('JPY');
    expect(draft.originalAmountCents).toBe(940_000);
    expect(draft.amountCents).toBe(convertForeignCentsToHkdCents(940_000, jpyRate));
    expect(draft.amountCents).not.toBe(9400);
    expect(draft.suggestedExpenseAccountName).toBe('娛樂購物');
  });

  it('remains backward compatible when originalAmount is omitted and parses HKD decimals cleanly', () => {
    const jpyRate = getCurrencyInfo('JPY').defaultRateToHkd;
    const legacyJpy = parseReceiptOcrResponsePayload(
      {
        merchantName: 'Universal Studios Japan',
        originalCurrency: 'JPY',
        originalAmountCents: 940_000,
        suggestedExpenseAccountId: 'cat-fun',
      },
      'receipts/v113-usj-legacy.jpg',
      SAMPLE_CATEGORIES,
      '2026-12-31T03:16:00+08:00',
    );
    expect(legacyJpy.originalCurrency).toBe('JPY');
    expect(legacyJpy.originalAmountCents).toBe(940_000);
    expect(legacyJpy.amountCents).toBe(convertForeignCentsToHkdCents(940_000, jpyRate));

    const hkdInvoice = parseReceiptOcrResponsePayload(
      {
        merchantName: "NAM'S CO-OPERATION LIMITED",
        originalCurrency: 'HKD',
        originalAmount: 289.06,
        originalAmountCents: 28_906,
        suggestedExpenseAccountId: 'cat-shop',
      },
      'receipts/v113-nams.jpg',
      SAMPLE_CATEGORIES,
      '2026-12-31T03:16:00+08:00',
    );
    expect(hkdInvoice.originalCurrency).toBe('HKD');
    expect(hkdInvoice.originalAmountCents).toBe(28_906);
    expect(hkdInvoice.amountCents).toBe(28_906);
  });

  it('handles OCR-garbled USJ ticket text offline (¥ read as Y) as JPY ¥9,400 and 娛樂購物', () => {
    const ocrText = [
      'UNIVERSAL STUDIOS JAPAN',
      '1 Day Studio Pass',
      'Ticket Code : AD00DIDAT1D00H',
      'Price (価格) : Y 9,400(Tax included)',
      'Age Group : Adult [Ages 12 or older]',
      'Date of Entry (入場日) : 2026-11-12',
      'Travel Company : KKdayJapan (USJ専用)',
    ].join('\n');

    expect(detectReceiptCurrency(ocrText)).toBe('JPY');

    const draft = parseHkReceiptOrScreenshotOcrText(ocrText, {
      receiptKey: 'receipts/v113-usj-offline.jpg',
      categories: SAMPLE_CATEGORIES,
    });

    const jpyRate = getCurrencyInfo('JPY').defaultRateToHkd;
    expect(draft.originalCurrency).toBe('JPY');
    expect(draft.originalAmountCents).toBe(940_000);
    expect(draft.amountCents).toBe(convertForeignCentsToHkdCents(940_000, jpyRate));
    expect(draft.receiptType).toBe('travel');
    expect(draft.suggestedExpenseAccountName).toBe('娛樂購物');
  });
});
