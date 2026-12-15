import 'fake-indexeddb/auto';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const capMock = vi.hoisted(() => ({
  isNative: false,
  platform: 'web' as 'web' | 'ios' | 'android',
  prefs: new Map<string, string>(),
  secrets: new Map<string, string>(),
  setSecretFails: false,
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: () => capMock.isNative,
    getPlatform: () => (capMock.isNative ? capMock.platform : 'web'),
  },
}));

vi.mock('@capacitor/preferences', () => ({
  Preferences: {
    get: async ({ key }: { key: string }) => ({
      value: capMock.prefs.has(key) ? capMock.prefs.get(key)! : null,
    }),
    set: async ({ key, value }: { key: string; value: string }) => {
      capMock.prefs.set(key, value);
    },
    remove: async ({ key }: { key: string }) => {
      capMock.prefs.delete(key);
    },
  },
}));

vi.mock('@capgo/capacitor-native-biometric', () => ({
  NativeBiometric: {
    getCredentials: async ({ server }: { server: string }) => {
      if (!capMock.secrets.has(server)) throw new Error('Not found');
      return { username: server, password: capMock.secrets.get(server)! };
    },
    setCredentials: async ({ server, password }: { server: string; password: string }) => {
      if (capMock.setSecretFails) throw new Error('Keychain write failed');
      capMock.secrets.set(server, password);
    },
    deleteCredentials: async ({ server }: { server: string }) => {
      capMock.secrets.delete(server);
    },
    isAvailable: async () => ({ isAvailable: capMock.isNative, biometryType: 2 }),
    verifyIdentity: async () => undefined,
  },
}));

const lsMap = new Map<string, string>();
function installMockGlobals() {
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
installMockGlobals();

import {
  E2EE_PBKDF2_ITERATIONS,
  createE2eeCloudMeta,
  decryptReceiptBytes,
  decryptText,
  deriveE2eeKey,
  encryptReceiptBytes,
  encryptText,
  isEncryptedReceiptBytes,
  parseE2eeCloudMeta,
  unlockWithPassphrase,
} from '../src/lib/drive-e2ee';
import {
  LOCAL_CRYPT_CONFIG_KEY,
  LOCAL_DATA_LOCKED,
  createLocalCryptConfig,
  openLocalBlob,
  openLocalValue,
  resetLocalCryptStateForTesting,
  sealLocalBlob,
  sealLocalValue,
} from '../src/lib/local-crypto';
import {
  disableLocalEncryption,
  enableLocalEncryption,
  hydrateLocalCryptConfig,
  isLocalDataUnlocked,
  unlockLocalData,
} from '../src/lib/local-data-encryption';
import {
  clearFailedPinAttempts,
  enableAppLockPin,
  readAppLockRateLimitState,
  verifyAppLockPin,
  type AppLockConfig,
} from '../src/lib/app-lock';
import {
  downloadReceiptFromGoogleDrive,
  enableDriveE2ee,
  signInWithGoogleAndSync,
  signOutGoogleDrive,
  syncWithGoogleDrive,
} from '../src/lib/google-drive';
import {
  getOrCreateShortcutToken,
  isShortcutTokenValid,
  regenerateShortcutToken,
  resolveShortcutAutoEntryUrl,
} from '../src/lib/shortcut-auto-entry';
import {
  hydrateByokAiSettings,
  readByokAiSettingsSync,
  saveByokAiSettings,
  validateByokAiBaseUrl,
} from '../src/lib/byok-ai';
import {
  buildLocalExportFile,
  localCommitJsonRestore,
  localPreviewJsonRestore,
} from '../src/lib/local-engine/vault-data';
import {
  createStarterVault,
  loadVault,
  resetVaultCacheForTesting,
  saveVault,
} from '../src/lib/local-engine/vault-store';
import { localCreateManualTransaction } from '../src/lib/local-engine/vault-core';
import { parseCardRewardsExport } from '../src/lib/card-rewards-io';
import { displayHkd, getSavedPrivacyMode, savePrivacyMode } from '../src/lib/privacy';
import { renderMonthlyReportPages, type MonthlyPdfReportData } from '../src/lib/monthly-pdf-report';
import { buildPdfFromJpegPages } from '../src/lib/pdf-writer';
import { jsonRestorePayloadSchema } from '@ledgerflow/shared';

function readRawVault(ledgerId = 'main'): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('ledgerflow-vault-v3', 1);
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const getReq = req.result.transaction('vault', 'readonly').objectStore('vault').get(ledgerId);
      getReq.onsuccess = () => resolve(getReq.result);
      getReq.onerror = () => reject(getReq.error);
    };
  });
}

describe('R1 資料安全審計（Data Security Audit）', () => {
  beforeEach(async () => {
    installMockGlobals();
    lsMap.clear();
    capMock.isNative = false;
    capMock.platform = 'web';
    capMock.prefs.clear();
    capMock.secrets.clear();
    capMock.setSecretFails = false;
    clearFailedPinAttempts();
    resetLocalCryptStateForTesting();
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(), { silentSync: true, bumpRevision: false });
  });

  afterEach(async () => {
    await signOutGoogleDrive().catch(() => undefined);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    installMockGlobals();
  });

  describe('1. Google Drive E2EE', () => {
    it('PBKDF2 600k 迭代 + NFKC 正規化 + AES-256-GCM 不可匯出金鑰', async () => {
      expect(E2EE_PBKDF2_ITERATIONS).toBe(600_000);
      const { meta, key } = await createE2eeCloudMeta('ＡＢＣ１２３４５');
      expect(key.extractable).toBe(false);
      await expect(crypto.subtle.exportKey('raw', key)).rejects.toThrow();

      // 半形等價字串經 NFKC 正規化後應可解鎖同一 meta
      const unlocked = await unlockWithPassphrase('ABC12345', meta);
      expect(unlocked).not.toBeNull();
      expect(unlocked!.extractable).toBe(false);

      const directKey = await deriveE2eeKey('ABC12345', meta.salt, E2EE_PBKDF2_ITERATIONS);
      expect(directKey.extractable).toBe(false);
    });

    it('AAD 檔名綁定防置換，LFE1 收據標頭損毀／截斷／密文竄改必拋錯', async () => {
      const { key } = await createE2eeCloudMeta('strong-passphrase-1');
      const env = await encryptText(key, '{"secret":1}', 'vault-main.json');
      await expect(decryptText(key, env, 'vault-other.json')).rejects.toThrow();

      const sealed = await encryptReceiptBytes(
        key,
        new Uint8Array([10, 20, 30, 40]),
        'image/jpeg',
        'lf_rcpt__r1',
      );
      expect(isEncryptedReceiptBytes(sealed)).toBe(true);
      // 截斷至 <= 16 bytes
      expect(isEncryptedReceiptBytes(sealed.subarray(0, 16))).toBe(false);
      await expect(decryptReceiptBytes(key, sealed.subarray(0, 16), 'lf_rcpt__r1')).rejects.toThrow();

      // 竄改密文（或使用不同 AAD）必拋錯
      const tampered = sealed.slice();
      tampered[tampered.length - 1] ^= 0xff;
      await expect(decryptReceiptBytes(key, tampered, 'lf_rcpt__r1')).rejects.toThrow();
      await expect(decryptReceiptBytes(key, sealed, 'lf_rcpt__other')).rejects.toThrow();

      // 合法密文但偽造超大 headerLen（> plain.length - 4）時拋出標頭損毀錯誤
      const forgedPlain = new Uint8Array(12);
      new DataView(forgedPlain.buffer).setUint32(0, 9999);
      const iv = new Uint8Array(12);
      const ct = new Uint8Array(
        await crypto.subtle.encrypt(
          { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode('lf_rcpt__forged') },
          key,
          forgedPlain,
        ),
      );
      const forgedBytes = new Uint8Array(4 + 12 + ct.length);
      forgedBytes.set([0x4c, 0x46, 0x45, 0x31], 0);
      forgedBytes.set(iv, 4);
      forgedBytes.set(ct, 16);
      await expect(decryptReceiptBytes(key, forgedBytes, 'lf_rcpt__forged')).rejects.toThrow(
        '收據加密標頭損毀',
      );
    });

    it('parseE2eeCloudMeta 拒絕迭代 < 100,000 或 > 5,000,000', async () => {
      const { meta } = await createE2eeCloudMeta('strong-passphrase-1');
      expect(parseE2eeCloudMeta({ ...meta, iterations: 99_999 })).toBeNull();
      expect(parseE2eeCloudMeta({ ...meta, iterations: 5_000_001 })).toBeNull();
      expect(parseE2eeCloudMeta({ ...meta, iterations: 600_000.5 })).toBeNull();
      expect(parseE2eeCloudMeta({ ...meta, iterations: 100_000 })).not.toBeNull();
    });

    it('enforced: true 拒絕明文帳本與明文收據降級攻擊', async () => {
      const { meta } = await createE2eeCloudMeta('strong-passphrase-1');
      const enforcedMeta = { ...meta, enforced: true };

      const win = globalThis.window as unknown as Record<string, unknown>;
      win.google = {
        accounts: {
          oauth2: {
            initTokenClient: (cfg: { callback: (r: { access_token: string; expires_in: number }) => void }) => ({
              requestAccessToken: () => cfg.callback({ access_token: 'tok-e2ee', expires_in: 3600 }),
            }),
          },
        },
      };

      // 先正常登入並建立雲端已強制加密的狀態
      let e2eeUnlocked = false;
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL) => {
          const url = String(input);
          if (url.includes('userinfo')) {
            return new Response(
              JSON.stringify({ sub: 'sub-1', email: 'u@example.com', name: 'U' }),
              { status: 200 },
            );
          }
          if (url.includes('/drive/v3/files?') && url.includes('ledgerflow-e2ee-meta-v1.json')) {
            return new Response(
              JSON.stringify({ files: [{ id: 'meta-1' }] }),
              { status: 200 },
            );
          }
          if (url.includes('/files/meta-1?alt=media')) {
            return new Response(JSON.stringify(enforcedMeta), { status: 200 });
          }
          if (url.includes('/drive/v3/files?') && url.includes('ledgerflow-vault-v3.json')) {
            return new Response(
              JSON.stringify({ files: [{ id: 'vault-1' }] }),
              { status: 200 },
            );
          }
          if (url.includes('/files/vault-1?alt=media')) {
            // 攻擊者竄改為明文帳本（無 E2EE envelope）
            return new Response(JSON.stringify(createStarterVault()), { status: 200 });
          }
          if (url.includes('/drive/v3/files?') && url.includes('lf_rcpt__')) {
            return new Response(
              JSON.stringify({ files: [{ id: 'rcpt-1' }] }),
              { status: 200 },
            );
          }
          if (url.includes('/files/rcpt-1?alt=media')) {
            // 明文收據 bytes（無 LFE1 標頭）
            return new Response(new Uint8Array([0xff, 0xd8, 0xff]), {
              status: 200,
              headers: { 'Content-Type': 'image/jpeg' },
            });
          }
          if (url.includes('/drive/v3/files?spaces=appDataFolder&pageSize=1000')) {
            return new Response(
              JSON.stringify({
                files: [{ id: 'corrupt-1', name: 'corrupt-vault.json', mimeType: 'application/json' }],
              }),
              { status: 200 },
            );
          }
          if (url.includes('/files/corrupt-1?alt=media')) {
            return new Response('server error', { status: 500 });
          }
          return new Response(JSON.stringify({ files: [] }), { status: 200 });
        }),
      );

      // 首次登入遇到雲端已有 E2EE meta -> 進入 needs_passphrase
      const snap1 = await signInWithGoogleAndSync();
      expect(snap1.status).toBe('needs_passphrase');

      // 解鎖後讀取被降級為明文的雲端帳本與收據 -> 必拒絕
      const { unlockDriveE2ee } = await import('../src/lib/google-drive');
      const snap2 = await unlockDriveE2ee('strong-passphrase-1').then(
        () => syncWithGoogleDrive(),
        () => syncWithGoogleDrive(),
      );
      e2eeUnlocked = snap2.e2ee === 'unlocked';
      expect(e2eeUnlocked).toBe(true);
      expect(snap2.status).toBe('error');
      expect(snap2.lastError).toContain('雲端檔案未加密');

      const plainReceipt = await downloadReceiptFromGoogleDrive('receipts/plain-attack.jpg');
      expect(plainReceipt).toBeNull();

      // disableDriveE2ee 若雲端解密遷移失敗，必拋錯並保留加密狀態
      const { disableDriveE2ee } = await import('../src/lib/google-drive');
      await expect(disableDriveE2ee()).rejects.toThrow('無法還原為明文，已保留加密狀態');
    });

    it('[v4.2 FIX: AUD-R1-01/02] enableDriveE2ee 部分失敗必回滾中止；findDriveFileByName 正確轉義反斜線與單引號', async () => {
      const win = globalThis.window as unknown as Record<string, unknown>;
      win.google = {
        accounts: {
          oauth2: {
            initTokenClient: (cfg: { callback: (r: { access_token: string; expires_in: number }) => void }) => ({
              requestAccessToken: () => cfg.callback({ access_token: 'tok-probe', expires_in: 3600 }),
            }),
          },
        },
      };

      const uploadedMetaBodies: Array<Record<string, unknown>> = [];
      const driveQueries: string[] = [];
      let metaUploaded = false;
      let metaDeleted = false;

      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL, init?: RequestInit) => {
          const url = String(input);
          if (url.includes('userinfo')) {
            return new Response(
              JSON.stringify({ sub: 'sub-2', email: 'p@example.com', name: 'P' }),
              { status: 200 },
            );
          }
          if (init?.method === 'DELETE' && url.includes('/files/created-id-1')) {
            metaDeleted = true;
            metaUploaded = false;
            return new Response('', { status: 204 });
          }
          if (url.includes('/drive/v3/files?') && url.includes('q=')) {
            driveQueries.push(decodeURIComponent(url.split('q=')[1]!));
            if (url.includes('ledgerflow-e2ee-meta-v1.json') && metaUploaded) {
              return new Response(JSON.stringify({ files: [{ id: 'meta-file-1' }] }), { status: 200 });
            }
            return new Response(JSON.stringify({ files: [] }), { status: 200 });
          }
          if (url.includes('/files/meta-file-1?alt=media')) {
            return new Response(JSON.stringify(uploadedMetaBodies[0]), { status: 200 });
          }
          if (url.includes('/drive/v3/files?spaces=appDataFolder&pageSize=1000')) {
            return new Response(
              JSON.stringify({
                files: [{ id: 'broken-file', name: 'old-vault.json', mimeType: 'application/json' }],
              }),
              { status: 200 },
            );
          }
          if (url.includes('/files/broken-file?alt=media')) {
            // 模擬其中一個雲端檔案遷移失敗（HTTP 500）
            return new Response('server error', { status: 500 });
          }
          if (url.includes('uploadType=multipart') && init?.method === 'POST') {
            const bodyStr = String(init.body ?? '');
            if (bodyStr.includes('ledgerflow-e2ee-meta-v1.json')) {
              metaUploaded = true;
              const parts = bodyStr.split(/\r?\n\r?\n/);
              for (const part of parts) {
                const trimmed = part.split(/\r?\n--/)[0]?.trim() ?? '';
                if (trimmed.startsWith('{') && trimmed.includes('"enforced"')) {
                  uploadedMetaBodies.push(JSON.parse(trimmed));
                }
              }
            }
            return new Response(JSON.stringify({ id: 'created-id-1' }), { status: 200 });
          }
          return new Response(JSON.stringify({ id: 'ok-1' }), { status: 200 });
        }),
      );

      await signInWithGoogleAndSync();
      await expect(enableDriveE2ee('passphrase-8chars')).rejects.toThrow('無法完成加密遷移');
      expect(metaDeleted).toBe(true);

      // findDriveFileByName 必須同時轉義 \ 與 '
      await downloadReceiptFromGoogleDrive("bad\\name'");
      const rcptQuery = driveQueries.find((q) => q.includes('lf_rcpt__bad'));
      expect(rcptQuery).toBe("name='lf_rcpt__bad\\\\name\\'' and trashed=false");
    });
  });

  describe('2. 本機 PIN 靜態加密 & App Lock', () => {
    it('DEK 不可匯出、AAD 隔離、鎖定絕不覆寫密文、Preferences 還原與停用必重驗 PIN', async () => {
      const { key, config } = await createLocalCryptConfig('2468');
      expect(key.extractable).toBe(false);
      expect(config.iterations).toBe(600_000);

      await enableLocalEncryption('2468');
      const env = await sealLocalValue({ secret: 42 }, 'vault:main');
      await expect(openLocalValue(env, 'vault:other')).rejects.toThrow();

      const sealedBlob = await sealLocalBlob(
        new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }),
        'image/png',
        'receipt:r-a',
      );
      await expect(openLocalBlob(sealedBlob, 'receipt:r-b')).rejects.toThrow();

      // 模擬重啟：金鑰清空，載入必拋 LOCAL_DATA_LOCKED 且不覆寫磁碟密文
      resetLocalCryptStateForTesting();
      resetVaultCacheForTesting();
      expect(isLocalDataUnlocked()).toBe(false);
      await expect(loadVault()).rejects.toThrow(LOCAL_DATA_LOCKED);
      const rawBefore = (await readRawVault('main')) as Record<string, unknown>;
      expect(rawBefore && 'lf_local_enc' in rawBefore).toBe(true);

      // localStorage 被清除時，hydrateLocalCryptConfig 從 nativePrefs 還原加密設定
      capMock.isNative = true;
      capMock.platform = 'ios';
      capMock.prefs.set(LOCAL_CRYPT_CONFIG_KEY, lsMap.get(LOCAL_CRYPT_CONFIG_KEY)!);
      lsMap.delete(LOCAL_CRYPT_CONFIG_KEY);
      resetLocalCryptStateForTesting();
      await hydrateLocalCryptConfig();
      expect(lsMap.has(LOCAL_CRYPT_CONFIG_KEY)).toBe(true);

      // 解鎖後，停用仍必須重驗正確 PIN
      expect(await unlockLocalData('2468')).toBe(true);
      await expect(disableLocalEncryption('9999')).rejects.toThrow('密碼不正確');
      await disableLocalEncryption('2468');
    }, 30_000);

    it('app-lock.ts PIN 格式限制、600k 迭代、5/7/9 次鎖定與舊版自動升級', async () => {
      await expect(enableAppLockPin('123')).rejects.toThrow('4 至 6 位數字');
      await expect(enableAppLockPin('1234567')).rejects.toThrow();
      await expect(enableAppLockPin('abcd')).rejects.toThrow();

      const cfg = await enableAppLockPin('135790');
      expect(cfg.kdf).toBe('pbkdf2-v3');
      expect(await verifyAppLockPin('135790', cfg)).toBe(true);

      // 5 次失敗鎖定 30s，第 6 次在鎖定期內即使輸入正確 PIN 亦拒絕
      for (let i = 0; i < 4; i++) {
        expect(await verifyAppLockPin('000000', cfg)).toBe(false);
      }
      expect(readAppLockRateLimitState().lockedUntilMs).toBe(0);
      expect(await verifyAppLockPin('000000', cfg)).toBe(false);
      const rl5 = readAppLockRateLimitState();
      expect(rl5.failedAttempts).toBe(5);
      expect(rl5.lockedUntilMs).toBeGreaterThan(Date.now() + 20_000);
      expect(await verifyAppLockPin('135790', cfg)).toBe(false);

      // 驗證 7 次 (60s) 與 9 次 (300s) 階梯鎖定
      clearFailedPinAttempts();
      lsMap.set(
        'ledgerflow-app-lock-fail-v1',
        JSON.stringify({ failedAttempts: 6, lockedUntilMs: 0 }),
      );
      await verifyAppLockPin('000000', cfg);
      expect(readAppLockRateLimitState().lockedUntilMs).toBeGreaterThan(Date.now() + 50_000);

      clearFailedPinAttempts();
      lsMap.set(
        'ledgerflow-app-lock-fail-v1',
        JSON.stringify({ failedAttempts: 8, lockedUntilMs: 0 }),
      );
      await verifyAppLockPin('000000', cfg);
      expect(readAppLockRateLimitState().lockedUntilMs).toBeGreaterThan(Date.now() + 250_000);

      // 舊版 sha256-v1 驗證通過後自動無縫升級至 pbkdf2-v3
      clearFailedPinAttempts();
      const salt = 'legacy-salt-hex';
      const legacyDigest = await crypto.subtle.digest(
        'SHA-256',
        new TextEncoder().encode(`${salt}:2580`),
      );
      const legacyHex = Array.from(new Uint8Array(legacyDigest))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
      const legacyCfg: AppLockConfig = {
        enabled: true,
        pinHash: legacyHex,
        pinSalt: salt,
        kdf: 'sha256-v1',
        preferBiometric: false,
        autoLockAfterSec: 60,
      };
      expect(await verifyAppLockPin('2580', legacyCfg)).toBe(true);
      await new Promise((r) => setTimeout(r, 50));
      const upgraded = JSON.parse(lsMap.get('ledgerflow-app-lock-v1')!) as AppLockConfig;
      expect(upgraded.kdf).toBe('pbkdf2-v3');
      expect(upgraded.pinSalt).not.toBe(salt);

      // 舊版 pbkdf2-v2 (100k 迭代) 驗證通過後同樣自動升級至 pbkdf2-v3 (600k)
      const v2Salt = 'legacy-v2-salt';
      const v2Mat = await crypto.subtle.importKey(
        'raw',
        new TextEncoder().encode('3690'),
        'PBKDF2',
        false,
        ['deriveBits'],
      );
      const v2Bits = await crypto.subtle.deriveBits(
        { name: 'PBKDF2', hash: 'SHA-256', salt: new TextEncoder().encode(v2Salt), iterations: 100_000 },
        v2Mat,
        256,
      );
      const v2Hex = Array.from(new Uint8Array(v2Bits))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
      const v2Cfg: AppLockConfig = {
        enabled: true,
        pinHash: v2Hex,
        pinSalt: v2Salt,
        kdf: 'pbkdf2-v2',
        preferBiometric: false,
        autoLockAfterSec: 60,
      };
      expect(await verifyAppLockPin('3690', v2Cfg)).toBe(true);
      await new Promise((r) => setTimeout(r, 50));
      const upgradedFromV2 = JSON.parse(lsMap.get('ledgerflow-app-lock-v1')!) as AppLockConfig;
      expect(upgradedFromV2.kdf).toBe('pbkdf2-v3');
      expect(upgradedFromV2.pinSalt).not.toBe(v2Salt);
    }, 30_000);

    it('[v4.2 FIX: AUD-R1-03/04] enableLocalEncryption 嚴格驗證 PIN 格式；清除 localStorage 無法繞過 App Lock 鎖定', async () => {
      await expect(enableLocalEncryption('')).rejects.toThrow('4 至 8 位數字密碼');
      await expect(enableLocalEncryption('abc')).rejects.toThrow('4 至 8 位數字密碼');

      const cfg = await enableAppLockPin('4321');
      lsMap.set(
        'ledgerflow-app-lock-fail-v1',
        JSON.stringify({ failedAttempts: 9, lockedUntilMs: Date.now() + 300_000 }),
      );
      expect(await verifyAppLockPin('4321', cfg)).toBe(false);
      // 清除 localStorage 後記憶體與 nativePrefs 鎖定仍有效，無法繞過 300s 鎖定
      lsMap.delete('ledgerflow-app-lock-fail-v1');
      expect(await verifyAppLockPin('4321', cfg)).toBe(false);
      clearFailedPinAttempts();
      expect(await verifyAppLockPin('4321', cfg)).toBe(true);
    }, 30_000);
  });

  describe('3. CSP 與靜態頁設定', () => {
    it('[v4.2 FIX: AUD-R1-05] 驗證 vite.config.ts 與靜態頁 privacy.html/terms.html 均具嚴格 CSP', () => {
      const webRoot = path.resolve(__dirname, '..');
      const viteConfig = fs.readFileSync(path.join(webRoot, 'vite.config.ts'), 'utf8');
      const indexHtml = fs.readFileSync(path.join(webRoot, 'index.html'), 'utf8');
      const privacyHtml = fs.readFileSync(path.join(webRoot, 'public/privacy.html'), 'utf8');
      const termsHtml = fs.readFileSync(path.join(webRoot, 'public/terms.html'), 'utf8');

      expect(viteConfig).toContain("default-src 'self'");
      expect(viteConfig).toContain("object-src 'none'");
      expect(viteConfig).toContain("base-uri 'none'");
      expect(viteConfig).toContain("form-action 'none'");
      expect(viteConfig).toContain('frame-src https://accounts.google.com');
      expect(viteConfig).toContain("http-equiv': 'Content-Security-Policy'");
      expect(indexHtml).not.toContain('http-equiv="Content-Security-Policy"'); // 由建置期注入
      expect(privacyHtml).toContain('Content-Security-Policy');
      expect(privacyHtml).toContain("default-src 'none'");
      expect(termsHtml).toContain('Content-Security-Policy');
      expect(termsHtml).toContain("default-src 'none'");
    });
  });

  describe('4. iOS 捷徑 ?auto=1&token= 防護', () => {
    it('缺漏或錯誤 token 一律回傳 needs_confirmation；有效 token 方入帳且清洗 dedupe', async () => {
      const token = getOrCreateShortcutToken();
      expect(token.length).toBeGreaterThanOrEqual(24);
      expect(isShortcutTokenValid(token)).toBe(true);
      expect(isShortcutTokenValid('wrong-token')).toBe(false);

      const missingToken = await resolveShortcutAutoEntryUrl(
        '?auto=1&merchant=EvilStore&amount=888&card=信用卡',
      );
      expect(missingToken?.mode).toBe('needs_confirmation');
      expect((await loadVault()).entries).toHaveLength(0);

      const wrongToken = await resolveShortcutAutoEntryUrl(
        '?auto=1&token=forged123456&merchant=EvilStore&amount=888',
      );
      expect(wrongToken?.mode).toBe('needs_confirmation');
      expect((await loadVault()).entries).toHaveLength(0);

      const validRes = await resolveShortcutAutoEntryUrl(
        `?auto=1&token=${token}&merchant=譚仔&amount=55&dedupe=ab!!c@12345678`,
      );
      expect(validRes?.mode).toBe('committed');
      const vaultAfter = await loadVault();
      expect(vaultAfter.entries).toHaveLength(1);
      expect(Object.keys(vaultAfter.dedupeKeys)[0]).toBe('abc12345678');

      const regenerated = regenerateShortcutToken();
      expect(regenerated).not.toBe(token);
      expect(isShortcutTokenValid(token)).toBe(false);
      expect(isShortcutTokenValid(regenerated)).toBe(true);
    });

    it('[v4.2 FIX: AUD-R1-06/07] 非瀏覽器環境拋錯阻擋；resolveShortcutDraft 自動裁切超長 merchantName/note', async () => {
      vi.stubGlobal('window', undefined);
      expect(() => getOrCreateShortcutToken()).toThrow('無法產生捷徑權杖');

      // 恢復瀏覽器環境
      installMockGlobals();
      const token = getOrCreateShortcutToken();
      const longMerchant = 'M'.repeat(150);
      const longNote = 'N'.repeat(280);

      const unauth = await resolveShortcutAutoEntryUrl(
        `?auto=1&merchant=${longMerchant}&amount=10&note=${longNote}`,
      );
      expect(unauth?.mode).toBe('needs_confirmation');
      if (unauth?.mode === 'needs_confirmation') {
        expect(unauth.draft.merchantName).toHaveLength(120);
        expect(unauth.draft.note).toHaveLength(240);
      }

      const authRes = await resolveShortcutAutoEntryUrl(
        `?auto=1&token=${token}&merchant=${longMerchant}&amount=10&note=${longNote}`,
      );
      expect(authRes?.mode).toBe('committed');
      if (authRes?.mode === 'committed') {
        expect(authRes.result.merchantName).toHaveLength(120);
      }
    });
  });

  describe('5. BYOK AI HTTPS 與 Keychain', () => {
    it('validateByokAiBaseUrl 阻擋明文 http 及危險 protocol 與子網域欺騙', () => {
      expect(validateByokAiBaseUrl('https://api.openai.com/v1')).toBe('https://api.openai.com/v1');
      expect(validateByokAiBaseUrl('http://localhost:11434/v1')).toBe('http://localhost:11434/v1');
      expect(validateByokAiBaseUrl('http://127.0.0.1:8080/v1')).toBe('http://127.0.0.1:8080/v1');

      expect(() => validateByokAiBaseUrl('http://api.openai.com/v1')).toThrow();
      expect(() => validateByokAiBaseUrl('http://localhost.evil.com/v1')).toThrow();
      expect(() => validateByokAiBaseUrl('http://127.0.0.1.evil.com/v1')).toThrow();
      expect(() => validateByokAiBaseUrl('javascript:alert(1)')).toThrow();
      expect(() => validateByokAiBaseUrl('file:///etc/passwd')).toThrow();
      expect(() => validateByokAiBaseUrl('data:text/plain,abc')).toThrow();
    });

    it('原生環境使用 Keychain 保存金鑰、自動搬遷舊明文、無設定時清除殘留 Keychain', async () => {
      capMock.isNative = true;
      capMock.platform = 'ios';

      await saveByokAiSettings({
        provider: 'openrouter',
        apiKey: 'sk-secret-keychain',
        model: 'google/gemini-2.0-flash-exp:free',
        baseUrl: 'https://openrouter.ai/api/v1/chat/completions',
      });

      const storedRaw = capMock.prefs.get('ledgerflow-byok-ai-v3')!;
      const storedJson = JSON.parse(storedRaw) as Record<string, unknown>;
      expect(storedJson.keychain).toBe(true);
      expect(storedJson.apiKey).toBeUndefined();
      expect(storedRaw).not.toContain('sk-secret-keychain');
      expect(capMock.secrets.get('hk.ledgerflow.app.secret.byok-api-key')).toBe('sk-secret-keychain');

      // 舊版明文自動搬遷至 Keychain
      capMock.secrets.clear();
      capMock.prefs.set(
        'ledgerflow-byok-ai-v3',
        JSON.stringify({
          provider: 'gemini',
          apiKey: 'AIza-legacy-plain',
          model: 'gemini-3.8-flash',
          baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        }),
      );
      const migrated = await hydrateByokAiSettings();
      expect(migrated?.apiKey).toBe('AIza-legacy-plain');
      expect(capMock.secrets.get('hk.ledgerflow.app.secret.byok-api-key')).toBe('AIza-legacy-plain');
      expect(capMock.prefs.get('ledgerflow-byok-ai-v3')).not.toContain('AIza-legacy-plain');

      // 刪除設定檔後啟動，殘留 Keychain 必被清除
      capMock.prefs.delete('ledgerflow-byok-ai-v3');
      lsMap.delete('ledgerflow-byok-ai-v3');
      const afterReset = await hydrateByokAiSettings();
      expect(afterReset).toBeNull();
      expect(capMock.secrets.has('hk.ledgerflow.app.secret.byok-api-key')).toBe(false);
    });

    it('[v4.2 FIX: AUD-R1-08/09] Web 支援 sessionOnly 與本機加密封裝 API Key；validateByokAiBaseUrl 支援 [::1] 並拒絕 userinfo', async () => {
      capMock.isNative = false;
      // 1. sessionOnly 模式絕不把明文 API Key 寫入 localStorage
      await saveByokAiSettings({
        provider: 'custom',
        apiKey: 'sk-session-only',
        model: 'gpt-4o-mini',
        baseUrl: 'https://api.openai.com/v1/chat/completions',
        sessionOnly: true,
      });
      expect(lsMap.get('ledgerflow-byok-ai-v3')).not.toContain('sk-session-only');
      expect(readByokAiSettingsSync()?.apiKey).toBe('sk-session-only');

      // 2. 啟用本機 PIN 加密後，Web 端自動將 API Key 封裝為 AES-GCM 密文而非明文
      await enableLocalEncryption('2468');
      await saveByokAiSettings({
        provider: 'custom',
        apiKey: 'sk-web-encrypted',
        model: 'gpt-4o-mini',
        baseUrl: 'https://api.openai.com/v1/chat/completions',
      });
      expect(lsMap.get('ledgerflow-byok-ai-v3')).not.toContain('sk-web-encrypted');
      expect(lsMap.get('ledgerflow-byok-ai-v3')).toContain('lf_local_enc');
      expect(readByokAiSettingsSync()?.apiKey).toBe('sk-web-encrypted');
      await disableLocalEncryption('2468');

      // 3. validateByokAiBaseUrl 支援 [::1] 並拒絕含 userinfo 憑證之 URL
      expect(validateByokAiBaseUrl('http://[::1]:11434/v1')).toBe('http://[::1]:11434/v1');
      expect(() => validateByokAiBaseUrl('https://user:pass@api.openai.com/v1')).toThrow('userinfo');
    }, 30_000);
  });

  describe('6. CSV 公式注入 & JSON／回贈匯入驗證', () => {
    it('csvCell 轉義 = + - @ \\t \\r 及前導空白與換行組合', async () => {
      const vault = await loadVault();
      const cash = vault.accounts.find((a) => a.name === '現金')!;
      const food = vault.accounts.find((a) => a.name === '餐飲')!;

      const payloads = [
        '=CMD("calc")',
        '+1+1',
        '-2+3',
        '@SUM(1,2)',
        '\t=1+1',
        '\r=1+1',
        '  =HYPERLINK("http://evil")',
        '\n=1+1',
        'Quote "Test"',
      ];
      for (const p of payloads) {
        await localCreateManualTransaction({
          txKind: 'expense',
          merchantName: p,
          amountCents: 1_000,
          accountId: cash.id,
          expenseAccountId: food.id,
          originalCurrency: 'HKD',
          fxRate: 1,
          excludeFromBudget: false,
          isRecurring: false,
          note: p,
        });
      }

      // manualTransactionSchema 會自動 .trim() 去除前導空白與控制字元後再寫入，匯出時仍會加上單引號防公式注入
      const exportedTrimmed = await buildLocalExportFile('csv', 'all');
      const csvTrimmedText = await exportedTrimmed.blob.text();
      expect(csvTrimmedText).toContain(`"'=CMD(""calc"")"`);
      expect(csvTrimmedText).toContain(`"'+1+1"`);
      expect(csvTrimmedText).toContain(`"'-2+3"`);
      expect(csvTrimmedText).toContain(`"'@SUM(1,2)"`);
      expect(csvTrimmedText).toContain(`"'=1+1"`);
      expect(csvTrimmedText).toContain(`"'=HYPERLINK(""http://evil"")"`);
      expect(csvTrimmedText).toContain(`"Quote ""Test"""`);

      // 直接驗證底層 csvCell 面對未經 trim 之帳本資料（如匯入／同步舊紀錄含前導 \t \r \n 或空白）同樣正確加單引號防護
      const rawVault = await loadVault();
      rawVault.entries[0]!.merchantName = '\t=1+1';
      rawVault.entries[0]!.note = '\r=1+1';
      rawVault.entries[1]!.merchantName = '  =HYPERLINK("http://evil")';
      rawVault.entries[1]!.note = '\n=1+1';
      await saveVault(rawVault, { silentSync: true });

      const exportedRaw = await buildLocalExportFile('csv', 'all');
      const csvRawText = await exportedRaw.blob.text();
      expect(csvRawText).toContain(`"'\t=1+1"`);
      expect(csvRawText).toContain(`"'\r=1+1"`);
      expect(csvRawText).toContain(`"'  =HYPERLINK(""http://evil"")"`);
      expect(csvRawText).toContain(`"'\n=1+1"`);
    });

    it('localCommitJsonRestore 拒絕非法版本/scope/孤立帳戶，強制重算餘額並清空 dedupeKeys', async () => {
      const vault = await loadVault();
      const cash = vault.accounts.find((a) => a.name === '現金')!;
      const food = vault.accounts.find((a) => a.name === '餐飲')!;
      await localCreateManualTransaction({
        txKind: 'expense',
        merchantName: 'Valid Coffee',
        amountCents: 3_500,
        accountId: cash.id,
        expenseAccountId: food.id,
        originalCurrency: 'HKD',
        fxRate: 1,
        excludeFromBudget: false,
        isRecurring: false,
        clientDedupeKey: 'dedupe_key_1234',
      });
      const exported = JSON.parse(await (await buildLocalExportFile('json', 'all')).blob.text());

      await expect(localPreviewJsonRestore({ ...exported, version: '9.9' })).rejects.toThrow();
      await expect(localCommitJsonRestore({ ...exported, scope: 'cycle' })).rejects.toThrow();

      const orphanPayload = structuredClone(exported);
      orphanPayload.entries[0].lines[0].accountId = '00000000-0000-4000-8000-000000000999';
      await expect(localCommitJsonRestore(orphanPayload)).rejects.toThrow('不存在的帳戶 ID');

      // 竄改帳面餘額 9999999，還原時應強制重算為實際分錄總和 (-3500) 且 dedupeKeys 清空
      const tamperedBal = structuredClone(exported);
      tamperedBal.accounts.find((a: { id: string }) => a.id === cash.id).balanceCents = 9_999_999;
      await localCommitJsonRestore(tamperedBal);
      const restored = await loadVault();
      expect(restored.accounts.find((a) => a.id === cash.id)?.balanceCents).toBe(-3_500);
      expect(restored.dedupeKeys).toEqual({});
    });

    it('card-rewards-io 拒絕 __proto__、超額卡數／分類數及越界 bps／cap', () => {
      const baseCard = {
        cardName: 'Test Card',
        baseRateBps: 100,
        categoryRatesBps: {},
        monthlyRewardCapCents: null,
      };
      const wrap = (cards: unknown[]) => ({
        format: 'ledgerflow-card-rewards',
        version: 1,
        exportedAt: new Date().toISOString(),
        cards,
      });

      const protoObj = JSON.parse('{"__proto__": 400}');
      expect(() =>
        parseCardRewardsExport(wrap([{ ...baseCard, categoryRatesBps: protoObj }])),
      ).toThrow('無效分類名稱');
      expect(() =>
        parseCardRewardsExport(wrap(Array.from({ length: 101 }, () => ({ ...baseCard })))),
      ).toThrow('100 張');

      const tooManyCats: Record<string, number> = {};
      for (let i = 0; i < 101; i++) tooManyCats[`Cat${i}`] = 100;
      expect(() =>
        parseCardRewardsExport(wrap([{ ...baseCard, categoryRatesBps: tooManyCats }])),
      ).toThrow('分類過多');

      expect(() =>
        parseCardRewardsExport(wrap([{ ...baseCard, baseRateBps: 5001 }])),
      ).toThrow();
      expect(() =>
        parseCardRewardsExport(wrap([{ ...baseCard, baseRateBps: -1 }])),
      ).toThrow();
      expect(() =>
        parseCardRewardsExport(wrap([{ ...baseCard, monthlyRewardCapCents: -10 }])),
      ).toThrow();
    });

    it('[v4.2 FIX: AUD-R1-10] jsonRestorePayloadSchema 嚴格拒絕單筆借貸不平與 cardRewardRules __proto__ 鍵', async () => {
      const vault = await loadVault();
      const cash = vault.accounts.find((a) => a.name === '現金')!;
      const food = vault.accounts.find((a) => a.name === '餐飲')!;
      const card = vault.accounts.find((a) => a.name === '信用卡')!;
      await localCreateManualTransaction({
        txKind: 'expense',
        merchantName: 'Test',
        amountCents: 1_000,
        accountId: cash.id,
        expenseAccountId: food.id,
        originalCurrency: 'HKD',
        fxRate: 1,
        excludeFromBudget: false,
        isRecurring: false,
      });
      const exported = JSON.parse(await (await buildLocalExportFile('json', 'all')).blob.text());

      // 1. 單筆借貸不平 (1000 vs 9999) 必被拒絕
      const unbalanced = structuredClone(exported);
      unbalanced.entries[0].lines[1].deltaCents = 9_999;
      expect(jsonRestorePayloadSchema.safeParse(unbalanced).success).toBe(false);

      // 2. cardRewardRules 含 __proto__ 鍵必被拒絕
      const protoPolluted = structuredClone(exported);
      protoPolluted.cardRewardRules = {
        [card.id]: {
          baseRateBps: 100,
          categoryRatesBps: JSON.parse('{"__proto__": 200}'),
        },
      };
      expect(jsonRestorePayloadSchema.safeParse(protoPolluted).success).toBe(false);
    });
  });

  describe('7. XSS & 私隱遮罩 & PDF 寫入防護', () => {
    it('displayHkd 與 renderMonthlyReportPages(hideAmounts=true) 完整遮罩金額，buildPdfFromJpegPages 免疫物件注入', () => {
      savePrivacyMode(true);
      expect(getSavedPrivacyMode()).toBe(true);
      expect(displayHkd(123456, true)).toBe('HK$••••');
      expect(displayHkd(123456, true, { showPrefix: false })).toBe('$••••');
      savePrivacyMode(false);
      expect(getSavedPrivacyMode()).toBe(false);

      const drawnTexts: string[] = [];
      vi.stubGlobal('document', {
        createElement: () => ({
          width: 0,
          height: 0,
          getContext: () => ({
            fillStyle: '',
            font: '',
            textAlign: 'left',
            textBaseline: 'alphabetic',
            fillRect: vi.fn(),
            fillText: (text: string) => drawnTexts.push(text),
            measureText: (t: string) => ({ width: t.length * 10 }),
            beginPath: vi.fn(),
            moveTo: vi.fn(),
            arcTo: vi.fn(),
            closePath: vi.fn(),
            fill: vi.fn(),
          }),
        }),
      });

      const reportData: MonthlyPdfReportData = {
        ledgerName: '私人帳本',
        generatedAt: '2026-12-14T10:00:00.000Z',
        cycleLabel: '2026年12月',
        cycleStartDate: '2026-12-07',
        cycleEndDate: '2027-01-06',
        incomeCents: 3_543_200,
        expenseCents: 1_234_500,
        netCents: 2_308_700,
        expenseDeltaPercent: 5,
        savingsRatePct: 65,
        trend: [{ label: '12月', incomeCents: 3_543_200, expenseCents: 1_234_500, isCurrent: true }],
        categories: [
          {
            expenseAccountId: 'c1',
            expenseAccountName: '餐飲',
            icon: '🍜',
            spentCents: 678_900,
            allocatedCents: 800_000,
            txCount: 12,
            percentage: 55,
          },
        ],
        budgetRows: [
          { name: '餐飲', icon: '🍜', spentCents: 678_900, allocatedCents: 800_000, usedPercent: 85 },
        ],
        budgetTotals: { spentCents: 678_900, allocatedCents: 800_000 },
        netWorth: {
          liquidCents: 5_555_500,
          nonLiquidCents: 8_888_800,
          debtCents: 444_400,
          totalCents: 13_999_900,
        },
        holdings: [
          { name: '美股 ETF', kindLabel: '股票／ETF', valueCents: 8_888_800, gainPercent: 12, note: null },
        ],
        largeTransactions: [
          { date: '2026-12-10', merchant: 'Apple Store', categoryName: '購物', amountCents: 987_600 },
        ],
      };

      const pages = renderMonthlyReportPages(reportData, true);
      expect(pages.length).toBeGreaterThanOrEqual(1);
      const joined = drawnTexts.join('\n');
      expect(joined).toContain('（金額已隱藏）');
      expect(joined).toContain('HK$••••');
      for (const leak of ['35,432', '12,345', '23,087', '6,789', '55,555', '88,888', '9,876']) {
        expect(joined).not.toContain(leak);
      }

      // PDF /Title 注入測試：括號與 PDF 操作符被轉為 UTF-16BE Hex
      const tinyJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
      const maliciousTitle = ') >> /OpenAction << /S /JavaScript /JS (app.alert(1))';
      const pdfBytes = buildPdfFromJpegPages(
        [{ jpeg: tinyJpeg, widthPx: 100, heightPx: 100 }],
        maliciousTitle,
      );
      const pdfLatin1 = new TextDecoder('latin1').decode(pdfBytes);
      expect(pdfLatin1).not.toContain('/OpenAction');
      expect(pdfLatin1).not.toContain('app.alert(1)');
      expect(pdfLatin1).toMatch(/\/Title <FEFF[0-9A-F]+>/);
    });

    it('靜態掃描 apps/web/src/ 零 dangerouslySetInnerHTML、innerHTML 及 eval(', () => {
      const srcDir = path.resolve(__dirname, '../src');
      const violations: string[] = [];

      function walk(dir: string) {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            walk(full);
          } else if (/\.(ts|tsx)$/.test(entry.name)) {
            const lines = fs.readFileSync(full, 'utf8').split(/\r?\n/);
            lines.forEach((line, idx) => {
              const trimmed = line.trim();
              if (trimmed.startsWith('//') || trimmed.startsWith('*')) return;
              if (
                /\bdangerouslySetInnerHTML\b/.test(line) ||
                /\.innerHTML\b/.test(line) ||
                /\beval\s*\(/.test(line)
              ) {
                violations.push(`${full}:${idx + 1}: ${trimmed}`);
              }
            });
          }
        }
      }

      walk(srcDir);
      expect(violations).toEqual([]);
    });
  });
});
