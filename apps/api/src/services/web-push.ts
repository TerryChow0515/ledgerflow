import type { PushSubscribeInput } from '@ledgerflow/shared';
import type { DbClient } from '../db/types.js';

export interface VapidConfig {
  publicKey: string;
  privateKey: string;
  subject: string;
}

export interface StoredPushSubscription {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  userAgent: string | null;
  lastNotifiedDate: string | null;
}

export interface WebPushPayload {
  title: string;
  body: string;
  tag?: string;
  url?: string;
  badgeCount?: number;
}

export interface WebPushSendOutcome {
  ok: boolean;
  status: number;
  gone: boolean;
  error?: string;
}

const TE = new TextEncoder();

function toArrayBuffer(u8: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(u8.byteLength);
  copy.set(u8);
  return copy.buffer;
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function base64UrlToBytes(segment: string): Uint8Array {
  const cleaned = segment.trim().replace(/-/g, '+').replace(/_/g, '/');
  const padded = cleaned.padEnd(Math.ceil(cleaned.length / 4) * 4, '=');
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function concatBytes(...chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, c) => sum + c.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

async function hmacSha256(keyBytes: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    'raw',
    toArrayBuffer(keyBytes),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, toArrayBuffer(data));
  return new Uint8Array(sig);
}

async function hkdfExtract(salt: Uint8Array, ikm: Uint8Array): Promise<Uint8Array> {
  return hmacSha256(salt, ikm);
}

async function hkdfExpandSingle(
  prk: Uint8Array,
  info: Uint8Array,
  length: number,
): Promise<Uint8Array> {
  const input = concatBytes(info, Uint8Array.of(0x01));
  const full = await hmacSha256(prk, input);
  return full.slice(0, length);
}

/**
 * 產生一組全新的 P-256 VAPID 金鑰對（標準 Base64URL 格式：65 bytes 未壓縮公鑰 + 32 bytes 私鑰 d）。
 */
export async function generateVapidKeyPair(): Promise<{
  publicKey: string;
  privateKey: string;
}> {
  const pair = (await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair;

  const rawPublic = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const jwkPrivate = (await crypto.subtle.exportKey('jwk', pair.privateKey)) as JsonWebKey;
  if (!jwkPrivate.d) {
    throw new Error('無法匯出 VAPID P-256 私鑰');
  }
  return {
    publicKey: bytesToBase64Url(rawPublic),
    privateKey: jwkPrivate.d,
  };
}

/**
 * RFC 8292：以 ES256 簽發 VAPID Authorization 標頭。
 */
export async function buildVapidAuthHeader(
  endpoint: string,
  vapid: VapidConfig,
  ttlSeconds = 12 * 60 * 60,
): Promise<string> {
  const aud = new URL(endpoint).origin;
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;

  const pubBytes = base64UrlToBytes(vapid.publicKey);
  if (pubBytes.byteLength !== 65 || pubBytes[0] !== 0x04) {
    throw new Error('VAPID_PUBLIC_KEY 格式無效（須為 65-byte P-256 未壓縮公鑰）');
  }

  const x = bytesToBase64Url(pubBytes.slice(1, 33));
  const y = bytesToBase64Url(pubBytes.slice(33, 65));
  const d = vapid.privateKey.trim();

  const privateKey = await crypto.subtle.importKey(
    'jwk',
    { kty: 'EC', crv: 'P-256', x, y, d, ext: true },
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  );

  const headerB64 = bytesToBase64Url(TE.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const payloadB64 = bytesToBase64Url(
    TE.encode(
      JSON.stringify({
        aud,
        exp,
        sub: vapid.subject,
      }),
    ),
  );
  const signingInput = `${headerB64}.${payloadB64}`;
  const sigBuf = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    privateKey,
    toArrayBuffer(TE.encode(signingInput)),
  );
  const jwt = `${signingInput}.${bytesToBase64Url(new Uint8Array(sigBuf))}`;
  return `vapid t=${jwt}, k=${vapid.publicKey.trim()}`;
}

/**
 * RFC 8291 (aes128gcm)：以純 Web Crypto 加密 Web Push 訊息酬載。
 * 支援 Apple Push (iOS 16.4+ Home Screen PWA)、FCM 與 Mozilla Push。
 */
export async function encryptWebPushPayload(
  payloadText: string,
  subscriberP256dh: string,
  subscriberAuth: string,
): Promise<Uint8Array> {
  const uaPublicBytes = base64UrlToBytes(subscriberP256dh);
  const authSecret = base64UrlToBytes(subscriberAuth);
  if (uaPublicBytes.byteLength !== 65 || uaPublicBytes[0] !== 0x04) {
    throw new Error('訂閱 p256dh 公鑰格式無效');
  }
  if (authSecret.byteLength !== 16) {
    throw new Error('訂閱 auth 金鑰長度無效');
  }

  const uaPublicKey = await crypto.subtle.importKey(
    'raw',
    toArrayBuffer(uaPublicBytes),
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    [],
  );

  const asKeyPair = (await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits'],
  )) as CryptoKeyPair;

  const asPublicBytes = new Uint8Array(await crypto.subtle.exportKey('raw', asKeyPair.publicKey));
  const ecdhSecret = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: 'ECDH', public: uaPublicKey },
      asKeyPair.privateKey,
      256,
    ),
  );

  // IKM = HKDF(salt=auth_secret, ikm=ecdh_secret, info="WebPush: info\0" || ua_public || as_public, L=32)
  const prkKey = await hkdfExtract(authSecret, ecdhSecret);
  const keyInfo = concatBytes(TE.encode('WebPush: info\0'), uaPublicBytes, asPublicBytes);
  const ikm = await hkdfExpandSingle(prkKey, keyInfo, 32);

  // Content encryption key (16 bytes) & nonce (12 bytes)
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const prk = await hkdfExtract(salt, ikm);
  const cek = await hkdfExpandSingle(prk, TE.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdfExpandSingle(prk, TE.encode('Content-Encoding: nonce\0'), 12);

  // RFC 8188 final record delimiter = 0x02
  const plaintext = concatBytes(TE.encode(payloadText), Uint8Array.of(0x02));
  const aesKey = await crypto.subtle.importKey(
    'raw',
    toArrayBuffer(cek),
    { name: 'AES-GCM' },
    false,
    ['encrypt'],
  );
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: toArrayBuffer(nonce), tagLength: 128 },
      aesKey,
      toArrayBuffer(plaintext),
    ),
  );

  // aes128gcm header: salt(16) || rs(uint32be=4096) || idlen(1=65) || asPublic(65)
  const header = new Uint8Array(16 + 4 + 1 + 65);
  header.set(salt, 0);
  const dv = new DataView(header.buffer);
  dv.setUint32(16, 4096, false);
  header[20] = 65;
  header.set(asPublicBytes, 21);

  return concatBytes(header, ciphertext);
}

export async function sendWebPushMessage(
  sub: Pick<StoredPushSubscription, 'endpoint' | 'p256dh' | 'auth'>,
  payload: WebPushPayload,
  vapid: VapidConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<WebPushSendOutcome> {
  try {
    const encryptedBody = await encryptWebPushPayload(
      JSON.stringify(payload),
      sub.p256dh,
      sub.auth,
    );
    const authorization = await buildVapidAuthHeader(sub.endpoint, vapid);

    const res = await fetchImpl(sub.endpoint, {
      method: 'POST',
      headers: {
        Authorization: authorization,
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
        TTL: '86400',
        Urgency: 'normal',
      },
      body: toArrayBuffer(encryptedBody),
    });

    const gone = res.status === 404 || res.status === 410;
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      return {
        ok: false,
        status: res.status,
        gone,
        error: errText.slice(0, 200) || `HTTP ${res.status}`,
      };
    }

    return { ok: true, status: res.status, gone: false };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      gone: false,
      error: err instanceof Error ? err.message : 'Web Push 發送失敗',
    };
  }
}

export async function upsertPushSubscription(
  db: DbClient,
  input: PushSubscribeInput,
): Promise<{ id: string; endpoint: string }> {
  const res = await db.query<{ id: string; endpoint: string }>(
    `INSERT INTO push_subscriptions (endpoint, p256dh, auth, user_agent, updated_at)
     VALUES ($1, $2, $3, $4, NOW())
     ON CONFLICT (endpoint) DO UPDATE
       SET p256dh = EXCLUDED.p256dh,
           auth = EXCLUDED.auth,
           user_agent = COALESCE(EXCLUDED.user_agent, push_subscriptions.user_agent),
           updated_at = NOW()
     RETURNING id, endpoint`,
    [input.endpoint.trim(), input.keys.p256dh.trim(), input.keys.auth.trim(), input.userAgent ?? null],
  );
  const row = res.rows[0];
  if (!row) {
    throw new Error('儲存推播訂閱失敗');
  }
  return row;
}

export async function deletePushSubscriptionByEndpoint(
  db: DbClient,
  endpoint: string,
): Promise<boolean> {
  const res = await db.query<{ id: string }>(
    `DELETE FROM push_subscriptions WHERE endpoint = $1 RETURNING id`,
    [endpoint.trim()],
  );
  return res.rows.length > 0;
}

export async function listPushSubscriptions(db: DbClient): Promise<StoredPushSubscription[]> {
  const res = await db.query<{
    id: string;
    endpoint: string;
    p256dh: string;
    auth: string;
    user_agent: string | null;
    last_notified_date: string | null;
  }>(
    `SELECT id, endpoint, p256dh, auth, user_agent, last_notified_date
     FROM push_subscriptions
     ORDER BY updated_at DESC`,
  );
  return res.rows.map((r) => ({
    id: r.id,
    endpoint: r.endpoint,
    p256dh: r.p256dh,
    auth: r.auth,
    userAgent: r.user_agent,
    lastNotifiedDate: r.last_notified_date,
  }));
}

export async function countPushSubscriptions(db: DbClient): Promise<number> {
  const res = await db.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM push_subscriptions`);
  return Number(res.rows[0]?.cnt ?? 0);
}

export async function dispatchPushToAllSubscribers(
  db: DbClient,
  payload: WebPushPayload,
  vapid: VapidConfig,
  options?: {
    dedupeDateKey?: string;
    fetchImpl?: typeof fetch;
  },
): Promise<{ sent: number; failed: number; removed: number }> {
  const subs = await listPushSubscriptions(db);
  let sent = 0;
  let failed = 0;
  let removed = 0;

  for (const sub of subs) {
    if (options?.dedupeDateKey && sub.lastNotifiedDate === options.dedupeDateKey) {
      continue;
    }

    const outcome = await sendWebPushMessage(sub, payload, vapid, options?.fetchImpl);
    if (outcome.ok) {
      sent += 1;
      if (options?.dedupeDateKey) {
        await db.query(
          `UPDATE push_subscriptions SET last_notified_date = $2, updated_at = NOW() WHERE id = $1`,
          [sub.id, options.dedupeDateKey],
        );
      }
    } else if (outcome.gone) {
      removed += 1;
      await db.query(`DELETE FROM push_subscriptions WHERE id = $1`, [sub.id]);
    } else {
      failed += 1;
    }
  }

  return { sent, failed, removed };
}
