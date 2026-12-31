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

import { convertForeignCentsToHkdCents, getCurrencyInfo } from '@ledgerflow/shared';
import {
  createStarterVault,
  resetVaultCacheForTesting,
  saveVault,
} from '../src/lib/local-engine/vault-store';
import {
  APPLE_INTELLIGENCE_SHORTCUT_FIELDS,
  buildAppleIntelligenceShortcutPrompt,
  buildAppleIntelligenceShortcutUrlTemplate,
  resolveShortcutAutoEntryUrl,
} from '../src/lib/shortcut-auto-entry';

describe('v11.5 Apple Intelligence structured shortcut guide & resilient URL parsing', () => {
  beforeEach(async () => {
    lsMap.clear();
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(), { silentSync: true, bumpRevision: false });
  });

  it('parses formatted amounts (¥9,400 / HK$289.06) and auto-infers foreign currency when omitted', async () => {
    const jpyRate = getCurrencyInfo('JPY').defaultRateToHkd;
    const usj = await resolveShortcutAutoEntryUrl(
      `?auto=1&review=1&merchant=${encodeURIComponent('Universal Studios Japan')}&amount=${encodeURIComponent('¥9,400')}&category=${encodeURIComponent('娛樂')}`,
    );
    expect(usj?.mode).toBe('needs_confirmation');
    if (usj?.mode === 'needs_confirmation') {
      expect(usj.draft.originalCurrency).toBe('JPY');
      expect(usj.draft.originalAmountCents).toBe(940_000);
      expect(usj.draft.amountCents).toBe(convertForeignCentsToHkdCents(940_000, jpyRate));
    }

    const hkd = await resolveShortcutAutoEntryUrl(
      `?auto=1&review=1&merchant=${encodeURIComponent("NAM'S")}&amount=${encodeURIComponent('HK$289.06')}`,
    );
    expect(hkd?.mode).toBe('needs_confirmation');
    if (hkd?.mode === 'needs_confirmation') {
      expect(hkd.draft.originalCurrency).toBe('HKD');
      expect(hkd.draft.amountCents).toBe(28_906);
    }
  });

  it('recovers embedded &to= inside URL-encoded card field for transfer drafts', async () => {
    const tr = await resolveShortcutAutoEntryUrl(
      `?auto=1&review=1&kind=transfer&merchant=${encodeURIComponent('還卡數')}&amount=500&card=${encodeURIComponent('銀行戶口&to=信用卡')}`,
    );
    expect(tr?.mode).toBe('needs_confirmation');
    if (tr?.mode === 'needs_confirmation') {
      expect(tr.draft.txKind).toBe('transfer');
      expect(tr.draft.accountName).toContain('銀行戶口');
      expect(tr.draft.counterAccountName).toContain('信用卡');
    }
  });

  it('parses flexible dates including slashes, spaces, and single-digit month/day/hour', async () => {
    const d1 = await resolveShortcutAutoEntryUrl(
      `?auto=1&review=1&merchant=Test&amount=10&date=${encodeURIComponent('2026/11/12')}`,
    );
    expect(d1?.mode).toBe('needs_confirmation');
    if (d1?.mode === 'needs_confirmation') {
      expect(d1.draft.occurredAt).toBe('2026-11-12T12:00:00+08:00');
    }

    const d2 = await resolveShortcutAutoEntryUrl(
      `?auto=1&review=1&merchant=Test&amount=10&date=${encodeURIComponent('2026-12-31 16:19')}`,
    );
    expect(d2?.mode).toBe('needs_confirmation');
    if (d2?.mode === 'needs_confirmation') {
      expect(d2.draft.occurredAt).toBe('2026-12-31T16:19:00+08:00');
    }

    const d3 = await resolveShortcutAutoEntryUrl(
      `?auto=1&review=1&merchant=Test&amount=10&date=${encodeURIComponent('2026-12-5 9:05')}`,
    );
    expect(d3?.mode).toBe('needs_confirmation');
    if (d3?.mode === 'needs_confirmation') {
      expect(d3.draft.occurredAt).toBe('2026-12-05T09:05:00+08:00');
    }
  });

  it('builds zero-token Apple Intelligence dictionary prompt and single-line URL templates', () => {
    const prompt = buildAppleIntelligenceShortcutPrompt({
      accountNames: ['中銀香港 BOC', 'PayMe'],
      categoryNames: ['餐飲', '交通'],
    });
    expect(prompt).not.toContain('token=');
    for (const field of APPLE_INTELLIGENCE_SHORTCUT_FIELDS) {
      expect(prompt).toContain(field);
    }
    expect(prompt).toContain('YYYY-MM-DD');
    expect(prompt).toContain('切勿將 &to= 寫入 card 欄');
    expect(prompt).toContain('中銀香港 BOC / PayMe');

    const webTpl = buildAppleIntelligenceShortcutUrlTemplate('https://terrychow0515.github.io/ledgerflow/');
    expect(webTpl).toContain('https://terrychow0515.github.io/ledgerflow/?auto=1&review=1');
    expect(webTpl).toContain('&to=<已編碼 to>');
    expect(webTpl).not.toContain('\n');
    expect(webTpl).not.toContain('token=');

    const nativeTpl = buildAppleIntelligenceShortcutUrlTemplate('ledgerflow://');
    expect(nativeTpl).toContain('ledgerflow://?auto=1&review=1');
    expect(nativeTpl).not.toContain('token=');
  });
});
