import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CommunityOcrRulePackDto, OcrTemplateRuleDto } from '@ledgerflow/shared';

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
    location: { origin: 'https://terrychow0515.github.io', pathname: '/ledgerflow/', search: '' },
  });
  vi.stubGlobal('navigator', { onLine: true });
}
installGlobals();

// @ts-expect-error ESM JS helper from Cloudflare Worker package
import { sanitizeCommunityRuleInput } from '../../../services/home-gpu-ocr/cf-relay-worker/src/rules-hub.js';
import {
  approvePendingRuleAsAdmin,
  clearOcrTemplateLearningForTesting,
  DEFAULT_COMMUNITY_RULES_HUB_URL,
  fetchAndMergeCommunityOcrRules,
  fetchPendingRulesForAdmin,
  listOcrTemplateRules,
  rejectRuleAsAdmin,
  submitRulesToCommunityHub,
} from '../src/lib/ocr-template-learning';

const CLEAN_RULE: OcrTemplateRuleDto = {
  id: 'user-test-shop',
  name: '元朗冰室',
  brandKeywords: ['元朗冰室'],
  totalLabels: ['實付'],
  ignoreLabels: ['找贖'],
  headerSkipKeywords: [],
  canonicalMerchant: '元朗冰室',
  categoryHint: '餐飲',
  accountHint: null,
  decimalMode: '1-2',
  isMultiRowList: false,
  source: 'user_corrected',
  hitCount: 0,
  confirmCount: 1,
  updatedAt: '2026-12-31T02:55:00.000Z',
};

describe('v11.2 24/7 $0 Cloudflare Worker Community Rule Hub', () => {
  beforeEach(() => {
    installGlobals();
    lsMap.clear();
    clearOcrTemplateLearningForTesting();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    installGlobals();
  });

  it('Worker PII firewall accepts clean HK receipt rules and blocks email/phone/HKID/account/card/masked tokens', () => {
    const ok = sanitizeCommunityRuleInput({
      name: '元朗冰室',
      brandKeywords: ['元朗冰室', 'Yuen Long Cafe'],
      totalLabels: ['合計', '實付'],
      ignoreLabels: ['餘額', '找零'],
      categoryHint: '餐飲',
    });
    expect(ok.rule).not.toBeNull();
    expect(ok.rule?.source).toBe('community');
    expect(ok.rule?.id.startsWith('comm-')).toBe(true);

    expect(
      sanitizeCommunityRuleInput({ name: '洩漏店 user@test.com', brandKeywords: ['洩漏店'] }).rule,
    ).toBeNull();
    expect(
      sanitizeCommunityRuleInput({ name: '電話店 2345-6789', brandKeywords: ['電話店'] }).rule,
    ).toBeNull();
    expect(
      sanitizeCommunityRuleInput({ name: '身份證店', brandKeywords: ['A123456(7)'] }).rule,
    ).toBeNull();
    expect(
      sanitizeCommunityRuleInput({ name: '戶口店', brandKeywords: ['01287510123456'] }).rule,
    ).toBeNull();
    expect(
      sanitizeCommunityRuleInput({ name: '遮蔽店', brandKeywords: ['[ACCT]'] }).rule,
    ).toBeNull();
    expect(
      sanitizeCommunityRuleInput({ name: '星號店', brandKeywords: ['****1234'] }).rule,
    ).toBeNull();
  });

  it('client submitRulesToCommunityHub posts clean rules to /v1/rules/submit without GitHub account', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({ accepted: 1, merged: 0, skippedApproved: 0, rejected: 0, violations: [] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const res = await submitRulesToCommunityHub([CLEAN_RULE]);
    expect(res.accepted).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      `${DEFAULT_COMMUNITY_RULES_HUB_URL}/v1/rules/submit`,
    );
  });

  it('fetchAndMergeCommunityOcrRules merges approved live Worker rules on top of GitHub pack and stays resilient when Worker is 503', async () => {
    const basePack: CommunityOcrRulePackDto = {
      schemaVersion: 1,
      packVersion: '2026.12.31-base',
      updatedAt: '2026-12-31T00:00:00.000Z',
      maintainer: 'TerryChow0515/ledgerflow',
      rules: [],
    };
    const liveHubPack: CommunityOcrRulePackDto = {
      schemaVersion: 1,
      packVersion: 'hub-2026.12.31-1',
      updatedAt: '2026-12-31T02:55:00.000Z',
      maintainer: 'TerryChow0515/ledgerflow',
      rules: [{ ...CLEAN_RULE, id: 'comm-yl-cafe', source: 'community' }],
    };

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (String(url).includes('/v1/rules/pack')) {
          return new Response(JSON.stringify(liveHubPack), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify(basePack), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }),
    );

    const merged = await fetchAndMergeCommunityOcrRules();
    expect(merged.added).toBe(1);
    expect(listOcrTemplateRules().some((r) => r.name === '元朗冰室')).toBe(true);

    // Worker 暫時 503 時基礎同步仍成功
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (String(url).includes('/v1/rules/pack')) {
          return new Response('Unavailable', { status: 503 });
        }
        return new Response(JSON.stringify(basePack), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }),
    );
    const resilient = await fetchAndMergeCommunityOcrRules();
    expect(resilient.packVersion).toBe('2026.12.31-base');
  });

  it('admin helpers send Bearer Authorization header and handle pending/approve/reject cleanly', async () => {
    const authHeaders: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        const h = init?.headers as Record<string, string> | undefined;
        authHeaders.push(h?.Authorization ?? '');
        if (String(url).endsWith('/v1/rules/pending')) {
          return new Response(
            JSON.stringify({
              pending: [
                {
                  id: 'comm-yl-cafe',
                  name: '元朗冰室',
                  rule: { ...CLEAN_RULE, id: 'comm-yl-cafe', source: 'community' },
                  submitCount: 2,
                  createdAt: '2026-12-31T02:55:00.000Z',
                  lastSubmittedAt: '2026-12-31T02:56:00.000Z',
                },
              ],
              approved: [],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (String(url).endsWith('/v1/rules/approve')) {
          return new Response(
            JSON.stringify({ rule: { ...CLEAN_RULE, id: 'comm-yl-cafe', source: 'community' } }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }),
    );

    const queue = await fetchPendingRulesForAdmin('adm-secret');
    expect(queue.pending.length).toBe(1);
    const approved = await approvePendingRuleAsAdmin('comm-yl-cafe', 'adm-secret');
    expect(approved.id).toBe('comm-yl-cafe');
    await rejectRuleAsAdmin('comm-yl-cafe', 'adm-secret', { fromApproved: true });
    expect(authHeaders).toEqual([
      'Bearer adm-secret',
      'Bearer adm-secret',
      'Bearer adm-secret',
    ]);
  });

  it('wrangler.jsonc allows SideStore native iOS origin (capacitor://localhost)', () => {
    const cfg = readFileSync(
      resolve(__dirname, '../../../services/home-gpu-ocr/cf-relay-worker/wrangler.jsonc'),
      'utf8',
    );
    expect(cfg).toContain('capacitor://localhost');
  });
});
