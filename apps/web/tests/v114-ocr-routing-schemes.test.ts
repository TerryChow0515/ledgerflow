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

import {
  parseReceiptWithByokAi,
  saveByokAiSettings,
} from '../src/lib/byok-ai';
import {
  clearHomeGpuOcrConfigForTesting,
  saveHomeGpuOcrConfig,
} from '../src/lib/home-gpu-ocr';
import * as localOcr from '../src/lib/local-ocr';
import { putLocalReceipt } from '../src/lib/local-engine/vault-store';
import {
  clearOcrTemplateLearningForTesting,
  describeOcrRoutingPlan,
  getOcrRoutingMode,
  OCR_ROUTING_SCHEMES,
  setOcrRoutingMode,
  type OcrRoutingMode,
} from '../src/lib/ocr-template-learning';

function makeReceiptBlob(): Blob {
  return new Blob([new Uint8Array(256).fill(1)], { type: 'image/jpeg' });
}

async function seedReceipt(receiptKey: string): Promise<void> {
  const blob = makeReceiptBlob();
  await putLocalReceipt({
    receiptKey,
    blob,
    contentType: 'image/jpeg',
    size: blob.size,
    createdAt: '2026-12-31T03:30:00.000Z',
  });
}

function makeOpenAiJsonResponse(obj: Record<string, unknown>): Response {
  return new Response(
    JSON.stringify({
      choices: [{ message: { content: JSON.stringify(obj) } }],
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

describe('v11.4 Unified 5 selectable OCR routing schemes', () => {
  beforeEach(async () => {
    lsMap.clear();
    clearOcrTemplateLearningForTesting();
    clearHomeGpuOcrConfigForTesting();
    await saveByokAiSettings(null);
    vi.restoreAllMocks();
  });

  it('persists all 5 routing modes cleanly and exposes scheme metadata', () => {
    const modes: OcrRoutingMode[] = [
      'smart_cascade',
      'home_gpu_first',
      'ai_text_first',
      'cloud_vision_first',
      'local_only',
    ];
    expect(OCR_ROUTING_SCHEMES.map((s) => s.value)).toEqual(modes);
    for (const m of modes) {
      setOcrRoutingMode(m);
      expect(getOcrRoutingMode()).toBe(m);
    }
  });

  it('describes live routing pipeline steps and readiness hints for every scheme', () => {
    const gpuMissing = describeOcrRoutingPlan('home_gpu_first', {
      hasHomeGpu: false,
      hasByokKey: false,
    });
    expect(gpuMissing.ready).toBe(false);
    expect(gpuMissing.missingHint).toContain('屋企 GPU');

    const gpuReady = describeOcrRoutingPlan('home_gpu_first', {
      hasHomeGpu: true,
      hasByokKey: true,
      trustHomeGpuForSensitive: true,
    });
    expect(gpuReady.ready).toBe(true);
    expect(gpuReady.steps[0]).toContain('屋企 GPU');

    const keyMissing = describeOcrRoutingPlan('cloud_vision_first', {
      hasHomeGpu: false,
      hasByokKey: false,
    });
    expect(keyMissing.ready).toBe(false);
    expect(keyMissing.missingHint).toContain('AI Key');

    const localPlan = describeOcrRoutingPlan('local_only', {
      hasHomeGpu: true,
      hasByokKey: true,
      isIosNative: true,
    });
    expect(localPlan.ready).toBe(true);
    expect(localPlan.steps[0]).toContain('Apple Vision');
  });

  it('local_only makes zero network calls even when both Home GPU and BYOK AI are configured', async () => {
    const blob = new Blob([new Uint8Array(256).fill(1)], { type: 'image/jpeg' });
    await putLocalReceipt({
      receiptKey: 'receipts/v114-local.jpg',
      blob,
      contentType: 'image/jpeg',
      size: blob.size,
      createdAt: '2026-12-31T03:30:00.000Z',
    });
    saveHomeGpuOcrConfig({
      enabled: true,
      baseUrl: 'https://home-gpu.example.com',
      apiToken: 'tok-test',
      model: 'qwen2.5vl:7b',
      healthTimeoutMs: 2000,
      allowVisionForNonSensitive: true,
      preferHomeGpuFirst: true,
      trustHomeGpuForSensitive: true,
    });
    await saveByokAiSettings({
      provider: 'custom',
      apiKey: 'sk-test-1234',
      model: 'gpt-4o-mini',
      baseUrl: 'https://ai.example.com/v1/chat/completions',
    });

    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const localSpy = vi
      .spyOn(localOcr, 'parseReceiptWithLocalOcr')
      .mockImplementation(async (receiptKey) =>
        localOcr.parseHkReceiptOrScreenshotOcrText('Cafe Test\nTOTAL HK$68.00', {
          receiptKey,
          categories: [{ id: 'cat-food', name: '餐飲' }],
        }),
      );
    setOcrRoutingMode('local_only');

    const draft = await parseReceiptWithByokAi('receipts/v114-local.jpg', {
      preScanTextExtractor: async () => 'Cafe Test\nTOTAL HK$68.00',
    });
    expect(draft.ocrEngine).toBe('local_ocr');
    expect(draft.amountCents).toBe(6800);
    expect(localSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('ai_text_first is NOT hijacked by Home GPU preferHomeGpuFirst and sends redacted text only', async () => {
    await seedReceipt('receipts/v114-aitext.jpg');
    saveHomeGpuOcrConfig({
      enabled: true,
      baseUrl: 'https://home-gpu.example.com',
      apiToken: 'tok-test',
      model: 'qwen2.5vl:7b',
      healthTimeoutMs: 2000,
      allowVisionForNonSensitive: true,
      preferHomeGpuFirst: true,
      trustHomeGpuForSensitive: true,
    });
    await saveByokAiSettings({
      provider: 'custom',
      apiKey: 'sk-test-1234',
      model: 'gpt-4o-mini',
      baseUrl: 'https://ai.example.com/v1/chat/completions',
    });

    let capturedBody = '';
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('ai.example.com')) {
        capturedBody = String(init?.body ?? '');
        return makeOpenAiJsonResponse({
          merchantName: 'TamJai SamGor',
          originalCurrency: 'HKD',
          originalAmount: 54,
          originalAmountCents: 5400,
          confidence: 'high',
        });
      }
      throw new Error(`Unexpected call to ${url}`);
    });

    const draft = await parseReceiptWithByokAi('receipts/v114-aitext.jpg', {
      routingMode: 'ai_text_first',
      preScanTextExtractor: async () => 'TamJai SamGor\nTOTAL HK$54.00',
    });

    expect(draft.ocrTier).toBe('ai_redacted_text');
    expect(draft.amountCents).toBe(5400);
    expect(capturedBody).not.toContain('image_url');
    expect(fetchSpy.mock.calls.some(([u]) => String(u).includes('home-gpu.example.com'))).toBe(false);
  });

  it('cloud_vision_first sends image directly to Cloud AI for non-sensitive receipts and blocks sensitive screenshots', async () => {
    await seedReceipt('receipts/v114-vision.jpg');
    saveHomeGpuOcrConfig({
      enabled: true,
      baseUrl: 'https://home-gpu.example.com',
      apiToken: 'tok-test',
      model: 'qwen2.5vl:7b',
      healthTimeoutMs: 2000,
      allowVisionForNonSensitive: true,
      preferHomeGpuFirst: true,
      trustHomeGpuForSensitive: false,
    });
    await saveByokAiSettings({
      provider: 'custom',
      apiKey: 'sk-test-1234',
      model: 'gpt-4o-mini',
      baseUrl: 'https://ai.example.com/v1/chat/completions',
    });

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('ai.example.com')) {
        const body = String(init?.body ?? '');
        expect(body).toContain('image_url');
        return makeOpenAiJsonResponse({
          merchantName: 'Universal Studios Japan',
          originalCurrency: 'JPY',
          originalAmount: 9400,
          originalAmountCents: 940000,
          receiptType: 'travel',
          confidence: 'high',
        });
      }
      throw new Error(`Unexpected call to ${url}`);
    });

    const draft = await parseReceiptWithByokAi('receipts/v114-vision.jpg', {
      routingMode: 'cloud_vision_first',
      preScanTextExtractor: async () => 'UNIVERSAL STUDIOS JAPAN\nPrice ¥9,400',
    });
    expect(draft.ocrTier).toBe('ai_vision');
    expect(draft.originalCurrency).toBe('JPY');
    expect(draft.originalAmountCents).toBe(940_000);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Sensitive Octopus screenshot MUST still be blocked from 3rd-party Cloud Vision!
    fetchSpy.mockClear();
    await expect(
      parseReceiptWithByokAi('receipts/v114-vision.jpg', {
        forceCloudVision: true,
        preScanTextExtractor: async () => '壽司郎\n八達通 號碼:169948357\n合計 HK$331.00',
      }),
    ).rejects.toThrow('自動私隱防護');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('home_gpu_first falls back gracefully to local OCR with warning when Home GPU is offline', async () => {
    await seedReceipt('receipts/v114-gpu-off.jpg');
    saveHomeGpuOcrConfig({
      enabled: true,
      baseUrl: 'https://home-gpu.example.com',
      apiToken: 'tok-test',
      model: 'qwen2.5vl:7b',
      healthTimeoutMs: 1000,
      allowVisionForNonSensitive: true,
      preferHomeGpuFirst: false,
      trustHomeGpuForSensitive: true,
    });

    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'));

    const draft = await parseReceiptWithByokAi('receipts/v114-gpu-off.jpg', {
      routingMode: 'home_gpu_first',
      preScanTextExtractor: async () => '麥當勞\nTOTAL HK$48.00',
    });
    expect(draft.ocrEngine).toBe('local_ocr');
    expect(draft.amountCents).toBe(4800);
    expect(draft.warnings.some((w) => w.includes('離線'))).toBe(true);
  });
});
