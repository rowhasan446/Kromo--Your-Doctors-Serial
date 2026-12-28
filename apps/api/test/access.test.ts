import bcrypt from 'bcryptjs';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { openApi } from '../src/lib/route.js';
import { app, as, pool, row, rows, run, USERS } from './helpers.js';

describe('access', () => {
  it('turns away signed-out visitors from every route that is not marked open', async () => {
    const { paths } = openApi();
    const closed = Object.entries(paths).flatMap(([path, methods]) => Object.entries(methods).filter(([, m]) => (m as { security?: unknown }).security).map(([method]) => [method, path.replace(/\{\w+\}/g, '1')] as const));
    expect(closed.length).toBeGreaterThan(30);
    for (const [method, path] of closed) expect((await as(null, method as 'get', path)).status, `${method} ${path}`).toBe(401);
  });

  it.each([
    ['asha', 'get', '/desk/board'], ['asha', 'get', '/patients?q=as'], ['asha', 'get', '/lab/samples'], ['asha', 'get', '/manage/summary'], ['asha', 'get', '/room'],
    ['desk', 'get', '/manage/log'], ['desk', 'get', '/lab/samples'], ['desk', 'get', '/room'], ['tech', 'get', '/patients?q=as'], ['tech', 'get', '/desk/board'],
    ['dr1', 'get', '/desk/board'], ['dr1', 'get', '/approvals'], ['boss', 'get', '/room'], ['boss', 'get', '/reports/1'],
  ] as const)('%s may not %s %s', async (who, method, path) => {
    expect((await as(USERS[who], method, path)).status).toBe(403);
  });

  it('keeps staff inside their own branch', async () => {
    expect((await as(USERS.desk, 'get', '/desk/board?branchId=2')).status).toBe(403);
    expect((await as(USERS.boss, 'get', '/desk/board?branchId=2')).status).toBe(200);
  });

  it('refuses changes without the app header, which other sites cannot send', async () => {
    const r = await request(app).post('/api/auth/logout');
    expect(r.body.error.code).toBe('missing_header');
  });

  it('ends a session the moment an account is turned off', async () => {
    expect((await as(USERS.otherPath, 'get', '/tests')).status).toBe(200);
    await run(pool, 'UPDATE users SET active = FALSE WHERE id = ?', [USERS.otherPath]);
    expect((await as(USERS.otherPath, 'get', '/tests')).status).toBe(401);
  });
});

describe('signing in', () => {
  it('locks a staff account for a while after five wrong passwords', async () => {
    await run(pool, "UPDATE users SET password_hash = ? WHERE id = ?", [await bcrypt.hash('right-one', 4), USERS.dr2]);
    const login = (password: string) => as(null, 'post', '/auth/login', { email: 'dr2@t', password });
    expect((await login('right-one')).status).toBe(200);
    for (let i = 0; i < 5; i++) expect((await login('nope')).status).toBe(422);
    expect((await login('right-one')).status).toBe(429);
  });

  it('gives a patient five tries at a code, then needs a new one', async () => {
    const phone = '01700 555 777';
    const { demoCode } = (await as(null, 'post', '/auth/code', { phone })).body;
    const wrong = demoCode === '000000' ? '000001' : '000000';
    for (let i = 0; i < 5; i++) expect((await as(null, 'post', '/auth/verify', { phone, code: wrong })).body.error.code).toBe('wrong_code');
    expect((await as(null, 'post', '/auth/verify', { phone, code: demoCode })).body.error.code).toBe('code_expired');
  });

  it('uses each code once and stores only its hash', async () => {
    const phone = '+880 1700-555778';
    const { demoCode } = (await as(null, 'post', '/auth/code', { phone })).body;
    expect((await row<{ code_hash: string }>(pool, "SELECT code_hash FROM otp_codes WHERE phone = '01700555778'"))!.code_hash).not.toContain(demoCode);
    const ok = await as(null, 'post', '/auth/verify', { phone, code: demoCode });
    expect(ok.headers['set-cookie']![0]).toMatch(/HttpOnly.*SameSite=Lax/i);
    expect((await as(null, 'post', '/auth/verify', { phone, code: demoCode })).status).toBe(422);
  });
});

describe('patient records', () => {
  it('are found from any branch instead of being registered twice', async () => {
    const add = (who: number) => as(who, 'post', '/patients', { name: 'Chandni Rahman', phone: '01700555900' });
    const both = await Promise.all([add(USERS.desk), add(USERS.otherDesk)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(both.find((r) => r.status === 409)!.body.error.details.name).toBe('Chandni Rahman');
    expect((await as(USERS.otherDesk, 'get', '/patients?q=chandni')).body).toHaveLength(1);
  });

  it("don't let the second of two editors wipe out the first", async () => {
    const edit = (birthYear: number) => as(USERS.desk, 'patch', '/patients/1', { version: 1, name: 'Asha', phone: '01700555001', birthYear, reason: 'Checked the ID card' });
    expect((await edit(1990)).status).toBe(200);
    const second = await edit(1980);
    expect(second.body.error).toMatchObject({ code: 'changed_meanwhile', details: { birthYear: 1990 } });
    const log = await rows<{ after_json: string }>(pool, "SELECT after_json FROM audit_log WHERE entity = 'patient' AND entity_id = 1 AND action = 'changed details'");
    expect(log.map((l) => JSON.parse(l.after_json))).toEqual([{ birthYear: 1990 }]);
  });
});
