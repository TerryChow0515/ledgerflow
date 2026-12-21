import {
  getHkDateParts,
  normalizeMerchantName,
  type AccountDto,
  type DeidentifiedBankHintDto,
  type DeidentifiedLearningBatchDto,
  type DeidentifiedLearningRuleDto,
  type LearningSyncResult,
  type LocalLearningMemoryDto,
} from '@ledgerflow/shared';
import { redactPiiText } from './pii-redact';

export const LEARNING_SYNC_CONFIG_KEY = 'ledgerflow-learning-sync-v1';

export interface LearningSyncConfig {
  enabled: boolean;
  endpointUrl: string;
  lastSyncedAt: string | null;
}

const DEFAULT_SYNC_CONFIG: LearningSyncConfig = {
  enabled: false,
  endpointUrl: '',
  lastSyncedAt: null,
};

const PII_PLACEHOLDER_RE = /\[(?:ACCT|CARD|HKID|PHONE|EMAIL|NAME|PASSPORT|FPS_ID)\]/gi;
const RESIDUAL_PII_RE =
  /(?:\b[A-Z]{1,2}\d{6}(?:\s*\([0-9A]\)|[0-9A])\b|(?:\*{2,}|[xX]{4})[\s-]*(?:\d{4}|\*{4}|[xX]{4})|\b\d{6,}\b)/g;

export function validateLearningSyncEndpointUrl(endpointUrl: string): string {
  const clean = endpointUrl.trim();
  if (!clean) {
    throw new Error('請輸入同步端點網址');
  }
  let parsed: URL;
  try {
    parsed = new URL(clean);
  } catch {
    throw new Error('無效的同步端點網址，請輸入完整 https:// 網址');
  }
  if (parsed.username || parsed.password) {
    throw new Error('同步端點網址不可包含帳號或密碼憑證（userinfo）');
  }
  const isLocalDev =
    parsed.protocol === 'http:' &&
    (parsed.hostname === 'localhost' ||
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === '[::1]' ||
      parsed.hostname === '::1');
  if (parsed.protocol !== 'https:' && !isLocalDev) {
    throw new Error('為保護資料安全，外部學習同步端點必須使用 https://（本機開發除外）');
  }
  return clean;
}

export function getLearningSyncConfig(): LearningSyncConfig {
  if (typeof window === 'undefined' || !window.localStorage) {
    return { ...DEFAULT_SYNC_CONFIG };
  }
  try {
    const raw = window.localStorage.getItem(LEARNING_SYNC_CONFIG_KEY);
    if (!raw) return { ...DEFAULT_SYNC_CONFIG };
    const parsed = JSON.parse(raw) as Partial<LearningSyncConfig>;
    return {
      enabled: Boolean(parsed.enabled),
      endpointUrl: typeof parsed.endpointUrl === 'string' ? parsed.endpointUrl.trim() : '',
      lastSyncedAt: typeof parsed.lastSyncedAt === 'string' ? parsed.lastSyncedAt : null,
    };
  } catch {
    return { ...DEFAULT_SYNC_CONFIG };
  }
}

export function saveLearningSyncConfig(
  patch: Partial<LearningSyncConfig>,
): LearningSyncConfig {
  const current = getLearningSyncConfig();
  const nextEnabled = patch.enabled !== undefined ? Boolean(patch.enabled) : current.enabled;
  const rawUrl =
    patch.endpointUrl !== undefined ? patch.endpointUrl.trim() : current.endpointUrl;
  const endpointUrl =
    rawUrl && (nextEnabled || patch.endpointUrl !== undefined)
      ? validateLearningSyncEndpointUrl(rawUrl)
      : rawUrl;
  const next: LearningSyncConfig = {
    enabled: nextEnabled && Boolean(endpointUrl),
    endpointUrl,
    lastSyncedAt:
      patch.lastSyncedAt !== undefined ? patch.lastSyncedAt : current.lastSyncedAt,
  };
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem(LEARNING_SYNC_CONFIG_KEY, JSON.stringify(next));
    } catch {
      // ignore
    }
  }
  return next;
}

function scrubPiiForUpload(raw: string | null | undefined): {
  clean: string;
  hadPii: boolean;
} {
  if (!raw || typeof raw !== 'string') return { clean: '', hadPii: false };
  const step1 = redactPiiText(raw);
  let hadPii = step1.redactions > 0;
  let text = step1.text;
  if (PII_PLACEHOLDER_RE.test(text)) {
    hadPii = true;
    text = text.replace(PII_PLACEHOLDER_RE, ' ');
  }
  if (RESIDUAL_PII_RE.test(text)) {
    hadPii = true;
    text = text.replace(RESIDUAL_PII_RE, ' ');
  }
  const normalized = text.replace(/\s+/g, ' ').trim();
  return { clean: normalized, hadPii };
}

function toMonthBucket(iso: string | undefined): string {
  if (iso && /^\d{4}-\d{2}/.test(iso)) {
    return iso.slice(0, 7);
  }
  return getHkDateParts().monthKey;
}

/**
 * 強制本機去識別化轉換：
 * - 絕不輸出任何帳戶 ID、帳本 ID、交易 UUID、精確金額或精確時間戳
 * - 所有商戶模式與名稱皆經 redactPiiText + 佔位符／長數字二次剝除
 * - 僅傳送泛化分類名稱與帳戶子類型
 */
export function buildDeidentifiedLearningPayload(
  memory: LocalLearningMemoryDto | null | undefined,
  accounts: AccountDto[],
): DeidentifiedLearningBatchDto {
  const exportedMonth = getHkDateParts().monthKey;
  const accountsById = new Map(accounts.map((a) => [a.id, a]));
  const rules: DeidentifiedLearningRuleDto[] = [];
  const bankHints: DeidentifiedBankHintDto[] = [];
  let filteredRuleCount = 0;

  for (const r of memory?.merchantRules ?? []) {
    if (!r.isActive) continue;
    const patRes = scrubPiiForUpload(r.normalizedPattern || r.displayPattern);
    const cleanPattern = normalizeMerchantName(patRes.clean).slice(0, 120).trim();
    if (cleanPattern.length < 2) {
      filteredRuleCount += 1;
      continue;
    }

    const canonRes = scrubPiiForUpload(r.canonicalMerchantName);
    const cleanCanonical = canonRes.clean.length >= 2 ? canonRes.clean.slice(0, 120) : null;

    const expAcc = r.expenseAccountId ? accountsById.get(r.expenseAccountId) : undefined;
    const rawCategoryName = expAcc?.name ?? r.expenseAccountName ?? null;
    const catRes = scrubPiiForUpload(rawCategoryName);
    const expenseCategoryName = catRes.clean ? catRes.clean.slice(0, 60) : null;

    const prefAcc = r.preferredAccountId ? accountsById.get(r.preferredAccountId) : undefined;
    const counterAcc = r.counterAccountId ? accountsById.get(r.counterAccountId) : undefined;

    rules.push({
      normalizedPattern: cleanPattern,
      canonicalMerchantName: cleanCanonical,
      expenseCategoryName,
      preferredAccountSubType: prefAcc?.subType ?? null,
      preferredTxKind: r.preferredTxKind ?? null,
      counterAccountSubType: counterAcc?.subType ?? null,
      confidenceScore: Math.max(0, Math.min(100, Math.round(r.confidenceScore))),
      confirmCount: Math.max(0, Math.trunc(r.confirmCount)),
      correctionCount: Math.max(0, Math.trunc(r.correctionCount)),
      lastSource: r.lastSource,
      monthBucket: toMonthBucket(r.updatedAt),
    });
  }

  for (const h of memory?.bankHints ?? []) {
    const hintRes = scrubPiiForUpload(h.bankHint);
    if (!hintRes.clean) continue;
    const acc = accountsById.get(h.accountId);
    const fpsTarget = h.preferredFpsTargetAccountId
      ? accountsById.get(h.preferredFpsTargetAccountId)
      : undefined;
    bankHints.push({
      bankHint: hintRes.clean.slice(0, 80),
      accountSubType: acc?.subType ?? null,
      preferredFpsTargetSubType: fpsTarget?.subType ?? null,
      hitCount: Math.max(1, Math.trunc(h.hitCount)),
      monthBucket: toMonthBucket(h.updatedAt),
    });
  }

  return {
    schemaVersion: 1,
    exportedMonth,
    rules,
    bankHints,
    filteredRuleCount,
  };
}

export async function syncDeidentifiedLearning(
  memory: LocalLearningMemoryDto | null | undefined,
  accounts: AccountDto[],
  options?: { configOverride?: LearningSyncConfig; timeoutMs?: number },
): Promise<LearningSyncResult> {
  const cfg = options?.configOverride ?? getLearningSyncConfig();
  if (!cfg.enabled || !cfg.endpointUrl.trim()) {
    return {
      status: 'disabled',
      uploadedCount: 0,
      lastSyncedAt: cfg.lastSyncedAt,
      message: '外部去識別化學習同步尚未啟用',
    };
  }

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return {
      status: 'offline',
      uploadedCount: 0,
      lastSyncedAt: cfg.lastSyncedAt,
      message: '目前處於離線狀態，已跳過外部學習同步（本機記帳不受影響）',
    };
  }

  let safeUrl: string;
  try {
    safeUrl = validateLearningSyncEndpointUrl(cfg.endpointUrl);
  } catch (err) {
    return {
      status: 'error',
      uploadedCount: 0,
      lastSyncedAt: cfg.lastSyncedAt,
      message: err instanceof Error ? err.message : '無效的同步端點網址',
    };
  }

  const batch = buildDeidentifiedLearningPayload(memory, accounts);
  const uploadedCount = batch.rules.length + batch.bankHints.length;
  if (uploadedCount === 0) {
    return {
      status: 'synced',
      uploadedCount: 0,
      lastSyncedAt: cfg.lastSyncedAt,
      message: '目前沒有可同步的去識別化學習特徵',
    };
  }

  const controller = new AbortController();
  const timeoutMs = options?.timeoutMs ?? 15_000;
  const timer =
    typeof window !== 'undefined' && typeof window.setTimeout === 'function'
      ? window.setTimeout(() => controller.abort(), timeoutMs)
      : globalThis.setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(safeUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(batch),
      signal: controller.signal,
    });
    if (!res.ok) {
      return {
        status: 'error',
        uploadedCount: 0,
        lastSyncedAt: cfg.lastSyncedAt,
        message: `外部同步端點回應錯誤 (HTTP ${res.status})`,
      };
    }
    const syncedAt = new Date().toISOString();
    if (!options?.configOverride) {
      saveLearningSyncConfig({ lastSyncedAt: syncedAt });
    }
    return {
      status: 'synced',
      uploadedCount,
      lastSyncedAt: syncedAt,
      message: `已上傳 ${uploadedCount} 項去識別化學習特徵`,
    };
  } catch (err) {
    return {
      status: 'error',
      uploadedCount: 0,
      lastSyncedAt: cfg.lastSyncedAt,
      message: err instanceof Error ? err.message : '外部學習同步連線失敗',
    };
  } finally {
    if (typeof window !== 'undefined' && typeof window.clearTimeout === 'function') {
      window.clearTimeout(timer);
    } else {
      globalThis.clearTimeout(timer);
    }
  }
}

export function exportDeidentifiedLearningJson(
  memory: LocalLearningMemoryDto | null | undefined,
  accounts: AccountDto[],
  options?: { download?: boolean },
): { filename: string; json: string; batch: DeidentifiedLearningBatchDto } {
  const batch = buildDeidentifiedLearningPayload(memory, accounts);
  const json = JSON.stringify(batch, null, 2);
  const filename = `ledgerflow-deidentified-learning-${getHkDateParts().dateKey}.json`;

  if (
    options?.download !== false &&
    typeof document !== 'undefined' &&
    typeof URL !== 'undefined' &&
    typeof URL.createObjectURL === 'function'
  ) {
    try {
      const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      if (typeof window !== 'undefined' && typeof window.setTimeout === 'function') {
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    } catch {
      // ignore DOM download errors in headless environments
    }
  }

  return { filename, json, batch };
}
