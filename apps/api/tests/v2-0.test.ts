import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PairDeviceResponseDto, PushStatusDto } from '@ledgerflow/shared';
import { seedDatabase } from '../db/seed-data.js';
import { createApp } from '../src/app.js';
import { createPgliteDbClient, loadSchemaSql } from '../src/db/node-client.js';
import type { DbClient } from '../src/db/types.js';
import { runDailyCronJob } from '../src/services/cron.js';
import {
  createNeonAiGatewayClient,
  DEFAULT_GEMINI_NATIVE_BASE_URL,
  DEFAULT_GEMINI_OPENAI_BASE_URL,
  resolveChatCompletionsEndpoint,
  resolveGeminiNativeEndpoint,
} from '../src/services/ai-gateway.js';
import { createMemoryReceiptStore } from '../src/services/storage.js';
import {
  base64UrlToBytes,
  buildVapidAuthHeader,
  bytesToBase64Url,
  encryptWebPushPayload,
  generateVapidKeyPair,
  type VapidConfig,
} from '../src/services/web-push.js';

function toBuf(u8: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(u8.byteLength);
  copy.set(u8);
  return copy.buffer;
}

async function hmacSha256(keyBytes: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    'raw',
    toBuf(keyBytes),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, toBuf(data)));
}

/**
 * 接收端（iOS Safari / Chrome Push 客戶端）依 RFC 8291 解密 aes128gcm 酬載，驗證端到端加密完全符合標準。
 */
async function decryptRfc8291Aes128Gcm(
  encryptedBody: Uint8Array,
  uaPrivateKey: CryptoKey,
  uaPublicBytes: Uint8Array,
  authSecret: Uint8Array,
): Promise<string> {
  const salt = encryptedBody.slice(0, 16);
  const dv = new DataView(encryptedBody.buffer, encryptedBody.byteOffset, encryptedBody.byteLength);
  const rs = dv.getUint32(16, false);
  expect(rs).toBe(4096);
  const idlen = encryptedBody[20]!;
  expect(idlen).toBe(65);
  const asPublicBytes = encryptedBody.slice(21, 21 + idlen);
  const ciphertext = encryptedBody.slice(21 + idlen);

  const asPublicKey = await crypto.subtle.importKey(
    'raw',
    toBuf(asPublicBytes),
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    [],
  );
  const sharedSecret = new Uint8Array(
    await crypto.subtle.deriveBits({ name: 'ECDH', public: asPublicKey }, uaPrivateKey, 256),
  );

  const te = new TextEncoder();
  const prkKey = await hmacSha256(authSecret, sharedSecret);
  const keyInfo = new Uint8Array(
    te.encode('WebPush: info\0').byteLength + uaPublicBytes.byteLength + asPublicBytes.byteLength + 1,
  );
  let pos = 0;
  const label = te.encode('WebPush: info\0');
  keyInfo.set(label, pos);
  pos += label.byteLength;
  keyInfo.set(uaPublicBytes, pos);
  pos += uaPublicBytes.byteLength;
  keyInfo.set(asPublicBytes, pos);
  pos += asPublicBytes.byteLength;
  keyInfo[pos] = 0x01;
  const ikm = (await hmacSha256(prkKey, keyInfo)).slice(0, 32);

  const prk = await hmacSha256(salt, ikm);
  const cekInfo = new Uint8Array(te.encode('Content-Encoding: aes128gcm\0').byteLength + 1);
  cekInfo.set(te.encode('Content-Encoding: aes128gcm\0'), 0);
  cekInfo[cekInfo.length - 1] = 0x01;
  const cek = (await hmacSha256(prk, cekInfo)).slice(0, 16);

  const nonceInfo = new Uint8Array(te.encode('Content-Encoding: nonce\0').byteLength + 1);
  nonceInfo.set(te.encode('Content-Encoding: nonce\0'), 0);
  nonceInfo[nonceInfo.length - 1] = 0x01;
  const nonce = (await hmacSha256(prk, nonceInfo)).slice(0, 12);

  const aesKey = await crypto.subtle.importKey('raw', toBuf(cek), { name: 'AES-GCM' }, false, [
    'decrypt',
  ]);
  const decrypted = new Uint8Array(
    await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: toBuf(nonce), tagLength: 128 },
      aesKey,
      toBuf(ciphertext),
    ),
  );

  // 移除結尾 padding (0x00) 與 final delimiter (0x02)
  let end = decrypted.length - 1;
  while (end >= 0 && decrypted[end] === 0x00) end -= 1;
  expect(decrypted[end]).toBe(0x02);
  return new TextDecoder().decode(decrypted.slice(0, end));
}

describe('智帳通 LedgerFlow v2.0 — 原生裝置安全配對、RFC 8291/8292 Web Push 與 Worker Cron', () => {
  let db: DbClient;
  let vapid: VapidConfig;
  let devBypassMode = true;
  let app: ReturnType<typeof createApp>;

  beforeAll(async () => {
    db = await createPgliteDbClient();
    const schemaSql = await loadSchemaSql();
    await db.execRaw!(schemaSql);
    await seedDatabase(db);

    const kp = await generateVapidKeyPair();
    vapid = {
      publicKey: kp.publicKey,
      privateKey: kp.privateKey,
      subject: 'mailto:test@ledgerflow-hk.pages.dev',
    };

    const receiptStore = createMemoryReceiptStore();
    app = createApp({
      async resolveDb() {
        return { db };
      },
      resolveConfig() {
        return {
          webhookSecret: 'v2-test-webhook-secret',
          devBypassAuth: devBypassMode,
          allowedEmails: ['owner@example.com'],
          vapid,
          publicApiBaseUrl: 'https://ledgerflow-api.terry-hk-app.workers.dev',
        };
      },
      resolveReceiptStore() {
        return receiptStore;
      },
    });
  });

  afterAll(async () => {
    await db.close?.();
  });

  it('1. 裝置配對權杖：建立雜湊儲存、原生 Origin CORS、非 Bypass 模式 Bearer 通過、撤銷即時 Fail-Closed', async () => {
    devBypassMode = true;
    const pairRes = await app.request('/api/devices/pair', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Terry 的 iPhone 16', platform: 'ios' }),
    });
    expect(pairRes.status).toBe(201);
    const pairData = (await pairRes.json()) as PairDeviceResponseDto;
    expect(pairData.token.startsWith('lf_dev_')).toBe(true);
    expect(pairData.pairingCode.startsWith('LFP1:')).toBe(true);
    expect(pairData.apiBaseUrl).toBe('https://ledgerflow-api.terry-hk-app.workers.dev');

    // 確認資料庫絕不儲存明文 Token
    const dbRow = await db.query<{ token_hash: string }>(
      `SELECT token_hash FROM device_tokens WHERE id = $1`,
      [pairData.device.id],
    );
    expect(dbRow.rows[0]?.token_hash).toHaveLength(64);
    expect(dbRow.rows[0]?.token_hash).not.toBe(pairData.token);

    // 關閉 devBypassAuth，模擬正式環境無 Cloudflare Access JWT、純用原生 iPhone Bearer Token 與 capacitor://localhost
    devBypassMode = false;

    const noAuthRes = await app.request('/api/dashboard/summary');
    expect(noAuthRes.status).toBe(401);

    const badTokenRes = await app.request('/api/dashboard/summary', {
      headers: { Authorization: 'Bearer lf_dev_this_is_a_forged_invalid_token_1234567890' },
    });
    expect(badTokenRes.status).toBe(401);

    const nativeSummaryRes = await app.request('/api/dashboard/summary', {
      headers: {
        Origin: 'capacitor://localhost',
        Authorization: `Bearer ${pairData.token}`,
      },
    });
    expect(nativeSummaryRes.status).toBe(200);
    expect(nativeSummaryRes.headers.get('access-control-allow-origin')).toBe(
      'capacitor://localhost',
    );

    // /api/receipts 與 /api/fx/rates 亦透過裝置權杖通過認證（含動態注入 DB 驗證）
    const fxRes = await app.request('/api/fx/rates', {
      headers: { Authorization: `Bearer ${pairData.token}` },
    });
    expect(fxRes.status).toBe(200);

    // 透過有效權杖查詢已配對列表並撤銷自身
    const listRes = await app.request('/api/devices', {
      headers: { Authorization: `Bearer ${pairData.token}` },
    });
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { devices: Array<{ id: string }> };
    expect(listBody.devices.some((d) => d.id === pairData.device.id)).toBe(true);

    const revokeRes = await app.request(`/api/devices/${pairData.device.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${pairData.token}` },
    });
    expect(revokeRes.status).toBe(200);

    // 撤銷後立即 401 失效
    const afterRevokeRes = await app.request('/api/dashboard/summary', {
      headers: { Authorization: `Bearer ${pairData.token}` },
    });
    expect(afterRevokeRes.status).toBe(401);

    devBypassMode = true;
  });

  it('2. RFC 8292 (VAPID ES256) 與 RFC 8291 (aes128gcm) 端到端密碼學簽章與加解密驗證', async () => {
    const endpoint = 'https://web.push.apple.com/QBS_test_endpoint_12345';
    const authHeader = await buildVapidAuthHeader(endpoint, vapid);
    expect(authHeader.startsWith('vapid t=')).toBe(true);

    const match = /^vapid t=([^,]+),\s*k=(.+)$/.exec(authHeader);
    expect(match).not.toBeNull();
    const jwt = match![1]!;
    const advertisedKey = match![2]!;
    expect(advertisedKey).toBe(vapid.publicKey);

    const [hB64, pB64, sB64] = jwt.split('.') as [string, string, string];
    const header = JSON.parse(new TextDecoder().decode(base64UrlToBytes(hB64))) as {
      alg: string;
      typ: string;
    };
    const payload = JSON.parse(new TextDecoder().decode(base64UrlToBytes(pB64))) as {
      aud: string;
      sub: string;
      exp: number;
    };
    expect(header).toEqual({ typ: 'JWT', alg: 'ES256' });
    expect(payload.aud).toBe('https://web.push.apple.com');
    expect(payload.sub).toBe(vapid.subject);
    expect(payload.exp).toBeGreaterThan(Math.floor(Date.now() / 1000));

    // 用公鑰實際驗證 ES256 簽章
    const verifyPubKey = await crypto.subtle.importKey(
      'raw',
      toBuf(base64UrlToBytes(vapid.publicKey)),
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify'],
    );
    const sigOk = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      verifyPubKey,
      toBuf(base64UrlToBytes(sB64)),
      toBuf(new TextEncoder().encode(`${hB64}.${pB64}`)),
    );
    expect(sigOk).toBe(true);

    // 模擬真實 iPhone 訂閱金鑰對，驗證 RFC 8291 aes128gcm 加解密往返一致
    const uaKeyPair = (await crypto.subtle.generateKey(
      { name: 'ECDH', namedCurve: 'P-256' },
      true,
      ['deriveBits'],
    )) as CryptoKeyPair;
    const uaPubBytes = new Uint8Array(await crypto.subtle.exportKey('raw', uaKeyPair.publicKey));
    const authSecret = new Uint8Array(16);
    crypto.getRandomValues(authSecret);

    const samplePayload = JSON.stringify({
      title: '智帳通提醒：信用卡還款臨近',
      body: '今日尚有：1 筆待確認交易、1 張信用卡即將到期',
      url: '/?tab=review',
    });

    const encrypted = await encryptWebPushPayload(
      samplePayload,
      bytesToBase64Url(uaPubBytes),
      bytesToBase64Url(authSecret),
    );
    const decrypted = await decryptRfc8291Aes128Gcm(
      encrypted,
      uaKeyPair.privateKey,
      uaPubBytes,
      authSecret,
    );
    expect(decrypted).toBe(samplePayload);
  });

  it('3. Push 訂閱路由與 Cloudflare Worker 每日 Cron（自動生成固定開支、推播去重與 410 自動清理）', async () => {
    devBypassMode = true;

    const statusRes = await app.request('/api/push/status');
    expect(statusRes.status).toBe(200);
    const status0 = (await statusRes.json()) as PushStatusDto;
    expect(status0.configured).toBe(true);
    expect(status0.publicKey).toBe(vapid.publicKey);
    expect(status0.subscriptionCount).toBe(0);

    // 產生 2 組真實 P-256 訂閱（1 組正常 201、1 組 410 Gone 測試自動清除）
    const makeSub = async (endpoint: string) => {
      const kp = (await crypto.subtle.generateKey(
        { name: 'ECDH', namedCurve: 'P-256' },
        true,
        ['deriveBits'],
      )) as CryptoKeyPair;
      const pub = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
      const auth = new Uint8Array(16);
      crypto.getRandomValues(auth);
      return {
        endpoint,
        keys: { p256dh: bytesToBase64Url(pub), auth: bytesToBase64Url(auth) },
      };
    };

    const activeSub = await makeSub('https://web.push.apple.com/sub-active-01');
    const expiredSub = await makeSub('https://web.push.apple.com/sub-expired-02');

    for (const sub of [activeSub, expiredSub]) {
      const subRes = await app.request('/api/push/subscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(sub),
      });
      expect(subRes.status).toBe(201);
    }

    // 建立一條今天到期的固定開支規則，驗證 Cron 會自動生成 pending_review 並發送背景推播
    const expRes = await db.query<{ id: string }>(
      `SELECT id FROM accounts WHERE kind = 'expense' AND name <> '待分類' LIMIT 1`,
    );
    const fixedNow = new Date('2026-05-15T01:00:00.000Z'); // HKT 2026-05-15 09:00
    await db.query(
      `INSERT INTO recurring_rules (title, merchant_pattern, amount_cents, day_of_month, expense_account_id, is_active)
       VALUES ('iCloud+ 200GB', 'iCloud', 2300, 15, $1, TRUE)`,
      [expRes.rows[0]!.id],
    );

    const capturedPushRequests: Array<{ url: string; auth: string; encoding: string }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const hdrs = new Headers(init?.headers);
      capturedPushRequests.push({
        url,
        auth: hdrs.get('Authorization') ?? '',
        encoding: hdrs.get('Content-Encoding') ?? '',
      });
      if (url.includes('expired')) {
        return new Response('Gone', { status: 410 });
      }
      return new Response('', { status: 201 });
    };

    const run1 = await runDailyCronJob(db, vapid, { now: fixedNow, fetchImpl: mockFetch });
    expect(run1.recurringGeneratedCount).toBeGreaterThanOrEqual(1);
    expect(run1.notificationNeeded).toBe(true);
    expect(run1.pushSent).toBe(1);
    expect(run1.pushRemoved).toBe(1);
    expect(capturedPushRequests).toHaveLength(2);
    expect(capturedPushRequests[0]!.encoding).toBe('aes128gcm');
    expect(capturedPushRequests[0]!.auth.startsWith('vapid t=')).toBe(true);

    // 同一香港日再次執行 Cron：固定開支冪等不重複生成、推播不重複打擾
    const run2 = await runDailyCronJob(db, vapid, { now: fixedNow, fetchImpl: mockFetch });
    expect(run2.recurringGeneratedCount).toBe(0);
    expect(run2.pushSent).toBe(0);

    // 確認 410 過期訂閱已被自動清除，只剩 1 筆有效訂閱
    const statusAfterRes = await app.request('/api/push/status');
    const statusAfter = (await statusAfterRes.json()) as PushStatusDto;
    expect(statusAfter.subscriptionCount).toBe(1);

    // 取消剩餘訂閱
    const unsubRes = await app.request('/api/push/subscribe', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ endpoint: activeSub.endpoint }),
    });
    expect(unsubRes.status).toBe(200);
    const unsubBody = (await unsubRes.json()) as { unsubscribed: boolean; subscriptionCount: number };
    expect(unsubBody.unsubscribed).toBe(true);
    expect(unsubBody.subscriptionCount).toBe(0);
  });

  it('4. AI Gateway 端點相容與原生 Google Gemini REST (x-goog-api-key + 429 自動備援)', async () => {
    expect(resolveChatCompletionsEndpoint(DEFAULT_GEMINI_OPENAI_BASE_URL)).toBe(
      'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    );
    expect(resolveChatCompletionsEndpoint('https://branch-api.ai.ap-southeast-1.aws.neon.tech')).toBe(
      'https://branch-api.ai.ap-southeast-1.aws.neon.tech/v1/chat/completions',
    );
    expect(resolveGeminiNativeEndpoint(DEFAULT_GEMINI_OPENAI_BASE_URL, 'gemini-3.8-flash')).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent',
    );

    const triedUrls: string[] = [];
    const mockAiFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      triedUrls.push(url);
      const hdrs = new Headers(init?.headers);
      expect(hdrs.get('x-goog-api-key')).toBe('AQ.test-gemini-auth-key');
      const body = JSON.parse(String(init?.body)) as {
        systemInstruction?: { parts: Array<{ text: string }> };
        contents: Array<{ role: string; parts: Array<Record<string, unknown>> }>;
        generationConfig: { maxOutputTokens: number; responseMimeType: string };
      };
      expect(body.systemInstruction?.parts[0]?.text).toBe('sys');
      expect(body.generationConfig.maxOutputTokens).toBeGreaterThanOrEqual(4096);
      expect(body.generationConfig.responseMimeType).toBe('application/json');
      if (triedUrls.length === 1) {
        return new Response(JSON.stringify({ error: { message: 'Resource exhausted' } }), {
          status: 429,
        });
      }
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  { text: 'internal reasoning', thought: true },
                  { text: '{"ok":true,"provider":"gemini-native"}' },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const client = createNeonAiGatewayClient(
      {
        provider: 'gemini',
        baseUrl: DEFAULT_GEMINI_NATIVE_BASE_URL,
        apiKey: 'AQ.test-gemini-auth-key',
        model: 'gemini-3.8-flash',
        fallbackModels: ['gemini-3.6-flash'],
      },
      mockAiFetch,
    );

    const parsed = await client.completeJson<{ ok: boolean; provider: string }>({
      messages: [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'test' },
      ],
    });
    expect(parsed).toEqual({ ok: true, provider: 'gemini-native' });
    expect(triedUrls).toEqual([
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent',
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.6-flash:generateContent',
    ]);
  });
});
