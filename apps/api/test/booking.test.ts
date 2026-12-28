import { describe, expect, it } from 'vitest';
import { sweepHolds } from '../src/jobs.js';
import { addMinutes, now } from '../src/lib/time.js';
import { as, bookAs, bookNew, newcomer, pool, row, rows, run, sitting, USERS } from './helpers.js';

describe('holding a time', () => {
  it('gives a contested slot to exactly one of 40 people pressing at once', async () => {
    const s = await sitting();
    const tries = await Promise.all(Array.from({ length: 40 }, () => as(null, 'post', '/holds', { sittingId: s, serial: 3 })));
    expect(tries.filter((r) => r.status === 200)).toHaveLength(1);
    const lost = tries.filter((r) => r.status !== 200);
    expect(lost.every((r) => r.status === 409 && r.body.error.code === 'slot_taken')).toBe(true);
    expect(await rows(pool, 'SELECT id FROM appointments WHERE sitting_id = ? AND serial = 3', [s])).toHaveLength(1);
  });

  it('is refused by the database itself, even if the code were wrong', async () => {
    const s = await sitting();
    const add = () => run(pool, "INSERT INTO appointments (sitting_id, serial, slot_at, status) VALUES (?, 1, ?, 'booked')", [s, now()]);
    await add();
    await expect(add()).rejects.toMatchObject({ code: 'ER_DUP_ENTRY' });
  });

  it('opens the time again once the hold runs out, and the late confirm is refused', async () => {
    const s = await sitting();
    const first = await as(null, 'post', '/holds', { sittingId: s, serial: 1 });
    await run(pool, 'UPDATE appointments SET hold_expires_at = ? WHERE id = ?', [addMinutes(now(), -1), first.body.id]);
    const second = await as(null, 'post', '/holds', { sittingId: s, serial: 1 });
    expect(second.status).toBe(200);
    const late = await as(USERS.asha, 'post', `/holds/${first.body.id}/confirm`, { token: first.body.token, patientId: 1 });
    expect(late.body.error.code).toBe('hold_expired');
  });

  it('is cleaned up by the background job', async () => {
    const s = await sitting();
    const h = await as(null, 'post', '/holds', { sittingId: s, serial: 1 });
    await run(pool, 'UPDATE appointments SET hold_expires_at = ? WHERE id = ?', [addMinutes(now(), -1), h.body.id]);
    await sweepHolds();
    expect(await row(pool, 'SELECT id FROM appointments WHERE id = ?', [h.body.id])).toBeUndefined();
  });

  it("can't be confirmed or released with the wrong token", async () => {
    const s = await sitting();
    const h = await as(null, 'post', '/holds', { sittingId: s, serial: 1 });
    expect((await as(USERS.asha, 'post', `/holds/${h.body.id}/confirm`, { token: 'guess', patientId: 1 })).status).toBe(404);
    await as(null, 'delete', `/holds/${h.body.id}`, { token: 'guess' });
    expect(await row(pool, 'SELECT id FROM appointments WHERE id = ?', [h.body.id])).toBeDefined();
  });

  it('refuses times in the past and serials that do not exist', async () => {
    const s = await sitting(1, 6, -25);
    expect((await as(null, 'post', '/holds', { sittingId: s, serial: 1 })).body.error.code).toBe('slot_gone');
    expect((await as(null, 'post', '/holds', { sittingId: s, serial: 99 })).status).toBe(409);
  });
});

describe('confirming', () => {
  it('books once, bills once and texts once when the reply is lost and the request is repeated', async () => {
    const s = await sitting();
    const h = await as(null, 'post', '/holds', { sittingId: s, serial: 2 });
    const send = () => as(USERS.asha, 'post', `/holds/${h.body.id}/confirm`, { token: h.body.token, patientId: 1 });
    const all = await Promise.all([send(), send(), send()]);
    expect(all.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(await rows(pool, 'SELECT id FROM invoices WHERE appointment_id = ?', [h.body.id])).toHaveLength(1);
    expect(await rows(pool, 'SELECT id FROM messages WHERE dedupe_key = ?', [`booked:${h.body.id}`])).toHaveLength(1);
  });

  it("won't book for a patient on someone else's number", async () => {
    const s = await sitting();
    const h = await as(null, 'post', '/holds', { sittingId: s, serial: 1 });
    expect((await as(USERS.asha, 'post', `/holds/${h.body.id}/confirm`, { token: h.body.token, patientId: 2 })).status).toBe(403);
  });

  it('allows one serial per patient in a sitting, and one doctor at a time', async () => {
    const start = 9000;
    const [a, b] = [await sitting(1, 6, start), await sitting(3, 6, start)];
    await run(pool, 'UPDATE sittings x JOIN sittings y ON y.id = ? SET x.starts_at = y.starts_at WHERE x.id = ?', [a, b]);
    await bookAs(USERS.asha, 1, a, 1);
    const again = await as(null, 'post', '/holds', { sittingId: a, serial: 2 });
    expect((await as(USERS.asha, 'post', `/holds/${again.body.id}/confirm`, { token: again.body.token, patientId: 1 })).body.error.code).toBe('already_booked');
    const clash = await as(null, 'post', '/holds', { sittingId: b, serial: 1 });
    expect((await as(USERS.asha, 'post', `/holds/${clash.body.id}/confirm`, { token: clash.body.token, patientId: 1 })).body.error.code).toBe('same_time');
  });

  it('gives a returning patient their existing record instead of a second one', async () => {
    const s = await sitting();
    const h = await as(null, 'post', '/holds', { sittingId: s, serial: 1 });
    expect((await as(USERS.babul, 'post', `/holds/${h.body.id}/confirm`, { token: h.body.token, newPatient: { name: '  BABUL ' } })).status).toBe(200);
    expect(await rows(pool, "SELECT id FROM patients WHERE phone = '01700555002'")).toHaveLength(1);
  });
});

describe('cancelling', () => {
  it('opens the time for others and drops the unpaid bill', async () => {
    const s = await sitting();
    const a = await bookNew(s, 1);
    expect((await as(a.userId, 'post', `/appointments/${a.id}/cancel`)).status).toBe(200);
    expect(await row(pool, 'SELECT void FROM invoices WHERE appointment_id = ?', [a.id])).toEqual({ void: 1 });
    await expect(bookNew(s, 1)).resolves.toBeDefined();
  });

  it("answers someone else's appointment as if it didn't exist", async () => {
    const a = await bookNew(await sitting(), 1);
    const stranger = await newcomer();
    expect((await as(stranger.userId, 'post', `/appointments/${a.id}/cancel`)).status).toBe(404);
    expect((await as(stranger.userId, 'get', `/appointments/${a.id}/queue`)).status).toBe(404);
  });
});
