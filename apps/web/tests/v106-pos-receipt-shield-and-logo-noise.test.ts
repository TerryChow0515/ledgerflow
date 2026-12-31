import 'fake-indexeddb/auto';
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

import { parseReceiptWithByokAi, saveByokAiSettings } from '../src/lib/byok-ai';
import { clearHomeGpuOcrConfigForTesting, saveHomeGpuOcrConfig } from '../src/lib/home-gpu-ocr';
import { parseHkReceiptOrScreenshotOcrText } from '../src/lib/local-ocr';
import {
  createStarterVault,
  putLocalReceipt,
  resetVaultCacheForTesting,
  saveVault,
} from '../src/lib/local-engine/vault-store';
import { clearOcrTemplateLearningForTesting } from '../src/lib/ocr-template-learning';
import { inspectTextForSensitiveBankScreenshot } from '../src/lib/pii-redact';

const REAL_SUSHIRO_OCR_TEXT = [
  '=y we a 2S TY 5',
  '英皇道1060號柏惠苑購物商場UG樓B號舖',
  '壽司郎(Quarry Bay)',
  '電話:28366695',
  '2026-12-29 20:19:41',
  '店號19 機號1991 序:91021314',
  '桌號:34',
  '總人數:1',
  '4 x $12 【紅】 $48.0',
  '1 x $17 【銀】 $17.0',
  '1 x $34 【白】 $34.0',
  '1 x $48 【白】 $48.0',
  '1 x $19 茶碗蒸【19】 $19.0',
  '1 x $38 四方【黑】 $38.0',
  '1 x $25 黑容器 $25.0',
  '1 x $28 黑容器 $28.0',
  '1 x $19 Horoyoi $19.0',
  '1 x $38 芭菲 $38.0',
  '1 x $30 澪有氣清酒 $30.0',
  '購買件數 14件',
  '小計 $344.0',
  '服務費 $34.4',
  '合計: $378.0',
  'Master $378.0',
  'Card No :XXXXXXXXXXXX7998',
  'TID :10020893',
  'Batch code :000371',
  'Trace Code :261229891411',
  'Approval Code:F80284',
  'Date/Time :2026/12/29 Card No :XXXX',
  'XXXXXXXX7998',
  'Device No :10020893',
  'Balance :$0.0',
].join('\n');

const SAMPLE_CATEGORIES = [
  { id: 'cat-food', name: '餐飲' },
  { id: 'cat-shop', name: '日常雜費' },
  { id: 'cat-trans', name: '交通' },
  { id: 'cat-uncat', name: '待分類' },
];

describe('v10.6 POS receipt privacy shield false-positive, logo noise & Home GPU vision cascade', () => {
  beforeEach(async () => {
    installGlobals();
    lsMap.clear();
    clearHomeGpuOcrConfigForTesting();
    clearOcrTemplateLearningForTesting();
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(), { silentSync: true, bumpRevision: false });
    await saveByokAiSettings(null);
    await putLocalReceipt({
      receiptKey: 'receipts/v106-sushiro.jpg',
      blob: new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type: 'image/jpeg' }),
      contentType: 'image/jpeg',
      size: 4,
      createdAt: '2026-12-30T16:56:00.000Z',
    });
  });

  afterEach(async () => {
    await saveByokAiSettings(null).catch(() => undefined);
    clearHomeGpuOcrConfigForTesting();
    clearOcrTemplateLearningForTesting();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    installGlobals();
  });

  it('does not trigger Privacy Shield false positive on retail POS receipt with masked card & Trace Code', () => {
    const res = inspectTextForSensitiveBankScreenshot(REAL_SUSHIRO_OCR_TEXT);
    expect(res.isSensitive).toBe(false);
    expect(res.reasons).toEqual([]);
    expect(res.redactedText).toContain('[CARD]');
    expect(res.redactedText).toContain('[ACCT]');
    expect(res.redactedText).not.toContain('261229891411');
    expect(res.redactedText).not.toContain('XXXXXXXXXXXX7998');
  });

  it('skips garbled logo gibberish and extracts Sushiro merchant name, amount & dining category', () => {
    const draft = parseHkReceiptOrScreenshotOcrText(REAL_SUSHIRO_OCR_TEXT, {
      receiptKey: 'receipts/v106-sushiro.jpg',
      categories: SAMPLE_CATEGORIES,
    });
    expect(draft.merchantName).toBe('壽司郎');
    expect(draft.note).toContain('Quarry Bay');
    expect(draft.merchantName).not.toContain('=y we');
    expect(draft.amountCents).toBe(37800);
    expect(draft.suggestedExpenseAccountName).toBe('餐飲');
    expect(draft.receiptType).toBe('restaurant');
  });

  it('treats Master tender line as authoritative paid total without spurious mismatch warning when 合計 is misread', () => {
    const garbledTotalText = REAL_SUSHIRO_OCR_TEXT
      .replace('合計: $378.0', '合訂: $378.0')
      .replace('1 x $38 芭菲 $38.0\n', '')
      .replace('1 x $30 澪有氣清酒 $30.0\n', '');

    const draft = parseHkReceiptOrScreenshotOcrText(garbledTotalText, {
      receiptKey: 'receipts/v106-sushiro.jpg',
      categories: SAMPLE_CATEGORIES,
    });
    expect(draft.amountCents).toBe(37800);
    expect(draft.warnings.some((w) => w.includes('差異較大'))).toBe(false);
  });

  it('still blocks genuine BOCHK/HSBC/Octopus/16-digit card/formatted bank account screenshots', () => {
    expect(
      inspectTextForSensitiveBankScreenshot('中銀香港\n012 875 1 012345 6\n總結餘 HK$25,000.00')
        .isSensitive,
    ).toBe(true);
    expect(
      inspectTextForSensitiveBankScreenshot('HSBC\n123-456789-833\n可用餘額 HK$152,138.50')
        .isSensitive,
    ).toBe(true);
    expect(
      inspectTextForSensitiveBankScreenshot('八達通號碼：12345678(9)\n可用餘額 HK$186.20')
        .isSensitive,
    ).toBe(true);
    expect(inspectTextForSensitiveBankScreenshot('4123 4567 8901 2345').isSensitive).toBe(true);
    expect(
      inspectTextForSensitiveBankScreenshot(
        '小計 $100.0\n合計 $100.0\n戶口號碼: 012-875-1-012345-6',
      ).isSensitive,
    ).toBe(true);
  });

  it('routes low-confidence non-sensitive Sushiro POS receipt directly to home_gpu_vision when allowVisionForNonSensitive is true', async () => {
    saveHomeGpuOcrConfig({
      enabled: true,
      baseUrl: 'https://ledgerflow-ocr-relay.example.workers.dev',
      apiToken: 'test-token',
      model: 'qwen2.5vl:7b',
      healthTimeoutMs: 2000,
      allowVisionForNonSensitive: true,
    });

    let sawImageUrl = false;
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/health')) {
        return new Response(
          JSON.stringify({ ok: true, model: 'qwen2.5vl:7b', modelReady: true }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      const bodyStr = typeof init?.body === 'string' ? init.body : '';
      if (bodyStr.includes('image_url')) {
        sawImageUrl = true;
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  merchantName: '壽司郎(Quarry Bay)',
                  occurredAt: '2026-12-29T20:19:41+08:00',
                  originalCurrency: 'HKD',
                  originalAmountCents: 37800,
                  suggestedExpenseAccountId: 'cat-food',
                  confidence: 'high',
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    // 模擬 Tesseract 漏讀商戶與日期（低可信度但仍含 POS 尾碼與遮罩卡號）→ 應通過私隱防護並升級至 Home GPU Vision
    const lowConfPosText = [
      '=y we a 2S TY 5',
      '小計 $344.0',
      '服務費 $34.4',
      '合計: $378.0',
      'Master $378.0',
      'Card No :XXXXXXXXXXXX7998',
      'TID :10020893',
      'Trace Code :261229891411',
      'Device No :10020893',
      'Balance :$0.0',
    ].join('\n');

    const draft = await parseReceiptWithByokAi('receipts/v106-sushiro.jpg', {
      preScanTextExtractor: async () => lowConfPosText,
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sawImageUrl).toBe(true);
    expect(draft.ocrTier).toBe('home_gpu_vision');
    expect(draft.merchantName).toBe('壽司郎');
    expect(draft.note).toContain('Quarry Bay');
    expect(draft.amountCents).toBe(37800);
  });

  it('short-circuits cleanly at Tier 1 local OCR when Sushiro receipt is already high confidence', async () => {
    saveHomeGpuOcrConfig({
      enabled: true,
      baseUrl: 'https://ledgerflow-ocr-relay.example.workers.dev',
      apiToken: 'test-token',
      model: 'qwen2.5vl:7b',
      healthTimeoutMs: 2000,
      allowVisionForNonSensitive: true,
    });
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const draft = await parseReceiptWithByokAi('receipts/v106-sushiro.jpg', {
      preScanTextExtractor: async () => REAL_SUSHIRO_OCR_TEXT,
    });

    expect(fetchMock).toHaveBeenCalledTimes(0);
    expect(draft.ocrEngine).toBe('local_ocr');
    expect(draft.merchantName).toBe('壽司郎');
    expect(draft.note).toContain('Quarry Bay');
    expect(draft.amountCents).toBe(37800);
    expect(draft.warnings.some((w) => w.includes('自動私隱防護'))).toBe(false);
  });

  it('overrides CJK logo gibberish with matched template canonicalMerchant when store line is merged with address', () => {
    const mergedLineSushiroText = [
      '只人二了 ee',
      '英皇道1060號柏惠苑購物商場UG樓B號舖 壽司郎(Quarry Bay)',
      '電話:28366695',
      '2026-12-29 20:19:41',
      '購買件數 14件',
      '小計 $344.0',
      '服務費 $34.4',
      '合計: $378.0',
      'Master $378.0',
      'Card No :XXXXXXXXXXXX7998',
      'TID :10020893',
      'Trace Code :261229891411',
      'Balance :$0.0',
    ].join('\n');

    const draft = parseHkReceiptOrScreenshotOcrText(mergedLineSushiroText, {
      receiptKey: 'receipts/v106-sushiro.jpg',
      categories: SAMPLE_CATEGORIES,
    });
    expect(draft.merchantName).toBe('壽司郎');
    expect(draft.merchantName).not.toContain('只人二了');
    expect(draft.amountCents).toBe(37800);
    expect(draft.suggestedExpenseAccountName).toBe('餐飲');
    expect(draft.receiptType).toBe('restaurant');
  });

  describe('v10.8 real Sushiro Jordan JD Mall Octopus receipt', () => {
    const SUSHIRO_JORDAN_OCTOPUS_TEXT = [
      'スシロー',
      'Sushiro Jordan JD Mall',
      '壽司郎 佐敦薈店',
      '1/F, JD Mall,',
      '233-239 Nathan Road, Kln',
      '2688 7100',
      '2026/3/2 21:57:49',
      '店號:00014 機01 序:202603027661',
      '桌號:26',
      '大人:2人/小孩:0人/合計:2人',
      '$12 碟子【紅】 96',
      '12x8',
      '$22 碟子【金】 66',
      '22x3',
      '$33 牛肉烏冬 33',
      '$32 (辣)/豚骨拉麵 32',
      '$8 汽水杯 16',
      '8x2',
      '$27 芭菲 27',
      '$18 五角【白】 18',
      '$13 五角【紅】 13',
      '購買件數 18件',
      '小計 HK$301',
      '服務費 HK$30',
      '合計 HK$331',
      '八達通 HK$331',
      '找零 HK$0',
      '類型:Octopus',
      '總額:$331.00',
      '八達通 號碼:169948357',
      '餘額:$802.10',
      '機號:5317DD',
      '日期/時間:2026-03-02 21:57:47',
      '上一次於 2026-03-02',
      '網上增值',
      '收據No:7661 擔當者:8523321',
    ].join('\n');

    it('redacts spaced Octopus card number as [OCTOPUS_NO] and blocks cloud upload', () => {
      const res = inspectTextForSensitiveBankScreenshot(SUSHIRO_JORDAN_OCTOPUS_TEXT);
      expect(res.isSensitive).toBe(true);
      expect(res.reasons.some((r) => r.includes('八達通號碼'))).toBe(true);
      expect(res.redactedText).toContain('[OCTOPUS_NO]');
      expect(res.redactedText).not.toContain('169948357');
    });

    it('extracts HK$331.00 (not 合計:2人 or 餘額:$802.10), restaurant/餐飲, Octopus hint & exact date', () => {
      const draft = parseHkReceiptOrScreenshotOcrText(SUSHIRO_JORDAN_OCTOPUS_TEXT, {
        receiptKey: 'receipts/v108-sushiro-jordan.jpg',
        categories: SAMPLE_CATEGORIES,
      });
      expect(draft.amountCents).toBe(33100);
      expect(draft.occurredAt).toBe('2026-03-02T21:57:49+08:00');
      expect(draft.suggestedExpenseAccountName).toBe('餐飲');
      expect(draft.receiptType).toBe('restaurant');
      expect(draft.accountHint).toBe('八達通');
      expect(draft.merchantName).toMatch(/Sushiro|壽司郎/i);
    });

    it('still extracts HK$331.00 via 八達通 tender line when 合計 and 總額 are garbled, ignoring 餘額:$802.10', () => {
      const garbledTotals = SUSHIRO_JORDAN_OCTOPUS_TEXT
        .replace('合計 HK$331', '合訂 HK$331')
        .replace('總額:$331.00', '總頭:$331.00');
      const draft = parseHkReceiptOrScreenshotOcrText(garbledTotals, {
        receiptKey: 'receipts/v108-sushiro-jordan.jpg',
        categories: SAMPLE_CATEGORIES,
      });
      expect(draft.amountCents).toBe(33100);
      expect(draft.amountCents).not.toBe(80210);
      expect(draft.amountCents).not.toBe(200);
    });
  });
});
