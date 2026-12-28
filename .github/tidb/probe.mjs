// Says which MySQL guarantees Kromo leans on also hold on TiDB. Results become notes on the GitHub run.
import mysql from '../../apps/api/node_modules/mysql2/promise.js';
const url = process.env.PROBE_URL;
const open = () => mysql.createConnection(url);
const said = (k, v) => console.log(`::notice title=${k}::${String(v).replace(/\r?\n/g, ' ')}`);
const attempt = async (f) => { try { return await f(); } catch (e) { return `error ${e.code ?? ''} ${e.message}`; } };
const a = await open(), b = await open();
await a.query('CREATE DATABASE IF NOT EXISTS probe'); await a.query('USE probe'); await b.query('USE probe');
said('version', (await a.query('SELECT VERSION() v'))[0][0].v);
await a.query('CREATE TABLE p (id INT PRIMARY KEY)');
await a.query('CREATE TABLE c (id INT PRIMARY KEY, p INT NOT NULL, n INT NOT NULL, FOREIGN KEY (p) REFERENCES p(id), CONSTRAINT positive CHECK (n > 0))');
await a.query('INSERT INTO p VALUES (1)');
said('foreign key stops a bad row', await attempt(async () => { await a.query('INSERT INTO c VALUES (1, 99, 1)'); return 'NO, it was saved'; }));
said('check stops a bad row', await attempt(async () => { await a.query('INSERT INTO c VALUES (2, 1, -5)'); return 'NO, it was saved'; }));
const lock = async (c) => (await c.query("SELECT GET_LOCK('k', 0) ok"))[0][0].ok;
said('GET_LOCK first, second', await attempt(async () => `${await lock(a)}, ${await lock(b)}`));
for (const c of [a, b]) { await c.query('SET SESSION TRANSACTION ISOLATION LEVEL READ COMMITTED'); await c.beginTransaction(); }
await a.query('SELECT * FROM p WHERE id = 1 FOR UPDATE');
let through = false;
const waiting = b.query('SELECT * FROM p WHERE id = 1 FOR UPDATE').then(() => { through = true; });
await new Promise((r) => setTimeout(r, 700));
said('row lock makes the second wait', !through);
await a.commit(); await waiting; await b.commit();
await a.end(); await b.end();
