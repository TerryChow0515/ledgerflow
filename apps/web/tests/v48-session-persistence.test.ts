import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const lsMap = new Map<string, string>();
const ssMap = new Map<string, string>();

vi.stubGlobal('navigator', { onLine: true });
vi.stubGlobal('window', {
  localStorage: {
    getItem: (k: string) => (lsMap.has(k) ? lsMap.get(k)! : null),
    setItem: (k: string, v: string) => void lsMap.set(k, v),
    removeItem: (k: string) => void lsMap.delete(k),
    clear: () => void lsMap.clear(),
  },
  sessionStorage: {
    getItem: (k: string) => (ssMap.has(k) ? ssMap.get(k)! : null),
    setItem: (k: string, v: string) => void ssMap.set(k, v),
    removeItem: (k: string) => void ssMap.delete(k),
    clear: () => void ssMap.clear(),
  },
  addEventListener: vi.fn(),
  removeEventListener: vi.fn(),
  dispatchEvent: vi.fn(),
  setTimeout: ((...args: Parameters<typeof setTimeout>) =>
    globalThis.setTimeout(...args)) as typeof setTimeout,
  clearTimeout: ((id: ReturnType<typeof setTimeout>) =>
    globalThis.clearTimeout(id)) as typeof clearTimeout,
});

import {
  getByokKeyStorageMode,
  hydrateByokAiSettings,
  readByokAiSettingsSync,
  saveByokAiSettings,
} from '../src/lib/byok-ai';
import {
  disableLocalEncryption,
  enableLocalEncryption,
  unlockLocalData,
} from '../src/lib/local-data-encryption';
import { installLocalDek, resetLocalCryptStateForTesting } from '../src/lib/local-crypto';
import {
  createStarterVault,
  resetVaultCacheForTesting,
  saveVault,
} from '../src/lib/local-engine/vault-store';

describe('v4.8 Gemini API Key & Google Session Persistence', () => {
  beforeEach(async () => {
    lsMap.clear();
    ssMap.clear();
    resetLocalCryptStateForTesting();
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(), { silentSync: true, bumpRevision: false });
    await saveByokAiSettings(null);
  });

  it('re-hydrates PIN-encrypted Gemini API Key immediately after PIN unlock', async () => {
    await enableLocalEncryption('123456');
    await saveByokAiSettings({
      provider: 'gemini',
      apiKey: 'AIzaSyTestKey1234567890',
      model: 'gemini-3.8-flash',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    });
    expect(getByokKeyStorageMode()).toBe('local_encrypted');

    // Simulate app reload where PIN is locked again
    installLocalDek(null);
    await hydrateByokAiSettings();
    // Unlock with PIN and re-hydrate (as App.tsx now does on unlock)
    expect(await unlockLocalData('123456')).toBe(true);
    const hydrated = await hydrateByokAiSettings();
    expect(hydrated?.apiKey).toBe('AIzaSyTestKey1234567890');
    expect(readByokAiSettingsSync()?.apiKey).toBe('AIzaSyTestKey1234567890');

    await disableLocalEncryption('123456');
  });

  it('preserves sessionOnly Gemini API Key in sessionStorage across reloads without touching localStorage', async () => {
    await saveByokAiSettings({
      provider: 'gemini',
      apiKey: 'AIzaSySessionOnlyKey999',
      model: 'gemini-3.8-flash',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      sessionOnly: true,
    });

    // Must never leak plaintext key into localStorage
    const rawLocal = window.localStorage.getItem('ledgerflow-byok-ai-v3') ?? '';
    expect(rawLocal).not.toContain('AIzaSySessionOnlyKey999');

    // Must survive page reload inside the same browser session via sessionStorage
    expect(window.sessionStorage.getItem('ledgerflow-byok-session-key-v3')).toBe(
      'AIzaSySessionOnlyKey999',
    );
    const restored = await hydrateByokAiSettings();
    expect(restored?.apiKey).toBe('AIzaSySessionOnlyKey999');
    expect(getByokKeyStorageMode()).toBe('session_only');
  });

  it('restores valid Google session token on initGoogleDriveSync and clears it on signOut', async () => {
    vi.resetModules();
    window.localStorage.setItem(
      'ledgerflow-google-profile-v3',
      JSON.stringify({ sub: 'sub-1', email: 'u@example.com', name: 'User' }),
    );
    window.sessionStorage.setItem(
      'ledgerflow-google-session-token-v3',
      JSON.stringify({
        token: 'tok-valid-session',
        expiresAtMs: Date.now() + 30 * 60 * 1000,
        sub: 'sub-1',
      }),
    );

    const driveMod = await import('../src/lib/google-drive');
    const snap = await driveMod.initGoogleDriveSync();
    expect(snap.user?.email).toBe('u@example.com');
    expect(snap.status).toBe('idle');

    await driveMod.signOutGoogleDrive();
    expect(window.sessionStorage.getItem('ledgerflow-google-session-token-v3')).toBeNull();
  }, 15_000);
});
