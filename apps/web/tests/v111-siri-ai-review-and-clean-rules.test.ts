import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CommunityOcrRulePackDto } from '@ledgerflow/shared';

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

import { convertForeignCentsToHkdCents, getCurrencyInfo } from '@ledgerflow/shared';
import {
  createStarterVault,
  resetVaultCacheForTesting,
  saveVault,
} from '../src/lib/local-engine/vault-store';
import { BUILTIN_HK_OCR_TEMPLATES } from '../src/lib/ocr-template-learning';
import {
  buildSiriAiManualReviewRulePrompt,
  getOrCreateShortcutToken,
  resolveShortcutAutoEntryUrl,
} from '../src/lib/shortcut-auto-entry';

describe('v11.1 Siri/AI manual-review rule prompt & purge of synthetic OCR rules', () => {
  beforeEach(async () => {
    lsMap.clear();
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(), { silentSync: true, bumpRevision: false });
  });

  it('ALWAYS returns needs_confirmation for review=1 even with a valid token or skipTokenCheck', async () => {
    const token = getOrCreateShortcutToken();
    const q =
      `?auto=1&review=1&token=${encodeURIComponent(token)}` +
      `&merchant=${encodeURIComponent('壽司郎')}&amount=378` +
      `&card=${encodeURIComponent('銀行戶口')}&category=${encodeURIComponent('餐飲')}` +
      `&date=2026-12-29T20:19`;

    const res = await resolveShortcutAutoEntryUrl(q, { skipTokenCheck: true });
    expect(res).not.toBeNull();
    expect(res?.mode).toBe('needs_confirmation');
    if (res?.mode === 'needs_confirmation') {
      expect(res.draft.merchantName).toBe('壽司郎');
      expect(res.draft.amountCents).toBe(37800);
      expect(res.draft.occurredAt).toBe('2026-12-29T20:19:00+08:00');
      expect(res.draft.expenseAccountName).toContain('餐飲');
    }
  });

  it('supports foreign currency conversion (JPY -> HKD) and transfer/refund drafts in review mode', async () => {
    const jp = await resolveShortcutAutoEntryUrl(
      `?auto=1&review=1&merchant=${encodeURIComponent('一蘭')}&amount=3500&currency=JPY`,
    );
    expect(jp?.mode).toBe('needs_confirmation');
    if (jp?.mode === 'needs_confirmation') {
      expect(jp.draft.originalCurrency).toBe('JPY');
      expect(jp.draft.originalAmountCents).toBe(350000);
      const rate = getCurrencyInfo('JPY').defaultRateToHkd;
      expect(jp.draft.fxRate).toBe(rate);
      expect(jp.draft.amountCents).toBe(convertForeignCentsToHkdCents(350000, rate));
    }

    const tr = await resolveShortcutAutoEntryUrl(
      `?auto=1&review=1&kind=transfer&merchant=${encodeURIComponent('還卡數')}&amount=1200&card=${encodeURIComponent('銀行戶口')}&to=${encodeURIComponent('信用卡')}`,
    );
    expect(tr?.mode).toBe('needs_confirmation');
    if (tr?.mode === 'needs_confirmation') {
      expect(tr.draft.txKind).toBe('transfer');
      expect(tr.draft.counterAccountId).toBeTruthy();
    }

    const rf = await resolveShortcutAutoEntryUrl(
      `?auto=1&review=1&kind=refund&merchant=${encodeURIComponent('退款測試')}&amount=50&category=${encodeURIComponent('餐飲')}`,
    );
    expect(rf?.mode).toBe('needs_confirmation');
    if (rf?.mode === 'needs_confirmation') {
      expect(rf.draft.txKind).toBe('refund');
      expect(rf.draft.amountCents).toBe(5000);
    }
  });

  it('generates zero-token, zero-PII Siri/AI rule prompts for both Safari (https://) and SideStore (ledgerflow://)', () => {
    const webPrompt = buildSiriAiManualReviewRulePrompt({
      baseUrl: 'https://terrychow0515.github.io/ledgerflow/',
      accountNames: ['中銀', '八達通'],
      categoryNames: ['餐飲', '交通'],
    });
    expect(webPrompt).toContain('https://terrychow0515.github.io/ledgerflow/?auto=1&review=1');
    expect(webPrompt).not.toContain('token=');
    expect(webPrompt).toContain('八達通卡號');
    expect(webPrompt).toContain('中銀 / 八達通');
    expect(webPrompt).toContain('餐飲 / 交通');

    const nativePrompt = buildSiriAiManualReviewRulePrompt({
      baseUrl: 'ledgerflow://',
    });
    expect(nativePrompt).toContain('ledgerflow://?auto=1&review=1');
    expect(nativePrompt).not.toContain('token=');
  });

  it('purges all unverified synthetic chain rules and keeps only the 4 real verified templates', () => {
    const shipped = JSON.parse(
      readFileSync(resolve(__dirname, '../public/community-ocr-rules.json'), 'utf8'),
    ) as CommunityOcrRulePackDto;

    expect(shipped.rules.map((r) => r.id)).toEqual([
      'comm-sushiro-hk',
      'comm-alipayhk-history',
      'comm-bochk-history',
      'comm-payme-hk',
    ]);
    expect(shipped.globalHints?.extraCategoryHints).toBeUndefined();

    expect(BUILTIN_HK_OCR_TEMPLATES.map((r) => r.id)).toEqual([
      'builtin-sushiro-hk',
      'builtin-alipayhk-history',
      'builtin-bochk-history',
      'builtin-payme-hk',
    ]);
  });
});
