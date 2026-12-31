import type {
  AaReceivableDto,
  AccountDto,
  AiAssistantRequestInput,
  AiAssistantResponseDto,
  AnalyticsResponseDto,
  AnnualSummaryResponseDto,
  BackupRestoreCommitResultDto,
  BackupRestorePreviewDto,
  BatchTransactionsInput,
  ConfirmTransactionInput,
  CreateAaReceivableInput,
  CreateAccountInput,
  CreateQuickTemplateInput,
  CreateSinkingFundInput,
  CsvImportCommitInput,
  CsvImportPreviewInput,
  CsvImportPreviewResponseDto,
  DashboardSummaryDto,
  DeviceTokenDto,
  FxRatesResponseDto,
  JournalEntryDto,
  LearningFeedbackInput,
  LedgerResponseDto,
  LocalLearningMemoryDto,
  ManualBatchTransactionsInput,
  ManualTransactionInput,
  OrphanCleanupRequestInput,
  OrphanReceiptCleanupResultDto,
  PairDeviceInput,
  PairDeviceResponseDto,
  PushStatusDto,
  PushSubscribeInput,
  PushTestResultDto,
  PushUnsubscribeInput,
  QuickTemplateDto,
  ReceiptOcrDraftDto,
  ReconcileAccountInput,
  SettleAaReceivableInput,
  SettingsResponseDto,
  SinkingFundDto,
  SinkingFundEventDto,
  SinkingFundTransactionInput,
  TagBreakdownDto,
  TransactionKind,
  TransactionStatus,
  UpdateAaReceivableInput,
  UpdateAccountInput,
  UpdateQuickTemplateInput,
  UpdateSettingsInput,
  UpdateSinkingFundInput,
  UpdateTransactionInput,
} from '@ledgerflow/shared';
import type { OcrRoutingMode } from './ocr-template-learning';
import {
  localApplyFpsPassThroughUpgrades,
  type FpsPassThroughUpgradeInput,
} from './fps-passthrough';
import {
  localApplyPuzzleResolutions,
  type ApplyPuzzleResolutionItem,
} from './uncategorized-puzzle';
import {
  deleteReceiptFromGoogleDrive,
  downloadReceiptFromGoogleDrive,
  syncWithGoogleDrive,
} from './google-drive';
import {
  computeLocalAnalytics,
  computeLocalAnnualSummary,
  computeLocalDashboardSummary,
  fetchLocalLedger,
  getLocalTagAnalytics,
} from './local-engine/vault-analytics';
import {
  LocalEngineError,
  localBatchTransactions,
  localConfirmTransaction,
  localCreateAaReceivable,
  localCreateAccount,
  localCreateManualBatch,
  localCreateManualTransaction,
  localCreateSinkingFund,
  localCreateTemplate,
  localDeleteAaReceivable,
  localDeleteCategoryAccount,
  localDeleteLearningRule,
  localDeletePaymentAccount,
  localDeleteSinkingFund,
  localDeleteTemplate,
  localDeleteTransaction,
  localGetAaReceivables,
  localGetPaymentAccountUsage,
  type DeletePaymentAccountMode,
  type DeletePaymentAccountResult,
  localGetLearningMemory,
  localGetSettings,
  localGetSinkingFunds,
  localGetTemplates,
  localLockCurrentBalancesAsAnchor,
  localMaterializeRecurringEntries,
  localReconcileAccount,
  localRecordLearningFeedback,
  localRecordSinkingFundEvent,
  localReorderAccounts,
  localResetLearningMemory,
  localSettleAaReceivable,
  localToggleLearningRule,
  localUpdateAaReceivable,
  localUpdateAccount,
  localUpdateSettings,
  localUpdateSinkingFund,
  localUpdateTemplate,
  localUpdateTransaction,
} from './local-engine/vault-core';
import {
  buildLocalExportFile,
  getLocalFxRates,
  localCleanupOrphanReceipts,
  localCommitCsvImport,
  localCommitJsonRestore,
  localPreviewCsvImport,
  localPreviewJsonRestore,
} from './local-engine/vault-data';
import {
  deleteLocalReceipt,
  getLocalReceipt,
  nextUuid,
  onActiveLedgerChanged,
  putLocalReceipt,
} from './local-engine/vault-store';

export type RefreshScope = 'all' | 'transactions' | 'accounts' | 'settings' | 'sinking_funds';

const receiptBlobUrlCache = new Map<string, string>();

/** ARCH-06: 切換帳本或還原備份時釋放所有暫存收據 ObjectURL，避免記憶體洩漏 */
export function clearReceiptUrlCache(): void {
  for (const url of receiptBlobUrlCache.values()) {
    try {
      URL.revokeObjectURL(url);
    } catch {
      // ignore
    }
  }
  receiptBlobUrlCache.clear();
}

onActiveLedgerChanged(() => {
  clearReceiptUrlCache();
});

export class ApiClientError extends Error {
  status: number;
  data: Record<string, unknown>;

  constructor(message: string, status: number, data: Record<string, unknown> = {}) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.data = data;
  }
}

export interface FetchLedgerParams {
  q?: string;
  status?: TransactionStatus;
  txKind?: TransactionKind;
  accountId?: string;
  categoryId?: string;
  excludeFromBudget?: boolean;
  isSplit?: boolean;
  minAmountCents?: number;
  maxAmountCents?: number;
  hasReceipt?: boolean;
  foreignOnly?: boolean;
  tag?: string;
  dateFrom?: string;
  dateTo?: string;
  maskAmountSearch?: boolean;
  limit?: number;
  offset?: number;
}

export interface DeleteCategoryResult {
  deleted: boolean;
  mode: 'hard_delete' | 'disabled' | 'reassigned';
  usageCount: number;
  reassignToAccountId?: string;
}

export interface CategoryDeleteConflictData {
  error: string;
  usageCount: number;
  requiresResolution: true;
}

export function isCategoryDeleteConflict(
  err: unknown,
): err is ApiClientError & { data: CategoryDeleteConflictData } {
  return (
    err instanceof ApiClientError &&
    err.status === 409 &&
    err.data.requiresResolution === true &&
    typeof err.data.usageCount === 'number'
  );
}

async function runLocal<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ApiClientError) throw err;
    if (err instanceof LocalEngineError) {
      throw new ApiClientError(err.message, err.status, {
        error: err.message,
        ...err.data,
      });
    }
    throw new ApiClientError(
      err instanceof Error ? err.message : '操作失敗，請稍後再試',
      400,
    );
  }
}

/**
 * LedgerFlow v3.0 Local-First API Facade：
 * 100% 零後端運作（無需 Neon / Cloudflare 資料庫），所有資料即時寫入本機 IndexedDB，
 * 登入 Google 後自動同步至用戶個人 Google Drive 隱藏應用程式空間 (appDataFolder)。
 */
export const api = {
  getDashboardSummary(): Promise<DashboardSummaryDto> {
    return runLocal(() => computeLocalDashboardSummary());
  },

  getDashboardAnalytics(cycleOffset = 0): Promise<AnalyticsResponseDto> {
    return runLocal(() => computeLocalAnalytics(cycleOffset));
  },

  fetchLedger(params?: FetchLedgerParams): Promise<LedgerResponseDto> {
    return runLocal(() => fetchLocalLedger(params));
  },

  getLedger(status?: TransactionStatus): Promise<LedgerResponseDto> {
    return this.fetchLedger(status ? { status } : undefined);
  },

  getSettings(): Promise<SettingsResponseDto> {
    return runLocal(() => localGetSettings());
  },

  updateSettings(payload: UpdateSettingsInput): Promise<SettingsResponseDto> {
    return runLocal(() => localUpdateSettings(payload));
  },

  createManualTransaction(
    payload: ManualTransactionInput,
    options?: { warrantyMonths?: number | null; preserveCurrentBalance?: boolean },
  ): Promise<{ entry: JournalEntryDto; dailyAllowanceCents: number }> {
    return runLocal(() => localCreateManualTransaction(payload, options));
  },

  updateTransaction(
    id: string,
    payload: UpdateTransactionInput,
    options?: { warrantyMonths?: number | null },
  ): Promise<{ entry: JournalEntryDto }> {
    return runLocal(() => localUpdateTransaction(id, payload, options));
  },

  deleteTransaction(id: string): Promise<{ deleted: boolean; id: string }> {
    return runLocal(() => localDeleteTransaction(id));
  },

  batchTransactions(payload: BatchTransactionsInput): Promise<{
    deletedCount?: number;
    updatedCount?: number;
    entryIds?: string[];
    entries?: JournalEntryDto[];
  }> {
    return runLocal(() => localBatchTransactions(payload));
  },

  confirmTransaction(
    id: string,
    payload: ConfirmTransactionInput,
  ): Promise<{ entry: JournalEntryDto; createdRuleKeyword: string | null }> {
    return runLocal(() => localConfirmTransaction(id, payload));
  },

  createAccount(payload: CreateAccountInput): Promise<{ account: AccountDto }> {
    return runLocal(() => localCreateAccount(payload));
  },

  updateAccount(id: string, payload: UpdateAccountInput): Promise<{ account: AccountDto }> {
    return runLocal(() => localUpdateAccount(id, payload));
  },

  reorderAccounts(accountIds: string[]): Promise<{ ok: boolean }> {
    return runLocal(() => localReorderAccounts(accountIds));
  },

  deleteCategoryAccount(
    id: string,
    opts?: { mode?: 'disable' | 'reassign'; reassignToAccountId?: string },
  ): Promise<DeleteCategoryResult> {
    return runLocal(() => localDeleteCategoryAccount(id, opts));
  },

  getAccountUsage(id: string): Promise<{
    usageCount: number;
    activeEntryCount: number;
    trashEntryCount: number;
  }> {
    return runLocal(() => localGetPaymentAccountUsage(id));
  },

  deleteAccount(
    id: string,
    opts?: { mode?: DeletePaymentAccountMode; reassignToAccountId?: string },
  ): Promise<DeletePaymentAccountResult> {
    return runLocal(() => localDeletePaymentAccount(id, opts));
  },

  reconcileAccount(
    id: string,
    payload: ReconcileAccountInput,
  ): Promise<{
    reconciled: boolean;
    diffCents: number;
    account: AccountDto;
    entry: JournalEntryDto | null;
  }> {
    return runLocal(() => localReconcileAccount(id, payload));
  },

  lockCurrentBalancesAsAnchor(accountIds?: string[]): Promise<{ lockedCount: number }> {
    return runLocal(() => localLockCurrentBalancesAsAnchor(accountIds));
  },

  getTemplates(): Promise<{ templates: QuickTemplateDto[] }> {
    return runLocal(() => localGetTemplates());
  },

  createTemplate(
    payload: CreateQuickTemplateInput,
  ): Promise<{ template: QuickTemplateDto; templates: QuickTemplateDto[] }> {
    return runLocal(() => localCreateTemplate(payload));
  },

  updateTemplate(
    id: string,
    payload: UpdateQuickTemplateInput,
  ): Promise<{ template: QuickTemplateDto; templates: QuickTemplateDto[] }> {
    return runLocal(() => localUpdateTemplate(id, payload));
  },

  deleteTemplate(
    id: string,
  ): Promise<{ deleted: boolean; id: string; templates: QuickTemplateDto[] }> {
    return runLocal(() => localDeleteTemplate(id));
  },

  getFxRates(): Promise<FxRatesResponseDto> {
    return runLocal(() => getLocalFxRates());
  },

  getReceiptUrl(receiptKey: string): string {
    return receiptBlobUrlCache.get(receiptKey) ?? '';
  },

  async resolveReceiptImageSrc(receiptKey: string): Promise<string> {
    const cached = receiptBlobUrlCache.get(receiptKey);
    if (cached) return cached;

    let rec = await getLocalReceipt(receiptKey);
    if (!rec) {
      const downloaded = await downloadReceiptFromGoogleDrive(receiptKey);
      if (downloaded) {
        rec = await getLocalReceipt(receiptKey);
      }
    }
    if (!rec) {
      throw new ApiClientError('找不到本機或雲端收據圖片', 404);
    }
    const objUrl = URL.createObjectURL(rec.blob);
    receiptBlobUrlCache.set(receiptKey, objUrl);
    return objUrl;
  },

  async uploadReceipt(file: File): Promise<{ receiptKey: string; contentType: string; size: number }> {
    return runLocal(async () => {
      const ext = file.type === 'image/png' ? 'png' : file.type === 'image/webp' ? 'webp' : 'jpg';
      const receiptKey = `receipts/${Date.now()}-${nextUuid().slice(0, 8)}.${ext}`;
      const contentType = file.type || 'image/jpeg';
      await putLocalReceipt({
        receiptKey,
        blob: file,
        contentType,
        size: file.size,
        createdAt: new Date().toISOString(),
        driveFileId: null,
      });
      const objUrl = URL.createObjectURL(file);
      receiptBlobUrlCache.set(receiptKey, objUrl);
      // 登入 Google 時於背景同步至 Google Drive appDataFolder
      void syncWithGoogleDrive({ interactive: false });
      return { receiptKey, contentType, size: file.size };
    });
  },

  async deleteReceipt(receiptKey: string): Promise<{ deleted: boolean; receiptKey: string }> {
    const cached = receiptBlobUrlCache.get(receiptKey);
    if (cached) {
      URL.revokeObjectURL(cached);
      receiptBlobUrlCache.delete(receiptKey);
    }
    const deleted = await deleteLocalReceipt(receiptKey);
    // SYNC-04: 同步刪除 Google Drive 雲端收據，避免重開機被重新拉回或成為永久孤立檔
    void deleteReceiptFromGoogleDrive(receiptKey).catch(() => false);
    return { deleted, receiptKey };
  },

  async downloadExport(
    format: 'csv' | 'json',
    scope: 'all' | 'cycle' = 'all',
    cycleOffset = 0,
    options?: { anonymize?: boolean },
  ): Promise<string> {
    return runLocal(async () => {
      const { filename, blob } = await buildLocalExportFile(format, scope, cycleOffset, options);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      return filename;
    });
  },

  previewCsvImport(payload: CsvImportPreviewInput): Promise<CsvImportPreviewResponseDto> {
    return runLocal(() => localPreviewCsvImport(payload));
  },

  commitCsvImport(
    payload: CsvImportCommitInput,
    options?: { preserveCurrentBalance?: boolean },
  ): Promise<{ importedCount: number; entries: JournalEntryDto[] }> {
    return runLocal(() => localCommitCsvImport(payload, options));
  },

  // --- BYOK AI + v8.0 純本機離線 OCR（無 Key 亦可直接讀單） ---
  parseReceiptOcr(
    receiptKey: string,
    options?: {
      preferLocal?: boolean;
      forceAiRedactedText?: boolean;
      forceHomeGpu?: boolean;
      forceCloudVision?: boolean;
      routingMode?: OcrRoutingMode;
      onProgress?: (msg: string) => void;
    },
  ): Promise<ReceiptOcrDraftDto> {
    return runLocal(async () => {
      const { parseReceiptWithByokAi } = await import('./byok-ai');
      return parseReceiptWithByokAi(receiptKey, options);
    });
  },

  applyFpsPassThroughUpgrades(
    upgrades: FpsPassThroughUpgradeInput[],
  ): Promise<{ upgradedCount: number; entries: JournalEntryDto[] }> {
    return runLocal(() => localApplyFpsPassThroughUpgrades(upgrades));
  },

  applyPuzzleResolutions(
    items: ApplyPuzzleResolutionItem[],
  ): Promise<{ resolvedCount: number; entries: JournalEntryDto[] }> {
    return runLocal(() => localApplyPuzzleResolutions(items));
  },

  askAiAssistant(payload: AiAssistantRequestInput): Promise<AiAssistantResponseDto> {
    return runLocal(async () => {
      const { askByokAiAssistant } = await import('./byok-ai');
      return askByokAiAssistant(payload);
    });
  },

  createManualBatch(payload: ManualBatchTransactionsInput): Promise<{
    entries: JournalEntryDto[];
    dailyAllowanceCents: number;
    dailyAllowanceDisplay: string;
  }> {
    return runLocal(() => localCreateManualBatch(payload));
  },

  getSinkingFunds(): Promise<{ funds: SinkingFundDto[]; totalLockedCents: number }> {
    return runLocal(() => localGetSinkingFunds());
  },

  createSinkingFund(
    payload: CreateSinkingFundInput,
  ): Promise<{ fund: SinkingFundDto; totalLockedCents: number }> {
    return runLocal(() => localCreateSinkingFund(payload));
  },

  updateSinkingFund(
    id: string,
    payload: UpdateSinkingFundInput,
  ): Promise<{ fund: SinkingFundDto; totalLockedCents: number }> {
    return runLocal(() => localUpdateSinkingFund(id, payload));
  },

  recordSinkingFundEvent(
    id: string,
    payload: SinkingFundTransactionInput,
  ): Promise<{ fund: SinkingFundDto; event: SinkingFundEventDto; totalLockedCents: number }> {
    return runLocal(() => localRecordSinkingFundEvent(id, payload));
  },

  deleteSinkingFund(
    id: string,
  ): Promise<{ deleted: true; id: string; totalLockedCents: number }> {
    return runLocal(() => localDeleteSinkingFund(id));
  },

  getAnnualSummary(endOffset = 0): Promise<AnnualSummaryResponseDto> {
    return runLocal(() => computeLocalAnnualSummary(endOffset));
  },

  previewJsonRestore(payload: unknown): Promise<BackupRestorePreviewDto> {
    return runLocal(() => localPreviewJsonRestore(payload));
  },

  commitJsonRestore(payload: unknown): Promise<BackupRestoreCommitResultDto> {
    return runLocal(async () => {
      const res = await localCommitJsonRestore(payload);
      clearReceiptUrlCache();
      return res;
    });
  },

  cleanupOrphanReceipts(
    payload: OrphanCleanupRequestInput = {},
  ): Promise<OrphanReceiptCleanupResultDto> {
    return runLocal(() => localCleanupOrphanReceipts({ dryRun: payload.dryRun }));
  },

  materializeRecurringEntries(): Promise<{
    generatedCount: number;
    entries: JournalEntryDto[];
    cycleKey: string;
  }> {
    return runLocal(() => localMaterializeRecurringEntries());
  },

  getAaReceivables(status?: 'open' | 'settled' | 'all'): Promise<{
    receivables: AaReceivableDto[];
    totalPendingCents: number;
    openCount: number;
  }> {
    return runLocal(() => localGetAaReceivables(status));
  },

  createAaReceivable(
    payload: CreateAaReceivableInput,
  ): Promise<{ receivable: AaReceivableDto }> {
    return runLocal(() => localCreateAaReceivable(payload));
  },

  updateAaReceivable(
    id: string,
    payload: UpdateAaReceivableInput,
  ): Promise<{ receivable: AaReceivableDto }> {
    return runLocal(() => localUpdateAaReceivable(id, payload));
  },

  settleAaReceivable(
    id: string,
    payload: SettleAaReceivableInput,
  ): Promise<{ receivable: AaReceivableDto; entry: JournalEntryDto }> {
    return runLocal(() => localSettleAaReceivable(id, payload));
  },

  deleteAaReceivable(id: string): Promise<{ deleted: boolean; id: string }> {
    return runLocal(() => localDeleteAaReceivable(id));
  },

  getTagAnalytics(cycleOffset?: number): Promise<{ tags: TagBreakdownDto[] }> {
    return runLocal(() => getLocalTagAnalytics(cycleOffset));
  },

  // --- R3: 本機持續學習記憶（純本機、離線可用） ---
  getLearningMemory(): Promise<LocalLearningMemoryDto> {
    return runLocal(() => localGetLearningMemory());
  },

  recordLearningFeedback(payload: LearningFeedbackInput): Promise<LocalLearningMemoryDto> {
    return runLocal(() => localRecordLearningFeedback(payload));
  },

  toggleLearningRule(ruleId: string, isActive?: boolean): Promise<LocalLearningMemoryDto> {
    return runLocal(() => localToggleLearningRule(ruleId, isActive));
  },

  deleteLearningRule(ruleId: string): Promise<LocalLearningMemoryDto> {
    return runLocal(() => localDeleteLearningRule(ruleId));
  },

  resetLearningMemory(): Promise<LocalLearningMemoryDto> {
    return runLocal(() => localResetLearningMemory());
  },

  // --- 向後相容介面（純 Google Drive 模式無需遠端裝置配對或伺服器 Push）---
  async listDevices(): Promise<{ devices: DeviceTokenDto[] }> {
    return { devices: [] };
  },
  async pairDevice(_payload: PairDeviceInput): Promise<PairDeviceResponseDto> {
    throw new ApiClientError('目前為純 Google Drive 零後端模式，無需裝置配對碼', 400);
  },
  async revokeDevice(_id: string): Promise<{ revoked: boolean; device: DeviceTokenDto }> {
    throw new ApiClientError('目前為純 Google Drive 零後端模式', 400);
  },
  async getPushStatus(): Promise<PushStatusDto> {
    return { configured: false, publicKey: null, subscriptionCount: 0 };
  },
  async subscribePush(_payload: PushSubscribeInput): Promise<{
    subscribed: boolean;
    id: string;
    subscriptionCount: number;
  }> {
    return { subscribed: false, id: '', subscriptionCount: 0 };
  },
  async unsubscribePush(_payload: PushUnsubscribeInput): Promise<{
    unsubscribed: boolean;
    subscriptionCount: number;
  }> {
    return { unsubscribed: true, subscriptionCount: 0 };
  },
  async sendTestPush(): Promise<PushTestResultDto> {
    return { sent: 0, failed: 0, removed: 0, message: '純本機／Google Drive 模式使用本機提醒通知' };
  },
};
