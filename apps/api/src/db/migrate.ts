import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';
import { config, databaseSsl } from '../config.js';

const dir = fileURLToPath(new URL('../../migrations/', import.meta.url));

/** Applies each migration file once, in order. Safe to run on every deploy. */
export async function migrate(url = config.DATABASE_URL) {
  const target = new URL(url);
  const name = target.pathname.slice(1);
  if (config.NODE_ENV !== 'production') {
    const root = new URL(url);
    root.pathname = '/';
    const c = await mysql.createConnection({ uri: root.href, ...databaseSsl });
    await c.query(`CREATE DATABASE IF NOT EXISTS \`${name}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    await c.end();
  }
  const db = await mysql.createConnection({ uri: url, multipleStatements: true, ...databaseSsl });
  try {
    await db.query("SELECT GET_LOCK('kromo_migrate', 60)");
    await db.query('CREATE TABLE IF NOT EXISTS migrations (name VARCHAR(100) PRIMARY KEY, applied_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP)');
    const [done] = await db.query('SELECT name FROM migrations');
    const applied = new Set((done as { name: string }[]).map((r) => r.name));
    for (const file of (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort()) {
      if (applied.has(file)) continue;
      await db.query(await readFile(dir + file, 'utf8'));
      await db.query('INSERT INTO migrations (name) VALUES (?)', [file]);
      console.log(`Applied ${file}`);
    }
  } finally {
    await db.end();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await migrate();
  console.log('Database is up to date.');
}
