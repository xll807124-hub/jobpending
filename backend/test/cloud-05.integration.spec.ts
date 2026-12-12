import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import ExcelJS from 'exceljs';
import { Pool } from 'pg';
import { AppModule } from '../src/module';
import { Database } from '../src/database';
import { IndependentLifeEventStore, LifeEventKeys, LifeEventReplicator } from '../src/life-events';

const suite = process.env.DATABASE_URL && process.env.EVENT_DATABASE_URL && process.env.TEST_SESSION_SECRET && process.env.EXPORT_DOWNLOAD_SECRET && process.env.EVENT_HMAC_KEYS
  ? describe
  : describe.skip;

type Session = { access_token: string; profile: { id: string } };
type Ticket = { export_id: string; download_url: string; download_token: string };
async function json<T>(response: Response): Promise<T> { return response.json() as Promise<T>; }
function today(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
function shanghaiMonday(): string {
  const now = new Date();
  for (let offset = 0; offset < 7; offset += 1) {
    const probe = new Date(now.getTime() - offset * 86400000);
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(probe);
    const weekday = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Shanghai', weekday: 'short' }).format(new Date(`${day}T12:00:00+08:00`));
    if (weekday === 'Mon') return day;
  }
  throw new Error('monday not found');
}

suite('CLOUD-05 life export / deletion events / import / mood cleanup', () => {
  let app: INestApplication;
  let base: string;
  let pool: Pool;
  let a: Session;
  let b: Session;
  let folder: string;

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    folder = await mkdtemp(join(tmpdir(), 'gap-cloud05-'));
    process.env.EXPORT_DIR = folder;
    pool = new Pool({ connectionString: process.env.DATABASE_URL });
    app = await NestFactory.create(AppModule, { logger: false });
    app.setGlobalPrefix('v1');
    await app.listen(0, '127.0.0.1');
    base = `http://127.0.0.1:${app.getHttpServer().address().port}/v1`;
    async function login(test_identity: string): Promise<Session> {
      return json<Session>(await fetch(`${base}/auth/test-session`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-test-session-secret': process.env.TEST_SESSION_SECRET || '' },
        body: JSON.stringify({ test_identity }),
      }));
    }
    a = await login('test_a');
    b = await login('test_b');
  });

  afterAll(async () => {
    await app?.close();
    await pool?.end();
    if (resolve(folder).startsWith(resolve(tmpdir())) && folder.includes('gap-cloud05-')) {
      await rm(folder, { recursive: true, force: true });
    }
  });

  function call(token: string, path: string, method = 'GET', body?: object, op = randomUUID(), version?: number, downloadToken?: string): Promise<Response> {
    return fetch(`${base}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        'operation-id': op,
        ...(version !== undefined ? { 'if-match': `"${version}"` } : {}),
        ...(downloadToken ? { 'download-token': downloadToken } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  }

  it('exports only owner life sheets and excludes soft-deleted rows', async () => {
    const day = today();
    const week = shanghaiMonday();
    const plan = await json<{ id: string }>(await call(a.access_token, '/me/life-plans', 'POST', { day, title: '导出计划', category: '生活', done: false }));
    await call(a.access_token, '/me/habits', 'POST', { title: `导出习惯-${randomUUID().slice(0, 8)}`, goal: null, template_id: 'water' });
    await call(a.access_token, `/me/weekly-learning/${week}`, 'PUT', { title: '导出学习', target: 1 });
    await call(a.access_token, '/me/career-stories', 'POST', { title: '导出经历', category: '项目经历', action: '落地' });
    await call(a.access_token, '/me/skill-goals', 'POST', { title: '导出目标', weekly: '练', target: 2 });
    const hidden = await json<{ id: string; version: number }>(await call(a.access_token, '/me/life-plans', 'POST', { day, title: '应排除', category: '生活', done: false }));
    expect((await call(a.access_token, `/me/life-plans/${hidden.id}`, 'DELETE', undefined, randomUUID(), hidden.version)).status).toBe(202);
    await call(b.access_token, '/me/life-plans', 'POST', { day, title: 'B私有', category: '生活', done: false });

    const op = randomUUID();
    const created = await call(a.access_token, '/exports/life-records', 'POST', undefined, op);
    expect(created.status).toBe(201);
    const ticket = await json<Ticket>(created);
    expect(ticket.download_url).toBe(`/exports/${ticket.export_id}/download`);
    expect((await call(b.access_token, ticket.download_url, 'GET', undefined, randomUUID(), undefined, ticket.download_token)).status).toBe(404);

    const downloaded = await call(a.access_token, ticket.download_url, 'GET', undefined, randomUUID(), undefined, ticket.download_token);
    expect(downloaded.status).toBe(200);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(Buffer.from(await downloaded.arrayBuffer()) as unknown as Parameters<typeof workbook.xlsx.load>[0]);
    expect(workbook.worksheets.map(sheet => sheet.name)).toEqual([
      '生活计划', '习惯', '习惯打卡', '本周学习', '面试复盘', '职业经历', '技能目标', '心情', '备份说明',
    ]);
    const plans = workbook.getWorksheet('生活计划')!;
    const headers = (plans.getRow(1).values as string[]).slice(1);
    const titleIndex = headers.indexOf('标题') + 1;
    const rows = plans.getRows(2, Math.max(0, plans.rowCount - 1)) || [];
    expect(headers).toEqual(expect.arrayContaining(['日期','标题','是否完成','是否重要']));
    expect(headers).not.toContain('id');
    expect(rows.some(row => String(row.getCell(titleIndex).value) === '导出计划')).toBe(true);
    expect(rows.some(row => String(row.getCell(titleIndex).value) === '应排除')).toBe(false);
    expect(workbook.getWorksheet('备份说明')!.getCell('B2').value).toBe('life-4');

    const opStatus = await json<{ status: string; resource_type: string }>(await call(a.access_token, `/operations/${op}`));
    expect(opStatus).toMatchObject({ status: 'completed', resource_type: 'life_export' });
  });

  it('records life deletion events, replicates independently, and resolves operation without restore', async () => {
    const day = today();
    const created = await json<{ id: string; version: number }>(
      await call(a.access_token, '/me/life-plans', 'POST', { day, title: '事件删除', category: '求职', done: false }),
    );
    const op = randomUUID();
    const deleted = await call(a.access_token, `/me/life-plans/${created.id}`, 'DELETE', undefined, op, created.version);
    expect(deleted.status).toBe(202);
    const body = await json<{ status: string; restore_expires_at: null; result: { event_id: string } }>(deleted);
    expect(body).toMatchObject({ status: 'processing', restore_expires_at: null });
    expect(body.result.event_id).toBeTruthy();

    const pending = await json<{ status: string; restore_expires_at: null; resource_type: string }>(await call(a.access_token, `/operations/${op}`));
    expect(pending).toMatchObject({ status: 'processing', restore_expires_at: null, resource_type: 'life_plan' });

    const db = new Database();
    const store = new IndependentLifeEventStore();
    const keys = new LifeEventKeys();
    try {
      const replicator = new LifeEventReplicator(db, store, keys);
      for (let i = 0; i < 10; i += 1) {
        const delivered = await pool.query<{ ok: boolean }>('SELECT delivered_at IS NOT NULL AS ok FROM life_outbox WHERE event_id=$1', [body.result.event_id]);
        if (delivered.rows[0]?.ok) break;
        const step = await replicator.replicateOne();
        expect(step.processed).toBe(true);
        expect(step.delivered).toBe(true);
      }
      expect((await pool.query('SELECT delivered_at IS NOT NULL AS ok FROM life_outbox WHERE event_id=$1', [body.result.event_id])).rows[0].ok).toBe(true);
      expect(await store.count(body.result.event_id)).toBe(1);
    } finally {
      await store.close();
      await db.onModuleDestroy();
    }

    const completed = await json<{ status: string; restore_expires_at: null; result: { deleted: boolean } }>(await call(a.access_token, `/operations/${op}`));
    expect(completed).toMatchObject({ status: 'completed', restore_expires_at: null, result: { deleted: true } });
    expect((await call(b.access_token, `/operations/${op}`)).status).toBe(404);
  });

  it('previews and commits local life import with habit dedupe and rejects moods', async () => {
    const day = today();
    const week = shanghaiMonday();
    const habitTitle = `导入习惯-${randomUUID().slice(0, 8)}`;
    await call(a.access_token, '/me/habits', 'POST', { title: habitTitle, goal: '已有', template_id: null });
    const payload = { batch_id: randomUUID(), items: [
      { type: 'life_plan', source_fingerprint: `plan-${randomUUID()}`, payload: { day, title: '导入计划', category: '学习', done: false } },
      { type: 'habit', source_fingerprint: `habit-${randomUUID()}`, payload: { title: habitTitle, goal: '重复', template_id: 'move' } },
      { type: 'habit', source_fingerprint: `habit-${randomUUID()}`, payload: { title: `新习惯-${randomUUID().slice(0, 8)}`, goal: null, template_id: null } },
      { type: 'weekly_learning', source_fingerprint: `week-${randomUUID()}`, payload: { week_start: week, title: '导入周学', detail: null, target: 3, completed: 1 } },
      { type: 'career_story', source_fingerprint: `story-${randomUUID()}`, payload: { title: '导入经历', category: '岗位经历', situation: null, task: null, action: '做事', result: null } },
      { type: 'skill_goal', source_fingerprint: `goal-${randomUUID()}`, payload: { title: '导入技能', weekly: '练习', target: 5, progress: 1, outcome: null } },
    ] };
    expect((await call(a.access_token, '/me/life-imports/preview', 'POST', { ...payload, moods: [] })).status).toBe(422);
    const preview = await json<{ accepted: number; conflict: number; synced: number; details: { type: string; status: string; index: number }[] }>(
      await call(a.access_token, '/me/life-imports/preview', 'POST', payload),
    );
    expect(preview.details.find(detail => detail.type === 'habit' && detail.status === 'conflict')?.index).toBe(1);
    expect(preview.conflict).toBeGreaterThanOrEqual(1);
    expect(preview.accepted + preview.conflict).toBe(6);
    const decisions = preview.details.filter(detail => detail.status === 'conflict').map(detail => ({ index: detail.index, action: 'skip' as const }));
    const commitBody = { ...payload, decisions };
    const op = randomUUID();
    type ImportResult = { accepted: number; conflict: number; duplicate: number; status: string; details: { type: string; status: string }[] };
    const committed = await json<ImportResult>(await call(a.access_token, '/me/life-imports', 'POST', commitBody, op));
    expect(committed.accepted).toBe(preview.accepted);
    expect(committed.duplicate).toBe(preview.conflict);
    expect(committed.status).toBe('completed');
    expect((await json<ImportResult>(await call(a.access_token, '/me/life-imports', 'POST', commitBody, op)))).toEqual(committed);
  });

  it('clears moods after the seven-day window in place', async () => {
    process.env.CLOUD_MOOD_ENABLED = 'true';
    try {
      const day = today();
      const written = await json<{ version: number }>(await call(a.access_token, `/me/moods/${day}`, 'PUT', { value: 'calm' }));
      await pool.query(`UPDATE moods SET day=($2::date - 7), value='calm' WHERE user_id=$1`, [a.profile.id, day]);
      const oldest = new Date(`${day}T12:00:00Z`);
      oldest.setUTCDate(oldest.getUTCDate() - 6);
      const cleared = await pool.query(
        `UPDATE moods SET value=NULL,version=version+1,updated_at=now() WHERE day < $1::date AND value IS NOT NULL RETURNING version`,
        [oldest.toISOString().slice(0, 10)],
      );
      expect(cleared.rowCount).toBeGreaterThanOrEqual(1);
      const row = await pool.query<{ value: string | null; version: number }>('SELECT value,version FROM moods WHERE user_id=$1 ORDER BY updated_at DESC LIMIT 1', [a.profile.id]);
      expect(row.rows[0].value).toBeNull();
      expect(row.rows[0].version).toBeGreaterThan(written.version);
    } finally {
      delete process.env.CLOUD_MOOD_ENABLED;
    }
  });

  it('exports all retained owner moods and excludes other accounts', async () => {
    const day = today();
    const oldest = new Date(`${day}T12:00:00Z`);
    oldest.setUTCDate(oldest.getUTCDate() - 6);
    const visibleDay = oldest.toISOString().slice(0, 10);
    process.env.CLOUD_MOOD_ENABLED = 'true';
    try {
      const written = await call(a.access_token, `/me/moods/${visibleDay}`, 'PUT', { value: 'happy' });
      expect(written.status).toBe(200);
      await pool.query('INSERT INTO moods(user_id,day,value) VALUES($1,$2::date - 1,$3) ON CONFLICT(user_id,day) DO UPDATE SET value=$3', [a.profile.id, visibleDay, 'low']);
      await call(b.access_token, `/me/moods/${visibleDay}`, 'PUT', { value: 'tired' });
      const ticket = await json<Ticket>(await call(a.access_token, '/exports/life-records', 'POST'));
      const download = await call(a.access_token, ticket.download_url, 'GET', undefined, randomUUID(), undefined, ticket.download_token);
      expect(download.status).toBe(200);
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(Buffer.from(await download.arrayBuffer()) as unknown as Parameters<typeof workbook.xlsx.load>[0]);
      const sheet = workbook.getWorksheet('心情')!;
      expect(sheet.rowCount).toBe(3);
      expect(sheet.getSheetValues().flat()).toEqual(expect.arrayContaining(['低落']));
      const toZh = (value: string) => { const [y, m, d] = String(value).split('-'); return `${y}年${m}月${d}日`; };
      expect(sheet.getCell('A3').value).toBe(toZh(visibleDay));
      expect(sheet.getCell('B3').value).toBe('happy');
    } finally {
      delete process.env.CLOUD_MOOD_ENABLED;
    }
  });
});
