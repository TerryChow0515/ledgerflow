import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const lsMap = new Map<string, string>();
const ssMap = new Map<string, string>();
const locationAssignMock = vi.fn();

function installGlobals(userAgent = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1') {
  locationAssignMock.mockClear();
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
    setTimeout: ((...args: Parameters<typeof setTimeout>) =>
      globalThis.setTimeout(...args)) as typeof setTimeout,
    clearTimeout: ((id: ReturnType<typeof setTimeout>) =>
      globalThis.clearTimeout(id)) as typeof clearTimeout,
    history: { replaceState: vi.fn() },
    location: {
      origin: 'https://terrychow0515.github.io',
      pathname: '/ledgerflow/',
      search: '',
      hash: '',
      href: 'https://terrychow0515.github.io/ledgerflow/',
      assign: locationAssignMock,
    },
    matchMedia: () => ({ matches: false }),
  });
  vi.stubGlobal('navigator', { onLine: true, userAgent });
}

installGlobals();

import {
  getCanonicalOAuthRedirectUri,
  preloadGoogleIdentityScript,
  signInWithGoogleAndSync,
  startGoogleOAuthRedirect,
} from '../src/lib/google-drive';
import {
  BYOK_PROVIDER_MODELS,
  fetchAvailableByokModels,
} from '../src/lib/byok-ai';
import {
  createStarterVault,
  resetVaultCacheForTesting,
  saveVault,
} from '../src/lib/local-engine/vault-store';

describe('v9.15 Google Drive 流動端 OAuth 修復與 AI 模型下拉選單', () => {
  beforeEach(async () => {
    installGlobals();
    lsMap.clear();
    ssMap.clear();
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(), { silentSync: true, bumpRevision: false });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    installGlobals();
  });

  describe('1. Google Drive 流動端避免 400: redirect_uri_mismatch', () => {
    it('iPhone Safari 呼叫 signInWithGoogleAndSync() 預設行 GIS 彈窗而不強制 redirect', async () => {
      const requestAccessToken = vi.fn();
      const win = globalThis.window as unknown as Record<string, unknown>;
      win.google = {
        accounts: {
          oauth2: {
            initTokenClient: ({ callback }: { callback: (resp: Record<string, unknown>) => void }) => ({
              requestAccessToken: () => {
                requestAccessToken();
                callback({ access_token: 'tok-iphone-gis', expires_in: 3600 });
              },
            }),
          },
        },
      };

      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string | URL) => {
          const u = String(url);
          if (u.includes('userinfo')) {
            return new Response(
              JSON.stringify({ sub: 'sub-1', email: 'test@example.com', name: 'Test' }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          }
          if (u.includes('/drive/v3/files')) {
            return new Response(JSON.stringify({ files: [] }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          return new Response(JSON.stringify({ id: 'file-1' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }),
      );

      const snap = await signInWithGoogleAndSync();
      expect(locationAssignMock).not.toHaveBeenCalled();
      expect(requestAccessToken).toHaveBeenCalledTimes(1);
      expect(snap.status).toBe('synced');
    });

    it('明確指定 forceRedirect: true 才會執行全頁跳轉，並使用正規化 redirect_uri', async () => {
      await signInWithGoogleAndSync({ forceRedirect: true });
      expect(locationAssignMock).toHaveBeenCalledTimes(1);
      const targetUrl = String(locationAssignMock.mock.calls[0]?.[0] ?? '');
      expect(targetUrl).toContain('accounts.google.com/o/oauth2/v2/auth');
      expect(targetUrl).toContain(
        `redirect_uri=${encodeURIComponent('https://terrychow0515.github.io/ledgerflow/')}`,
      );
    });

    it('getCanonicalOAuthRedirectUri 正規化網址並拒絕 capacitor:// 原生協議', () => {
      expect(getCanonicalOAuthRedirectUri('https://terrychow0515.github.io/ledgerflow')).toBe(
        'https://terrychow0515.github.io/ledgerflow/',
      );
      expect(
        getCanonicalOAuthRedirectUri('https://terrychow0515.github.io/ledgerflow/index.html'),
      ).toBe('https://terrychow0515.github.io/ledgerflow/');
      expect(
        getCanonicalOAuthRedirectUri('https://terrychow0515.github.io/ledgerflow/?tab=settings'),
      ).toBe('https://terrychow0515.github.io/ledgerflow/');
      expect(getCanonicalOAuthRedirectUri('capacitor://localhost/')).toBeNull();

      const win = globalThis.window as unknown as { location: { href: string } };
      win.location.href = 'capacitor://localhost/';
      expect(() => startGoogleOAuthRedirect()).toThrow('原生 App 環境不支援網頁跳轉授權');
    });

    it('匯出 preloadGoogleIdentityScript 且 SettingsCloudSyncSection / GoogleSignInScreen 有呼叫', () => {
      expect(typeof preloadGoogleIdentityScript).toBe('function');
      const settingsSrc = readFileSync(
        resolve(__dirname, '../src/components/settings/SettingsCloudSyncSection.tsx'),
        'utf8',
      );
      expect(settingsSrc).toContain('preloadGoogleIdentityScript');
      expect(settingsSrc).toContain('getCanonicalOAuthRedirectUri');

      const signInSrc = readFileSync(
        resolve(__dirname, '../src/components/GoogleSignInScreen.tsx'),
        'utf8',
      );
      expect(signInSrc).toContain('preloadGoogleIdentityScript');
    });
  });

  describe('2. AI 模型下拉選單與線上更新清單', () => {
    it('BYOK_PROVIDER_MODELS 提供 OpenRouter / Gemini / Custom 精選模型清單', () => {
      expect(BYOK_PROVIDER_MODELS.openrouter.length).toBeGreaterThanOrEqual(6);
      const orIds = BYOK_PROVIDER_MODELS.openrouter.map((m) => m.id);
      expect(orIds).toContain('google/gemini-2.5-flash-lite');
      expect(orIds).toContain('google/gemini-2.5-flash');
      expect(orIds).toContain('google/gemini-2.0-flash-exp:free');
      expect(orIds).toContain('openrouter/auto');

      expect(BYOK_PROVIDER_MODELS.gemini.length).toBeGreaterThanOrEqual(4);
      const gIds = BYOK_PROVIDER_MODELS.gemini.map((m) => m.id);
      expect(gIds).toContain('gemini-3.5-flash-lite');
      expect(gIds).toContain('gemini-3.8-flash');
      expect(gIds).toContain('gemini-3.6-flash');

      expect(BYOK_PROVIDER_MODELS.custom.length).toBeGreaterThanOrEqual(4);
    });

    it('fetchAvailableByokModels("openrouter") 合併線上免費與精選模型且去重', async () => {
      const fetchMock = vi.fn(async () => {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'google/gemini-2.5-flash-preview:free',
                name: 'Gemini 2.5 Preview',
                pricing: { prompt: '0', completion: '0' },
              },
              {
                id: 'google/gemini-2.5-flash-lite',
                name: 'Gemini 2.5 Flash Lite',
                pricing: { prompt: '0.0000001', completion: '0.0000004' },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      });
      vi.stubGlobal('fetch', fetchMock);

      const list = await fetchAvailableByokModels('openrouter');
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(String(fetchMock.mock.calls[0]?.[0])).toContain('https://openrouter.ai/api/v1/models');
      const ids = list.map((m) => m.id);
      expect(ids).toContain('google/gemini-2.5-flash-preview:free');
      expect(ids.filter((id) => id === 'google/gemini-2.5-flash-lite')).toHaveLength(1);
    });

    it('fetchAvailableByokModels("gemini") 過濾 generateContent 模型並去除 models/ 前綴', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => {
          return new Response(
            JSON.stringify({
              models: [
                {
                  name: 'models/gemini-2.5-flash',
                  displayName: 'Gemini 2.5 Flash',
                  supportedGenerationMethods: ['generateContent'],
                },
                {
                  name: 'models/gemini-3.8-flash-exp',
                  displayName: 'Gemini 3.8 Flash Exp',
                  supportedGenerationMethods: ['generateContent'],
                },
                {
                  name: 'models/embedding-001',
                  displayName: 'Embedding 001',
                  supportedGenerationMethods: ['embedContent'],
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }),
      );

      const list = await fetchAvailableByokModels('gemini', 'AIza-test');
      const ids = list.map((m) => m.id);
      expect(ids).toContain('gemini-3.8-flash-exp');
      expect(ids).toContain('gemini-2.5-flash');
      expect(ids).not.toContain('embedding-001');
      expect(ids.every((id) => !id.startsWith('models/'))).toBe(true);
    });

    it('SettingsCloudSyncSection 靜態檢查：包含 <select> 下拉清單、自訂輸入選項與更新清單按鈕', () => {
      const src = readFileSync(
        resolve(__dirname, '../src/components/settings/SettingsCloudSyncSection.tsx'),
        'utf8',
      );
      expect(src).toContain('BYOK_PROVIDER_MODELS');
      expect(src).toContain('fetchAvailableByokModels');
      expect(src).toContain('value="__custom__"');
      expect(src).toContain('aria-label="選擇 AI 模型"');
      expect(src).toContain('更新清單');
    });
  });
});
