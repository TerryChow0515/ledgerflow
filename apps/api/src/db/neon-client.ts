import { neonConfig, Pool } from '@neondatabase/serverless';
import type { DbClient, DbExecutor, QueryResult } from './types.js';

neonConfig.poolQueryViaFetch = true;
neonConfig.fetchConnectionCache = true;

function sanitizeConnectionString(raw: string): string {
  return raw
    .trim()
    .replace(/^DATABASE_URL\s*=\s*/i, '')
    .trim()
    .replace(/^['"]+/, '')
    .replace(/['"]+$/, '')
    .trim();
}

/**
 * Cloudflare Workers 專用的 Neon Serverless PostgreSQL Client。
 * 使用 Pool + 單一連線 BEGIN / COMMIT / ROLLBACK，確保複式分錄與回滾完全具備 ACID 原子性。
 */
export function createNeonDbClient(databaseUrl: string): DbClient {
  const cleanedUrl = sanitizeConnectionString(databaseUrl);
  const pool = new Pool({ connectionString: cleanedUrl });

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

    async close(): Promise<void> {
      await pool.end();
    },
  };
}
