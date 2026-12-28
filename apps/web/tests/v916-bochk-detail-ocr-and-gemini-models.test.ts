import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { detectHkBankFromAccountClearingCode } from '@ledgerflow/shared';

const lsMap = new Map<string, string>();
function installGlobals() {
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
installGlobals();

import { parseAccountBalancesFromOcrText } from '../src/lib/account-screenshot-init';
import {
  BYOK_PROVIDER_MODELS,
  callByokJson,
  readByokAiSettingsSync,
  saveByokAiSettings,
} from '../src/lib/byok-ai';
import {
  createStarterVault,
  loadVault,
  resetVaultCacheForTesting,
  saveVault,
} from '../src/lib/local-engine/vault-store';

describe('v9.16 中銀儲蓄明細頁真圖 OCR 修復 + Gemini 3.5/3.8 模型自動升級', () => {
  beforeEach(async () => {
    installGlobals();
    lsMap.clear();
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(), { silentSync: true, bumpRevision: false });
  });

  afterEach(async () => {
    await saveByokAiSettings(null).catch(() => undefined);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    installGlobals();
  });

  describe('1. 中銀香港儲蓄戶口明細真圖回歸測試', () => {
    it('含原始中銀 012 帳號：認作中銀銀行資產戶口、取可用餘額 27,701.86、唔俾底部定期存款劫持並完全去敏', async () => {
      const vault = await loadVault();
      const raw = [
        'BITE - 012-875-1-012345-6',
        '賬面餘額',
        'wx 27,707 a',
        '可用餘額 ： 港元 27,701.86',
        '最近交易紀錄',
        '您沒有最近交易紀錄。',
        '更多',
        '定期存款',
      ].join('\n');

      const res = parseAccountBalancesFromOcrText(raw, {
        sourceLabel: '中銀明細真圖',
        existingAccounts: vault.accounts,
      });

      expect(res.drafts).toHaveLength(1);
      const acc = res.drafts[0]!;
      expect(acc.name).toContain('中銀');
      expect(acc.institutionKey).toBe('bochk');
      expect(acc.kind).toBe('asset');
      expect(acc.subType).toBe('bank');
      expect(acc.balanceCents).toBe(2_770_186);
      expect(acc.confidence).toBe('high');

      expect(res.redactedText.text).toContain('[ACCT]');
      expect(res.redactedText.text).not.toContain('012-875-1-012345-6');
    });

    it('無原始帳號（僅剩 [ACCT] 遮罩）：憑中銀明細指紋仍認作中銀銀行資產 27,701.86', async () => {
      const vault = await loadVault();
      const raw = [
        'BITE - [ACCT]',
        '賬面餘額',
        'wx 27,707 a',
        '可用餘額 ： 港元 27,701.86',
        '最近交易紀錄',
        '您沒有最近交易紀錄。',
        '更多',
        '定期存款',
      ].join('\n');

      const res = parseAccountBalancesFromOcrText(raw, {
        sourceLabel: '中銀遮罩真圖',
        existingAccounts: vault.accounts,
      });

      expect(res.drafts).toHaveLength(1);
      const acc = res.drafts[0]!;
      expect(acc.institutionKey).toBe('bochk');
      expect(acc.kind).toBe('asset');
      expect(acc.subType).toBe('bank');
      expect(acc.balanceCents).toBe(2_770_186);
    });
  });

  describe('2. 香港金管局 3 位銀行結算代碼辨識（detectHkBankFromAccountClearingCode）', () => {
    it('準確由結構化帳號前綴識別香港主要銀行且唔會誤判金額', () => {
      expect(detectHkBankFromAccountClearingCode('012-875-1-012345-6')?.key).toBe('bochk');
      expect(detectHkBankFromAccountClearingCode('024-123456-882')?.key).toBe('hang_seng');
      expect(detectHkBankFromAccountClearingCode('004-456789-833')?.key).toBe('hsbc');
      expect(detectHkBankFromAccountClearingCode('003 123 4567890')?.key).toBe('sc_hk');
      expect(detectHkBankFromAccountClearingCode('387-123-4567890')?.key).toBe('za_bank');

      expect(detectHkBankFromAccountClearingCode('HK$12,520.85')).toBeNull();
      expect(detectHkBankFromAccountClearingCode('012.34')).toBeNull();
    });
  });

  describe('3. Gemini 3.5/3.8 最新模型與停用模型自動重試升級', () => {
    it('BYOK_PROVIDER_MODELS.gemini 更新為 gemini-3.5-flash-lite 與 gemini-3.8-flash 並移除停用推薦', () => {
      const ids = BYOK_PROVIDER_MODELS.gemini.map((m) => m.id);
      expect(ids).toContain('gemini-3.5-flash-lite');
      expect(ids).toContain('gemini-3.8-flash');
      expect(ids).not.toContain('gemini-2.5-flash-lite');
    });

    it('callByokJson 遇到 gemini-2.5-flash-lite 停用錯誤時自動改用建議模型 gemini-3.5-flash-lite 重試並升級設定', async () => {
      await saveByokAiSettings({
        provider: 'gemini',
        apiKey: 'AIza-mock-key',
        model: 'gemini-2.5-flash-lite',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      });

      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              error: {
                message:
                  'This model models/gemini-2.5-flash-lite is no longer available to new users. Please update your code to use models/gemini-3.5-flash-lite for the latest features and improvements.',
              },
            }),
            { status: 404, headers: { 'Content-Type': 'application/json' } },
          ),
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      vi.stubGlobal('fetch', fetchMock);

      const settings = readByokAiSettingsSync()!;
      const result = await callByokJson<{ ok: boolean }>(
        settings,
        'sys',
        'user',
      );

      expect(result).toEqual({ ok: true });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(String(fetchMock.mock.calls[1]?.[0])).toContain(
        'models/gemini-3.5-flash-lite:generateContent',
      );

      await Promise.resolve();
      expect(readByokAiSettingsSync()?.model).toBe('gemini-3.5-flash-lite');
    });
  });
});
