import type { Request, Response } from 'express';
import { config, SESSION_HOURS } from '../config.js';
import { pool, row, run, type Db } from '../db/pool.js';
import { hash, newToken } from './crypto.js';
import { forbidden, invalid } from './errors.js';
import { addMinutes, now } from './time.js';

export const roles = ['patient', 'receptionist', 'technician', 'pathologist', 'doctor', 'manager'] as const;
export type Role = (typeof roles)[number];
export interface User {
  id: number;
  role: Role;
  name: string;
  phone: string | null;
  branchId: number | null;
}

const COOKIE = 'kromo_session';

export async function startSession(db: Db, res: Response, userId: number) {
  const token = newToken();
  const expires = addMinutes(now(), SESSION_HOURS * 60);
  await run(db, 'INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)', [hash(token), userId, expires]);
  res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'lax', secure: config.NODE_ENV === 'production', expires, path: '/' });
}

export async function endSession(req: Request, res: Response) {
  const token = req.cookies?.[COOKIE];
  if (typeof token === 'string') await run(pool, 'DELETE FROM sessions WHERE token_hash = ?', [hash(token)]);
  res.clearCookie(COOKIE, { path: '/' });
}

export async function currentUser(req: Request): Promise<User | null> {
  const token = req.cookies?.[COOKIE];
  if (typeof token !== 'string') return null;
  const user = await row<User>(
    pool,
    `SELECT u.id, u.role, u.name, u.phone, u.branch_id AS branchId FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > ? AND u.active`,
    [hash(token), now()],
  );
  return user ?? null;
}

/** Staff work inside their own branch. Only managers may look across branches. */
export function branchFor(user: User, asked?: number): number {
  if (user.role === 'manager') {
    if (!asked) throw invalid('branch_needed', 'Choose a branch first.');
    return asked;
  }
  if (!user.branchId) throw forbidden();
  if (asked && asked !== user.branchId) throw forbidden('That belongs to another branch.');
  return user.branchId;
}
export const inBranch = (user: User, branchId: number) => void branchFor(user, branchId);
