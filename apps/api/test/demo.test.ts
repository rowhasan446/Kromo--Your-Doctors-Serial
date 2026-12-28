import { describe, expect, it } from 'vitest';
import { dice, fill, keepMoving, moveQueues, TARGET } from '../src/db/demo.js';
import { transaction } from '../src/db/pool.js';
import { addMinutes, now } from '../src/lib/time.js';
import { patient, pool, row, rows, run, sitting } from './helpers.js';

type Target = Parameters<typeof keepMoving>[1];
let n = 0;
/** A sitting that has just begun, with made-up patients booked at the given serials. */
async function begun(serials: number[], doctor = 1) {
  const id = await sitting(doctor, 24, -n * 600);
  n++;
  const s = (await row<Target>(pool, `${TARGET} WHERE s.id = ?`, [id]))!;
  for (const serial of serials) {
    const p = await patient(`Made Up ${id} ${serial}`, `017005551${String(serial).padStart(2, '0')}`);
    await run(pool, "INSERT INTO appointments (sitting_id, patient_id, serial, slot_at, status) VALUES (?, ?, ?, ?, 'booked')", [id, p, serial, addMinutes(s.starts_at, (serial - 1) * 10)]);
  }
  const tick = (minutes: number) => transaction((db) => keepMoving(db, s, addMinutes(s.starts_at, minutes)));
  const queue = async () => Object.fromEntries((await rows<{ serial: number; status: string }>(pool, 'SELECT serial, status FROM appointments WHERE sitting_id = ? ORDER BY serial', [id])).map((a) => [a.serial, a.status]));
  return { id, tick, queue };
}

describe('the demo clinic', () => {
  it('gives the demo patient a place, and never calls them by itself', async () => {
    await patient('Star', '01700555018');
    await patient('Star Two', '01700555018');
    const { id, tick, queue } = await begun([1, 2, 3, 5, 8]);
    expect(await tick(0)).toBe(true);
    expect(await queue()).toMatchObject({ 1: 'with_doctor', 2: 'waiting', 3: 'waiting', 4: 'waiting', 5: 'booked', 8: 'booked' });
    expect(await tick(1)).toBe(false); // nothing to do a moment later
    await tick(13); await tick(26); await tick(39); await tick(90);
    expect(await queue()).toMatchObject({ 1: 'done', 2: 'done', 4: 'waiting' });
    const star = "SELECT a.id, a.status FROM appointments a JOIN patients p ON p.id = a.patient_id WHERE a.sitting_id = ? AND p.phone = '01700555018'";
    expect(await rows(pool, star, [id])).toHaveLength(1);
    await run(pool, "UPDATE appointments SET status = 'cancelled' WHERE id = ?", [(await row<{ id: number }>(pool, star, [id]))!.id]);
    await tick(91);
    expect(await rows(pool, star, [id])).toHaveLength(1); // a cancelled place stays cancelled
  });

  it('catches up after the server slept, and leaves a visitor\'s own booking alone', async () => {
    const { id, tick, queue } = await begun([1, 2, 3, 10, 11, 12], 2);
    const mine = await patient('Visitor', '01800000001');
    await run(pool, "INSERT INTO appointments (sitting_id, patient_id, serial, slot_at, status) SELECT id, ?, 4, starts_at + INTERVAL 30 MINUTE, 'booked' FROM sittings WHERE id = ?", [mine, id]);
    await tick(95);
    expect(await queue()).toEqual({ 1: 'done', 2: 'done', 3: 'done', 4: 'booked', 10: 'with_doctor', 11: 'waiting', 12: 'waiting' });
  });

  it('does not book the demo patient before a sitting starts, but seats them once it has', async () => {
    for (let i = 20; i < 50; i++) await patient(`Made Up ${i}`, `017005552${i}`);
    const id = await sitting(1, 24, 90_000);
    const s = (await row<Target>(pool, `${TARGET} WHERE s.id = ?`, [id]))!;
    const star = () => rows<{ status: string }>(pool, "SELECT a.status FROM appointments a JOIN patients p ON p.id = a.patient_id WHERE a.sitting_id = ? AND p.phone = '01700555018'", [id]);
    await transaction((db) => fill(db, s, 'live', dice(3)));
    expect(await star()).toEqual([]);
    await transaction((db) => keepMoving(db, s, s.starts_at));
    expect(await star()).toEqual([{ status: 'waiting' }]);
  });

  it('keeps a sitting moving through its last hour', async () => {
    const { id, queue } = await begun([], 2);
    const from = addMinutes(now(), -200);
    await run(pool, 'UPDATE sittings SET starts_at = ?, ends_at = ? WHERE id = ?', [from, addMinutes(from, 240), id]);
    const p = await patient('Made Up Late', '01700555231');
    await run(pool, "INSERT INTO appointments (sitting_id, patient_id, serial, slot_at, status) VALUES (?, ?, 21, ?, 'booked')", [id, p, now()]);
    await moveQueues();
    expect(await queue()).toMatchObject({ 21: 'with_doctor' });
  });

  it('does nothing before the sitting starts', async () => {
    const { tick } = await begun([1], 3);
    expect(await tick(-5)).toBe(false);
  });
});
