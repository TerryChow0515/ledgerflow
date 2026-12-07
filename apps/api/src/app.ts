import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { cors } from 'hono/cors';
import type { DbClient } from './db/types.js';
import type { AppRuntimeConfig } from './middleware/auth.js';
import { createAccountsRoutes } from './routes/accounts.js';
import { createAaReceivablesRoutes } from './routes/aa-receivables.js';
import { createAiRoutes } from './routes/ai.js';
import { createDashboardRoutes } from './routes/dashboard.js';
import { createDataRoutes } from './routes/data.js';
import { createDevicesRoutes } from './routes/devices.js';
import { createFxRoutes } from './routes/fx.js';
import { createLedgerRoutes } from './routes/ledger.js';
import { createPushRoutes } from './routes/push.js';
import { createReceiptsRoutes } from './routes/receipts.js';
import { createSettingsRoutes } from './routes/settings.js';
import { createSinkingFundsRoutes } from './routes/sinking-funds.js';
import { createTemplatesRoutes } from './routes/templates.js';
import { createTransactionsRoutes, type RouteEnv } from './routes/transactions.js';
import type { AiGatewayClient, AiGatewayConfig } from './services/ai-gateway.js';
import { ApiError } from './services/ledger.js';
import type { ReceiptStore } from './services/storage.js';

export interface CreateAppOptions {
  resolveDb: (c: Context) => Promise<{ db: DbClient; cleanup?: () => Promise<void> }>;
  resolveConfig: (c: Context) => AppRuntimeConfig;
  resolveReceiptStore?: (c: Context) => ReceiptStore | null;
  resolveAiConfig?: (c: Context) => AiGatewayConfig | null;
  resolveAiClient?: (c: Context) => AiGatewayClient | null;
  getHealthMeta?: () => Record<string, unknown>;
}

const DEFAULT_ALLOWED_ORIGINS = new Set<string>([
  'https://ledgerflow-hk.pages.dev',
  'capacitor://localhost',
  'ionic://localhost',
  'https://localhost',
  'http://localhost',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:8787',
]);

const CSV_IMPORT_MAX_BYTES = 2_621_440; // 2.5 MB
const RESTORE_MAX_BYTES = 5_242_880; // 5 MB
const RECEIPT_UPLOAD_MAX_BYTES = 6_291_456; // 6 MB
const DEFAULT_API_MAX_BYTES = 524_288; // 512 KB

export function createApp(options: CreateAppOptions) {
  const app = new Hono<RouteEnv>();

  app.use(
    '/api/*',
    cors({
      origin: (origin, c) => {
        if (!origin) {
          return null;
        }
        try {
          const reqOrigin = new URL(c.req.url).origin;
          if (origin === reqOrigin) {
            return origin;
          }
        } catch {
          // ignore invalid request URL
        }
        if (DEFAULT_ALLOWED_ORIGINS.has(origin)) {
          return origin;
        }
        const cfg = options.resolveConfig(c);
        if (cfg.allowedOrigins?.includes(origin)) {
          return origin;
        }
        return null;
      },
      allowHeaders: ['Content-Type', 'Authorization'],
      allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    }),
  );

  // 全域安全標頭中介層
  app.use('/api/*', async (c, next) => {
    await next();
    c.res.headers.set('X-Content-Type-Options', 'nosniff');
    c.res.headers.set('X-Frame-Options', 'DENY');
    c.res.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
    c.res.headers.set('Permissions-Policy', 'camera=(self), microphone=(self), geolocation=()');
  });

  // 分路徑請求主體大小限制（以實際位元組計算，防禦分塊傳輸與記憶體耗盡）
  const csvImportBodyLimit = bodyLimit({
    maxSize: CSV_IMPORT_MAX_BYTES,
    onError: (c) => c.json({ error: 'CSV 匯入請求主體超過 2.5 MB 上限' }, 413),
  });
  const restoreBodyLimit = bodyLimit({
    maxSize: RESTORE_MAX_BYTES,
    onError: (c) => c.json({ error: '備份還原請求主體超過 5 MB 上限' }, 413),
  });
  const receiptBodyLimit = bodyLimit({
    maxSize: RECEIPT_UPLOAD_MAX_BYTES,
    onError: (c) => c.json({ error: '收據上傳請求主體超過 6 MB 上限' }, 413),
  });
  const defaultApiBodyLimit = bodyLimit({
    maxSize: DEFAULT_API_MAX_BYTES,
    onError: (c) => c.json({ error: '請求主體超過 512 KB 上限' }, 413),
  });

  app.use('/api/*', async (c, next) => {
    const p = c.req.path;
    if (p.startsWith('/api/data/import-csv/')) {
      return csvImportBodyLimit(c, next);
    }
    if (p.startsWith('/api/data/restore/')) {
      return restoreBodyLimit(c, next);
    }
    if (p === '/api/receipts' || p.startsWith('/api/receipts/')) {
      return receiptBodyLimit(c, next);
    }
    return defaultApiBodyLimit(c, next);
  });

  app.get('/api/health', (c) =>
    c.json({
      ok: true,
      service: 'ledgerflow-api',
      timestamp: new Date().toISOString(),
      ...(options.getHealthMeta ? options.getHealthMeta() : {}),
    }),
  );

  // 為每個 /api/* 請求注入 DbClient 並在請求結束時釋放連線（/api/health、/api/fx/*、/api/receipts/* 僅於攜帶原生裝置權杖時開啟 DB）
  app.use('/api/*', async (c, next) => {
    const p = c.req.path;
    const authHeader = c.req.header('Authorization')?.trim() ?? '';
    const hasDeviceBearer = /^Bearer\s+lf_dev_/i.test(authHeader);
    if (
      p === '/api/health' ||
      ((p.startsWith('/api/fx/') || p.startsWith('/api/receipts')) && !hasDeviceBearer)
    ) {
      await next();
      return;
    }
    const { db, cleanup } = await options.resolveDb(c);
    c.set('db', db);
    try {
      await next();
    } finally {
      if (cleanup) {
        await cleanup();
      }
    }
  });

  app.route(
    '/api/transactions',
    createTransactionsRoutes(options.resolveConfig, options.resolveReceiptStore, options.resolveDb),
  );
  app.route('/api/accounts', createAccountsRoutes(options.resolveConfig));
  app.route('/api/dashboard', createDashboardRoutes(options.resolveConfig));
  app.route('/api/ledger', createLedgerRoutes(options.resolveConfig));
  app.route('/api/settings', createSettingsRoutes(options.resolveConfig));
  app.route('/api/templates', createTemplatesRoutes(options.resolveConfig));
  app.route('/api/fx', createFxRoutes(options.resolveConfig));
  app.route(
    '/api/data',
    createDataRoutes(options.resolveConfig, options.resolveReceiptStore, options.resolveDb),
  );
  app.route(
    '/api/receipts',
    createReceiptsRoutes(options.resolveConfig, options.resolveReceiptStore),
  );
  app.route(
    '/api/ai',
    createAiRoutes(
      options.resolveConfig,
      options.resolveReceiptStore,
      options.resolveAiConfig,
      options.resolveAiClient,
    ),
  );
  app.route('/api/sinking-funds', createSinkingFundsRoutes(options.resolveConfig));
  app.route('/api/aa-receivables', createAaReceivablesRoutes(options.resolveConfig));
  app.route('/api/devices', createDevicesRoutes(options.resolveConfig));
  app.route('/api/push', createPushRoutes(options.resolveConfig));

  app.onError((err, c) => {
    if (err instanceof ApiError) {
      return c.json({ error: err.message }, err.statusCode as any);
    }
    console.error('[LedgerFlow API Error]', err);
    return c.json(
      {
        error: '伺服器內部錯誤，請稍後再試',
      },
      500,
    );
  });

  app.notFound((c) => c.json({ error: `找不到端點: ${c.req.method} ${c.req.path}` }, 404));

  return app;
}
