import type {
  CommunityOcrRulePackDto,
  GlobalOcrCategoryHintDto,
  GlobalOcrHintsDto,
  OcrTemplateRuleDto,
  OcrTemplateRuleSource,
  ReceiptOcrDraftDto,
} from '@ledgerflow/shared';
import { redactPiiText } from './pii-redact';

export const OCR_TEMPLATE_RULES_STORAGE_KEY = 'ledgerflow-ocr-template-rules-v1';
export const OCR_ROUTING_MODE_STORAGE_KEY = 'ledgerflow-ocr-routing-mode-v1';
export const OCR_STATS_STORAGE_KEY = 'ledgerflow-ocr-stats-v1';
export const OCR_GLOBAL_HINTS_STORAGE_KEY = 'ledgerflow-ocr-global-hints-v1';
export const OCR_ADMIN_MODE_STORAGE_KEY = 'ledgerflow-ocr-admin-mode-v1';

let memoryAdminModeFallback = false;

export function isOcrAdminModeUnlocked(): boolean {
  const storage = getStorage();
  if (!storage) return memoryAdminModeFallback;
  try {
    return storage.getItem(OCR_ADMIN_MODE_STORAGE_KEY) === '1';
  } catch {
    return memoryAdminModeFallback;
  }
}

export function setOcrAdminModeUnlocked(enabled: boolean): void {
  memoryAdminModeFallback = Boolean(enabled);
  const storage = getStorage();
  if (!storage) return;
  try {
    if (enabled) {
      storage.setItem(OCR_ADMIN_MODE_STORAGE_KEY, '1');
    } else {
      storage.removeItem(OCR_ADMIN_MODE_STORAGE_KEY);
    }
  } catch {
    // ignore
  }
}

export function shouldShowOcrAdminQueue(opts: {
  hasHomeGpuUrl: boolean;
  adminModeUnlocked: boolean;
}): boolean {
  return Boolean(opts.hasHomeGpuUrl || opts.adminModeUnlocked);
}

export function mapRoutingModeToSimplePreset(mode: OcrRoutingMode): 'auto' | 'offline' | 'ai' {
  if (mode === 'local_only') return 'offline';
  if (mode === 'ai_text_first' || mode === 'cloud_vision_first') return 'ai';
  return 'auto';
}

export const DEFAULT_COMMUNITY_OCR_PACK_URL =
  'https://raw.githubusercontent.com/TerryChow0515/ledgerflow/main/apps/web/public/community-ocr-rules.json';

export const DEFAULT_COMMUNITY_RULES_HUB_URL =
  'https://ledgerflow-ocr-relay.terry-hk-app.workers.dev';

export const COMMUNITY_GITHUB_REPO = 'TerryChow0515/ledgerflow';

export interface PendingCommunityRuleItem {
  id: string;
  name: string;
  rule: OcrTemplateRuleDto;
  submitCount: number;
  createdAt: string;
  lastSubmittedAt: string;
}

export interface ApprovedCommunityRuleItem {
  id: string;
  name: string;
  rule: OcrTemplateRuleDto;
  approvedAt: string;
}

export type OcrRoutingMode =
  | 'smart_cascade'
  | 'home_gpu_first'
  | 'ai_text_first'
  | 'cloud_vision_first'
  | 'local_only';

export interface OcrRoutingSchemeMeta {
  value: OcrRoutingMode;
  label: string;
  shortLabel: string;
  badge: string;
  summary: string;
  pipelinePreview: string;
  requiresHomeGpu?: boolean;
  requiresByokKey?: boolean;
}

export const OCR_ROUTING_SCHEMES: readonly OcrRoutingSchemeMeta[] = [
  {
    value: 'smart_cascade',
    label: '智慧分級（推薦）',
    shortLabel: '智慧分級',
    badge: '省 Token',
    summary: '已學規則高信心秒出 0 Token，低信心先試屋企 GPU，再交 AI 去敏文字兜底',
    pipelinePreview: '本機規則 → 屋企 GPU（如在線）→ AI 去敏文字 → AI 視覺',
  },
  {
    value: 'home_gpu_first',
    label: '屋企 GPU 優先',
    shortLabel: '屋企 GPU',
    badge: '$0 高準度',
    summary: '屋企電腦在線時跳過手機舊版識字直接視覺讀圖，關機 2.5 秒自動降級本機',
    pipelinePreview: '屋企 GPU 視覺（在線）→ 本機離線 / AI 備援',
    requiresHomeGpu: true,
  },
  {
    value: 'ai_text_first',
    label: 'AI 去敏文字優先',
    shortLabel: 'AI 文字',
    badge: '不傳原圖',
    summary: '先喺本機抽字並去敏遮蔽敏感號碼，再交雲端 AI 解析並自動蒸餾本機規則',
    pipelinePreview: '本機抽字去敏 → 雲端 AI 文字（不傳原圖）→ 備援',
    requiresByokKey: true,
  },
  {
    value: 'cloud_vision_first',
    label: '雲端 AI 視覺直讀',
    shortLabel: 'AI 視覺',
    badge: '外幣／複雜單',
    summary: '非敏感收據壓縮後直交個人雲端 AI 視覺辨識；敏感銀行截圖仍自動攔截保護',
    pipelinePreview: '私隱掃描 → 雲端 AI 視覺 → 屋企 GPU / 本機備援',
    requiresByokKey: true,
  },
  {
    value: 'local_only',
    label: '純本機離線',
    shortLabel: '純離線',
    badge: '零聯網',
    summary: '全程不探測伺服器亦不呼叫任何 AI，100% 離線完成；需要時可於預覽手動重讀',
    pipelinePreview: '純本機離線引擎（Apple Vision / ONNX / Tesseract）',
  },
];

export interface OcrRoutingCapabilities {
  hasHomeGpu: boolean;
  hasByokKey: boolean;
  isIosNative?: boolean;
  allowHomeGpuVision?: boolean;
  trustHomeGpuForSensitive?: boolean;
}

export interface OcrRoutingPlanDescription {
  mode: OcrRoutingMode;
  label: string;
  ready: boolean;
  missingHint: string | null;
  steps: string[];
}

export function describeOcrRoutingPlan(
  mode: OcrRoutingMode,
  caps: OcrRoutingCapabilities,
): OcrRoutingPlanDescription {
  const localLabel = caps.isIosNative
    ? '本機離線（Apple Vision + 規則庫）'
    : '本機離線（ONNX / Tesseract + 規則庫）';
  const gpuLabel = caps.allowHomeGpuVision === false
    ? '屋企 GPU 去敏文字（$0）'
    : '屋企 GPU 視覺直讀（$0）';
  const meta =
    OCR_ROUTING_SCHEMES.find((s) => s.value === mode) ?? OCR_ROUTING_SCHEMES[0]!;

  if (mode === 'local_only') {
    return {
      mode,
      label: meta.label,
      ready: true,
      missingHint: null,
      steps: [localLabel, '零聯網、零 Token（預覽頁仍可手動揀其他引擎重讀）'],
    };
  }

  if (mode === 'home_gpu_first') {
    if (!caps.hasHomeGpu) {
      return {
        mode,
        label: meta.label,
        ready: false,
        missingHint: '尚未設定屋企 GPU 網址，掃單將自動降級本機離線',
        steps: [
          '屋企 GPU（未設定）',
          localLabel,
          ...(caps.hasByokKey ? ['雲端 AI 去敏文字兜底'] : []),
        ],
      };
    }
    return {
      mode,
      label: meta.label,
      ready: true,
      missingHint: null,
      steps: [
        caps.trustHomeGpuForSensitive
          ? `${gpuLabel}（含敏感收據直連自家電腦）`
          : `${gpuLabel}（敏感截圖改走本機防護）`,
        `${localLabel}（離線／逾時 2.5 秒自動備援）`,
        ...(caps.hasByokKey ? ['雲端 AI 去敏文字兜底'] : []),
      ],
    };
  }

  if (mode === 'ai_text_first') {
    if (!caps.hasByokKey) {
      return {
        mode,
        label: meta.label,
        ready: false,
        missingHint: '尚未設定個人 AI Key，掃單將改用屋企 GPU 或本機離線',
        steps: [
          '本機抽字＋自動去敏',
          '雲端 AI 文字（未設 Key）',
          ...(caps.hasHomeGpu ? [`${gpuLabel} 備援`] : []),
          localLabel,
        ],
      };
    }
    return {
      mode,
      label: meta.label,
      ready: true,
      missingHint: null,
      steps: [
        '本機抽字＋自動去敏（遮蔽帳號／卡號）',
        '個人雲端 AI 文字解析（不傳原圖 · 自動學規則）',
        ...(caps.hasHomeGpu ? [`${gpuLabel} 備援`] : []),
        localLabel,
      ],
    };
  }

  if (mode === 'cloud_vision_first') {
    if (!caps.hasByokKey) {
      return {
        mode,
        label: meta.label,
        ready: false,
        missingHint: '尚未設定個人 AI Key，掃單將改用屋企 GPU 或本機離線',
        steps: [
          '私隱安全掃描',
          '雲端 AI 視覺直讀（未設 Key）',
          ...(caps.hasHomeGpu ? [`${gpuLabel} 備援`] : []),
          localLabel,
        ],
      };
    }
    return {
      mode,
      label: meta.label,
      ready: true,
      missingHint: null,
      steps: [
        '私隱安全掃描（敏感銀行／八達通截圖仍攔截保護）',
        '壓縮圖片直交個人雲端 AI 視覺辨識',
        ...(caps.hasHomeGpu ? [`${gpuLabel} 備援`] : []),
        localLabel,
      ],
    };
  }

  // smart_cascade
  return {
    mode: 'smart_cascade',
    label: meta.label,
    ready: true,
    missingHint: null,
    steps: [
      `${localLabel}（高信心 0 Token 秒出）`,
      ...(caps.hasHomeGpu ? [`低信心 → ${gpuLabel}`] : []),
      ...(caps.hasByokKey ? ['低信心／離線 → 雲端 AI 去敏文字 → AI 視覺'] : []),
      ...(!caps.hasHomeGpu && !caps.hasByokKey ? ['未設 GPU / AI Key：純本機完成'] : []),
    ],
  };
}

export interface OcrLearningStats {
  localHits: number;
  aiTextHits: number;
  aiVisionHits: number;
  rulesLearned: number;
  communityPackVersion: string | null;
  communityUpdatedAt: string | null;
}

export type OcrTemplateRuleInput = Omit<
  OcrTemplateRuleDto,
  'id' | 'source' | 'hitCount' | 'confirmCount' | 'updatedAt'
>;

const MAX_CUSTOM_RULES = 150;
const PII_PLACEHOLDER_RE =
  /\[(?:acct|card|octopus_no|hkid|phone|email|address|name|passport|fps_id)\]/gi;
const LONG_DIGITS_RE = /\d{5,}/g;
const MASKED_TOKEN_RE = /(?:\*{2,}|[xX]{3,}|-{3,})/g;
const RESIDUAL_PII_CHECK_RE =
  /(?:[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}|\b[A-Z]{1,2}\d{6}\s*\([0-9A]\)|\d{5,}|(?:\*{4}|[xX]{4})[-\s]*\d{4})/i;

const SOURCE_PRIORITY: Record<OcrTemplateRuleSource, number> = {
  user_corrected: 400,
  ai_distilled: 300,
  community: 200,
  builtin: 100,
};

export const BUILTIN_HK_OCR_TEMPLATES: OcrTemplateRuleDto[] = [
  {
    id: 'builtin-sushiro-hk',
    name: '壽司郎 (Sushiro)',
    brandKeywords: ['壽司郎', 'Sushiro', 'スシロー'],
    totalLabels: ['合計', '總額', 'TOTAL', '應付'],
    ignoreLabels: ['小計', '服務費', 'Balance', '餘額', '找零', '購買件數', '桌號', '大人'],
    headerSkipKeywords: ['購物商場', '英皇道', '電話:'],
    canonicalMerchant: '壽司郎',
    categoryHint: '餐飲',
    accountHint: null,
    decimalMode: '1-2',
    isMultiRowList: false,
    source: 'builtin',
    hitCount: 0,
    confirmCount: 0,
    updatedAt: '2026-12-31T02:40:00.000Z',
  },
  {
    id: 'builtin-alipayhk-history',
    name: 'AlipayHK 交易紀錄',
    brandKeywords: ['AlipayHK', '申請匯出', '收支總覽', '的過數', '的收款'],
    totalLabels: ['HKD'],
    ignoreLabels: ['支出', '收入', '篩選'],
    headerSkipKeywords: ['交易紀錄', '申請匯出', '收支總覽'],
    canonicalMerchant: null,
    categoryHint: null,
    accountHint: 'AlipayHK',
    decimalMode: '2',
    isMultiRowList: true,
    source: 'builtin',
    hitCount: 0,
    confirmCount: 0,
    updatedAt: '2026-12-31T02:40:00.000Z',
  },
  {
    id: 'builtin-bochk-history',
    name: '中銀香港 BOCHK',
    brandKeywords: ['中銀香港', 'BOCHK', '最近交易紀錄', '最新一期月結單'],
    totalLabels: ['港元', 'HKD'],
    ignoreLabels: ['可用餘額', '賬面餘額', '信用額度'],
    headerSkipKeywords: ['記賬日期', '交易日期'],
    canonicalMerchant: null,
    categoryHint: null,
    accountHint: '中銀',
    decimalMode: '2',
    isMultiRowList: true,
    source: 'builtin',
    hitCount: 0,
    confirmCount: 0,
    updatedAt: '2026-12-31T02:40:00.000Z',
  },
  {
    id: 'builtin-payme-hk',
    name: 'PayMe',
    brandKeywords: ['PayMe', '港幣錢包', '向商店付款'],
    totalLabels: ['HK$', 'HKD', '總計'],
    ignoreLabels: ['總結餘', '優惠券', '至抵優惠', '消費賺回贈'],
    headerSkipKeywords: ['快捷功能', '策劃人生'],
    canonicalMerchant: null,
    categoryHint: null,
    accountHint: 'PayMe',
    decimalMode: '2',
    isMultiRowList: false,
    source: 'builtin',
    hitCount: 0,
    confirmCount: 0,
    updatedAt: '2026-12-31T02:40:00.000Z',
  },
];

let memoryRulesFallback: OcrTemplateRuleDto[] = [];
let memoryGlobalHintsFallback: GlobalOcrHintsDto = {};
let memoryModeFallback: OcrRoutingMode = 'smart_cascade';
let memoryStatsFallback: OcrLearningStats = {
  localHits: 0,
  aiTextHits: 0,
  aiVisionHits: 0,
  rulesLearned: 0,
  communityPackVersion: null,
  communityUpdatedAt: null,
};

function getStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // ignore private browsing restriction
  }
  return null;
}

function scrubPiiText(raw: string, maxLen: number): string {
  const redacted = redactPiiText(raw).text;
  return redacted
    .replace(PII_PLACEHOLDER_RE, ' ')
    .replace(LONG_DIGITS_RE, ' ')
    .replace(MASKED_TOKEN_RE, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function sanitizeKeywordList(rawList: unknown): string[] {
  if (!Array.isArray(rawList)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of rawList) {
    if (typeof item !== 'string') continue;
    const cleaned = scrubPiiText(item, 32);
    if (cleaned.length < 2) continue;
    if (/^\d+$/.test(cleaned)) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
    if (out.length >= 8) break;
  }
  return out;
}

function isValidRuleSource(raw: unknown): raw is OcrTemplateRuleSource {
  return (
    raw === 'builtin' ||
    raw === 'community' ||
    raw === 'ai_distilled' ||
    raw === 'user_corrected'
  );
}

/**
 * 嚴格 PII 防火牆：淨化單條 OCR 版式規則，確保絕不含帳號、卡號、電話、電郵、身份證或地址。
 */
export function sanitizeOcrTemplateRule(
  raw: unknown,
  sourceOverride?: OcrTemplateRuleSource,
): OcrTemplateRuleDto | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;

  const name = typeof obj.name === 'string' ? scrubPiiText(obj.name, 48) : '';
  if (name.length < 2) return null;

  const brandKeywords = sanitizeKeywordList(obj.brandKeywords);
  if (brandKeywords.length === 0) return null;

  const totalLabels = sanitizeKeywordList(obj.totalLabels);
  const ignoreLabels = sanitizeKeywordList(obj.ignoreLabels);
  const headerSkipKeywords = sanitizeKeywordList(obj.headerSkipKeywords);

  const canonicalMerchant =
    typeof obj.canonicalMerchant === 'string' && obj.canonicalMerchant.trim()
      ? scrubPiiText(obj.canonicalMerchant, 40) || null
      : null;
  const categoryHint =
    typeof obj.categoryHint === 'string' && obj.categoryHint.trim()
      ? scrubPiiText(obj.categoryHint, 24) || null
      : null;
  const accountHint =
    typeof obj.accountHint === 'string' && obj.accountHint.trim()
      ? scrubPiiText(obj.accountHint, 32) || null
      : null;

  const decimalMode: '1-2' | '2' | 'any' =
    obj.decimalMode === '1-2' || obj.decimalMode === '2' || obj.decimalMode === 'any'
      ? obj.decimalMode
      : 'any';

  const source: OcrTemplateRuleSource =
    sourceOverride ?? (isValidRuleSource(obj.source) ? obj.source : 'community');

  const safeId =
    typeof obj.id === 'string' && /^[a-zA-Z0-9_-]{3,64}$/.test(obj.id.trim())
      ? obj.id.trim()
      : `ocr-${source.slice(0, 4)}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

  return {
    id: safeId,
    name,
    brandKeywords,
    totalLabels,
    ignoreLabels,
    headerSkipKeywords,
    canonicalMerchant,
    categoryHint,
    accountHint,
    decimalMode,
    isMultiRowList: Boolean(obj.isMultiRowList),
    source,
    hitCount:
      typeof obj.hitCount === 'number' && Number.isFinite(obj.hitCount) && obj.hitCount >= 0
        ? Math.min(100_000, Math.trunc(obj.hitCount))
        : 0,
    confirmCount:
      typeof obj.confirmCount === 'number' &&
      Number.isFinite(obj.confirmCount) &&
      obj.confirmCount >= 0
        ? Math.min(100_000, Math.trunc(obj.confirmCount))
        : 0,
    updatedAt:
      typeof obj.updatedAt === 'string' && !Number.isNaN(Date.parse(obj.updatedAt))
        ? new Date(obj.updatedAt).toISOString()
        : new Date().toISOString(),
  };
}

/**
 * 驗證規則陣列是否 100% 零個人資料（上傳社群前及匯入外部包時必跑）。
 */
export function verifyRulePackHasZeroPii(rules: OcrTemplateRuleDto[]): {
  safe: boolean;
  violations: string[];
} {
  const violations: string[] = [];
  for (const rule of rules) {
    const fields: Array<[string, string | null | undefined]> = [
      ['name', rule.name],
      ['canonicalMerchant', rule.canonicalMerchant],
      ['categoryHint', rule.categoryHint],
      ['accountHint', rule.accountHint],
      ...rule.brandKeywords.map((k, i) => [`brandKeywords[${i}]`, k] as [string, string]),
      ...rule.totalLabels.map((k, i) => [`totalLabels[${i}]`, k] as [string, string]),
      ...rule.ignoreLabels.map((k, i) => [`ignoreLabels[${i}]`, k] as [string, string]),
      ...(rule.headerSkipKeywords ?? []).map(
        (k, i) => [`headerSkipKeywords[${i}]`, k] as [string, string],
      ),
    ];
    for (const [label, value] of fields) {
      if (!value) continue;
      const check = redactPiiText(value);
      if (check.redactions > 0 || RESIDUAL_PII_CHECK_RE.test(value)) {
        violations.push(`「${rule.name}」的 ${label} 疑似包含敏感資料或長數字`);
      }
    }
  }
  return { safe: violations.length === 0, violations };
}

function readCustomRulesRaw(): OcrTemplateRuleDto[] {
  const storage = getStorage();
  if (!storage) return memoryRulesFallback.slice();
  try {
    const raw = storage.getItem(OCR_TEMPLATE_RULES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((r) => sanitizeOcrTemplateRule(r))
      .filter((r): r is OcrTemplateRuleDto => Boolean(r));
  } catch {
    return [];
  }
}

function writeCustomRulesRaw(rules: OcrTemplateRuleDto[]): void {
  const trimmed = rules.slice(0, MAX_CUSTOM_RULES);
  const storage = getStorage();
  if (!storage) {
    memoryRulesFallback = trimmed.slice();
    return;
  }
  try {
    storage.setItem(OCR_TEMPLATE_RULES_STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    memoryRulesFallback = trimmed.slice();
  }
}

export function getOcrRoutingMode(): OcrRoutingMode {
  const storage = getStorage();
  if (!storage) return memoryModeFallback;
  try {
    const raw = storage.getItem(OCR_ROUTING_MODE_STORAGE_KEY);
    if (
      raw === 'smart_cascade' ||
      raw === 'home_gpu_first' ||
      raw === 'ai_text_first' ||
      raw === 'cloud_vision_first' ||
      raw === 'local_only'
    ) {
      return raw;
    }
  } catch {
    // ignore
  }
  return 'smart_cascade';
}

export function setOcrRoutingMode(mode: OcrRoutingMode): void {
  memoryModeFallback = mode;
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(OCR_ROUTING_MODE_STORAGE_KEY, mode);
  } catch {
    // ignore
  }
}

export function getOcrLearningStats(): OcrLearningStats {
  const storage = getStorage();
  if (!storage) return { ...memoryStatsFallback };
  try {
    const raw = storage.getItem(OCR_STATS_STORAGE_KEY);
    if (!raw) return { ...memoryStatsFallback };
    const p = JSON.parse(raw) as Partial<OcrLearningStats>;
    return {
      localHits: typeof p.localHits === 'number' && Number.isFinite(p.localHits) ? p.localHits : 0,
      aiTextHits:
        typeof p.aiTextHits === 'number' && Number.isFinite(p.aiTextHits) ? p.aiTextHits : 0,
      aiVisionHits:
        typeof p.aiVisionHits === 'number' && Number.isFinite(p.aiVisionHits) ? p.aiVisionHits : 0,
      rulesLearned:
        typeof p.rulesLearned === 'number' && Number.isFinite(p.rulesLearned) ? p.rulesLearned : 0,
      communityPackVersion:
        typeof p.communityPackVersion === 'string' ? p.communityPackVersion : null,
      communityUpdatedAt: typeof p.communityUpdatedAt === 'string' ? p.communityUpdatedAt : null,
    };
  } catch {
    return { ...memoryStatsFallback };
  }
}

function saveOcrLearningStats(next: OcrLearningStats): void {
  memoryStatsFallback = { ...next };
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(OCR_STATS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
}

export function recordOcrTelemetry(
  event: 'local_hit' | 'ai_text_hit' | 'ai_vision_hit' | 'rule_learned',
): void {
  const cur = getOcrLearningStats();
  if (event === 'local_hit') cur.localHits += 1;
  else if (event === 'ai_text_hit') cur.aiTextHits += 1;
  else if (event === 'ai_vision_hit') cur.aiVisionHits += 1;
  else if (event === 'rule_learned') cur.rulesLearned += 1;
  saveOcrLearningStats(cur);
}

function mergeKeywordArrays(a: string[], b: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of [...a, ...b]) {
    const clean = scrubPiiText(item, 32);
    if (clean.length < 2) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= 8) break;
  }
  return out;
}

function rulesShareBrandKey(a: OcrTemplateRuleDto, b: OcrTemplateRuleDto): boolean {
  if (a.id === b.id) return true;
  if (a.name.trim().toLowerCase() === b.name.trim().toLowerCase()) return true;
  const setA = new Set(a.brandKeywords.map((k) => k.toLowerCase()));
  return b.brandKeywords.some((k) => setA.has(k.toLowerCase()));
}

/**
 * 列出所有有效 OCR 版式規則（優先順序：用戶修正 > AI 蒸餾 > 社群更新 > 內置）。
 */
export function listOcrTemplateRules(): OcrTemplateRuleDto[] {
  const custom = readCustomRulesRaw();
  const merged: OcrTemplateRuleDto[] = [...custom];

  for (const builtin of BUILTIN_HK_OCR_TEMPLATES) {
    const existing = merged.find((r) => rulesShareBrandKey(r, builtin));
    if (!existing) {
      merged.push(builtin);
    }
  }

  return merged.sort((a, b) => {
    const prioDiff = SOURCE_PRIORITY[b.source] - SOURCE_PRIORITY[a.source];
    if (prioDiff !== 0) return prioDiff;
    if (b.hitCount !== a.hitCount) return b.hitCount - a.hitCount;
    return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
  });
}

export function listUserLearnedOcrRules(): OcrTemplateRuleDto[] {
  return readCustomRulesRaw().filter(
    (r) => r.source === 'user_corrected' || r.source === 'ai_distilled',
  );
}

/**
 * 新增或合併一條 OCR 版式規則至本機儲存庫（自動去敏及去重）。
 */
export function saveOcrTemplateRule(
  input: OcrTemplateRuleInput & { id?: string },
  source: OcrTemplateRuleSource,
): OcrTemplateRuleDto | null {
  const clean = sanitizeOcrTemplateRule(
    {
      ...input,
      id: input.id,
      source,
      updatedAt: new Date().toISOString(),
    },
    source,
  );
  if (!clean) return null;

  const current = readCustomRulesRaw();
  const idx = current.findIndex((r) => rulesShareBrandKey(r, clean));
  if (idx >= 0) {
    const existing = current[idx]!;
    // 不可被較低優先級來源（例如 community）覆蓋用戶修正規則
    const nextSource =
      SOURCE_PRIORITY[clean.source] >= SOURCE_PRIORITY[existing.source]
        ? clean.source
        : existing.source;
    const merged: OcrTemplateRuleDto = {
      ...existing,
      name: nextSource === clean.source ? clean.name : existing.name,
      brandKeywords: mergeKeywordArrays(existing.brandKeywords, clean.brandKeywords),
      totalLabels: mergeKeywordArrays(clean.totalLabels, existing.totalLabels),
      ignoreLabels: mergeKeywordArrays(clean.ignoreLabels, existing.ignoreLabels),
      headerSkipKeywords: mergeKeywordArrays(
        clean.headerSkipKeywords ?? [],
        existing.headerSkipKeywords ?? [],
      ),
      canonicalMerchant: clean.canonicalMerchant ?? existing.canonicalMerchant,
      categoryHint: clean.categoryHint ?? existing.categoryHint,
      accountHint: clean.accountHint ?? existing.accountHint,
      decimalMode:
        clean.decimalMode !== 'any' ? clean.decimalMode : (existing.decimalMode ?? 'any'),
      isMultiRowList: existing.isMultiRowList || clean.isMultiRowList,
      source: nextSource,
      confirmCount:
        source === 'user_corrected' ? existing.confirmCount + 1 : existing.confirmCount,
      updatedAt: new Date().toISOString(),
    };
    const next = current.slice();
    next[idx] = merged;
    writeCustomRulesRaw(next);
    return merged;
  }

  writeCustomRulesRaw([clean, ...current]);
  if (source === 'ai_distilled' || source === 'user_corrected') {
    recordOcrTelemetry('rule_learned');
  }
  return clean;
}

export function recordOcrTemplateHit(ruleId: string): void {
  const current = readCustomRulesRaw();
  const idx = current.findIndex((r) => r.id === ruleId);
  if (idx < 0) return;
  const next = current.slice();
  next[idx] = {
    ...next[idx]!,
    hitCount: next[idx]!.hitCount + 1,
    updatedAt: new Date().toISOString(),
  };
  writeCustomRulesRaw(next);
}

export function deleteOcrTemplateRule(ruleId: string): void {
  const next = readCustomRulesRaw().filter((r) => r.id !== ruleId);
  writeCustomRulesRaw(next);
}

function sanitizeGlobalKeywordList(rawList: unknown, maxItems = 40): string[] {
  if (!Array.isArray(rawList)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of rawList) {
    if (typeof item !== 'string') continue;
    if (RESIDUAL_PII_CHECK_RE.test(item) || PII_PLACEHOLDER_RE.test(item)) continue;
    const cleaned = scrubPiiText(item, 32);
    if (cleaned.length < 2 || /^\d+$/.test(cleaned)) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
    if (out.length >= maxItems) break;
  }
  return out;
}

/**
 * 嚴格 PII 防火牆：淨化從遠端規則包熱更新嘅通用 OCR 詞彙提示（不含任何個資或長數字）。
 */
export function sanitizeGlobalOcrHints(raw: unknown): GlobalOcrHintsDto {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const obj = raw as Record<string, unknown>;
  const extraTotalLabels = sanitizeGlobalKeywordList(obj.extraTotalLabels, 40);
  const extraIgnoreLabels = sanitizeGlobalKeywordList(obj.extraIgnoreLabels, 40);
  const extraHeadcountKeywords = sanitizeGlobalKeywordList(obj.extraHeadcountKeywords, 40);
  const extraPaymentTenders = sanitizeGlobalKeywordList(obj.extraPaymentTenders, 40);

  const extraCategoryHints: GlobalOcrCategoryHintDto[] = [];
  if (Array.isArray(obj.extraCategoryHints)) {
    const seenCat = new Set<string>();
    for (const item of obj.extraCategoryHints) {
      if (!item || typeof item !== 'object') continue;
      const entry = item as Record<string, unknown>;
      if (typeof entry.categoryToken !== 'string') continue;
      if (RESIDUAL_PII_CHECK_RE.test(entry.categoryToken)) continue;
      const categoryToken = scrubPiiText(entry.categoryToken, 24);
      const keywords = sanitizeGlobalKeywordList(entry.keywords, 30);
      if (categoryToken.length < 2 || keywords.length === 0) continue;
      const key = categoryToken.toLowerCase();
      if (seenCat.has(key)) continue;
      seenCat.add(key);
      const receiptType =
        entry.receiptType === 'restaurant' ||
        entry.receiptType === 'supermarket' ||
        entry.receiptType === 'travel' ||
        entry.receiptType === 'general'
          ? entry.receiptType
          : undefined;
      extraCategoryHints.push({
        categoryToken,
        keywords,
        ...(receiptType ? { receiptType } : {}),
      });
      if (extraCategoryHints.length >= 30) break;
    }
  }

  return {
    ...(extraTotalLabels.length > 0 ? { extraTotalLabels } : {}),
    ...(extraIgnoreLabels.length > 0 ? { extraIgnoreLabels } : {}),
    ...(extraHeadcountKeywords.length > 0 ? { extraHeadcountKeywords } : {}),
    ...(extraPaymentTenders.length > 0 ? { extraPaymentTenders } : {}),
    ...(extraCategoryHints.length > 0 ? { extraCategoryHints } : {}),
  };
}

export function getGlobalOcrHints(): GlobalOcrHintsDto {
  const storage = getStorage();
  if (!storage) return { ...memoryGlobalHintsFallback };
  try {
    const raw = storage.getItem(OCR_GLOBAL_HINTS_STORAGE_KEY);
    if (!raw) return {};
    return sanitizeGlobalOcrHints(JSON.parse(raw));
  } catch {
    return {};
  }
}

export function saveGlobalOcrHints(hints: GlobalOcrHintsDto | null): GlobalOcrHintsDto {
  if (!hints) {
    memoryGlobalHintsFallback = {};
    const storage = getStorage();
    if (storage) {
      try {
        storage.removeItem(OCR_GLOBAL_HINTS_STORAGE_KEY);
      } catch {
        // ignore
      }
    }
    return {};
  }
  const clean = sanitizeGlobalOcrHints(hints);
  memoryGlobalHintsFallback = { ...clean };
  const storage = getStorage();
  if (!storage) return clean;
  try {
    storage.setItem(OCR_GLOBAL_HINTS_STORAGE_KEY, JSON.stringify(clean));
  } catch {
    // ignore
  }
  return clean;
}

export function clearOcrTemplateLearningForTesting(): void {
  memoryRulesFallback = [];
  memoryGlobalHintsFallback = {};
  memoryModeFallback = 'smart_cascade';
  memoryAdminModeFallback = false;
  memoryStatsFallback = {
    localHits: 0,
    aiTextHits: 0,
    aiVisionHits: 0,
    rulesLearned: 0,
    communityPackVersion: null,
    communityUpdatedAt: null,
  };
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.removeItem(OCR_TEMPLATE_RULES_STORAGE_KEY);
    storage.removeItem(OCR_GLOBAL_HINTS_STORAGE_KEY);
    storage.removeItem(OCR_ROUTING_MODE_STORAGE_KEY);
    storage.removeItem(OCR_STATS_STORAGE_KEY);
    storage.removeItem(OCR_ADMIN_MODE_STORAGE_KEY);
  } catch {
    // ignore
  }
}

/**
 * 依據品牌關鍵字匹配最適合的 OCR 版式規則。
 */
export function matchOcrTemplateRule(
  normalizedText: string,
  rules: OcrTemplateRuleDto[] = listOcrTemplateRules(),
): OcrTemplateRuleDto | null {
  const textLower = normalizedText.toLowerCase();
  if (!textLower.trim()) return null;

  let best: OcrTemplateRuleDto | null = null;
  let bestScore = 0;

  for (const rule of rules) {
    let keywordHits = 0;
    for (const kw of rule.brandKeywords) {
      const k = kw.trim().toLowerCase();
      if (k.length < 2) continue;
      if (textLower.includes(k)) {
        keywordHits += 1;
      }
    }
    if (keywordHits === 0) continue;

    const score =
      SOURCE_PRIORITY[rule.source] + keywordHits * 25 + Math.min(30, rule.hitCount * 2);
    if (score > bestScore) {
      bestScore = score;
      best = rule;
    }
  }

  return best;
}

function buildAmountSearchTokens(amountCents: number): string[] {
  if (!Number.isFinite(amountCents) || amountCents <= 0) return [];
  const d = amountCents / 100;
  const tokens = new Set<string>([d.toFixed(2)]);
  if (amountCents % 10 === 0) tokens.add(d.toFixed(1));
  if (amountCents % 100 === 0) tokens.add(String(amountCents / 100));
  return Array.from(tokens);
}

function extractLabelNearAmount(lines: string[], targetCents: number): string | null {
  const tokens = buildAmountSearchTokens(targetCents);
  if (tokens.length === 0) return null;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const matchedTok = tokens.find((t) => {
      const escaped = t.replace('.', '\\.');
      return new RegExp(`(?:^|[^\\d])${escaped}(?:$|[^\\d])`).test(line);
    });
    if (!matchedTok) continue;

    const tokIdx = line.indexOf(matchedTok);
    const prefix = line
      .slice(0, tokIdx)
      .replace(/(?:HK\$|HKD|港元|港幣|\$|¥|:|：)/gi, ' ')
      .replace(/[0-9,.\-+]+/g, ' ')
      .trim();
    if (prefix.length >= 2) {
      const cleaned = scrubPiiText(prefix.split(/\s+/).slice(-1)[0] ?? prefix, 20);
      if (cleaned.length >= 2 && !/^\d+$/.test(cleaned)) return cleaned;
    }

    if (i > 0) {
      const prev = lines[i - 1]!.trim();
      if (prev && !/\d/.test(prev) && prev.length >= 2 && prev.length <= 20) {
        const cleaned = scrubPiiText(prev.replace(/[:：]+$/g, ''), 20);
        if (cleaned.length >= 2) return cleaned;
      }
    }
  }
  return null;
}

const KNOWN_NOISE_LABELS_RE =
  /小計|subtotal|sub\s*-?\s*total|balance|餘額|找贖|change|折扣|discount|積分|points|服務費/i;

/**
 * 閉環持續學習：從用戶修正的金額／商戶／分類反推總額標籤與忽略標籤，自動寫入 user_corrected 規則。
 */
export function learnOcrRuleFromUserCorrection(params: {
  redactedOcrText?: string | null;
  ocrDraft: Pick<
    ReceiptOcrDraftDto,
    'amountCents' | 'merchantName' | 'suggestedExpenseAccountName' | 'accountHint'
  >;
  finalMerchantName: string;
  finalAmountCents: number;
  finalCategoryName?: string | null;
  finalAccountName?: string | null;
}): OcrTemplateRuleDto | null {
  const merchant = scrubPiiText(params.finalMerchantName, 40);
  if (merchant.length < 2 || /^(?:收據消費|銀行截圖消費|一般消費)$/.test(merchant)) {
    return null;
  }

  const baseName = merchant.replace(/[（(][^）)]*[）)]\s*$/, '').trim();
  const brandKeywords = mergeKeywordArrays(
    baseName.length >= 2 ? [baseName, merchant] : [merchant],
    [],
  );
  if (brandKeywords.length === 0) return null;

  const totalLabels: string[] = [];
  const ignoreLabels: string[] = [];

  if (params.redactedOcrText && params.finalAmountCents !== params.ocrDraft.amountCents) {
    const lines = params.redactedOcrText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const winningLabel = extractLabelNearAmount(lines, params.finalAmountCents);
    if (winningLabel) totalLabels.push(winningLabel);

    if (params.ocrDraft.amountCents > 0) {
      const wrongLabel = extractLabelNearAmount(lines, params.ocrDraft.amountCents);
      if (wrongLabel && wrongLabel !== winningLabel && KNOWN_NOISE_LABELS_RE.test(wrongLabel)) {
        ignoreLabels.push(wrongLabel);
      }
    }
  }

  return saveOcrTemplateRule(
    {
      name: baseName.length >= 2 ? baseName : merchant,
      brandKeywords,
      totalLabels,
      ignoreLabels,
      headerSkipKeywords: [],
      canonicalMerchant: baseName.length >= 2 ? baseName : merchant,
      categoryHint:
        params.finalCategoryName && params.finalCategoryName !== '待分類'
          ? params.finalCategoryName
          : params.ocrDraft.suggestedExpenseAccountName &&
              params.ocrDraft.suggestedExpenseAccountName !== '待分類'
            ? params.ocrDraft.suggestedExpenseAccountName
            : null,
      accountHint: params.ocrDraft.accountHint ?? null,
      decimalMode: 'any',
      isMultiRowList: false,
    },
    'user_corrected',
  );
}

function validateCommunityUrl(rawUrl: string): string {
  const clean = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(clean);
  } catch {
    throw new Error('無效的社群規則庫網址');
  }
  const isLocal =
    parsed.protocol === 'http:' &&
    (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');
  if (parsed.protocol !== 'https:' && !isLocal) {
    throw new Error('社群規則庫網址必須使用 https://');
  }
  return clean;
}

/**
 * 合併外部社群規則包至本機（絕不覆蓋用戶自行修正或 AI 蒸餾的較高優先級規則）。
 */
export function mergeCommunityRulesIntoLocal(
  incomingRules: unknown[],
): { added: number; updated: number; skipped: number; total: number } {
  const current = readCustomRulesRaw();
  let added = 0;
  let updated = 0;
  let skipped = 0;
  const next = current.slice();

  for (const raw of incomingRules) {
    const clean = sanitizeOcrTemplateRule(raw, 'community');
    if (!clean) {
      skipped += 1;
      continue;
    }
    const piiCheck = verifyRulePackHasZeroPii([clean]);
    if (!piiCheck.safe) {
      skipped += 1;
      continue;
    }

    const idx = next.findIndex((r) => rulesShareBrandKey(r, clean));
    if (idx < 0) {
      next.push(clean);
      added += 1;
      continue;
    }
    const existing = next[idx]!;
    if (SOURCE_PRIORITY[existing.source] > SOURCE_PRIORITY.community) {
      // 保留用戶更高優先級規則，僅安全補充關鍵字
      next[idx] = {
        ...existing,
        brandKeywords: mergeKeywordArrays(existing.brandKeywords, clean.brandKeywords),
        totalLabels: mergeKeywordArrays(existing.totalLabels, clean.totalLabels),
        ignoreLabels: mergeKeywordArrays(existing.ignoreLabels, clean.ignoreLabels),
      };
      updated += 1;
    } else {
      next[idx] = {
        ...clean,
        hitCount: existing.hitCount,
        confirmCount: existing.confirmCount,
      };
      updated += 1;
    }
  }

  writeCustomRulesRaw(next);
  return { added, updated, skipped, total: listOcrTemplateRules().length };
}

/**
 * 一鍵檢查並升級社群 OCR 版式規則庫（零伺服器，直連 GitHub Raw，備援同源靜態檔）。
 */
export async function fetchAndMergeCommunityOcrRules(customUrl?: string): Promise<{
  added: number;
  updated: number;
  skipped: number;
  total: number;
  packVersion: string;
}> {
  const candidates: string[] = [];
  if (customUrl?.trim()) {
    candidates.push(validateCommunityUrl(customUrl));
  } else {
    candidates.push(DEFAULT_COMMUNITY_OCR_PACK_URL);
    if (typeof window !== 'undefined' && window.location) {
      const basePath = window.location.pathname.endsWith('/')
        ? window.location.pathname
        : `${window.location.pathname}/`;
      candidates.push(`${window.location.origin}${basePath}community-ocr-rules.json`);
    }
  }

  let lastError: unknown = null;
  for (const url of candidates) {
    try {
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) {
        lastError = new Error(`HTTP ${res.status}`);
        continue;
      }
      const data = (await res.json()) as Partial<CommunityOcrRulePackDto>;
      if (!data || !Array.isArray(data.rules)) {
        lastError = new Error('規則包格式無效');
        continue;
      }
      let merged = mergeCommunityRulesIntoLocal(data.rules);
      if (data.globalHints && typeof data.globalHints === 'object') {
        saveGlobalOcrHints(data.globalHints);
      }
      // 順便合併 24/7 Cloudflare Worker 規則站已批准嘅最新真實規則（失敗時靜默不影響基礎更新）
      if (!customUrl?.trim()) {
        try {
          const hubRes = await fetch(`${DEFAULT_COMMUNITY_RULES_HUB_URL}/v1/rules/pack`, {
            cache: 'no-store',
          });
          if (hubRes.ok) {
            const hubData = (await hubRes.json()) as Partial<CommunityOcrRulePackDto>;
            if (hubData && Array.isArray(hubData.rules) && hubData.rules.length > 0) {
              const hubMerged = mergeCommunityRulesIntoLocal(hubData.rules);
              merged = {
                added: merged.added + hubMerged.added,
                updated: merged.updated + hubMerged.updated,
                skipped: merged.skipped + hubMerged.skipped,
                total: hubMerged.total,
              };
            }
          }
        } catch {
          // Worker 暫時無法連線時靜默略過
        }
      }
      const packVersion =
        typeof data.packVersion === 'string' && data.packVersion.trim()
          ? data.packVersion.trim()
          : new Date().toISOString().slice(0, 10);
      const stats = getOcrLearningStats();
      stats.communityPackVersion = packVersion;
      stats.communityUpdatedAt = new Date().toISOString();
      saveOcrLearningStats(stats);
      return { ...merged, packVersion };
    } catch (err) {
      lastError = err;
    }
  }

  throw lastError instanceof Error ? lastError : new Error('暫時無法連線下載社群規則庫');
}

/**
 * 24/7 背景靜默自動升級社群 OCR 規則庫（距上次同步超過 maxAgeHours 才觸發，失敗時靜默不打擾用戶）。
 */
export async function autoSyncCommunityOcrRulesIfStale(
  maxAgeHours = 24,
): Promise<{ skipped: boolean; added?: number; updated?: number; packVersion?: string }> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { skipped: true };
  }
  const stats = getOcrLearningStats();
  if (stats.communityUpdatedAt) {
    const lastMs = Date.parse(stats.communityUpdatedAt);
    if (Number.isFinite(lastMs) && Date.now() - lastMs < maxAgeHours * 60 * 60 * 1000) {
      return { skipped: true };
    }
  }
  try {
    const res = await fetchAndMergeCommunityOcrRules();
    return {
      skipped: false,
      added: res.added,
      updated: res.updated,
      packVersion: res.packVersion,
    };
  } catch {
    return { skipped: true };
  }
}

export function exportOcrRulePackJson(
  rules: OcrTemplateRuleDto[] = listUserLearnedOcrRules(),
): string {
  const sanitized = rules
    .map((r) => sanitizeOcrTemplateRule(r, r.source))
    .filter((r): r is OcrTemplateRuleDto => Boolean(r));
  const pack: CommunityOcrRulePackDto = {
    schemaVersion: 1,
    packVersion: `export-${new Date().toISOString().slice(0, 10)}`,
    updatedAt: new Date().toISOString(),
    maintainer: 'community-contributor',
    rules: sanitized,
  };
  return JSON.stringify(pack, null, 2);
}

export function importOcrRulePackJson(jsonText: string): {
  added: number;
  updated: number;
  skipped: number;
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error('JSON 格式無效，請確認內容完整');
  }
  const rulesArr = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as { rules?: unknown }).rules)
      ? (parsed as { rules: unknown[] }).rules
      : null;
  if (!rulesArr) {
    throw new Error('找不到 rules 陣列，請使用標準 OCR 規則包格式');
  }
  const res = mergeCommunityRulesIntoLocal(rulesArr);
  if (
    parsed &&
    typeof parsed === 'object' &&
    !Array.isArray(parsed) &&
    (parsed as { globalHints?: unknown }).globalHints
  ) {
    saveGlobalOcrHints((parsed as { globalHints: GlobalOcrHintsDto }).globalHints);
  }
  return { added: res.added, updated: res.updated, skipped: res.skipped };
}

/**
 * 準備可安全上傳至社群 GitHub 嘅匿名規則預覽（經 PII 防火牆雙重檢查）。
 */
export function buildCommunityRuleSubmissionPreview(
  rules: OcrTemplateRuleDto[] = listUserLearnedOcrRules(),
): {
  rules: OcrTemplateRuleDto[];
  json: string;
  safe: boolean;
  violations: string[];
} {
  const sanitized = rules
    .map((r) =>
      sanitizeOcrTemplateRule(
        {
          ...r,
          hitCount: 0,
          confirmCount: 0,
        },
        'community',
      ),
    )
    .filter((r): r is OcrTemplateRuleDto => Boolean(r));
  const check = verifyRulePackHasZeroPii(sanitized);
  const pack: CommunityOcrRulePackDto = {
    schemaVersion: 1,
    packVersion: `contrib-${new Date().toISOString().slice(0, 10)}`,
    updatedAt: new Date().toISOString(),
    maintainer: 'community-contributor',
    rules: sanitized,
  };
  return {
    rules: sanitized,
    json: JSON.stringify(pack, null, 2),
    safe: check.safe,
    violations: check.violations,
  };
}

export function buildGitHubCommunityRuleIssueUrl(
  rules: OcrTemplateRuleDto[] = listUserLearnedOcrRules(),
): string {
  const preview = buildCommunityRuleSubmissionPreview(rules);
  const count = preview.rules.length;
  const title = encodeURIComponent(
    `[OCR 規則投稿] 新增 ${count} 條香港商戶／截圖匿名版式規則`,
  );
  const rawBody = [
    '### 社群 OCR 匿名規則投稿（已通過本機 PII 防火牆檢查）',
    '',
    '以下規則僅含商戶關鍵字與總額／忽略標籤，**不含任何個人帳號、卡號、電話、交易金額或收據圖片**。',
    '合併至 `apps/web/public/community-ocr-rules.json` 後，所有 LedgerFlow 用戶可於「設定 → OCR 持續學習與社群規則中心」一鍵升級。',
    '',
    '```json',
    preview.json,
    '```',
  ].join('\n');
  const body = encodeURIComponent(rawBody.slice(0, 6500));
  return `https://github.com/${COMMUNITY_GITHUB_REPO}/issues/new?labels=ocr-rule-pack&title=${title}&body=${body}`;
}

/**
 * 一鍵將已通過本機 PII 防火牆驗證嘅匿名規則送至 24/7 Cloudflare Worker 規則站（免 GitHub、關機照收）。
 */
export async function submitRulesToCommunityHub(
  rules: OcrTemplateRuleDto[] = listUserLearnedOcrRules(),
  hubBaseUrl: string = DEFAULT_COMMUNITY_RULES_HUB_URL,
): Promise<{
  accepted: number;
  merged: number;
  skippedApproved: number;
  rejected: number;
  violations: string[];
}> {
  const preview = buildCommunityRuleSubmissionPreview(rules);
  if (preview.rules.length === 0) {
    throw new Error('暫未有可供提交的匿名規則');
  }
  if (!preview.safe) {
    throw new Error(`本機 PII 防火牆攔截：${preview.violations.join('、')}`);
  }
  const base = validateCommunityUrl(hubBaseUrl).replace(/\/+$/, '');
  const res = await fetch(`${base}/v1/rules/submit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ rules: preview.rules.slice(0, 5) }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    accepted?: number;
    merged?: number;
    skippedApproved?: number;
    rejected?: number;
    violations?: string[];
    error?: string;
  };
  if (!res.ok) {
    throw new Error(data.error || `投稿失敗（HTTP ${res.status}）`);
  }
  return {
    accepted: data.accepted ?? 0,
    merged: data.merged ?? 0,
    skippedApproved: data.skippedApproved ?? 0,
    rejected: data.rejected ?? 0,
    violations: Array.isArray(data.violations) ? data.violations : [],
  };
}

export async function fetchPendingRulesForAdmin(
  adminToken: string,
  hubBaseUrl: string = DEFAULT_COMMUNITY_RULES_HUB_URL,
): Promise<{ pending: PendingCommunityRuleItem[]; approved: ApprovedCommunityRuleItem[] }> {
  const token = adminToken.trim();
  if (!token) throw new Error('請先輸入管理員 Token');
  const base = validateCommunityUrl(hubBaseUrl).replace(/\/+$/, '');
  const res = await fetch(`${base}/v1/rules/pending`, {
    method: 'GET',
    cache: 'no-store',
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = (await res.json().catch(() => ({}))) as {
    pending?: PendingCommunityRuleItem[];
    approved?: ApprovedCommunityRuleItem[];
    error?: string;
  };
  if (!res.ok) {
    throw new Error(data.error || `載入待審規則失敗（HTTP ${res.status}）`);
  }
  return {
    pending: Array.isArray(data.pending) ? data.pending : [],
    approved: Array.isArray(data.approved) ? data.approved : [],
  };
}

export async function approvePendingRuleAsAdmin(
  id: string,
  adminToken: string,
  hubBaseUrl: string = DEFAULT_COMMUNITY_RULES_HUB_URL,
): Promise<OcrTemplateRuleDto> {
  const token = adminToken.trim();
  if (!token) throw new Error('請先輸入管理員 Token');
  const base = validateCommunityUrl(hubBaseUrl).replace(/\/+$/, '');
  const res = await fetch(`${base}/v1/rules/approve`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ id }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    rule?: OcrTemplateRuleDto;
    error?: string;
  };
  if (!res.ok || !data.rule) {
    throw new Error(data.error || `批准規則失敗（HTTP ${res.status}）`);
  }
  return data.rule;
}

export async function rejectRuleAsAdmin(
  id: string,
  adminToken: string,
  options?: { fromApproved?: boolean; hubBaseUrl?: string },
): Promise<void> {
  const token = adminToken.trim();
  if (!token) throw new Error('請先輸入管理員 Token');
  const base = validateCommunityUrl(options?.hubBaseUrl ?? DEFAULT_COMMUNITY_RULES_HUB_URL).replace(
    /\/+$/,
    '',
  );
  const res = await fetch(`${base}/v1/rules/reject`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ id, fromApproved: Boolean(options?.fromApproved) }),
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error || `刪除／下架失敗（HTTP ${res.status}）`);
  }
}
