import 'fake-indexeddb/auto';
import { beforeAll, describe, expect, it } from 'vitest';

const lsStore = new Map<string, string>();
(globalThis as unknown as { window: unknown }).window = {
  localStorage: {
    getItem: (k: string) => (lsStore.has(k) ? lsStore.get(k)! : null),
    setItem: (k: string, v: string) => void lsStore.set(k, v),
    removeItem: (k: string) => void lsStore.delete(k),
  },
  addEventListener: () => undefined,
};

function readRaw<T>(store: 'vault' | 'receipts', key: string): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('ledgerflow-vault-v3', 1);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const req = open.result.transaction(store, 'readonly').objectStore(store).get(key);
      req.onsuccess = () => resolve(req.result as T | undefined);
      req.onerror = () => reject(req.error);
    };
  });
}

async function blobBytes(blob: Blob): Promise<number[]> {
  return Array.from(new Uint8Array(await blob.arrayBuffer()));
}

describe('本機資料靜態加密（PIN）', () => {
  let vaultStore: typeof import('../src/lib/local-engine/vault-store');
  let crypt: typeof import('../src/lib/local-crypto');
  let enc: typeof import('../src/lib/local-data-encryption');

  beforeAll(async () => {
    vaultStore = await import('../src/lib/local-engine/vault-store');
    crypt = await import('../src/lib/local-crypto');
    enc = await import('../src/lib/local-data-encryption');
  });

  function simulateRestart() {
    vaultStore.resetVaultCacheForTesting();
    crypt.resetLocalCryptStateForTesting();
  }

  it('啟用後磁碟為密文、鎖定時不會被空帳本覆寫、解鎖後資料完整、停用後還原明文', async () => {
    const vault = await vaultStore.loadVault();
    vault.accounts[0]!.name = 'SECRET-ACCOUNT-NAME';
    await vaultStore.saveVault(vault, { silentSync: true });
    const receiptBytes = [9, 8, 7, 6, 5, 4, 3, 2, 1];
    await vaultStore.putLocalReceipt({
      receiptKey: 'r1',
      blob: new Blob([new Uint8Array(receiptBytes)], { type: 'image/png' }),
      contentType: 'image/png',
      size: receiptBytes.length,
      createdAt: new Date().toISOString(),
    });
    expect(JSON.stringify(await readRaw('vault', 'main'))).toContain('SECRET-ACCOUNT-NAME');

    await enc.enableLocalEncryption('1234');

    const rawVault = await readRaw<Record<string, unknown>>('vault', 'main');
    expect(rawVault && 'lf_local_enc' in rawVault).toBe(true);
    expect(JSON.stringify(rawVault)).not.toContain('SECRET-ACCOUNT-NAME');
    const rawReceipt = await readRaw<{ encrypted?: boolean; blob: Blob }>('receipts', 'r1');
    expect(rawReceipt?.encrypted).toBe(true);
    expect(await blobBytes(rawReceipt!.blob)).not.toEqual(receiptBytes);

    // 模擬重新開啟 App：金鑰只存在記憶體，必須鎖定
    simulateRestart();
    expect(crypt.isLocalDataUnlocked()).toBe(false);
    await expect(vaultStore.loadVault()).rejects.toThrow(crypt.LOCAL_DATA_LOCKED);
    const stillEncrypted = await readRaw<Record<string, unknown>>('vault', 'main');
    expect(stillEncrypted && 'lf_local_enc' in stillEncrypted).toBe(true);

    expect(await enc.unlockLocalData('0000')).toBe(false);
    await expect(vaultStore.loadVault()).rejects.toThrow(crypt.LOCAL_DATA_LOCKED);
    expect(await enc.unlockLocalData('1234')).toBe(true);

    const reopened = await vaultStore.loadVault();
    expect(reopened.accounts[0]!.name).toBe('SECRET-ACCOUNT-NAME');
    const receipt = await vaultStore.getLocalReceipt('r1');
    expect(receipt?.blob.type).toBe('image/png');
    expect(await blobBytes(receipt!.blob)).toEqual(receiptBytes);

    // 解鎖後的新寫入仍然加密
    reopened.accounts[0]!.name = 'SECRET-RENAMED';
    await vaultStore.saveVault(reopened, { silentSync: true });
    expect(JSON.stringify(await readRaw('vault', 'main'))).not.toContain('SECRET-RENAMED');

    // 密碼錯誤不可停用，資料保持加密
    await expect(enc.disableLocalEncryption('9999')).rejects.toThrow();
    expect(crypt.isLocalEncryptionEnabled()).toBe(true);

    await enc.disableLocalEncryption('1234');
    expect(crypt.isLocalEncryptionEnabled()).toBe(false);
    expect(JSON.stringify(await readRaw('vault', 'main'))).toContain('SECRET-RENAMED');
    const plainReceipt = await readRaw<{ encrypted?: boolean; blob: Blob }>('receipts', 'r1');
    expect(plainReceipt?.encrypted).toBeUndefined();
    expect(await blobBytes(plainReceipt!.blob)).toEqual(receiptBytes);
  }, 60_000);
});
