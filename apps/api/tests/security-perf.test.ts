import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  CATEGORY_FALLBACK_ICONS,
  parseHkdStringToCents,
  resolveCategoryIcon,
  toSafeCents,
} from '@ledgerflow/shared';
import { seedDatabase } from '../db/seed-data.js';
import { createApp } from '../src/app.js';
import { createPgliteDbClient, loadSchemaSql } from '../src/db/node-client.js';
import type { DbClient } from '../src/db/types.js';
import { clearJwksCache, type AppRuntimeConfig } from '../src/middleware/auth.js';
import { createMemoryReceiptStore } from '../src/services/storage.js';

const TEST_WEBHOOK_SECRET = 'sec-perf-webhook-secret-2026-hk';

function toBase64Url(input: Uint8Array | string): string {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

async function generateRsaTestKeyPair(kid = 'cf-test-kid-1') {
  const pair = await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify'],
  );
  const publicJwk = (await crypto.subtle.exportKey('jwk', pair.publicKey)) as JsonWebKey;
  return {
    privateKey: pair.privateKey,
    publicJwk: {
      ...publicJwk,
      kid,
      alg: 'RS256',
      use: 'sig',
    },
  };
}

async function signRs256Jwt(
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
  privateKey: CryptoKey,
): Promise<string> {
  const headerB64 = toBase64Url(JSON.stringify(header));
  const payloadB64 = toBase64Url(JSON.stringify(payload));
  const signingInput = `${headerB64}.${payloadB64}`;
  const sigBuffer = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    privateKey,
    new TextEncoder().encode(signingInput),
  );
  return `${signingInput}.${toBase64Url(new Uint8Array(sigBuffer))}`;
}

function buildUnsignedThreeSegmentJwt(
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
  sig = 'fake-sig-bytes',
): string {
  return `${toBase64Url(JSON.stringify(header))}.${toBase64Url(JSON.stringify(payload))}.${toBase64Url(sig)}`;
}

async function assertDoubleEntryAndAccountBalanceInvariants(db: DbClient) {
  // 1. 帳戶餘額必須嚴格等於所有分錄 delta_cents 加總
  const mismatchAccounts = await db.query<{
    id: string;
    name: string;
    balance_cents: string;
    sum_delta: string;
  }>(
    `SELECT a.id, a.name, a.balance_cents::text, COALESCE(SUM(jl.delta_cents), 0)::text AS sum_delta
     FROM accounts a
     LEFT JOIN journal_lines jl ON jl.account_id = a.id
     GROUP BY a.id, a.name, a.balance_cents
     HAVING a.balance_cents <> COALESCE(SUM(jl.delta_cents), 0)`,
  );
  expect(mismatchAccounts.rows).toEqual([]);

  // 2. 每筆未拆帳／已拆帳交易在經典借貸規則下（資產/負債/費用/收入）皆保持科目一致性：
  //    expense: sum(expense.delta) === -sum(payment signed) -> entry amountCents
  //    income: asset.delta === revenue.delta === amountCents
  //    transfer: sum(asset+liability delta) === 0
  const unbalancedTransfers = await db.query<{ id: string; net_delta: string }>(
    `SELECT je.id, COALESCE(SUM(jl.delta_cents), 0)::text AS net_delta
     FROM journal_entries je
     JOIN journal_lines jl ON jl.entry_id = je.id
     WHERE je.tx_kind = 'transfer'
     GROUP BY je.id
     HAVING COALESCE(SUM(jl.delta_cents), 0) <> 0`,
  );
  expect(unbalancedTransfers.rows).toEqual([]);

  const badExpenseEntries = await db.query<{
    id: string;
    amount_cents: string;
    exp_sum: string;
  }>(
    `SELECT je.id, je.amount_cents::text,
            COALESCE(SUM(CASE WHEN a.kind = 'expense' THEN jl.delta_cents ELSE 0 END), 0)::text AS exp_sum
     FROM journal_entries je
     JOIN journal_lines jl ON jl.entry_id = je.id
     JOIN accounts a ON a.id = jl.account_id
     WHERE je.tx_kind = 'expense'
     GROUP BY je.id, je.amount_cents
     HAVING COALESCE(SUM(CASE WHEN a.kind = 'expense' THEN jl.delta_cents ELSE 0 END), 0) <> je.amount_cents`,
  );
  expect(badExpenseEntries.rows).toEqual([]);
}

describe('智帳通 LedgerFlow v1.4 — 安全性加固、效能批量與邊界回歸驗收測試', () => {
  let db: DbClient;
  let accountsByName: Record<string, string>;
  let runtimeConfig: AppRuntimeConfig;
  let memoryReceiptStore: ReturnType<typeof createMemoryReceiptStore>;
  let app: ReturnType<typeof createApp>;

  beforeAll(async () => {
    db = await createPgliteDbClient();
    const schemaSql = await loadSchemaSql();
    await db.execRaw!(schemaSql);
    const seed = await seedDatabase(db);
    accountsByName = seed.accountsByName;

    runtimeConfig = {
      webhookSecret: TEST_WEBHOOK_SECRET,
      devBypassAuth: true,
      allowedEmails: [],
    };
    memoryReceiptStore = createMemoryReceiptStore();
    app = createApp({
      async resolveDb() {
        return { db };
      },
      resolveConfig() {
        return runtimeConfig;
      },
      resolveReceiptStore() {
        return memoryReceiptStore;
      },
    });
  });

  afterEach(() => {
    runtimeConfig = {
      webhookSecret: TEST_WEBHOOK_SECRET,
      devBypassAuth: true,
      allowedEmails: [],
    };
    clearJwksCache();
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await db.close?.();
  });

  async function apiJson<T = any>(
    path: string,
    init?: RequestInit,
  ): Promise<{ status: number; data: T; headers: Headers }> {
    const res = await app.request(path, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        ...(init?.headers ?? {}),
      },
    });
    const data = (await res.json()) as T;
    return { status: res.status, data, headers: res.headers };
  }

  // ---------------------------------------------------------------------------
  // 1. SEC-01: Cloudflare Access JWT Authentication Hardening
  // ---------------------------------------------------------------------------
  describe('SEC-01：Cloudflare Access Zero Trust 驗證與 Fail-Closed', () => {
    it('devBypassAuth=false 時拒絕僅帶 Cf-Access-Authenticated-User-Email 而無 JWT 之請求 (401)', async () => {
      runtimeConfig = {
        webhookSecret: TEST_WEBHOOK_SECRET,
        devBypassAuth: false,
        allowedEmails: ['user@example.com'],
        cfAccessTeamDomain: 'ledgerflow-team.cloudflareaccess.com',
        cfAccessAud: 'aud-prod-123',
      };

      const res = await app.request('/api/dashboard/summary', {
        headers: {
          'Cf-Access-Authenticated-User-Email': 'user@example.com',
        },
      });
      expect(res.status).toBe(401);
    });

    it('僅設定單一 cfAccessTeamDomain 或僅設定 cfAccessAud 時 Fail-Closed 回傳 500', async () => {
      runtimeConfig = {
        webhookSecret: TEST_WEBHOOK_SECRET,
        devBypassAuth: false,
        allowedEmails: [],
        cfAccessTeamDomain: 'only-domain.cloudflareaccess.com',
        cfAccessAud: undefined,
      };
      const res1 = await app.request('/api/dashboard/summary');
      expect(res1.status).toBe(500);

      runtimeConfig = {
        webhookSecret: TEST_WEBHOOK_SECRET,
        devBypassAuth: false,
        allowedEmails: [],
        cfAccessTeamDomain: undefined,
        cfAccessAud: 'only-aud-value',
      };
      const res2 = await app.request('/api/dashboard/summary');
      expect(res2.status).toBe(500);
    });

    it('完整 RS256 JWKS 模式：驗證簽章、正規化 domain、aud 陣列、exp/nbf、email 白名單與標頭比對', async () => {
      const { privateKey, publicJwk } = await generateRsaTestKeyPair('kid-2026-01');
      const otherPair = await generateRsaTestKeyPair('kid-2026-01');
      const teamDomainRaw = 'https://hkteam.cloudflareaccess.com/';
      const expectedIss = 'https://hkteam.cloudflareaccess.com';
      const aud = 'cf-aud-ledgerflow-prod';
      const nowSec = Math.floor(Date.now() / 1000);

      const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (url === 'https://hkteam.cloudflareaccess.com/cdn-cgi/access/certs') {
          return new Response(JSON.stringify({ keys: [publicJwk] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response('Not Found', { status: 404 });
      });
      vi.stubGlobal('fetch', fetchMock);

      runtimeConfig = {
        webhookSecret: TEST_WEBHOOK_SECRET,
        devBypassAuth: false,
        allowedEmails: ['owner@hkledger.app'],
        cfAccessTeamDomain: teamDomainRaw,
        cfAccessAud: aud,
      };

      // A. 合法 RS256 JWT（含 aud 陣列與大小寫不同 email）-> 200
      const validJwt = await signRs256Jwt(
        { alg: 'RS256', kid: 'kid-2026-01', typ: 'JWT' },
        {
          aud: ['other-aud', aud],
          iss: expectedIss,
          exp: nowSec + 300,
          nbf: nowSec - 10,
          email: 'Owner@hkledger.app',
        },
        privateKey,
      );
      const okRes = await app.request('/api/templates', {
        headers: {
          'Cf-Access-Jwt-Assertion': validJwt,
          'Cf-Access-Authenticated-User-Email': 'owner@hkledger.app',
        },
      });
      expect(okRes.status).toBe(200);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      // B. 簽章無效（使用另一把私鑰簽章）-> 401
      const badSigJwt = await signRs256Jwt(
        { alg: 'RS256', kid: 'kid-2026-01' },
        { aud, iss: expectedIss, exp: nowSec + 300, email: 'owner@hkledger.app' },
        otherPair.privateKey,
      );
      const badSigRes = await app.request('/api/templates', {
        headers: { 'Cf-Access-Jwt-Assertion': badSigJwt },
      });
      expect(badSigRes.status).toBe(401);

      // C. aud 不符（包含陣列不包含目標 aud）-> 401
      const wrongAudJwt = await signRs256Jwt(
        { alg: 'RS256', kid: 'kid-2026-01' },
        { aud: ['wrong-aud-1', 'wrong-aud-2'], iss: expectedIss, exp: nowSec + 300, email: 'owner@hkledger.app' },
        privateKey,
      );
      const wrongAudRes = await app.request('/api/templates', {
        headers: { 'Cf-Access-Jwt-Assertion': wrongAudJwt },
      });
      expect(wrongAudRes.status).toBe(401);

      // D. iss 不符 -> 401
      const wrongIssJwt = await signRs256Jwt(
        { alg: 'RS256', kid: 'kid-2026-01' },
        { aud, iss: 'https://attacker.cloudflareaccess.com', exp: nowSec + 300, email: 'owner@hkledger.app' },
        privateKey,
      );
      const wrongIssRes = await app.request('/api/templates', {
        headers: { 'Cf-Access-Jwt-Assertion': wrongIssJwt },
      });
      expect(wrongIssRes.status).toBe(401);

      // E. 已過期 exp -> 401
      const expiredJwt = await signRs256Jwt(
        { alg: 'RS256', kid: 'kid-2026-01' },
        { aud, iss: expectedIss, exp: nowSec - 60, email: 'owner@hkledger.app' },
        privateKey,
      );
      const expiredRes = await app.request('/api/templates', {
        headers: { 'Cf-Access-Jwt-Assertion': expiredJwt },
      });
      expect(expiredRes.status).toBe(401);

      // F. 尚未生效 nbf（超過 60 秒時差寬限）-> 401
      const futureNbfJwt = await signRs256Jwt(
        { alg: 'RS256', kid: 'kid-2026-01' },
        { aud, iss: expectedIss, exp: nowSec + 600, nbf: nowSec + 300, email: 'owner@hkledger.app' },
        privateKey,
      );
      const futureNbfRes = await app.request('/api/templates', {
        headers: { 'Cf-Access-Jwt-Assertion': futureNbfJwt },
      });
      expect(futureNbfRes.status).toBe(401);

      // G. Header Email 與 JWT email 不符 -> 401
      const mismatchRes = await app.request('/api/templates', {
        headers: {
          'Cf-Access-Jwt-Assertion': validJwt,
          'Cf-Access-Authenticated-User-Email': 'spoofed@hkledger.app',
        },
      });
      expect(mismatchRes.status).toBe(401);

      // H. 不在 allowedEmails 白名單 -> 403
      const disallowedJwt = await signRs256Jwt(
        { alg: 'RS256', kid: 'kid-2026-01' },
        { aud, iss: expectedIss, exp: nowSec + 300, email: 'intruder@example.com' },
        privateKey,
      );
      const disallowedRes = await app.request('/api/templates', {
        headers: { 'Cf-Access-Jwt-Assertion': disallowedJwt },
      });
      expect(disallowedRes.status).toBe(403);
    });

    it('未設定 CF_ACCESS_TEAM_DOMAIN 與 CF_ACCESS_AUD 時仍驗證 3 段 JWT 結構、exp 與 email 比對', async () => {
      const nowSec = Math.floor(Date.now() / 1000);
      runtimeConfig = {
        webhookSecret: TEST_WEBHOOK_SECRET,
        devBypassAuth: false,
        allowedEmails: ['alice@hk.test'],
      };

      // 缺少 JWT -> 401
      const noJwt = await app.request('/api/templates', {
        headers: { 'Cf-Access-Authenticated-User-Email': 'alice@hk.test' },
      });
      expect(noJwt.status).toBe(401);

      // 非 3 段結構 -> 401
      const badStruct = await app.request('/api/templates', {
        headers: { 'Cf-Access-Jwt-Assertion': 'only.two' },
      });
      expect(badStruct.status).toBe(401);

      // 已過期 exp -> 401
      const expiredToken = buildUnsignedThreeSegmentJwt(
        { alg: 'RS256' },
        { email: 'alice@hk.test', exp: nowSec - 10 },
      );
      const expRes = await app.request('/api/templates', {
        headers: { 'Cf-Access-Jwt-Assertion': expiredToken },
      });
      expect(expRes.status).toBe(401);

      // Header email 與 JWT email 不符 -> 401
      const validStructToken = buildUnsignedThreeSegmentJwt(
        { alg: 'RS256' },
        { email: 'alice@hk.test', exp: nowSec + 300 },
      );
      const emailMismatch = await app.request('/api/templates', {
        headers: {
          'Cf-Access-Jwt-Assertion': validStructToken,
          'Cf-Access-Authenticated-User-Email': 'bob@hk.test',
        },
      });
      expect(emailMismatch.status).toBe(401);

      // 不在白名單 -> 403
      const forbiddenToken = buildUnsignedThreeSegmentJwt(
        { alg: 'RS256' },
        { email: 'bob@hk.test', exp: nowSec + 300 },
      );
      const forbiddenRes = await app.request('/api/templates', {
        headers: { 'Cf-Access-Jwt-Assertion': forbiddenToken },
      });
      expect(forbiddenRes.status).toBe(403);

      // 合法 3 段 JWT + 符合白名單 -> 200
      const okRes = await app.request('/api/templates', {
        headers: {
          'Cf-Access-Jwt-Assertion': validStructToken,
          'Cf-Access-Authenticated-User-Email': 'alice@hk.test',
        },
      });
      expect(okRes.status).toBe(200);
    });
  });

  // ---------------------------------------------------------------------------
  // 2. SEC-02: CORS Allowlist, Security Headers & Scoped Body Limits
  // ---------------------------------------------------------------------------
  describe('SEC-02：CORS 白名單、全域安全標頭與分路徑真實位元組大小上限', () => {
    it('CORS 僅放行白名單及同源 Origin，拒絕未知 Origin，並附加安全標頭', async () => {
      const allowedOrigins = [
        'https://ledgerflow-hk.pages.dev',
        'http://localhost:5173',
        'http://localhost', // 同源 (app.request 預設請求 URL 為 http://localhost/...)
      ];

      for (const origin of allowedOrigins) {
        const res = await app.request('/api/health', {
          headers: { Origin: origin },
        });
        expect(res.status).toBe(200);
        expect(res.headers.get('Access-Control-Allow-Origin')).toBe(origin);
        expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
        expect(res.headers.get('X-Frame-Options')).toBe('DENY');
        expect(res.headers.get('Referrer-Policy')).toBe('strict-origin-when-cross-origin');
        expect(res.headers.get('Permissions-Policy')).toBe(
          'camera=(self), microphone=(self), geolocation=()',
        );
      }

      // 自訂 allowedOrigins
      runtimeConfig = {
        ...runtimeConfig,
        allowedOrigins: ['https://custom.ledgerflow.hk'],
      };
      const customOriginRes = await app.request('/api/health', {
        headers: { Origin: 'https://custom.ledgerflow.hk' },
      });
      expect(customOriginRes.headers.get('Access-Control-Allow-Origin')).toBe(
        'https://custom.ledgerflow.hk',
      );

      // 未知 Origin 不得回傳 Access-Control-Allow-Origin
      const evilRes = await app.request('/api/health', {
        headers: { Origin: 'https://evil-attacker.example.com' },
      });
      expect(evilRes.status).toBe(200);
      expect(evilRes.headers.get('Access-Control-Allow-Origin')).toBeNull();
      expect(evilRes.headers.get('X-Content-Type-Options')).toBe('nosniff');
    });

    it('hono/body-limit 實測位元組上限（無 Content-Length 串流亦受限）：一般 JSON >512KB -> 413、CSV >2.5MB -> 413、收據 >6MB -> 413', async () => {
      // A. 一般 JSON 路由超過 512 KB (524,289 bytes)，使用無 Content-Length 之 ReadableStream -> 413
      const over512KbPayload = JSON.stringify({
        merchantName: '測試',
        pad: 'a'.repeat(525_000),
      });
      const stream512 = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(over512KbPayload));
          controller.close();
        },
      });
      const req512 = new Request('http://localhost/api/transactions/manual', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: stream512,
        duplex: 'half',
      } as RequestInit);
      const res512 = await app.fetch(req512);
      expect(res512.status).toBe(413);

      // B. /api/data/import-csv/* 放行 > 512 KB 且 <= 2.5 MB（不會回 413），超過 2.5 MB 回 413
      const octopusId = accountsByName['ckc_octopus']!;
      const csv600Kb = '日期,商戶,金額\n' + '2026-12-01,譚仔,-45.00\n'.repeat(28_000);
      const okCsvBody = JSON.stringify({ accountId: octopusId, csvText: csv600Kb });
      expect(Buffer.byteLength(okCsvBody)).toBeGreaterThan(524_288);
      expect(Buffer.byteLength(okCsvBody)).toBeLessThanOrEqual(2_621_440);
      const csvAllowRes = await app.request('/api/data/import-csv/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: okCsvBody,
      });
      expect(csvAllowRes.status).not.toBe(413);

      const csvOver25Mb = JSON.stringify({ accountId: octopusId, csvText: 'x'.repeat(2_622_000) });
      const csvRejectRes = await app.request('/api/data/import-csv/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: csvOver25Mb,
      });
      expect(csvRejectRes.status).toBe(413);

      // C. /api/receipts 放行 ~1.2 MB (> 512 KB)，超過 6 MB (6,291,456 bytes) 回 413
      const png1Mb = new Uint8Array(1_200_000);
      png1Mb.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
      const fd1Mb = new FormData();
      fd1Mb.append('file', new File([png1Mb], 'receipt.png', { type: 'image/png' }));
      const receipt1MbRes = await app.request('/api/receipts', {
        method: 'POST',
        body: fd1Mb,
      });
      expect(receipt1MbRes.status).toBe(201);

      const over6MbStream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(6_292_000));
          controller.close();
        },
      });
      const reqOver6Mb = new Request('http://localhost/api/receipts', {
        method: 'POST',
        headers: { 'Content-Type': 'multipart/form-data; boundary=----testboundary' },
        body: over6MbStream,
        duplex: 'half',
      } as RequestInit);
      const receiptOver6MbRes = await app.fetch(reqOver6Mb);
      expect(receiptOver6MbRes.status).toBe(413);
    });
  });

  // ---------------------------------------------------------------------------
  // 3. SEC-03 / SEC-04 / SEC-05 / SEC-06 / SEC-07
  // ---------------------------------------------------------------------------
  describe('SEC-03 ~ SEC-07：Webhook 摘要比對、收據魔術位元組、500 去敏、UUID 驗證與 CSV 公式中和', () => {
    it('SEC-03：Webhook 與 Ingest-Text 拒絕錯誤密鑰與不等長密鑰，合法 Bearer 權杖通過且保留扁平回傳', async () => {
      const octopusId = accountsByName['ckc_octopus']!;

      // 不同長度權杖（較短、較長、前綴相同）皆回 401
      for (const badSecret of ['short', `${TEST_WEBHOOK_SECRET}x`, TEST_WEBHOOK_SECRET.slice(0, -1), '']) {
        const res = await apiJson('/api/transactions/webhook', {
          method: 'POST',
          headers: badSecret ? { Authorization: `Bearer ${badSecret}` } : {},
          body: JSON.stringify({ merchantName: '麥當勞', amount: 'HK$ 35.00', accountId: octopusId }),
        });
        expect(res.status).toBe(401);
      }

      // 合法密鑰 -> /api/transactions/webhook 回 201 且扁平欄位完整 + 5 分鐘去重
      const occurredAt = new Date().toISOString();
      const okWebhook = await apiJson('/api/transactions/webhook', {
        method: 'POST',
        headers: { Authorization: `Bearer ${TEST_WEBHOOK_SECRET}` },
        body: JSON.stringify({
          merchantName: '大家樂',
          amount: 'HK$ 48.00',
          accountId: octopusId,
          occurredAt,
        }),
      });
      expect(okWebhook.status).toBe(201);
      expect(okWebhook.data.deduplicated).toBe(false);
      expect(okWebhook.data.merchant).toBe('大家樂');
      expect(okWebhook.data.amountCents).toBe(4800);
      expect(okWebhook.data.amountDisplay).toBe('HK$48.00');
      expect(typeof okWebhook.data.dailyAllowanceCents).toBe('number');
      expect(typeof okWebhook.data.dailyAllowanceDisplay).toBe('string');
      expect(typeof okWebhook.data.safeToSpendCents).toBe('number');
      expect(okWebhook.data).toHaveProperty('matchedRuleKeyword');
      expect(okWebhook.data.entry?.id).toBeTruthy();

      const dupWebhook = await apiJson('/api/transactions/webhook', {
        method: 'POST',
        headers: { Authorization: `Bearer ${TEST_WEBHOOK_SECRET}` },
        body: JSON.stringify({
          merchantName: '大家樂',
          amount: 'HK$ 48.00',
          accountId: octopusId,
          occurredAt,
        }),
      });
      expect(dupWebhook.status).toBe(200);
      expect(dupWebhook.data.deduplicated).toBe(true);
      expect(dupWebhook.data.merchant).toBe('大家樂');
      expect(dupWebhook.data.amountCents).toBe(4800);
      expect(dupWebhook.data.entry).toBeNull();

      // 合法密鑰 -> /api/transactions/ingest-text
      const badIngest = await apiJson('/api/transactions/ingest-text', {
        method: 'POST',
        headers: { Authorization: 'Bearer wrong-secret' },
        body: JSON.stringify({ text: '你在 Starbucks 消費了 HK$42.00' }),
      });
      expect(badIngest.status).toBe(401);

      const okIngest = await apiJson('/api/transactions/ingest-text', {
        method: 'POST',
        headers: { Authorization: `Bearer ${TEST_WEBHOOK_SECRET}` },
        body: JSON.stringify({
          text: '你於 7-Eleven 以八達通消費 HK$18.50',
          accountId: octopusId,
        }),
      });
      expect(okIngest.status).toBe(201);
      expect(okIngest.data.deduplicated).toBe(false);
      expect(okIngest.data.amountCents).toBe(1850);
      expect(okIngest.data.entry?.id).toBeTruthy();
    });

    it('SEC-04：收據上傳拒絕偽裝 HTML/SVG 與不符 MIME，接受真實 PNG/JPEG 並以沙盒標頭回傳', async () => {
      // 偽裝成 image/png 的 HTML / SVG -> 400
      const fakeHtml = new File(['<html><script>alert(1)</script></html>'], 'xss.png', {
        type: 'image/png',
      });
      const fdHtml = new FormData();
      fdHtml.append('file', fakeHtml);
      const resHtml = await app.request('/api/receipts', { method: 'POST', body: fdHtml });
      expect(resHtml.status).toBe(400);

      const fakeSvg = new File(['<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'], 'x.png', {
        type: 'image/png',
      });
      const fdSvg = new FormData();
      fdSvg.append('file', fakeSvg);
      const resSvg = await app.request('/api/receipts', { method: 'POST', body: fdSvg });
      expect(resSvg.status).toBe(400);

      // JPEG 魔術位元組但宣告 image/png -> 400
      const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
      const fdMismatch = new FormData();
      fdMismatch.append('file', new File([jpegBytes], 'photo.png', { type: 'image/png' }));
      const resMismatch = await app.request('/api/receipts', { method: 'POST', body: fdMismatch });
      expect(resMismatch.status).toBe(400);

      // 真實 PNG 上傳 -> 201
      const realPng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
      const fdPng = new FormData();
      fdPng.append('file', new File([realPng], 'ok.png', { type: 'image/png' }));
      const resPng = await app.request('/api/receipts', { method: 'POST', body: fdPng });
      expect(resPng.status).toBe(201);
      const pngBody = (await resPng.json()) as { receiptKey: string; contentType: string };
      expect(pngBody.contentType).toBe('image/png');

      // 真實 JPEG 上傳 -> 201
      const fdJpeg = new FormData();
      fdJpeg.append('file', new File([jpegBytes], 'ok.jpg', { type: 'image/jpeg' }));
      const resJpeg = await app.request('/api/receipts', { method: 'POST', body: fdJpeg });
      expect(resJpeg.status).toBe(201);

      // GET /api/receipts/receipts/:filename 安全標頭驗證
      const getRes = await app.request(`/api/receipts/${pngBody.receiptKey}`);
      expect(getRes.status).toBe(200);
      expect(getRes.headers.get('X-Content-Type-Options')).toBe('nosniff');
      expect(getRes.headers.get('Content-Security-Policy')).toBe("default-src 'none'; sandbox");
      expect(getRes.headers.get('X-Frame-Options')).toBe('DENY');

      // 若儲存層意外帶有 text/html MIME，GET 必須強制降級為 application/octet-stream
      await memoryReceiptStore.put('receipts/legacy-unsafe.bin', new Uint8Array([1, 2, 3]), 'text/html');
      const unsafeGet = await app.request('/api/receipts/receipts/legacy-unsafe.bin');
      expect(unsafeGet.status).toBe(200);
      expect(unsafeGet.headers.get('Content-Type')).toBe('application/octet-stream');
      expect(unsafeGet.headers.get('Content-Security-Policy')).toBe("default-src 'none'; sandbox");
    });

    it('SEC-05：全域 onError 對未捕獲 500 例外進行去敏，不外洩資料庫或內部錯誤細節', async () => {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const brokenApp = createApp({
        async resolveDb() {
          throw new Error('password authentication failed for user neondb_owner at ep-secret-host.neon.tech');
        },
        resolveConfig() {
          return runtimeConfig;
        },
      });

      const res = await brokenApp.request('/api/templates');
      expect(res.status).toBe(500);
      const body = (await res.json()) as { error: string };
      expect(body.error).toBe('伺服器內部錯誤，請稍後再試');
      expect(JSON.stringify(body)).not.toContain('neondb_owner');
      expect(JSON.stringify(body)).not.toContain('ep-secret-host');
      expect(errorSpy).toHaveBeenCalled();
    });

    it('SEC-06：PATCH 與 DELETE /api/templates/:id 拒絕非 UUID 識別碼 (400)', async () => {
      const patchBad = await apiJson('/api/templates/not-a-valid-uuid', {
        method: 'PATCH',
        body: JSON.stringify({ title: '測試' }),
      });
      expect(patchBad.status).toBe(400);

      const delBad = await apiJson('/api/templates/12345-invalid', {
        method: 'DELETE',
      });
      expect(delBad.status).toBe(400);
    });

    it('SEC-07：CSV 匯出中和公式注入字元 (=, +, @, \\t, 非數字 -) 同時保留合法負數 HKD，並附帶 nosniff', async () => {
      const octopusId = accountsByName['ckc_octopus']!;
      const diningId = accountsByName['餐飲']!;

      const payloads = [
        { merchantName: "=cmd|'/C calc'!A0", note: '+SUM(1,2)' },
        { merchantName: '@SUM(1,1)', note: 'placeholder' },
        { merchantName: '-cmd|calc', note: '正常備註' },
      ];
      const createdIds: string[] = [];
      for (const p of payloads) {
        const created = await apiJson('/api/transactions/manual', {
          method: 'POST',
          body: JSON.stringify({
            txKind: 'expense',
            merchantName: p.merchantName,
            amountCents: 6400,
            accountId: octopusId,
            expenseAccountId: diningId,
            note: p.note,
          }),
        });
        expect(created.status).toBe(201);
        createdIds.push(created.data.entry.id as string);
      }
      // Zod .trim() 會修剪前導 \t；模擬資料庫中已存在含前導 \t 之備註欄位以驗證 CSV 匯出中和處理
      await db.query(`UPDATE journal_entries SET note = $1 WHERE id = $2`, [
        '\tmalicious',
        createdIds[1],
      ]);

      const csvRes = await app.request('/api/data/export?format=csv&scope=all');
      expect(csvRes.status).toBe(200);
      expect(csvRes.headers.get('X-Content-Type-Options')).toBe('nosniff');
      const csvText = await csvRes.text();

      // 危險公式字元皆加上前置單引號中和
      expect(csvText).toContain("'=cmd|'/C calc'!A0");
      expect(csvText).toContain("'+SUM(1,2)");
      expect(csvText).toContain("'@SUM(1,1)");
      expect(csvText).toContain("'\tmalicious");
      expect(csvText).toContain("'-cmd|calc");

      // 合法負數港幣金額 (-64.00) 必須保持不被加上單引號
      expect(csvText).toContain(',-64.00,');
      expect(csvText).not.toContain(",'-64.00,");
    });
  });

  // ---------------------------------------------------------------------------
  // 4. PERF-01 / PERF-02 / ARCH-01 / ARCH-02
  // ---------------------------------------------------------------------------
  describe('PERF-01 / PERF-02 / ARCH-01 / ARCH-02：批量雙分錄不變量、Seed 修正、輔助函式與 ILIKE 跳脫', () => {
    it('PERF-01：batchTransactions（純中繼資料更新、帳戶/分類重指派、批量刪除）維持複式分錄與帳戶餘額不變量', async () => {
      const octopusId = accountsByName['ckc_octopus']!;
      const paymeId = accountsByName['ckc_Payme']!;
      const diningId = accountsByName['餐飲']!;
      const transportId = accountsByName['交通']!;

      // 建立 2 筆一般支出 + 1 筆拆帳支出
      const e1 = await apiJson('/api/transactions/manual', {
        method: 'POST',
        body: JSON.stringify({
          txKind: 'expense',
          merchantName: 'BatchTest-1',
          amountCents: 5000,
          accountId: octopusId,
          expenseAccountId: diningId,
        }),
      });
      const e2 = await apiJson('/api/transactions/manual', {
        method: 'POST',
        body: JSON.stringify({
          txKind: 'expense',
          merchantName: 'BatchTest-2',
          amountCents: 3000,
          accountId: octopusId,
          expenseAccountId: diningId,
        }),
      });
      const eSplit = await apiJson('/api/transactions/manual', {
        method: 'POST',
        body: JSON.stringify({
          txKind: 'expense',
          merchantName: 'BatchTest-Split',
          amountCents: 8000,
          accountId: octopusId,
          splits: [
            { expenseAccountId: diningId, amountCents: 5000, note: '食飯' },
            { expenseAccountId: transportId, amountCents: 3000, note: '車費' },
          ],
        }),
      });
      expect(e1.status).toBe(201);
      expect(e2.status).toBe(201);
      expect(eSplit.status).toBe(201);

      const e1Id = e1.data.entry.id as string;
      const e2Id = e2.data.entry.id as string;
      const eSplitId = eSplit.data.entry.id as string;

      // 記下 metadata-only 更新前之 journal_lines IDs
      const linesBeforeRes = await db.query<{ id: string }>(
        `SELECT id FROM journal_lines WHERE entry_id = ANY($1::uuid[]) ORDER BY id ASC`,
        [[e1Id, e2Id, eSplitId]],
      );
      const lineIdsBefore = linesBeforeRes.rows.map((r) => r.id);

      // A. Metadata-only fast path（不可刪改 journal_lines）
      const metaUpdate = await apiJson('/api/transactions/batch', {
        method: 'POST',
        body: JSON.stringify({
          action: 'update',
          entryIds: [e1Id, e2Id, eSplitId],
          updates: { excludeFromBudget: true, isRecurring: true },
        }),
      });
      expect(metaUpdate.status).toBe(200);
      expect(metaUpdate.data.updatedCount).toBe(3);

      const linesAfterMetaRes = await db.query<{ id: string }>(
        `SELECT id FROM journal_lines WHERE entry_id = ANY($1::uuid[]) ORDER BY id ASC`,
        [[e1Id, e2Id, eSplitId]],
      );
      expect(linesAfterMetaRes.rows.map((r) => r.id)).toEqual(lineIdsBefore);
      await assertDoubleEntryAndAccountBalanceInvariants(db);

      // B. 重指派付款帳戶（包含拆帳交易）與重指派分類（一般支出）
      const reassignAccount = await apiJson('/api/transactions/batch', {
        method: 'POST',
        body: JSON.stringify({
          action: 'update',
          entryIds: [e1Id, e2Id, eSplitId],
          updates: { accountId: paymeId },
        }),
      });
      expect(reassignAccount.status).toBe(200);
      await assertDoubleEntryAndAccountBalanceInvariants(db);

      const reassignCategory = await apiJson('/api/transactions/batch', {
        method: 'POST',
        body: JSON.stringify({
          action: 'update',
          entryIds: [e1Id, e2Id],
          updates: { expenseAccountId: transportId },
        }),
      });
      expect(reassignCategory.status).toBe(200);
      await assertDoubleEntryAndAccountBalanceInvariants(db);

      // C. 批量刪除
      const batchDelete = await apiJson('/api/transactions/batch', {
        method: 'POST',
        body: JSON.stringify({
          action: 'delete',
          entryIds: [e1Id, e2Id, eSplitId],
        }),
      });
      expect(batchDelete.status).toBe(200);
      expect(batchDelete.data.deletedCount).toBe(3);
      await assertDoubleEntryAndAccountBalanceInvariants(db);
    });

    it('PERF-01：commitCsvImport 超過 100 筆（跨批 INSERT）維持純整數分與複式餘額不變量', async () => {
      const bocId = accountsByName['ckc_中國銀行']!;
      const diningId = accountsByName['餐飲']!;
      const transportId = accountsByName['交通']!;

      const rows = Array.from({ length: 125 }, (_, i) => ({
        occurredAt: new Date(Date.UTC(2026, 10, 10 + (i % 15), 12, i % 60, 0)).toISOString(),
        merchantName: `CSV批量商戶-${i + 1}`,
        txKind: i % 10 === 0 ? ('income' as const) : ('expense' as const),
        amountCents: 1000 + i * 25,
        expenseAccountId: i % 10 === 0 ? null : i % 2 === 0 ? diningId : transportId,
        note: `batch-${i + 1}`,
        excludeFromBudget: false,
      }));

      const commitRes = await apiJson('/api/data/import-csv/commit', {
        method: 'POST',
        body: JSON.stringify({
          accountId: bocId,
          rows,
        }),
      });
      expect(commitRes.status).toBe(201);
      expect(commitRes.data.importedCount).toBe(125);
      await assertDoubleEntryAndAccountBalanceInvariants(db);
    });

    it('ARCH-01：seed-data.ts 「搭車」快捷範本正確關聯 ckc_octopus（非 null），且 reorderAccounts 回傳 { ok: true }', async () => {
      const tplRes = await apiJson<{ templates: Array<{ title: string; accountId: string | null; accountName: string | null }> }>(
        '/api/templates',
      );
      expect(tplRes.status).toBe(200);
      const rideTpl = tplRes.data.templates.find((t) => t.title === '搭車');
      expect(rideTpl).toBeDefined();
      expect(rideTpl!.accountId).toBe(accountsByName['ckc_octopus']);
      expect(rideTpl!.accountName).toBe('ckc_octopus');

      const ids = [
        accountsByName['ckc_octopus']!,
        accountsByName['ckc_Payme']!,
        accountsByName['ckc_中國銀行']!,
      ];
      const reorderRes = await apiJson<{ ok: boolean }>('/api/accounts/reorder', {
        method: 'PUT',
        body: JSON.stringify({ accountIds: ids }),
      });
      expect(reorderRes.status).toBe(200);
      expect(reorderRes.data).toEqual({ ok: true });
    });

    it('ARCH-02 & PERF-05：resolveCategoryIcon、parseHkdStringToCents 位數/科學記號保護、ILIKE 萬用字元跳脫與 FX Cache-Control', async () => {
      // resolveCategoryIcon
      expect(CATEGORY_FALLBACK_ICONS['餐飲']).toBe('🍜');
      expect(resolveCategoryIcon('餐飲', '🍱')).toBe('🍱');
      expect(resolveCategoryIcon('餐飲', '   ')).toBe('🍜');
      expect(resolveCategoryIcon('交通', null)).toBe('🚇');
      expect(resolveCategoryIcon('未知分類', null)).toBe('📌');

      // parseHkdStringToCents 13 位上限與科學記號保護
      expect(parseHkdStringToCents('9999999999999.99')).toBe(999_999_999_999_999);
      expect(() => parseHkdStringToCents('12345678901234')).toThrow(RangeError);
      expect(() => parseHkdStringToCents('1e5')).toThrow();
      expect(() => parseHkdStringToCents('2.5E2')).toThrow();
      expect(() => parseHkdStringToCents(1e21)).toThrow(RangeError);

      // ILIKE % 與 _ 跳脫驗證
      const octopusId = accountsByName['ckc_octopus']!;
      const diningId = accountsByName['餐飲']!;
      await apiJson('/api/transactions/manual', {
        method: 'POST',
        body: JSON.stringify({
          txKind: 'expense',
          merchantName: '50%折扣店',
          amountCents: 2000,
          accountId: octopusId,
          expenseAccountId: diningId,
        }),
      });
      await apiJson('/api/transactions/manual', {
        method: 'POST',
        body: JSON.stringify({
          txKind: 'expense',
          merchantName: 'item_alpha',
          amountCents: 2000,
          accountId: octopusId,
          expenseAccountId: diningId,
        }),
      });
      await apiJson('/api/transactions/manual', {
        method: 'POST',
        body: JSON.stringify({
          txKind: 'expense',
          merchantName: 'itemXalpha',
          amountCents: 2000,
          accountId: octopusId,
          expenseAccountId: diningId,
        }),
      });

      const pctSearch = await apiJson<{ entries: Array<{ merchantName: string }> }>(
        '/api/ledger?q=%25',
      );
      expect(pctSearch.status).toBe(200);
      expect(pctSearch.data.entries.some((e) => e.merchantName === '50%折扣店')).toBe(true);
      expect(pctSearch.data.entries.some((e) => e.merchantName === 'itemXalpha')).toBe(false);

      const underscoreSearch = await apiJson<{ entries: Array<{ merchantName: string }> }>(
        '/api/ledger?q=_alpha',
      );
      expect(underscoreSearch.status).toBe(200);
      expect(underscoreSearch.data.entries.some((e) => e.merchantName === 'item_alpha')).toBe(true);
      expect(underscoreSearch.data.entries.some((e) => e.merchantName === 'itemXalpha')).toBe(false);

      // FX Cache-Control header
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => new Response('offline', { status: 503 })),
      );
      const fxRes = await app.request('/api/fx/rates');
      expect(fxRes.status).toBe(200);
      expect(fxRes.headers.get('Cache-Control')).toBe('private, max-age=3600');
    });
  });
});
