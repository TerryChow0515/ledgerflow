import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cleanBankMerchantPrefix,
  jsonRestorePayloadSchema,
  type AccountDto,
} from '@ledgerflow/shared';

const lsMap = new Map<string, string>();
const mockNavigator = { onLine: true };

function installGlobals(online = true) {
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
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
    setTimeout: ((...args: Parameters<typeof setTimeout>) =>
      globalThis.setTimeout(...args)) as typeof setTimeout,
    clearTimeout: ((id: ReturnType<typeof setTimeout>) =>
      globalThis.clearTimeout(id)) as typeof clearTimeout,
    location: { origin: 'https://terrychow0515.github.io', pathname: '/ledgerflow/', search: '' },
  });
}
installGlobals(true);

import { api } from '../src/lib/api';
import { mergeDivergentVaults } from '../src/lib/google-drive';
import {
  createEmptyLearningMemory,
  lookupBankHintLearning,
  lookupLearningSuggestion,
  normalizeLearningMemory,
  recordLearningFeedbackInMemory,
} from '../src/lib/learning-memory';
import {
  buildDeidentifiedLearningPayload,
  exportDeidentifiedLearningJson,
  getLearningSyncConfig,
  saveLearningSyncConfig,
  syncDeidentifiedLearning,
  validateLearningSyncEndpointUrl,
} from '../src/lib/learning-sync';
import { LOCAL_DATA_LOCKED, resetLocalCryptStateForTesting } from '../src/lib/local-crypto';
import {
  disableLocalEncryption,
  enableLocalEncryption,
  unlockLocalData,
} from '../src/lib/local-data-encryption';
import {
  localConfirmTransaction,
  localCreateManualTransaction,
  localDeleteCategoryAccount,
  localUpdateSettings,
  localUpdateTransaction,
} from '../src/lib/local-engine/vault-core';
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
  SYSTEM_UNCAT_NAME,
} from '../src/lib/local-engine/vault-store';

function readRawVaultFromIdb(key = 'main'): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('ledgerflow-vault-v3', 1);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const req = open.result.transaction('vault', 'readonly').objectStore('vault').get(key);
      req.onsuccess = () => resolve(req.result as unknown);
      req.onerror = () => reject(req.error);
    };
  });
}

describe('R3 App 內本機持續學習機制與去識別化同步（Continual Learning & De-Identified Sync）', () => {
  beforeEach(async () => {
    installGlobals(true);
    lsMap.clear();
    resetLocalCryptStateForTesting();
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(), { silentSync: true, bumpRevision: false });
  });

  afterEach(async () => {
    await disableLocalEncryption('1234').catch(() => undefined);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    installGlobals(true);
  });

  it('cleanBankMerchantPrefix 移除 ## 與卡前綴同時嚴格保留 HKG / HONG KONG', () => {
    expect(cleanBankMerchantPrefix('##Uber B.V. Central & Wes HKG')).toBe(
      'Uber B.V. Central & Wes HKG',
    );
    expect(cleanBankMerchantPrefix("##MCDONALD'S HK 164 HONG KONG HKG")).toBe(
      "MCDONALD'S HK 164 HONG KONG HKG",
    );
    expect(cleanBankMerchantPrefix('##MTR - RIDES')).toBe('MTR - RIDES');
    expect(cleanBankMerchantPrefix('VISA*STARBUCKS HK')).toBe('STARBUCKS HK');
  });

  it('正確計算確認／修正／覆寫信心分數並實施 500 條 LRU＋低分淘汰上限', async () => {
    const vault = await loadVault();
    const food = vault.accounts.find((a) => a.kind === 'expense' && a.name === '餐飲')!;
    const transport = vault.accounts.find((a) => a.kind === 'expense' && a.name === '交通')!;
    const bank = vault.accounts.find((a) => a.kind === 'asset' && a.subType === 'bank')!;
    const card = vault.accounts.find((a) => a.kind === 'liability')!;

    // 1. 初次確認 -> confidence = 70
    let mem = recordLearningFeedbackInMemory(
      createEmptyLearningMemory(),
      {
        rawMerchantName: '##CAFE DE CORAL',
        txKind: 'expense',
        accountId: card.id,
        expenseAccountId: food.id,
        bankHint: '中銀香港 BOC',
        wasCorrected: false,
        source: 'pdf_import',
      },
      vault.accounts,
    );
    expect(mem.merchantRules).toHaveLength(1);
    expect(mem.merchantRules[0]!.confidenceScore).toBe(70);
    expect(mem.merchantRules[0]!.confirmCount).toBe(1);
    expect(mem.bankHints).toHaveLength(1);
    expect(mem.bankHints[0]!.accountId).toBe(card.id);

    // 2. 同方向再確認 -> +5 (75)，最高 100
    for (let i = 0; i < 8; i++) {
      mem = recordLearningFeedbackInMemory(
        mem,
        {
          rawMerchantName: 'CAFE DE CORAL',
          txKind: 'expense',
          accountId: card.id,
          expenseAccountId: food.id,
          wasCorrected: false,
          source: 'review_queue',
        },
        vault.accounts,
      );
    }
    expect(mem.merchantRules[0]!.confidenceScore).toBe(100);
    expect(mem.merchantRules[0]!.confirmCount).toBe(9);

    // 3. 用戶改為不同分類 -> 立即切換目標分類、correctionCount+1、confidence = max(75, prev - 5) = 95
    mem = recordLearningFeedbackInMemory(
      mem,
      {
        rawMerchantName: 'CAFE DE CORAL',
        correctedMerchantName: '大家樂',
        txKind: 'expense',
        accountId: card.id,
        expenseAccountId: transport.id,
        wasCorrected: true,
        source: 'edit_entry',
      },
      vault.accounts,
    );
    expect(mem.merchantRules[0]!.expenseAccountId).toBe(transport.id);
    expect(mem.merchantRules[0]!.canonicalMerchantName).toBe('大家樂');
    expect(mem.merchantRules[0]!.correctionCount).toBe(1);
    expect(mem.merchantRules[0]!.confidenceScore).toBe(95);

    // 4. 初次修正新商戶為轉帳 -> confidence = 80
    mem = recordLearningFeedbackInMemory(
      mem,
      {
        rawMerchantName: 'FPS PAYME TOPUP',
        txKind: 'transfer',
        accountId: bank.id,
        counterAccountId: card.id,
        bankHint: 'PayMe',
        wasCorrected: true,
        source: 'gmail_import',
      },
      vault.accounts,
    );
    const fpsMatch = lookupLearningSuggestion(
      mem,
      'FPS PAYME TOPUP',
      'expense',
      new Set(vault.accounts.filter((a) => a.isActive).map((a) => a.id)),
    );
    expect(fpsMatch?.preferredTxKind).toBe('transfer');
    expect(fpsMatch?.counterAccountId).toBe(card.id);
    expect(fpsMatch?.confidenceScore).toBe(80);
    expect(lookupBankHintLearning(mem, 'PayMe')?.accountId).toBe(bank.id);

    // 5. 500 條上限淘汰：加入 520 條規則，近期高分規則必須保留，最舊低分規則被淘汰
    let cappedMem = createEmptyLearningMemory();
    for (let i = 0; i < 520; i++) {
      const ts = new Date(Date.UTC(2026, 0, 1, 0, i));
      cappedMem = recordLearningFeedbackInMemory(
        cappedMem,
        {
          rawMerchantName: `MERCHANT_${String(i).padStart(4, '0')}`,
          txKind: 'expense',
          expenseAccountId: food.id,
          wasCorrected: i >= 500, // 最後 20 條為修正(80分)且時間最新
          source: 'csv_import',
        },
        vault.accounts,
        ts,
      );
    }
    expect(cappedMem.merchantRules).toHaveLength(500);
    const validIds = new Set(vault.accounts.map((a) => a.id));
    expect(lookupLearningSuggestion(cappedMem, 'MERCHANT_0519', 'expense', validIds)).not.toBeNull();
    expect(lookupLearningSuggestion(cappedMem, 'MERCHANT_0000', 'expense', validIds)).toBeNull();
  });

  it('跨工作階段持久化與 PIN AES-256-GCM 靜態加密完全相容，且 localUpdateTransaction 為單一寫入源', async () => {
    const vault = await loadVault();
    const bank = vault.accounts.find((a) => a.kind === 'asset' && a.subType === 'bank')!;
    const food = vault.accounts.find((a) => a.kind === 'expense' && a.name === '餐飲')!;
    const transport = vault.accounts.find((a) => a.kind === 'expense' && a.name === '交通')!;
    const uncat = vault.accounts.find(
      (a) => a.kind === 'expense' && a.name === SYSTEM_UNCAT_NAME,
    )!;

    // 1. 建立一筆待審核交易並於審核隊列確認分類 -> 寫入學習記憶
    const pendingEntryId = crypto.randomUUID();
    vault.entries.unshift({
      id: pendingEntryId,
      txKind: 'expense',
      merchantName: '##TAMJAI SAMGOR HKG',
      amountCents: 6_800,
      originalCurrency: 'HKD',
      originalAmountCents: null,
      fxRate: 1,
      receiptKey: null,
      note: null,
      source: 'csv_import',
      status: 'pending_review',
      isRecurring: false,
      excludeFromBudget: false,
      isUserLocked: false,
      isSplit: false,
      occurredAt: '2026-12-10T12:00:00+08:00',
      createdAt: '2026-12-10T12:00:00+08:00',
      tags: [],
      lines: [
        {
          id: crypto.randomUUID(),
          entryId: pendingEntryId,
          accountId: uncat.id,
          accountName: uncat.name,
          accountKind: 'expense',
          side: 'debit',
          deltaCents: 6_800,
          note: null,
        },
        {
          id: crypto.randomUUID(),
          entryId: pendingEntryId,
          accountId: bank.id,
          accountName: bank.name,
          accountKind: 'asset',
          side: 'credit',
          deltaCents: -6_800,
          note: null,
        },
      ],
    });
    await saveVault(vault, { silentSync: true, bumpRevision: false });

    await localConfirmTransaction(pendingEntryId, {
      action: 'categorize',
      expenseAccountId: food.id,
      merchantName: '譚仔三哥',
      rememberRule: false, // 即使不建立傳統規則，也應記錄本機學習記憶
    });

    // 2. 編輯交易（只改備註不應觸發學習寫入；改分類＋商戶應觸發一次）
    const { entry: created } = await localCreateManualTransaction({
      txKind: 'expense',
      merchantName: 'KEETA*STARBUCKS',
      amountCents: 4_500,
      accountId: bank.id,
      expenseAccountId: food.id,
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: false,
      isRecurring: false,
    });
    const eventsBeforeNoteEdit = (await api.getLearningMemory()).totalFeedbackEvents;
    await localUpdateTransaction(created.id, { note: '純備註不計入修正' });
    expect((await api.getLearningMemory()).totalFeedbackEvents).toBe(eventsBeforeNoteEdit);

    await localUpdateTransaction(created.id, {
      merchantName: '星巴克咖啡',
      expenseAccountId: transport.id,
    });
    expect((await api.getLearningMemory()).totalFeedbackEvents).toBe(eventsBeforeNoteEdit + 1);

    // 3. 啟用 PIN 加密 -> 磁碟密文不含明文商戶，重啟鎖定後解鎖可完整恢復學習記憶
    await enableLocalEncryption('1234');
    const rawDisk = await readRawVaultFromIdb('main');
    expect(JSON.stringify(rawDisk)).not.toContain('譚仔三哥');
    expect(JSON.stringify(rawDisk)).not.toContain('星巴克咖啡');

    resetVaultCacheForTesting();
    resetLocalCryptStateForTesting();
    await expect(loadVault()).rejects.toThrow(LOCAL_DATA_LOCKED);

    expect(await unlockLocalData('1234')).toBe(true);
    const unlockedMem = await api.getLearningMemory();
    const activeIds = new Set(
      (await loadVault()).accounts.filter((a) => a.isActive).map((a) => a.id),
    );
    const tamjaiSuggestion = lookupLearningSuggestion(
      unlockedMem,
      '##TAMJAI SAMGOR HKG',
      'expense',
      activeIds,
    );
    expect(tamjaiSuggestion?.canonicalMerchantName).toBe('譚仔三哥');
    expect(tamjaiSuggestion?.expenseAccountId).toBe(food.id);
    const sbSuggestion = lookupLearningSuggestion(
      unlockedMem,
      'KEETA*STARBUCKS',
      'expense',
      activeIds,
    );
    expect(sbSuggestion?.canonicalMerchantName).toBe('星巴克咖啡');
    expect(sbSuggestion?.expenseAccountId).toBe(transport.id);
  }, 30_000);

  it('分類刪除、停用與轉移時同步清理或遷移學習記憶', async () => {
    await localUpdateSettings({
      createExpenseCategory: { name: '寵物開支', icon: '🐶', allocatedCents: 100_000 },
    });
    const v0 = await loadVault();
    const petCat = v0.accounts.find((a) => a.name === '寵物開支')!;
    const dailyCat = v0.accounts.find((a) => a.name === '日常雜費')!;
    const cash = v0.accounts.find((a) => a.name === '現金')!;

    await api.recordLearningFeedback({
      rawMerchantName: 'Q-PETS HK',
      txKind: 'expense',
      accountId: cash.id,
      expenseAccountId: petCat.id,
      wasCorrected: true,
      source: 'quick_entry',
    });

    // 1. 無交易使用 -> 硬刪除分類後，學習規則之無效分類也被清除
    await localDeleteCategoryAccount(petCat.id);
    let memAfterHard = await api.getLearningMemory();
    const qpetsAfterHard = memAfterHard.merchantRules.find((r) =>
      r.normalizedPattern.includes('q pets'),
    );
    expect(qpetsAfterHard?.expenseAccountId ?? null).toBeNull();

    // 2. 有交易使用 -> disable 保留紀錄但 lookup 忽略已停用分類；reassign 同步更新目標分類
    await localCreateManualTransaction({
      txKind: 'expense',
      merchantName: 'DONKI',
      amountCents: 12_000,
      accountId: cash.id,
      expenseAccountId: dailyCat.id,
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: false,
      isRecurring: false,
    });
    await api.recordLearningFeedback({
      rawMerchantName: 'DON DON DONKI',
      txKind: 'expense',
      accountId: cash.id,
      expenseAccountId: dailyCat.id,
      wasCorrected: true,
      source: 'ocr_draft',
    });

    await localDeleteCategoryAccount(dailyCat.id, { mode: 'disable' });
    const vDisabled = await loadVault();
    const activeIdsAfterDisable = new Set(
      vDisabled.accounts.filter((a) => a.isActive).map((a) => a.id),
    );
    const matchWhenDisabled = lookupLearningSuggestion(
      vDisabled.learningMemory,
      'DON DON DONKI',
      'expense',
      activeIdsAfterDisable,
    );
    expect(matchWhenDisabled?.expenseAccountId ?? null).toBeNull();

    const foodCat = vDisabled.accounts.find((a) => a.name === '餐飲')!;
    await localDeleteCategoryAccount(dailyCat.id, {
      mode: 'reassign',
      reassignToAccountId: foodCat.id,
    });
    const vReassigned = await loadVault();
    const reassignedRule = vReassigned.learningMemory?.merchantRules.find((r) =>
      r.normalizedPattern.includes('don don donki'),
    );
    expect(reassignedRule?.expenseAccountId).toBe(foodCat.id);
    expect(reassignedRule?.expenseAccountName).toBe(foodCat.name);
  });

  it('JSON 匯出（scope=all vs cycle）與向後相容還原（含舊版無欄位及失效帳戶清理與原型鍵防護）', async () => {
    const v0 = await loadVault();
    const food = v0.accounts.find((a) => a.name === '餐飲')!;
    const cash = v0.accounts.find((a) => a.name === '現金')!;

    await api.recordLearningFeedback({
      rawMerchantName: 'SUSHIRO HK',
      correctedMerchantName: '壽司郎',
      txKind: 'expense',
      accountId: cash.id,
      expenseAccountId: food.id,
      wasCorrected: true,
      source: 'pdf_import',
    });

    const allExport = JSON.parse(await (await buildLocalExportFile('json', 'all')).blob.text());
    const cycleExport = JSON.parse(await (await buildLocalExportFile('json', 'cycle')).blob.text());
    expect(allExport.version).toBe('1.6');
    expect(allExport.learningMemory?.merchantRules).toHaveLength(1);
    expect(cycleExport.learningMemory).toBeUndefined();

    // 向後相容：移除 learningMemory（模擬舊版 v1.6 備份）仍可順利預覽及還原
    const legacyBackup = structuredClone(allExport);
    delete legacyBackup.learningMemory;
    const legacyPreview = await localPreviewJsonRestore(legacyBackup);
    expect(legacyPreview.valid).toBe(true);
    await localCommitJsonRestore(legacyBackup);
    expect((await api.getLearningMemory()).merchantRules).toHaveLength(0);

    // 還原含無效帳戶 ID 之 learningMemory 時自動清洗無效參照
    const restoreWithStale = structuredClone(allExport);
    restoreWithStale.learningMemory.merchantRules.push({
      id: crypto.randomUUID(),
      normalizedPattern: 'ghost shop',
      displayPattern: 'GHOST SHOP',
      canonicalMerchantName: null,
      expenseAccountId: '00000000-0000-4000-8000-000000000999',
      expenseAccountName: '不存在分類',
      preferredAccountId: null,
      preferredTxKind: 'expense',
      counterAccountId: null,
      confidenceScore: 85,
      confirmCount: 1,
      correctionCount: 1,
      isActive: true,
      lastSource: 'quick_entry',
      createdAt: '2026-12-10T00:00:00.000Z',
      updatedAt: '2026-12-10T00:00:00.000Z',
      lastUsedAt: '2026-12-10T00:00:00.000Z',
    });
    await localCommitJsonRestore(restoreWithStale);
    const restoredMem = await api.getLearningMemory();
    expect(restoredMem.merchantRules.some((r) => r.normalizedPattern === 'sushi ro hk' || r.normalizedPattern === 'sushiro hk')).toBe(true);
    expect(restoredMem.merchantRules.some((r) => r.normalizedPattern === 'ghost shop')).toBe(false);

    // 原型污染與越界校驗拒絕
    const protoBackup = structuredClone(allExport);
    protoBackup.learningMemory = JSON.parse(
      '{"version":1,"__proto__":{"polluted":true},"merchantRules":[],"bankHints":[],"totalFeedbackEvents":0,"updatedAt":"2026-12-10T00:00:00.000Z"}',
    );
    expect(jsonRestorePayloadSchema.safeParse(protoBackup).success).toBe(false);

    const overScoreBackup = structuredClone(allExport);
    overScoreBackup.learningMemory.merchantRules[0].confidenceScore = 150;
    expect(jsonRestorePayloadSchema.safeParse(overScoreBackup).success).toBe(false);
  });

  it('Google Drive mergeDivergentVaults 無損合併雙邊學習記憶並容錯損毀 payload', () => {
    const local = createStarterVault();
    const cloud = createStarterVault();
    const localFood = local.accounts.find((a) => a.name === '餐飲')!;
    const cloudTransport = cloud.accounts.find((a) => a.name === '交通')!;

    local.learningMemory = recordLearningFeedbackInMemory(
      local.learningMemory,
      {
        rawMerchantName: 'LOCAL CAFE',
        txKind: 'expense',
        expenseAccountId: localFood.id,
        wasCorrected: false,
        source: 'quick_entry',
      },
      local.accounts,
    );
    cloud.learningMemory = recordLearningFeedbackInMemory(
      cloud.learningMemory,
      {
        rawMerchantName: 'CLOUD TAXI',
        txKind: 'expense',
        expenseAccountId: cloudTransport.id,
        wasCorrected: true,
        source: 'pdf_import',
      },
      cloud.accounts,
    );

    const merged = mergeDivergentVaults(local, cloud);
    expect(merged.learningMemory?.merchantRules.some((r) => r.normalizedPattern === 'local cafe')).toBe(true);
    expect(merged.learningMemory?.merchantRules.some((r) => r.normalizedPattern === 'cloud taxi')).toBe(true);

    // 損毀 learningMemory 容錯，絕不拋錯中斷同步
    const corruptCloud = structuredClone(cloud);
    (corruptCloud as unknown as Record<string, unknown>).learningMemory = {
      version: 99,
      merchantRules: 'NOT_AN_ARRAY',
      bankHints: [{ bankHint: '', accountId: null }],
      totalFeedbackEvents: -5,
    };
    const safeMerged = mergeDivergentVaults(local, corruptCloud);
    expect(safeMerged.learningMemory?.merchantRules).toHaveLength(1);
    expect(safeMerged.learningMemory?.merchantRules[0]!.normalizedPattern).toBe('local cafe');
    expect(normalizeLearningMemory(null).merchantRules).toEqual([]);
  });

  it('外部學習同步預設關閉、上傳前強制本機 PII 去敏且離線／無後端時核心記帳 100% 正常運作', async () => {
    // 1. 預設關閉 & 端點 URL 安全驗證
    expect(getLearningSyncConfig().enabled).toBe(false);
    expect(() => validateLearningSyncEndpointUrl('http://evil.example.com/sync')).toThrow();
    expect(() =>
      validateLearningSyncEndpointUrl('https://user:pass@example.com/sync'),
    ).toThrow();
    expect(validateLearningSyncEndpointUrl('http://localhost:8787/sync')).toBe(
      'http://localhost:8787/sync',
    );
    expect(validateLearningSyncEndpointUrl('https://ml.example.com/v1/learn')).toBe(
      'https://ml.example.com/v1/learn',
    );

    // 2. 強制本機去識別化驗證（絕不含個人 ID、HKID、電話、電郵、卡號、戶口號）
    const v0 = await loadVault();
    const food = v0.accounts.find((a) => a.name === '餐飲')!;
    const card = v0.accounts.find((a) => a.kind === 'liability')!;
    const accounts: AccountDto[] = v0.accounts;

    let mem = createEmptyLearningMemory();
    mem = recordLearningFeedbackInMemory(
      mem,
      {
        rawMerchantName: 'TAMJAI 012-875-1-012345-6 +852 9123 4567 a@b.com A123456(7)',
        correctedMerchantName: '譚仔三哥 4123 4567 8901 2345',
        txKind: 'expense',
        accountId: card.id,
        expenseAccountId: food.id,
        bankHint: '中銀香港 BOC',
        wasCorrected: true,
        source: 'edit_entry',
      },
      accounts,
    );
    // 純 PII 條目去敏後應被濾除
    mem = recordLearningFeedbackInMemory(
      mem,
      {
        rawMerchantName: '4123 4567 8901 2345',
        txKind: 'expense',
        expenseAccountId: food.id,
        wasCorrected: true,
        source: 'ocr_draft',
      },
      accounts,
    );

    const batch = buildDeidentifiedLearningPayload(mem, accounts);
    const batchJson = JSON.stringify(batch);
    expect(batch.filteredRuleCount).toBe(1);
    expect(batch.rules).toHaveLength(1);
    expect(batch.rules[0]!.normalizedPattern).toContain('tamjai');
    expect(batch.rules[0]!.canonicalMerchantName).toBe('譚仔三哥');
    expect(batch.rules[0]!.expenseCategoryName).toBe('餐飲');
    expect(batch.rules[0]!.preferredAccountSubType).toBe('credit_card');
    expect(batch.rules[0]!.monthBucket).toMatch(/^\d{4}-\d{2}$/);
    expect(batchJson).not.toContain(card.id);
    expect(batchJson).not.toContain(food.id);
    expect(batchJson).not.toContain('012-875-1-012345-6');
    expect(batchJson).not.toContain('9123 4567');
    expect(batchJson).not.toContain('a@b.com');
    expect(batchJson).not.toContain('A123456(7)');
    expect(batchJson).not.toContain('4123 4567 8901 2345');
    expect(batchJson).not.toMatch(/\[(?:ACCT|CARD|HKID|PHONE|EMAIL|NAME)\]/);

    // 離線匯出 JSON 亦遵守去敏契約
    const offlineExport = exportDeidentifiedLearningJson(mem, accounts, { download: false });
    expect(offlineExport.filename).toMatch(/^ledgerflow-deidentified-learning-\d{4}-\d{2}-\d{2}\.json$/);
    expect(offlineExport.json).not.toContain(card.id);

    // 3. 預設未啟用回傳 disabled
    expect((await syncDeidentifiedLearning(mem, accounts)).status).toBe('disabled');

    // 4. 啟用但離線 -> 回傳 offline 且核心記帳與學習 100% 正常運作
    saveLearningSyncConfig({ enabled: true, endpointUrl: 'https://sync.example.com/ingest' });
    mockNavigator.onLine = false;
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('Offline'))));

    const offlineSyncRes = await syncDeidentifiedLearning(mem, accounts);
    expect(offlineSyncRes.status).toBe('offline');
    expect(offlineSyncRes.uploadedCount).toBe(0);

    // 核心記帳與學習記憶在斷網下毫無阻礙
    const { entry: offlineEntry } = await api.createManualTransaction({
      txKind: 'expense',
      merchantName: '離線茶餐廳',
      amountCents: 5_200,
      accountId: card.id,
      expenseAccountId: food.id,
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: false,
      isRecurring: false,
    });
    expect(offlineEntry.amountCents).toBe(5_200);
    const offlineMem = await api.recordLearningFeedback({
      rawMerchantName: '離線茶餐廳',
      txKind: 'expense',
      accountId: card.id,
      expenseAccountId: food.id,
      wasCorrected: false,
      source: 'quick_entry',
    });
    expect(offlineMem.merchantRules.some((r) => r.normalizedPattern === '離線茶餐廳')).toBe(true);

    // 5. 恢復連線但伺服器 500 -> 回傳 error 不拋錯
    mockNavigator.onLine = true;
    vi.stubGlobal('fetch', vi.fn(async () => new Response('Server error', { status: 500 })));
    const errRes = await syncDeidentifiedLearning(mem, accounts);
    expect(errRes.status).toBe('error');

    // 6. 伺服器 200 -> 上傳成功並驗證送出內容零 PII
    let sentBody = '';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string | URL, init?: RequestInit) => {
        sentBody = String(init?.body ?? '');
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    const okRes = await syncDeidentifiedLearning(mem, accounts);
    expect(okRes.status).toBe('synced');
    expect(okRes.uploadedCount).toBe(2); // 1 rule + 1 bankHint
    expect(sentBody).not.toContain('012-875-1-012345-6');
    expect(sentBody).not.toContain(card.id);
    expect(getLearningSyncConfig().lastSyncedAt).toBeTruthy();
  });
});
