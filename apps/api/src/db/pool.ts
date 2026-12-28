import mysql, { type Pool, type PoolConnection, type ResultSetHeader } from 'mysql2/promise';
import { config, databaseSsl } from '../config.js';

export const pool: Pool = mysql.createPool({
  uri: config.DATABASE_URL,
  ...databaseSsl,
  connectionLimit: 12,
  timezone: 'Z',
  dateStrings: ['DATE'],
  decimalNumbers: true,
  charset: 'utf8mb4',
});
pool.on('connection', (c) => {
  // Reads after a lock must see what the previous holder just committed, so READ COMMITTED, not a snapshot.
  c.query("SET time_zone = '+00:00'");
  c.query('SET SESSION TRANSACTION ISOLATION LEVEL READ COMMITTED');
});

export type Db = Pool | PoolConnection;
type Params = (string | number | boolean | Date | null | (string | number)[])[];

export async function rows<T>(db: Db, sql: string, params: Params = []): Promise<T[]> {
  const [r] = await db.query(sql, params);
  return r as T[];
}
export async function row<T>(db: Db, sql: string, params: Params = []): Promise<T | undefined> {
  return (await rows<T>(db, sql, params))[0];
}
export async function run(db: Db, sql: string, params: Params = []): Promise<ResultSetHeader> {
  const [r] = await db.query(sql, params);
  return r as ResultSetHeader;
}

export const isDuplicate = (e: unknown, key?: string) =>
  (e as { code?: string }).code === 'ER_DUP_ENTRY' && (!key || String((e as Error).message).includes(key));

const retryable = new Set(['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT']);

/**
 * Runs `work` in one transaction: everything is saved, or nothing is.
 * If the database picks us as a deadlock victim, the whole unit is tried again.
 */
export async function transaction<T>(work: (db: PoolConnection) => Promise<T>, tries = 4): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    const db = await pool.getConnection();
    try {
      await db.beginTransaction();
      const result = await work(db);
      await db.commit();
      return result;
    } catch (e) {
      await db.rollback().catch(() => {});
      if (attempt < tries && retryable.has((e as { code?: string }).code ?? '')) {
        await new Promise((r) => setTimeout(r, 20 * attempt + Math.random() * 40));
        continue;
      }
      throw e;
    } finally {
      db.release();
    }
  }
}
