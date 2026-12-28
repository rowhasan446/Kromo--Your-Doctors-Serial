import type { Request, Response } from 'express';
import type { User } from './auth.js';

/**
 * Live updates over server-sent events. An event only says *what* changed, never the data itself:
 * the browser asks again through the normal API, so access rules apply in one place.
 */
export type Live =
  | { topic: 'sitting'; id: number }
  | { topic: 'lab' | 'billing'; branchId: number }
  | { topic: 'report'; phone: string };

interface Listener { res: Response; user: User | null }
const listeners = new Set<Listener>();

function mayHear(user: User | null, e: Live) {
  if (e.topic === 'sitting') return true;
  if (e.topic === 'report') return user?.role === 'patient' && user.phone === e.phone;
  return !!user && user.role !== 'patient' && (user.role === 'manager' || user.branchId === e.branchId);
}

export function publish(...events: Live[]) {
  for (const e of events) {
    const { phone: _private, ...safe } = e as Live & { phone?: string };
    for (const l of listeners) if (mayHear(l.user, e)) l.res.write(`data: ${JSON.stringify(safe)}\n\n`);
  }
}

export function listen(req: Request, res: Response, user: User | null) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive', 'x-accel-buffering': 'no' });
  res.write('retry: 2000\n\n');
  const l = { res, user };
  listeners.add(l);
  const beat = setInterval(() => res.write(': still here\n\n'), 20_000);
  // Reconnect now and then, so a signed-out or disabled account stops hearing events.
  const end = setTimeout(() => res.end(), 15 * 60_000);
  req.on('close', () => { clearInterval(beat); clearTimeout(end); listeners.delete(l); });
}

export const closeAll = () => listeners.forEach((l) => l.res.end());
