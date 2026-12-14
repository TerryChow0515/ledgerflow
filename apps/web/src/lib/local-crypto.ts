/**
 * 本機帳本靜態加密（Encryption at rest）核心。
 * 隨機資料金鑰（DEK）以 App 安全密碼衍生的金鑰（PBKDF2-SHA256 600k → AES-256-GCM）包裹後存於設定檔；
 * 解鎖後 DEK 只以不可匯出的 CryptoKey 駐留記憶體，永不寫入磁碟。
 */
import {
  E2EE_PBKDF2_ITERATIONS,
  base64ToBytes,
  bytesToBase64,
  decryptReceiptBytes,
  decryptText,
  deriveE2eeKey,
  encryptReceiptBytes,
  encryptText,
  generateSaltBase64,
  isE2eeEnvelope,
  type E2eeEnvelope,
} from './drive-e2ee';

export const LOCAL_DATA_LOCKED = 'LOCAL_DATA_LOCKED';
export const LOCAL_CRYPT_CONFIG_KEY = 'ledgerflow-local-crypt-v1';
const DEK_AAD = 'ledgerflow-local-dek';

export interface LocalCryptConfig {
  version: 1;
  iterations: number;
  salt: string;
  wrappedKey: E2eeEnvelope;
  /** 全部既有帳本與收據已完成加密時為 true；為 false 時下次解鎖會重新補完 */
  migrated: boolean;
}

export interface LocalEnvelope {
  lf_local_enc: 1;
  iv: string;
  ct: string;
}

let dek: CryptoKey | null = null;
let encodingSuspended = false;
let configCache: LocalCryptConfig | null | undefined;

function parseConfig(raw: unknown): LocalCryptConfig | null {
  if (!raw || typeof raw !== 'object') return null;
  const v = raw as Partial<LocalCryptConfig>;
  if (
    v.version !== 1 ||
    typeof v.salt !== 'string' ||
    typeof v.iterations !== 'number' ||
    !Number.isInteger(v.iterations) ||
    v.iterations < 100_000 ||
    v.iterations > 5_000_000 ||
    !isE2eeEnvelope(v.wrappedKey)
  ) {
    return null;
  }
  return {
    version: 1,
    iterations: v.iterations,
    salt: v.salt,
    wrappedKey: v.wrappedKey,
    migrated: v.migrated === true,
  };
}

export function parseLocalCryptConfigText(text: string | null): LocalCryptConfig | null {
  if (!text) return null;
  try {
    return parseConfig(JSON.parse(text));
  } catch {
    return null;
  }
}

export function readLocalCryptConfig(): LocalCryptConfig | null {
  if (configCache !== undefined) return configCache;
  let cfg: LocalCryptConfig | null = null;
  if (typeof window !== 'undefined') {
    try {
      cfg = parseLocalCryptConfigText(window.localStorage.getItem(LOCAL_CRYPT_CONFIG_KEY));
    } catch {
      cfg = null;
    }
  }
  configCache = cfg;
  return cfg;
}

/** 同步更新記憶體與 localStorage；呼叫端另負責同步至 Preferences 備份 */
export function storeLocalCryptConfig(cfg: LocalCryptConfig | null): void {
  configCache = cfg;
  if (typeof window === 'undefined') return;
  try {
    if (cfg) window.localStorage.setItem(LOCAL_CRYPT_CONFIG_KEY, JSON.stringify(cfg));
    else window.localStorage.removeItem(LOCAL_CRYPT_CONFIG_KEY);
  } catch {
    // ignore
  }
}

export function resetLocalCryptStateForTesting(): void {
  dek = null;
  encodingSuspended = false;
  configCache = undefined;
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (ev) => {
    if (ev.key === LOCAL_CRYPT_CONFIG_KEY) configCache = undefined;
  });
}

export function isLocalEncryptionEnabled(): boolean {
  return readLocalCryptConfig() !== null;
}

/** 寫入時是否需要加密 */
export function isLocalEncodingActive(): boolean {
  return isLocalEncryptionEnabled() && !encodingSuspended;
}

export function setLocalEncodingSuspended(value: boolean): void {
  encodingSuspended = value;
}

export function isLocalDataUnlocked(): boolean {
  return !isLocalEncryptionEnabled() || dek !== null;
}

export function installLocalDek(key: CryptoKey | null): void {
  dek = key;
}

function requireDek(): CryptoKey {
  if (!dek) throw new Error(LOCAL_DATA_LOCKED);
  return dek;
}

async function importDek(rawBytes: Uint8Array): Promise<CryptoKey> {
  const key = await crypto.subtle.importKey('raw', rawBytes as BufferSource, { name: 'AES-GCM' }, false, [
    'encrypt',
    'decrypt',
  ]);
  rawBytes.fill(0);
  return key;
}

export async function createLocalCryptConfig(
  pin: string,
): Promise<{ config: LocalCryptConfig; key: CryptoKey }> {
  const salt = generateSaltBase64();
  const kek = await deriveE2eeKey(pin, salt, E2EE_PBKDF2_ITERATIONS);
  const raw = new Uint8Array(32);
  crypto.getRandomValues(raw);
  const wrappedKey = await encryptText(kek, bytesToBase64(raw), DEK_AAD);
  const key = await importDek(raw);
  return {
    key,
    config: { version: 1, iterations: E2EE_PBKDF2_ITERATIONS, salt, wrappedKey, migrated: false },
  };
}

/** 密碼錯誤時回傳 null */
export async function unwrapLocalDek(pin: string, config: LocalCryptConfig): Promise<CryptoKey | null> {
  try {
    const kek = await deriveE2eeKey(pin, config.salt, config.iterations);
    const rawB64 = await decryptText(kek, config.wrappedKey, DEK_AAD);
    return await importDek(base64ToBytes(rawB64));
  } catch {
    return null;
  }
}

export function isLocalEnvelope(value: unknown): value is LocalEnvelope {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return v.lf_local_enc === 1 && typeof v.iv === 'string' && typeof v.ct === 'string';
}

export async function sealLocalValue(value: unknown, aad: string): Promise<LocalEnvelope> {
  const env = await encryptText(requireDek(), JSON.stringify(value), aad);
  return { lf_local_enc: 1, iv: env.iv, ct: env.ct };
}

export async function openLocalValue<T>(env: LocalEnvelope, aad: string): Promise<T> {
  const text = await decryptText(requireDek(), { lf_e2ee: 1, iv: env.iv, ct: env.ct }, aad);
  return JSON.parse(text) as T;
}

export async function sealLocalBlob(blob: Blob, contentType: string, aad: string): Promise<Blob> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const sealed = await encryptReceiptBytes(requireDek(), bytes, contentType, aad);
  return new Blob([sealed as BlobPart], { type: 'application/octet-stream' });
}

export async function openLocalBlob(blob: Blob, aad: string): Promise<Blob> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const { data, contentType } = await decryptReceiptBytes(requireDek(), bytes, aad);
  return new Blob([data as BlobPart], { type: contentType });
}
