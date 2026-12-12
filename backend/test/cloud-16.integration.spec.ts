import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import ExcelJS from 'exceljs';
import { Pool } from 'pg';
import { AppModule } from '../src/module';
import { LifeService } from '../src/life';

const suite = process.env.DATABASE_URL && process.env.TEST_SESSION_SECRET ? describe : describe.skip;
type Session = { access_token: string; profile: { id: string } };
async function json<T>(response: Response): Promise<T> { return response.json() as Promise<T>; }
function today(): string { return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()); }
function daysAgo(n: number): string { const day = new Date(`${today()}T12:00:00Z`); day.setUTCDate(day.getUTCDate() - n); return day.toISOString().slice(0, 10); }

suite('CLOUD-16 mood full history and calendar', () => {
  let app: INestApplication, base: string, pool: Pool, folder: string;
  let a: Session, b: Session;
  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    folder = await mkdtemp(join(tmpdir(), 'gap-cloud16-'));
    process.env.EXPORT_DIR = folder;
    pool = new Pool({ connectionString: process.env.DATABASE_URL });
    app = await NestFactory.create(AppModule, { logger: false });
    app.setGlobalPrefix('v1');
    await app.listen(0, '127.0.0.1');
    base = `http://127.0.0.1:${app.getHttpServer().address().port}/v1`;
    const login = (test_identity: string) => fetch(`${base}/auth/test-session`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-test-session-secret': process.env.TEST_SESSION_SECRET || '' }, body: JSON.stringify({ test_identity }) }).then(r => json<Session>(r));
    a = await login('test_a'); b = await login('test_b');
  });
  afterAll(async () => { await app?.close(); await pool?.end(); await rm(folder, { recursive: true, force: true }); });
  function call(token: string, path: string, method = 'GET', body?: object, op = randomUUID(), version?: number, downloadToken?: string): Promise<Response> {
    return fetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'operation-id': op, ...(version === undefined ? {} : { 'if-match': `"${version}"` }), ...(downloadToken ? { 'download-token': downloadToken } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  }

  it('counts ten retained days, allows old read while write stays seven days, and never clears old text', async () => {
    for (let n = 10; n >= 1; n--) await pool.query('INSERT INTO moods(user_id,day,value,note,credit) VALUES($1,$2::date,$3,$4,$5)', [a.profile.id, daysAgo(n), 'good', `private-${n}`, 'small win']);
    expect((await call('', '/me/moods')).status).toBe(401);
    const page = await json<{ streak_days: number; items: unknown[] }>(await call(a.access_token, '/me/moods'));
    expect(page.streak_days).toBe(10);
    expect(page.items).toHaveLength(6);
    expect((await json<{ streak_days: number }>(await call(b.access_token, '/me/moods'))).streak_days).toBe(0);
    const historic = await json<{ value: string; note: string; credit: string }>(await call(a.access_token, `/me/moods/${daysAgo(10)}`));
    expect(historic).toMatchObject({ value: 'good', note: 'private-10', credit: 'small win' });
    expect((await json<{ value: null }>(await call(b.access_token, `/me/moods/${daysAgo(10)}`))).value).toBeNull();
    process.env.CLOUD_MOOD_ENABLED = 'true';
    try {
      expect((await call(a.access_token, `/me/moods/${daysAgo(7)}`, 'PUT', { value: 'low' })).status).toBe(422);
      const op = randomUUID();
      const saved = await json<{ version: number }>(await call(a.access_token, `/me/moods/${today()}`, 'PUT', { value: 'happy', note: 'today' }, op));
      expect(saved.version).toBe(1);
      expect(await json(await call(a.access_token, `/me/moods/${today()}`, 'PUT', { value: 'happy', note: 'today' }, op))).toMatchObject({ version: 1 });
      expect((await json<{ streak_days: number }>(await call(a.access_token, '/me/moods'))).streak_days).toBe(11);
      expect((await call(a.access_token, `/me/moods/${today()}`, 'DELETE', undefined, randomUUID(), 1)).status).toBe(200);
      expect((await json<{ streak_days: number }>(await call(a.access_token, '/me/moods'))).streak_days).toBe(10);
    } finally { process.env.CLOUD_MOOD_ENABLED = 'false'; }
    expect((await app.get(LifeService).cleanupExpiredMoods()).cleared).toBe(0);
    expect((await pool.query('SELECT note,credit FROM moods WHERE user_id=$1 AND day=$2::date', [a.profile.id, daysAgo(10)])).rows[0]).toMatchObject({ note: 'private-10', credit: 'small win' });
  });

  it('returns only day/value in cross-year calendar and exports old owner text without admitting mood import', async () => {
    for (const day of ['2024-12-31', '2025-01-01', '2025-01-31', '2025-02-01']) await pool.query('INSERT INTO moods(user_id,day,value,note,credit) VALUES($1,$2::date,$3,$4,$5)', [a.profile.id, day, 'calm', `secret-${day}`, 'private']);
    const path = '/me/moods/calendar';
    expect((await call(a.access_token, `${path}?period=year&anchor=2025-01-01`)).status).toBe(422);
    expect((await call(a.access_token, `${path}?period=month&anchor=2025-02-30`)).status).toBe(422);
    const week = await json<{ from: string; to: string; items: { day: string; value: string }[] }>(await call(a.access_token, `${path}?period=week&anchor=2025-01-01`));
    expect(week).toMatchObject({ from: '2024-12-30', to: '2025-01-05', items: [{ day: '2024-12-31', value: 'calm' }, { day: '2025-01-01', value: 'calm' }] });
    expect(JSON.stringify(week)).not.toMatch(/secret|note|credit/);
    expect((await json<{ items: unknown[] }>(await call(b.access_token, `${path}?period=week&anchor=2025-01-01`))).items).toEqual([]);
    const month = await json<{ to: string; items: { day: string }[] }>(await call(a.access_token, `${path}?period=month&anchor=2025-01-15`));
    expect(month).toMatchObject({ to: '2025-01-31', items: [{ day: '2025-01-01' }, { day: '2025-01-31' }] });
    const ticket = await json<{ download_url: string; download_token: string }>(await call(a.access_token, '/exports/life-records', 'POST'));
    const download = await call(a.access_token, ticket.download_url, 'GET', undefined, randomUUID(), undefined, ticket.download_token);
    expect(download.status).toBe(200);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(Buffer.from(await download.arrayBuffer()) as unknown as Parameters<typeof book.xlsx.load>[0]);
    const sheet = book.getWorksheet('心情')!;
    expect(sheet.getSheetValues().flat()).toContain('secret-2024-12-31');
    expect(book.getWorksheet('备份说明')!.getCell('B2').value).toBe('life-4');
    const batch = { batch_id: randomUUID(), items: [{ type: 'mood', source_fingerprint: `source-${randomUUID()}`, payload: { day: today(), value: 'happy' } }] };
    expect((await call(a.access_token, '/me/life-imports/preview', 'POST', batch)).status).toBe(422);
  });
});
