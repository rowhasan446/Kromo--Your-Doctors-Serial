import { z } from 'zod';
import { isDuplicate, pool, row, rows, run, transaction, type Db } from '../db/pool.js';
import { audit } from '../lib/audit.js';
import type { User } from '../lib/auth.js';
import { conflict, notFound } from '../lib/errors.js';
import { idParam, route } from '../lib/route.js';
import { birthYear, changedMeanwhile, nameKey, personName, phone, reason, sex, version } from './shared.js';

interface Patient { id: number; code: string; name: string; phone: string; birthYear: number | null; sex: string | null; version: number }
const FIELDS = 'id, code, name, phone, birth_year AS birthYear, sex, version';

interface NewPatient { name: string; phone: string; birthYear?: number | null | undefined; sex?: 'female' | 'male' | 'other' | null | undefined; branchId?: number | null }
/** The same name on the same phone is the same person, whichever branch they walk into. */
export async function createPatient(db: Db, actor: User, p: NewPatient, reuse = false): Promise<Patient> {
  try {
    const r = await run(db, 'INSERT INTO patients (name, name_key, phone, birth_year, sex, registered_branch_id) VALUES (?, ?, ?, ?, ?, ?)',
      [p.name, nameKey(p.name), p.phone, p.birthYear ?? null, p.sex ?? null, p.branchId ?? null]);
    await run(db, 'UPDATE patients SET code = ? WHERE id = ?', [`KR-${20000 + r.insertId}`, r.insertId]);
    await audit(db, actor, { action: 'registered', entity: 'patient', id: r.insertId, branchId: p.branchId ?? null });
    return (await row<Patient>(db, `SELECT ${FIELDS} FROM patients WHERE id = ?`, [r.insertId]))!;
  } catch (e) {
    if (!isDuplicate(e, 'one_record_per_person')) throw e;
    const known = (await row<Patient>(db, `SELECT ${FIELDS} FROM patients WHERE phone = ? AND name_key = ?`, [p.phone, nameKey(p.name)]))!;
    if (reuse) return known;
    throw conflict('already_registered', `${known.name} is already registered as ${known.code}. Use that record instead.`, known);
  }
}

route({
  method: 'get', path: '/patients', tag: 'Patients', summary: 'Find a patient by name, phone or number, across all branches', access: ['receptionist', 'doctor', 'manager'],
  query: z.object({ q: z.string().trim().min(2).max(60) }),
  handler: ({ query }) => {
    const like = query.q.toLowerCase().replace(/[%_\\]/g, '\\$&');
    return rows<Patient>(pool, `SELECT ${FIELDS} FROM patients WHERE name_key LIKE ? OR phone LIKE ? OR code LIKE ? ORDER BY name LIMIT 12`,
      [`%${like}%`, `${like.replace(/[\s-]/g, '')}%`, `%${like}%`]);
  },
});

route({
  method: 'post', path: '/patients', tag: 'Patients', summary: 'Register a patient once, for every branch', access: ['receptionist'],
  body: z.object({ name: personName, phone, birthYear, sex }),
  handler: ({ body, user }) => transaction((db) => createPatient(db, user, { ...body, branchId: user.branchId })),
});

route({
  method: 'patch', path: '/patients/:id', tag: 'Patients', summary: "Correct a patient's details. Refused if someone else saved first.", access: ['receptionist'],
  params: idParam, body: z.object({ version, name: personName, phone, birthYear, sex, reason }),
  handler: ({ params, body, user }) => transaction(async (db) => {
    const old = await row<Patient>(db, `SELECT ${FIELDS} FROM patients WHERE id = ? FOR UPDATE`, [params.id]);
    if (!old) throw notFound('patient');
    if (old.version !== body.version) throw changedMeanwhile(old);
    const next = { name: body.name, phone: body.phone, birthYear: body.birthYear ?? null, sex: body.sex ?? null };
    try {
      await run(db, 'UPDATE patients SET name = ?, name_key = ?, phone = ?, birth_year = ?, sex = ?, version = version + 1 WHERE id = ?',
        [next.name, nameKey(next.name), next.phone, next.birthYear, next.sex, old.id]);
    } catch (e) {
      if (isDuplicate(e)) throw conflict('already_registered', 'Another record already has this name and phone number.');
      throw e;
    }
    const keys = (Object.keys(next) as (keyof typeof next)[]).filter((k) => next[k] !== old[k]);
    const pick = (o: Record<string, unknown>) => Object.fromEntries(keys.map((k) => [k, o[k]]));
    if (keys.length) await audit(db, user, { action: 'changed details', entity: 'patient', id: old.id, before: pick({ ...old }), after: pick(next), reason: body.reason });
    return row<Patient>(db, `SELECT ${FIELDS} FROM patients WHERE id = ?`, [old.id]);
  }),
});
