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
function today(): string { return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()); }
function dayAfter(days: number): string { const date = new Date(`${today()}T12:00:00Z`); date.setUTCDate(date.getUTCDate() + days); return date.toISOString().slice(0, 10); }

suite('CLOUD-10 plans, search, unlink and export', () => {
  let app: INestApplication;
  let base: string;
  let pool: Pool;
  let a: Session;
  let b: Session;
  let folder: string;
  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    folder = await mkdtemp(join(tmpdir(), 'gap-cloud10-'));
    process.env.EXPORT_DIR = folder;
    pool = new Pool({ connectionString: process.env.DATABASE_URL });
    app = await NestFactory.create(AppModule, { logger: false });
    app.setGlobalPrefix('v1');
    await app.listen(0, '127.0.0.1');
    base = `http://127.0.0.1:${app.getHttpServer().address().port}/v1`;
    async function login(test_identity: string): Promise<Session> {
      return json<Session>(await fetch(`${base}/auth/test-session`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-test-session-secret': process.env.TEST_SESSION_SECRET || '' }, body: JSON.stringify({ test_identity }) }));
    }
    a = await login('test_a'); b = await login('test_b');
  });
  afterAll(async () => { await app?.close(); await pool?.end(); await rm(folder, { recursive: true, force: true }); });
  function call(token: string, path: string, method = 'GET', body?: object, op = randomUUID(), version?: number, downloadToken?: string): Promise<Response> {
    return fetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'operation-id': op, ...(version === undefined ? {} : { 'if-match': `"${version}"` }), ...(downloadToken ? { 'download-token': downloadToken } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  }

  it('preserves old rows and enforces three important plans per owner/day under concurrency', async () => {
    const day = today();
    const old = await pool.query<{ id: string }>('INSERT INTO life_plans(user_id,day,title,category,done) VALUES($1,$2::date,$3,$4,false) RETURNING id', [a.profile.id, day, '旧计划', '生活']);
    const oldPage = await json<{ items: { id: string; time: string | null; important: boolean }[] }>(await call(a.access_token, `/me/life-plans?day=${day}`));
    expect(oldPage.items.find(item => item.id === old.rows[0].id)).toMatchObject({ time: null, important: false });
    const body = (title: string) => ({ day, title, category: '生活', done: false, time: '09:30', important: true });
    const first = await call(a.access_token, '/me/life-plans', 'POST', body('重要一'));
    expect(first.status).toBe(201);
    const created = await json<{ id: string; version: number; time: string; important: boolean }>(first);
    expect(created).toMatchObject({ time: '09:30', important: true, version: 1 });
    const concurrent = await Promise.all([1, 2, 3].map(n => call(a.access_token, '/me/life-plans', 'POST', body(`重要并发${n}`))));
    expect(concurrent.map(result => result.status).sort()).toEqual([201, 201, 409]);
    const rejected = concurrent.find(result => result.status === 409)!;
    expect((await json<{ code: string }>(rejected)).code).toBe('IMPORTANT_LIMIT_EXCEEDED');
    expect((await pool.query('SELECT count(*)::int AS n FROM life_plans WHERE user_id=$1 AND day=$2::date AND important AND deleted_at IS NULL', [a.profile.id, day])).rows[0].n).toBe(3);
    const otherDay = dayAfter(1);
    const moving = await json<{ id: string; version: number }>(await call(a.access_token, '/me/life-plans', 'POST', { ...body('跨日计划'), day: otherDay }));
    const moveResult = await call(a.access_token, `/me/life-plans/${moving.id}`, 'PATCH', { ...body('跨日计划'), day }, randomUUID(), moving.version);
    expect(moveResult.status).toBe(409);
    expect((await json<{ code: string }>(moveResult)).code).toBe('IMPORTANT_LIMIT_EXCEEDED');
    expect((await pool.query('SELECT day::text AS day,version FROM life_plans WHERE id=$1', [moving.id])).rows[0]).toMatchObject({ day: otherDay, version: 1 });
    expect((await call(b.access_token, '/me/life-plans', 'POST', body('B重要'))).status).toBe(201);
    expect((await call(a.access_token, `/me/life-plans/${created.id}`, 'PATCH', { ...body('改时'), time: '24:00' }, randomUUID(), 1)).status).toBe(422);
    expect((await call(b.access_token, `/me/life-plans/${created.id}`, 'PATCH', body('越权'), randomUUID(), 1)).status).toBe(404);
    const op = randomUUID();
    const updated = await call(a.access_token, `/me/life-plans/${created.id}`, 'PATCH', { ...body('改时'), time: null, important: false }, op, 1);
    expect(updated.status).toBe(200);
    expect((await json<{ time: null; important: boolean }>(updated))).toMatchObject({ time: null, important: false });
    expect((await call(a.access_token, `/me/life-plans/${created.id}`, 'PATCH', { ...body('改时'), time: null, important: false }, op, 1)).status).toBe(200);
  });

  it('searches all career pages and binds signed cursor to filters and account', async () => {
    for (let i = 0; i < 54; i++) {
      const result = await call(a.access_token, '/me/career-stories', 'POST', { title: i === 53 ? '远端关键字' : `普通${i}`, category: '项目经历', action: '落实' });
      expect(result.status).toBe(201);
    }
    const page = await json<{ items: { title: string }[]; next_cursor: string }>(await call(a.access_token, '/me/career-stories?limit=2&q=普通&category=项目经历'));
    expect(page.items).toHaveLength(2);
    expect(page.next_cursor).toBeTruthy();
    expect((await call(a.access_token, `/me/career-stories?limit=2&q=远端关键字&category=项目经历&cursor=${encodeURIComponent(page.next_cursor)}`)).status).toBe(422);
    expect((await call(b.access_token, `/me/career-stories?limit=2&q=普通&category=项目经历&cursor=${encodeURIComponent(page.next_cursor)}`)).status).toBe(422);
    const match = await json<{ items: { title: string }[] }>(await call(a.access_token, '/me/career-stories?q=远端关键字'));
    expect(match.items.map(item => item.title)).toEqual(['远端关键字']);
  });

  it('searches interview reviews and unlinks a plan without deleting it', async () => {
    process.env.CLOUD_INTERVIEW_ENABLED = 'true';
    try {
      const day = today();
      const review = await json<{ id: string; version: number }>(await call(a.access_token, '/me/interview-reviews', 'POST', { day, company: '甲公司', role: '工程师', questions: '特殊问题', answer: '回答', improve: '' }));
      const listed = await json<{ items: { id: string }[] }>(await call(a.access_token, '/me/interview-reviews?q=特殊问题'));
      expect(listed.items.some(item => item.id === review.id)).toBe(true);
      expect((await call(b.access_token, `/me/interview-reviews/${review.id}/life-plan`, 'DELETE', undefined, randomUUID(), 1)).status).toBe(404);
      const linked = await json<{ id: string; version: number; time: null; important: boolean }>(await call(a.access_token, `/me/interview-reviews/${review.id}/life-plan`, 'POST', { day }, randomUUID(), review.version));
      expect(linked).toMatchObject({ time: null, important: false });
      const op = randomUUID();
      const unlinked = await call(a.access_token, `/me/interview-reviews/${review.id}/life-plan`, 'DELETE', undefined, op, review.version);
      expect(unlinked.status).toBe(200);
      expect((await call(a.access_token, `/me/interview-reviews/${review.id}/life-plan`, 'DELETE', undefined, op, review.version)).status).toBe(200);
      expect((await pool.query('SELECT interview_review_id,deleted_at,version FROM life_plans WHERE id=$1', [linked.id])).rows[0]).toMatchObject({ interview_review_id: null, deleted_at: null, version: linked.version + 1 });
      expect((await call(a.access_token, `/me/interview-reviews/${review.id}/life-plan`, 'DELETE', undefined, randomUUID(), review.version)).status).toBe(409);
    } finally { delete process.env.CLOUD_INTERVIEW_ENABLED; }
  });

  it('exports plan fields and all retained owner habit checks', async () => {
    const day = today();
    const plan = await json<{ id: string }>(await call(a.access_token, '/me/life-plans', 'POST', { day, title: '导出计划', category: '生活', done: false, time: '18:05', important: true }));
    const habit = await json<{ id: string }>(await call(a.access_token, '/me/habits', 'POST', { title: '导出习惯' }));
    await pool.query('INSERT INTO habit_checks(habit_id,user_id,day) VALUES($1,$2,$3::date)', [habit.id, a.profile.id, day]);
    await pool.query('INSERT INTO habit_checks(habit_id,user_id,day) VALUES($1,$2,$3::date - 7)', [habit.id, a.profile.id, day]);
    const ticket = await json<{ download_url: string; download_token: string }>(await call(a.access_token, '/exports/life-records', 'POST'));
    const download = await call(a.access_token, ticket.download_url, 'GET', undefined, randomUUID(), undefined, ticket.download_token);
    expect(download.status).toBe(200);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(Buffer.from(await download.arrayBuffer()) as unknown as Parameters<typeof workbook.xlsx.load>[0]);
    const plans = workbook.getWorksheet('生活计划')!;
    const header = (plans.getRow(1).values as string[]).slice(1);
    const row = plans.getRows(2, plans.rowCount - 1)!.find(item => item.getCell(header.indexOf('标题') + 1).value === '导出计划')!;
    expect(row.getCell(header.indexOf('安排时间') + 1).value).toBe('18:05');
    expect(row.getCell(header.indexOf('是否重要') + 1).value).toBe('是');
    const checks = workbook.getWorksheet('习惯打卡')!;
    expect(checks.rowCount).toBe(3);
    const toZh = (value: string) => { const [y, m, d] = String(value).split('-'); return `${y}年${m}月${d}日`; };
    expect(checks.getCell('B2').value).toBe(toZh(dayAfter(-7)));
    expect(checks.getCell('B3').value).toBe(toZh(day));
  });

  it('preserves plan time and importance in the current import path and rolls back over-limit batches', async () => {
    const day = dayAfter(3);
    const plan = { day, title: '迁移计划', category: '学习', done: false, time: '08:15', important: true };
    const firstPayload = { batch_id: randomUUID(), items: [{ type: 'life_plan', source_fingerprint: `plan-${randomUUID()}`, payload: plan }] };
    expect((await call(a.access_token, '/me/life-imports/preview', 'POST', firstPayload)).status).toBe(200);
    const imported = await call(a.access_token, '/me/life-imports', 'POST', firstPayload);
    expect(imported.status).toBe(200);
    expect((await pool.query('SELECT to_char(time,\'HH24:MI\') AS time,important FROM life_plans WHERE user_id=$1 AND day=$2::date', [a.profile.id, day])).rows[0]).toMatchObject({ time: '08:15', important: true });
    const op = randomUUID();
    const secondPayload = { batch_id: randomUUID(), items: [1, 2, 3].map(n => ({ type: 'life_plan', source_fingerprint: `plan-${randomUUID()}`, payload: { ...plan, title: `过量${n}` } })) };
    expect((await call(a.access_token, '/me/life-imports/preview', 'POST', secondPayload)).status).toBe(200);
    const failed = await call(a.access_token, '/me/life-imports', 'POST', secondPayload, op);
    expect(failed.status).toBe(200);
    expect((await json<{ accepted: number; rejected: number }>(failed))).toMatchObject({ accepted: 2, rejected: 1 });
    expect((await pool.query('SELECT count(*)::int AS n FROM life_plans WHERE user_id=$1 AND day=$2::date', [a.profile.id, day])).rows[0].n).toBe(3);
    expect((await pool.query('SELECT 1 FROM operations WHERE user_id=$1 AND id=$2', [a.profile.id, op])).rowCount).toBe(1);
  });
});
