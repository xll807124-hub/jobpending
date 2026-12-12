import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Pool } from 'pg';
import { AppModule } from '../src/module';

const suite = process.env.DATABASE_URL && process.env.TEST_SESSION_SECRET ? describe : describe.skip;
type Session = { access_token: string; profile: { id: string } };
type Summary = { batch_id: string; accepted: number; synced: number; conflict: number; duplicate: number; rejected: number; skipped: number; status?: string; details: { index: number; type: string; status: string; reason?: string; resource_id?: string; skipped_days?: string[] }[] };
async function json<T>(response: Response): Promise<T> { return response.json() as Promise<T>; }
function today(): string { return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()); }
function daysAgo(days: number): string { const d = new Date(`${today()}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - days); return d.toISOString().slice(0, 10); }
function monday(): string { const d = new Date(`${today()}T12:00:00Z`); while (d.getUTCDay() !== 1) d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); }
function item(type: string, payload: object, fingerprint = randomUUID()) { return { type, source_fingerprint: `source-${fingerprint}`, payload }; }

suite('CLOUD-13 frozen import batches', () => {
  let app: INestApplication;
  let base: string;
  let pool: Pool;
  let a: Session;
  let b: Session;
  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    pool = new Pool({ connectionString: process.env.DATABASE_URL });
    app = await NestFactory.create(AppModule, { logger: false });
    app.setGlobalPrefix('v1');
    await app.listen(0, '127.0.0.1');
    base = `http://127.0.0.1:${app.getHttpServer().address().port}/v1`;
    async function login(test_identity: string): Promise<Session> { return json<Session>(await fetch(`${base}/auth/test-session`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-test-session-secret': process.env.TEST_SESSION_SECRET || '' }, body: JSON.stringify({ test_identity }) })); }
    a = await login('test_a'); b = await login('test_b');
  });
  afterAll(async () => { await app?.close(); await pool?.end(); });
  function call(token: string, path: string, body: object, op = randomUUID()): Promise<Response> { return fetch(`${base}${path}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'operation-id': op }, body: JSON.stringify(body) }); }

  it('freezes preview and rejects changed payload, missing preview, sensitive types and other owner batch', async () => {
    const batch = { batch_id: randomUUID(), items: [item('life_plan', { day: today(), title: '批次冻结', category: '生活', done: false })] };
    expect((await call('', '/me/life-imports/preview', batch)).status).toBe(401);
    expect((await call(a.access_token, '/me/life-imports/preview', { ...batch, items: [item('mood', { value: 'happy' })] })).status).toBe(422);
    expect((await call(a.access_token, '/me/life-imports', batch)).status).toBe(409);
    const preview = await json<Summary>(await call(a.access_token, '/me/life-imports/preview', batch));
    expect(preview).toMatchObject({ batch_id: batch.batch_id, accepted: 1, synced: 0, conflict: 0, duplicate: 0 });
    expect((await pool.query('SELECT 1 FROM life_plans WHERE user_id=$1 AND title=$2', [a.profile.id, '批次冻结'])).rowCount).toBe(0);
    const changed = { ...batch, items: [{ ...batch.items[0], payload: { day: today(), title: '修改后', category: '生活', done: false } }] };
    const mismatch = await call(a.access_token, '/me/life-imports', changed);
    expect(mismatch.status).toBe(409);
    expect((await json<{ code: string }>(mismatch)).code).toBe('IMPORT_BATCH_MISMATCH');
    expect((await call(b.access_token, '/me/life-imports', batch)).status).toBe(409);
    expect((await call(a.access_token, '/me/life-imports', { plans: [] })).status).toBe(422);
  });

  it('imports five domains, retains plan fields and full habit check history, and syncs fingerprint rematches', async () => {
    const visible = daysAgo(6), old = daysAgo(7);
    const batch = { batch_id: randomUUID(), items: [
      item('life_plan', { day: today(), title: '迁移重要', category: '学习', done: false, time: '07:45', important: true }),
      item('habit', { title: '迁移习惯', goal: '每天', template_id: 'move', checked_days: [old, visible, today()] }),
      item('weekly_learning', { week_start: monday(), title: '迁移学习', target: 3, completed: 1 }),
      item('career_story', { title: '迁移经历', category: '项目经历', action: '完成' }),
      item('skill_goal', { title: '迁移技能', weekly: '练习', target: 5, progress: 2 }),
    ] };
    const preview = await json<Summary>(await call(a.access_token, '/me/life-imports/preview', batch));
    expect(preview).toMatchObject({ accepted: 5, synced: 0, conflict: 0, duplicate: 0, skipped: 0 });
    expect(preview.details[1].skipped_days).toEqual([]);
    const op = randomUUID();
    const result = await json<Summary>(await call(a.access_token, '/me/life-imports', batch, op));
    expect(result).toMatchObject({ accepted: 5, synced: 0, conflict: 0, duplicate: 0, skipped: 0, status: 'completed' });
    expect(await json<Summary>(await call(a.access_token, '/me/life-imports', batch, op))).toEqual(result);
    expect(await json<Summary>(await call(a.access_token, '/me/life-imports', batch))).toEqual(result);
    expect((await pool.query('SELECT to_char(time,\'HH24:MI\') AS time,important FROM life_plans WHERE user_id=$1 AND title=$2', [a.profile.id, '迁移重要'])).rows[0]).toMatchObject({ time: '07:45', important: true });
    const checks = await pool.query<{ day: string }>(`SELECT c.day::text AS day FROM habit_checks c JOIN habits h ON h.id=c.habit_id WHERE h.user_id=$1 AND h.title='迁移习惯' ORDER BY c.day`, [a.profile.id]);
    expect(checks.rows.map(row => row.day)).toEqual([old, visible, today()]);
    const newBatch = { ...batch, batch_id: randomUUID() };
    const secondPreview = await json<Summary>(await call(a.access_token, '/me/life-imports/preview', newBatch));
    expect(secondPreview).toMatchObject({ accepted: 0, synced: 5, conflict: 0 });
    const secondResult = await json<Summary>(await call(a.access_token, '/me/life-imports', newBatch));
    expect(secondResult).toMatchObject({ accepted: 0, synced: 5, status: 'completed' });
    const operation = await fetch(`${base}/operations/${op}`, { headers: { authorization: `Bearer ${a.access_token}` } });
    expect(operation.status).toBe(200);
    expect((await json<{ resource_type: string }>(operation)).resource_type).toBe('life_import');
  });

  it('matches client_id for update and requires overwrite decisions on title conflicts', async () => {
    const created = await json<{ id: string; version: number }>(await fetch(`${base}/me/habits`, {
      method: 'POST',
      headers: { authorization: `Bearer ${a.access_token}`, 'content-type': 'application/json', 'operation-id': randomUUID() },
      body: JSON.stringify({ title: '冲突习惯', goal: '旧', template_id: null }),
    }));
    const existingDay = '2024-01-01';
    await pool.query('INSERT INTO habit_checks(habit_id,user_id,day) VALUES($1,$2,$3::date)', [created.id, a.profile.id, existingDay]);
    const syncedBatch = {
      batch_id: randomUUID(),
      items: [{ type: 'habit', source_fingerprint: `source-${randomUUID()}`, client_id: created.id, payload: { title: '冲突习惯', goal: '已同步', template_id: null, checked_days: [today()] } }],
    };
    const syncedPreview = await json<Summary>(await call(a.access_token, '/me/life-imports/preview', syncedBatch));
    expect(syncedPreview).toMatchObject({ accepted: 0, synced: 1, conflict: 0 });
    const synced = await json<Summary>(await call(a.access_token, '/me/life-imports', syncedBatch));
    expect(synced).toMatchObject({ synced: 1, status: 'completed' });
    expect((await pool.query('SELECT goal,version FROM habits WHERE id=$1', [created.id])).rows[0]).toMatchObject({ goal: '已同步', version: created.version + 1 });

    const conflictBatch = {
      batch_id: randomUUID(),
      items: [{ type: 'habit', source_fingerprint: `source-${randomUUID()}`, client_id: randomUUID(), payload: { title: '冲突习惯', goal: '覆盖', template_id: 'water', checked_days: [] } }],
    };
    const conflictPreview = await json<Summary>(await call(a.access_token, '/me/life-imports/preview', conflictBatch));
    expect(conflictPreview).toMatchObject({ conflict: 1, accepted: 0 });
    expect(conflictPreview.details[0]).toMatchObject({ status: 'conflict', reason: 'TITLE_MATCH_ID_MISMATCH', resource_id: created.id });
    expect((await call(a.access_token, '/me/life-imports', conflictBatch)).status).toBe(422);
    const duplicateCreate = await call(a.access_token, '/me/life-imports', { ...conflictBatch, decisions: [{ index: 0, action: 'create_new' }] });
    expect(duplicateCreate.status).toBe(409);
    expect((await json<{ code: string }>(duplicateCreate)).code).toBe('HABIT_TITLE_CONFLICT');
    const overwrite = await json<Summary>(await call(a.access_token, '/me/life-imports', { ...conflictBatch, decisions: [{ index: 0, action: 'overwrite' }] }));
    expect(overwrite).toMatchObject({ synced: 1, conflict: 0, status: 'completed' });
    expect((await pool.query('SELECT goal,template_id FROM habits WHERE id=$1', [created.id])).rows[0]).toMatchObject({ goal: '覆盖', template_id: 'water' });
    const preserved = await pool.query<{ day: string }>('SELECT day::text AS day FROM habit_checks WHERE habit_id=$1 ORDER BY day', [created.id]);
    expect(preserved.rows.map(row => row.day)).toEqual([existingDay, today()]);
    expect((await pool.query<{ day: string }>('SELECT last_checked_day::text AS day FROM habits WHERE id=$1', [created.id])).rows[0].day).toBe(today());

    const createBatch = {
      batch_id: randomUUID(),
      items: [{ type: 'career_story', source_fingerprint: `source-${randomUUID()}`, payload: { title: '同名经历', category: '项目经历', action: '一' } }],
    };
    await call(a.access_token, '/me/life-imports/preview', createBatch);
    await call(a.access_token, '/me/life-imports', createBatch);
    const createConflict = {
      batch_id: randomUUID(),
      items: [{ type: 'career_story', source_fingerprint: `source-${randomUUID()}`, payload: { title: '同名经历', category: '岗位经历', action: '二' } }],
    };
    await call(a.access_token, '/me/life-imports/preview', createConflict);
    const createdNew = await json<Summary>(await call(a.access_token, '/me/life-imports', { ...createConflict, decisions: [{ index: 0, action: 'create_new' }] }));
    expect(createdNew).toMatchObject({ accepted: 1, status: 'completed' });
    expect((await pool.query('SELECT count(*)::int AS n FROM career_stories WHERE user_id=$1 AND title=$2 AND deleted_at IS NULL', [a.profile.id, '同名经历'])).rows[0].n).toBe(2);
    const skipBatch = {
      batch_id: randomUUID(),
      items: [{ type: 'career_story', source_fingerprint: `source-${randomUUID()}`, payload: { title: '同名经历', category: '专业技能', action: '三' } }],
    };
    await call(a.access_token, '/me/life-imports/preview', skipBatch);
    const skipped = await json<Summary>(await call(a.access_token, '/me/life-imports', { ...skipBatch, decisions: [{ index: 0, action: 'skip' }] }));
    expect(skipped).toMatchObject({ duplicate: 1, status: 'completed' });
    expect((await pool.query('SELECT count(*)::int AS n FROM career_stories WHERE user_id=$1 AND title=$2 AND deleted_at IS NULL', [a.profile.id, '同名经历'])).rows[0].n).toBe(2);
  });

  it('serializes concurrent batches for one source and isolates source keys by account', async () => {
    const source = item('career_story', { title: '并发经历', category: '岗位经历', action: '已完成' });
    const left = { batch_id: randomUUID(), items: [source] }, right = { batch_id: randomUUID(), items: [source] };
    await call(a.access_token, '/me/life-imports/preview', left);
    await call(a.access_token, '/me/life-imports/preview', right);
    const responses = await Promise.all([call(a.access_token, '/me/life-imports', left), call(a.access_token, '/me/life-imports', right)]);
    const results = await Promise.all(responses.map(response => json<Summary>(response)));
    expect(results.every(result => result.status === 'completed')).toBe(true);
    expect(results.reduce((sum, result) => sum + result.accepted + result.synced, 0)).toBeGreaterThanOrEqual(1);
    expect((await pool.query('SELECT count(*)::int AS n FROM career_stories WHERE user_id=$1 AND title=$2 AND deleted_at IS NULL', [a.profile.id, '并发经历'])).rows[0].n).toBe(1);
    await call(b.access_token, '/me/life-imports/preview', right);
    expect((await json<Summary>(await call(b.access_token, '/me/life-imports', right))).accepted).toBe(1);
  });

  it('rolls back all records and operation on injected failure, then retries original batch', async () => {
    const batch = { batch_id: randomUUID(), items: [item('life_plan', { day: today(), title: '回滚计划', category: '生活', done: false }), item('career_story', { title: '回滚经历', category: '项目经历', action: '执行' })] };
    await call(a.access_token, '/me/life-imports/preview', batch);
    await pool.query(`CREATE FUNCTION reject_import_source() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.record_type='career_story' THEN RAISE EXCEPTION 'injected import failure'; END IF; RETURN NEW; END $$`);
    await pool.query('CREATE TRIGGER reject_import_source BEFORE INSERT ON life_import_sources FOR EACH ROW EXECUTE FUNCTION reject_import_source()');
    const op = randomUUID();
    try { expect((await call(a.access_token, '/me/life-imports', batch, op)).status).toBe(500); }
    finally { await pool.query('DROP TRIGGER reject_import_source ON life_import_sources'); await pool.query('DROP FUNCTION reject_import_source()'); }
    expect((await pool.query('SELECT 1 FROM life_plans WHERE user_id=$1 AND title=$2', [a.profile.id, '回滚计划'])).rowCount).toBe(0);
    expect((await pool.query('SELECT 1 FROM operations WHERE user_id=$1 AND id=$2', [a.profile.id, op])).rowCount).toBe(0);
    expect((await json<Summary>(await call(a.access_token, '/me/life-imports', batch, op))).accepted).toBe(2);
  });
});
