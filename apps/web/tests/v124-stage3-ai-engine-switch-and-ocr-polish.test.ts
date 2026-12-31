import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { aiAssistantRequestSchema } from '@ledgerflow/shared';
import { askByokAiAssistant, saveByokAiSettings } from '../src/lib/byok-ai';
import {
  createStarterVault,
  resetVaultCacheForTesting,
  saveVault,
} from '../src/lib/local-engine/vault-store';

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

describe('v11.14 Stage 3 AI engine switch & offline override', () => {
  const originalWindow = globalThis.window;
  const originalFetch = globalThis.fetch;

  beforeEach(async () => {
    vi.stubGlobal('window', {
      localStorage: createMemoryStorage(),
      sessionStorage: createMemoryStorage(),
      location: { origin: 'https://terrychow0515.github.io' },
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    });
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(new Date('2026-12-20T04:00:00Z')), {
      silentSync: true,
      bumpRevision: false,
    });
  });

  afterEach(async () => {
    await saveByokAiSettings(null).catch(() => undefined);
    vi.stubGlobal('window', originalWindow);
    vi.stubGlobal('fetch', originalFetch);
    vi.restoreAllMocks();
  });

  it('preserves preferOffline in aiAssistantRequestSchema', () => {
    const parsed = aiAssistantRequestSchema.parse({
      message: '今期洗咗幾多',
      preferOffline: true,
    });
    expect(parsed.preferOffline).toBe(true);
  });

  it('makes zero network calls when preferOffline is true even if home_gpu BYOK is configured', async () => {
    await saveByokAiSettings({
      provider: 'home_gpu',
      apiKey: 'gpu-token',
      model: 'qwen2.5vl:7b',
      baseUrl: 'https://ledgerflow-ocr-relay.terry-hk-app.workers.dev/v1/chat/completions',
    });

    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const res = await askByokAiAssistant({
      message: '今期洗咗幾多？',
      history: [],
      includeMerchants: true,
      includeNotes: false,
      preferOffline: true,
    });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(res.intent).toBe('qa_answer');
    expect(res.answer).toContain('本週期');
  });

  it('calls configured home_gpu endpoint normally when preferOffline is false', async () => {
    await saveByokAiSettings({
      provider: 'home_gpu',
      apiKey: 'gpu-token',
      model: 'qwen2.5vl:7b',
      baseUrl: 'http://192.168.1.99:8787',
    });

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        choices: [
          {
            message: {
              content: JSON.stringify({
                intent: 'qa_answer',
                answer: 'GPU 正常回應',
                drafts: [],
              }),
            },
          },
        ],
      }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const res = await askByokAiAssistant({
      message: '今期洗咗幾多？',
      history: [],
      includeMerchants: true,
      includeNotes: false,
      preferOffline: false,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(res.answer).toBe('GPU 正常回應');
  });
});
