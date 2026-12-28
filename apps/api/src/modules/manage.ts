import { z } from 'zod';
import { pool, rows } from '../db/pool.js';
import { id, route } from '../lib/route.js';
import { clinicDate, clinicMoment, now } from '../lib/time.js';
import { date } from './shared.js';

route({
  method: 'get', path: '/manage/summary', tag: 'Management', summary: 'One day across all branches: waits, patients, money and report times', access: ['manager'], query: z.object({ date: date.optional() }),
  handler: async ({ query }) => {
    const day = query.date ?? clinicDate();
    const from = clinicMoment(day, 0), to = clinicMoment(day, 1440);
    const span = [from, to];
    const [branches, seen, waits, billed, taken, reports, doctors] = await Promise.all([
      rows<{ id: number; name: string }>(pool, 'SELECT id, name FROM branches ORDER BY id'),
      rows<{ branch: number; seen: number; missed: number }>(pool, "SELECT s.branch_id AS branch, SUM(a.status IN ('done','with_doctor')) AS seen, SUM(a.status = 'no_show') AS missed FROM appointments a JOIN sittings s ON s.id = a.sitting_id WHERE a.slot_at >= ? AND a.slot_at < ? GROUP BY s.branch_id", span),
      rows<{ branch: number; hour: number; minutes: number; n: number }>(pool, `SELECT s.branch_id AS branch, HOUR(DATE_ADD(a.arrived_at, INTERVAL 6 HOUR)) AS hour, AVG(TIMESTAMPDIFF(SECOND, a.arrived_at, a.called_at)) / 60 AS minutes, COUNT(*) AS n
        FROM appointments a JOIN sittings s ON s.id = a.sitting_id WHERE a.arrived_at >= ? AND a.arrived_at < ? AND a.called_at IS NOT NULL GROUP BY branch, hour ORDER BY hour`, span),
      rows<{ branch: number; billed: number; owed: number }>(pool, 'SELECT branch_id AS branch, SUM(total - discount) AS billed, SUM(total - discount - paid + refunded) AS owed FROM invoices WHERE created_at >= ? AND created_at < ? AND NOT void GROUP BY branch_id', span),
      rows<{ branch: number; collected: number; refunded: number }>(pool, "SELECT i.branch_id AS branch, SUM(IF(p.kind = 'payment', p.amount, 0)) AS collected, SUM(IF(p.kind = 'refund', p.amount, 0)) AS refunded FROM payments p JOIN invoices i ON i.id = p.invoice_id WHERE p.created_at >= ? AND p.created_at < ? GROUP BY i.branch_id", span),
      rows<{ branch: number; released: number; onTime: number }>(pool, "SELECT branch_id AS branch, COUNT(*) AS released, SUM(released_at <= promised_at) AS onTime FROM samples WHERE status = 'released' AND released_at >= ? AND released_at < ? GROUP BY branch_id", span),
      rows(pool, `SELECT u.name, d.specialty, b.name AS branch, s.status = 'cancelled' AS cancelled, s.leaves_at IS NOT NULL AS leftEarly, COUNT(a.id) AS booked, FLOOR(TIMESTAMPDIFF(MINUTE, s.starts_at, COALESCE(s.leaves_at, s.ends_at)) / d.slot_minutes) AS slots
        FROM sittings s JOIN doctors d ON d.id = s.doctor_id JOIN users u ON u.id = d.user_id JOIN branches b ON b.id = s.branch_id LEFT JOIN appointments a ON a.sitting_id = s.id AND a.status NOT IN ('held','cancelled')
        WHERE s.starts_at >= ? AND s.starts_at < ? GROUP BY s.id, u.name, d.specialty, b.name, s.status, s.leaves_at, s.starts_at, s.ends_at, d.slot_minutes ORDER BY s.starts_at LIMIT 60`, span),
    ]);
    const n = (v: unknown) => Number(v ?? 0);
    return {
      date: day,
      branches: branches.map((b) => {
        const w = waits.filter((x) => x.branch === b.id);
        const people = w.reduce((t, x) => t + n(x.n), 0);
        const s = seen.find((x) => x.branch === b.id), i = billed.find((x) => x.branch === b.id), t = taken.find((x) => x.branch === b.id), r = reports.find((x) => x.branch === b.id);
        return {
          ...b, seen: n(s?.seen), missed: n(s?.missed), collected: n(t?.collected) - n(t?.refunded), refunded: n(t?.refunded), billed: n(i?.billed), owed: n(i?.owed), released: n(r?.released), onTime: n(r?.onTime),
          wait: people ? w.reduce((a, x) => a + n(x.minutes) * n(x.n), 0) / people : null,
          byHour: w.map((x) => ({ hour: x.hour, minutes: Math.round(n(x.minutes)) })),
        };
      }),
      doctors,
    };
  },
});

route({
  method: 'get', path: '/manage/log', tag: 'Management', summary: 'Who changed what, when and why', access: ['manager'],
  query: z.object({ before: id.optional(), q: z.string().trim().max(60).optional(), changes: z.enum(['true', 'false']).optional().describe('Only corrections, money decisions and schedule changes') }),
  handler: ({ query }) => rows(pool, `SELECT l.id, l.at, l.actor_name AS actor, l.actor_role AS role, l.action, l.entity, l.entity_id AS entityId, l.before_json AS \`before\`, l.after_json AS \`after\`, l.reason, b.name AS branch
    FROM audit_log l LEFT JOIN branches b ON b.id = l.branch_id WHERE l.id < ? AND (? OR l.actor_name LIKE ? OR l.action LIKE ?) AND (? OR l.reason IS NOT NULL) ORDER BY l.id DESC LIMIT 40`,
    [query.before ?? Number.MAX_SAFE_INTEGER, !query.q, `%${query.q ?? ''}%`, `%${query.q ?? ''}%`, query.changes !== 'true']),
});

route({
  method: 'get', path: '/health', tag: 'Management', summary: 'Whether the server and its database are working', access: 'anyone',
  handler: async () => { await rows(pool, 'SELECT 1'); return { ok: true, at: now() }; },
});
