import { z } from 'zod';
import { HOLD_MINUTES } from '../config.js';
import { isDuplicate, pool, row, rows, run, transaction, type Db } from '../db/pool.js';
import { audit } from '../lib/audit.js';
import type { User } from '../lib/auth.js';
import { hash, newToken } from '../lib/crypto.js';
import { conflict, forbidden, invalid, notFound } from '../lib/errors.js';
import { publish } from '../lib/live.js';
import { queueText } from '../lib/messages.js';
import { id, idParam, route } from '../lib/route.js';
import { addMinutes, clinicDate, now, sayDay, sayTime } from '../lib/time.js';
import { createPatient } from './patients.js';
import { birthYear, date, lastSlotBefore, lockAppointment, lockSitting, personName, sex, SITTING_SQL, type Sitting } from './shared.js';

route({ method: 'get', path: '/branches', tag: 'Booking', summary: 'All branches', access: 'anyone', handler: () => rows(pool, 'SELECT id, code, name, address, phone FROM branches ORDER BY id') });

const LIVE = "(a.status <> 'held' OR a.hold_expires_at > ?) AND a.status <> 'cancelled'";

/** Every slot of a sitting that can still be booked. */
export async function openSlots(db: Db, s: Sitting, from = now()) {
  if (s.status === 'cancelled') return [];
  const taken = new Set((await rows<{ serial: number }>(db, `SELECT a.serial FROM appointments a WHERE a.sitting_id = ? AND ${LIVE}`, [s.id, now()])).map((r) => r.serial));
  return slots(s).filter((x) => x.at >= from && !taken.has(x.serial));
}
function slots(s: Sitting) {
  const out: { serial: number; at: Date }[] = [];
  for (let serial = 1, at = s.starts_at; at < lastSlotBefore(s); serial++, at = addMinutes(at, s.slot_minutes)) out.push({ serial, at });
  return out;
}

route({
  method: 'get', path: '/doctors', tag: 'Booking', summary: 'Doctors, their sittings on a day and the times still open', access: 'anyone',
  query: z.object({ date: date.optional() }),
  handler: async ({ query }) => {
    const day = query.date ?? clinicDate();
    const [doctors, sittings, taken, upcoming] = await Promise.all([
      rows<{ id: number; name: string; specialty: string; fee: number }>(pool, 'SELECT d.id, u.name, d.specialty, d.fee FROM doctors d JOIN users u ON u.id = d.user_id WHERE u.active ORDER BY d.id'),
      rows<Sitting>(pool, `${SITTING_SQL} WHERE s.clinic_date = ? ORDER BY s.starts_at`, [day]),
      rows<{ sitting_id: number; serial: number }>(pool, `SELECT a.sitting_id, a.serial FROM appointments a JOIN sittings s ON s.id = a.sitting_id WHERE s.clinic_date = ? AND ${LIVE}`, [day, now()]),
      rows<{ doctor_id: number; starts_at: Date; branch: string; room: string }>(pool, `SELECT s.doctor_id, s.starts_at, b.name AS branch, s.room FROM sittings s JOIN branches b ON b.id = s.branch_id
        WHERE s.starts_at = (SELECT MIN(n.starts_at) FROM sittings n WHERE n.doctor_id = s.doctor_id AND n.status = 'scheduled' AND n.clinic_date > ? AND n.starts_at > ?)`, [day, now()]),
    ]);
    const gone = new Set(taken.map((t) => `${t.sitting_id}:${t.serial}`));
    const t = now();
    return doctors.map((d) => {
      const next = upcoming.find((n) => n.doctor_id === d.id);
      return {
        ...d,
        next: next ? { at: next.starts_at, branch: next.branch, room: next.room } : null,
        sittings: sittings.filter((s) => s.doctor_id === d.id).map((s) => ({
          id: s.id, branchId: s.branch_id, branch: s.branch, room: s.room, startsAt: s.starts_at, endsAt: lastSlotBefore(s),
          cancelled: s.status === 'cancelled', reason: s.change_reason,
          open: s.status === 'cancelled' ? [] : slots(s).filter((x) => x.at >= t && !gone.has(`${s.id}:${x.serial}`)),
        })),
      };
    });
  },
});

/** Removes holds that ran out. Called before taking a slot and by a background job. */
export const clearOldHolds = (db: Db, sittingId?: number) =>
  run(db, `DELETE FROM appointments WHERE status = 'held' AND hold_expires_at <= ?${sittingId ? ' AND sitting_id = ?' : ''}`, sittingId ? [now(), sittingId] : [now()]);

route({
  method: 'post', path: '/holds', tag: 'Booking', summary: `Hold a time for ${HOLD_MINUTES} minutes`, access: 'anyone',
  body: z.object({ sittingId: id, serial: z.number().int().positive() }),
  handler: async ({ body }) => {
    const token = newToken();
    const held = await transaction(async (db) => {
      const s = await lockSitting(db, body.sittingId);
      const slot = slots(s).find((x) => x.serial === body.serial);
      if (!slot || s.status === 'cancelled') throw conflict('slot_gone', 'The doctor is no longer sitting at that time. Please pick another.');
      if (slot.at < now()) throw conflict('slot_gone', 'That time has just passed. Please pick a later one.');
      await clearOldHolds(db, s.id);
      const expiresAt = addMinutes(now(), HOLD_MINUTES);
      try {
        const r = await run(db, "INSERT INTO appointments (sitting_id, serial, slot_at, status, hold_hash, hold_expires_at) VALUES (?, ?, ?, 'held', ?, ?)", [s.id, slot.serial, slot.at, hash(token), expiresAt]);
        return { id: r.insertId, serial: slot.serial, at: slot.at, expiresAt, doctor: s.doctor, branch: s.branch, room: s.room, fee: s.fee };
      } catch (e) {
        if (isDuplicate(e)) throw conflict('slot_taken', 'Someone took that time a moment ago. Please pick another.');
        throw e;
      }
    });
    publish({ topic: 'sitting', id: body.sittingId });
    return { ...held, token };
  },
});

route({
  method: 'delete', path: '/holds/:id', tag: 'Booking', summary: 'Let a held time go', access: 'anyone', params: idParam, body: z.object({ token: z.string() }),
  handler: async ({ params, body }) => {
    const a = await row<{ sitting_id: number }>(pool, "SELECT sitting_id FROM appointments WHERE id = ? AND status = 'held' AND hold_hash = ?", [params.id, hash(body.token)]);
    if (!a) return;
    await run(pool, "DELETE FROM appointments WHERE id = ? AND status = 'held'", [params.id]);
    publish({ topic: 'sitting', id: a.sitting_id });
  },
});

export async function openInvoice(db: Db, a: { id: number; patientId: number }, s: Sitting) {
  const r = await run(db, 'INSERT INTO invoices (patient_id, branch_id, appointment_id, total) VALUES (?, ?, ?, ?)', [a.patientId, s.branch_id, a.id, s.fee]);
  await run(db, 'INSERT INTO invoice_items (invoice_id, description, amount) VALUES (?, ?, ?)', [r.insertId, `Consultation, ${s.doctor}`, s.fee]);
}

route({
  method: 'post', path: '/holds/:id/confirm', tag: 'Booking', summary: 'Turn a held time into a booking. Safe to send twice.', access: ['patient'], params: idParam,
  body: z.object({ token: z.string(), patientId: id.optional(), newPatient: z.object({ name: personName, birthYear, sex }).optional() }),
  handler: async ({ params, body, user }) => {
    const done = await transaction(async (db) => {
      const { a, sitting } = await lockAppointment(db, params.id).catch(() => { throw conflict('hold_expired', 'Your hold ran out. Please pick a time again.'); });
      if (a.hold_hash !== hash(body.token)) throw notFound('hold');
      if (a.status !== 'held') {
        // The first reply may have been lost on the way: answer a repeat the same way.
        const owner = a.patient_id && a.status !== 'cancelled' ? await row(db, 'SELECT id FROM patients WHERE id = ? AND phone = ?', [a.patient_id, user.phone]) : null;
        if (owner) return { id: a.id, sittingId: sitting.id };
        throw conflict('hold_expired', 'Your hold ran out. Please pick a time again.');
      }
      if (a.hold_expires_at! <= now()) throw conflict('hold_expired', 'Your hold ran out. Please pick a time again.');
      if (sitting.status === 'cancelled' || a.slot_at >= lastSlotBefore(sitting)) throw conflict('slot_gone', 'The doctor is no longer sitting at that time. Please pick another.');

      let patientId = body.patientId;
      if (patientId) {
        if (!(await row(db, 'SELECT id FROM patients WHERE id = ? AND phone = ?', [patientId, user.phone]))) throw forbidden('You can only book for people registered with your number.');
      } else if (body.newPatient) {
        patientId = (await createPatient(db, user, { ...body.newPatient, phone: user.phone!, branchId: sitting.branch_id }, true)).id;
        await run(db, "UPDATE users SET name = ? WHERE id = ? AND name = 'Patient'", [body.newPatient.name, user.id]);
      } else throw invalid('who', 'Tell us who the appointment is for.');

      await placePatient(db, a.id, patientId, a.slot_at, 'booked', a.serial);
      await openInvoice(db, { id: a.id, patientId }, sitting);
      await audit(db, user, { action: 'booked', entity: 'appointment', id: a.id, branchId: sitting.branch_id, after: { doctor: sitting.doctor, serial: a.serial } });
      await queueText(db, user.phone!, `Booked: ${sitting.doctor}, ${sayDay(a.slot_at)} at ${sayTime(a.slot_at)}, ${sitting.branch} room ${sitting.room}. Your serial is ${a.serial}.`, `booked:${a.id}`);
      return { id: a.id, sittingId: sitting.id };
    });
    publish({ topic: 'sitting', id: done.sittingId });
    return { id: done.id };
  },
});

/** Puts a patient on a slot, refusing a second slot with the same doctor or two doctors at one time. */
export async function placePatient(db: Db, appointmentId: number, patientId: number, slotAt: Date, status: 'booked' | 'waiting', serial: number) {
  await run(db, 'SELECT id FROM patients WHERE id = ? FOR UPDATE', [patientId]);
  const clash = await row<{ doctor: string }>(db, `SELECT u.name AS doctor FROM appointments a JOIN sittings s ON s.id = a.sitting_id JOIN doctors d ON d.id = s.doctor_id JOIN users u ON u.id = d.user_id
    WHERE a.patient_id = ? AND a.slot_at = ? AND a.id <> ? AND a.status NOT IN ('cancelled','no_show')`, [patientId, slotAt, appointmentId]);
  if (clash) throw conflict('same_time', `This patient already sees ${clash.doctor} at that time.`);
  try {
    await run(db, 'UPDATE appointments SET patient_id = ?, status = ?, hold_expires_at = NULL, arrived_at = ?, version = version + 1 WHERE id = ?', [patientId, status, status === 'waiting' ? now() : null, appointmentId]);
  } catch (e) {
    if (isDuplicate(e, 'one_slot_per_patient')) throw conflict('already_booked', `This patient already has a serial in this sitting, so serial ${serial} was not added.`);
    throw e;
  }
}

/** Patients act on their own family's appointments, the desk on its own branch's. */
export async function mayManage(db: Db, user: User, a: { patient_id: number | null }, s: Sitting) {
  if (user.role === 'patient') {
    if (!a.patient_id || !(await row(db, 'SELECT id FROM patients WHERE id = ? AND phone = ?', [a.patient_id, user.phone]))) throw notFound('appointment');
  } else if (user.role !== 'manager' && user.branchId !== s.branch_id) throw forbidden('That belongs to another branch.');
}

route({
  method: 'post', path: '/appointments/:id/cancel', tag: 'Booking', summary: 'Cancel an appointment and open its time to others', access: ['patient', 'receptionist'], params: idParam,
  handler: async ({ params, user }) => {
    const sittingId = await transaction(async (db) => {
      const { a, sitting } = await lockAppointment(db, params.id);
      await mayManage(db, user, a, sitting);
      if (a.status === 'cancelled') return sitting.id;
      if (!['booked', 'waiting', 'stepped_out'].includes(a.status)) throw conflict('too_late', 'This appointment has already started or finished.');
      await run(db, "UPDATE appointments SET status = 'cancelled', version = version + 1 WHERE id = ?", [a.id]);
      // An unpaid bill disappears with the appointment. Anything already paid stays, so it can be refunded.
      await run(db, 'UPDATE invoices SET void = TRUE WHERE appointment_id = ? AND paid = 0', [a.id]);
      await audit(db, user, { action: 'cancelled', entity: 'appointment', id: a.id, branchId: sitting.branch_id, before: { status: a.status }, after: { status: 'cancelled' } });
      return sitting.id;
    });
    publish({ topic: 'sitting', id: sittingId });
  },
});
