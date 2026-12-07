import type { DevicePlatform, DeviceTokenDto, PairDeviceResponseDto } from '@ledgerflow/shared';
import type { DbClient } from '../db/types.js';
import { ApiError } from './ledger.js';

export const DEVICE_TOKEN_PREFIX = 'lf_dev_';

interface DeviceTokenRow {
  id: string;
  name: string;
  platform: DevicePlatform;
  token_prefix: string;
  last_used_at: string | Date | null;
  revoked_at: string | Date | null;
  created_at: string | Date;
}

function toIsoString(val: string | Date | null | undefined): string | null {
  if (!val) return null;
  return val instanceof Date ? val.toISOString() : String(val);
}

function mapDeviceRow(row: DeviceTokenRow): DeviceTokenDto {
  return {
    id: row.id,
    name: row.name,
    platform: row.platform,
    tokenPrefix: row.token_prefix,
    lastUsedAt: toIsoString(row.last_used_at),
    revokedAt: toIsoString(row.revoked_at),
    createdAt: toIsoString(row.created_at) ?? new Date().toISOString(),
  };
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, '0');
  }
  return out;
}

export async function sha256Hex(raw: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw));
  return bytesToHex(new Uint8Array(digest));
}

export function generateRawDeviceToken(): string {
  const randomBytes = new Uint8Array(32);
  crypto.getRandomValues(randomBytes);
  return `${DEVICE_TOKEN_PREFIX}${bytesToBase64Url(randomBytes)}`;
}

export function encodePairingCode(apiBaseUrl: string, token: string): string {
  const json = JSON.stringify({ v: 1, apiBaseUrl: apiBaseUrl.replace(/\/+$/, ''), token });
  const bytes = new TextEncoder().encode(json);
  return `LFP1:${bytesToBase64Url(bytes)}`;
}

export async function listDeviceTokens(db: DbClient): Promise<DeviceTokenDto[]> {
  const res = await db.query<DeviceTokenRow>(
    `SELECT id, name, platform, token_prefix, last_used_at, revoked_at, created_at
     FROM device_tokens
     ORDER BY revoked_at IS NOT NULL ASC, created_at DESC`,
  );
  return res.rows.map(mapDeviceRow);
}

export async function pairNewDevice(
  db: DbClient,
  input: { name: string; platform: DevicePlatform },
  apiBaseUrl: string,
): Promise<PairDeviceResponseDto> {
  const rawToken = generateRawDeviceToken();
  const tokenHash = await sha256Hex(rawToken);
  const tokenPrefix = `${rawToken.slice(0, 14)}…${rawToken.slice(-4)}`;

  const res = await db.query<DeviceTokenRow>(
    `INSERT INTO device_tokens (name, platform, token_hash, token_prefix)
     VALUES ($1, $2, $3, $4)
     RETURNING id, name, platform, token_prefix, last_used_at, revoked_at, created_at`,
    [input.name.trim(), input.platform, tokenHash, tokenPrefix],
  );

  const row = res.rows[0];
  if (!row) {
    throw new ApiError(500, '建立裝置配對權杖失敗');
  }

  const normalizedBaseUrl = apiBaseUrl.replace(/\/+$/, '');
  return {
    device: mapDeviceRow(row),
    token: rawToken,
    pairingCode: encodePairingCode(normalizedBaseUrl, rawToken),
    apiBaseUrl: normalizedBaseUrl,
  };
}

export async function revokeDeviceToken(db: DbClient, id: string): Promise<DeviceTokenDto> {
  const res = await db.query<DeviceTokenRow>(
    `UPDATE device_tokens
     SET revoked_at = COALESCE(revoked_at, NOW())
     WHERE id = $1
     RETURNING id, name, platform, token_prefix, last_used_at, revoked_at, created_at`,
    [id],
  );
  const row = res.rows[0];
  if (!row) {
    throw new ApiError(404, '找不到指定的已配對裝置');
  }
  return mapDeviceRow(row);
}

export async function verifyDeviceToken(
  db: DbClient,
  rawToken: string,
): Promise<{ id: string; name: string; platform: DevicePlatform } | null> {
  const trimmed = rawToken.trim();
  if (!trimmed.startsWith(DEVICE_TOKEN_PREFIX) || trimmed.length < 32) {
    return null;
  }

  const tokenHash = await sha256Hex(trimmed);
  const res = await db.query<{ id: string; name: string; platform: DevicePlatform }>(
    `SELECT id, name, platform
     FROM device_tokens
     WHERE token_hash = $1 AND revoked_at IS NULL
     LIMIT 1`,
    [tokenHash],
  );

  const match = res.rows[0];
  if (!match) {
    return null;
  }

  // 非關鍵欄位：更新最後使用時間，避免因極端併發影響主請求
  await db
    .query(
      `UPDATE device_tokens
       SET last_used_at = NOW()
       WHERE id = $1 AND (last_used_at IS NULL OR last_used_at < NOW() - INTERVAL '5 minutes')`,
      [match.id],
    )
    .catch(() => {});

  return match;
}
