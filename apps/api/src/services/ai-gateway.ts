import { ApiError } from './ledger.js';

export const DEFAULT_NEON_AI_MODEL = 'gemini-3-flash';
const AI_REQUEST_TIMEOUT_MS = 25_000;

export interface AiGatewayConfig {
  baseUrl: string;
  apiKey: string;
  model?: string;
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
    // 若模型在 JSON 前後夾帶少量說明文字，嘗試擷取最外層物件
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

/**
 * 建立零依賴的 OpenAI-compatible Neon AI Gateway 客戶端。
 * 嚴格避免在任何錯誤訊息或日誌中洩漏 apiKey 或 baseUrl。
 */
export function createNeonAiGatewayClient(config: AiGatewayConfig): AiGatewayClient {
  const cleanBaseUrl = config.baseUrl.trim().replace(/\/+$/, '');
  const cleanApiKey = config.apiKey.trim();
  const defaultModel = config.model?.trim() || DEFAULT_NEON_AI_MODEL;

  if (!cleanBaseUrl || !cleanApiKey) {
    throw new ApiError(503, '尚未設定 Neon AI Gateway 憑證');
  }

  const endpoint = `${cleanBaseUrl}/v1/chat/completions`;

  return {
    async completeJson<T>(options: {
      messages: AiChatMessage[];
      model?: string;
      temperature?: number;
      maxTokens?: number;
    }): Promise<T> {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), AI_REQUEST_TIMEOUT_MS);

      let res: Response;
      try {
        res = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${cleanApiKey}`,
          },
          body: JSON.stringify({
            model: options.model?.trim() || defaultModel,
            messages: options.messages,
            temperature: options.temperature ?? 0.1,
            max_tokens: options.maxTokens ?? 2048,
            response_format: { type: 'json_object' },
          }),
          signal: controller.signal,
        });
      } catch (err) {
        if (controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
          throw new ApiError(504, 'AI 服務回應逾時，請稍後再試');
        }
        throw new ApiError(502, 'AI 服務暫時無法使用，請稍後再試');
      } finally {
        clearTimeout(timer);
      }

      if (res.status === 403) {
        throw new ApiError(503, 'Neon AI Gateway 尚未啟用或模型未解鎖，請先確認帳戶額度');
      }
      if (res.status === 429) {
        throw new ApiError(429, 'AI 服務請求過於頻繁，請稍後再試');
      }
      if (!res.ok) {
        throw new ApiError(502, 'AI 服務暫時無法使用，請稍後再試');
      }

      let payload: { choices?: Array<{ message?: { content?: unknown } }> };
      try {
        payload = (await res.json()) as {
          choices?: Array<{ message?: { content?: unknown } }>;
        };
      } catch {
        throw new ApiError(502, 'AI 回傳格式無法解析，請重試');
      }

      const contentText = extractMessageContentText(payload?.choices?.[0]?.message?.content);
      return parseJsonResponseSafely<T>(contentText);
    },
  };
}
