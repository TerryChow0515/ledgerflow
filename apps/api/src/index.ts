import { createApp } from './app.js';
import { createNeonDbClient } from './db/neon-client.js';
import type { AppRuntimeConfig } from './middleware/auth.js';
import {
  DEFAULT_GEMINI_FALLBACK_MODELS,
  DEFAULT_GEMINI_MODEL,
  DEFAULT_GEMINI_OPENAI_BASE_URL,
  type AiGatewayConfig,
} from './services/ai-gateway.js';
import { runDailyCronJob } from './services/cron.js';
import { createNeonS3ReceiptStore } from './services/storage.js';
import type { VapidConfig } from './services/web-push.js';

export interface WorkerBindings {
  DATABASE_URL: string;
  WEBHOOK_SECRET: string;
  DEV_BYPASS_AUTH?: string;
  CF_ACCESS_ALLOWED_EMAILS?: string;
  CF_ACCESS_TEAM_DOMAIN?: string;
  CF_ACCESS_AUD?: string;
  ALLOWED_ORIGINS?: string;
  AWS_ACCESS_KEY_ID?: string;
  AWS_SECRET_ACCESS_KEY?: string;
  AWS_ENDPOINT_URL_S3?: string;
  AWS_REGION?: string;
  NEON_STORAGE_BUCKET?: string;
  NEON_AI_GATEWAY_BASE_URL?: string;
  NEON_AI_GATEWAY_TOKEN?: string;
  NEON_AI_MODEL?: string;
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
  GEMINI_BASE_URL?: string;
  RECEIPT_ORPHAN_RETENTION_HOURS?: string;
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
  PUBLIC_API_BASE_URL?: string;
  ASSETS?: Fetcher;
}

function stripQuotes(val?: string): string {
  const t = val?.trim() ?? '';
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1).trim();
  }
  return t;
}

function parseAiGatewayFromEnv(env: Partial<WorkerBindings>): AiGatewayConfig | null {
  // 優先使用免費 Google AI Studio GEMINI_API_KEY（HK$0/月、支援圖片 OCR 與廣東話助手）
  const geminiApiKey = stripQuotes(env.GEMINI_API_KEY);
  if (geminiApiKey) {
    return {
      provider: 'gemini',
      baseUrl: stripQuotes(env.GEMINI_BASE_URL) || DEFAULT_GEMINI_OPENAI_BASE_URL,
      apiKey: geminiApiKey,
      model: stripQuotes(env.GEMINI_MODEL) || DEFAULT_GEMINI_MODEL,
      fallbackModels: DEFAULT_GEMINI_FALLBACK_MODELS,
    };
  }

  const baseUrl = stripQuotes(env.NEON_AI_GATEWAY_BASE_URL);
  const apiKey = stripQuotes(env.NEON_AI_GATEWAY_TOKEN);
  if (!baseUrl || !apiKey) {
    return null;
  }
  const model = stripQuotes(env.NEON_AI_MODEL) || undefined;
  return { provider: 'neon', baseUrl, apiKey, model };
}

function parseRetentionHours(raw?: string): number | undefined {
  const cleaned = stripQuotes(raw);
  if (!cleaned) return undefined;
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

function parseVapidFromEnv(env: Partial<WorkerBindings>): VapidConfig | undefined {
  const publicKey = stripQuotes(env.VAPID_PUBLIC_KEY);
  const privateKey = stripQuotes(env.VAPID_PRIVATE_KEY);
  if (!publicKey || !privateKey) {
    return undefined;
  }
  const subject = stripQuotes(env.VAPID_SUBJECT) || 'mailto:ledgerflow@ledgerflow-hk.pages.dev';
  return { publicKey, privateKey, subject };
}

function parseConfigFromEnv(env: Partial<WorkerBindings>): AppRuntimeConfig {
  return {
    webhookSecret: stripQuotes(env.WEBHOOK_SECRET),
    devBypassAuth: env.DEV_BYPASS_AUTH === 'true',
    allowedEmails: (env.CF_ACCESS_ALLOWED_EMAILS ?? '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
    cfAccessTeamDomain: stripQuotes(env.CF_ACCESS_TEAM_DOMAIN) || undefined,
    cfAccessAud: stripQuotes(env.CF_ACCESS_AUD) || undefined,
    allowedOrigins: (env.ALLOWED_ORIGINS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    aiGateway: parseAiGatewayFromEnv(env) ?? undefined,
    receiptOrphanRetentionHours: parseRetentionHours(env.RECEIPT_ORPHAN_RETENTION_HOURS),
    vapid: parseVapidFromEnv(env),
    publicApiBaseUrl: stripQuotes(env.PUBLIC_API_BASE_URL) || undefined,
  };
}

const app = createApp({
  async resolveDb(c) {
    const env = c.env as WorkerBindings;
    if (!env?.DATABASE_URL) {
      throw new Error('缺少 Cloudflare Workers 環境變數 DATABASE_URL');
    }
    const db = createNeonDbClient(env.DATABASE_URL);
    return {
      db,
      async cleanup() {
        await db.close?.();
      },
    };
  },
  resolveConfig(c) {
    return parseConfigFromEnv((c.env ?? {}) as Partial<WorkerBindings>);
  },
  resolveReceiptStore(c) {
    const env = (c.env ?? {}) as Partial<WorkerBindings>;
    const accessKeyId = stripQuotes(env.AWS_ACCESS_KEY_ID);
    const secretAccessKey = stripQuotes(env.AWS_SECRET_ACCESS_KEY);
    const endpoint = stripQuotes(env.AWS_ENDPOINT_URL_S3);
    const region = stripQuotes(env.AWS_REGION) || 'us-east-1';
    const bucket = stripQuotes(env.NEON_STORAGE_BUCKET) || 'uploads';
    if (!accessKeyId || !secretAccessKey || !endpoint) {
      return null;
    }
    return createNeonS3ReceiptStore({
      accessKeyId,
      secretAccessKey,
      endpoint,
      region,
      bucket,
    });
  },
  resolveAiConfig(c) {
    return parseAiGatewayFromEnv((c.env ?? {}) as Partial<WorkerBindings>);
  },
});

export default {
  fetch: app.fetch,
  async scheduled(_controller: ScheduledController, env: WorkerBindings, ctx: ExecutionContext) {
    if (!env?.DATABASE_URL) {
      console.error('[LedgerFlow Cron] 缺少 DATABASE_URL，跳過每日排程');
      return;
    }
    const task = (async () => {
      const db = createNeonDbClient(env.DATABASE_URL);
      try {
        const vapid = parseVapidFromEnv(env) ?? null;
        const result = await runDailyCronJob(db, vapid);
        console.log('[LedgerFlow Cron] 每日排程完成:', JSON.stringify(result));
      } finally {
        await db.close?.();
      }
    })();
    ctx.waitUntil(task);
  },
};
