export const HOME_GPU_OCR_STORAGE_KEY = 'ledgerflow-home-gpu-ocr-v1';

export interface HomeGpuOcrConfig {
  enabled: boolean;
  baseUrl: string;
  apiToken: string;
  model: string;
  healthTimeoutMs: number;
  allowVisionForNonSensitive: boolean;
  preferHomeGpuFirst?: boolean;
  trustHomeGpuForSensitive?: boolean;
}

export interface HomeGpuHealthResult {
  online: boolean;
  latencyMs: number;
  model?: string;
  modelReady?: boolean;
  error?: string;
}

const DEFAULT_MODEL = 'qwen2.5vl:7b';
const DEFAULT_HEALTH_TIMEOUT_MS = 2500;

let memoryConfigFallback: HomeGpuOcrConfig | null = null;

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

function isPrivateOrLocalHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  if (h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h === '::1') {
    return true;
  }
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
  const m172 = /^172\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(h);
  if (m172) {
    const second = Number(m172[1]);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}

/**
 * 驗證屋企 GPU OCR 伺服器網址：外網必須使用 https://，區域網測試允許 http://192.168.* / 10.* / 172.16-31.* / localhost。
 */
export function validateHomeGpuBaseUrl(rawUrl: string): string {
  const clean = rawUrl.trim().replace(/\/+$/, '');
  if (!clean) {
    throw new Error('請輸入屋企 GPU 伺服器網址');
  }
  let parsed: URL;
  try {
    parsed = new URL(clean);
  } catch {
    throw new Error('無效的網址格式，請輸入完整 https:// 或區網 http:// 網址');
  }
  if (parsed.username || parsed.password) {
    throw new Error('網址不可包含帳號或密碼');
  }
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isPrivateOrLocalHost(parsed.hostname))) {
    throw new Error('外網連線必須使用 https://（Cloudflare Tunnel）；區網測試可使用 http://192.168.x.x');
  }
  return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '');
}

export function readHomeGpuOcrConfig(): HomeGpuOcrConfig | null {
  const storage = getStorage();
  if (!storage) return memoryConfigFallback ? { ...memoryConfigFallback } : null;
  try {
    const raw = storage.getItem(HOME_GPU_OCR_STORAGE_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as Partial<HomeGpuOcrConfig>;
    if (!p || typeof p !== 'object' || typeof p.baseUrl !== 'string') return null;
    const cleanUrl = p.baseUrl.trim().replace(/\/+$/, '');
    if (!cleanUrl) return null;
    return {
      enabled: Boolean(p.enabled),
      baseUrl: cleanUrl,
      apiToken: typeof p.apiToken === 'string' ? p.apiToken.trim() : '',
      model:
        typeof p.model === 'string' && p.model.trim() ? p.model.trim() : DEFAULT_MODEL,
      healthTimeoutMs:
        typeof p.healthTimeoutMs === 'number' &&
        Number.isFinite(p.healthTimeoutMs) &&
        p.healthTimeoutMs >= 500
          ? Math.min(10_000, Math.round(p.healthTimeoutMs))
          : DEFAULT_HEALTH_TIMEOUT_MS,
      allowVisionForNonSensitive:
        p.allowVisionForNonSensitive !== undefined
          ? Boolean(p.allowVisionForNonSensitive)
          : true,
      preferHomeGpuFirst: Boolean(p.preferHomeGpuFirst),
      trustHomeGpuForSensitive: Boolean(p.trustHomeGpuForSensitive),
    };
  } catch {
    return null;
  }
}

export function saveHomeGpuOcrConfig(cfg: HomeGpuOcrConfig | null): void {
  if (!cfg) {
    memoryConfigFallback = null;
    const storage = getStorage();
    if (storage) {
      try {
        storage.removeItem(HOME_GPU_OCR_STORAGE_KEY);
      } catch {
        // ignore
      }
    }
    return;
  }
  const normalized: HomeGpuOcrConfig = {
    enabled: Boolean(cfg.enabled),
    baseUrl: cfg.baseUrl.trim() ? validateHomeGpuBaseUrl(cfg.baseUrl) : '',
    apiToken: cfg.apiToken.trim(),
    model: cfg.model.trim() || DEFAULT_MODEL,
    healthTimeoutMs: Math.max(
      500,
      Math.min(10_000, Math.round(cfg.healthTimeoutMs || DEFAULT_HEALTH_TIMEOUT_MS)),
    ),
    allowVisionForNonSensitive: Boolean(cfg.allowVisionForNonSensitive),
    preferHomeGpuFirst: Boolean(cfg.preferHomeGpuFirst),
    trustHomeGpuForSensitive: Boolean(cfg.trustHomeGpuForSensitive),
  };
  memoryConfigFallback = { ...normalized };
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(HOME_GPU_OCR_STORAGE_KEY, JSON.stringify(normalized));
  } catch {
    // ignore
  }
}

/**
 * 極速探測屋企電腦 GPU 伺服器是否在線（預設 2.5 秒逾時；關機時絕不阻塞、絕不拋錯）。
 */
export async function probeHomeGpuHealth(
  cfg: HomeGpuOcrConfig,
  options?: { timeoutMs?: number },
): Promise<HomeGpuHealthResult> {
  const started = Date.now();
  const baseUrl = cfg.baseUrl.trim().replace(/\/+$/, '');
  if (!baseUrl) {
    return { online: false, latencyMs: 0, error: '尚未設定伺服器網址' };
  }

  const timeoutMs = options?.timeoutMs ?? cfg.healthTimeoutMs ?? DEFAULT_HEALTH_TIMEOUT_MS;
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller
    ? setTimeout(() => {
        try {
          controller.abort();
        } catch {
          // ignore
        }
      }, timeoutMs)
    : null;

  try {
    const resp = await fetch(`${baseUrl}/health`, {
      method: 'GET',
      cache: 'no-store',
      signal: controller?.signal,
    });
    const latencyMs = Math.max(1, Date.now() - started);
    if (!resp.ok) {
      return { online: false, latencyMs, error: `HTTP ${resp.status}` };
    }
    const data = (await resp.json().catch(() => null)) as {
      ok?: boolean;
      model?: string;
      modelReady?: boolean;
    } | null;
    if (data && data.ok === false) {
      return { online: false, latencyMs, model: data.model, modelReady: false, error: 'Ollama 未就緒' };
    }
    return {
      online: true,
      latencyMs,
      model: data?.model ?? cfg.model,
      modelReady: data?.modelReady ?? true,
    };
  } catch (err) {
    const latencyMs = Math.max(1, Date.now() - started);
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      online: false,
      latencyMs,
      error: isAbort ? '連線逾時（電腦可能已關機）' : '無法連線（電腦可能已關機或離線）',
    };
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

export function clearHomeGpuOcrConfigForTesting(): void {
  saveHomeGpuOcrConfig(null);
}
