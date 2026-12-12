import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Pool } from 'pg';
import { AppModule } from '../src/module';

const suite = process.env.DATABASE_URL && process.env.TEST_SESSION_SECRET ? describe : describe.skip;
type Session = { access_token: string; profile: { id: string } };
async function json<T>(response: Response): Promise<T> { return response.json() as Promise<T>; }
function today(): string { return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()); }
function daysAgo(n: number): string { const day = new Date(`${today()}T12:00:00Z`); day.setUTCDate(day.getUTCDate() - n); return day.toISOString().slice(0, 10); }

suite('CLOUD-15 habit streak and week/month history', () => {
  let app: INestApplication, base: string, pool: Pool;
  let a: Session, b: Session;
  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    pool = new Pool({ connectionString: process.env.DATABASE_URL });
    app = await NestFactory.create(AppModule, { logger: false });
    app.setGlobalPrefix('v1');
    await app.listen(0, '127.0.0.1');
    base = `http://127.0.0.1:${app.getHttpServer().address().port}/v1`;
    const login = (test_identity: string) => fetch(`${base}/auth/test-session`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-test-session-secret': process.env.TEST_SESSION_SECRET || '' }, body: JSON.stringify({ test_identity }) }).then(r => json<Session>(r));
    a = await login('test_a'); b = await login('test_b');
  });
  afterAll(async () => { await app?.close(); await pool?.end(); });
  function call(token: string, path: string, method = 'GET', body?: object, op = randomUUID(), version?: number): Promise<Response> {
    return fetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'operation-id': op, ...(version === undefined ? {} : { 'if-match': `"${version}"` }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  }

  it('counts a streak beyond seven days and keeps it while today is pending; check/uncheck and retry stay consistent', async () => {
    const created = await json<{ id: string; version: number; streak_days: number }>(await call(a.access_token, '/me/habits', 'POST', { title: '连续记录' }));
    expect(created.streak_days).toBe(0);
    for (let n = 10; n >= 1; n--) await pool.query('INSERT INTO habit_checks(habit_id,user_id,day) VALUES($1,$2,$3::date)', [created.id, a.profile.id, daysAgo(n)]);
    await pool.query('UPDATE habits SET last_checked_day=$2::date WHERE id=$1', [created.id, daysAgo(1)]);
    const list = await json<{ items: { id: string; streak_days: number; recent_checked_days: string[] }[] }>(await call(a.access_token, '/me/habits'));
    expect(list.items.find(row => row.id === created.id)).toMatchObject({ streak_days: 10 });
    expect(list.items.find(row => row.id === created.id)?.recent_checked_days).toHaveLength(6);
    const op = randomUUID();
    const checked = await json<{ version: number; streak_days: number }>(await call(a.access_token, `/me/habits/${created.id}/checks/${today()}`, 'PUT', undefined, op, 1));
    expect(checked).toMatchObject({ version: 2, streak_days: 11 });
    expect(await json(await call(a.access_token, `/me/habits/${created.id}/checks/${today()}`, 'PUT', undefined, op, 1))).toEqual(checked);
    expect((await call(a.access_token, `/me/habits/${created.id}/checks/${today()}`, 'DELETE', undefined, randomUUID(), 1)).status).toBe(409);
    const unchecked = await json<{ streak_days: number }>(await call(a.access_token, `/me/habits/${created.id}/checks/${today()}`, 'DELETE', undefined, randomUUID(), 2));
    expect(unchecked.streak_days).toBe(10);
    expect((await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM habit_checks WHERE habit_id=$1', [created.id])).rows[0].n).toBe(10);
  });

  it('queries exact ISO week and calendar month across year boundaries with owner-only visibility', async () => {
    const created = await json<{ id: string }>(await call(a.access_token, '/me/habits', 'POST', { title: '跨年历史' }));
    for (const day of ['2024-12-30', '2024-12-31', '2025-01-01', '2025-01-31', '2025-02-01']) {
      await pool.query('INSERT INTO habit_checks(habit_id,user_id,day) VALUES($1,$2,$3::date)', [created.id, a.profile.id, day]);
    }
    const path = `/me/habits/${created.id}/checks`;
    expect((await call('', `${path}?period=week&anchor=2025-01-01`)).status).toBe(401);
    expect((await call(b.access_token, `${path}?period=week&anchor=2025-01-01`)).status).toBe(404);
    expect((await call(a.access_token, `${path}?period=year&anchor=2025-01-01`)).status).toBe(422);
    expect((await call(a.access_token, `${path}?period=month&anchor=2025-02-30`)).status).toBe(422);
    const week = await json<{ from: string; to: string; checked_days: string[] }>(await call(a.access_token, `${path}?period=week&anchor=2025-01-01`));
    expect(week).toMatchObject({ from: '2024-12-30', to: '2025-01-05', checked_days: ['2024-12-30', '2024-12-31', '2025-01-01'] });
    const january = await json<{ from: string; to: string; checked_days: string[] }>(await call(a.access_token, `${path}?period=month&anchor=2025-01-15`));
    expect(january).toMatchObject({ from: '2025-01-01', to: '2025-01-31', checked_days: ['2025-01-01', '2025-01-31'] });
    const february = await json<{ checked_days: string[] }>(await call(a.access_token, `${path}?period=month&anchor=2025-02-01`));
    expect(february.checked_days).toEqual(['2025-02-01']);
    expect((await call(a.access_token, `/me/habits/${created.id}`, 'DELETE', undefined, randomUUID(), 1)).status).toBe(202);
    expect((await call(a.access_token, `${path}?period=month&anchor=2025-01-01`)).status).toBe(404);
  });
});
