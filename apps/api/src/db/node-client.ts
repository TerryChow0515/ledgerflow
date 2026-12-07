import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool as PgPool } from 'pg';
import { PGlite } from '@electric-sql/pglite';
import { getNeonPostgresEnv, loadRootEnv } from '../neon/env.js';
import type { DbClient, DbExecutor, QueryResult } from './types.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export function getSchemaSqlPath(): string {
  return path.resolve(__dirname, '../../db/schema.sql');
}

export async function loadSchemaSql(): Promise<string> {
  return readFile(getSchemaSqlPath(), 'utf-8');
}

/**
 * Node.js 專用 PostgreSQL Client（支援 Neon Lakebase Postgres 與本機 PostgreSQL）。
 * 依循 neon-postgres / neon-functions skill 最佳實踐：
 * - 控制 max 連線數（預設 5）
 * - 監聽 pool idle error 事件，避免 Neon scale-to-zero 閒置斷線導致程序崩潰
 */
export function createPgDbClient(databaseUrl: string): DbClient {
  const isLocal =
    databaseUrl.includes('localhost') ||
    databaseUrl.includes('127.0.0.1') ||
    databaseUrl.includes('sslmode=disable');

  const sslConfig = isLocal
    ? undefined
    : process.env.PG_SSL_NO_VERIFY === 'true'
      ? { rejectUnauthorized: false }
      : { rejectUnauthorized: true };

  const pool = new PgPool({
    connectionString: databaseUrl,
    max: 5,
    idleTimeoutMillis: 30_000,
    ssl: sslConfig,
  });

  pool.on('error', (err) => {
    console.warn('[LedgerFlow DB Pool] 閒置連線已重置:', err.message);
  });

  return {
    async query<T = Record<string, unknown>>(
      sql: string,
      params: unknown[] = [],
    ): Promise<QueryResult<T>> {
      const res = await pool.query(sql, params);
      return {
        rows: res.rows as T[],
        rowCount: res.rowCount ?? res.rows.length,
      };
    },

    async transaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
      const client = await pool.connect();
      const txExecutor: DbExecutor = {
        async query<R = Record<string, unknown>>(
          sql: string,
          params: unknown[] = [],
        ): Promise<QueryResult<R>> {
          const res = await client.query(sql, params);
          return {
            rows: res.rows as R[],
            rowCount: res.rowCount ?? res.rows.length,
          };
        },
      };

      try {
        await client.query('BEGIN');
        const result = await fn(txExecutor);
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    },

    async execRaw(sql: string): Promise<void> {
      await pool.query(sql);
    },

    async close(): Promise<void> {
      await pool.end();
    },
  };
}

/**
 * Node.js 本地 / 自動化測試專用的嵌入式 PostgreSQL（PGlite）。
 */
export async function createPgliteDbClient(dataDir?: string): Promise<DbClient> {
  const db = dataDir ? new PGlite(dataDir) : new PGlite();
  await db.waitReady;

  return {
    async query<T = Record<string, unknown>>(
      sql: string,
      params: unknown[] = [],
    ): Promise<QueryResult<T>> {
      const res = await db.query(sql, params);
      return {
        rows: res.rows as T[],
        rowCount: res.affectedRows ?? res.rows.length,
      };
    },

    async transaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
      return db.transaction(async (pgTx) => {
        const txExecutor: DbExecutor = {
          async query<R = Record<string, unknown>>(
            sql: string,
            params: unknown[] = [],
          ): Promise<QueryResult<R>> {
            const res = await pgTx.query(sql, params);
            return {
              rows: res.rows as R[],
              rowCount: res.affectedRows ?? res.rows.length,
            };
          },
        };
        return fn(txExecutor);
      });
    },

    async execRaw(sql: string): Promise<void> {
      await db.exec(sql);
    },

    async close(): Promise<void> {
      await db.close();
    },
  };
}

export interface NodeDbOptions {
  /**
   * 'pooled'（預設）：應用程式正常流量，使用 DATABASE_URL (-pooler)。
   * 'direct'：Schema 遷移與 DDL 操作，依 neon-postgres 規範優先使用 DATABASE_URL_UNPOOLED。
   */
  connectionMode?: 'pooled' | 'direct';
}

/**
 * 依據 .env.local / .env / 環境變數自動建立 Node.js 端 DB 連線。
 * 只要已設定 Neon DATABASE_URL（除非明確設定 FORCE_PGLITE=true），就會優先連接真實 Lakebase Postgres。
 */
export async function createNodeDbClientFromEnv(options?: NodeDbOptions): Promise<{
  db: DbClient;
  mode: 'postgres-pooled' | 'postgres-direct' | 'pglite';
}> {
  loadRootEnv();
  const forcePglite = process.env.FORCE_PGLITE === 'true';
  const neonPg = forcePglite ? null : getNeonPostgresEnv();

  if (neonPg) {
    const wantDirect = options?.connectionMode === 'direct';
    if (wantDirect && neonPg.databaseUrlUnpooled) {
      return {
        db: createPgDbClient(neonPg.databaseUrlUnpooled),
        mode: 'postgres-direct',
      };
    }
    return {
      db: createPgDbClient(neonPg.databaseUrl),
      mode: wantDirect ? 'postgres-direct' : 'postgres-pooled',
    };
  }

  const allowPglite = forcePglite || process.env.USE_PGLITE === 'true';
  if (!allowPglite) {
    throw new Error('缺少 DATABASE_URL，且未啟用 USE_PGLITE=true');
  }

  const dataDir = process.env.PGLITE_DATA_DIR
    ? path.resolve(process.cwd(), process.env.PGLITE_DATA_DIR)
    : path.resolve(__dirname, '../../../../.ledgerflow-pglite');

  const db = await createPgliteDbClient(dataDir);
  return { db, mode: 'pglite' };
}
