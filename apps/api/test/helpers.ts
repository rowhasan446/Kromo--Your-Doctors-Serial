import request from 'supertest';
import { createApp } from '../src/app.js';
import { pool, row, rows, run } from '../src/db/pool.js';
import { hash, newToken } from '../src/lib/crypto.js';
import { addMinutes, clinicDate, now } from '../src/lib/time.js';

export const app = createApp();
export { pool, row, rows, run };

/** Two branches, one person in each role, two Medicine doctors and a heart doctor. */
export async function fixture() {
  await run(pool, "INSERT INTO branches (id, code, name, address, phone) VALUES (1,'AAA','Lake','x','1'), (2,'BBB','Hill','y','2')");
  await run(pool, `INSERT INTO users (id, role, name, phone, email, branch_id) VALUES
    (1,'receptionist','Desk One',NULL,'d1@t',1), (2,'receptionist','Desk Two',NULL,'d2@t',2), (3,'technician','Tech',NULL,'t1@t',1), (4,'pathologist','Path',NULL,'p1@t',1),
    (5,'manager','Boss',NULL,'m@t',NULL), (6,'doctor','Dr. One',NULL,'dr1@t',1), (7,'doctor','Dr. Two',NULL,'dr2@t',1), (8,'doctor','Dr. Heart',NULL,'dr3@t',1),
    (9,'patient','Asha','01700555001',NULL,NULL), (10,'patient','Babul','01700555002',NULL,NULL), (11,'pathologist','Path Two',NULL,'p2@t',2)`);
  await run(pool, "INSERT INTO doctors (id, user_id, specialty, fee) VALUES (1,6,'Medicine',800), (2,7,'Medicine',900), (3,8,'Cardiology',1200)");
  await run(pool, "INSERT INTO tests (id, name, tube, price, promise_minutes) VALUES (1,'Lipids','SST',1000,120)");
  await run(pool, "INSERT INTO analytes (id, test_id, name, unit, low, high, scale_max, position) VALUES (1,1,'LDL','mg/dL',40,130,220,0), (2,1,'HDL','mg/dL',40,80,100,1)");
  await patient('Asha', '01700555001');
  await patient('Babul', '01700555002');
}

export async function patient(name: string, phone: string) {
  return (await run(pool, 'INSERT INTO patients (name, name_key, phone) VALUES (?, ?, ?)', [name, name.toLowerCase(), phone])).insertId;
}
let next = 100;
/** A made-up patient with an account of their own. */
export async function newcomer() {
  const n = next++;
  const phone = `01799${String(n).padStart(6, '0')}`;
  const userId = (await run(pool, "INSERT INTO users (role, name, phone) VALUES ('patient', ?, ?)", [`Person ${n}`, phone])).insertId;
  return { phone, userId, patientId: await patient(`Person ${n}`, phone) };
}

let shift = 0;
/** A sitting that starts in the future, with slots every ten minutes. Each call uses its own hours. */
export async function sitting(doctor = 1, slots = 6, startsIn = 30 + (shift += 600)) {
  const from = addMinutes(now(), startsIn);
  return (await run(pool, 'INSERT INTO sittings (doctor_id, branch_id, room, clinic_date, starts_at, ends_at) VALUES (?, 1, ?, ?, ?, ?)', [doctor, 'R1', clinicDate(from), from, addMinutes(from, slots * 10)])).insertId;
}

export const USERS = { desk: 1, otherDesk: 2, tech: 3, path: 4, boss: 5, dr1: 6, dr2: 7, heart: 8, asha: 9, babul: 10, otherPath: 11 };
const cookies = new Map<number, string>();
async function cookie(userId: number) {
  if (!cookies.has(userId)) {
    const token = newToken();
    await run(pool, 'INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)', [hash(token), userId, addMinutes(now(), 60)]);
    cookies.set(userId, `kromo_session=${token}`);
  }
  return cookies.get(userId)!;
}
export async function as(userId: number | null, method: 'get' | 'post' | 'patch' | 'put' | 'delete', path: string, body?: object) {
  const r = request(app)[method](`/api${path}`).set('x-kromo', '1');
  if (userId) r.set('cookie', await cookie(userId));
  return body ? r.send(body) : r;
}

export async function bookAs(userId: number, patientId: number, sittingId: number, serial: number) {
  const hold = await as(null, 'post', '/holds', { sittingId, serial });
  const done = await as(userId, 'post', `/holds/${hold.body.id}/confirm`, { token: hold.body.token, patientId });
  if (done.status !== 200) throw new Error(JSON.stringify(done.body));
  return done.body.id as number;
}
export async function bookNew(sittingId: number, serial: number) {
  const p = await newcomer();
  return { ...p, id: await bookAs(p.userId, p.patientId, sittingId, serial) };
}
