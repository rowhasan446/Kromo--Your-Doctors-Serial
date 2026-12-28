import { afterAll, beforeAll } from 'vitest';
import mysql from 'mysql2/promise';

// Every test file gets a fresh database of its own, so files can run side by side.
const base = process.env.TEST_DATABASE_URL ?? 'mysql://root@127.0.0.1:3317/';
const name = `kromo_test_${process.pid}`;
process.env.NODE_ENV = 'test';
process.env.DEMO_MODE = 'true';
process.env.DEMO_PASSWORD = 'test-password-only';
process.env.DATABASE_URL = new URL(name, base).href;

const admin = async (sql: string) => {
  const c = await mysql.createConnection(base);
  await c.query(sql);
  await c.end();
};

beforeAll(async () => {
  await admin(`DROP DATABASE IF EXISTS ${name}`);
  const { migrate } = await import('../src/db/migrate.js');
  await migrate();
  const { fixture } = await import('./helpers.js');
  await fixture();
});
afterAll(async () => {
  const { pool } = await import('../src/db/pool.js');
  await pool.end();
  await admin(`DROP DATABASE IF EXISTS ${name}`);
});
