import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { deliverTexts, queueText } from '../src/lib/messages.js';
import { transaction } from '../src/db/pool.js';
import { addMinutes, now } from '../src/lib/time.js';
import { as, bookNew, pool, row, rows, run, sitting, USERS } from './helpers.js';

const bill = async () => {
  const a = await bookNew(await sitting(), 1); // fee is 800
  return (await row<{ id: number }>(pool, 'SELECT id FROM invoices WHERE appointment_id = ?', [a.id]))!.id;
};
const pay = (id: number, amount: number, requestKey: string = randomUUID()) => as(USERS.desk, 'post', `/invoices/${id}/payments`, { amount, method: 'cash', requestKey });
const state = (id: number) => row(pool, 'SELECT total, discount, paid, refunded FROM invoices WHERE id = ?', [id]);
/** The running totals must always equal the ledger. */
const ledgerAgrees = async (id: number) => {
  const l = await row<{ paid: number; refunded: number }>(pool, "SELECT COALESCE(SUM(IF(kind='payment',amount,0)),0) AS paid, COALESCE(SUM(IF(kind='refund',amount,0)),0) AS refunded FROM payments WHERE invoice_id = ?", [id]);
  expect(await state(id)).toMatchObject(l!);
};

describe('payments', () => {
  it('takes part payments and refuses more than is owed', async () => {
    const id = await bill();
    expect((await pay(id, 500)).body.due).toBe(300);
    expect((await pay(id, 400)).body.error).toMatchObject({ code: 'too_much', details: { due: 300 } });
    expect((await pay(id, 300)).body.due).toBe(0);
    await ledgerAgrees(id);
  });

  it('never collects more than the bill when several desks take payment at once', async () => {
    const id = await bill();
    const r = await Promise.all(Array.from({ length: 10 }, () => pay(id, 300)));
    expect(r.filter((x) => x.status === 200)).toHaveLength(2);
    expect(await state(id)).toMatchObject({ paid: 600 });
    await ledgerAgrees(id);
  });

  it('records a double-clicked payment once', async () => {
    const id = await bill();
    const key = randomUUID();
    const r = await Promise.all([pay(id, 200, key), pay(id, 200, key), pay(id, 200, key)]);
    expect(r.every((x) => x.status === 200)).toBe(true);
    expect(await state(id)).toMatchObject({ paid: 200 });
    expect((await pay(id, 100, key)).body.error.code).toBe('key_reused');
  });

  it('refuses amounts that are zero, negative or in fractions', async () => {
    const id = await bill();
    for (const n of [0, -5, 10.5]) expect((await pay(id, n)).status).toBe(422);
  });
});

describe('discounts and refunds', () => {
  const ask = (id: number, kind: string, amount: number) => as(USERS.desk, 'post', `/invoices/${id}/requests`, { kind, amount, reason: 'Doctor was away' });
  const pending = async (id: number) => (await row<{ id: number }>(pool, "SELECT id FROM approvals WHERE invoice_id = ? AND status = 'pending'", [id]))!.id;

  it('changes nothing until a manager approves, and then only once', async () => {
    const id = await bill();
    await pay(id, 800);
    await ask(id, 'refund', 800);
    expect(await state(id)).toMatchObject({ refunded: 0 });
    const a = await pending(id);
    expect((await as(USERS.desk, 'post', `/approvals/${a}/decide`, { approve: true })).status).toBe(403);
    const both = await Promise.all([as(USERS.boss, 'post', `/approvals/${a}/decide`, { approve: true }), as(USERS.boss, 'post', `/approvals/${a}/decide`, { approve: true })]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await state(id)).toEqual({ total: 800, discount: 800, paid: 800, refunded: 800 });
    await ledgerAgrees(id);
  });

  it("can't refund more than was paid, or discount more than is owed", async () => {
    const id = await bill();
    await pay(id, 300);
    expect((await ask(id, 'refund', 400)).status).toBe(422);
    expect((await ask(id, 'discount', 600)).status).toBe(422);
  });

  it('checks again at approval, in case the bill was paid meanwhile', async () => {
    const id = await bill();
    await ask(id, 'discount', 500);
    await pay(id, 800);
    expect((await as(USERS.boss, 'post', `/approvals/${await pending(id)}/decide`, { approve: true })).status).toBe(422);
    expect(await state(id)).toMatchObject({ discount: 0 });
  });
});

describe('texts', () => {
  it('are not sent when the change they announce is undone', async () => {
    await expect(transaction(async (db) => { await queueText(db, '01700555001', 'ghost', 'ghost'); throw new Error('halfway'); })).rejects.toThrow('halfway');
    expect(await rows(pool, "SELECT id FROM messages WHERE dedupe_key = 'ghost'")).toHaveLength(0);
  });
  it('are tried again later when the gateway is down, then given up on', async () => {
    await run(pool, "UPDATE messages SET status = 'sent'");
    await queueText(pool, '01700555001', 'hello', 'retry-me');
    const down = async () => { throw new Error('gateway down'); };
    await deliverTexts(down);
    const m = await row<{ attempts: number; status: string; next_try_at: Date }>(pool, "SELECT * FROM messages WHERE dedupe_key = 'retry-me'");
    expect(m).toMatchObject({ attempts: 1, status: 'pending' });
    expect(m!.next_try_at > now()).toBe(true);
    const due = () => run(pool, "UPDATE messages SET next_try_at = ? WHERE dedupe_key = 'retry-me'", [addMinutes(now(), -1)]);
    for (let i = 0; i < 4; i++) { await due(); await deliverTexts(down); }
    expect(await row(pool, "SELECT status, attempts FROM messages WHERE dedupe_key = 'retry-me'")).toEqual({ status: 'failed', attempts: 5 });
  });
});
