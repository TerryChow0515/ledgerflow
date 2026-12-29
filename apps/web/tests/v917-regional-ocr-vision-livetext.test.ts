import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  isDarkModeRgbaPixels,
  normalizeOcrCanvasRgbaInPlace,
} from '../src/lib/local-ocr';
import { recognizeImageTextWithNativeVision } from '../src/lib/native';

describe('v9.17 分區深色卡片反色前處理 + iOS 原生 Apple Vision 插件 + 原況文字貼上快徑', () => {
  describe('1. 分區自適應反色前處理（normalizeOcrCanvasRgbaInPlace）', () => {
    it('混合色中銀風格截圖（上紅卡白字、下白底黑字）：整張平均亮度 > 115 但只自動反轉上方深色卡帶', () => {
      const w = 100;
      const h = 200;
      const rgba = new Uint8ClampedArray(w * h * 4);

      for (let y = 0; y < h; y += 1) {
        for (let x = 0; x < w; x += 1) {
          const i = (y * w + x) * 4;
          if (y < 100) {
            // 上半部中銀酒紅色背景 (luma ~61)
            rgba[i] = 130;
            rgba[i + 1] = 28;
            rgba[i + 2] = 45;
            rgba[i + 3] = 255;
            // y=20, x=10..40 模擬白色字
            if (y === 20 && x >= 10 && x <= 40) {
              rgba[i] = 250;
              rgba[i + 1] = 250;
              rgba[i + 2] = 250;
            }
          } else {
            // 下半部白色頁身 (luma ~250)
            rgba[i] = 250;
            rgba[i + 1] = 250;
            rgba[i + 2] = 250;
            rgba[i + 3] = 255;
            // y=150, x=10..40 模擬黑色字
            if (y === 150 && x >= 10 && x <= 40) {
              rgba[i] = 30;
              rgba[i + 1] = 30;
              rgba[i + 2] = 30;
            }
          }
        }
      }

      // 舊版整張圖平均亮度會誤判為淺色圖！
      expect(isDarkModeRgbaPixels(rgba)).toBe(false);

      const res = normalizeOcrCanvasRgbaInPlace(rgba, w, h);
      expect(res.invertedBandCount).toBeGreaterThan(0);
      expect(res.invertedBandCount).toBeLessThan(res.totalBandCount);

      const idx = (x: number, y: number) => (y * w + x) * 4;
      // 上半部深色背景已反轉為白底 (>= 200)
      expect(rgba[idx(5, 5)]!).toBeGreaterThanOrEqual(200);
      // 上半部白色文字已反轉為黑字 (<= 40)
      expect(rgba[idx(20, 20)]!).toBeLessThanOrEqual(40);
      // 下半部白底維持白底 (>= 220)
      expect(rgba[idx(5, 120)]!).toBeGreaterThanOrEqual(220);
      // 下半部黑字維持黑字 (<= 40)
      expect(rgba[idx(20, 150)]!).toBeLessThanOrEqual(40);
    });

    it('全白淺色截圖唔會錯誤反轉任何區域', () => {
      const w = 60;
      const h = 80;
      const rgba = new Uint8ClampedArray(w * h * 4).fill(250);
      for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255;
      const res = normalizeOcrCanvasRgbaInPlace(rgba, w, h);
      expect(res.invertedBandCount).toBe(0);
      expect(rgba[0]!).toBeGreaterThanOrEqual(240);
    });
  });

  describe('2. iOS 原生 Apple Vision 插件（VNRecognizeTextRequest）', () => {
    it('AppDelegate.swift 註冊 VisionOcrPlugin 與 LedgerFlowViewController', () => {
      const swift = readFileSync(
        resolve(__dirname, '../ios/App/App/AppDelegate.swift'),
        'utf8',
      );
      expect(swift).toContain('import Vision');
      expect(swift).toContain('import ImageIO');
      expect(swift).toContain('@objc(VisionOcrPlugin)');
      expect(swift).toContain('CAPBridgedPlugin');
      expect(swift).toContain('jsName = "VisionOcr"');
      expect(swift).toContain('recognizeText');
      expect(swift).toContain('VNRecognizeTextRequest');
      expect(swift).toContain('recognitionLevel = .accurate');
      expect(swift).toContain('zh-Hant');
      expect(swift).toContain('LedgerFlowViewController: CAPBridgeViewController');
      expect(swift).toContain('capacitorDidLoad()');
      expect(swift).toContain('registerPluginInstance(VisionOcrPlugin())');
    });

    it('Main.storyboard 使用 LedgerFlowViewController', () => {
      const sb = readFileSync(
        resolve(__dirname, '../ios/App/App/Base.lproj/Main.storyboard'),
        'utf8',
      );
      expect(sb).toContain('customClass="LedgerFlowViewController"');
      expect(sb).toContain('customModule="App"');
    });

    it('非 iOS 環境呼叫 recognizeImageTextWithNativeVision 安全回傳 null 唔報錯', async () => {
      const res = await recognizeImageTextWithNativeVision(
        new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }),
      );
      expect(res).toBeNull();
    });

    it('local-ocr.ts 優先呼叫 recognizeImageTextWithNativeVision', () => {
      const src = readFileSync(resolve(__dirname, '../src/lib/local-ocr.ts'), 'utf8');
      expect(src).toContain('recognizeImageTextWithNativeVision');
    });
  });

  describe('3. 截圖開戶頁「貼上文字」快徑（配合 iPhone 原況文字）', () => {
    it('ScreenshotAccountSetupPanel 支援貼上原況文字、即時去敏並自動清除原始貼上欄', () => {
      const src = readFileSync(
        resolve(__dirname, '../src/components/ScreenshotAccountSetupPanel.tsx'),
        'utf8',
      );
      expect(src).toContain('貼上文字');
      expect(src).toContain('原況文字');
      expect(src).toContain('parseAccountBalancesFromOcrText');
      expect(src).toContain('setShowRedacted(true)');
      expect(src).toContain("setPastedTextInput('')");
      expect(src).toContain('usePrivacyMode');
      expect(src).toContain('displayHkd(');
      expect(src).toContain('maskAmountsInText');
      expect(src).not.toContain('formatHkd(');
    });
  });
});
