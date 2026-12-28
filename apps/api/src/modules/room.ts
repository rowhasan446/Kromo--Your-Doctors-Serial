import { z } from 'zod';
import { pool, row, rows, run, transaction } from '../db/pool.js';
import { audit } from '../lib/audit.js';
import { notFound } from '../lib/errors.js';
import { idParam, route } from '../lib/route.js';
import { clinicDate, now } from '../lib/time.js';
import { changedMeanwhile, date, SITTING_SQL, type Sitting } from './shared.js';

route({
  method: 'get', path: '/room', tag: "Doctor's room", summary: "The doctor's sittings today, the queue and the patient in the room", access: ['doctor'],
  handler: async ({ user }) => {
    const t = now();
    const sittings = await rows<Sitting>(pool, `${SITTING_SQL} WHERE d.user_id = ? AND (s.clinic_date = ? OR (s.starts_at <= ? AND s.ends_at >= ?)) ORDER BY s.starts_at`, [user.id, clinicDate(t), t, t]);
    const s = sittings.find((x) => x.ends_at > t) ?? sittings.at(-1);
    if (!s) return { sitting: null, queue: [], current: null };
    const queue = await rows<{ id: number; status: string; patientId: number }>(pool, `SELECT a.id, a.serial, a.slot_at AS at, a.status, p.id AS patientId, p.name AS patient FROM appointments a JOIN patients p ON p.id = a.patient_id
      WHERE a.sitting_id = ? AND a.status NOT IN ('held','cancelled') ORDER BY a.serial`, [s.id]);
    const inRoom = queue.find((q) => q.status === 'with_doctor');
    const current = inRoom ? {
      ...inRoom,
      person: await row(pool, 'SELECT id, code, name, birth_year AS birthYear, sex FROM patients WHERE id = ?', [inRoom.patientId]),
      visit: await row(pool, 'SELECT notes, prescription, follow_up_on AS followUpOn, version FROM visits WHERE appointment_id = ?', [inRoom.id]) ?? null,
      history: await rows(pool, `SELECT v.appointment_id AS id, v.updated_at AS at, u.name AS doctor, v.notes, v.prescription FROM visits v JOIN doctors d ON d.id = v.doctor_id JOIN users u ON u.id = d.user_id WHERE v.patient_id = ? AND v.appointment_id <> ? ORDER BY v.updated_at DESC LIMIT 8`, [inRoom.patientId, inRoom.id]),
      tests: await rows(pool, `SELECT s.id, t.name AS test, s.status, s.released_at AS releasedAt FROM samples s JOIN tests t ON t.id = s.test_id WHERE s.patient_id = ? AND s.status <> 'rejected' ORDER BY s.id DESC LIMIT 10`, [inRoom.patientId]),
    } : null;
    return { sitting: { id: s.id, branch: s.branch, room: s.room, startsAt: s.starts_at, endsAt: s.ends_at, leavesAt: s.leaves_at, cancelled: s.status === 'cancelled', slotMinutes: s.slot_minutes }, queue, current };
  },
});

route({
  method: 'put', path: '/visits/:id', tag: "Doctor's room", summary: 'Save the notes for a visit', access: ['doctor'], params: idParam,
  body: z.object({ version: z.number().int().min(0).describe('0 the first time'), notes: z.string().max(2000), prescription: z.string().max(2000), followUpOn: date.nullable() }),
  handler: ({ params, body, user }) => transaction(async (db) => {
    const a = await row<{ patient_id: number; doctor_id: number; branch_id: number }>(db, `SELECT a.patient_id, s.doctor_id, s.branch_id FROM appointments a JOIN sittings s ON s.id = a.sitting_id JOIN doctors d ON d.id = s.doctor_id
      WHERE a.id = ? AND d.user_id = ? AND a.status IN ('with_doctor','done') FOR UPDATE`, [params.id, user.id]);
    if (!a) throw notFound('visit');
    const old = await row<{ version: number; notes: string; prescription: string }>(db, 'SELECT version, notes, prescription FROM visits WHERE appointment_id = ? FOR UPDATE', [params.id]);
    if ((old?.version ?? 0) !== body.version) throw changedMeanwhile(old);
    if (old) await run(db, 'UPDATE visits SET notes = ?, prescription = ?, follow_up_on = ?, version = version + 1, updated_at = ? WHERE appointment_id = ?', [body.notes, body.prescription, body.followUpOn, now(), params.id]);
    else await run(db, 'INSERT INTO visits (appointment_id, patient_id, doctor_id, notes, prescription, follow_up_on) VALUES (?, ?, ?, ?, ?, ?)', [params.id, a.patient_id, a.doctor_id, body.notes, body.prescription, body.followUpOn]);
    // The log says that the notes changed, but doesn't copy medical text into it.
    await audit(db, user, { action: old ? 'changed visit notes' : 'wrote visit notes', entity: 'visit', id: params.id, branchId: a.branch_id });
    return { version: body.version + 1 };
  }),
});
