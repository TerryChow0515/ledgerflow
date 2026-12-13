import { ApiError } from './ledger.js';

export const DEFAULT_NEON_AI_MODEL = 'gemini-3-flash';
export const DEFAULT_GEMINI_NATIVE_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';
export const DEFAULT_GEMINI_OPENAI_BASE_URL =
  'https://generativelanguage.googleapis.com/v1beta/openai';
export const DEFAULT_GEMINI_MODEL = 'gemini-3.8-flash';
export const DEFAULT_GEMINI_FALLBACK_MODELS = [
  'gemini-3.6-flash',
  'gemini-3.5-flash-lite',
  'gemini-2.5-flash',
];

const AI_REQUEST_TIMEOUT_MS = 28_000;

export interface AiGatewayConfig {
  baseUrl: string;
  apiKey: string;
  model?: string;
  provider?: 'gemini' | 'neon' | 'custom';
  fallbackModels?: string[];
}

export type AiChatMessageContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } };

export interface AiChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string | AiChatMessageContentPart[];
}

export interface AiGatewayClient {
  completeJson<T>(options: {
    messages: AiChatMessage[];
    model?: string;
    temperature?: number;
    maxTokens?: number;
  }): Promise<T>;
}

/**
 * 依供應商 Base URL 自動補齊正確的 OpenAI-compatible chat completions 路徑：
 * - Google Gemini OpenAI compat: .../v1beta/openai -> .../v1beta/openai/chat/completions
 * - Neon AI Gateway bare host: https://<branch>-api.ai.<region>.aws.neon.tech -> .../v1/chat/completions
 */
export function resolveChatCompletionsEndpoint(baseUrl: string): string {
  const clean = baseUrl.trim().replace(/\/+$/, '');
  if (clean.endsWith('/chat/completions')) {
    return clean;
  }
  if (clean.endsWith('/v1') || clean.endsWith('/openai')) {
    return `${clean}/chat/completions`;
  }
  return `${clean}/v1/chat/completions`;
}

export function resolveGeminiNativeEndpoint(baseUrl: string, modelId: string): string {
  const clean = baseUrl
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/openai(?:\/chat\/completions)?$/i, '');
  const root = clean.endsWith('/v1beta') || clean.endsWith('/v1') ? clean : `${clean}/v1beta`;
  return `${root}/models/${encodeURIComponent(modelId)}:generateContent`;
}

/**
 * 分塊將 Uint8Array 轉成 Base64（每批 8 KB），避免大型圖片於 Workers/V8 發生 call stack overflow。
 */
export function uint8ArrayToBase64(bytes: Uint8Array): string {
  const CHUNK_SIZE = 8192;
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += CHUNK_SIZE) {
    const end = Math.min(offset + CHUNK_SIZE, bytes.length);
    let chunkStr = '';
    for (let i = offset; i < end; i++) {
      chunkStr += String.fromCharCode(bytes[i]!);
    }
    binary += chunkStr;
  }
  return btoa(binary);
}

/**
 * 清理模型可能包夾的 Markdown ```json ... ``` 圍欄。
 */
export function stripJsonMarkdownFences(raw: string): string {
  let text = raw.trim();
  const fenced = /^```(?:json)?\s*\r?\n?([\s\S]*?)\r?\n?```$/i.exec(text);
  if (fenced && fenced[1] !== undefined) {
    text = fenced[1].trim();
  } else {
    text = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  }
  return text;
}

function extractMessageContentText(content: unknown): string {
  if (typeof content === 'string') {
    return content;
  }
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const part of content) {
      if (part && typeof part === 'object') {
        const maybeText = (part as { text?: unknown }).text;
        if (typeof maybeText === 'string' && maybeText.length > 0) {
          parts.push(maybeText);
        }
      }
    }
    return parts.join('\n');
  }
  return '';
}

function parseJsonResponseSafely<T>(rawText: string): T {
  const cleaned = stripJsonMarkdownFences(rawText);
  if (!cleaned) {
    throw new ApiError(502, 'AI 回傳格式無法解析，請重試');
  }

  try {
    return JSON.parse(cleaned) as T;
  } catch {
    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      const candidate = cleaned.slice(firstBrace, lastBrace + 1);
      try {
        return JSON.parse(candidate) as T;
      } catch {
        // fall through to 502 error
      }
    }
    throw new ApiError(502, 'AI 回傳格式無法解析，請重試');
  }
}

function sanitizeUpstreamReason(rawBody: string): string {
  try {
    const parsed = JSON.parse(rawBody) as
      | { error?: { message?: string }; message?: string }
      | Array<{ error?: { message?: string } }>;
    const msg = Array.isArray(parsed)
      ? parsed[0]?.error?.message
      : (parsed?.error?.message ?? parsed?.message);
    if (typeof msg === 'string' && msg.trim()) {
      return msg
        .replace(/https?:\/\/\S+/gi, '')
        .replace(/(?:AIza|AQ\.|nt_live_|sk-)[A-Za-z0-9._-]+/g, '[redacted]')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 140);
    }
  } catch {
    // ignore non-JSON body
  }
  return '';
}

function convertMessagesToGeminiNativeBody(
  messages: AiChatMessage[],
  temperature: number,
  maxOutputTokens: number,
): Record<string, unknown> {
  const systemTexts: string[] = [];
  const contents: Array<{ role: 'user' | 'model'; parts: Array<Record<string, unknown>> }> = [];

  for (const msg of messages) {
    if (msg.role === 'system') {
      const text = extractMessageContentText(msg.content).trim();
      if (text) systemTexts.push(text);
      continue;
    }

    const parts: Array<Record<string, unknown>> = [];
    if (typeof msg.content === 'string') {
      parts.push({ text: msg.content });
    } else if (Array.isArray(msg.content)) {
      for (const p of msg.content) {
        if (p.type === 'text') {
          parts.push({ text: p.text });
        } else if (p.type === 'image_url') {
          const match = /^data:([^;]+);base64,(.+)$/i.exec(p.image_url.url.trim());
          if (match) {
            parts.push({
              inlineData: {
                mimeType: match[1]!,
                data: match[2]!,
              },
            });
          }
        }
      }
    }

    if (parts.length > 0) {
      contents.push({
        role: msg.role === 'assistant' ? 'model' : 'user',
        parts,
      });
    }
  }

  const body: Record<string, unknown> = {
    contents,
    generationConfig: {
      temperature,
      maxOutputTokens,
      responseMimeType: 'application/json',
    },
  };
  if (systemTexts.length > 0) {
    body.systemInstruction = {
      parts: [{ text: systemTexts.join('\n\n') }],
    };
  }
  return body;
}

/**
 * 建立零依賴的 AI 客戶端：
 * - provider='gemini' 使用 Google 原生 Gemini REST API (`x-goog-api-key` + `:generateContent`)，完整相容新版 `AQ.` Auth Key 與圖片 OCR
 * - provider='neon' / 其他使用 OpenAI-compatible `/v1/chat/completions`
 * 嚴格避免在任何錯誤訊息或日誌中洩漏 apiKey 或 baseUrl。
 */
export function createNeonAiGatewayClient(
  config: AiGatewayConfig,
  fetchImpl: typeof fetch = fetch,
): AiGatewayClient {
  const cleanBaseUrl = config.baseUrl.trim().replace(/\/+$/, '');
  const cleanApiKey = config.apiKey.trim();
  const isGemini = config.provider === 'gemini';
  const defaultModel =
    config.model?.trim() || (isGemini ? DEFAULT_GEMINI_MODEL : DEFAULT_NEON_AI_MODEL);
  const fallbackModels = (config.fallbackModels ?? [])
    .map((m) => m.trim())
    .filter((m) => m.length > 0);

  if (!cleanBaseUrl || !cleanApiKey) {
    throw new ApiError(503, '尚未設定 AI 服務憑證（請設定 GEMINI_API_KEY 或 Neon AI Gateway）');
  }

  const openAiEndpoint = resolveChatCompletionsEndpoint(cleanBaseUrl);

  return {
    async completeJson<T>(options: {
      messages: AiChatMessage[];
      model?: string;
      temperature?: number;
      maxTokens?: number;
    }): Promise<T> {
      const primaryModel = options.model?.trim() || defaultModel;
      const candidateModels = [
        primaryModel,
        ...fallbackModels.filter((m) => m !== primaryModel),
      ];
      const maxTokens = isGemini
        ? Math.max(options.maxTokens ?? 2048, 4096)
        : (options.maxTokens ?? 2048);

      let lastStatus = 502;
      let lastReason = '';

      for (let idx = 0; idx < candidateModels.length; idx++) {
        const modelId = candidateModels[idx]!;
        const hasNextFallback = idx < candidateModels.length - 1;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), AI_REQUEST_TIMEOUT_MS);

        let res: Response;
        try {
          if (isGemini) {
            const geminiEndpoint = resolveGeminiNativeEndpoint(cleanBaseUrl, modelId);
            const geminiBody = convertMessagesToGeminiNativeBody(
              options.messages,
              options.temperature ?? 0.1,
              maxTokens,
            );
            res = await fetchImpl(geminiEndpoint, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'x-goog-api-key': cleanApiKey,
              },
              body: JSON.stringify(geminiBody),
              signal: controller.signal,
            });
          } else {
            res = await fetchImpl(openAiEndpoint, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${cleanApiKey}`,
              },
              body: JSON.stringify({
                model: modelId,
                messages: options.messages,
                temperature: options.temperature ?? 0.1,
                max_tokens: maxTokens,
                response_format: { type: 'json_object' },
              }),
              signal: controller.signal,
            });
          }
        } catch (err) {
          if (controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
            throw new ApiError(504, 'AI 服務回應逾時，請稍後再試');
          }
          throw new ApiError(502, 'AI 服務暫時無法使用，請稍後再試');
        } finally {
          clearTimeout(timer);
        }

        lastStatus = res.status;

        if (!res.ok) {
          const rawErr = await res.text().catch(() => '');
          lastReason = sanitizeUpstreamReason(rawErr);

          // 地區限制屬於硬性環境錯誤，直接回報清楚原因（毋須重試其他模型）
          if (lastReason.toLowerCase().includes('location is not supported')) {
            throw new ApiError(
              503,
              'Google Gemini API 拒絕香港區邊緣節點連線（User location is not supported）；已啟用 Smart Placement 自動轉路由至新加坡，請稍候 1 分鐘重試',
            );
          }

          // 遇 404 (模型名稱變動)、429 (速率上限) 或 503 時自動切換備援模型
          if (hasNextFallback && (res.status === 404 || res.status === 429 || res.status === 503)) {
            continue;
          }

          if (res.status === 401 || res.status === 403) {
            throw new ApiError(
              503,
              isGemini
                ? `Google Gemini API Key 無效或未啟用${lastReason ? `（${lastReason}）` : ''}`
                : 'Neon AI Gateway 尚未啟用或模型未解鎖，請先確認帳戶額度或改設免費 GEMINI_API_KEY',
            );
          }
          if (res.status === 429) {
            throw new ApiError(429, 'AI 免費額度請求過於頻繁，請稍候片刻再試');
          }
          throw new ApiError(
            502,
            lastReason
              ? `AI 服務回應錯誤 (HTTP ${res.status}：${lastReason})`
              : `AI 服務暫時無法使用 (HTTP ${res.status})，請稍後再試`,
          );
        }

        let contentText = '';
        if (isGemini) {
          let payload: {
            candidates?: Array<{
              content?: { parts?: Array<{ text?: string; thought?: boolean }> };
            }>;
          };
          try {
            payload = (await res.json()) as typeof payload;
          } catch {
            throw new ApiError(502, 'AI 回傳格式無法解析，請重試');
          }
          const parts = payload?.candidates?.[0]?.content?.parts ?? [];
          // 過濾 thinking part，只取最終輸出文字
          contentText = parts
            .filter((p) => !p.thought && typeof p.text === 'string')
            .map((p) => p.text!)
            .join('\n');
        } else {
          let payload: { choices?: Array<{ message?: { content?: unknown } }> };
          try {
            payload = (await res.json()) as typeof payload;
          } catch {
            throw new ApiError(502, 'AI 回傳格式無法解析，請重試');
          }
          contentText = extractMessageContentText(payload?.choices?.[0]?.message?.content);
        }

        return parseJsonResponseSafely<T>(contentText);
      }

      if (lastStatus === 429) {
        throw new ApiError(429, 'AI 服務請求過於頻繁，請稍後再試');
      }
      throw new ApiError(
        502,
        lastReason
          ? `AI 服務回應錯誤 (HTTP ${lastStatus}：${lastReason})`
          : 'AI 服務暫時無法使用，請稍後再試',
      );
    },
  };
}
