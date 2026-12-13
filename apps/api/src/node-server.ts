import { serve } from '@hono/node-server';
import { seedDatabase } from '../db/seed-data.js';
import { createApp } from './app.js';
import { createNodeDbClientFromEnv, loadSchemaSql } from './db/node-client.js';
import type { AppRuntimeConfig } from './middleware/auth.js';
import {
  getNeonAiGatewayConfig,
  getNeonObjectStorageConfig,
  getNeonServicesStatus,
  loadRootEnv,
} from './neon/env.js';
import {
  DEFAULT_GEMINI_FALLBACK_MODELS,
  DEFAULT_GEMINI_MODEL,
  DEFAULT_GEMINI_OPENAI_BASE_URL,
  type AiGatewayConfig,
} from './services/ai-gateway.js';
import { createMemoryReceiptStore, createNeonS3ReceiptStore } from './services/storage.js';

loadRootEnv();

async function start() {
  const { db, mode } = await createNodeDbClientFromEnv({ connectionMode: 'pooled' });

  // 本地 PGlite 零設定模式自動建表並寫入香港預設 Seed 資料
  if (mode === 'pglite' && db.execRaw) {
    const schemaSql = await loadSchemaSql();
    await db.execRaw(schemaSql);
    await seedDatabase(db);
  }

  const geminiKey = process.env.GEMINI_API_KEY?.trim();
  const aiRaw = getNeonAiGatewayConfig();
  const aiModel = process.env.NEON_AI_MODEL?.trim() || undefined;
  const aiGatewayConfig: AiGatewayConfig | null = geminiKey
    ? {
        provider: 'gemini',
        baseUrl: process.env.GEMINI_BASE_URL?.trim() || DEFAULT_GEMINI_OPENAI_BASE_URL,
        apiKey: geminiKey,
        model: process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL,
        fallbackModels: DEFAULT_GEMINI_FALLBACK_MODELS,
      }
    : aiRaw
      ? { provider: 'neon', ...aiRaw, model: aiModel }
      : null;

  const rawRetention = process.env.RECEIPT_ORPHAN_RETENTION_HOURS?.trim();
  const parsedRetention = rawRetention ? Number(rawRetention) : NaN;
  const receiptOrphanRetentionHours =
    Number.isFinite(parsedRetention) && parsedRetention >= 0 ? parsedRetention : undefined;

  const vapidPublicKey = process.env.VAPID_PUBLIC_KEY?.trim();
  const vapidPrivateKey = process.env.VAPID_PRIVATE_KEY?.trim();
  const vapidSubject =
    process.env.VAPID_SUBJECT?.trim() || 'mailto:ledgerflow@ledgerflow-hk.pages.dev';

  const devBypassAuth = process.env.DEV_BYPASS_AUTH === 'true';
  const runtimeConfig: AppRuntimeConfig = {
    webhookSecret: process.env.WEBHOOK_SECRET?.trim() || (devBypassAuth ? 'dev-webhook-secret' : ''),
    devBypassAuth,
    allowedEmails: (process.env.CF_ACCESS_ALLOWED_EMAILS ?? '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
    cfAccessTeamDomain: process.env.CF_ACCESS_TEAM_DOMAIN?.trim() || undefined,
    cfAccessAud: process.env.CF_ACCESS_AUD?.trim() || undefined,
    allowedOrigins: (process.env.ALLOWED_ORIGINS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    aiGateway: aiGatewayConfig ?? undefined,
    receiptOrphanRetentionHours,
    vapid:
      vapidPublicKey && vapidPrivateKey
        ? { publicKey: vapidPublicKey, privateKey: vapidPrivateKey, subject: vapidSubject }
        : undefined,
    publicApiBaseUrl: process.env.PUBLIC_API_BASE_URL?.trim() || undefined,
  };

  const neonStatus = getNeonServicesStatus();
  const storageCfg = getNeonObjectStorageConfig();
  const receiptStore = storageCfg
    ? createNeonS3ReceiptStore(storageCfg)
    : createMemoryReceiptStore();

  const app = createApp({
    async resolveDb() {
      return { db };
    },
    resolveConfig() {
      return runtimeConfig;
    },
    resolveReceiptStore() {
      return receiptStore;
    },
    resolveAiConfig() {
      return aiGatewayConfig;
    },
    getHealthMeta() {
      return {
        dbMode: mode,
        neon: neonStatus,
      };
    },
  });

  const port = Number(process.env.PORT ?? 8787);
  serve({ fetch: app.fetch, port }, (info) => {
    console.log(
      `[LedgerFlow API] 已啟動於 http://localhost:${info.port} (db=${mode}, branch=${neonStatus.branch ?? 'local'}, devBypassAuth=${runtimeConfig.devBypassAuth})`,
    );
  });

  const shutdown = async () => {
    await db.close?.();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

start().catch((err) => {
  console.error('[LedgerFlow API] 啟動失敗:', err);
  process.exit(1);
});
