import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { config } from '../config.js';
import { pool, row, rows, run, transaction } from '../db/pool.js';
import { audit } from '../lib/audit.js';
import { endSession, startSession, type User } from '../lib/auth.js';
import { hash, newCode } from '../lib/crypto.js';
import { AppError, invalid } from '../lib/errors.js';
import { sendText } from '../lib/messages.js';
import { route } from '../lib/route.js';
import { addMinutes, now } from '../lib/time.js';
import { phone } from './shared.js';

const MAX_TRIES = 5;

route({
  method: 'post', path: '/auth/code', tag: 'Accounts', summary: 'Text a six-digit sign-in code to a patient', access: 'anyone',
  body: z.object({ phone }),
  handler: async ({ body }) => {
    const code = newCode();
    await transaction(async (db) => {
      const last = await row<{ sent_at: Date }>(db, 'SELECT sent_at FROM otp_codes WHERE phone = ? FOR UPDATE', [body.phone]);
      if (!config.DEMO_MODE && last && addMinutes(last.sent_at, 0.5) > now()) throw new AppError(429, 'slow_down', 'We just sent a code. You can ask for another in 30 seconds.');
      await run(db, `INSERT INTO otp_codes (phone, code_hash, expires_at, sent_at) VALUES (?, ?, ?, ?)
        ON DUPLICATE KEY UPDATE code_hash = VALUES(code_hash), attempts = 0, expires_at = VALUES(expires_at), sent_at = VALUES(sent_at)`,
        [body.phone, hash(body.phone + code), addMinutes(now(), 5), now()]);
    });
    // Sent straight away and never stored: the outbox would keep the code in plain text.
    await sendText(body.phone, `Your Kromo sign-in code is ${code}. It works for 5 minutes.`);
    return config.DEMO_MODE ? { sent: true, demoCode: code } : { sent: true };
  },
});

route({
  method: 'post', path: '/auth/verify', tag: 'Accounts', summary: 'Sign a patient in with the code they were sent', access: 'anyone',
  body: z.object({ phone, code: z.string().regex(/^\d{6}$/, 'The code has six digits.') }),
  handler: async ({ body, res }) => {
    // The attempt is counted and committed even when the code is wrong.
    const outcome = await transaction(async (db) => {
      const otp = await row<{ code_hash: string; attempts: number; expires_at: Date }>(db, 'SELECT * FROM otp_codes WHERE phone = ? FOR UPDATE', [body.phone]);
      if (!otp || otp.expires_at < now() || otp.attempts >= MAX_TRIES) return 'expired' as const;
      if (otp.code_hash !== hash(body.phone + body.code)) {
        await run(db, 'UPDATE otp_codes SET attempts = attempts + 1 WHERE phone = ?', [body.phone]);
        return 'wrong' as const;
      }
      await run(db, 'DELETE FROM otp_codes WHERE phone = ?', [body.phone]);
      const known = await row<{ name: string }>(db, 'SELECT name FROM patients WHERE phone = ? ORDER BY id LIMIT 1', [body.phone]);
      await run(db, "INSERT INTO users (role, name, phone) VALUES ('patient', ?, ?) ON DUPLICATE KEY UPDATE name = VALUES(name)", [known?.name ?? 'Patient', body.phone]);
      const user = await row<{ id: number; active: boolean }>(db, 'SELECT id, active FROM users WHERE phone = ?', [body.phone]);
      return user!;
    });
    if (outcome === 'wrong') throw invalid('wrong_code', "That code isn't right. Check the text and try again.");
    if (outcome === 'expired') throw invalid('code_expired', 'That code has run out. Ask for a new one.');
    await startSession(pool, res, outcome.id);
    return { ok: true };
  },
});

const NEVER_MATCHES = bcrypt.hashSync('no such account', 10);
route({
  method: 'post', path: '/auth/login', tag: 'Accounts', summary: 'Sign a staff member in', access: 'anyone',
  body: z.object({ email: z.string().trim().toLowerCase().max(160), password: z.string().min(1).max(200) }),
  handler: async ({ body, res }) => {
    const u = await row<{ id: number; password_hash: string; active: boolean; failed_logins: number; locked_until: Date | null }>(
      pool, 'SELECT * FROM users WHERE email = ? AND password_hash IS NOT NULL', [body.email]);
    if (u?.locked_until && u.locked_until > now()) throw new AppError(429, 'locked', 'Too many wrong passwords. Try again in 10 minutes.');
    // Unknown addresses do the same work as known ones, so timing doesn't reveal who has an account.
    const right = await bcrypt.compare(body.password, u?.password_hash ?? NEVER_MATCHES);
    if (!u || !right || !u.active) {
      if (u) await run(pool, `UPDATE users SET locked_until = IF(failed_logins + 1 >= ?, ?, NULL), failed_logins = IF(failed_logins + 1 >= ?, 0, failed_logins + 1) WHERE id = ?`,
        [MAX_TRIES, addMinutes(now(), 10), MAX_TRIES, u.id]);
      throw invalid('wrong_login', "That email and password don't match.");
    }
    await run(pool, 'UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = ?', [u.id]);
    await startSession(pool, res, u.id);
    await audit(pool, (await row<User>(pool, 'SELECT id, role, name, phone, branch_id AS branchId FROM users WHERE id = ?', [u.id]))!, { action: 'signed in', entity: 'user', id: u.id });
    return { ok: true };
  },
});

route({ method: 'post', path: '/auth/logout', tag: 'Accounts', summary: 'Sign out', access: 'anyone', handler: async ({ req, res }) => endSession(req, res) });

route({
  method: 'get', path: '/auth/me', tag: 'Accounts', summary: 'Who is signed in, and for patients, who they can book for', access: 'anyone',
  handler: async ({ user }) => {
    if (!user) return { user: null };
    const branch = user.branchId ? await row<{ name: string }>(pool, 'SELECT name FROM branches WHERE id = ?', [user.branchId]) : undefined;
    const people = user.role === 'patient' ? await rows(pool, 'SELECT id, code, name FROM patients WHERE phone = ? ORDER BY id', [user.phone]) : [];
    return { user: { ...user, branch: branch?.name ?? null }, people };
  },
});

route({
  method: 'get', path: '/auth/demo', tag: 'Accounts', summary: 'Demo accounts, only when the server runs in demo mode', access: 'anyone',
  handler: async () => {
    if (!config.DEMO_MODE || !config.DEMO_PASSWORD) return { accounts: [] };
    const staff = await rows<object>(pool, `SELECT u.name, u.role, u.email, b.name AS branch FROM users u LEFT JOIN branches b ON b.id = u.branch_id
      WHERE u.email IN ('desk@kromo.test','lab@kromo.test','pathology@kromo.test','kabir@kromo.test','manager@kromo.test') ORDER BY u.role = 'manager', u.role`);
    return { accounts: staff, password: config.DEMO_PASSWORD, patientPhone: '01700555018' };
  },
});
