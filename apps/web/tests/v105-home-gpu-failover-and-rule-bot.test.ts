import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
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

import { parseReceiptOcrResponsePayload, parseReceiptWithByokAi, saveByokAiSettings } from '../src/lib/byok-ai';
import {
  clearHomeGpuOcrConfigForTesting,
  saveHomeGpuOcrConfig,
  validateHomeGpuBaseUrl,
} from '../src/lib/home-gpu-ocr';
import {
  createStarterVault,
  putLocalReceipt,
  resetVaultCacheForTesting,
  saveVault,
} from '../src/lib/local-engine/vault-store';
import {
  autoSyncCommunityOcrRulesIfStale,
  clearOcrTemplateLearningForTesting,
} from '../src/lib/ocr-template-learning';

describe('v10.5 Home GPU C3 fast-failover, 24h auto sync & GitHub rule bot', () => {
  beforeEach(async () => {
    installGlobals();
    lsMap.clear();
    clearHomeGpuOcrConfigForTesting();
    clearOcrTemplateLearningForTesting();
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(), { silentSync: true, bumpRevision: false });
    await saveByokAiSettings(null);
    await putLocalReceipt({
      receiptKey: 'receipts/v105-test.jpg',
      blob: new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type: 'image/jpeg' }),
      contentType: 'image/jpeg',
      size: 4,
      createdAt: '2026-12-30T00:00:00.000Z',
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

  it('validates Home GPU URLs properly (https or LAN http)', () => {
    expect(validateHomeGpuBaseUrl('https://ocr.example.com/')).toBe('https://ocr.example.com');
    expect(validateHomeGpuBaseUrl('http://192.168.1.50:8787/')).toBe('http://192.168.1.50:8787');
    expect(() => validateHomeGpuBaseUrl('http://public.example.com:8787')).toThrow();
    expect(() => validateHomeGpuBaseUrl('https://user:pass@ocr.example.com')).toThrow();
  });

  it('routes to online Home GPU (no cloud BYOK key) and auto-distills rule', async () => {
    saveHomeGpuOcrConfig({
      enabled: true,
      baseUrl: 'https://home-gpu.example.com',
      apiToken: 'secret-token-123',
      model: 'qwen2.5vl:7b',
      healthTimeoutMs: 2000,
      allowVisionForNonSensitive: false,
    });

    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith('/health')) {
        return new Response(
          JSON.stringify({ ok: true, model: 'qwen2.5vl:7b', modelReady: true }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  merchantName: '南記粉麵',
                  occurredAt: '2026-12-30T12:15:00+08:00',
                  originalCurrency: 'HKD',
                  originalAmountCents: 6800,
                  confidence: 'high',
                  suggestedTemplateRule: {
                    name: '南記粉麵',
                    brandKeywords: ['南記粉麵', 'Nam Kee'],
                    totalLabels: ['結帳總額'],
                    ignoreLabels: ['找贖'],
                    categoryHint: '餐飲',
                  },
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const draft = await parseReceiptWithByokAi('receipts/v105-test.jpg', {
      preScanTextExtractor: async () => '南記粉麵\n春卷米線 $52.0\n凍檸茶 $16.0\n結帳總額 $68.0',
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(draft.ocrTier).toBe('home_gpu_text');
    expect(draft.amountCents).toBe(6800);
    expect(draft.matchedTemplateRuleName).toBe('南記粉麵');
  });

  it('fast-fails over cleanly to local OCR when home PC is shut down (no cloud key)', async () => {
    saveHomeGpuOcrConfig({
      enabled: true,
      baseUrl: 'https://home-gpu.example.com',
      apiToken: 'secret-token-123',
      model: 'qwen2.5vl:7b',
      healthTimeoutMs: 1000,
      allowVisionForNonSensitive: true,
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('Cloudflare Tunnel Offline', { status: 530 })),
    );

    const draft = await parseReceiptWithByokAi('receipts/v105-test.jpg', {
      preScanTextExtractor: async () => '未知茶餐廳\n午餐 $54.0\n合計: $54.0',
    });

    expect(draft.ocrEngine).toBe('local_ocr');
    expect(draft.amountCents).toBe(5400);
    expect(draft.warnings.some((w) => w.includes('屋企電腦目前離線'))).toBe(true);
  });

  it('keeps Privacy Shield blocking sensitive screenshots even when Home GPU is enabled', async () => {
    saveHomeGpuOcrConfig({
      enabled: true,
      baseUrl: 'https://home-gpu.example.com',
      apiToken: 'secret-token-123',
      model: 'qwen2.5vl:7b',
      healthTimeoutMs: 2000,
      allowVisionForNonSensitive: true,
    });
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const draft = await parseReceiptWithByokAi('receipts/v105-test.jpg', {
      preScanTextExtractor: async () => '八達通號碼 12345678(9)\n可用餘額 HK$186.20',
    });

    expect(fetchMock).toHaveBeenCalledTimes(0);
    expect(draft.ocrEngine).toBe('local_ocr');
    expect(draft.warnings.some((w) => w.includes('自動私隱防護'))).toBe(true);
  });

  it('auto-syncs community rule pack at most once per 24h window', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          schemaVersion: 1,
          packVersion: '2026.12.30-v2',
          updatedAt: '2026-12-30T10:00:00.000Z',
          maintainer: 'TerryChow0515/ledgerflow',
          rules: [
            {
              id: 'comm-sync-test',
              name: '同步測試小店',
              brandKeywords: ['同步測試小店'],
              totalLabels: ['合計'],
              ignoreLabels: [],
              source: 'community',
              hitCount: 0,
              confirmCount: 0,
              updatedAt: '2026-12-30T10:00:00.000Z',
            },
          ],
        } satisfies CommunityOcrRulePackDto),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const first = await autoSyncCommunityOcrRulesIfStale(24);
    expect(first.skipped).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const second = await autoSyncCommunityOcrRulesIfStale(24);
    expect(second.skipped).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('GitHub rule bot merger script accepts clean rules and rejects PII', () => {
    const scriptPath = resolve(__dirname, '../../../scripts/merge-community-ocr-rules.mjs');
    const packPath = resolve(__dirname, '../public/community-ocr-rules.json');
    const os = require('node:os') as typeof import('node:os');
    const fs = require('node:fs') as typeof import('node:fs');
    const path = require('node:path') as typeof import('node:path');

    const tmpBody = path.join(os.tmpdir(), `lf-ocr-issue-${Date.now()}.md`);
    const sampleIssue = [
      '### 投稿',
      '```json',
      JSON.stringify({
        rules: [
          {
            name: '天仁茗茶',
            brandKeywords: ['天仁茗茶', 'TenRen'],
            totalLabels: ['合計', 'TOTAL'],
            ignoreLabels: ['找贖'],
            categoryHint: '餐飲',
          },
          {
            name: '洩漏店 012-875-1-012345-6',
            brandKeywords: ['secret@example.com'],
            totalLabels: ['合計'],
            ignoreLabels: [],
          },
        ],
      }),
      '```',
    ].join('\n');
    fs.writeFileSync(tmpBody, sampleIssue, 'utf8');

    try {
      const stdout = execFileSync(
        process.execPath,
        [scriptPath, '--issue-body-file', tmpBody, '--pack', packPath],
        { encoding: 'utf8' },
      );
      const summary = JSON.parse(stdout.trim()) as {
        added: number;
        rejected: number;
        violations: string[];
      };
      expect(summary.added).toBe(1);
      expect(summary.rejected).toBe(1);
      expect(summary.violations.length).toBeGreaterThan(0);
    } finally {
      fs.rmSync(tmpBody, { force: true });
    }

    // 確保 Docker 安裝包關鍵檔案存在
    const compose = readFileSync(
      resolve(__dirname, '../../../services/home-gpu-ocr/docker-compose.yml'),
      'utf8',
    );
    expect(compose).toContain('OLLAMA_KEEP_ALIVE');
    expect(compose).toContain('ocr-gateway');
  });

  it('normalizes real qwen2.5vl:7b signed negative AlipayHK batch amounts without dropping rows or misclassifying P2P as 餐飲', () => {
    const categories = [
      { id: 'cat-food', name: '餐飲' },
      { id: 'cat-transport', name: '交通' },
      { id: 'cat-health', name: '醫療保健' },
      { id: 'cat-sub', name: '固定訂閱' },
      { id: 'cat-uncat', name: '待分類' },
    ];
    const realQwenOutput = {
      accountHint: 'AlipayHK',
      batchItems: [
        { merchantName: '來自瓜瓜瓜的收款', occurredAt: '2026-11-30T10:38:00+08:00', amountCents: 450000, txKind: 'income', categoryHint: '' },
        { merchantName: '給瓜瓜瓜的過數', occurredAt: '2026-11-28T19:09:00+08:00', amountCents: -10000, txKind: 'expense', categoryHint: '' },
        { merchantName: '給CHOW K*** C***的過數', occurredAt: '2026-11-26T00:23:00+08:00', amountCents: -90598, txKind: 'expense', categoryHint: '' },
        { merchantName: '給CHOW K*** C***的過數', occurredAt: '2026-11-26T00:23:00+08:00', amountCents: -90882, txKind: 'expense', categoryHint: '' },
        { merchantName: '專營巴士', occurredAt: '2026-11-25T21:46:00+08:00', amountCents: -600, txKind: 'expense', categoryHint: '' },
        { merchantName: '來自瓜瓜瓜的收款', occurredAt: '2026-11-25T18:55:00+08:00', amountCents: 25000, txKind: 'income', categoryHint: '' },
        { merchantName: 'Apple Services', occurredAt: '2026-11-25T16:44:00+08:00', amountCents: -2300, txKind: 'expense', categoryHint: '' },
        { merchantName: 'EAST ISLAND ANIMAL HOS', occurredAt: '2026-11-24T22:20:00+08:00', amountCents: -12600, txKind: 'expense', categoryHint: '' },
        { merchantName: 'Apple Services', occurredAt: '2026-11-23T22:35:00+08:00', amountCents: -3300, txKind: 'expense', categoryHint: '' },
      ],
    };

    const draft = parseReceiptOcrResponsePayload(
      realQwenOutput,
      'receipts/alipay-qwen.png',
      categories,
      '2026-12-30T16:40:00.000Z',
    );
    const items = draft.batchItems ?? [];
    expect(items).toHaveLength(9);
    expect(items[0]?.txKind).toBe('income');
    expect(items[1]?.amountCents).toBe(10000);
    expect(items[1]?.suggestedExpenseAccountName).toBe('待分類');
    expect(items[2]?.txKind).toBe('transfer');
    expect(items[2]?.amountCents).toBe(90598);
    expect(items[4]?.suggestedExpenseAccountName).toBe('交通');
    expect(items[6]?.suggestedExpenseAccountName).toBe('固定訂閱');
    expect(items[7]?.suggestedExpenseAccountName).toBe('醫療保健');
    expect(items[7]?.amountCents).toBe(12600);
  });
});
