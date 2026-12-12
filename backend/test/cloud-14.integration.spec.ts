import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import ExcelJS from 'exceljs';
import { Pool } from 'pg';
import { AppModule } from '../src/module';

const suite = process.env.DATABASE_URL && process.env.TEST_SESSION_SECRET ? describe : describe.skip;
type Session = { access_token: string; profile: { id: string } };
async function json<T>(response: Response): Promise<T> { return response.json() as Promise<T>; }

suite('CLOUD-14 habit icon', () => {
  let app: INestApplication, base: string, pool: Pool, folder: string;
  let a: Session, b: Session;
  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    folder = await mkdtemp(join(tmpdir(), 'gap-cloud14-'));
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
  function call(token: string, path: string, method = 'GET', body?: object, op = randomUUID(), version?: number): Promise<Response> {
    return fetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'operation-id': op, ...(version === undefined ? {} : { 'if-match': `"${version}"` }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  }

  it('rejects same-account duplicate titles on create and rename, but isolates accounts', async () => {
    const title = `同名校验-${randomUUID().slice(0, 8)}`;
    const firstResponse = await call(a.access_token, '/me/habits', 'POST', { title });
    expect(firstResponse.status).toBe(201);
    const first = await json<{ id: string }>(firstResponse);
    const duplicate = await call(a.access_token, '/me/habits', 'POST', { title: ` ${title} ` });
    expect(duplicate.status).toBe(409);
    expect(await json<{ code: string; existing_id: string }>(duplicate)).toMatchObject({ code: 'HABIT_TITLE_CONFLICT', existing_id: first.id });
    const otherAccount = await call(b.access_token, '/me/habits', 'POST', { title });
    expect(otherAccount.status).toBe(201);
    const secondResponse = await call(a.access_token, '/me/habits', 'POST', { title: `${title}-2` });
    const second = await json<{ id: string; version: number }>(secondResponse);
    const rename = await call(a.access_token, `/me/habits/${second.id}`, 'PATCH', { title }, randomUUID(), second.version);
    expect(rename.status).toBe(409);
    expect(await json<{ code: string }>(rename)).toMatchObject({ code: 'HABIT_TITLE_CONFLICT' });
    expect((await pool.query<{ title: string }>('SELECT title FROM habits WHERE id=$1', [second.id])).rows[0].title).toBe(`${title}-2`);
  });

  it('allows only one concurrent create for the same title and treats SQL punctuation as data', async () => {
    const title = `习惯';--%_${randomUUID().slice(0, 8)}`;
    const responses = await Promise.all([1, 2].map(() => call(a.access_token, '/me/habits', 'POST', { title })));
    expect(responses.map(response => response.status).sort()).toEqual([201, 409]);
    const conflict = responses.find(response => response.status === 409)!;
    expect((await json<{ code: string }>(conflict)).code).toBe('HABIT_TITLE_CONFLICT');
    expect((await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM habits WHERE user_id=$1 AND title=$2 AND deleted_at IS NULL', [a.profile.id, title])).rows[0].n).toBe(1);
  });

  it('persists valid icon, defaults old/new rows, preserves omitted PATCH, rejects invalid writes and isolates owners', async () => {
    const old = await pool.query<{ id: string }>('INSERT INTO habits(user_id,title) VALUES($1,$2) RETURNING id', [a.profile.id, '旧习惯']);
    expect((await pool.query<{ icon: string }>('SELECT icon FROM habits WHERE id=$1', [old.rows[0].id])).rows[0].icon).toBe('ToolHeart');
    expect((await call('', '/me/habits')).status).toBe(401);
    const op = randomUUID();
    const createdResponse = await call(a.access_token, '/me/habits', 'POST', { title: '云端图标', icon: 'Sparkles' }, op);
    expect(createdResponse.status).toBe(201);
    const created = await json<{ id: string; version: number; icon: string }>(createdResponse);
    expect(created.icon).toBe('Sparkles');
    expect(await json(await call(a.access_token, '/me/habits', 'POST', { title: '云端图标', icon: 'Sparkles' }, op))).toEqual(created);
    expect((await call(a.access_token, '/me/habits', 'POST', { title: '错误图标', icon: 'https://example.test/x.svg' })).status).toBe(422);
    expect((await pool.query('SELECT 1 FROM habits WHERE user_id=$1 AND title=$2', [a.profile.id, '错误图标'])).rowCount).toBe(0);
    const updated = await json<{ version: number; icon: string }>(await call(a.access_token, `/me/habits/${created.id}`, 'PATCH', { title: '更名' }, randomUUID(), 1));
    expect(updated).toMatchObject({ version: 2, icon: 'Sparkles' });
    const invalid = await call(a.access_token, `/me/habits/${created.id}`, 'PATCH', { title: '污染', icon: 'bad' }, randomUUID(), 2);
    expect(invalid.status).toBe(422);
    expect((await json<{ code: string }>(invalid)).code).toBe('VALIDATION_FAILED');
    expect((await call(b.access_token, `/me/habits/${created.id}`, 'PATCH', { title: '越权' }, randomUUID(), 2)).status).toBe(404);
    const [left, right] = await Promise.all(['Moon', 'Coffee'].map(icon => call(a.access_token, `/me/habits/${created.id}`, 'PATCH', { title: '更名', icon }, randomUUID(), 2)));
    expect([left.status, right.status].sort()).toEqual([200, 409]);
    const listed = await json<{ items: { id: string; icon: string }[] }>(await call(a.access_token, '/me/habits'));
    expect(listed.items.find(row => row.id === created.id)?.icon).toMatch(/^(Moon|Coffee)$/);
    expect(listed.items.find(row => row.id === old.rows[0].id)?.icon).toBe('ToolHeart');
    expect((await json<{ items: { id: string }[] }>(await call(b.access_token, '/me/habits'))).items.some(row => row.id === created.id)).toBe(false);
  });

  it('imports valid and invalid icons with preview default marker and exports owner icon', async () => {
    const batch = { batch_id: randomUUID(), items: [
      { type: 'habit', source_fingerprint: `source-${randomUUID()}`, payload: { title: '导入合法图标', icon: 'BookOpen' } },
      { type: 'habit', source_fingerprint: `source-${randomUUID()}`, payload: { title: '导入错误图标', icon: 'bad' } },
      { type: 'habit', source_fingerprint: `source-${randomUUID()}`, payload: { title: '导入缺省图标' } },
    ] };
    const preview = await json<{ accepted: number; details: { icon_defaulted?: boolean }[] }>(await call(a.access_token, '/me/life-imports/preview', 'POST', batch));
    expect(preview.accepted).toBe(3);
    expect(preview.details.map(row => row.icon_defaulted || false)).toEqual([false, true, true]);
    const changed = { ...batch, items: [batch.items[0], { ...batch.items[1], payload: { title: '导入错误图标', icon: 'other-bad' } }, batch.items[2]] };
    expect((await call(a.access_token, '/me/life-imports', 'POST', changed)).status).toBe(409);
    const result = await json<{ accepted: number }>(await call(a.access_token, '/me/life-imports', 'POST', batch));
    expect(result.accepted).toBe(3);
    const rows = await pool.query<{ title: string; icon: string }>("SELECT title,icon FROM habits WHERE user_id=$1 AND title LIKE '导入%图标' ORDER BY title", [a.profile.id]);
    expect(Object.fromEntries(rows.rows.map(row => [row.title, row.icon]))).toEqual({ '导入合法图标': 'BookOpen', '导入错误图标': 'ToolHeart', '导入缺省图标': 'ToolHeart' });
    const ticket = await json<{ download_url: string; download_token: string }>(await call(a.access_token, '/exports/life-records', 'POST', {}));
    const file = await fetch(`${base}${ticket.download_url}`, { headers: { authorization: `Bearer ${a.access_token}`, 'download-token': ticket.download_token } });
    expect(file.status).toBe(200);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(Buffer.from(await file.arrayBuffer()) as never);
    const sheet = workbook.getWorksheet('习惯');
    expect(sheet?.getRow(1).values).toContain('图标');
    expect(sheet?.getSheetValues().flat().filter(value => value === '学习').length).toBeGreaterThan(0);
  });
});
