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
  LedgerResponseDto,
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

import {
  getActiveApiBaseUrl,
  getDeviceBearerToken,
  notifyNativeAuthInvalidated,
} from './native-auth';

export type RefreshScope = 'all' | 'transactions' | 'accounts' | 'settings' | 'sinking_funds';

const REQUEST_TIMEOUT_MS = 30_000;
const receiptBlobUrlCache = new Map<string, string>();

function buildAuthHeaders(extra?: HeadersInit): Headers {
  const headers = new Headers(extra);
  const bearer = getDeviceBearerToken();
  if (bearer && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${bearer}`);
  }
  return headers;
}

async function fetchWithTimeout(
  url: string,
  init?: RequestInit,
  timeoutMs = REQUEST_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...init,
      signal: init?.signal ?? controller.signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new ApiClientError('連線逾時，請檢查網路狀態或稍後再試', 408);
    }
    throw err;
  } finally {
    window.clearTimeout(timer);
  }
}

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
  tag?: string;
  dateFrom?: string;
  dateTo?: string;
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

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const apiBase = getActiveApiBaseUrl();
  const headers = buildAuthHeaders({
    'Content-Type': 'application/json',
    ...(init?.headers ?? {}),
  });
  const bearer = getDeviceBearerToken();

  const res = await fetchWithTimeout(`${apiBase}${path}`, {
    ...init,
    credentials: bearer ? 'omit' : 'same-origin',
    redirect: 'manual',
    headers,
  });

  // 若 Cloudflare Access 登入過期回傳 302 重導向，於瀏覽器模式重新整理跳轉登入
  if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) {
    if (bearer) {
      notifyNativeAuthInvalidated();
      throw new ApiClientError('裝置存取權杖驗證失敗，請重新配對裝置', 401);
    }
    window.location.reload();
    throw new Error('登入工作階段已過期，正在跳轉至 Cloudflare Access 登入頁...');
  }

  const contentType = res.headers.get('content-type') ?? '';
  const isJson = contentType.includes('application/json') || contentType.includes('+json');

  if (!isJson && res.status !== 204) {
    throw new ApiClientError(
      res.ok
        ? 'API 回應格式異常（非 JSON），請稍後重新整理頁面。'
        : `請求失敗 (HTTP ${res.status})`,
      res.status,
    );
  }

  const rawData = res.status === 204 ? {} : await res.json().catch(() => null);
  if (rawData === null) {
    throw new ApiClientError(
      res.ok ? 'API 回應 JSON 解析失敗，請重新整理頁面。' : `請求失敗 (HTTP ${res.status})`,
      res.status,
    );
  }
  const data = typeof rawData === 'object' ? (rawData as Record<string, unknown>) : {};
  if (!res.ok) {
    if (res.status === 401 && bearer) {
      notifyNativeAuthInvalidated();
    }
    const msg =
      typeof data.error === 'string' ? data.error : `請求失敗 (HTTP ${res.status})`;
    throw new ApiClientError(msg, res.status, data);
  }
  return data as T;
}

export const api = {
  getDashboardSummary(): Promise<DashboardSummaryDto> {
    return request<DashboardSummaryDto>('/api/dashboard/summary');
  },

  getDashboardAnalytics(cycleOffset: number = 0): Promise<AnalyticsResponseDto> {
    const sp = new URLSearchParams();
    if (cycleOffset !== 0) {
      sp.set('cycleOffset', String(Math.trunc(cycleOffset)));
    }
    const qs = sp.toString();
    return request<AnalyticsResponseDto>(`/api/dashboard/analytics${qs ? `?${qs}` : ''}`);
  },

  fetchLedger(params?: FetchLedgerParams): Promise<LedgerResponseDto> {
    const sp = new URLSearchParams();
    if (params?.q && params.q.trim() !== '') sp.set('q', params.q.trim());
    if (params?.status) sp.set('status', params.status);
    if (params?.txKind) sp.set('txKind', params.txKind);
    if (params?.accountId) sp.set('accountId', params.accountId);
    if (params?.categoryId) sp.set('categoryId', params.categoryId);
    if (params?.excludeFromBudget !== undefined) {
      sp.set('excludeFromBudget', String(params.excludeFromBudget));
    }
    if (params?.isSplit !== undefined) {
      sp.set('isSplit', String(params.isSplit));
    }
    if (params?.minAmountCents !== undefined) {
      sp.set('minAmountCents', String(params.minAmountCents));
    }
    if (params?.maxAmountCents !== undefined) {
      sp.set('maxAmountCents', String(params.maxAmountCents));
    }
    if (params?.hasReceipt !== undefined) {
      sp.set('hasReceipt', String(params.hasReceipt));
    }
    if (params?.tag && params.tag.trim() !== '') {
      sp.set('tag', params.tag.trim());
    }
    if (params?.dateFrom) sp.set('dateFrom', params.dateFrom);
    if (params?.dateTo) sp.set('dateTo', params.dateTo);
    if (params?.limit !== undefined) sp.set('limit', String(params.limit));
    if (params?.offset !== undefined) sp.set('offset', String(params.offset));

    const qs = sp.toString();
    return request<LedgerResponseDto>(`/api/ledger${qs ? `?${qs}` : ''}`);
  },

  getLedger(status?: TransactionStatus): Promise<LedgerResponseDto> {
    return this.fetchLedger(status ? { status } : undefined);
  },

  getSettings(): Promise<SettingsResponseDto> {
    return request<SettingsResponseDto>('/api/settings');
  },

  updateSettings(payload: UpdateSettingsInput): Promise<SettingsResponseDto> {
    return request<SettingsResponseDto>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  createManualTransaction(
    payload: ManualTransactionInput,
  ): Promise<{ entry: JournalEntryDto; dailyAllowanceCents: number }> {
    return request('/api/transactions/manual', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateTransaction(
    id: string,
    payload: UpdateTransactionInput,
  ): Promise<{ entry: JournalEntryDto }> {
    return request(`/api/transactions/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },

  deleteTransaction(id: string): Promise<{ deleted: boolean; id: string }> {
    return request(`/api/transactions/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  batchTransactions(
    payload: BatchTransactionsInput,
  ): Promise<{
    deletedCount?: number;
    updatedCount?: number;
    entryIds?: string[];
    entries?: JournalEntryDto[];
  }> {
    return request('/api/transactions/batch', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  confirmTransaction(
    id: string,
    payload: ConfirmTransactionInput,
  ): Promise<{ entry: JournalEntryDto; createdRuleKeyword: string | null }> {
    return request(`/api/transactions/${encodeURIComponent(id)}/confirm`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },

  createAccount(payload: CreateAccountInput): Promise<{ account: AccountDto }> {
    return request('/api/accounts', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateAccount(id: string, payload: UpdateAccountInput): Promise<{ account: AccountDto }> {
    return request(`/api/accounts/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },

  reorderAccounts(accountIds: string[]): Promise<{ ok: boolean }> {
    return request<{ ok: boolean }>('/api/accounts/reorder', {
      method: 'PUT',
      body: JSON.stringify({ accountIds }),
    });
  },

  deleteCategoryAccount(
    id: string,
    opts?: { mode?: 'disable' | 'reassign'; reassignToAccountId?: string },
  ): Promise<DeleteCategoryResult> {
    const sp = new URLSearchParams();
    if (opts?.mode) sp.set('mode', opts.mode);
    if (opts?.reassignToAccountId) sp.set('reassignToAccountId', opts.reassignToAccountId);
    const qs = sp.toString();
    return request<DeleteCategoryResult>(
      `/api/accounts/${encodeURIComponent(id)}${qs ? `?${qs}` : ''}`,
      { method: 'DELETE' },
    );
  },

  reconcileAccount(
    accountId: string,
    payload: ReconcileAccountInput,
  ): Promise<{
    accountId: string;
    previousBalanceCents: number;
    actualBalanceCents: number;
    diffCents: number;
    entry: JournalEntryDto | null;
  }> {
    return request(`/api/accounts/${encodeURIComponent(accountId)}/reconcile`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  // --- v1.4: 常用快捷範本 ---
  getTemplates(): Promise<{ templates: QuickTemplateDto[] }> {
    return request<{ templates: QuickTemplateDto[] }>('/api/templates');
  },

  createTemplate(
    payload: CreateQuickTemplateInput,
  ): Promise<{ template: QuickTemplateDto | null; templates: QuickTemplateDto[] }> {
    return request('/api/templates', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateTemplate(
    id: string,
    payload: UpdateQuickTemplateInput,
  ): Promise<{ template: QuickTemplateDto | null; templates: QuickTemplateDto[] }> {
    return request(`/api/templates/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },

  deleteTemplate(
    id: string,
  ): Promise<{ deleted: boolean; id: string; templates: QuickTemplateDto[] }> {
    return request(`/api/templates/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  // --- v1.4: 即時外幣匯率 ---
  getFxRates(): Promise<FxRatesResponseDto> {
    return request<FxRatesResponseDto>('/api/fx/rates');
  },

  // --- v1.4: 收據圖片上傳與讀取 (Neon Object Storage) ---
  getReceiptUrl(receiptKey: string): string {
    const clean = receiptKey.replace(/^\/+/, '');
    return `${getActiveApiBaseUrl()}/api/receipts/${clean}`;
  },

  /**
   * 取得收據圖片可用 URL：網頁同源直接回傳 API URL，原生 App (Bearer Token) 則以認證 fetch 換取 Blob URL 並快取。
   */
  async resolveReceiptImageSrc(receiptKey: string): Promise<string> {
    const bearer = getDeviceBearerToken();
    const url = this.getReceiptUrl(receiptKey);
    if (!bearer) return url;

    const cached = receiptBlobUrlCache.get(receiptKey);
    if (cached) return cached;

    const res = await fetchWithTimeout(url, {
      credentials: 'omit',
      headers: buildAuthHeaders(),
    });
    if (!res.ok) {
      throw new ApiClientError(`無法讀取收據圖片 (HTTP ${res.status})`, res.status);
    }
    const blob = await res.blob();
    const objUrl = URL.createObjectURL(blob);
    receiptBlobUrlCache.set(receiptKey, objUrl);
    return objUrl;
  },

  async uploadReceipt(file: File): Promise<{ receiptKey: string; contentType: string; size: number }> {
    const form = new FormData();
    form.append('file', file);
    const bearer = getDeviceBearerToken();
    const res = await fetchWithTimeout(
      `${getActiveApiBaseUrl()}/api/receipts`,
      {
        method: 'POST',
        credentials: bearer ? 'omit' : 'same-origin',
        redirect: 'manual',
        headers: buildAuthHeaders(),
        body: form,
      },
      45_000,
    );
    if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) {
      if (bearer) {
        notifyNativeAuthInvalidated();
        throw new ApiClientError('裝置權杖驗證失敗，請重新配對', 401);
      }
      window.location.reload();
      throw new Error('登入工作階段已過期，正在跳轉至登入頁...');
    }
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      throw new ApiClientError(
        typeof data.error === 'string' ? data.error : `上傳失敗 (HTTP ${res.status})`,
        res.status,
        data,
      );
    }
    return data as { receiptKey: string; contentType: string; size: number };
  },

  deleteReceipt(receiptKey: string): Promise<{ deleted: boolean; receiptKey: string }> {
    const clean = receiptKey.replace(/^\/+/, '');
    const cached = receiptBlobUrlCache.get(receiptKey);
    if (cached) {
      URL.revokeObjectURL(cached);
      receiptBlobUrlCache.delete(receiptKey);
    }
    return request(`/api/receipts/${clean}`, { method: 'DELETE' });
  },

  // --- v1.4: 資料匯出 (CSV / JSON) 與 CSV 批次匯入 ---
  async downloadExport(
    format: 'csv' | 'json',
    scope: 'all' | 'cycle' = 'all',
    cycleOffset: number = 0,
  ): Promise<string> {
    const sp = new URLSearchParams({ format, scope });
    if (scope === 'cycle' && cycleOffset !== 0) {
      sp.set('cycleOffset', String(cycleOffset));
    }
    const bearer = getDeviceBearerToken();
    const res = await fetchWithTimeout(
      `${getActiveApiBaseUrl()}/api/data/export?${sp.toString()}`,
      {
        credentials: bearer ? 'omit' : 'same-origin',
        redirect: 'manual',
        headers: buildAuthHeaders(),
      },
      45_000,
    );
    if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) {
      if (bearer) {
        notifyNativeAuthInvalidated();
        throw new ApiClientError('裝置權杖驗證失敗，請重新配對', 401);
      }
      window.location.reload();
      throw new Error('登入工作階段已過期，正在跳轉...');
    }
    if (!res.ok) {
      const errData = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      throw new ApiClientError(
        typeof errData.error === 'string' ? errData.error : `匯出失敗 (HTTP ${res.status})`,
        res.status,
        errData,
      );
    }
    const disp = res.headers.get('content-disposition') ?? '';
    const match = /filename="([^"]+)"/.exec(disp);
    const filename = match?.[1] ?? `ledgerflow-export.${format}`;
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    return filename;
  },

  previewCsvImport(payload: CsvImportPreviewInput): Promise<CsvImportPreviewResponseDto> {
    return request<CsvImportPreviewResponseDto>('/api/data/import-csv/preview', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  commitCsvImport(
    payload: CsvImportCommitInput,
  ): Promise<{ importedCount: number; entries: JournalEntryDto[] }> {
    return request('/api/data/import-csv/commit', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  // --- v1.5 R1: AI Receipt OCR ---
  parseReceiptOcr(receiptKey: string): Promise<ReceiptOcrDraftDto> {
    return request<ReceiptOcrDraftDto>('/api/ai/receipt-ocr', {
      method: 'POST',
      body: JSON.stringify({ receiptKey }),
    });
  },

  // --- v1.5 R2: Cantonese & Natural-Language AI Assistant & Atomic Batch ---
  askAiAssistant(payload: AiAssistantRequestInput): Promise<AiAssistantResponseDto> {
    return request<AiAssistantResponseDto>('/api/ai/assistant', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  createManualBatch(
    payload: ManualBatchTransactionsInput,
  ): Promise<{
    entries: JournalEntryDto[];
    dailyAllowanceCents: number;
    dailyAllowanceDisplay: string;
  }> {
    return request('/api/transactions/manual-batch', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  // --- v1.5 R3: Sinking Funds ---
  getSinkingFunds(): Promise<{ funds: SinkingFundDto[]; totalLockedCents: number }> {
    return request<{ funds: SinkingFundDto[]; totalLockedCents: number }>('/api/sinking-funds');
  },

  createSinkingFund(
    payload: CreateSinkingFundInput,
  ): Promise<{ fund: SinkingFundDto; totalLockedCents: number }> {
    return request('/api/sinking-funds', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateSinkingFund(
    id: string,
    payload: UpdateSinkingFundInput,
  ): Promise<{ fund: SinkingFundDto; totalLockedCents: number }> {
    return request(`/api/sinking-funds/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },

  recordSinkingFundEvent(
    id: string,
    payload: SinkingFundTransactionInput,
  ): Promise<{ fund: SinkingFundDto; event: SinkingFundEventDto; totalLockedCents: number }> {
    return request(`/api/sinking-funds/${encodeURIComponent(id)}/events`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  deleteSinkingFund(
    id: string,
  ): Promise<{ deleted: true; id: string; totalLockedCents: number }> {
    return request(`/api/sinking-funds/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  // --- v1.5 R4-A: Annual Financial Summary ---
  getAnnualSummary(endOffset: number = 0): Promise<AnnualSummaryResponseDto> {
    const sp = new URLSearchParams();
    if (endOffset !== 0) {
      sp.set('endOffset', String(Math.trunc(endOffset)));
    }
    const qs = sp.toString();
    return request<AnnualSummaryResponseDto>(`/api/dashboard/annual${qs ? `?${qs}` : ''}`);
  },

  // --- v1.5 R4-B: Atomic JSON Backup Restore ---
  previewJsonRestore(payload: unknown): Promise<BackupRestorePreviewDto> {
    return request<BackupRestorePreviewDto>('/api/data/restore/preview', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  commitJsonRestore(payload: unknown): Promise<BackupRestoreCommitResultDto> {
    return request<BackupRestoreCommitResultDto>('/api/data/restore/commit', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  // --- v1.5 R5: Orphan Receipt Cleanup ---
  cleanupOrphanReceipts(
    options?: OrphanCleanupRequestInput,
  ): Promise<OrphanReceiptCleanupResultDto> {
    return request<OrphanReceiptCleanupResultDto>('/api/data/receipts/cleanup', {
      method: 'POST',
      body: JSON.stringify(options ?? {}),
    });
  },

  // --- v1.6: Recurring Materialization, AA Receivables & Tag Analytics ---
  materializeRecurringEntries(): Promise<{
    generatedCount: number;
    entries: JournalEntryDto[];
    cycleKey: string;
  }> {
    return request('/api/transactions/recurring/materialize', {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  getAaReceivables(
    status?: 'open' | 'settled' | 'all',
  ): Promise<{
    receivables: AaReceivableDto[];
    totalPendingCents: number;
    openCount: number;
  }> {
    const sp = new URLSearchParams();
    if (status) {
      sp.set('status', status);
    }
    const qs = sp.toString();
    return request(`/api/aa-receivables${qs ? `?${qs}` : ''}`);
  },

  createAaReceivable(
    payload: CreateAaReceivableInput,
  ): Promise<{ receivable: AaReceivableDto }> {
    return request('/api/aa-receivables', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateAaReceivable(
    id: string,
    payload: UpdateAaReceivableInput,
  ): Promise<{ receivable: AaReceivableDto }> {
    return request(`/api/aa-receivables/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },

  settleAaReceivable(
    id: string,
    payload: SettleAaReceivableInput,
  ): Promise<{ receivable: AaReceivableDto; entry: JournalEntryDto }> {
    return request(`/api/aa-receivables/${encodeURIComponent(id)}/settle`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  deleteAaReceivable(id: string): Promise<{ deleted: boolean; id: string }> {
    return request(`/api/aa-receivables/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  getTagAnalytics(cycleOffset?: number): Promise<{ tags: TagBreakdownDto[] }> {
    const sp = new URLSearchParams();
    if (cycleOffset !== undefined) {
      sp.set('cycleOffset', String(Math.trunc(cycleOffset)));
    }
    const qs = sp.toString();
    return request(`/api/dashboard/tags${qs ? `?${qs}` : ''}`);
  },

  // --- v2.0: 原生行動裝置配對管理 ---
  listDevices(): Promise<{ devices: DeviceTokenDto[] }> {
    return request('/api/devices');
  },

  pairDevice(payload: PairDeviceInput): Promise<PairDeviceResponseDto> {
    return request('/api/devices/pair', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  revokeDevice(id: string): Promise<{ revoked: boolean; device: DeviceTokenDto }> {
    return request(`/api/devices/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  // --- v2.0: 真實 VAPID Web Push 推播訂閱 ---
  getPushStatus(): Promise<PushStatusDto> {
    return request('/api/push/status');
  },

  subscribePush(
    payload: PushSubscribeInput,
  ): Promise<{ subscribed: boolean; id: string; subscriptionCount: number }> {
    return request('/api/push/subscribe', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  unsubscribePush(
    payload: PushUnsubscribeInput,
  ): Promise<{ unsubscribed: boolean; subscriptionCount: number }> {
    return request('/api/push/subscribe', {
      method: 'DELETE',
      body: JSON.stringify(payload),
    });
  },

  sendTestPush(): Promise<PushTestResultDto> {
    return request('/api/push/test', {
      method: 'POST',
    });
  },
};
