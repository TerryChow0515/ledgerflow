import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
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
  detectReceiptCurrency,
  parseHkReceiptOrScreenshotOcrText,
} from '../src/lib/local-ocr';
import { clearOcrTemplateLearningForTesting } from '../src/lib/ocr-template-learning';
import {
  assembleOcrBoxesToLines,
  decodeCtcRecognitionLogits,
  extractTextBoxesFromDetMap,
  ONNX_OCR_MODEL_SOURCES,
} from '../src/lib/onnx-paddle-ocr';

const SAMPLE_CATEGORIES = [
  { id: 'cat-food', name: '餐飲' },
  { id: 'cat-shop', name: '日常雜費' },
  { id: 'cat-uncat', name: '待分類' },
];

describe('v11.0 Multi-language Apple Vision, Overseas Multi-Currency OCR & PaddleOCR ONNX', () => {
  beforeEach(() => {
    lsMap.clear();
    clearOcrTemplateLearningForTesting();
  });

  describe('1. Overseas multi-currency detection & offline parsing', () => {
    it('detects all supported currencies cleanly and disambiguates ¥ (JPY vs CNY)', () => {
      expect(detectReceiptCurrency('合計 HK$331.00')).toBe('HKD');
      expect(detectReceiptCurrency('お会計 ¥3,500 税込')).toBe('JPY');
      expect(detectReceiptCurrency('ラーメン 1200円')).toBe('JPY');
      expect(detectReceiptCurrency('合计 人民币 ¥128.50 微信支付')).toBe('CNY');
      expect(detectReceiptCurrency('합계 ₩25,000')).toBe('KRW');
      expect(detectReceiptCurrency('總計 NT$680')).toBe('TWD');
      expect(detectReceiptCurrency('รวมทั้งสิ้น ฿450.00')).toBe('THB');
      expect(detectReceiptCurrency('Total EUR €42.50')).toBe('EUR');
      expect(detectReceiptCurrency('Total £18.90')).toBe('GBP');
      expect(detectReceiptCurrency('TOTAL US$24.50')).toBe('USD');
      expect(detectReceiptCurrency('JOY PAY COPY')).toBe('HKD');
    });

    it('parses JPY zero-decimal receipts without 100x decimal-missing corruption and converts to HKD', () => {
      const jpText = [
        '一蘭 渋谷店',
        '2026/12/20 19:30',
        '天然とんこつラーメン ¥1,000',
        '替玉 ¥210',
        'お会計 ¥10000',
        'お釣り ¥0',
      ].join('\n');

      const draft = parseHkReceiptOrScreenshotOcrText(jpText, {
        receiptKey: 'receipts/v110-jp.jpg',
        categories: SAMPLE_CATEGORIES,
      });

      expect(draft.originalCurrency).toBe('JPY');
      expect(draft.originalAmountCents).toBe(1_000_000); // ¥10,000 exact, NOT divided by 100!
      expect(draft.fxRate).toBe(getCurrencyInfo('JPY').defaultRateToHkd);
      expect(draft.amountCents).toBe(
        convertForeignCentsToHkdCents(1_000_000, getCurrencyInfo('JPY').defaultRateToHkd),
      );
      expect(draft.receiptType).toBe('travel');
      expect(draft.warnings.some((w) => w.includes('漏讀小數點'))).toBe(false);
    });

    it('parses KRW, TWD, THB, EUR, GBP, CNY receipts offline with HKD conversion', () => {
      const cases = [
        { text: '서울 식당\n합계 ₩25,000', code: 'KRW', origCents: 2_500_000 },
        { text: '台北牛肉麵\n總計 NT$680', code: 'TWD', origCents: 68_000 },
        { text: 'Bangkok Cafe\nรวม ฿450.00', code: 'THB', origCents: 45_000 },
        { text: 'Paris Bistro\nMontant €42.50', code: 'EUR', origCents: 4_250 },
        { text: 'London Pub\nTotal £18.90', code: 'GBP', origCents: 1_890 },
        { text: '深圳茶飲\n人民币 实付 ¥128.50', code: 'CNY', origCents: 12_850 },
      ];

      for (const tc of cases) {
        const draft = parseHkReceiptOrScreenshotOcrText(tc.text, {
          receiptKey: `receipts/v110-${tc.code}.jpg`,
          categories: SAMPLE_CATEGORIES,
        });
        expect(draft.originalCurrency, tc.code).toBe(tc.code);
        expect(draft.originalAmountCents, tc.code).toBe(tc.origCents);
        const expectedRate = getCurrencyInfo(tc.code).defaultRateToHkd;
        expect(draft.amountCents, tc.code).toBe(
          convertForeignCentsToHkdCents(tc.origCents, expectedRate),
        );
      }
    });
  });

  describe('2. PaddleOCR v4 ONNX pure helpers (XY alignment, DBNet boxes, CTC decoding)', () => {
    it('aligns left merchant/item and right price onto the same line and filters low-confidence logo noise', () => {
      const assembled = assembleOcrBoxesToLines(
        [
          { text: '=y we a 2S', score: 0.21, left: 120, top: 10, right: 260, bottom: 50 },
          { text: '壽司郎', score: 0.98, left: 40, top: 70, right: 160, bottom: 102 },
          { text: 'HK$331', score: 0.97, left: 320, top: 162, right: 440, bottom: 192 },
          { text: '合計', score: 0.99, left: 40, top: 160, right: 120, bottom: 190 },
        ],
        0.45,
      );
      expect(assembled).toBe('壽司郎\n合計 HK$331');
    });

    it('extracts text bounding boxes from synthetic DBNet probability map and ignores tiny noise specks', () => {
      const mapW = 32;
      const mapH = 32;
      const prob = new Float32Array(mapW * mapH);

      // Valid text region (10x4 = 40 pixels)
      for (let y = 8; y < 12; y += 1) {
        for (let x = 4; x < 14; x += 1) {
          prob[y * mapW + x] = 0.85;
        }
      }
      // Tiny noise speck (2x2 = 4 pixels < 12)
      prob[24 * mapW + 24] = 0.95;
      prob[24 * mapW + 25] = 0.95;
      prob[25 * mapW + 24] = 0.95;
      prob[25 * mapW + 25] = 0.95;

      const boxes = extractTextBoxesFromDetMap(prob, mapW, mapH, 10, 10, 320, 320, 0.3);
      expect(boxes.length).toBe(1);
      expect(boxes[0]!.left).toBeLessThanOrEqual(40);
      expect(boxes[0]!.right).toBeGreaterThanOrEqual(140);
      expect(boxes[0]!.top).toBeLessThanOrEqual(80);
      expect(boxes[0]!.bottom).toBeGreaterThanOrEqual(120);
    });

    it('decodes CTC logits with blank collapse and repeated-character folding', () => {
      // dict: index 1 -> 'H', index 2 -> 'K', index 3 -> '$'
      const dict = ['H', 'K', '$'];
      const vocabSize = 4; // 0 = blank
      const seq = [1, 1, 0, 2, 3, 0, 3]; // -> "HK$$"
      const logits = new Float32Array(seq.length * vocabSize);
      seq.forEach((cls, t) => {
        logits[t * vocabSize + cls] = 0.92;
      });

      const decoded = decodeCtcRecognitionLogits(logits, seq.length, vocabSize, dict);
      expect(decoded.text).toBe('HK$$');
      expect(decoded.score).toBeCloseTo(0.92, 2);
    });

    it('pins verified CORS-enabled RapidOCR PP-OCRv4 model and dictionary URLs', () => {
      expect(ONNX_OCR_MODEL_SOURCES.det.urls[0]).toContain('ch_PP-OCRv4_det_infer.onnx');
      expect(ONNX_OCR_MODEL_SOURCES.rec.urls[0]).toContain('ch_PP-OCRv4_rec_infer.onnx');
      expect(ONNX_OCR_MODEL_SOURCES.dict.urls.length).toBeGreaterThanOrEqual(2);
    });
  });

  describe('3. Native Vision & PWA precache configuration guards', () => {
    it('enables iOS 16+ automaticallyDetectsLanguage with multi-language priority list in AppDelegate.swift', () => {
      const swift = readFileSync(
        resolve(__dirname, '../ios/App/App/AppDelegate.swift'),
        'utf8',
      );
      expect(swift).toContain('request.automaticallyDetectsLanguage = true');
      expect(swift).toContain('"ja-JP"');
      expect(swift).toContain('"ko-KR"');
      expect(swift).toContain('"th-TH"');
    });

    it('keeps vendor-onnx and ort-wasm excluded from SW first-paint precache in vite.config.ts', () => {
      const viteCfg = readFileSync(resolve(__dirname, '../vite.config.ts'), 'utf8');
      expect(viteCfg).toContain("'**/vendor-onnx*'");
      expect(viteCfg).toContain("'**/ort-wasm*'");
      expect(viteCfg).toContain("return 'vendor-onnx'");
    });
  });
});
