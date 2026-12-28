import { describe, expect, it } from 'vitest';
import { addMinutes, now } from '../src/lib/time.js';
import { as, pool, row, rows, run, sitting, bookAs, USERS } from './helpers.js';

const order = async (patientId = 1) => {
  const r = await as(USERS.desk, 'post', '/lab-orders', { patientId, testIds: [1] });
  return (await row<{ id: number }>(pool, 'SELECT id FROM samples WHERE invoice_id = ?', [r.body.invoiceId]))!.id;
};
const ver = async (id: number) => (await row<{ version: number }>(pool, 'SELECT version FROM samples WHERE id = ?', [id]))!.version;
const go = async (who: number, id: number, step: string, extra: object = {}) => as(who, 'post', `/lab/samples/${id}/${step}`, { version: await ver(id), ...extra });
const values = (ldl: number, hdl: number) => ({ values: [{ analyteId: 1, value: ldl }, { analyteId: 2, value: hdl }] });
const toReview = async (patientId = 1) => {
  const id = await order(patientId);
  await go(USERS.tech, id, 'collect');
  await go(USERS.tech, id, 'start');
  await go(USERS.tech, id, 'submit', values(141, 47));
  return id;
};

describe('a sample', () => {
  it('goes from order to report, and the patient hears once', async () => {
    const id = await toReview();
    expect((await as(USERS.asha, 'get', `/reports/${id}`)).status).toBe(404); // not released yet
    expect((await go(USERS.path, id, 'release')).status).toBe(200);
    const r = await as(USERS.asha, 'get', `/reports/${id}`);
    expect(r.body.values.map((v: { value: number }) => v.value)).toEqual([141, 47]);
    expect(await rows(pool, 'SELECT id FROM messages WHERE dedupe_key = ?', [`ready:${id}`])).toHaveLength(1);
  });

  it("can't be released by a technician, or by whoever tested it", async () => {
    const id = await toReview();
    expect((await go(USERS.tech, id, 'release')).status).toBe(403);
    await run(pool, 'UPDATE samples SET tested_by = ? WHERE id = ?', [USERS.path, id]);
    expect((await go(USERS.path, id, 'release')).status).toBe(403);
  });

  it("can't skip a stage", async () => {
    const id = await order();
    expect((await go(USERS.tech, id, 'start')).body.error.code).toBe('wrong_stage');
    expect((await go(USERS.path, id, 'release')).body.error.code).toBe('wrong_stage');
  });

  it('lets only the first of two people working on it save', async () => {
    const id = await order();
    await go(USERS.tech, id, 'collect');
    await go(USERS.tech, id, 'start');
    const v = await ver(id);
    const both = await Promise.all([1, 2].map((n) => as(USERS.tech, 'post', `/lab/samples/${id}/submit`, { version: v, ...values(100 + n, 50) })));
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await rows(pool, 'SELECT value FROM results WHERE sample_id = ?', [id])).toHaveLength(2);
  });

  it('refuses missing values and obvious typing errors', async () => {
    const id = await order();
    await go(USERS.tech, id, 'collect');
    await go(USERS.tech, id, 'start');
    expect((await go(USERS.tech, id, 'submit', { values: [{ analyteId: 1, value: 100 }] })).body.error.code).toBe('missing_value');
    expect((await go(USERS.tech, id, 'submit', values(14100, 47))).body.error.code).toBe('odd_value');
    expect(await rows(pool, 'SELECT value FROM results WHERE sample_id = ?', [id])).toHaveLength(0);
  });

  it('keeps the first version when a released report is corrected, and says why', async () => {
    const id = await toReview();
    await go(USERS.path, id, 'release');
    expect((await go(USERS.path, id, 'correct', values(141, 47))).status).toBe(422); // no reason given
    expect((await go(USERS.path, id, 'correct', { ...values(114, 47), reason: 'Digits were swapped' })).status).toBe(200);
    expect(await rows(pool, 'SELECT revision, value FROM results WHERE sample_id = ? AND analyte_id = 1 ORDER BY revision', [id])).toEqual([{ revision: 1, value: 141 }, { revision: 2, value: 114 }]);
    const log = await row<{ before_json: string; after_json: string; reason: string }>(pool, "SELECT * FROM audit_log WHERE entity = 'sample' AND entity_id = ? AND action = 'corrected report'", [id]);
    expect([JSON.parse(log!.before_json), JSON.parse(log!.after_json), log!.reason]).toEqual([{ LDL: 141 }, { LDL: 114 }, 'Digits were swapped']);
  });
});

describe('who may read a report', () => {
  it('is the patient, their doctor and the pathologist, and staff visits are logged', async () => {
    const id = await toReview();
    await go(USERS.path, id, 'release');
    expect((await as(USERS.babul, 'get', `/reports/${id}`)).status).toBe(404);
    expect((await as(USERS.desk, 'get', `/reports/${id}`)).status).toBe(403);
    expect((await as(USERS.heart, 'get', `/reports/${id}`)).status).toBe(403); // not their patient
    await bookAs(USERS.asha, 1, await sitting(3), 1);
    expect((await as(USERS.heart, 'get', `/reports/${id}`)).status).toBe(200);
    expect(await rows(pool, "SELECT actor_id FROM audit_log WHERE action = 'read report' AND entity_id = ?", [id])).toEqual([{ actor_id: USERS.heart }]);
  });

  it('includes a doctor with a link, until it runs out', async () => {
    const id = await toReview();
    await go(USERS.path, id, 'release');
    expect((await as(USERS.babul, 'post', `/reports/${id}/share`)).status).toBe(404);
    const { token } = (await as(USERS.asha, 'post', `/reports/${id}/share`)).body;
    const open = await as(null, 'get', `/shared/${token}`);
    expect(open.status).toBe(200);
    expect(open.body.phone).toBeUndefined();
    await run(pool, 'UPDATE report_shares SET expires_at = ? WHERE sample_id = ?', [addMinutes(now(), -1), id]);
    expect((await as(null, 'get', `/shared/${token}`)).status).toBe(404);
  });
});
