import 'fake-indexeddb/auto';
import { execFileSync } from 'node:child_process';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CommunityOcrRulePackDto } from '@ledgerflow/shared';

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
import {
  clearOcrTemplateLearningForTesting,
  fetchAndMergeCommunityOcrRules,
  getGlobalOcrHints,
} from '../src/lib/ocr-template-learning';

const SAMPLE_CATEGORIES = [
  { id: 'cat-food', name: '餐飲' },
  { id: 'cat-shop', name: '日常雜費' },
  { id: 'cat-trans', name: '交通' },
  { id: 'cat-uncat', name: '待分類' },
];

const OCTOPUS_SUSHIRO_TEXT = [
  'スシロー',
  'Sushiro Jordan JD Mall',
  '壽司郎 佐敦薈店',
  '2026/3/2 21:57:49',
  '大人:2人/小孩:0人/合計:2人',
  '小計 HK$301',
  '合計 HK$331',
  '八達通 號碼:169948357',
  '餘額:$802.10',
].join('\n');

const HIGH_CONF_POS_TEXT = [
  '壽司郎(Quarry Bay)',
  '2026-12-29 20:19:41',
  '4 x $12 【紅】 $48.0',
  '1 x $30 澪有氣清酒 $30.0',
  '購買件數 5件',
  '小計 $78.0',
  '合計: $78.0',
  'Master $78.0',
  'TID :10020893',
].join('\n');

describe('v10.9 Home GPU Vision First, Trusted Home PC & Hot-Reload Global OCR Rules', () => {
  beforeEach(async () => {
    installGlobals();
    lsMap.clear();
    clearHomeGpuOcrConfigForTesting();
    clearOcrTemplateLearningForTesting();
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(), { silentSync: true, bumpRevision: false });
    await saveByokAiSettings(null);
    await putLocalReceipt({
      receiptKey: 'receipts/v109-test.jpg',
      blob: new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type: 'image/jpeg' }),
      contentType: 'image/jpeg',
      size: 4,
      createdAt: '2026-12-31T01:46:00.000Z',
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

  it('skips local Tesseract completely and sends Octopus receipt directly to Home GPU Vision when preferHomeGpuFirst + trustHomeGpuForSensitive are enabled', async () => {
    saveHomeGpuOcrConfig({
      enabled: true,
      baseUrl: 'https://home-gpu.example.workers.dev',
      apiToken: 'gpu-token-123',
      model: 'qwen2.5vl:7b',
      healthTimeoutMs: 2000,
      allowVisionForNonSensitive: true,
      preferHomeGpuFirst: true,
      trustHomeGpuForSensitive: true,
    });

    const preScanSpy = vi.fn(async () => OCTOPUS_SUSHIRO_TEXT);
    let sawImageUrl = false;
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/health')) {
        return new Response(JSON.stringify({ ok: true, model: 'qwen2.5vl:7b', modelReady: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (typeof init?.body === 'string' && init.body.includes('image_url')) {
        sawImageUrl = true;
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  merchantName: '壽司郎 佐敦薈店',
                  occurredAt: '2026-03-02T21:57:49+08:00',
                  originalCurrency: 'HKD',
                  originalAmountCents: 33100,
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

    const draft = await parseReceiptWithByokAi('receipts/v109-test.jpg', {
      preScanTextExtractor: preScanSpy,
    });

    expect(preScanSpy).toHaveBeenCalledTimes(0);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sawImageUrl).toBe(true);
    expect(draft.ocrTier).toBe('home_gpu_vision');
    expect(draft.merchantName).toBe('壽司郎');
    expect(draft.note).toContain('佐敦薈店');
    expect(draft.amountCents).toBe(33100);
  });

  it('never leaks sensitive Octopus receipt to third-party Cloud BYOK AI when trusted Home PC is offline', async () => {
    saveHomeGpuOcrConfig({
      enabled: true,
      baseUrl: 'https://home-gpu.example.workers.dev',
      apiToken: 'gpu-token-123',
      model: 'qwen2.5vl:7b',
      healthTimeoutMs: 1000,
      allowVisionForNonSensitive: true,
      preferHomeGpuFirst: true,
      trustHomeGpuForSensitive: true,
    });
    await saveByokAiSettings({
      provider: 'openrouter',
      apiKey: 'sk-or-cloud-test',
      model: 'google/gemini-2.5-flash-lite',
      baseUrl: 'https://openrouter.ai/api/v1/chat/completions',
    });

    const calledUrls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        calledUrls.push(String(url));
        return new Response('Offline', { status: 530 });
      }),
    );

    const draft = await parseReceiptWithByokAi('receipts/v109-test.jpg', {
      preScanTextExtractor: async () => OCTOPUS_SUSHIRO_TEXT,
    });

    expect(calledUrls.some((u) => u.includes('openrouter.ai'))).toBe(false);
    expect(calledUrls.every((u) => u.includes('home-gpu.example.workers.dev'))).toBe(true);
    expect(draft.ocrEngine).toBe('local_ocr');
    expect(draft.amountCents).toBe(33100);
    expect(draft.warnings.some((w) => w.includes('自動私隱防護'))).toBe(true);
  });

  it('supports preferHomeGpuFirst without trustHomeGpuForSensitive: upgrades non-sensitive receipts and blocks sensitive ones', async () => {
    saveHomeGpuOcrConfig({
      enabled: true,
      baseUrl: 'https://home-gpu.example.workers.dev',
      apiToken: 'gpu-token-123',
      model: 'qwen2.5vl:7b',
      healthTimeoutMs: 2000,
      allowVisionForNonSensitive: true,
      preferHomeGpuFirst: true,
      trustHomeGpuForSensitive: false,
    });

    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith('/health')) {
        return new Response(JSON.stringify({ ok: true, model: 'qwen2.5vl:7b', modelReady: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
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
                  originalAmountCents: 7800,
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

    // Non-sensitive high-confidence receipt still goes to Home GPU Vision
    const nonSensitive = await parseReceiptWithByokAi('receipts/v109-test.jpg', {
      preScanTextExtractor: async () => HIGH_CONF_POS_TEXT,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(nonSensitive.ocrTier).toBe('home_gpu_vision');

    // Sensitive Octopus receipt is STILL blocked when trustHomeGpuForSensitive is false
    fetchMock.mockClear();
    const sensitive = await parseReceiptWithByokAi('receipts/v109-test.jpg', {
      preScanTextExtractor: async () => OCTOPUS_SUSHIRO_TEXT,
    });
    expect(fetchMock).toHaveBeenCalledTimes(0);
    expect(sensitive.ocrEngine).toBe('local_ocr');
    expect(sensitive.warnings.some((w) => w.includes('自動私隱防護'))).toBe(true);
  });

  it('hot-reloads globalHints from community JSON, strips PII, and applies new rules without code changes', async () => {
    const pack: CommunityOcrRulePackDto = {
      schemaVersion: 1,
      packVersion: '2026.12.31-hot',
      updatedAt: '2026-12-31T01:46:00.000Z',
      maintainer: 'TerryChow0515/ledgerflow',
      rules: [],
      globalHints: {
        extraTotalLabels: ['折實實付', 'leak@example.com'],
        extraIgnoreLabels: ['會員積分餘額', '91234567'],
        extraHeadcountKeywords: ['同行人數'],
        extraPaymentTenders: ['八達通卡'],
        extraCategoryHints: [
          {
            categoryToken: '餐飲',
            keywords: ['壽司大王', '012-875-1-012345-6'],
            receiptType: 'restaurant',
          },
        ],
      },
    };

    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify(pack), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
      ),
    );

    await fetchAndMergeCommunityOcrRules('https://example.com/community-ocr-rules.json');
    const savedHints = getGlobalOcrHints();
    expect(savedHints.extraTotalLabels).toEqual(['折實實付']);
    expect(savedHints.extraIgnoreLabels).toEqual(['會員積分餘額']);
    expect(savedHints.extraHeadcountKeywords).toEqual(['同行人數']);
    expect(savedHints.extraCategoryHints?.[0]?.keywords).toEqual(['壽司大王']);

    // Brand-new receipt format never seen in hardcoded regexes
    const newShopReceipt = [
      '神秘測試店標',
      '壽司大王 旺角旗艦',
      '2026-12-31 19:00:00',
      '同行人數: $4',
      '壽司拼盤 HK$188.00',
      '會員積分餘額 HK$999.00',
      '折實實付 HK$188.00',
    ].join('\n');

    const draft = parseHkReceiptOrScreenshotOcrText(newShopReceipt, {
      receiptKey: 'receipts/v109-hot.jpg',
      categories: SAMPLE_CATEGORIES,
    });
    expect(draft.merchantName).toContain('壽司大王');
    expect(draft.suggestedExpenseAccountName).toBe('餐飲');
    expect(draft.receiptType).toBe('restaurant');
    expect(draft.amountCents).toBe(18800);
  });

  it('merge-community-ocr-rules.mjs preserves globalHints when merging new community rules', () => {
    const scriptPath = path.resolve(__dirname, '../../../scripts/merge-community-ocr-rules.mjs');
    const packPath = path.resolve(__dirname, '../public/community-ocr-rules.json');
    const existingPack = JSON.parse(readFileSync(packPath, 'utf8')) as CommunityOcrRulePackDto;
    expect(existingPack.globalHints).toBeDefined();
    expect(existingPack.globalHints?.extraTotalLabels?.length).toBeGreaterThan(0);

    const tmpIssue = path.join(os.tmpdir(), `lf-v109-issue-${Date.now()}.md`);
    writeFileSync(
      tmpIssue,
      [
        '```json',
        JSON.stringify({
          rules: [
            {
              name: '新茶記',
              brandKeywords: ['新茶記'],
              totalLabels: ['折實實付'],
              ignoreLabels: ['餘額'],
              categoryHint: '餐飲',
            },
          ],
        }),
        '```',
      ].join('\n'),
      'utf8',
    );
    try {
      const stdout = execFileSync(
        process.execPath,
        [scriptPath, '--issue-body-file', tmpIssue, '--pack', packPath],
        { encoding: 'utf8' },
      );
      const summary = JSON.parse(stdout) as { added?: number; ok?: boolean; pack?: CommunityOcrRulePackDto };
      expect(summary.added).toBe(1);
      const savedAfter = JSON.parse(readFileSync(packPath, 'utf8')) as CommunityOcrRulePackDto;
      expect(savedAfter.globalHints?.extraTotalLabels).toEqual(existingPack.globalHints?.extraTotalLabels);
    } finally {
      try {
        unlinkSync(tmpIssue);
      } catch {
        // ignore
      }
    }
  });
});
