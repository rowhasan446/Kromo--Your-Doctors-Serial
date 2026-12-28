import { z } from 'zod';
import { isDuplicate, pool, row, rows, run, transaction, type Db } from '../db/pool.js';
import { audit } from '../lib/audit.js';
import { branchFor, inBranch } from '../lib/auth.js';
import { conflict, forbidden, invalid } from '../lib/errors.js';
import { listen, publish } from '../lib/live.js';
import { queueText } from '../lib/messages.js';
import { id, idParam, route } from '../lib/route.js';
import { addMinutes, clinicDate, MINUTE, now, sayDay, sayTime } from '../lib/time.js';
import { mayManage, openInvoice, openSlots, placePatient } from './booking.js';
import { getSitting, lastSlotBefore, lockAppointment, lockSitting, reason, SITTING_SQL, type Appointment, type Sitting } from './shared.js';

type Queued = Pick<Appointment, 'id' | 'serial' | 'slot_at' | 'status' | 'called_at'> & { finished_at: Date | null };

/** How long this doctor is really taking per patient today, once there are enough visits to tell. */
export function paceOf(queue: Queued[], slotMinutes: number) {
  const took = queue.filter((q) => q.status === 'done' && q.called_at && q.finished_at).map((q) => (q.finished_at!.getTime() - q.called_at!.getTime()) / MINUTE);
  if (took.length < 3) return slotMinutes;
  const recent = took.slice(-8);
  return Math.min(30, Math.max(4, recent.reduce((a, b) => a + b, 0) / recent.length));
}

/** Who is before this patient, and about when they'll go in. */
export function placeInQueue(queue: Queued[], mine: Queued, s: Pick<Sitting, 'starts_at' | 'slot_minutes'>, at = now()) {
  const pace = paceOf(queue, s.slot_minutes);
  const current = queue.find((q) => q.status === 'with_doctor');
  // Someone who hasn't arrived 15 minutes after their time no longer counts as being ahead.
  const before = queue.filter((q) => q.serial < mine.serial && (q.status === 'waiting' || q.status === 'stepped_out' || (q.status === 'booked' && addMinutes(q.slot_at, 15) > at)));
  const ahead = before.length + (current && current.id !== mine.id ? 1 : 0);
  const left = current?.called_at ? Math.max(1, pace - (at.getTime() - current.called_at.getTime()) / MINUTE) : 0;
  const base = s.starts_at > at ? s.starts_at : at;
  const soonest = addMinutes(base, left + before.length * pace);
  return { serving: current?.serial ?? null, ahead, expectedAt: soonest > mine.slot_at ? soonest : mine.slot_at, before: before.map((b) => b.serial) };
}

const queueOf = (db: Db, sittingId: number) => rows<Queued>(db, "SELECT id, serial, slot_at, status, called_at, finished_at FROM appointments WHERE sitting_id = ? AND status NOT IN ('held','cancelled') ORDER BY serial", [sittingId]);

route({ method: 'get', path: '/events', tag: 'Queue', summary: 'Live stream of what changed (server-sent events)', access: 'anyone', handler: async ({ req, res, user }) => listen(req, res, user) });

route({
  method: 'get', path: '/me/appointments', tag: 'Queue', summary: "The signed-in family's appointments", access: ['patient'],
  handler: ({ user }) => rows(pool, `SELECT a.id, a.serial, a.slot_at AS slotAt, a.status, p.name AS patient, u.name AS doctor, d.specialty, b.name AS branch, s.room, s.status = 'cancelled' OR a.slot_at >= COALESCE(s.leaves_at, s.ends_at) AS needsNewTime
    FROM appointments a JOIN patients p ON p.id = a.patient_id JOIN sittings s ON s.id = a.sitting_id JOIN doctors d ON d.id = s.doctor_id JOIN users u ON u.id = d.user_id JOIN branches b ON b.id = s.branch_id
    WHERE p.phone = ? AND a.status <> 'cancelled' ORDER BY a.status IN ('done','no_show'), a.slot_at LIMIT 30`, [user.phone]),
});

route({
  method: 'get', path: '/appointments/:id/queue', tag: 'Queue', summary: "One patient's place in the queue", access: ['patient', 'receptionist'], params: idParam,
  handler: async ({ params, user }) => {
    const a = await row<Appointment & { patient: string }>(pool, 'SELECT a.*, p.name AS patient FROM appointments a LEFT JOIN patients p ON p.id = a.patient_id WHERE a.id = ?', [params.id]);
    const s = await getSitting(pool, a?.sitting_id ?? 0);
    await mayManage(pool, user, a!, s);
    const queue = await queueOf(pool, s.id);
    const mine = queue.find((q) => q.id === a!.id);
    const paid = await row<{ due: number }>(pool, 'SELECT total - discount - paid + refunded AS due FROM invoices WHERE appointment_id = ?', [a!.id]);
    return {
      id: a!.id, sittingId: s.id, serial: a!.serial, status: a!.status, slotAt: a!.slot_at, patient: a!.patient, doctor: s.doctor, specialty: s.specialty, branch: s.branch, room: s.room,
      startsAt: s.starts_at, started: !!s.started_at, due: paid?.due ?? 0,
      needsNewTime: ['booked', 'waiting', 'stepped_out'].includes(a!.status) && (s.status === 'cancelled' || a!.slot_at >= lastSlotBefore(s)),
      // Other patients appear only as numbers.
      line: queue.filter((q) => !['done', 'no_show'].includes(q.status)).map((q) => q.serial),
      ...(mine ? placeInQueue(queue, mine, s) : { serving: null, ahead: 0, expectedAt: a!.slot_at, before: [] }),
    };
  },
});

const moves = {
  'check-in': { from: ['booked', 'no_show'], to: 'waiting', roles: ['receptionist'], summary: 'Mark a patient as arrived', said: 'checked in' },
  'step-out': { from: ['waiting'], to: 'stepped_out', roles: ['patient', 'receptionist'], summary: 'Keep the place while the patient steps out', said: 'stepped out' },
  'step-in': { from: ['stepped_out'], to: 'waiting', roles: ['patient', 'receptionist'], summary: 'The patient is back', said: 'came back' },
  'no-show': { from: ['booked', 'stepped_out'], to: 'no_show', roles: ['receptionist'], summary: "Mark a patient who didn't come", said: 'marked as not come' },
} as const;
for (const [name, m] of Object.entries(moves)) {
  route({
    method: 'post', path: `/appointments/:id/${name}`, tag: 'Queue', summary: m.summary, access: m.roles as readonly ('patient' | 'receptionist')[], params: idParam,
    handler: async ({ params, user }) => {
      const sittingId = await transaction(async (db) => {
        const { a, sitting } = await lockAppointment(db, params.id);
        await mayManage(db, user, a, sitting);
        if (a.status === m.to) return sitting.id; // pressed twice
        if (!(m.from as readonly string[]).includes(a.status)) throw conflict('queue_moved', 'The queue has moved on. Here is where it is now.');
        await run(db, 'UPDATE appointments SET status = ?, arrived_at = IF(? = \'waiting\', COALESCE(arrived_at, ?), arrived_at), version = version + 1 WHERE id = ?', [m.to, m.to, now(), a.id]);
        await audit(db, user, { action: m.said, entity: 'appointment', id: a.id, branchId: sitting.branch_id, before: { status: a.status }, after: { status: m.to } });
        return sitting.id;
      });
      publish({ topic: 'sitting', id: sittingId });
    },
  });
}

/** Texts anyone who now has two or fewer people before them. Each patient gets it once. */
async function warnWhoIsNear(db: Db, s: Sitting) {
  const queue = await queueOf(db, s.id);
  for (const q of queue.filter((x) => ['waiting', 'stepped_out'].includes(x.status)).slice(0, 3)) {
    const { ahead } = placeInQueue(queue, q, s);
    if (ahead > 2) continue;
    const p = (await row<{ phone: string }>(db, 'SELECT p.phone FROM appointments a JOIN patients p ON p.id = a.patient_id WHERE a.id = ?', [q.id]))!;
    await queueText(db, p.phone, `Serial ${q.serial}: ${ahead ? `${ahead} before you` : 'you are next'} for ${s.doctor}. ${q.status === 'stepped_out' ? 'Please come back to' : 'Please wait by'} room ${s.room}.`, `near:${q.id}`);
  }
}

route({
  method: 'post', path: '/sittings/:id/next', tag: 'Queue', summary: 'Finish the current visit and call the next patient', access: ['doctor', 'receptionist'], params: idParam,
  // The caller says who they think is in the room. If two people press at once, the second is told instead of skipping a patient.
  body: z.object({ current: id.nullable(), call: id.optional() }),
  handler: async ({ params, body, user }) => {
    const called = await transaction(async (db) => {
      const s = await lockSitting(db, params.id);
      if (user.role === 'doctor' ? s.doctor_user_id !== user.id : s.branch_id !== user.branchId) throw forbidden('That is another doctor\'s queue.');
      const queue = await queueOf(db, s.id);
      const current = queue.find((q) => q.status === 'with_doctor');
      if ((current?.id ?? null) !== body.current) throw conflict('queue_moved', 'The queue has already moved on. Here is where it is now.');
      const next = body.call ? queue.find((q) => q.id === body.call && q.status === 'waiting') : queue.find((q) => q.status === 'waiting');
      if (body.call && !next) throw conflict('not_waiting', "That patient isn't in the waiting room.");
      if (current) await run(db, "UPDATE appointments SET status = 'done', finished_at = ?, version = version + 1 WHERE id = ?", [now(), current.id]);
      if (next) await run(db, "UPDATE appointments SET status = 'with_doctor', called_at = ?, version = version + 1 WHERE id = ?", [now(), next.id]);
      if (!s.started_at) await run(db, 'UPDATE sittings SET started_at = ? WHERE id = ?', [now(), s.id]);
      await warnWhoIsNear(db, s);
      return next ? { id: next.id, serial: next.serial } : null;
    });
    publish({ topic: 'sitting', id: params.id });
    return { called };
  },
});

interface BoardRow { id: number; sitting_id: number; serial: number; slot_at: Date; status: string; patient_id: number; name: string; code: string; phone: string; invoice_id: number; total: number; discount: number; paid: number; refunded: number }

route({
  method: 'get', path: '/desk/board', tag: 'Queue', summary: "Today's sittings at a branch, with every serial", access: ['receptionist', 'manager'], query: z.object({ branchId: id.optional() }),
  handler: async ({ query, user }) => {
    const branchId = branchFor(user, query.branchId);
    const t = now();
    const sittings = await rows<Sitting>(pool, `${SITTING_SQL} WHERE s.branch_id = ? AND (s.clinic_date = ? OR (s.starts_at <= ? AND s.ends_at >= ?)) ORDER BY s.starts_at, s.id`, [branchId, clinicDate(t), t, t]);
    const people = sittings.length ? await rows<BoardRow>(pool, `SELECT a.id, a.sitting_id, a.serial, a.slot_at, a.status, p.id AS patient_id, p.name, p.code, p.phone,
        i.id AS invoice_id, i.total, i.discount, i.paid, i.refunded
      FROM appointments a JOIN patients p ON p.id = a.patient_id LEFT JOIN invoices i ON i.appointment_id = a.id
      WHERE a.sitting_id IN (?) AND a.status NOT IN ('held','cancelled') ORDER BY a.serial`, [sittings.map((s) => s.id)]) : [];
    return {
      now: t,
      sittings: sittings.map((s) => ({
        id: s.id, doctor: s.doctor, specialty: s.specialty, room: s.room, startsAt: s.starts_at, endsAt: s.ends_at, leavesAt: s.leaves_at, cancelled: s.status === 'cancelled', reason: s.change_reason, slotMinutes: s.slot_minutes,
        appointments: people.filter((p) => p.sitting_id === s.id).map((p) => ({
          id: p.id, serial: p.serial, at: p.slot_at, status: p.status, needsNewTime: affectedBy(s, p),
          patient: { id: p.patient_id, name: p.name, code: p.code, phone: p.phone },
          invoice: p.invoice_id ? { id: p.invoice_id, total: p.total, discount: p.discount, paid: p.paid, refunded: p.refunded, due: p.total - p.discount - p.paid + p.refunded } : null,
        })),
      })),
    };
  },
});

route({
  method: 'post', path: '/sittings/:id/walk-in', tag: 'Queue', summary: 'Give a walk-in patient the next open serial', access: ['receptionist'], params: idParam, body: z.object({ patientId: id }),
  handler: async ({ params, body, user }) => {
    const added = await transaction(async (db) => {
      const s = await lockSitting(db, params.id);
      inBranch(user, s.branch_id);
      await run(db, "DELETE FROM appointments WHERE sitting_id = ? AND status = 'held' AND hold_expires_at <= ?", [s.id, now()]);
      const slot = (await openSlots(db, s))[0];
      if (!slot) throw conflict('sitting_full', `${s.doctor} has no open time left in this sitting.`);
      const r = await run(db, "INSERT INTO appointments (sitting_id, serial, slot_at, status, source) VALUES (?, ?, ?, 'held', 'desk')", [s.id, slot.serial, slot.at]);
      await placePatient(db, r.insertId, body.patientId, slot.at, 'waiting', slot.serial);
      await openInvoice(db, { id: r.insertId, patientId: body.patientId }, s);
      await audit(db, user, { action: 'added walk-in', entity: 'appointment', id: r.insertId, branchId: s.branch_id, after: { doctor: s.doctor, serial: slot.serial } });
      return { id: r.insertId, serial: slot.serial, at: slot.at };
    });
    publish({ topic: 'sitting', id: params.id });
    return added;
  },
});

/* ---------- When a doctor's schedule changes ---------- */

const affectedBy = (s: Sitting, a: { status: string; slot_at: Date }) =>
  ['booked', 'waiting', 'stepped_out'].includes(a.status) && (s.status === 'cancelled' || (!!s.leaves_at && a.slot_at >= s.leaves_at));

const affected = (db: Db, s: Sitting) => rows<{ id: number; patient_id: number; serial: number; slot_at: Date; phone: string; name: string; status: string }>(db, `SELECT a.id, a.patient_id, a.serial, a.slot_at, a.status, p.phone, p.name
  FROM appointments a JOIN patients p ON p.id = a.patient_id WHERE a.sitting_id = ? AND a.status IN ('booked','waiting','stepped_out') AND (? OR a.slot_at >= ?) ORDER BY a.slot_at`,
  [s.id, s.status === 'cancelled', lastSlotBefore(s)]);

route({
  method: 'post', path: '/sittings/:id/change', tag: 'Schedule', summary: 'The doctor leaves early or cannot come', access: ['receptionist', 'doctor'], params: idParam,
  body: z.object({ leavesAt: z.iso.datetime().nullable().describe('When the doctor leaves. Null means the whole sitting is cancelled.'), reason }),
  handler: async ({ params, body, user }) => {
    const n = await transaction(async (db) => {
      const s = await lockSitting(db, params.id);
      if (user.role === 'doctor' ? s.doctor_user_id !== user.id : s.branch_id !== user.branchId) throw forbidden();
      const leaves = body.leavesAt ? new Date(body.leavesAt) : null;
      if (s.status === 'cancelled') throw conflict('changed_meanwhile', 'This sitting is already cancelled.');
      if (leaves && (leaves <= s.starts_at || leaves >= s.ends_at)) throw invalid('bad_time', `Pick a time between ${sayTime(s.starts_at)} and ${sayTime(s.ends_at)}.`);
      await run(db, 'UPDATE sittings SET leaves_at = ?, status = ?, change_reason = ? WHERE id = ?', [leaves, leaves ? 'scheduled' : 'cancelled', body.reason, s.id]);
      await run(db, "DELETE FROM appointments WHERE sitting_id = ? AND status = 'held' AND slot_at >= ?", [s.id, leaves ?? s.starts_at]);
      await audit(db, user, { action: leaves ? 'leaves early' : 'cancelled sitting', entity: 'sitting', id: s.id, branchId: s.branch_id, before: { until: lastSlotBefore(s) }, after: { until: leaves }, reason: body.reason });
      const people = await affected(db, { ...s, leaves_at: leaves, status: leaves ? 'scheduled' : 'cancelled' });
      for (const p of people) await queueText(db, p.phone, `${s.doctor} can't sit at ${sayTime(p.slot_at)} on ${sayDay(p.slot_at)}. We are finding you a new time and will text you.`, `change:${p.id}:${s.id}:${leaves?.getTime() ?? 0}`);
      return people.length;
    });
    publish({ topic: 'sitting', id: params.id });
    return { affected: n };
  },
});

/** Pairs each patient with a slot: the same time if it's open, otherwise the first open one after it. */
export function pairUp<T extends { slot_at: Date }>(people: T[], open: { serial: number; at: Date }[]) {
  const left = [...open];
  const pairs = new Map<T, { serial: number; at: Date }>();
  const take = (p: T, i: number) => { if (i >= 0) pairs.set(p, left.splice(i, 1)[0]!); };
  for (const p of people) take(p, left.findIndex((o) => o.at.getTime() === p.slot_at.getTime()));
  for (const p of people) if (!pairs.has(p)) take(p, left.findIndex((o) => o.at > p.slot_at));
  for (const p of people) if (!pairs.has(p)) take(p, left.length ? 0 : -1);
  return pairs;
}

route({
  method: 'get', path: '/sittings/:id/options', tag: 'Schedule', summary: 'Where the affected patients could go instead', access: ['receptionist', 'doctor', 'manager'], params: idParam,
  handler: async ({ params, user }) => {
    const s = await getSitting(pool, params.id);
    inBranch(user, s.branch_id);
    const people = await affected(pool, s);
    const near = await rows<Sitting>(pool, `${SITTING_SQL} WHERE s.id <> ? AND s.status = 'scheduled' AND d.specialty = ? AND s.branch_id = ? AND s.ends_at > ? AND s.starts_at < ? ORDER BY s.clinic_date, s.doctor_id = ? DESC, s.starts_at LIMIT 12`,
      [s.id, s.specialty, s.branch_id, now(), addMinutes(s.ends_at, 8 * 1440), s.doctor_id]);
    // Someone who already has a serial in a sitting can't be moved into it, so it isn't an option.
    const clashes = near.length && people.length ? new Set((await rows<{ id: number }>(pool, `SELECT DISTINCT t.sitting_id AS id FROM appointments t JOIN appointments p ON p.patient_id = t.patient_id
      WHERE t.sitting_id IN (?) AND p.id IN (?) AND t.live = 1`, [near.map((o) => o.id), people.map((p) => p.id)])).map((r) => r.id)) : new Set<number>();
    const options = [];
    for (const o of near) {
      if (clashes.has(o.id)) continue;
      const pairs = pairUp(people, await openSlots(pool, o));
      const sameTime = [...pairs].filter(([p, slot]) => p.slot_at.getTime() === slot.at.getTime()).length;
      if (pairs.size === people.length && people.length) options.push({ sittingId: o.id, doctor: o.doctor, room: o.room, startsAt: o.starts_at, sameTime, first: [...pairs.values()].map((x) => x.at).sort((a, b) => +a - +b)[0] });
    }
    options.sort((a, b) => b.sameTime - a.sameTime || +a.startsAt - +b.startsAt);
    return { affected: people.length, options: options.slice(0, 3) };
  },
});

route({
  method: 'post', path: '/sittings/:id/move', tag: 'Schedule', summary: 'Move every affected patient to another sitting and text them. All move, or none do.', access: ['receptionist'], params: idParam, body: z.object({ toSittingId: id }),
  handler: async ({ params, body, user }) => {
    if (params.id === body.toSittingId) throw invalid('same', 'Pick a different sitting.');
    const moved = await transaction(async (db) => {
      // Always lock the lower id first, so two moves crossing each other can't block one another.
      const [first, second] = [params.id, body.toSittingId].sort((a, b) => a - b) as [number, number];
      const locked = [await lockSitting(db, first), await lockSitting(db, second)];
      const from = locked.find((s) => s.id === params.id)!;
      const to = locked.find((s) => s.id === body.toSittingId)!;
      inBranch(user, from.branch_id);
      if (to.specialty !== from.specialty || to.branch_id !== from.branch_id) throw invalid('bad_target', 'Pick a sitting with the same specialty at this branch.');
      await run(db, "DELETE FROM appointments WHERE sitting_id = ? AND status = 'held' AND hold_expires_at <= ?", [to.id, now()]);
      const people = await affected(db, from);
      const pairs = pairUp(people, await openSlots(db, to));
      if (pairs.size < people.length) throw conflict('not_enough_room', `${to.doctor} now has only ${pairs.size} open ${pairs.size === 1 ? 'time' : 'times'} for ${people.length} patients. Nobody was moved.`);
      for (const [p, slot] of pairs) {
        try {
          await run(db, 'UPDATE appointments SET sitting_id = ?, serial = ?, slot_at = ?, version = version + 1 WHERE id = ?', [to.id, slot.serial, slot.at, p.id]);
        } catch (e) {
          if (isDuplicate(e, 'one_slot_per_patient')) throw conflict('already_booked', `${p.name} already has a serial with ${to.doctor}. Cancel one of them first. Nobody was moved.`);
          throw e;
        }
        await audit(db, user, { action: 'moved', entity: 'appointment', id: p.id, branchId: from.branch_id, before: { doctor: from.doctor, serial: p.serial, at: p.slot_at }, after: { doctor: to.doctor, serial: slot.serial, at: slot.at }, ...(from.change_reason ? { reason: from.change_reason } : {}) });
        await queueText(db, p.phone, `${from.doctor} is away, so you now see ${to.doctor} on ${sayDay(slot.at)} at ${sayTime(slot.at)}, room ${to.room}. Your serial is ${slot.serial}.`, `moved:${p.id}:${to.id}:${slot.serial}`);
      }
      return { moved: pairs.size, doctor: to.doctor };
    });
    publish({ topic: 'sitting', id: params.id }, { topic: 'sitting', id: body.toSittingId });
    return moved;
  },
});
