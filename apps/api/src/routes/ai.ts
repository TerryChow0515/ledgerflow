import { Hono, type Context } from 'hono';
import { aiAssistantRequestSchema, receiptOcrRequestSchema } from '@ledgerflow/shared';
import type { AppRuntimeConfig } from '../middleware/auth.js';
import { createAccessAuthMiddleware } from '../middleware/auth.js';
import {
  createNeonAiGatewayClient,
  type AiGatewayClient,
  type AiGatewayConfig,
} from '../services/ai-gateway.js';
import { runAiAssistant } from '../services/ai-assistant.js';
import { parseReceiptWithAi } from '../services/ai-ocr.js';
import type { ReceiptStore } from '../services/storage.js';
import type { RouteEnv } from './transactions.js';

export function createAiRoutes(
  getConfig: (c: Context) => AppRuntimeConfig,
  resolveReceiptStore?: (c: Context) => ReceiptStore | null,
  resolveAiConfig?: (c: Context) => AiGatewayConfig | null,
  resolveAiClient?: (c: Context) => AiGatewayClient | null,
) {
  const router = new Hono<RouteEnv>();
  const accessAuth = createAccessAuthMiddleware(getConfig);

  function getAiClientOrNull(c: Context): AiGatewayClient | null {
    const injected = resolveAiClient ? resolveAiClient(c) : null;
    if (injected) {
      return injected;
    }
    const aiConfig =
      (resolveAiConfig ? resolveAiConfig(c) : null) ?? getConfig(c).aiGateway ?? null;
    if (!aiConfig || !aiConfig.baseUrl?.trim() || !aiConfig.apiKey?.trim()) {
      return null;
    }
    return createNeonAiGatewayClient(aiConfig);
  }

  // POST /api/ai/receipt-ocr (R1 收據 AI 辨識預覽，絕不直接寫入帳簿)
  router.post('/receipt-ocr', accessAuth, async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = receiptOcrRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        {
          error: parsed.error.issues[0]?.message ?? '收據辨識請求參數錯誤',
          details: parsed.error.flatten(),
        },
        400,
      );
    }

    const store = resolveReceiptStore ? resolveReceiptStore(c) : null;
    if (!store) {
      return c.json(
        { error: '尚未設定 Neon Object Storage 憑證，暫時無法讀取收據圖片' },
        503,
      );
    }

    const aiClient = getAiClientOrNull(c);
    if (!aiClient) {
      return c.json(
        { error: '尚未設定 Neon AI Gateway 憑證，暫時無法使用 AI 讀單功能' },
        503,
      );
    }

    const db = c.get('db');
    const draft = await parseReceiptWithAi(db, store, aiClient, parsed.data.receiptKey);
    return c.json(draft, 200);
  });

  // POST /api/ai/assistant (R2 粵語／自然語言 AI 財務助手，絕不直接寫入帳簿)
  router.post('/assistant', accessAuth, async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = aiAssistantRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        {
          error: parsed.error.issues[0]?.message ?? 'AI 助手請求參數錯誤',
          details: parsed.error.flatten(),
        },
        400,
      );
    }

    const aiClient = getAiClientOrNull(c);
    if (!aiClient) {
      return c.json(
        { error: '尚未設定 Neon AI Gateway 憑證，暫時無法使用 AI 財務助手' },
        503,
      );
    }

    const db = c.get('db');
    const result = await runAiAssistant(db, aiClient, parsed.data);
    return c.json(result, 200);
  });

  return router;
}
