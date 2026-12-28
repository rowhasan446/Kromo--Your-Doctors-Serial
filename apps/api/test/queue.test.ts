import { describe, expect, it } from 'vitest';
import { addMinutes, now } from '../src/lib/time.js';
import { pairUp, paceOf, placeInQueue } from '../src/modules/queue.js';
import { as, bookNew, pool, row, rows, run, sitting, USERS } from './helpers.js';

const running = async (people: number) => {
  const s = await sitting();
  const list = [];
  for (let i = 1; i <= people; i++) {
    const a = await bookNew(s, i);
    await as(USERS.desk, 'post', `/appointments/${a.id}/check-in`);
    list.push(a);
  }
  return { s, list };
};

describe('calling patients', () => {
  it('calls one patient, not two, when the doctor and the desk press Next together', async () => {
    const { s, list } = await running(3);
    await as(USERS.dr1, 'post', `/sittings/${s}/next`, { current: null });
    const both = await Promise.all([as(USERS.dr1, 'post', `/sittings/${s}/next`, { current: list[0]!.id }), as(USERS.desk, 'post', `/sittings/${s}/next`, { current: list[0]!.id })]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await rows(pool, "SELECT serial FROM appointments WHERE sitting_id = ? AND status = 'with_doctor'", [s])).toEqual([{ serial: 2 }]);
  });

  it('skips someone who stepped out, keeps their place, and takes them next when they return', async () => {
    const { s, list } = await running(3);
    await as(list[0]!.userId, 'post', `/appointments/${list[0]!.id}/step-out`);
    expect((await as(USERS.dr1, 'post', `/sittings/${s}/next`, { current: null })).body.called.serial).toBe(2);
    await as(list[0]!.userId, 'post', `/appointments/${list[0]!.id}/step-in`);
    expect((await as(USERS.dr1, 'post', `/sittings/${s}/next`, { current: list[1]!.id })).body.called.serial).toBe(1);
  });

  it('texts a patient once when they are near', async () => {
    const { s, list } = await running(4);
    await as(USERS.dr1, 'post', `/sittings/${s}/next`, { current: null });
    await as(USERS.dr1, 'post', `/sittings/${s}/next`, { current: list[0]!.id });
    expect(await rows(pool, 'SELECT id FROM messages WHERE dedupe_key = ?', [`near:${list[2]!.id}`])).toHaveLength(1);
  });

  it("refuses another doctor's queue and another branch's desk", async () => {
    const { s, list } = await running(1);
    expect((await as(USERS.dr2, 'post', `/sittings/${s}/next`, { current: null })).status).toBe(403);
    expect((await as(USERS.otherDesk, 'post', `/appointments/${list[0]!.id}/no-show`)).status).toBe(403);
  });
});

describe('estimates', () => {
  const at = new Date('2027-01-04T05:00:00Z');
  const q = (id: number, status: string, slot: number, called?: number, finished?: number) => ({ id, serial: id, status, slot_at: addMinutes(at, slot), called_at: called === undefined ? null : addMinutes(at, called), finished_at: finished === undefined ? null : addMinutes(at, finished) }) as never;
  const s = { starts_at: addMinutes(at, -60), slot_minutes: 10 };

  it('counts the person inside, and never promises a time before the booked one', () => {
    const queue = [q(1, 'with_doctor', -10, -4), q(2, 'waiting', 0), q(3, 'waiting', 60)];
    expect(placeInQueue(queue, queue[1]!, s, at)).toMatchObject({ ahead: 1, expectedAt: addMinutes(at, 6) });
    expect(placeInQueue(queue, queue[2]!, s, at)).toMatchObject({ ahead: 2, expectedAt: addMinutes(at, 60) });
  });
  it("learns the doctor's real pace after three visits", () => {
    expect(paceOf([q(1, 'done', 0, 0, 20), q(2, 'done', 0, 20, 40)], 10)).toBe(10);
    expect(paceOf([q(1, 'done', 0, 0, 20), q(2, 'done', 0, 20, 40), q(3, 'done', 0, 40, 60)], 10)).toBe(20);
  });
  it('stops counting people who never came', () => {
    const queue = [q(1, 'booked', -30), q(2, 'waiting', 0)];
    expect(placeInQueue(queue, queue[1]!, s, at).ahead).toBe(0);
  });
  it('keeps the same time for as many moved patients as it can', () => {
    const m = (n: number) => addMinutes(at, n);
    const people = [{ n: 'a', slot_at: m(0) }, { n: 'b', slot_at: m(10) }];
    const pairs = pairUp(people, [{ serial: 1, at: m(10) }, { serial: 2, at: m(20) }]);
    expect(pairs.get(people[1]!)!.serial).toBe(1);
    expect(pairs.get(people[0]!)!.serial).toBe(2);
  });
});

describe('when a doctor leaves early', () => {
  const twoSittings = async () => {
    const start = 30_000 + Math.floor(Math.random() * 1e6);
    return [await sitting(1, 6, start), await sitting(2, 6, start)] as const;
  };
  const leaveAfter = async (s: number, slots: number) => {
    const { starts_at } = (await row<{ starts_at: Date }>(pool, 'SELECT starts_at FROM sittings WHERE id = ?', [s]))!;
    return as(USERS.desk, 'post', `/sittings/${s}/change`, { leavesAt: addMinutes(starts_at, slots * 10).toISOString(), reason: 'Family emergency' });
  };

  it('finds who is affected, moves them all at once and texts each of them', async () => {
    const [from, to] = await twoSittings();
    await bookNew(from, 1);
    const late = [await bookNew(from, 4), await bookNew(from, 6)];
    expect((await leaveAfter(from, 3)).body.affected).toBe(2);
    expect((await as(USERS.desk, 'get', `/sittings/${from}/options`)).body.options[0]).toMatchObject({ sittingId: to });
    expect((await as(USERS.desk, 'post', `/sittings/${from}/move`, { toSittingId: to })).body.moved).toBe(2);
    expect(await rows(pool, 'SELECT serial FROM appointments WHERE sitting_id = ? ORDER BY serial', [to])).toEqual([{ serial: 4 }, { serial: 6 }]);
    for (const a of late) expect(await rows(pool, 'SELECT id FROM messages WHERE phone = ?', [a.phone])).toHaveLength(3); // booked, change, moved
  });

  it('moves nobody when there is not room for everybody', async () => {
    const [from, to] = await twoSittings();
    for (const n of [4, 5, 6]) await bookNew(from, n);
    for (const n of [1, 2, 3, 4]) await bookNew(to, n);
    await leaveAfter(from, 3);
    const r = await as(USERS.desk, 'post', `/sittings/${from}/move`, { toSittingId: to });
    expect(r.body.error.code).toBe('not_enough_room');
    expect(await rows(pool, 'SELECT id FROM appointments WHERE sitting_id = ?', [from])).toHaveLength(3);
  });

  it('undoes the patients already moved if one of them fails halfway', async () => {
    const [from, to] = await twoSittings();
    await bookNew(from, 4);
    const double = await bookNew(from, 5);
    // This patient also has a serial with the other doctor, at a different time.
    await run(pool, "INSERT INTO appointments (sitting_id, patient_id, serial, slot_at, status) VALUES (?, ?, 1, ?, 'booked')", [to, double.patientId, now()]);
    await leaveAfter(from, 3);
    const { options } = (await as(USERS.desk, 'get', `/sittings/${from}/options`)).body;
    expect(options.map((o: { sittingId: number }) => o.sittingId)).not.toContain(to);
    const r = await as(USERS.desk, 'post', `/sittings/${from}/move`, { toSittingId: to });
    expect(r.body.error.code).toBe('already_booked');
    expect(await rows(pool, 'SELECT serial FROM appointments WHERE sitting_id = ? ORDER BY serial', [from])).toEqual([{ serial: 4 }, { serial: 5 }]);
    expect(await rows(pool, "SELECT id FROM messages WHERE dedupe_key LIKE ?", [`moved:%:${to}:%`])).toHaveLength(0);
  });

  it('survives bookings arriving while patients are being moved', async () => {
    const [from, to] = await twoSittings();
    for (const n of [4, 5]) await bookNew(from, n);
    await leaveAfter(from, 3);
    await Promise.all([as(USERS.desk, 'post', `/sittings/${from}/move`, { toSittingId: to }), ...[1, 2, 3, 4, 5, 6].map((serial) => as(null, 'post', '/holds', { sittingId: to, serial }))]);
    const taken = await rows<{ serial: number }>(pool, "SELECT serial FROM appointments WHERE sitting_id = ? AND status <> 'cancelled'", [to]);
    expect(new Set(taken.map((t) => t.serial)).size).toBe(taken.length);
    expect([0, 2]).toContain((await rows(pool, 'SELECT id FROM appointments WHERE sitting_id = ?', [from])).length);
  });

  it("doesn't tell patients the doctor's private reason", async () => {
    const [from] = await twoSittings();
    const a = await bookNew(from, 5);
    await leaveAfter(from, 3);
    const seen = [await as(a.userId, 'get', `/appointments/${a.id}/queue`), await as(null, 'get', '/doctors')];
    expect(seen[0]!.body.needsNewTime).toBe(true);
    for (const r of seen) expect(JSON.stringify(r.body)).not.toContain('Family emergency');
  });

  it('stops new bookings after the time the doctor leaves', async () => {
    const [from] = await twoSittings();
    await leaveAfter(from, 3);
    expect((await as(null, 'post', '/holds', { sittingId: from, serial: 5 })).status).toBe(409);
    expect((await as(null, 'post', '/holds', { sittingId: from, serial: 2 })).status).toBe(200);
  });
});
