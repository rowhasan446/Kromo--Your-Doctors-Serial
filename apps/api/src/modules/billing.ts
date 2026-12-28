import { z } from 'zod';
import { pool, row, rows, run, transaction, type Db } from '../db/pool.js';
import { audit } from '../lib/audit.js';
import { inBranch } from '../lib/auth.js';
import { conflict, invalid, notFound } from '../lib/errors.js';
import { publish } from '../lib/live.js';
import { id, idParam, route } from '../lib/route.js';
import { now } from '../lib/time.js';
import { reason } from './shared.js';

interface Invoice { id: number; patient_id: number; branch_id: number; appointment_id: number | null; total: number; discount: number; paid: number; refunded: number; void: number }
const taka = (n: number) => `৳${n.toLocaleString('en-IN')}`;
const dueOn = (i: Invoice) => i.total - i.discount - i.paid + i.refunded;

async function lockInvoice(db: Db, invoiceId: number) {
  const i = await row<Invoice>(db, 'SELECT * FROM invoices WHERE id = ? FOR UPDATE', [invoiceId]);
  if (!i) throw notFound('bill');
  return i;
}

route({
  method: 'get', path: '/patients/:id/invoices', tag: 'Billing', summary: "A patient's bills at this branch", access: ['receptionist', 'manager'], params: idParam,
  handler: ({ params, user }) => rows(pool, `SELECT i.id, i.total, i.discount, i.paid, i.refunded, i.total - i.discount - i.paid + i.refunded AS due, i.appointment_id AS appointmentId,
      COALESCE((SELECT slot_at FROM appointments WHERE id = i.appointment_id), i.created_at) AS at,
      (SELECT GROUP_CONCAT(description SEPARATOR ', ') FROM invoice_items WHERE invoice_id = i.id) AS what,
      (SELECT COUNT(*) FROM approvals WHERE invoice_id = i.id AND status = 'pending') AS pending
    FROM invoices i WHERE i.patient_id = ? AND NOT i.void AND (? OR i.branch_id = ?) ORDER BY i.id DESC LIMIT 20`, [params.id, user.role === 'manager', user.branchId]),
});

route({
  method: 'post', path: '/invoices/:id/payments', tag: 'Billing', summary: 'Take a full or part payment. Safe to send twice with the same requestKey.', access: ['receptionist'], params: idParam,
  body: z.object({ amount: z.number().int().positive(), method: z.enum(['cash', 'card', 'mobile']), requestKey: z.string().min(8).max(64) }),
  handler: async ({ params, body, user }) => {
    const result = await transaction(async (db) => {
      const i = await lockInvoice(db, params.id);
      inBranch(user, i.branch_id);
      const before = await row<{ invoice_id: number; amount: number }>(db, 'SELECT invoice_id, amount FROM payments WHERE request_key = ?', [body.requestKey]);
      if (before) {
        if (before.invoice_id !== i.id || before.amount !== body.amount) throw conflict('key_reused', 'This request was already used for a different payment.');
        return { due: dueOn(i), repeated: true, branchId: i.branch_id };
      }
      if (i.void) throw conflict('void', 'This bill was cancelled with its appointment.');
      if (body.amount > dueOn(i)) throw conflict('too_much', dueOn(i) > 0 ? `Only ${taka(dueOn(i))} is owed on this bill.` : 'This bill is already fully paid.', { due: dueOn(i) });
      await run(db, "INSERT INTO payments (invoice_id, kind, amount, method, request_key, taken_by) VALUES (?, 'payment', ?, ?, ?, ?)", [i.id, body.amount, body.method, body.requestKey, user.id]);
      await run(db, 'UPDATE invoices SET paid = paid + ? WHERE id = ?', [body.amount, i.id]);
      await audit(db, user, { action: 'took payment', entity: 'invoice', id: i.id, branchId: i.branch_id, before: { due: dueOn(i) }, after: { due: dueOn(i) - body.amount } });
      return { due: dueOn(i) - body.amount, repeated: false, branchId: i.branch_id };
    });
    publish({ topic: 'billing', branchId: result.branchId });
    return { due: result.due, repeated: result.repeated };
  },
});

route({
  method: 'post', path: '/invoices/:id/requests', tag: 'Billing', summary: 'Ask a manager for a discount or refund', access: ['receptionist'], params: idParam,
  body: z.object({ kind: z.enum(['discount', 'refund']), amount: z.number().int().positive(), reason }),
  handler: async ({ params, body, user }) => {
    const branchId = await transaction(async (db) => {
      const i = await lockInvoice(db, params.id);
      inBranch(user, i.branch_id);
      if (await row(db, "SELECT id FROM approvals WHERE invoice_id = ? AND status = 'pending'", [i.id])) throw conflict('already_asked', 'A request for this bill is already waiting for a manager.');
      checkRoom(i, body.kind, body.amount);
      await run(db, 'INSERT INTO approvals (invoice_id, kind, amount, reason, requested_by) VALUES (?, ?, ?, ?, ?)', [i.id, body.kind, body.amount, body.reason, user.id]);
      await audit(db, user, { action: `asked for ${body.kind}`, entity: 'invoice', id: i.id, branchId: i.branch_id, after: { amount: body.amount }, reason: body.reason });
      return i.branch_id;
    });
    publish({ topic: 'billing', branchId });
  },
});

function checkRoom(i: Invoice, kind: 'discount' | 'refund', amount: number) {
  const most = kind === 'refund' ? i.paid - i.refunded : dueOn(i);
  if (amount > most) throw invalid('too_much', kind === 'refund' ? `Only ${taka(most)} was paid on this bill.` : `Only ${taka(most)} is still owed on this bill.`);
}

route({
  method: 'get', path: '/approvals', tag: 'Billing', summary: 'Discounts and refunds waiting for a decision', access: ['manager'],
  handler: () => rows(pool, `SELECT a.id, a.kind, a.amount, a.reason, a.created_at AS createdAt, u.name AS askedBy, p.name AS patient, b.name AS branch, i.id AS invoiceId, i.total, i.paid
    FROM approvals a JOIN invoices i ON i.id = a.invoice_id JOIN patients p ON p.id = i.patient_id JOIN branches b ON b.id = i.branch_id JOIN users u ON u.id = a.requested_by WHERE a.status = 'pending' ORDER BY a.id`),
});

route({
  method: 'post', path: '/approvals/:id/decide', tag: 'Billing', summary: 'Approve or refuse a discount or refund', access: ['manager'], params: idParam, body: z.object({ approve: z.boolean() }),
  handler: async ({ params, body, user }) => {
    const branchId = await transaction(async (db) => {
      const peek = await row<{ invoice_id: number }>(db, 'SELECT invoice_id FROM approvals WHERE id = ?', [params.id]);
      if (!peek) throw notFound('request');
      const i = await lockInvoice(db, peek.invoice_id);
      const a = (await row<{ id: number; kind: 'discount' | 'refund'; amount: number; reason: string; status: string }>(db, 'SELECT * FROM approvals WHERE id = ? FOR UPDATE', [params.id]))!;
      if (a.status !== 'pending') throw conflict('already_decided', `Another manager already ${a.status} this.`);
      if (body.approve) {
        checkRoom(i, a.kind, a.amount);
        if (a.kind === 'discount') await run(db, 'UPDATE invoices SET discount = discount + ? WHERE id = ?', [a.amount, i.id]);
        else {
          await run(db, "INSERT INTO payments (invoice_id, kind, amount, method, request_key, taken_by) VALUES (?, 'refund', ?, 'cash', ?, ?)", [i.id, a.amount, `approval-${a.id}`, user.id]);
          // A refund also takes the amount off the bill, so the patient isn't shown as owing it again.
          await run(db, 'UPDATE invoices SET refunded = refunded + ?, discount = discount + ? WHERE id = ?', [a.amount, a.amount, i.id]);
        }
      }
      await run(db, 'UPDATE approvals SET status = ?, decided_by = ?, decided_at = ? WHERE id = ?', [body.approve ? 'approved' : 'rejected', user.id, now(), a.id]);
      await audit(db, user, { action: `${body.approve ? 'approved' : 'refused'} ${a.kind}`, entity: 'invoice', id: i.id, branchId: i.branch_id, after: { amount: a.amount }, reason: a.reason });
      return i.branch_id;
    });
    publish({ topic: 'billing', branchId });
  },
});

route({
  method: 'get', path: '/tests', tag: 'Lab', summary: 'Tests the lab offers', access: ['receptionist', 'doctor', 'technician', 'pathologist', 'manager'],
  handler: () => rows(pool, 'SELECT id, name, tube, price, promise_minutes AS promiseMinutes FROM tests ORDER BY name'),
});

route({
  method: 'post', path: '/lab-orders', tag: 'Lab', summary: 'Order tests: one bill, and one sample for each test', access: ['receptionist', 'doctor'],
  body: z.object({ patientId: id, testIds: z.array(id).min(1).max(10) }),
  handler: async ({ body, user }) => {
    const branchId = user.branchId!;
    const order = await transaction(async (db) => {
      if (!(await row(db, 'SELECT id FROM patients WHERE id = ?', [body.patientId]))) throw notFound('patient');
      const tests = await rows<{ id: number; name: string; price: number }>(db, 'SELECT id, name, price FROM tests WHERE id IN (?)', [body.testIds]);
      if (tests.length !== new Set(body.testIds).size) throw invalid('unknown_test', 'One of those tests is not offered here.');
      const total = tests.reduce((n, t) => n + t.price, 0);
      const bill = await run(db, 'INSERT INTO invoices (patient_id, branch_id, total) VALUES (?, ?, ?)', [body.patientId, branchId, total]);
      for (const t of tests) {
        await run(db, 'INSERT INTO invoice_items (invoice_id, description, amount) VALUES (?, ?, ?)', [bill.insertId, t.name, t.price]);
        await run(db, 'INSERT INTO samples (patient_id, branch_id, test_id, invoice_id, ordered_by) VALUES (?, ?, ?, ?, ?)', [body.patientId, branchId, t.id, bill.insertId, user.id]);
      }
      await audit(db, user, { action: 'ordered tests', entity: 'invoice', id: bill.insertId, branchId, after: { tests: tests.map((t) => t.name).join(', ') } });
      return { invoiceId: bill.insertId, total };
    });
    publish({ topic: 'lab', branchId }, { topic: 'billing', branchId });
    return order;
  },
});
