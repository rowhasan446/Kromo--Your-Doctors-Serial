import { z } from 'zod';
import { pool, row, rows, run, transaction, type Db } from '../db/pool.js';
import { audit } from '../lib/audit.js';
import { branchFor, inBranch, type Role, type User } from '../lib/auth.js';
import { hash, newToken } from '../lib/crypto.js';
import { conflict, forbidden, invalid, notFound } from '../lib/errors.js';
import { publish } from '../lib/live.js';
import { queueText } from '../lib/messages.js';
import { id, idParam, route } from '../lib/route.js';
import { addMinutes, clinicDate, clinicMoment, now } from '../lib/time.js';
import { changedMeanwhile, reason, version } from './shared.js';

interface Sample { id: number; patient_id: number; branch_id: number; test_id: number; status: 'ordered' | 'collected' | 'testing' | 'review' | 'released' | 'rejected'; tested_by: number | null; revision: number; version: number }
export const sampleCode = (id: number) => `D-${3000 + id}`;

route({
  method: 'get', path: '/lab/samples', tag: 'Lab', summary: 'Open samples at a branch, and those released today', access: ['technician', 'pathologist', 'manager'], query: z.object({ branchId: id.optional() }),
  handler: async ({ query, user }) => {
    const list = await rows<{ id: number; promisedAt: Date | null; status: string }>(pool, `SELECT s.id, s.status, s.version, s.promised_at AS promisedAt, s.released_at AS releasedAt, t.name AS test, t.tube, p.name AS patient, p.code AS patientCode,
        u.name AS testedBy, s.tested_by AS testedById, i.total - i.discount - i.paid + i.refunded AS due, s.reject_reason AS note
      FROM samples s JOIN tests t ON t.id = s.test_id JOIN patients p ON p.id = s.patient_id JOIN invoices i ON i.id = s.invoice_id LEFT JOIN users u ON u.id = s.tested_by
      WHERE s.branch_id = ? AND (s.status IN ('ordered','collected','testing','review') OR (s.status = 'released' AND s.released_at >= ?)) ORDER BY s.promised_at IS NULL, s.promised_at, s.id LIMIT 200`,
      [branchFor(user, query.branchId), clinicMoment(clinicDate(), 0)]);
    const t = now();
    return list.map((s) => ({ ...s, code: sampleCode(s.id), late: s.status !== 'released' && !!s.promisedAt && s.promisedAt < t }));
  },
});

route({
  method: 'get', path: '/lab/samples/:id', tag: 'Lab', summary: 'One sample with the values to fill in or check', access: ['technician', 'pathologist'], params: idParam,
  handler: async ({ params, user }) => {
    const s = await row<Sample>(pool, 'SELECT * FROM samples WHERE id = ?', [params.id]);
    if (!s) throw notFound('sample');
    inBranch(user, s.branch_id);
    return rows(pool, `SELECT a.id, a.name, a.unit, a.low, a.high, r.value FROM analytes a LEFT JOIN results r ON r.analyte_id = a.id AND r.sample_id = ? AND r.revision = ? WHERE a.test_id = ? ORDER BY a.position`, [s.id, s.revision, s.test_id]);
  },
});

/** Locks a sample, checks the caller is looking at its latest state, and runs one step of its journey. */
function step(name: string, summary: string, access: readonly Role[], from: Sample['status'][], extra: z.ZodRawShape, work: (db: Db, s: Sample, user: User, body: never) => Promise<void>) {
  route({
    method: 'post', path: `/lab/samples/:id/${name}`, tag: 'Lab', summary, access, params: idParam, body: z.object({ version, ...extra }) as z.ZodObject,
    handler: async ({ params, body, user }) => {
      const done = await transaction(async (db) => {
        const s = await row<Sample>(db, 'SELECT * FROM samples WHERE id = ? FOR UPDATE', [params.id]);
        if (!s) throw notFound('sample');
        inBranch(user, s.branch_id);
        if (s.version !== body.version) throw changedMeanwhile();
        if (!from.includes(s.status)) throw conflict('wrong_stage', 'This sample is no longer at that stage.');
        await work(db, s, user, body as never);
        await run(db, 'UPDATE samples SET version = version + 1 WHERE id = ?', [s.id]);
        const phone = (await row<{ phone: string }>(db, 'SELECT phone FROM patients WHERE id = ?', [s.patient_id]))!.phone;
        return { branchId: s.branch_id, phone };
      });
      publish({ topic: 'lab', branchId: done.branchId });
      if (name === 'release' || name === 'correct') publish({ topic: 'report', phone: done.phone });
    },
  });
}
const note = (db: Db, user: User, s: Sample, action: string, after: object, why?: string, before: object = { stage: s.status }) =>
  audit(db, user, { action, entity: 'sample', id: s.id, branchId: s.branch_id, before, after, ...(why ? { reason: why } : {}) });

step('collect', 'Record that the sample was taken. The promised time starts now.', ['technician'], ['ordered'], {}, async (db, s, user) => {
  const t = (await row<{ promise_minutes: number }>(db, 'SELECT promise_minutes FROM tests WHERE id = ?', [s.test_id]))!;
  await run(db, "UPDATE samples SET status = 'collected', collected_at = ?, promised_at = ? WHERE id = ?", [now(), addMinutes(now(), t.promise_minutes), s.id]);
  await note(db, user, s, 'collected sample', { stage: 'collected' });
});
step('start', 'Start testing', ['technician'], ['collected'], {}, async (db, s, user) => {
  await run(db, "UPDATE samples SET status = 'testing', tested_by = ? WHERE id = ?", [user.id, s.id]);
  await note(db, user, s, 'started test', { stage: 'testing' });
});

const values = z.array(z.object({ analyteId: id, value: z.number().min(0).max(1_000_000) })).min(1).max(30);
type Values = z.infer<typeof values>;
async function saveValues(db: Db, s: Sample, user: User, given: Values) {
  const expected = await rows<{ id: number; name: string; scale_max: number }>(db, 'SELECT id, name, scale_max FROM analytes WHERE test_id = ?', [s.test_id]);
  for (const a of expected) {
    const v = given.find((g) => g.analyteId === a.id);
    if (!v) throw invalid('missing_value', `Enter a value for ${a.name}.`);
    if (v.value > a.scale_max * 5) throw invalid('odd_value', `${v.value} is far outside what ${a.name} can be. Check for a typing error.`);
  }
  if (given.length !== expected.length) throw invalid('unknown_value', 'Those values belong to a different test.');
  for (const v of given) await run(db, 'INSERT INTO results (sample_id, revision, analyte_id, value, entered_by) VALUES (?, ?, ?, ?, ?)', [s.id, s.revision + 1, v.analyteId, v.value, user.id]);
  await run(db, 'UPDATE samples SET revision = revision + 1 WHERE id = ?', [s.id]);
}

step('submit', 'Send the results for review', ['technician'], ['testing'], { values }, async (db, s, user, body: { values: Values }) => {
  await saveValues(db, s, user, body.values);
  await run(db, "UPDATE samples SET status = 'review', tested_by = ?, reject_reason = NULL WHERE id = ?", [user.id, s.id]);
  await note(db, user, s, 'sent for review', { stage: 'review' });
});
step('return', 'Send the sample back to be tested again', ['pathologist'], ['review'], { reason }, async (db, s, user, body: { reason: string }) => {
  await run(db, "UPDATE samples SET status = 'testing', reject_reason = ? WHERE id = ?", [body.reason, s.id]);
  await note(db, user, s, 'sent back', { stage: 'testing' }, body.reason);
});
step('release', 'Approve the report and tell the patient', ['pathologist'], ['review'], {}, async (db, s, user) => {
  if (s.tested_by === user.id) throw forbidden('You ran this test, so someone else has to release it.');
  await run(db, "UPDATE samples SET status = 'released', released_by = ?, released_at = ? WHERE id = ?", [user.id, now(), s.id]);
  await note(db, user, s, 'released report', { stage: 'released' });
  const p = (await row<{ phone: string; test: string }>(db, 'SELECT p.phone, t.name AS test FROM patients p JOIN tests t ON t.id = ? WHERE p.id = ?', [s.test_id, s.patient_id]))!;
  await queueText(db, p.phone, `Your ${p.test} report is ready. Sign in to Kromo with this number to read it.`, `ready:${s.id}`);
});
step('correct', 'Correct a released report. The first version is kept.', ['pathologist'], ['released'], { values, reason }, async (db, s, user, body: { values: Values; reason: string }) => {
  const read = async () => Object.fromEntries((await rows<{ name: string; value: number }>(db, 'SELECT a.name, r.value FROM results r JOIN analytes a ON a.id = r.analyte_id WHERE r.sample_id = ? AND r.revision = (SELECT revision FROM samples WHERE id = ?)', [s.id, s.id])).map((r) => [r.name, r.value]));
  const old = await read();
  await saveValues(db, s, user, body.values);
  const fresh = await read();
  const changed = Object.keys(fresh).filter((k) => fresh[k] !== old[k]);
  if (!changed.length) throw invalid('no_change', 'Nothing was changed.');
  await run(db, 'UPDATE samples SET released_by = ?, released_at = ? WHERE id = ?', [user.id, now(), s.id]);
  await note(db, user, s, 'corrected report', Object.fromEntries(changed.map((k) => [k, fresh[k]])), body.reason, Object.fromEntries(changed.map((k) => [k, old[k]])));
  const p = (await row<{ phone: string }>(db, 'SELECT phone FROM patients WHERE id = ?', [s.patient_id]))!;
  await queueText(db, p.phone, 'One of your reports was corrected. Sign in to Kromo to read the new version.', `corrected:${s.id}:${s.revision + 1}`);
});

/* ---------- Reports ---------- */

const REPORTS = `SELECT s.id, t.name AS test, s.released_at AS releasedAt, s.collected_at AS collectedAt, s.revision, p.name AS patient, p.code AS patientCode, b.name AS branch, u.name AS releasedBy, s.patient_id AS patientId, s.test_id AS testId, p.phone
  FROM samples s JOIN tests t ON t.id = s.test_id JOIN patients p ON p.id = s.patient_id JOIN branches b ON b.id = s.branch_id LEFT JOIN users u ON u.id = s.released_by`;
interface Report { id: number; test: string; releasedAt: Date; collectedAt: Date; revision: number; patient: string; patientCode: string; branch: string; releasedBy: string; patientId: number; testId: number; phone: string }

route({
  method: 'get', path: '/me/reports', tag: 'Reports', summary: "The signed-in family's reports, and tests still in progress", access: ['patient'],
  handler: ({ user }) => rows(pool, `SELECT s.id, t.name AS test, s.status, s.released_at AS releasedAt, s.promised_at AS promisedAt, p.name AS patient FROM samples s JOIN tests t ON t.id = s.test_id JOIN patients p ON p.id = s.patient_id
    WHERE p.phone = ? AND s.status <> 'rejected' ORDER BY s.status = 'released', s.released_at DESC, s.id DESC LIMIT 60`, [user.phone]),
});

async function fullReport(r: Report) {
  const { phone: _phone, testId, ...shown } = r;
  const values = await rows<{ name: string }>(pool, `SELECT a.name, a.unit, a.low, a.high, a.scale_max AS scaleMax, r.value FROM results r JOIN analytes a ON a.id = r.analyte_id WHERE r.sample_id = ? AND r.revision = ? ORDER BY a.position`, [r.id, r.revision]);
  const last = await row<{ id: number; revision: number; released_at: Date }>(pool, "SELECT id, revision, released_at FROM samples WHERE patient_id = ? AND test_id = ? AND status = 'released' AND id < ? ORDER BY id DESC LIMIT 1", [r.patientId, testId, r.id]);
  const old = last ? await rows<{ name: string; value: number }>(pool, 'SELECT a.name, r.value FROM results r JOIN analytes a ON a.id = r.analyte_id WHERE r.sample_id = ? AND r.revision = ?', [last.id, last.revision]) : [];
  const fix = await row<{ reason: string }>(pool, "SELECT reason FROM audit_log WHERE entity = 'sample' AND entity_id = ? AND action = 'corrected report' ORDER BY id DESC LIMIT 1", [r.id]);
  return { ...shown, code: sampleCode(r.id), previousAt: last?.released_at ?? null, correction: fix?.reason ?? null, values: values.map((v) => ({ ...v, previous: old.find((o) => o.name === v.name)?.value ?? null })) };
}

route({
  method: 'get', path: '/reports/:id', tag: 'Reports', summary: 'A released report. Every look by staff is recorded.', access: ['patient', 'doctor', 'pathologist'], params: idParam,
  handler: async ({ params, user }) => {
    const r = await row<Report>(pool, `${REPORTS} WHERE s.id = ? AND s.status = 'released'`, [params.id]);
    // The same answer for "not yours" and "doesn't exist", so ids can't be probed.
    if (!r || (user.role === 'patient' && r.phone !== user.phone)) throw notFound('report');
    if (user.role === 'doctor' && !(await treats(user.id, r.patientId))) throw forbidden('You can open reports of your own patients only.');
    if (user.role !== 'patient') await audit(pool, user, { action: 'read report', entity: 'sample', id: r.id });
    return fullReport(r);
  },
});

/** A doctor may read the records of people who have, or had, an appointment with them. */
export const treats = (doctorUserId: number, patientId: number) =>
  row(pool, "SELECT a.id FROM appointments a JOIN sittings s ON s.id = a.sitting_id JOIN doctors d ON d.id = s.doctor_id WHERE a.patient_id = ? AND d.user_id = ? AND a.status <> 'cancelled' LIMIT 1", [patientId, doctorUserId]);

route({
  method: 'post', path: '/reports/:id/share', tag: 'Reports', summary: 'Make a link that opens this report for 24 hours', access: ['patient'], params: idParam,
  handler: async ({ params, user }) => {
    const r = await row<Report>(pool, `${REPORTS} WHERE s.id = ? AND s.status = 'released' AND p.phone = ?`, [params.id, user.phone]);
    if (!r) throw notFound('report');
    const token = newToken();
    const expiresAt = addMinutes(now(), 1440);
    await run(pool, 'INSERT INTO report_shares (token_hash, sample_id, expires_at, created_by) VALUES (?, ?, ?, ?)', [hash(token), r.id, expiresAt, user.id]);
    await audit(pool, user, { action: 'shared report', entity: 'sample', id: r.id });
    return { token, expiresAt };
  },
});

route({
  method: 'get', path: '/shared/:token', tag: 'Reports', summary: 'Open a shared report', access: 'anyone', params: z.object({ token: z.string().max(100) }),
  handler: async ({ params }) => {
    const r = await row<Report>(pool, `${REPORTS} JOIN report_shares h ON h.sample_id = s.id WHERE h.token_hash = ? AND h.expires_at > ? AND s.status = 'released'`, [hash(params.token), now()]);
    if (!r) throw notFound('report. The link may have run out');
    await audit(pool, null, { action: 'shared link opened', entity: 'sample', id: r.id });
    return fullReport(r);
  },
});
