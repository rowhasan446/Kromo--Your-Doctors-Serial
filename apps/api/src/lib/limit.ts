import type { RequestHandler } from 'express';
import { AppError } from './errors.js';

/** A small fixed-window limit per caller. Kept in memory, so it is per server. */
export function limit(max: number, perSeconds: number): RequestHandler {
  const seen = new Map<string, { count: number; until: number }>();
  return (req, _res, next) => {
    if (req.method === 'GET') return next(); // only attempts count, so an open page can't lock anyone out
    const t = Date.now();
    if (seen.size > 10_000) for (const [k, v] of seen) if (v.until < t) seen.delete(k);
    const key = req.ip ?? '';
    const w = seen.get(key);
    if (!w || w.until < t) seen.set(key, { count: 1, until: t + perSeconds * 1000 });
    else if (++w.count > max) throw new AppError(429, 'slow_down', 'Too many tries. Please wait a minute and try again.');
    next();
  };
}
