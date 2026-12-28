import { run, type Db } from '../db/pool.js';
import type { User } from './auth.js';

export interface Change {
  action: string;
  entity: 'patient' | 'appointment' | 'sitting' | 'invoice' | 'sample' | 'visit' | 'user';
  id: number | null;
  branchId?: number | null;
  before?: object;
  after?: object;
  reason?: string;
}

/** Records who did what, inside the caller's transaction, so a change can't be saved without its record. */
export async function audit(db: Db, actor: User | null, c: Change) {
  await run(
    db,
    `INSERT INTO audit_log (actor_id, actor_name, actor_role, branch_id, action, entity, entity_id, before_json, after_json, reason)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      actor?.id ?? null, actor?.name ?? 'Kromo', actor?.role ?? 'system', c.branchId ?? actor?.branchId ?? null,
      c.action, c.entity, c.id, c.before ? JSON.stringify(c.before) : null, c.after ? JSON.stringify(c.after) : null, c.reason ?? null,
    ],
  );
}
