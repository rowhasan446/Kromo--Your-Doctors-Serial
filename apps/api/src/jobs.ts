import { config } from './config.js';
import { pool, rows, run } from './db/pool.js';
import { rollDemo } from './db/demo.js';
import { publish } from './lib/live.js';
import { deliverTexts } from './lib/messages.js';
import { addDays, addMinutes, clinicDate, clinicMoment, now, weekday } from './lib/time.js';

/** Turns the weekly pattern into dated sittings for the next two weeks. Running it again adds nothing twice. */
export async function planSittings(days = 14, from = clinicDate()) {
  const patterns = await rows<{ doctor_id: number; branch_id: number; room: string; weekday: number; start_minute: number; end_minute: number }>(pool, 'SELECT * FROM schedules');
  const values: (string | number | Date)[][] = [];
  for (let i = 0; i <= days; i++) {
    const d = addDays(from, i);
    for (const p of patterns) if (p.weekday === weekday(d)) values.push([p.doctor_id, p.branch_id, p.room, d, clinicMoment(d, p.start_minute), clinicMoment(d, p.end_minute)]);
  }
  if (values.length) await pool.query('INSERT IGNORE INTO sittings (doctor_id, branch_id, room, clinic_date, starts_at, ends_at) VALUES ?', [values]);
}

/** Frees times whose hold ran out, so the booking page shows them again without anyone asking. */
export async function sweepHolds() {
  const old = await rows<{ sitting_id: number }>(pool, "SELECT DISTINCT sitting_id FROM appointments WHERE status = 'held' AND hold_expires_at <= ?", [now()]);
  if (!old.length) return;
  await run(pool, "DELETE FROM appointments WHERE status = 'held' AND hold_expires_at <= ?", [now()]);
  publish(...old.map((o) => ({ topic: 'sitting' as const, id: o.sitting_id })));
}

/** An hour after a sitting ends, close whatever was left open. */
export async function closeSittings() {
  const cut = addMinutes(now(), -60);
  await run(pool, "UPDATE appointments a JOIN sittings s ON s.id = a.sitting_id SET a.status = 'no_show', a.version = a.version + 1 WHERE a.status IN ('booked','stepped_out','waiting') AND s.ends_at < ? AND s.status = 'scheduled'", [cut]);
  await run(pool, "UPDATE appointments a JOIN sittings s ON s.id = a.sitting_id SET a.status = 'done', a.finished_at = s.ends_at, a.version = a.version + 1 WHERE a.status = 'with_doctor' AND s.ends_at < ?", [cut]);
}

const tidy = async () => {
  await run(pool, 'DELETE FROM sessions WHERE expires_at < ?', [now()]);
  await run(pool, 'DELETE FROM otp_codes WHERE expires_at < ?', [now()]);
  await run(pool, 'DELETE FROM report_shares WHERE expires_at < ?', [now()]);
};

/** Runs a round of jobs. A database lock makes sure only one server does it at a time. */
export async function runJobs(hourly: boolean) {
  const db = await pool.getConnection();
  try {
    const [got] = await rows<{ ok: number }>(db, "SELECT GET_LOCK('kromo_jobs', 0) AS ok");
    if (!got?.ok) return;
    try {
      const jobs = [sweepHolds, deliverTexts, ...(hourly ? [planSittings, closeSittings, tidy] : []), ...(config.DEMO_MODE ? [rollDemo] : [])] as (() => Promise<unknown>)[];
      for (const job of jobs) await job().catch((e) => console.error(JSON.stringify({ level: 'error', job: job.name, message: String(e) })));
    } finally {
      await rows(db, "SELECT RELEASE_LOCK('kromo_jobs')");
    }
  } finally {
    db.release();
  }
}

export function startJobs() {
  let round = 0, busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    await runJobs(round++ % 240 === 0).catch((e) => console.error(JSON.stringify({ level: 'error', job: 'round', message: String(e) })));
    busy = false;
  };
  void tick();
  const timer = setInterval(tick, 15_000);
  return () => clearInterval(timer);
}
