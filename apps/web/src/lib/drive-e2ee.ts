/**
 * Google Drive 端對端加密（E2EE）核心：PBKDF2-HMAC-SHA256 (600k) 由同步密碼衍生 AES-256-GCM 金鑰。
 * 同步密碼與金鑰原始位元組永不離開本機；雲端只存 salt 與密文。
 */

export const E2EE_PBKDF2_ITERATIONS = 600_000;
export const E2EE_MIN_PASSPHRASE_LENGTH = 8;

const RECEIPT_MAGIC = new Uint8Array([0x4c, 0x46, 0x45, 0x31]); // "LFE1"
const IV_BYTES = 12;
const VERIFIER_PLAINTEXT = 'ledgerflow-e2ee-ok';
const VERIFIER_AAD = 'ledgerflow-e2ee-verifier';

export interface E2eeCloudMeta {
  version: 1;
  kdf: 'pbkdf2-sha256';
  iterations: number;
  /** base64 salt */
  salt: string;
  /** 以衍生金鑰加密的固定字串，用來驗證同步密碼是否正確 */
  verifier: E2eeEnvelope;
  /** 所有既有雲端檔案已完成加密後為 true；此後拒絕讀取明文帳本以防降級攻擊 */
  enforced: boolean;
}

export interface E2eeEnvelope {
  lf_e2ee: 1;
  iv: string;
  ct: string;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

export function generateSaltBase64(): string {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  return bytesToBase64(salt);
}

export async function deriveE2eeKey(
  passphrase: string,
  saltBase64: string,
  iterations: number = E2EE_PBKDF2_ITERATIONS,
): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(passphrase.normalize('NFKC')) as BufferSource,
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt: base64ToBytes(saltBase64) as BufferSource, iterations },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

async function encryptBytes(key: CryptoKey, plain: Uint8Array, aad: string): Promise<{ iv: Uint8Array; ct: Uint8Array }> {
  const iv = new Uint8Array(IV_BYTES);
  crypto.getRandomValues(iv);
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: iv as BufferSource, additionalData: new TextEncoder().encode(aad) as BufferSource },
    key,
    plain as BufferSource,
  );
  return { iv, ct: new Uint8Array(ct) };
}

async function decryptBytes(key: CryptoKey, iv: Uint8Array, ct: Uint8Array, aad: string): Promise<Uint8Array> {
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: iv as BufferSource, additionalData: new TextEncoder().encode(aad) as BufferSource },
    key,
    ct as BufferSource,
  );
  return new Uint8Array(plain);
}

export async function encryptText(key: CryptoKey, text: string, aad: string): Promise<E2eeEnvelope> {
  const { iv, ct } = await encryptBytes(key, new TextEncoder().encode(text), aad);
  return { lf_e2ee: 1, iv: bytesToBase64(iv), ct: bytesToBase64(ct) };
}

export async function decryptText(key: CryptoKey, envelope: E2eeEnvelope, aad: string): Promise<string> {
  const plain = await decryptBytes(key, base64ToBytes(envelope.iv), base64ToBytes(envelope.ct), aad);
  return new TextDecoder().decode(plain);
}

export function isE2eeEnvelope(value: unknown): value is E2eeEnvelope {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return v.lf_e2ee === 1 && typeof v.iv === 'string' && typeof v.ct === 'string';
}

export function isEncryptedReceiptBytes(bytes: Uint8Array): boolean {
  return bytes.length > RECEIPT_MAGIC.length + IV_BYTES && RECEIPT_MAGIC.every((b, i) => bytes[i] === b);
}

/** 收據二進位格式：MAGIC | IV | AES-GCM( u32 標頭長度 | 標頭 JSON(contentType) | 圖片位元組 ) */
export async function encryptReceiptBytes(
  key: CryptoKey,
  data: Uint8Array,
  contentType: string,
  aad: string,
): Promise<Uint8Array> {
  const header = new TextEncoder().encode(JSON.stringify({ contentType }));
  const plain = new Uint8Array(4 + header.length + data.length);
  new DataView(plain.buffer).setUint32(0, header.length);
  plain.set(header, 4);
  plain.set(data, 4 + header.length);
  const { iv, ct } = await encryptBytes(key, plain, aad);
  const out = new Uint8Array(RECEIPT_MAGIC.length + IV_BYTES + ct.length);
  out.set(RECEIPT_MAGIC, 0);
  out.set(iv, RECEIPT_MAGIC.length);
  out.set(ct, RECEIPT_MAGIC.length + IV_BYTES);
  return out;
}

export async function decryptReceiptBytes(
  key: CryptoKey,
  encrypted: Uint8Array,
  aad: string,
): Promise<{ data: Uint8Array; contentType: string }> {
  const iv = encrypted.subarray(RECEIPT_MAGIC.length, RECEIPT_MAGIC.length + IV_BYTES);
  const ct = encrypted.subarray(RECEIPT_MAGIC.length + IV_BYTES);
  const plain = await decryptBytes(key, iv, ct, aad);
  const headerLen = new DataView(plain.buffer, plain.byteOffset, plain.byteLength).getUint32(0);
  if (headerLen > plain.length - 4) throw new Error('收據加密標頭損毀');
  const header = JSON.parse(new TextDecoder().decode(plain.subarray(4, 4 + headerLen))) as {
    contentType?: string;
  };
  return {
    data: plain.subarray(4 + headerLen),
    contentType: header.contentType || 'application/octet-stream',
  };
}

export async function createE2eeCloudMeta(
  passphrase: string,
): Promise<{ meta: E2eeCloudMeta; key: CryptoKey }> {
  const salt = generateSaltBase64();
  const key = await deriveE2eeKey(passphrase, salt);
  const verifier = await encryptText(key, VERIFIER_PLAINTEXT, VERIFIER_AAD);
  return {
    key,
    meta: {
      version: 1,
      kdf: 'pbkdf2-sha256',
      iterations: E2EE_PBKDF2_ITERATIONS,
      salt,
      verifier,
      enforced: false,
    },
  };
}

export function parseE2eeCloudMeta(value: unknown): E2eeCloudMeta | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Partial<E2eeCloudMeta>;
  if (
    v.version !== 1 ||
    typeof v.salt !== 'string' ||
    typeof v.iterations !== 'number' ||
    !Number.isInteger(v.iterations) ||
    v.iterations < 100_000 ||
    v.iterations > 5_000_000 ||
    !isE2eeEnvelope(v.verifier)
  ) {
    return null;
  }
  return {
    version: 1,
    kdf: 'pbkdf2-sha256',
    iterations: v.iterations,
    salt: v.salt,
    verifier: v.verifier,
    enforced: v.enforced === true,
  };
}

/** 以同步密碼衍生金鑰並驗證；密碼錯誤時回傳 null */
export async function unlockWithPassphrase(
  passphrase: string,
  meta: E2eeCloudMeta,
): Promise<CryptoKey | null> {
  const key = await deriveE2eeKey(passphrase, meta.salt, meta.iterations);
  try {
    const check = await decryptText(key, meta.verifier, VERIFIER_AAD);
    return check === VERIFIER_PLAINTEXT ? key : null;
  } catch {
    return null;
  }
}

// ---- 本機金鑰保存：不可匯出的 CryptoKey 存於 IndexedDB，原始位元組無法被讀出 ----

const KEY_DB = 'ledgerflow-e2ee-v1';
const KEY_STORE = 'keys';
const KEY_ID = 'drive-key';

interface StoredKeyRecord {
  key: CryptoKey;
  salt: string;
}

function openKeyDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(KEY_DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(KEY_STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function withKeyStore<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openKeyDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const req = run(db.transaction(KEY_STORE, mode).objectStore(KEY_STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

export async function loadStoredE2eeKey(): Promise<StoredKeyRecord | null> {
  if (typeof indexedDB === 'undefined') return null;
  try {
    const rec = await withKeyStore<StoredKeyRecord | undefined>('readonly', (s) => s.get(KEY_ID));
    return rec && rec.key && typeof rec.salt === 'string' ? rec : null;
  } catch {
    return null;
  }
}

export async function storeE2eeKey(key: CryptoKey, salt: string): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  try {
    await withKeyStore('readwrite', (s) => s.put({ key, salt } satisfies StoredKeyRecord, KEY_ID));
  } catch {
    // 無法持久化時僅保留於記憶體，下次開啟需重新輸入同步密碼
  }
}

export async function clearStoredE2eeKey(): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  try {
    await withKeyStore('readwrite', (s) => s.delete(KEY_ID));
  } catch {
    // ignore
  }
}
