import type { PoolConnection } from 'mysql2/promise';
import { publish } from '../lib/live.js';
import { addMinutes, clinicDate, MINUTE, now } from '../lib/time.js';
import { pool, row, rows, run, transaction, type Db } from './pool.js';

/** Fictional activity for demos. Nothing here runs unless DEMO_MODE is on or the seed is run. */

export function dice(seed: number) {
  let s = seed;
  return () => { s = (s * 1664525 + 1013904223) % 4294967296; return s / 4294967296; };
}

interface Slot { serial: number; status: 'done' | 'with_doctor' | 'waiting' | 'stepped_out' | 'booked' | 'no_show' }
interface Target { id: number; doctor_id: number; branch_id: number; starts_at: Date; ends_at: Date; slot_minutes: number; fee: number; doctor: string; lane: number }

/** Lays out a believable queue: seen, in the room, waiting, stepped out, not arrived. */
function liveQueue(slots: number, current: number, lane: number, rand: () => number): Slot[] {
  const out: Slot[] = [];
  // Lane 2 keeps its later half open, so there is somewhere to move a colleague's patients.
  const last = lane === 2 ? Math.min(slots, current + 3) : slots - 1;
  for (let serial = 1; serial <= last; serial++) {
    const mine = lane === 0 && serial === current + 3;
    if (serial !== current && !mine && rand() < (serial < current ? 0.16 : 0.34)) continue;
    const status = serial < current ? (rand() < 0.06 ? 'no_show' : 'done') : serial === current ? 'with_doctor' : mine ? 'waiting' : serial <= current + 4 ? (rand() < 0.15 ? 'stepped_out' : 'waiting') : 'booked';
    out.push({ serial, status });
  }
  return out;
}

export async function fill(db: Db, s: Target, mode: 'past' | 'live' | 'future', rand: () => number) {
  const count = Math.floor((s.ends_at.getTime() - s.starts_at.getTime()) / MINUTE / s.slot_minutes);
  const current = mode === 'live' ? Math.min(count - 4, Math.max(0, Math.floor((now().getTime() - s.starts_at.getTime()) / MINUTE / s.slot_minutes))) : 0;
  const queue: Slot[] = mode === 'live' && current > 0 ? liveQueue(count, current, s.lane, rand)
    : Array.from({ length: count }, (_, i) => i + 1).filter(() => rand() < (mode === 'past' ? 0.8 : 0.35)).map((serial) => ({ serial, status: mode === 'past' ? (rand() < 0.06 ? 'no_show' : 'done') : 'booked' }));
  if (!queue.length) return;

  const star = (await row<{ id: number }>(db, "SELECT id FROM patients WHERE phone = '01700555018' ORDER BY id LIMIT 1"))!.id;
  const pool = (await rows<{ id: number }>(db, "SELECT id FROM patients WHERE phone <> '01700555018' ORDER BY id")).map((p) => p.id);
  // Each lane draws from its own stretch of patients, so nobody is in two rooms at once.
  const start = Math.floor((s.lane * pool.length) / 7);
  const slow = [1, 2.1, 1.25][s.branch_id - 1] ?? 1;
  const appts = queue.map((q, i) => {
    const at = addMinutes(s.starts_at, (q.serial - 1) * s.slot_minutes);
    // Only in a queue that is already moving. Before a sitting starts, keepMoving finds them a place later.
    const patient = mode === 'live' && current > 0 && s.lane === 0 && q.serial === current + 3 ? star : pool[(start + i) % pool.length]!;
    const wait = (9 + rand() * 10 + (Math.abs(12 - (at.getUTCHours() + 6)) < 3 ? 6 : 0)) * slow;
    const early = 6 + rand() * 10;
    const seen = q.status === 'done' || q.status === 'with_doctor';
    const here = seen || q.status === 'waiting' || q.status === 'stepped_out';
    const arrived = here ? (at > now() ? addMinutes(now(), -early) : addMinutes(at, -early)) : null;
    let called = seen ? addMinutes(arrived!, wait) : null;
    if (called && mode === 'live' && called > now()) called = addMinutes(now(), -3);
    if (q.status === 'with_doctor') called = addMinutes(now(), -3);
    const finished = q.status === 'done' ? addMinutes(called!, 6 + rand() * 5) : null;
    return { ...q, at, patient, arrived, called, finished: finished && finished > now() ? now() : finished };
  });
  await db.query('INSERT INTO appointments (sitting_id, patient_id, serial, slot_at, status, source, arrived_at, called_at, finished_at) VALUES ?',
    [appts.map((a) => [s.id, a.patient, a.serial, a.at, a.status, rand() < 0.6 ? 'online' : 'desk', a.arrived, a.called, a.finished])]);
  if (mode !== 'future' && current >= 0) await run(db, 'UPDATE sittings SET started_at = ? WHERE id = ?', [mode === 'live' && !current ? null : addMinutes(s.starts_at, 12), s.id]);

  const made = await rows<{ id: number; patient_id: number; status: string; slot_at: Date }>(db, 'SELECT id, patient_id, status, slot_at FROM appointments WHERE sitting_id = ? ORDER BY serial', [s.id]);
  const bills = made.filter((a) => a.status !== 'no_show').map((a) => {
    const roll = rand();
    const paid = a.patient_id === star && mode === 'live' ? 500 : a.status === 'done' ? (roll < 0.86 ? s.fee : roll < 0.95 ? Math.round(s.fee / 200) * 100 : 0) : roll < 0.45 ? s.fee : 0;
    return { a, paid, at: a.slot_at > now() ? now() : a.slot_at };
  });
  await db.query('INSERT INTO invoices (patient_id, branch_id, appointment_id, total, paid, created_at) VALUES ?', [bills.map((b) => [b.a.patient_id, s.branch_id, b.a.id, s.fee, b.paid, b.at])]);
  const invoices = await rows<{ id: number; appointment_id: number }>(db, 'SELECT id, appointment_id FROM invoices WHERE appointment_id IN (?)', [bills.map((b) => b.a.id)]);
  const invoiceOf = new Map(invoices.map((i) => [i.appointment_id, i.id]));
  await db.query('INSERT INTO invoice_items (invoice_id, description, amount) VALUES ?', [bills.map((b) => [invoiceOf.get(b.a.id), `Consultation, ${s.doctor}`, s.fee])]);
  const desk = (await row<{ id: number }>(db, "SELECT id FROM users WHERE role = 'receptionist' AND branch_id = ? LIMIT 1", [s.branch_id]))!.id;
  const paid = bills.filter((b) => b.paid > 0);
  if (paid.length) await db.query('INSERT INTO payments (invoice_id, kind, amount, method, request_key, taken_by, created_at) VALUES ?',
    [paid.map((b) => [invoiceOf.get(b.a.id), 'payment', b.paid, ['cash', 'cash', 'mobile', 'card'][Math.floor(rand() * 4)], `demo-${b.a.id}`, desk, b.at])]);
}

export const TARGET = `SELECT s.id, s.doctor_id, s.branch_id, s.starts_at, s.ends_at, d.slot_minutes, d.fee, u.name AS doctor, d.id - 1 AS lane
  FROM sittings s JOIN doctors d ON d.id = s.doctor_id JOIN users u ON u.id = d.user_id`;

/** Keeps every demo doctor's room busy whatever the hour, and the lab bench stocked. */
export async function rollDemo() {
  const t = now();
  const doctors = await rows<{ id: number; branch_id: number; room: string }>(pool, 'SELECT d.id, MIN(c.branch_id) AS branch_id, MIN(c.room) AS room FROM doctors d JOIN schedules c ON c.doctor_id = d.id GROUP BY d.id ORDER BY d.id');
  for (const d of doctors) {
    await transaction(async (db: PoolConnection) => {
      let s = await row<Target & { n: number }>(db, `${TARGET} WHERE s.doctor_id = ? AND s.starts_at <= ? AND s.ends_at >= ? ORDER BY s.starts_at LIMIT 1`, [d.id, addMinutes(t, 10), addMinutes(t, 60)]);
      if (!s) {
        const before = await row<{ at: Date | null }>(db, 'SELECT MAX(ends_at) AS at FROM sittings WHERE doctor_id = ? AND starts_at <= ?', [d.id, t]);
        const after = await row<{ at: Date | null }>(db, 'SELECT MIN(starts_at) AS at FROM sittings WHERE doctor_id = ? AND starts_at > ?', [d.id, t]);
        const half = new Date(Math.floor(t.getTime() / (30 * MINUTE)) * 30 * MINUTE);
        const from = new Date(Math.max(addMinutes(half, -90).getTime(), before?.at?.getTime() ?? 0));
        const to = new Date(Math.min(addMinutes(from, 240).getTime(), after?.at?.getTime() ?? Infinity));
        if (to.getTime() - t.getTime() < 60 * MINUTE) return;
        const r = await run(db, 'INSERT INTO sittings (doctor_id, branch_id, room, clinic_date, starts_at, ends_at) VALUES (?, ?, ?, ?, ?, ?)', [d.id, d.branch_id, d.room, clinicDate(from), from, to]);
        s = await row<Target & { n: number }>(db, `${TARGET} WHERE s.id = ?`, [r.insertId]);
      }
      const used = await row<{ n: number }>(db, "SELECT COUNT(*) AS n FROM appointments WHERE sitting_id = ? AND status NOT IN ('held','cancelled')", [s!.id]);
      if (!used!.n) await fill(db, s!, 'live', dice(d.id * 7919 + Math.floor(t.getTime() / 3_600_000)));
    });
  }
  await moveQueues(t);
  await stockLab();
}

/** Every sitting in progress, including one in its last hour, when the next is already prepared. */
export async function moveQueues(t = now()) {
  for (const s of await rows<Target>(pool, `${TARGET} WHERE s.starts_at <= ? AND s.ends_at > ?`, [t, t])) {
    if (await transaction((db) => keepMoving(db, s, t))) publish({ topic: 'sitting', id: s.id });
  }
}

const STAR = '01700555018';
const MADE_UP = `patient_id IN (SELECT id FROM patients WHERE phone LIKE '01700555%' AND phone <> '${STAR}')`;

/**
 * Plays the part of the clinic while a demo sitting runs: made-up patients arrive, and the doctor calls one every
 * 12 minutes. The demo patient always gets a place in the first doctor's queue. It never calls the demo patient or
 * anyone a visitor booked; that is left to whoever is trying the app. Returns whether anything changed.
 */
export async function keepMoving(db: Db, s: Target, t = now()) {
  const open = await row<{ closes_at: Date }>(db, "SELECT COALESCE(leaves_at, ends_at) AS closes_at FROM sittings WHERE id = ? AND status = 'scheduled' FOR UPDATE", [s.id]);
  if (!open || s.starts_at > t || open.closes_at <= t) return false;
  const queue = () => rows<{ id: number; serial: number; status: string; called_at: Date | null; phone: string }>(db,
    "SELECT a.id, a.serial, a.status, a.called_at, p.phone FROM appointments a LEFT JOIN patients p ON p.id = a.patient_id WHERE a.sitting_id = ? AND a.status <> 'cancelled' ORDER BY a.serial", [s.id]);
  let changed = 0;

  const seenBefore = addMinutes(t, -30), slow = [1, 2.1, 1.25][s.branch_id - 1] ?? 1, wait = Math.round(4 + 8 * slow);
  const inside = (await queue()).find((a) => a.status === 'with_doctor');
  const busy = inside && (inside.called_at! > addMinutes(t, -12) || (await row(db, 'SELECT appointment_id FROM visits WHERE appointment_id = ? AND updated_at > ?', [inside.id, addMinutes(t, -5)])));
  if (!busy) {
    // After a quiet spell (a free server sleeps when nobody visits), everyone long past their time has been seen.
    changed += (await run(db, `UPDATE appointments SET status = 'done', arrived_at = COALESCE(arrived_at, slot_at - INTERVAL 8 MINUTE), called_at = slot_at + INTERVAL ? MINUTE, finished_at = slot_at + INTERVAL ? MINUTE, version = version + 1
      WHERE sitting_id = ? AND status IN ('booked','waiting','stepped_out') AND slot_at < ? AND ${MADE_UP}`, [wait, wait + 8, s.id, seenBefore])).affectedRows;
  }
  changed += (await run(db, `UPDATE appointments SET status = 'waiting', arrived_at = LEAST(?, slot_at - INTERVAL 8 MINUTE), version = version + 1 WHERE sitting_id = ? AND status = 'booked' AND slot_at < ? AND ${MADE_UP}`,
    [t, s.id, new Date(Math.min(addMinutes(t, 25).getTime(), open.closes_at.getTime()))])).affectedRows;
  const next = (await queue()).find((a) => a.status === 'waiting');
  if (!busy && next?.phone.startsWith('01700555') && next.phone !== STAR) {
    if (inside) await run(db, "UPDATE appointments SET status = 'done', finished_at = ?, version = version + 1 WHERE id = ?", [t, inside.id]);
    await run(db, "UPDATE appointments SET status = 'with_doctor', called_at = ?, version = version + 1 WHERE id = ?", [t, next.id]);
    await run(db, 'UPDATE sittings SET started_at = COALESCE(started_at, ?) WHERE id = ?', [t, s.id]);
    changed++;
  }
  if (s.lane === 0 && (await seatStar(db, s, await queue(), open.closes_at, t))) changed++;
  return changed > 0;
}

/** Puts the demo patient, or a relative once they have been seen, a few places behind whoever is inside. */
async function seatStar(db: Db, s: Target, queue: { serial: number; status: string }[], until: Date, t: Date) {
  const family = await rows<{ id: number; status: string | null; finished_at: Date | null }>(db,
    'SELECT p.id, a.status, a.finished_at FROM patients p LEFT JOIN appointments a ON a.patient_id = p.id AND a.sitting_id = ? WHERE p.phone = ? ORDER BY p.id', [s.id, STAR]);
  // Someone who cancelled meant it, and someone just seen should get to read that their visit is finished.
  if (family.some((f) => f.status && (!['done', 'no_show'].includes(f.status) || (f.finished_at && f.finished_at > addMinutes(t, -10))))) return false;
  const who = family.find((f) => !f.status);
  if (!who) return false;
  const inside = queue.find((a) => a.status === 'with_doctor')?.serial ?? 0;
  const after = queue.filter((a) => a.status === 'waiting' && a.serial > inside).slice(0, 2).at(-1)?.serial ?? inside;
  const taken = new Set(queue.map((a) => a.serial)), last = Math.floor((until.getTime() - s.starts_at.getTime()) / MINUTE / s.slot_minutes);
  let serial = after + 1;
  while (taken.has(serial)) serial++;
  if (serial > last) return false;
  // A place left over from a sitting that is over would hide the new one.
  await run(db, "UPDATE appointments a JOIN patients p ON p.id = a.patient_id JOIN sittings o ON o.id = a.sitting_id SET a.status = 'done', a.finished_at = o.ends_at, a.version = a.version + 1 WHERE p.phone = ? AND o.ends_at <= ? AND a.status IN ('booked','waiting','stepped_out','with_doctor')", [STAR, t]);
  const at = addMinutes(s.starts_at, (serial - 1) * s.slot_minutes);
  const a = await run(db, "INSERT INTO appointments (sitting_id, patient_id, serial, slot_at, status, arrived_at) VALUES (?, ?, ?, ?, 'waiting', ?)", [s.id, who.id, serial, at, addMinutes(t, -5)]);
  const bill = await run(db, 'INSERT INTO invoices (patient_id, branch_id, appointment_id, total) VALUES (?, ?, ?, ?)', [who.id, s.branch_id, a.insertId, s.fee]);
  await run(db, 'INSERT INTO invoice_items (invoice_id, description, amount) VALUES (?, ?, ?)', [bill.insertId, `Consultation, ${s.doctor}`, s.fee]);
  return true;
}

/** Tops up the first branch's bench when fewer than five samples are open. */
export async function stockLab() {
  await transaction(async (db) => {
    const open = await row<{ n: number }>(db, "SELECT COUNT(*) AS n FROM samples WHERE branch_id = 1 AND status IN ('ordered','collected','testing','review')");
    if (open!.n >= 5) return;
    const tests = await rows<{ id: number; name: string; price: number; promise_minutes: number }>(db, 'SELECT * FROM tests');
    const people = await rows<{ id: number }>(db, 'SELECT id FROM patients ORDER BY RAND() LIMIT 9');
    const staff = await rows<{ id: number; role: string; email: string }>(db, "SELECT id, role, email FROM users WHERE branch_id = 1 AND role IN ('technician','receptionist') ORDER BY id");
    const tech = staff.filter((u) => u.role === 'technician').map((u) => u.id);
    const desk = staff.find((u) => u.role === 'receptionist')!.id;
    const plan: ['ordered' | 'collected' | 'testing' | 'review', string, number][] = [
      ['review', 'Lipid profile', 25], ['review', 'Electrolytes', -40], ['testing', 'Blood count', 15], ['testing', 'Fasting glucose', -50], ['testing', 'Lipid profile', -70],
      ['collected', 'Blood count', -80], ['collected', 'Clotting (PT/INR)', -95], ['collected', 'Thyroid (TSH)', -160], ['ordered', 'Blood count', 0],
    ];
    for (const [i, [status, name, late]] of plan.entries()) {
      const test = tests.find((t) => t.name === name)!;
      const p = people[i]!.id;
      const bill = await run(db, 'INSERT INTO invoices (patient_id, branch_id, total, paid) VALUES (?, 1, ?, ?)', [p, test.price, i % 3 ? test.price : 0]);
      await run(db, 'INSERT INTO invoice_items (invoice_id, description, amount) VALUES (?, ?, ?)', [bill.insertId, test.name, test.price]);
      if (i % 3) await run(db, "INSERT INTO payments (invoice_id, kind, amount, method, request_key, taken_by) VALUES (?, 'payment', ?, 'cash', ?, ?)", [bill.insertId, test.price, `demo-lab-${bill.insertId}`, desk]);
      const promised = status === 'ordered' ? null : addMinutes(now(), -late);
      const s = await run(db, 'INSERT INTO samples (patient_id, branch_id, test_id, invoice_id, ordered_by, status, collected_at, promised_at, tested_by) VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?)',
        [p, test.id, bill.insertId, desk, status, promised && addMinutes(promised, -test.promise_minutes), promised, status === 'testing' || status === 'review' ? tech[i % tech.length]! : null]);
      if (status === 'review') await addResults(db, s.insertId, test.id, tech[i % tech.length]!, dice(s.insertId));
    }
  });
}

export async function addResults(db: Db, sampleId: number, testId: number, by: number, rand: () => number, given?: number[], at = now()) {
  const analytes = await rows<{ id: number; low: number; high: number }>(db, 'SELECT id, low, high FROM analytes WHERE test_id = ? ORDER BY position', [testId]);
  await db.query('INSERT INTO results (sample_id, revision, analyte_id, value, entered_by, entered_at) VALUES ?',
    [analytes.map((a, i) => [sampleId, 1, a.id, given?.[i] ?? Math.round((a.low + (a.high - a.low) * (0.1 + rand() * 1.05)) * 10) / 10, by, at])]);
  await run(db, 'UPDATE samples SET revision = 1 WHERE id = ?', [sampleId]);
}
