import type { Context, MiddlewareHandler } from 'hono';
import type { DbClient } from '../db/types.js';
import { DEVICE_TOKEN_PREFIX, verifyDeviceToken } from '../services/device-tokens.js';
import type { VapidConfig } from '../services/web-push.js';

export interface AppRuntimeConfig {
  webhookSecret: string;
  devBypassAuth: boolean;
  allowedEmails: string[];
  cfAccessTeamDomain?: string;
  cfAccessAud?: string;
  allowedOrigins?: string[];
  aiGateway?: {
    baseUrl: string;
    apiKey: string;
    model?: string;
  };
  receiptOrphanRetentionHours?: number;
  vapid?: VapidConfig;
  publicApiBaseUrl?: string;
}

interface CfJwk extends JsonWebKey {
  kid?: string;
  kty?: string;
  alg?: string;
  use?: string;
}

interface JwksCacheEntry {
  keys: CfJwk[];
  expiresAt: number;
}

const JWKS_CACHE_TTL_MS = 60 * 60 * 1000; // 1 小時
const CLOCK_SKEW_SECONDS = 60;
const BASE64URL_SEGMENT_RE = /^[A-Za-z0-9_-]+$/;

const jwksCache = new Map<string, JwksCacheEntry>();
let warnedMissingAccessConfig = false;

export function clearJwksCache(): void {
  jwksCache.clear();
}

async function timingSafeEqualString(a: string, b: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [hashA, hashB] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(a)),
    crypto.subtle.digest('SHA-256', encoder.encode(b)),
  ]);
  const bytesA = new Uint8Array(hashA);
  const bytesB = new Uint8Array(hashB);
  let mismatch = 0;
  for (let i = 0; i < bytesA.length; i++) {
    mismatch |= bytesA[i]! ^ bytesB[i]!;
  }
  return mismatch === 0;
}

function decodeBase64UrlToBytes(segment: string): Uint8Array | null {
  if (!segment || !BASE64URL_SEGMENT_RE.test(segment)) {
    return null;
  }
  try {
    const padded = segment.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(segment.length / 4) * 4, '=');
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

function decodeBase64UrlJson<T extends Record<string, unknown>>(segment: string): T | null {
  const bytes = decodeBase64UrlToBytes(segment);
  if (!bytes) return null;
  try {
    const text = new TextDecoder().decode(bytes);
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    return parsed as T;
  } catch {
    return null;
  }
}

function normalizeTeamDomain(raw: string): string {
  return raw.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
}

async function fetchJwksKeys(certsUrl: string, forceRefresh = false): Promise<CfJwk[] | null> {
  const now = Date.now();
  if (!forceRefresh) {
    const cached = jwksCache.get(certsUrl);
    if (cached && now < cached.expiresAt) {
      return cached.keys;
    }
  }

  try {
    const res = await fetch(certsUrl, {
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) {
      return null;
    }
    const json = (await res.json()) as { keys?: unknown };
    if (!json || !Array.isArray(json.keys)) {
      return null;
    }
    const keys = json.keys.filter((k): k is CfJwk => Boolean(k && typeof k === 'object'));
    jwksCache.set(certsUrl, {
      keys,
      expiresAt: now + JWKS_CACHE_TTL_MS,
    });
    return keys;
  } catch {
    return null;
  }
}

async function verifyCfAccessJwtSignature(
  signingInput: string,
  signatureBytes: Uint8Array,
  kid: string,
  normalizedDomain: string,
): Promise<boolean> {
  const certsUrl = `https://${normalizedDomain}/cdn-cgi/access/certs`;

  let keys = await fetchJwksKeys(certsUrl, false);
  let matchedKey = keys?.find((k) => k.kid === kid);

  if (!matchedKey) {
    keys = await fetchJwksKeys(certsUrl, true);
    matchedKey = keys?.find((k) => k.kid === kid);
  }

  if (!matchedKey) {
    return false;
  }

  try {
    const cryptoKey = await crypto.subtle.importKey(
      'jwk',
      {
        ...matchedKey,
        kty: matchedKey.kty ?? 'RSA',
      },
      {
        name: 'RSASSA-PKCS1-v1_5',
        hash: 'SHA-256',
      },
      false,
      ['verify'],
    );
    const inputBytes = new TextEncoder().encode(signingInput);
    const sigCopy = new Uint8Array(signatureBytes.byteLength);
    sigCopy.set(signatureBytes);
    return await crypto.subtle.verify('RSASSA-PKCS1-v1_5', cryptoKey, sigCopy, inputBytes);
  } catch {
    return false;
  }
}

/**
 * Webhook 專用驗證中介層（供 iOS 捷徑使用 Authorization: Bearer <WEBHOOK_SECRET>）。
 */
export function createWebhookAuthMiddleware(
  getConfig: (c: Context) => AppRuntimeConfig,
): MiddlewareHandler {
  return async (c, next) => {
    const config = getConfig(c);
    if (!config.webhookSecret) {
      return c.json({ error: '伺服器尚未設定 WEBHOOK_SECRET' }, 500);
    }

    const authHeader = c.req.header('Authorization') ?? '';
    const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
    const token = match?.[1]?.trim() ?? '';

    if (!token || !(await timingSafeEqualString(token, config.webhookSecret))) {
      return c.json({ error: '無效的 Webhook 驗證權杖 (Bearer Token)' }, 401);
    }

    await next();
  };
}

/**
 * 一般 API 的 Cloudflare Access (Zero Trust) 驗證中介層。
 * 本地開發設定 DEV_BYPASS_AUTH=true 時自動放行。
 */
export function createAccessAuthMiddleware(
  getConfig: (c: Context) => AppRuntimeConfig,
): MiddlewareHandler {
  return async (c, next) => {
    const config = getConfig(c);
    if (config.devBypassAuth) {
      await next();
      return;
    }

    // 1. 原生行動 App 裝置權杖驗證（Authorization: Bearer lf_dev_<token>）
    const authHeader = c.req.header('Authorization')?.trim() ?? '';
    const bearerMatch = /^Bearer\s+(.+)$/i.exec(authHeader);
    const bearerToken = bearerMatch?.[1]?.trim() ?? '';
    if (bearerToken.startsWith(DEVICE_TOKEN_PREFIX)) {
      const db = c.get('db') as DbClient | undefined;
      if (!db) {
        return c.json({ error: '伺服器無法驗證裝置權杖（資料庫連線未就緒）' }, 500);
      }
      const matched = await verifyDeviceToken(db, bearerToken);
      if (!matched) {
        return c.json({ error: '無效或已撤銷的裝置存取權杖，請重新配對裝置' }, 401);
      }
      await next();
      return;
    }

    const rawTeamDomain = config.cfAccessTeamDomain?.trim() ?? '';
    const rawAud = config.cfAccessAud?.trim() ?? '';
    const hasTeamDomain = rawTeamDomain.length > 0;
    const hasAud = rawAud.length > 0;

    if (hasTeamDomain !== hasAud) {
      return c.json(
        {
          error:
            'Cloudflare Access 伺服器組態不完整（須同時設定 CF_ACCESS_TEAM_DOMAIN 與 CF_ACCESS_AUD）',
        },
        500,
      );
    }

    const cfEmail = c.req.header('Cf-Access-Authenticated-User-Email')?.trim();
    const cfJwt = c.req.header('Cf-Access-Jwt-Assertion')?.trim();

    if (!cfJwt) {
      return c.json(
        {
          error: '未通過 Cloudflare Access 驗證（本地開發請於 .env 設定 DEV_BYPASS_AUTH=true）',
        },
        401,
      );
    }

    const parts = cfJwt.split('.');
    if (parts.length !== 3) {
      return c.json({ error: '無效的 Cloudflare Access JWT 格式' }, 401);
    }

    const [headerB64, payloadB64, sigB64] = parts as [string, string, string];
    const header = decodeBase64UrlJson<Record<string, unknown>>(headerB64);
    const payload = decodeBase64UrlJson<Record<string, unknown>>(payloadB64);
    const sigBytes = decodeBase64UrlToBytes(sigB64);

    if (!header || !payload || !sigBytes || sigBytes.byteLength === 0) {
      return c.json({ error: '無效的 Cloudflare Access JWT 結構' }, 401);
    }

    const nowSec = Math.floor(Date.now() / 1000);
    const jwtEmail = typeof payload.email === 'string' ? payload.email.trim() : '';
    const commonName = typeof payload.common_name === 'string' ? payload.common_name.trim() : '';

    if (hasTeamDomain && hasAud) {
      const normalizedDomain = normalizeTeamDomain(rawTeamDomain);
      if (!normalizedDomain) {
        return c.json(
          { error: 'Cloudflare Access 伺服器組態無效（CF_ACCESS_TEAM_DOMAIN 格式錯誤）' },
          500,
        );
      }

      if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid.trim()) {
        return c.json({ error: '無效的 Cloudflare Access JWT 簽章演算法或金鑰識別碼' }, 401);
      }

      const sigOk = await verifyCfAccessJwtSignature(
        `${headerB64}.${payloadB64}`,
        sigBytes,
        header.kid,
        normalizedDomain,
      );
      if (!sigOk) {
        return c.json({ error: 'Cloudflare Access JWT 簽章驗證失敗' }, 401);
      }

      if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp) || payload.exp <= nowSec) {
        return c.json({ error: 'Cloudflare Access JWT 已過期或無效' }, 401);
      }

      if (payload.nbf !== undefined) {
        if (
          typeof payload.nbf !== 'number' ||
          !Number.isFinite(payload.nbf) ||
          payload.nbf > nowSec + CLOCK_SKEW_SECONDS
        ) {
          return c.json({ error: 'Cloudflare Access JWT 尚未生效' }, 401);
        }
      }

      const expectedIss = `https://${normalizedDomain}`;
      if (payload.iss !== expectedIss) {
        return c.json({ error: 'Cloudflare Access JWT 簽發者 (iss) 不符' }, 401);
      }

      const audList = Array.isArray(payload.aud)
        ? payload.aud.filter((a): a is string => typeof a === 'string')
        : typeof payload.aud === 'string'
          ? [payload.aud]
          : [];
      if (!audList.includes(rawAud)) {
        return c.json({ error: 'Cloudflare Access JWT 受眾 (aud) 不符' }, 401);
      }

      if (jwtEmail && cfEmail && jwtEmail.toLowerCase() !== cfEmail.toLowerCase()) {
        return c.json({ error: 'Cloudflare Access 身份標頭與 JWT 不符' }, 401);
      }

      if (!jwtEmail && !commonName) {
        return c.json({ error: 'Cloudflare Access JWT 缺少使用者身份識別' }, 401);
      }

      if (config.allowedEmails.length > 0) {
        const normalized = jwtEmail.toLowerCase();
        if (!normalized || !config.allowedEmails.includes(normalized)) {
          return c.json({ error: '此帳號無權限存取 LedgerFlow' }, 403);
        }
      }

      await next();
      return;
    }

    // 未設定 CF_ACCESS_TEAM_DOMAIN 與 CF_ACCESS_AUD 時的兼容檢查模式
    if (!warnedMissingAccessConfig) {
      warnedMissingAccessConfig = true;
      console.warn(
        '[LedgerFlow Auth] 尚未設定 CF_ACCESS_TEAM_DOMAIN 與 CF_ACCESS_AUD，目前僅執行 JWT 結構與效期檢查；正式環境請同時設定兩者以啟用完整 RS256 JWKS 簽章驗證。',
      );
    }

    if (payload.exp !== undefined) {
      if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp) || payload.exp <= nowSec) {
        return c.json({ error: 'Cloudflare Access JWT 已過期或無效' }, 401);
      }
    }

    if (payload.nbf !== undefined) {
      if (
        typeof payload.nbf !== 'number' ||
        !Number.isFinite(payload.nbf) ||
        payload.nbf > nowSec + CLOCK_SKEW_SECONDS
      ) {
        return c.json({ error: 'Cloudflare Access JWT 尚未生效' }, 401);
      }
    }

    if (jwtEmail && cfEmail && jwtEmail.toLowerCase() !== cfEmail.toLowerCase()) {
      return c.json({ error: 'Cloudflare Access 身份標頭與 JWT 不符' }, 401);
    }

    if (config.allowedEmails.length > 0) {
      const normalized = (jwtEmail || cfEmail || '').toLowerCase();
      if (!normalized || !config.allowedEmails.includes(normalized)) {
        return c.json({ error: '此帳號無權限存取 LedgerFlow' }, 403);
      }
    }

    await next();
  };
}
