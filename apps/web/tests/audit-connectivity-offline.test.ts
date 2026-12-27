import 'fake-indexeddb/auto';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_FX_RATES_TO_HKD } from '@ledgerflow/shared';

const capMock = vi.hoisted(() => ({
  isNative: false,
  platform: 'web' as 'web' | 'ios' | 'android',
  prefs: new Map<string, string>(),
  appListeners: [] as Array<(s: { isActive: boolean }) => void>,
  netListeners: [] as Array<(s: { connected: boolean }) => void>,
}));

const workboxMock = vi.hoisted(() => ({
  clientsClaim: vi.fn(),
  cleanupOutdatedCaches: vi.fn(),
  precacheAndRoute: vi.fn(),
  matchPrecache: vi.fn<(key: string) => Promise<Response | undefined>>(),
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

vi.mock('@capacitor/app', () => ({
  App: {
    addListener: async (_event: string, cb: (s: { isActive: boolean }) => void) => {
      capMock.appListeners.push(cb);
      return {
        remove: async () => {
          const i = capMock.appListeners.indexOf(cb);
          if (i >= 0) capMock.appListeners.splice(i, 1);
        },
      };
    },
  },
}));

vi.mock('@capacitor/network', () => ({
  Network: {
    addListener: async (_event: string, cb: (s: { connected: boolean }) => void) => {
      capMock.netListeners.push(cb);
      return {
        remove: async () => {
          const i = capMock.netListeners.indexOf(cb);
          if (i >= 0) capMock.netListeners.splice(i, 1);
        },
      };
    },
  },
}));

vi.mock('workbox-core', () => ({
  clientsClaim: workboxMock.clientsClaim,
}));

vi.mock('workbox-precaching', () => ({
  cleanupOutdatedCaches: workboxMock.cleanupOutdatedCaches,
  precacheAndRoute: workboxMock.precacheAndRoute,
  matchPrecache: workboxMock.matchPrecache,
}));

const lsMap = new Map<string, string>();
const winListeners = new Map<string, Set<EventListener>>();
const mockNavigator = { onLine: true };

function installGlobals(online = true) {
  winListeners.clear();
  mockNavigator.onLine = online;
  Object.defineProperty(globalThis, 'navigator', {
    value: mockNavigator,
    configurable: true,
    writable: true,
  });
  vi.stubGlobal('window', {
    localStorage: {
      getItem: (k: string) => (lsMap.has(k) ? lsMap.get(k)! : null),
      setItem: (k: string, v: string) => void lsMap.set(k, v),
      removeItem: (k: string) => void lsMap.delete(k),
      clear: () => void lsMap.clear(),
    },
    addEventListener: (ev: string, fn: EventListener) => {
      const set = winListeners.get(ev) ?? new Set();
      set.add(fn);
      winListeners.set(ev, set);
    },
    removeEventListener: (ev: string, fn: EventListener) => {
      winListeners.get(ev)?.delete(fn);
    },
    dispatchEvent: (ev: Event) => {
      winListeners.get(ev.type)?.forEach((fn) => fn(ev));
      return true;
    },
    setTimeout: ((...args: Parameters<typeof setTimeout>) =>
      globalThis.setTimeout(...args)) as typeof setTimeout,
    clearTimeout: ((id: ReturnType<typeof setTimeout>) =>
      globalThis.clearTimeout(id)) as typeof clearTimeout,
    location: { origin: 'https://terrychow0515.github.io', pathname: '/ledgerflow/', search: '' },
  });
}
installGlobals(true);

import {
  signInWithGoogleAndSync,
  signOutGoogleDrive,
  syncWithGoogleDrive,
} from '../src/lib/google-drive';
import { getLocalFxRates } from '../src/lib/local-engine/vault-data';
import {
  createStarterVault,
  loadVault,
  resetVaultCacheForTesting,
  saveVault,
} from '../src/lib/local-engine/vault-store';
import {
  callByokJson,
  saveByokAiSettings,
  type ByokAiSettings,
} from '../src/lib/byok-ai';
import { generateMonthlyFinancialReport } from '../src/lib/ai-monthly-report';
import { parseCantoneseVoiceBatch } from '../src/lib/voice';
import { buildPdfFromJpegPages } from '../src/lib/pdf-writer';
import { subscribeNativeLifecycle } from '../src/lib/native';
import { resetLocalCryptStateForTesting } from '../src/lib/local-crypto';

function setupGsiMock(token = 'tok-valid', expiresIn = 3600) {
  const win = globalThis.window as unknown as Record<string, unknown>;
  win.google = {
    accounts: {
      oauth2: {
        initTokenClient: (cfg: {
          callback: (r: { access_token?: string; expires_in?: number; error?: string }) => void;
        }) => ({
          requestAccessToken: () => cfg.callback({ access_token: token, expires_in: expiresIn }),
        }),
      },
    },
  };
}

describe('R3 連接與離線韌性審計（Connectivity & Offline Resilience）', () => {
  beforeEach(async () => {
    installGlobals(true);
    lsMap.clear();
    capMock.isNative = false;
    capMock.platform = 'web';
    capMock.prefs.clear();
    capMock.appListeners = [];
    capMock.netListeners = [];
    workboxMock.clientsClaim.mockReset();
    workboxMock.cleanupOutdatedCaches.mockReset();
    workboxMock.precacheAndRoute.mockReset();
    workboxMock.matchPrecache.mockReset();
    resetLocalCryptStateForTesting();
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(), { silentSync: true, bumpRevision: false });
  });

  afterEach(async () => {
    vi.useRealTimers();
    capMock.isNative = false;
    capMock.platform = 'web';
    await signOutGoogleDrive().catch(() => undefined);
    await saveByokAiSettings(null).catch(() => undefined);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    installGlobals(true);
  });

  describe('1. GIS / Google Drive API Mock', () => {
    it('處理 HTTP 401/403/429/500、網路中斷、離線狀態及殘缺雲端 JSON 防護', async () => {
      setupGsiMock('tok-1');
      let driveMode:
        | 'ok'
        | '401'
        | '403_disabled'
        | '403_perm'
        | '429'
        | '500'
        | 'network_err'
        | 'malformed_vault' = 'ok';

      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL) => {
          const url = String(input);
          if (url.includes('userinfo')) {
            return new Response(
              JSON.stringify({ sub: 'sub-a', email: 'a@example.com', name: 'User A' }),
              { status: 200 },
            );
          }
          if (driveMode === 'network_err') throw new TypeError('Failed to fetch');
          if (driveMode === '401') return new Response('{}', { status: 401 });
          if (driveMode === '403_disabled') {
            return new Response(
              JSON.stringify({ error: { errors: [{ reason: 'accessNotConfigured' }] } }),
              { status: 403 },
            );
          }
          if (driveMode === '403_perm') {
            return new Response(
              JSON.stringify({ error: { errors: [{ reason: 'insufficientPermissions' }] } }),
              { status: 403 },
            );
          }
          if (driveMode === '429') return new Response('{}', { status: 429 });
          if (driveMode === '500') return new Response('{}', { status: 500 });
          if (driveMode === 'malformed_vault') {
            if (url.includes('/drive/v3/files?') && url.includes('ledgerflow-vault-v3.json')) {
              return new Response(JSON.stringify({ files: [{ id: 'v-bad' }] }), { status: 200 });
            }
            if (url.includes('/files/v-bad?alt=media')) {
              // 缺少 entries / dedupeKeys 為陣列 -> isPlausibleCloudVault 應拒絕覆寫本機
              return new Response(
                JSON.stringify({ revision: 99, updatedAt: '2099-01-01T00:00:00Z', dedupeKeys: [] }),
                { status: 200 },
              );
            }
          }
          if (url.includes('/drive/v3/files?')) {
            return new Response(JSON.stringify({ files: [] }), { status: 200 });
          }
          return new Response(JSON.stringify({ id: 'file-1' }), { status: 200 });
        }),
      );

      // 正常登入同步
      const s0 = await signInWithGoogleAndSync();
      expect(s0.status).toBe('synced');

      // 殘缺雲端 JSON 不可覆寫本機
      driveMode = 'malformed_vault';
      const sBad = await syncWithGoogleDrive();
      expect(sBad.status).toBe('synced');
      expect((await loadVault()).accounts.length).toBeGreaterThan(0);

      // 403 accessNotConfigured / insufficientPermissions
      driveMode = '403_disabled';
      const s403a = await syncWithGoogleDrive();
      expect(s403a.status).toBe('error');
      expect(s403a.lastError).toContain('Google Drive API 尚未在 Google Cloud 專案啟用');

      driveMode = '403_perm';
      const s403b = await syncWithGoogleDrive();
      expect(s403b.status).toBe('error');
      expect(s403b.lastError).toContain('缺少 Google Drive 隱藏空間權限');

      // 429 / 500 / 網路中斷
      driveMode = '429';
      expect((await syncWithGoogleDrive()).status).toBe('error');
      driveMode = '500';
      expect((await syncWithGoogleDrive()).status).toBe('error');
      driveMode = 'network_err';
      expect((await syncWithGoogleDrive()).status).toBe('error');

      // 401 清除 token 並切換為 needs_reauth（需於 offline 測試前驗證，避免觸發 AUD-R3-03 syncInFlight 鎖死）
      driveMode = '401';
      const s401 = await syncWithGoogleDrive();
      expect(s401.status).toBe('needs_reauth');
      expect(s401.lastError).toContain('過期');
    });

    it('[v4.2 FIX: AUD-R3-03] syncWithGoogleDrive 離線提早 return 不鎖死 syncInFlight，重連後立即恢復同步', async () => {
      vi.resetModules();
      const driveMod = await import('../src/lib/google-drive');
      setupGsiMock('tok-deadlock');
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL) => {
          const url = String(input);
          if (url.includes('userinfo')) {
            return new Response(
              JSON.stringify({ sub: 'sub-dl', email: 'dl@example.com', name: 'DL' }),
              { status: 200 },
            );
          }
          if (url.includes('/drive/v3/files?')) {
            return new Response(JSON.stringify({ files: [] }), { status: 200 });
          }
          return new Response(JSON.stringify({ id: 'file-dl' }), { status: 200 });
        }),
      );

      expect((await driveMod.signInWithGoogleAndSync()).status).toBe('synced');

      // 離線狀態觸發 syncWithGoogleDrive -> 回傳 offline 且不佔用 syncInFlight
      mockNavigator.onLine = false;
      expect((await driveMod.syncWithGoogleDrive()).status).toBe('offline');

      // 恢復連線後再次呼叫 syncWithGoogleDrive，立即恢復 synced
      mockNavigator.onLine = true;
      const afterReconnect = await driveMod.syncWithGoogleDrive();
      expect(afterReconnect.status).toBe('synced');
    });

    it('assertTokenBelongsToCachedUser 阻斷換帳號重新授權', async () => {
      vi.resetModules();
      const driveMod = await import('../src/lib/google-drive');
      let currentSub = 'sub-owner';
      setupGsiMock('tok-owner');
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL) => {
          const url = String(input);
          if (url.includes('userinfo')) {
            return new Response(
              JSON.stringify({ sub: currentSub, email: `${currentSub}@example.com`, name: 'U' }),
              { status: 200 },
            );
          }
          if (url.includes('/drive/v3/files?')) {
            return new Response(JSON.stringify({ files: [] }), { status: 200 });
          }
          return new Response(JSON.stringify({ id: 'f1' }), { status: 200 });
        }),
      );

      await driveMod.signInWithGoogleAndSync();

      // 模擬 token 過期後，互動授權卻返回另一 Google 帳戶
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL) => {
          const url = String(input);
          if (url.includes('userinfo')) {
            return new Response(
              JSON.stringify({ sub: 'sub-attacker', email: 'other@example.com', name: 'Other' }),
              { status: 200 },
            );
          }
          return new Response('{}', { status: 401 });
        }),
      );
      await driveMod.syncWithGoogleDrive(); // 觸發 401 清除 accessToken
      currentSub = 'sub-attacker';
      await expect(driveMod.syncWithGoogleDrive({ interactive: true })).rejects.toThrow(
        '與目前登入帳戶不同',
      );
    });

    it('loadGsiScript 載入失敗清理及 15s 逾時、requestGoogleAccessToken 60s 逾時', async () => {
      vi.useFakeTimers();

      const appendedScripts: Array<{
        src: string;
        onload?: () => void;
        onerror?: () => void;
        remove: () => void;
      }> = [];

      vi.stubGlobal('document', {
        querySelector: () => null,
        createElement: () => {
          const el = {
            src: '',
            async: false,
            defer: false,
            onload: undefined as undefined | (() => void),
            onerror: undefined as undefined | (() => void),
            remove: vi.fn(),
          };
          appendedScripts.push(el);
          return el;
        },
        head: { appendChild: vi.fn() },
      });

      // 1. script.onerror 必須清理 gsiScriptPromise 讓重試可再建立新 script
      const pFail = signInWithGoogleAndSync();
      await Promise.resolve();
      expect(appendedScripts).toHaveLength(1);
      appendedScripts[0]!.onerror?.();
      await expect(pFail).rejects.toThrow('無法連線至 Google 登入服務');

      // 2. script 掛起 15s -> 逾時拒絕
      const pTimeout15 = signInWithGoogleAndSync();
      await Promise.resolve();
      expect(appendedScripts).toHaveLength(2);
      const assertion15 = expect(pTimeout15).rejects.toThrow('逾時');
      await vi.advanceTimersByTimeAsync(15_000);
      await assertion15;

      // 3. GSI 載入成功但 OAuth 彈窗未回呼 -> 60s 逾時拒絕
      const win = globalThis.window as unknown as Record<string, unknown>;
      win.google = {
        accounts: {
          oauth2: {
            initTokenClient: () => ({ requestAccessToken: vi.fn() }),
          },
        },
      };
      const pTimeout60 = signInWithGoogleAndSync();
      const assertion60 = expect(pTimeout60).rejects.toThrow('逾時');
      await vi.advanceTimersByTimeAsync(60_000);
      await assertion60;
    });

    it('[v4.2 FIX: AUD-R3-01] driveFetch 與 fetchGoogleProfile 均設置 20s AbortController 請求逾時', async () => {
      setupGsiMock('tok-hang');
      let profileFetchSignal: AbortSignal | null | undefined = null;

      vi.stubGlobal(
        'fetch',
        vi.fn((_input: string | URL, init?: RequestInit) => {
          profileFetchSignal = init?.signal;
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              reject(new DOMException('Aborted', 'AbortError'));
            });
          });
        }),
      );

      vi.useFakeTimers();
      const p = signInWithGoogleAndSync();
      const assertion = expect(p).rejects.toThrow('逾時');
      await vi.advanceTimersByTimeAsync(20_000);
      await assertion;
      expect(profileFetchSignal).toBeDefined();
      expect(profileFetchSignal!.aborted).toBe(true);
    });
  });

  describe('2. open.er-api.com 匯率快取與回退', () => {
    it('6 小時 TTL 快取命中零請求、過期重抓並忽略 <=0 欄位、異常回應退回預設匯率', async () => {
      const fetchMock = vi.fn(async () => {
        return new Response(
          JSON.stringify({
            result: 'success',
            rates: { USD: 0.128, JPY: 19.5, EUR: -1, GBP: 0 },
          }),
          { status: 200 },
        );
      });
      vi.stubGlobal('fetch', fetchMock);

      // 初次抓取
      const live1 = await getLocalFxRates();
      expect(live1.source).toBe('live');
      expect(live1.ratesToHkd.HKD).toBe(1);
      expect(live1.ratesToHkd.USD).toBeCloseTo(1 / 0.128, 5);
      expect(live1.ratesToHkd.EUR).toBe(DEFAULT_FX_RATES_TO_HKD.EUR);
      expect(live1.ratesToHkd.GBP).toBe(DEFAULT_FX_RATES_TO_HKD.GBP);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      // TTL 內再次呼叫 -> 零請求
      const cached = await getLocalFxRates();
      expect(cached.source).toBe('live');
      expect(fetchMock).toHaveBeenCalledTimes(1);

      // 快取過期 + 網路錯誤 / AbortError / HTTP 500 / 異常 JSON -> 回退 fallback
      const rawCache = JSON.parse(lsMap.get('ledgerflow-fx-cache-v3')!) as {
        expiresAt: number;
        payload: unknown;
      };
      lsMap.set(
        'ledgerflow-fx-cache-v3',
        JSON.stringify({ ...rawCache, expiresAt: Date.now() - 1000 }),
      );

      fetchMock.mockResolvedValueOnce(new Response('bad', { status: 500 }));
      const fb500 = await getLocalFxRates();
      expect(fb500.source).toBe('fallback');
      expect(fb500.ratesToHkd).toEqual(DEFAULT_FX_RATES_TO_HKD);

      fetchMock.mockRejectedValueOnce(new DOMException('Aborted', 'AbortError'));
      const fbAbort = await getLocalFxRates();
      expect(fbAbort.source).toBe('fallback');

      fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ result: 'error' }), { status: 200 }));
      const fbBadJson = await getLocalFxRates();
      expect(fbBadJson.source).toBe('fallback');
    });
  });

  describe('3. BYOK AI 服務商錯誤與逾時及月報退回', () => {
    const geminiSettings: ByokAiSettings = {
      provider: 'gemini',
      apiKey: 'AIza-test',
      model: 'gemini-3.8-flash',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    };
    const openRouterSettings: ByokAiSettings = {
      provider: 'openrouter',
      apiKey: 'sk-or-test',
      model: 'google/gemini-2.0-flash-exp:free',
      baseUrl: 'https://openrouter.ai/api/v1/chat/completions',
    };

    it('30s 逾時、Gemini 香港封鎖訊息、OpenRouter 401/429/500 錯誤與月報自動退回本機', async () => {
      // 30s AbortError 逾時
      vi.useFakeTimers();
      vi.stubGlobal(
        'fetch',
        vi.fn((_url: string | URL, init?: RequestInit) => {
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              reject(new DOMException('The operation was aborted', 'AbortError'));
            });
          });
        }),
      );
      const timeoutPromise = callByokJson(openRouterSettings, 'sys', 'usr');
      const timeoutAssert = expect(timeoutPromise).rejects.toThrow('AI 回應逾時，請稍後再試');
      await vi.advanceTimersByTimeAsync(30_000);
      await timeoutAssert;
      vi.useRealTimers();

      // Gemini location is not supported
      vi.stubGlobal(
        'fetch',
        vi.fn(async () =>
          new Response(
            JSON.stringify({ error: { message: 'User location is not supported for the API use.' } }),
            { status: 400 },
          ),
        ),
      );
      await expect(callByokJson(geminiSettings, 'sys', 'usr')).rejects.toThrow(
        'Google Gemini 不支援香港 IP 直連',
      );

      // OpenRouter 401 / 429 / 500
      for (const status of [401, 429, 500]) {
        vi.stubGlobal(
          'fetch',
          vi.fn(async () =>
            new Response(JSON.stringify({ error: { message: `Err ${status}` } }), { status }),
          ),
        );
        await expect(callByokJson(openRouterSettings, 'sys', 'usr')).rejects.toThrow(
          `AI 服務回應錯誤：Err ${status}`,
        );
      }

      // generateMonthlyFinancialReport 於 AI 失敗時自動退回本機粵語月報
      await saveByokAiSettings(openRouterSettings);
      const report = await generateMonthlyFinancialReport(0, { forceRefresh: true });
      expect(report.source).toBe('local');
      expect(report.fallbackNote).toContain('AI 呼叫暫時失敗');
      expect(report.cantoneseSummary).toContain('智帳通財務月報');
    });
  });

  describe('4. /ledgerflow/ 子路徑與 Service Worker 靜態／執行期驗證', () => {
    it('靜態檢查 vite.config.ts、privacy.html、terms.html 不硬編碼根路徑', () => {
      const webRoot = path.resolve(__dirname, '..');
      const viteCfg = fs.readFileSync(path.join(webRoot, 'vite.config.ts'), 'utf8');
      const privacyHtml = fs.readFileSync(path.join(webRoot, 'public/privacy.html'), 'utf8');
      const termsHtml = fs.readFileSync(path.join(webRoot, 'public/terms.html'), 'utf8');

      expect(viteCfg).toContain('process.env.VITE_BASE_PATH');
      expect(viteCfg).toContain('scope: normalizedWebBase');
      expect(viteCfg).toContain('start_url: normalizedWebBase');
      expect(viteCfg).toContain('`${normalizedWebBase}?action=quick-entry`');
      expect(privacyHtml).toContain('href="./"');
      expect(termsHtml).toContain('href="./"');
      expect(termsHtml).toContain('href="./privacy.html"');
    });

    it('Mock Workbox 與 ServiceWorkerGlobalScope 驗證 /ledgerflow/ 導覽回退、同源通知與 Background Sync', async () => {
      vi.resetModules();
      const swListeners = new Map<string, (ev: unknown) => void>();
      const clientFocus = vi.fn(async () => undefined);
      const clientNavigate = vi.fn(async () => undefined);
      const clientPostMessage = vi.fn();
      const openWindow = vi.fn(async () => undefined);
      const matchAll = vi.fn(async () => [
        { focus: clientFocus, navigate: clientNavigate, postMessage: clientPostMessage },
      ]);

      const mockSelf = {
        __WB_MANIFEST: [{ url: '/ledgerflow/index.html', revision: '1' }],
        skipWaiting: vi.fn(),
        registration: {
          scope: 'https://terrychow0515.github.io/ledgerflow/',
          showNotification: vi.fn(async () => undefined),
        },
        clients: { matchAll, openWindow },
        navigator: {},
        setTimeout: ((...args: Parameters<typeof setTimeout>) =>
          globalThis.setTimeout(...args)) as typeof setTimeout,
        clearTimeout: ((id: ReturnType<typeof setTimeout>) =>
          globalThis.clearTimeout(id)) as typeof clearTimeout,
        addEventListener: (type: string, cb: (ev: unknown) => void) => {
          swListeners.set(type, cb);
        },
      };
      vi.stubGlobal('self', mockSelf);

      await import('../src/sw');

      // v8.9: 改為明確 prompt 更新模式，收到 SKIP_WAITING 訊息才呼叫 skipWaiting
      expect(mockSelf.skipWaiting).not.toHaveBeenCalled();
      swListeners.get('message')?.({ data: { type: 'SKIP_WAITING' } });
      expect(mockSelf.skipWaiting).toHaveBeenCalledTimes(1);
      expect(workboxMock.clientsClaim).toHaveBeenCalledTimes(1);
      expect(workboxMock.cleanupOutdatedCaches).toHaveBeenCalledTimes(1);
      expect(workboxMock.precacheAndRoute).toHaveBeenCalledWith(mockSelf.__WB_MANIFEST);

      // 1. 離線導覽回退至 /ledgerflow/index.html
      vi.stubGlobal('fetch', vi.fn(async () => {
        throw new Error('offline');
      }));
      workboxMock.matchPrecache.mockImplementation(async (key: string) =>
        key === '/ledgerflow/index.html' ? new Response('<html>OK</html>', { status: 200 }) : undefined,
      );
      let responded: Promise<Response> | undefined;
      swListeners.get('fetch')?.({
        request: { mode: 'navigate' },
        respondWith: (p: Promise<Response>) => {
          responded = p;
        },
      });
      const offlinePage = await responded!;
      expect(offlinePage.status).toBe(200);
      expect(await offlinePage.text()).toBe('<html>OK</html>');

      // 2. notificationclick 僅允許同源導向，跨網域重置為 scope
      let clickWait: Promise<unknown> | undefined;
      swListeners.get('notificationclick')?.({
        notification: { close: vi.fn(), data: { url: 'https://evil.com/phish' } },
        waitUntil: (p: Promise<unknown>) => {
          clickWait = p;
        },
      });
      await clickWait;
      expect(clientNavigate).toHaveBeenCalledWith('https://terrychow0515.github.io/ledgerflow/');

      // 3. Background Sync 發送 LEDGERFLOW_TRIGGER_SYNC 訊息
      let syncWait: Promise<unknown> | undefined;
      swListeners.get('sync')?.({
        tag: 'ledgerflow-sync-queue',
        waitUntil: (p: Promise<unknown>) => {
          syncWait = p;
        },
      });
      await syncWait;
      expect(clientPostMessage).toHaveBeenCalledWith({ type: 'LEDGERFLOW_TRIGGER_SYNC' });
    });
  });

  describe('5. IndexedDB 失敗／localStorage 回退與鎖定保護', () => {
    it('IDB 失敗回退 localStorage、QuotaExceededError 中文訊息、版本較新優先及鎖定時不覆寫密文', async () => {
      vi.resetModules();

      // 模擬 indexedDB.open 失敗
      vi.stubGlobal('indexedDB', {
        open: () => {
          const req: Record<string, unknown> = {
            error: new Error('IDB blocked'),
            onupgradeneeded: null,
            onsuccess: null,
            onerror: null,
          };
          queueMicrotask(() => {
            (req.onerror as (() => void) | null)?.();
          });
          return req;
        },
      });

      const storeMod = await import('../src/lib/local-engine/vault-store');
      const cryptMod = await import('../src/lib/local-crypto');
      const encMod = await import('../src/lib/local-data-encryption');

      const v0 = storeMod.createStarterVault();
      v0.accounts[0]!.name = 'LS-Fallback-Bank';
      await storeMod.saveVault(v0, { silentSync: true });
      const fallbackRaw = lsMap.get('ledgerflow-vault-v3-fallback:main');
      expect(fallbackRaw).toContain('LS-Fallback-Bank');

      // 重新載入可從 fallback 讀回
      storeMod.resetVaultCacheForTesting();
      const loaded = await storeMod.loadVault();
      expect(loaded.accounts[0]!.name).toBe('LS-Fallback-Bank');

      // QuotaExceededError 拋出中文提示
      const origWindow = globalThis.window;
      vi.stubGlobal('window', {
        ...origWindow,
        localStorage: {
          ...origWindow.localStorage,
          setItem: () => {
            throw new DOMException('Quota exceeded', 'QuotaExceededError');
          },
        },
      });
      await expect(storeMod.saveVault(loaded, { silentSync: true })).rejects.toThrow(
        '裝置本機儲存空間已滿',
      );
      vi.stubGlobal('window', origWindow);

      // 切回 fake-indexeddb，驗證 IDB 與 LS 版本不一致時優先取較新版本 + 鎖定保護
      vi.resetModules();
      const { IDBFactory } = await import('fake-indexeddb');
      vi.stubGlobal('indexedDB', new IDBFactory());

      const store2 = await import('../src/lib/local-engine/vault-store');
      const crypt2 = await import('../src/lib/local-crypto');
      const enc2 = await import('../src/lib/local-data-encryption');

      const idbVault = store2.createStarterVault();
      idbVault.revision = 2;
      idbVault.updatedAt = '2026-12-01T00:00:00.000Z';
      idbVault.accounts[0]!.name = 'Older-IDB';
      await store2.saveVault(idbVault, { silentSync: true, bumpRevision: false });

      const newerLsVault = structuredClone(idbVault);
      newerLsVault.revision = 5;
      newerLsVault.updatedAt = '2026-12-10T00:00:00.000Z';
      newerLsVault.accounts[0]!.name = 'Newer-LS';
      lsMap.set('ledgerflow-vault-v3-fallback:main', JSON.stringify(newerLsVault));

      store2.resetVaultCacheForTesting();
      expect((await store2.loadVault()).accounts[0]!.name).toBe('Newer-LS');

      // 啟用本機加密並鎖定 -> loadVault() 必拋 LOCAL_DATA_LOCKED 絕不覆寫密文
      await enc2.enableLocalEncryption('1234');
      store2.resetVaultCacheForTesting();
      crypt2.resetLocalCryptStateForTesting();
      await expect(store2.loadVault()).rejects.toThrow(crypt2.LOCAL_DATA_LOCKED);
      expect(lsMap.get('ledgerflow-vault-v3-fallback:main')).toContain('lf_local_enc');
    }, 30_000);
  });

  describe('6. 離線功能與重連自動同步', () => {
    it('離線粵語語音解析、無 Key 離線月報快取、離線 PDF 建構', async () => {
      mockNavigator.onLine = false;
      vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('No network'))));

      const voiceItems = parseCantoneseVoiceBatch('八個半 買咖啡，的士一百二，收到人工三萬蚊');
      expect(voiceItems).toHaveLength(3);
      expect(voiceItems[0]!.amountCents).toBe(850);
      expect(voiceItems[1]!.amountCents).toBe(12_000);
      expect(voiceItems[2]!.txKind).toBe('income');
      expect(voiceItems[2]!.amountCents).toBe(3_000_000);

      const report = await generateMonthlyFinancialReport(0);
      expect(report.source).toBe('local');
      expect(lsMap.get(`ledgerflow-monthly-report-v37:main:${report.cycleKey}`)).toBeTruthy();

      const tinyJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
      const pdf = buildPdfFromJpegPages([{ jpeg: tinyJpeg, widthPx: 595, heightPx: 842 }], '離線月報');
      const text = new TextDecoder('latin1').decode(pdf);
      expect(text.startsWith('%PDF-1.4')).toBe(true);
      expect(text.trimEnd().endsWith('%%EOF')).toBe(true);
    });

    it('[v4.2 FIX: AUD-R3-02] App.tsx 移除重複 window online 監聽，統一經 subscribeNativeLifecycle 處理', () => {
      const onNet = vi.fn();
      const unsubWeb = subscribeNativeLifecycle({ onNetworkChange: onNet });
      (globalThis.window as unknown as Window).dispatchEvent(new Event('offline'));
      (globalThis.window as unknown as Window).dispatchEvent(new Event('online'));
      expect(onNet).toHaveBeenNthCalledWith(1, false);
      expect(onNet).toHaveBeenNthCalledWith(2, true);
      unsubWeb();

      capMock.isNative = true;
      capMock.platform = 'ios';
      const unsubNative = subscribeNativeLifecycle({ onNetworkChange: onNet });
      expect(capMock.netListeners).toHaveLength(1);
      capMock.netListeners[0]!({ connected: true });
      expect(onNet).toHaveBeenNthCalledWith(3, true);
      unsubNative();

      const appSource = fs.readFileSync(path.resolve(__dirname, '../src/App.tsx'), 'utf8');
      const driveSource = fs.readFileSync(
        path.resolve(__dirname, '../src/lib/google-drive.ts'),
        'utf8',
      );
      expect(appSource).toContain('onNetworkChange(connected)');
      expect(appSource).not.toContain("window.addEventListener('online'");
      expect(driveSource).not.toContain("addEventListener('online'");
    });
  });
});
