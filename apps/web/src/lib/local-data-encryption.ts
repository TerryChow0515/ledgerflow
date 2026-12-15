import {
  LOCAL_CRYPT_CONFIG_KEY,
  createLocalCryptConfig,
  installLocalDek,
  isLocalDataUnlocked,
  isLocalEncryptionEnabled,
  parseLocalCryptConfigText,
  readLocalCryptConfig,
  setLocalEncodingSuspended,
  storeLocalCryptConfig,
  unwrapLocalDek,
  type LocalCryptConfig,
} from './local-crypto';
import { rewriteAllLocalData } from './local-engine/vault-store';
import { nativePrefs, nativeSecrets } from './native';

const BIOMETRIC_PIN_SECRET = 'local-encryption-pin';

export { isLocalDataUnlocked, isLocalEncryptionEnabled };

async function persistConfig(cfg: LocalCryptConfig | null): Promise<void> {
  storeLocalCryptConfig(cfg);
  if (cfg) await nativePrefs.set(LOCAL_CRYPT_CONFIG_KEY, JSON.stringify(cfg));
  else await nativePrefs.remove(LOCAL_CRYPT_CONFIG_KEY);
}

/** 啟動時最先呼叫：localStorage 被系統清除但原生 Preferences 仍在時還原加密設定，避免誤把密文當成未加密 */
export async function hydrateLocalCryptConfig(): Promise<void> {
  if (readLocalCryptConfig()) return;
  const restored = parseLocalCryptConfigText(await nativePrefs.get(LOCAL_CRYPT_CONFIG_KEY));
  if (restored) storeLocalCryptConfig(restored);
}

export async function unlockLocalData(pin: string): Promise<boolean> {
  const cfg = readLocalCryptConfig();
  if (!cfg || isLocalDataUnlocked()) return true;
  const key = await unwrapLocalDek(pin, cfg);
  if (!key) return false;
  installLocalDek(key);
  if (!cfg.migrated) {
    try {
      const { failedReceipts } = await rewriteAllLocalData();
      if (failedReceipts === 0) await persistConfig({ ...cfg, migrated: true });
    } catch {
      // 下次解鎖會再補完
    }
  }
  return true;
}

/** Face ID 解鎖後，從 Keychain 取回密碼解鎖資料；沒有保存或失敗時回傳 false，需改用密碼 */
export async function unlockLocalDataWithBiometricSecret(): Promise<boolean> {
  if (!isLocalEncryptionEnabled() || isLocalDataUnlocked()) return true;
  const pin = await nativeSecrets.get(BIOMETRIC_PIN_SECRET);
  return pin ? unlockLocalData(pin) : false;
}

export async function enableLocalEncryption(
  pin: string,
  options?: { rememberForBiometric?: boolean },
): Promise<void> {
  if (!/^\d{4,8}$/.test(pin)) {
    throw new Error('請輸入 4 至 8 位數字密碼');
  }
  if (isLocalEncryptionEnabled()) throw new Error('本機資料已啟用加密');
  const { config, key } = await createLocalCryptConfig(pin);
  await persistConfig(config);
  installLocalDek(key);
  try {
    const { failedReceipts } = await rewriteAllLocalData();
    if (failedReceipts > 0) throw new Error(`${failedReceipts} 張收據未能加密`);
    await persistConfig({ ...config, migrated: true });
  } catch (err) {
    // 嘗試還原為未加密狀態；若還原亦失敗，資料仍可用同一密碼解鎖，不會遺失
    try {
      await rollbackToPlaintext();
    } catch {
      // ignore
    }
    throw err instanceof Error ? err : new Error('啟用本機加密失敗');
  }
  if (options?.rememberForBiometric) {
    await nativeSecrets.set(BIOMETRIC_PIN_SECRET, pin);
  }
}

async function rollbackToPlaintext(): Promise<void> {
  setLocalEncodingSuspended(true);
  try {
    const { failedReceipts } = await rewriteAllLocalData();
    if (failedReceipts > 0) throw new Error('部分收據無法還原');
    await persistConfig(null);
    installLocalDek(null);
  } finally {
    setLocalEncodingSuspended(false);
  }
}

/** 停用前必須驗證密碼；任何一步失敗都保留加密設定，確保資料可繼續用密碼解鎖 */
export async function disableLocalEncryption(pin: string): Promise<void> {
  const cfg = readLocalCryptConfig();
  if (!cfg) return;
  // 即使已解鎖也必須重新驗證密碼，避免他人趁 App 已解鎖時停用加密
  if (!(await unwrapLocalDek(pin, cfg))) throw new Error('密碼不正確');
  if (!(await unlockLocalData(pin))) throw new Error('密碼不正確');
  await rollbackToPlaintext();
  await nativeSecrets.remove(BIOMETRIC_PIN_SECRET);
}

