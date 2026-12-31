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
  location: { origin: 'https://terrychow0515.github.io', pathname: '/ledgerflow/', search: '' },
});

import { mergeBranchIntoNote, standardizeMerchantAndBranch } from '@ledgerflow/shared';
import { parseReceiptOcrResponsePayload } from '../src/lib/byok-ai';
import {
  createStarterVault,
  resetVaultCacheForTesting,
  saveVault,
} from '../src/lib/local-engine/vault-store';
import { parseHkReceiptOrScreenshotOcrText } from '../src/lib/local-ocr';
import { resolveShortcutAutoEntryUrl } from '../src/lib/shortcut-auto-entry';

const SAMPLE_CATEGORIES = [
  { id: 'cat-food', name: '餐飲' },
  { id: 'cat-shop', name: '日常雜費' },
  { id: 'cat-uncat', name: '待分類' },
];

describe('v11.7 Unified merchant brand name & branch extraction into note', () => {
  beforeEach(async () => {
    lsMap.clear();
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(), { silentSync: true, bumpRevision: false });
  });

  it('standardizes all Sushiro variants (Chinese/English/Japanese/branch) to 壽司郎 and extracts branch', () => {
    expect(standardizeMerchantAndBranch('壽司郎(Quarry Bay)')).toEqual({
      merchantName: '壽司郎',
      branch: 'Quarry Bay',
    });
    expect(standardizeMerchantAndBranch('壽司郎 佐敦薈店')).toEqual({
      merchantName: '壽司郎',
      branch: '佐敦薈店',
    });
    expect(standardizeMerchantAndBranch('Sushiro Jordan JD Mall')).toEqual({
      merchantName: '壽司郎',
      branch: 'Jordan JD Mall',
    });
    expect(standardizeMerchantAndBranch('SUSHIRO QUARRY BAY HK')).toEqual({
      merchantName: '壽司郎',
      branch: 'QUARRY BAY',
    });
    expect(standardizeMerchantAndBranch('SUSHIRO HONG KONG')).toEqual({
      merchantName: '壽司郎',
      branch: null,
    });
    expect(standardizeMerchantAndBranch('スシロー')).toEqual({
      merchantName: '壽司郎',
      branch: null,
    });
  });

  it('extracts general branch names cleanly while preserving corporate/bank statement names', () => {
    expect(standardizeMerchantAndBranch('棋哥燒鵝 (寶文街)')).toEqual({
      merchantName: '棋哥燒鵝',
      branch: '寶文街',
    });
    expect(standardizeMerchantAndBranch('一蘭 渋谷店')).toEqual({
      merchantName: '一蘭',
      branch: '渋谷店',
    });
    expect(standardizeMerchantAndBranch('TAMJAI SAMGOR HK')).toEqual({
      merchantName: 'TAMJAI SAMGOR HK',
      branch: null,
    });
    expect(standardizeMerchantAndBranch("MCDONALD'S HK 164")).toEqual({
      merchantName: "MCDONALD'S HK 164",
      branch: null,
    });
    expect(standardizeMerchantAndBranch('Universal Studios Japan')).toEqual({
      merchantName: 'Universal Studios Japan',
      branch: null,
    });
    expect(standardizeMerchantAndBranch('南商組合有限公司')).toEqual({
      merchantName: '南商組合有限公司',
      branch: null,
    });
    expect(standardizeMerchantAndBranch('PARKNSHOP (HK) LTD')).toEqual({
      merchantName: 'PARKNSHOP (HK) LTD',
      branch: null,
    });
  });

  it('merges branch into note without duplicating existing branch text', () => {
    expect(mergeBranchIntoNote(null, 'Quarry Bay')).toBe('分店：Quarry Bay');
    expect(mergeBranchIntoNote('同朋友食', '佐敦薈店')).toBe('分店：佐敦薈店 · 同朋友食');
    expect(mergeBranchIntoNote('分店：Quarry Bay · 好食', 'Quarry Bay')).toBe(
      '分店：Quarry Bay · 好食',
    );
    expect(mergeBranchIntoNote('普通備註', null)).toBe('普通備註');
  });

  it('works end-to-end across Local OCR (prefers Chinese branch on bilingual receipt), AI OCR, and iOS Shortcuts', async () => {
    const bilingualJordan = [
      'スシロー',
      'Sushiro Jordan JD Mall',
      '壽司郎 佐敦薈店',
      '2026/3/2 21:57:49',
      '小計 HK$301',
      '服務費 HK$30',
      '合計 HK$331',
      '八達通 HK$331',
    ].join('\n');

    const localDraft = parseHkReceiptOrScreenshotOcrText(bilingualJordan, {
      receiptKey: 'receipts/v117-jordan.jpg',
      categories: SAMPLE_CATEGORIES,
    });
    expect(localDraft.merchantName).toBe('壽司郎');
    expect(localDraft.note).toContain('分店：佐敦薈店');

    const aiDraft = parseReceiptOcrResponsePayload(
      {
        merchantName: 'Sushiro (Quarry Bay)',
        originalCurrency: 'HKD',
        originalAmount: 378,
        originalAmountCents: 37800,
        suggestedExpenseAccountId: 'cat-food',
      },
      'receipts/v117-ai.jpg',
      SAMPLE_CATEGORIES,
      '2026-12-31T23:10:00+08:00',
    );
    expect(aiDraft.merchantName).toBe('壽司郎');
    expect(aiDraft.note).toBe('分店：Quarry Bay');

    const sc = await resolveShortcutAutoEntryUrl(
      `?auto=1&review=1&merchant=${encodeURIComponent('Sushiro Jordan JD Mall')}&amount=331&category=${encodeURIComponent('餐飲')}`,
    );
    expect(sc?.mode).toBe('needs_confirmation');
    if (sc?.mode === 'needs_confirmation') {
      expect(sc.draft.merchantName).toBe('壽司郎');
      expect(sc.draft.note).toContain('分店：Jordan JD Mall');
    }
  });
});
