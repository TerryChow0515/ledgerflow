import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const lsMap = new Map<string, string>();
function installGlobals() {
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
  vi.stubGlobal('navigator', { onLine: true });
}
installGlobals();

import {
  formatPiiTagLabel,
  inspectTextForSensitiveBankScreenshot,
  redactPiiText,
  splitRedactedTextSegments,
} from '../src/lib/pii-redact';
import { parseReceiptWithByokAi, saveByokAiSettings } from '../src/lib/byok-ai';
import { parseAccountBalancesFromOcrText } from '../src/lib/account-screenshot-init';
import {
  createStarterVault,
  putLocalReceipt,
  resetVaultCacheForTesting,
  saveVault,
} from '../src/lib/local-engine/vault-store';

describe('v9.13 自動私隱防護盾與高可視去敏預覽', () => {
  beforeEach(async () => {
    installGlobals();
    lsMap.clear();
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(), { silentSync: true, bumpRevision: false });
    await saveByokAiSettings({
      provider: 'openrouter',
      apiKey: 'sk-mock-v913',
      model: 'google/gemini-2.0-flash-exp:free',
      baseUrl: 'https://openrouter.ai/api/v1/chat/completions',
    });
    await putLocalReceipt({
      receiptKey: 'receipts/v913-test.jpg',
      blob: new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type: 'image/jpeg' }),
      contentType: 'image/jpeg',
      size: 4,
      createdAt: '2026-12-29T00:00:00.000Z',
    });
  });

  afterEach(async () => {
    await saveByokAiSettings(null).catch(() => undefined);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    installGlobals();
  });

  describe('1. pii-redact 強化遮蔽與標籤分段', () => {
    it('遮蔽連字號八達通號碼、空白分隔中銀帳號與部分遮蔽銀行帳號', () => {
      const oct = redactPiiText('八達通 1234-5678(9) 可用餘額 HK$186.20');
      expect(oct.text).toContain('[OCTOPUS_NO]');
      expect(oct.text).not.toContain('1234-5678(9)');
      expect(oct.text).toContain('HK$186.20');

      const boc = redactPiiText('中銀香港 012 875 1 012345 6 總結餘 HK$25,000.00');
      expect(boc.text).toContain('[ACCT]');
      expect(boc.text).not.toContain('012 875 1 012345 6');
      expect(boc.text).toContain('HK$25,000.00');

      const maskedAcct = redactPiiText('戶口 012-***-1-012345-6 結餘 HK$8,800.00');
      expect(maskedAcct.text).toContain('[ACCT]');
      expect(maskedAcct.text).not.toContain('012-***-1-012345-6');
      expect(maskedAcct.text).toContain('HK$8,800.00');
    });

    it('formatPiiTagLabel 回傳中文安全標籤', () => {
      expect(formatPiiTagLabel('[OCTOPUS_NO]')).toBe('八達通號碼');
      expect(formatPiiTagLabel('[ACCT]')).toBe('銀行帳號');
      expect(formatPiiTagLabel('[CARD]')).toBe('信用卡號');
    });

    it('splitRedactedTextSegments 正確切分純文字與去敏標籤', () => {
      const segs = splitRedactedTextSegments('八達通 [OCTOPUS_NO] 餘額 HK$186.20 [ACCT]');
      expect(segs).toEqual([
        { kind: 'text', value: '八達通 ' },
        { kind: 'tag', value: '[OCTOPUS_NO]', label: '八達通號碼' },
        { kind: 'text', value: ' 餘額 HK$186.20 ' },
        { kind: 'tag', value: '[ACCT]', label: '銀行帳號' },
      ]);
    });
  });

  describe('2. inspectTextForSensitiveBankScreenshot 敏感截圖偵測', () => {
    it('偵測八達通號碼截圖', () => {
      const res = inspectTextForSensitiveBankScreenshot('八達通號碼：12345678(9)\n可用餘額 HK$186.20');
      expect(res.isSensitive).toBe(true);
      expect(res.reasons.some((r) => r.includes('八達通號碼'))).toBe(true);
    });

    it('偵測中銀香港帳號總覽截圖', () => {
      const res = inspectTextForSensitiveBankScreenshot('中銀香港\n012 875 1 012345 6\n總結餘 HK$25,000.00');
      expect(res.isSensitive).toBe(true);
      expect(res.reasons.some((r) => r.includes('銀行帳號'))).toBe(true);
    });

    it('偵測無品牌銀行餘額總覽截圖', () => {
      const res = inspectTextForSensitiveBankScreenshot('可用餘額\nHK$12,000.00');
      expect(res.isSensitive).toBe(true);
      expect(res.reasons.some((r) => r.includes('帳戶總覽'))).toBe(true);
    });

    it('偵測完整未遮蔽 16 位信用卡號', () => {
      const res = inspectTextForSensitiveBankScreenshot('4123 4567 8901 2345');
      expect(res.isSensitive).toBe(true);
      expect(res.reasons.some((r) => r.includes('完整信用卡號'))).toBe(true);
    });

    it('普通零售收據（含商戶電話與遮罩尾號）不會誤報攔截', () => {
      const res = inspectTextForSensitiveBankScreenshot(
        'WELLCOME SUPERMARKET\nTel: 2345-6789\nVISA **** 1234\nSUBTOTAL 95.00\nTOTAL HK$95.00\nCHANGE 5.00',
      );
      expect(res.isSensitive).toBe(false);
    });
  });

  describe('3. parseReceiptWithByokAi 自動攔截敏感截圖上傳雲端', () => {
    it('偵測到八達通截圖時零呼叫 fetch，自動切換 100% 本機離線辨識', async () => {
      const fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock);

      const draft = await parseReceiptWithByokAi('receipts/v913-test.jpg', {
        preScanTextExtractor: async () => '八達通號碼 12345678(9)\n可用餘額 HK$186.20',
      });

      expect(fetchMock).toHaveBeenCalledTimes(0);
      expect(draft.ocrEngine).toBe('local_ocr');
      expect(draft.warnings.some((w) => w.includes('自動私隱防護'))).toBe(true);
      expect(draft.amountCents).toBe(18620);
    });

    it('普通零售收據正常呼叫雲端 AI 辨識', async () => {
      const fetchMock = vi.fn(async () => {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    merchantName: 'Wellcome',
                    originalAmountCents: 9500,
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      });
      vi.stubGlobal('fetch', fetchMock);

      const draft = await parseReceiptWithByokAi('receipts/v913-test.jpg', {
        preScanTextExtractor: async () =>
          'WELLCOME SUPERMARKET\nSUBTOTAL 95.00\nTOTAL HK$95.00\nCHANGE 5.00',
      });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(draft.ocrEngine).toBe('byok_ai');
      expect(draft.amountCents).toBe(9500);
    });
  });

  describe('4. 帳戶名稱去敏與 UI 自動展開預覽靜態驗證', () => {
    it('parseAccountBalancesFromOcrText 帳戶名稱不殘留 7 位以上長數字或 [ACCT]', () => {
      const res = parseAccountBalancesFromOcrText('中銀香港 01287510123456\n可用餘額 HK$8,800.00', {
        sourceLabel: '截圖 1',
        existingAccounts: [],
      });
      expect(res.drafts.length).toBeGreaterThan(0);
      for (const d of res.drafts) {
        expect(d.name).not.toMatch(/\d{7,}/);
        expect(d.name).not.toContain('[ACCT]');
      }
    });

    it('ScreenshotAccountSetupPanel 有遮蔽時自動展開並渲染高可視安全標籤與遮罩文字', () => {
      const src = readFileSync(
        resolve(__dirname, '../src/components/ScreenshotAccountSetupPanel.tsx'),
        'utf8',
      );
      expect(src).toContain('if (result.totalRedactions > 0) setShowRedacted(true)');
      expect(src).toContain('splitRedactedTextSegments');
      expect(src).toContain('formatPiiTagLabel');
      expect(src).toContain('maskAmountsInText');
    });

    it('ReceiptOcrPreview 正確顯示自動私隱防護攔截樣式並隱藏雲端 AI 推廣提示', () => {
      const src = readFileSync(
        resolve(__dirname, '../src/components/ReceiptOcrPreview.tsx'),
        'utf8',
      );
      expect(src).toContain('hasPrivacyShieldBlock');
      expect(src).toContain('自動私隱防護');
      expect(src).toContain('maskAmountsInText(w, hideAmounts)');
    });
  });
});
