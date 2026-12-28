import { config } from '../config.js';
import { isDuplicate, pool, rows, run, type Db } from '../db/pool.js';
import { addMinutes, now } from './time.js';

/** Queues a text in the caller's transaction: if the change is undone, the text is never sent. */
export async function queueText(db: Db, phone: string, body: string, dedupeKey?: string) {
  try {
    await run(db, 'INSERT INTO messages (phone, body, dedupe_key, next_try_at) VALUES (?, ?, ?, ?)', [phone, body, dedupeKey ?? null, now()]);
  } catch (e) {
    if (!isDuplicate(e, 'dedupe_key')) throw e;
  }
}

export type SendText = (phone: string, body: string) => Promise<void>;
/** Stands in for a real SMS gateway. Swapping in a real one means replacing this function. */
export const sendText: SendText = async (phone, body) => {
  if (config.NODE_ENV === 'development' && !config.DEMO_MODE) console.log(`[text to ${phone}] ${body}`);
};

const MAX_ATTEMPTS = 5;

/** Delivers waiting texts, backing off 1, 2, 4, 8 minutes when the gateway fails. */
export async function deliverTexts(send: SendText = sendText) {
  const due = await rows<{ id: number; phone: string; body: string; attempts: number }>(
    pool, "SELECT id, phone, body, attempts FROM messages WHERE status = 'pending' AND next_try_at <= ? ORDER BY id LIMIT 50", [now()],
  );
  for (const m of due) {
    try {
      await send(m.phone, m.body);
      await run(pool, "UPDATE messages SET status = 'sent', sent_at = ?, attempts = attempts + 1 WHERE id = ?", [now(), m.id]);
    } catch {
      const attempts = m.attempts + 1;
      await run(pool, 'UPDATE messages SET attempts = ?, status = ?, next_try_at = ? WHERE id = ?',
        [attempts, attempts >= MAX_ATTEMPTS ? 'failed' : 'pending', addMinutes(now(), 2 ** (attempts - 1)), m.id]);
    }
  }
  return due.length;
}
