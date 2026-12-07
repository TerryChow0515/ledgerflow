import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { parseEnv } from '@neon/env';
import neonConfig from '../../../../neon.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const MONOREPO_ROOT = path.resolve(__dirname, '../../../..');

let envLoaded = false;

/**
 * 載入 Monorepo 根目錄的環境變數：先讀 .env，再以 .env.local 覆寫（對齊 `neon deploy` / `neon env pull`）。
 */
export function loadRootEnv(): void {
  if (envLoaded) return;
  const envPath = path.join(MONOREPO_ROOT, '.env');
  const envLocalPath = path.join(MONOREPO_ROOT, '.env.local');

  if (fs.existsSync(envPath)) {
    dotenv.config({ path: envPath, override: false });
  }
  if (fs.existsSync(envLocalPath)) {
    dotenv.config({ path: envLocalPath, override: true });
  }
  envLoaded = true;
}

export interface NeonPostgresEnv {
  databaseUrl: string;
  databaseUrlUnpooled?: string;
}

/**
 * 透過 @neon/env 的 parseEnv 驗證並讀取 Lakebase Postgres 連線設定：
 * - 一般應用程式流量使用 pooled (`DATABASE_URL`)
 * - Schema 遷移使用 direct (`DATABASE_URL_UNPOOLED`)
 */
export function getNeonPostgresEnv(): NeonPostgresEnv | null {
  loadRootEnv();
  const hasPooled = Boolean(process.env.DATABASE_URL?.trim());
  const hasUnpooled = Boolean(process.env.DATABASE_URL_UNPOOLED?.trim());
  if (!hasPooled && !hasUnpooled) {
    return null;
  }

  if (hasPooled && hasUnpooled) {
    const parsed = parseEnv(neonConfig, ['DATABASE_URL', 'DATABASE_URL_UNPOOLED']);
    return {
      databaseUrl: parsed.postgres.databaseUrl,
      databaseUrlUnpooled: parsed.postgres.databaseUrlUnpooled,
    };
  }

  if (hasPooled) {
    const parsed = parseEnv(neonConfig, ['DATABASE_URL']);
    return {
      databaseUrl: parsed.postgres.databaseUrl,
    };
  }

  const parsed = parseEnv(neonConfig, ['DATABASE_URL_UNPOOLED']);
  return {
    databaseUrl: parsed.postgres.databaseUrlUnpooled,
    databaseUrlUnpooled: parsed.postgres.databaseUrlUnpooled,
  };
}

/**
 * 透過 @neon/env 讀取 Neon AI Gateway 憑證（bare host + token；呼叫端再自行附加 /v1、/openai/v1、/anthropic 或 /gemini）。
 */
export function getNeonAiGatewayConfig(): { baseUrl: string; apiKey: string } | null {
  loadRootEnv();
  if (!process.env.NEON_AI_GATEWAY_BASE_URL || !process.env.NEON_AI_GATEWAY_TOKEN) {
    return null;
  }
  const parsed = parseEnv(neonConfig, ['NEON_AI_GATEWAY_BASE_URL', 'NEON_AI_GATEWAY_TOKEN']);
  return {
    baseUrl: parsed.aiGateway.baseUrl,
    apiKey: parsed.aiGateway.apiKey,
  };
}

/**
 * 透過 @neon/env 讀取 Neon Object Storage（S3 相容，強制 forcePathStyle: true，與資料庫同步分支）。
 */
export function getNeonObjectStorageConfig(): {
  accessKeyId: string;
  secretAccessKey: string;
  endpoint: string;
  region: string;
  bucket: string;
  forcePathStyle: true;
} | null {
  loadRootEnv();
  if (
    !process.env.AWS_ACCESS_KEY_ID ||
    !process.env.AWS_SECRET_ACCESS_KEY ||
    !process.env.AWS_ENDPOINT_URL_S3 ||
    !process.env.AWS_REGION
  ) {
    return null;
  }
  const parsed = parseEnv(neonConfig, [
    'AWS_ACCESS_KEY_ID',
    'AWS_SECRET_ACCESS_KEY',
    'AWS_ENDPOINT_URL_S3',
    'AWS_REGION',
  ]);
  return {
    accessKeyId: parsed.storage.accessKeyId,
    secretAccessKey: parsed.storage.secretAccessKey,
    endpoint: parsed.storage.endpoint,
    region: parsed.storage.region,
    bucket: 'uploads',
    forcePathStyle: true,
  };
}

/**
 * 透過 @neon/env 讀取 Neon Realtime 伺服器端設定（NEON_REALTIME_SECRET 嚴禁外洩至前端）。
 */
export function getNeonRealtimeConfig(): { url: string; secret: string } | null {
  loadRootEnv();
  if (!process.env.NEON_REALTIME_URL || !process.env.NEON_REALTIME_SECRET) {
    return null;
  }
  const parsed = parseEnv(neonConfig, ['NEON_REALTIME_URL', 'NEON_REALTIME_SECRET']);
  return {
    url: parsed.realtime.url,
    secret: parsed.realtime.secret,
  };
}

/**
 * 回傳完全去敏的 Neon 服務啟用狀態（不含任何連線字串、密鑰或憑證）。
 */
export function getNeonServicesStatus(): {
  branch: string | null;
  servicesConfigured: {
    postgresPooled: boolean;
    postgresDirect: boolean;
    aiGateway: boolean;
    objectStorage: boolean;
    realtime: boolean;
    functions: boolean;
  };
} {
  loadRootEnv();
  const pg = getNeonPostgresEnv();
  return {
    branch: process.env.NEON_BRANCH?.trim() || null,
    servicesConfigured: {
      postgresPooled: Boolean(pg?.databaseUrl),
      postgresDirect: Boolean(pg?.databaseUrlUnpooled),
      aiGateway: Boolean(getNeonAiGatewayConfig()),
      objectStorage: Boolean(getNeonObjectStorageConfig()),
      realtime: Boolean(getNeonRealtimeConfig()),
      functions: Boolean(process.env.NEON_FUNCTION_HOST_SUFFIX?.trim()),
    },
  };
}
