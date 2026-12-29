import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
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
import {
  createStarterVault,
  putLocalReceipt,
  resetVaultCacheForTesting,
  saveVault,
} from '../src/lib/local-engine/vault-store';
import { parseHkReceiptOrScreenshotOcrText } from '../src/lib/local-ocr';
import {
  buildCommunityRuleSubmissionPreview,
  buildGitHubCommunityRuleIssueUrl,
  clearOcrTemplateLearningForTesting,
  fetchAndMergeCommunityOcrRules,
  learnOcrRuleFromUserCorrection,
  listOcrTemplateRules,
  sanitizeOcrTemplateRule,
  saveOcrTemplateRule,
  verifyRulePackHasZeroPii,
} from '../src/lib/ocr-template-learning';

const TEST_CATEGORIES = [
  { id: 'cat-food', name: '餐飲' },
  { id: 'cat-transport', name: '交通' },
  { id: 'cat-daily', name: '日常雜費' },
  { id: 'cat-fun', name: '娛樂購物' },
  { id: 'cat-health', name: '醫療保健' },
  { id: 'cat-uncat', name: '待分類' },
];

describe('v10.4 4-tier smart OCR cascade, AI rule distillation & community rule pack', () => {
  beforeEach(async () => {
    installGlobals();
    lsMap.clear();
    clearOcrTemplateLearningForTesting();
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(), { silentSync: true, bumpRevision: false });
    await saveByokAiSettings({
      provider: 'openrouter',
      apiKey: 'sk-mock-v104',
      model: 'google/gemini-3.5-flash-lite',
      baseUrl: 'https://openrouter.ai/api/v1/chat/completions',
    });
    await putLocalReceipt({
      receiptKey: 'receipts/v104-test.jpg',
      blob: new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type: 'image/jpeg' }),
      contentType: 'image/jpeg',
      size: 4,
      createdAt: '2026-12-30T00:00:00.000Z',
    });
  });

  afterEach(async () => {
    await saveByokAiSettings(null).catch(() => undefined);
    clearOcrTemplateLearningForTesting();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    installGlobals();
  });

  it('Tier 1 short-circuits high-confidence Sushiro receipt at 0 AI tokens', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const sushiroText = `スシロー
英皇道1060號柏惠苑購物商場UG樓B號舖
壽司郎(Quarry Bay)
2026-12-29 20:19:41
4 x $12 【紅】 $48.0
1 x $30 澪有氣清酒 $30.0
小計 $344.0
服務費 $34.4
合計: $378.0`;

    const draft = await parseReceiptWithByokAi('receipts/v104-test.jpg', {
      preScanTextExtractor: async () => sushiroText,
    });

    expect(fetchMock).toHaveBeenCalledTimes(0);
    expect(draft.ocrEngine).toBe('local_ocr');
    expect(draft.ocrTier).toBe('local_template');
    expect(draft.ocrScore ?? 0).toBeGreaterThanOrEqual(85);
    expect(draft.amountCents).toBe(37800);
    expect(draft.matchedTemplateRuleName).toContain('壽司郎');
  });

  it('Tier 2 sends redacted text only (no image), distills rule, then Tier 1 hits on second scan', async () => {
    const unknownReceipt = `藍鯨小館
項目A $100.0
項目B $55.5
特別結算額: $155.5`;

    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const bodyStr = String(init?.body ?? '');
      // 絕不傳送 base64 圖片
      expect(bodyStr).not.toContain('data:image');
      expect(bodyStr).not.toContain('image_url');
      expect(bodyStr).toContain('藍鯨小館');

      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  merchantName: '藍鯨小館',
                  occurredAt: '2026-12-29T19:00:00+08:00',
                  originalCurrency: 'HKD',
                  originalAmountCents: 15550,
                  suggestedExpenseAccountId: 'cat-food',
                  confidence: 'high',
                  suggestedTemplateRule: {
                    name: '藍鯨小館',
                    brandKeywords: ['藍鯨小館'],
                    totalLabels: ['特別結算額'],
                    ignoreLabels: ['找贖'],
                    headerSkipKeywords: ['電話'],
                    canonicalMerchant: '藍鯨小館',
                    categoryHint: '餐飲',
                    accountHint: null,
                    decimalMode: '1-2',
                    isMultiRowList: false,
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

    // 第一次掃描：無日期＋未識標籤 → 自動走 Tier 2 去敏純文字 AI 並蒸餾規則
    const first = await parseReceiptWithByokAi('receipts/v104-test.jpg', {
      preScanTextExtractor: async () => unknownReceipt,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(first.ocrEngine).toBe('byok_ai');
    expect(first.ocrTier).toBe('ai_redacted_text');
    expect(first.amountCents).toBe(15550);
    expect(first.suggestedTemplateRule?.name).toBe('藍鯨小館');

    // 第二次掃描同商戶（含日期）：命中已蒸餾規則，0 次 fetch！
    const secondText = `藍鯨小館
2026-12-30 12:30:00
午餐 $120.0
飲品 $35.5
特別結算額: $155.5`;
    const second = await parseReceiptWithByokAi('receipts/v104-test.jpg', {
      preScanTextExtractor: async () => secondText,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(second.ocrEngine).toBe('local_ocr');
    expect(second.ocrTier).toBe('local_template');
    expect(second.amountCents).toBe(15550);
    expect(second.matchedTemplateRuleName).toBe('藍鯨小館');
  });

  it('closed-loop user correction extracts winning total label and fixes next local scan', () => {
    const weirdReceipt = `星光麵檔
2026-12-29 13:00:00
叉燒麵 $48.0
加配飲品 $330.0
應付總額: $378.0`;

    const learned = learnOcrRuleFromUserCorrection({
      redactedOcrText: weirdReceipt,
      ocrDraft: {
        amountCents: 4800,
        merchantName: '星光麵檔',
        suggestedExpenseAccountName: '待分類',
        accountHint: null,
      },
      finalMerchantName: '星光麵檔',
      finalAmountCents: 37800,
      finalCategoryName: '餐飲',
    });

    expect(learned).not.toBeNull();
    expect(learned?.source).toBe('user_corrected');
    expect(learned?.totalLabels).toContain('應付總額');

    const rescan = parseHkReceiptOrScreenshotOcrText(weirdReceipt, {
      receiptKey: 'receipts/rescan.jpg',
      categories: TEST_CATEGORIES,
    });
    expect(rescan.amountCents).toBe(37800);
    expect(rescan.suggestedExpenseAccountName).toBe('餐飲');
    expect(rescan.ocrTier).toBe('local_template');
  });

  it('enforces strict PII firewall, merges community pack safely, and validates shipped JSON', async () => {
    // 1) PII 防火牆攔截與淨化
    const dirty = sanitizeOcrTemplateRule({
      name: '測試店 012-875-1-012345-6',
      brandKeywords: ['測試店', 'user@example.com', '1234567890'],
      totalLabels: ['合計', '4123 4567 8901 2345'],
      ignoreLabels: ['小計'],
    });
    expect(dirty).not.toBeNull();
    expect(dirty?.name).not.toContain('012-875');
    expect(dirty?.brandKeywords).toEqual(['測試店']);

    const badCheck = verifyRulePackHasZeroPii([
      {
        id: 'bad-1',
        name: '洩漏店',
        brandKeywords: ['test@secret.com'],
        totalLabels: ['合計'],
        ignoreLabels: [],
        source: 'community',
        hitCount: 0,
        confirmCount: 0,
        updatedAt: '2026-12-30T00:00:00.000Z',
      },
    ]);
    expect(badCheck.safe).toBe(false);

    // 2) 用戶自訂規則不被社群規則覆蓋
    saveOcrTemplateRule(
      {
        name: '本地茶餐廳',
        brandKeywords: ['本地茶餐廳'],
        totalLabels: ['埋單'],
        ignoreLabels: ['茶錢'],
        categoryHint: '餐飲',
      },
      'user_corrected',
    );

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            schemaVersion: 1,
            packVersion: '2026.12.30-v2',
            updatedAt: '2026-12-30T01:00:00.000Z',
            maintainer: 'TerryChow0515/ledgerflow',
            rules: [
              {
                id: 'comm-local-cha',
                name: '本地茶餐廳',
                brandKeywords: ['本地茶餐廳', '茶記'],
                totalLabels: ['TOTAL'],
                ignoreLabels: [],
                source: 'community',
                hitCount: 0,
                confirmCount: 0,
                updatedAt: '2026-12-30T01:00:00.000Z',
              },
              {
                id: 'comm-new-shop',
                name: '新加入小店',
                brandKeywords: ['新加入小店'],
                totalLabels: ['合計'],
                ignoreLabels: ['小計'],
                source: 'community',
                hitCount: 0,
                confirmCount: 0,
                updatedAt: '2026-12-30T01:00:00.000Z',
              },
            ],
          } satisfies CommunityOcrRulePackDto),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    );

    const mergeRes = await fetchAndMergeCommunityOcrRules();
    expect(mergeRes.packVersion).toBe('2026.12.30-v2');
    expect(mergeRes.added).toBe(1);
    const localCha = listOcrTemplateRules().find((r) => r.name === '本地茶餐廳');
    expect(localCha?.source).toBe('user_corrected');
    expect(localCha?.totalLabels).toContain('埋單');
    expect(localCha?.brandKeywords).toContain('茶記');

    // 3) GitHub 上傳 URL 與預覽零 PII
    const subPreview = buildCommunityRuleSubmissionPreview();
    expect(subPreview.safe).toBe(true);
    const issueUrl = buildGitHubCommunityRuleIssueUrl();
    expect(issueUrl.startsWith('https://github.com/TerryChow0515/ledgerflow/issues/new')).toBe(true);
    expect(decodeURIComponent(issueUrl)).toContain('本地茶餐廳');

    // 4) 驗證隨 App 發佈的 community-ocr-rules.json 零 PII 且合法
    const shippedRaw = readFileSync(
      resolve(__dirname, '../public/community-ocr-rules.json'),
      'utf8',
    );
    const shipped = JSON.parse(shippedRaw) as CommunityOcrRulePackDto;
    expect(shipped.schemaVersion).toBe(1);
    expect(shipped.rules.length).toBeGreaterThanOrEqual(10);
    expect(verifyRulePackHasZeroPii(shipped.rules).safe).toBe(true);
  });
});
