import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Pool } from 'pg';
import { AppModule } from '../src/module';
import { LifeService } from '../src/life';
import { Database } from '../src/database';
import { IndependentMoodEventStore, MoodEventKeys, MoodEventReplicator, replayMoodClears } from '../src/mood-events';

const suite = process.env.DATABASE_URL && process.env.TEST_SESSION_SECRET ? describe : describe.skip;
type Session = { access_token: string; profile: { id: string } };
async function json<T>(response: Response): Promise<T> { return response.json() as Promise<T>; }
function today(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
function daysAgo(days: number): string {
  const date = new Date(`${today()}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString().slice(0, 10);
}

suite('CLOUD-03 life plans / habits / moods', () => {
  let app: INestApplication;
  let base: string;
  let pool: Pool;
  let a: Session;
  let b: Session;

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    delete process.env.CLOUD_MOOD_ENABLED;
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
  afterAll(async () => { await app?.close(); await pool?.end(); });

  function request(token: string, path: string, method = 'GET', body?: object, operationId = randomUUID(), version?: number): Promise<Response> {
    return fetch(`${base}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        'operation-id': operationId,
        ...(version !== undefined ? { 'if-match': `"${version}"` } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  }

  it('creates plans with isolation, idempotency, version conflict and soft delete', async () => {
    expect((await fetch(`${base}/me/life-plans`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status).toBe(401);
    const day = today();
    const op = randomUUID();
    const body = { day, title: '准备面试', category: '求职', done: false };
    const create = () => request(a.access_token, '/me/life-plans', 'POST', body, op);
    const createdResponse = await create();
    expect(createdResponse.status).toBe(201);
    const created = await json<{ id: string; version: number; title: string; created_at: string }>(createdResponse);
    expect(created).toMatchObject({ version: 1, title: '准备面试' });
    expect(created.created_at).toBeTruthy();
    expect((await json<{ id: string }>(await create())).id).toBe(created.id);
    expect((await request(b.access_token, `/me/life-plans/${created.id}`, 'PATCH', { ...body, title: '越权' }, randomUUID(), 1)).status).toBe(404);
    const listed = await json<{ items: { id: string }[]; next_cursor: string | null }>(await request(a.access_token, `/me/life-plans?day=${day}`));
    expect(listed.items.some(item => item.id === created.id)).toBe(true);
    expect((await request(b.access_token, `/me/life-plans?day=${day}`).then(r => json<{ items: { id: string }[] }>(r))).items.some(item => item.id === created.id)).toBe(false);
    const patched = await json<{ version: number; done: boolean }>(await request(a.access_token, `/me/life-plans/${created.id}`, 'PATCH', { ...body, done: true }, randomUUID(), 1));
    expect(patched).toMatchObject({ version: 2, done: true });
    expect((await request(a.access_token, `/me/life-plans/${created.id}`, 'PATCH', { ...body, done: false }, randomUUID(), 1)).status).toBe(409);
    expect((await request(a.access_token, '/me/life-plans', 'POST', { ...body, extra: 1 }, randomUUID())).status).toBe(422);
    const deleteOp = randomUUID();
    const deletedResponse = await request(a.access_token, `/me/life-plans/${created.id}`, 'DELETE', undefined, deleteOp, 2);
    expect(deletedResponse.status).toBe(202);
    expect(deletedResponse.headers.get('location')).toBe(`/v1/operations/${deleteOp}`);
    const deleted = await json<{ status: string; restore_expires_at: null; resource_type: string }>(deletedResponse);
    expect(deleted).toMatchObject({ status: 'processing', restore_expires_at: null, resource_type: 'life_plan' });
    expect((await json<{ items: { id: string }[] }>(await request(a.access_token, `/me/life-plans?day=${day}`))).items.some(item => item.id === created.id)).toBe(false);
    expect((await pool.query('SELECT deleted_at IS NOT NULL AS gone FROM life_plans WHERE id=$1', [created.id])).rows[0].gone).toBe(true);
  });

  it('supports habit check uniqueness for today and concurrent version conflict', async () => {
    const created = await json<{ id: string; version: number; last_checked_day: string | null }>(
      await request(a.access_token, '/me/habits', 'POST', { title: '喝水', goal: '八杯', template_id: 'water' }),
    );
    expect(created.last_checked_day).toBeNull();
    const day = today();
    const checked = await json<{ version: number; last_checked_day: string; recent_checked_days: string[] }>(
      await request(a.access_token, `/me/habits/${created.id}/checks/${day}`, 'PUT', undefined, randomUUID(), 1),
    );
    expect(checked).toMatchObject({ version: 2, last_checked_day: day, recent_checked_days: [day] });
    expect((await request(a.access_token, `/me/habits/${created.id}/checks/2099-01-01`, 'PUT', undefined, randomUUID(), 2)).status).toBe(422);
    const results = await Promise.all([
      request(a.access_token, `/me/habits/${created.id}/checks/${day}`, 'PUT', undefined, randomUUID(), 2),
      request(a.access_token, `/me/habits/${created.id}/checks/${day}`, 'DELETE', undefined, randomUUID(), 2),
    ]);
    expect(results.map(r => r.status).sort()).toEqual([200, 409]);
    expect((await request(b.access_token, `/me/habits/${created.id}/checks/${day}`, 'PUT', undefined, randomUUID(), 2)).status).toBe(404);
    const listed = await json<{ items: { id: string; version: number }[] }>(await request(a.access_token, '/me/habits'));
    const current = listed.items.find(item => item.id === created.id);
    expect(current).toBeTruthy();
    const habitDelete = await request(a.access_token, `/me/habits/${created.id}`, 'DELETE', undefined, randomUUID(), current!.version);
    expect(habitDelete.status).toBe(202);
    const deleted = await json<{ status: string }>(habitDelete);
    expect(deleted.status).toBe('processing');
    expect((await json<{ items: { id: string }[] }>(await request(a.access_token, '/me/habits'))).items.some(item => item.id === created.id)).toBe(false);
  });

  it('keeps mood writes FEATURE_DISABLED by default and allows gated local write', async () => {
    const day = today();
    const disabled = await request(a.access_token, `/me/moods/${day}`, 'PUT', { value: 'calm' });
    expect(disabled.status).toBe(422);
    expect((await json<{ code: string }>(disabled)).code).toBe('FEATURE_DISABLED');
    expect((await pool.query('SELECT 1 FROM moods WHERE user_id=$1 AND day=$2::date', [a.profile.id, day])).rowCount).toBe(0);
    process.env.CLOUD_MOOD_ENABLED = 'true';
    try {
      const written = await json<{ value: string; version: number; note: string; credit: string }>(
        await request(a.access_token, `/me/moods/${day}`, 'PUT', { value: 'calm', note: 'wrote today', credit: 'tea' }),
      );
      expect(written).toMatchObject({ value: 'calm', version: 1, note: 'wrote today', credit: 'tea' });
      const cleared = await json<{ value: null; version: number; note: string; credit: string }>(
        await request(a.access_token, `/me/moods/${day}`, 'DELETE', undefined, randomUUID(), 1),
      );
      expect(cleared).toMatchObject({ value: null, version: 2, note: '', credit: '' });
      expect((await request(a.access_token, `/me/moods/${day}`, 'PUT', { value: 'worried' })).status).toBe(422);
    } finally {
      delete process.env.CLOUD_MOOD_ENABLED;
    }
  });

  it('lists only own seven-day moods, enforces versions and operation replay at the boundary', async () => {
    const oldest = daysAgo(6);
    const expired = daysAgo(7);
    process.env.CLOUD_MOOD_ENABLED = 'true';
    try {
      const op = randomUUID();
      const first = await request(a.access_token, `/me/moods/${oldest}`, 'PUT', { value: 'happy' }, op);
      expect(first.status).toBe(200);
      expect((await json<{ version: number }>(first)).version).toBe(1);
      const replay = await request(a.access_token, `/me/moods/${oldest}`, 'PUT', { value: 'happy' }, op);
      expect((await json<{ version: number }>(replay)).version).toBe(1);
      expect((await request(a.access_token, `/me/moods/${oldest}`, 'PUT', { value: 'low' }, op)).status).toBe(409);
      expect((await request(a.access_token, `/me/moods/${oldest}`, 'PUT', { value: 'low' }, randomUUID(), 2)).status).toBe(409);
      expect((await request(a.access_token, `/me/moods/${expired}`, 'PUT', { value: 'low' })).status).toBe(422);
      const withText = await request(a.access_token, `/me/moods/${oldest}`, 'PUT', { value: 'low', note: 'private', credit: 'walk' }, randomUUID(), 1);
      expect(withText.status).toBe(200);
      expect(await json<{ value: string; note: string; credit: string; version: number }>(withText)).toMatchObject({
        value: 'low',
        note: 'private',
        credit: 'walk',
        version: 2,
      });
      const keepText = await request(a.access_token, `/me/moods/${oldest}`, 'PUT', { value: 'calm' }, randomUUID(), 2);
      expect(await json<{ value: string; note: string; credit: string; version: number }>(keepText)).toMatchObject({
        value: 'calm',
        note: 'private',
        credit: 'walk',
        version: 3,
      });
      const aList = await json<{ items: { day: string; note?: string }[] }>(await request(a.access_token, '/me/moods'));
      const bList = await json<{ items: { day: string }[] }>(await request(b.access_token, '/me/moods'));
      expect(aList.items.some(item => item.day === oldest && item.note === 'private')).toBe(true);
      expect(bList.items.some(item => item.day === oldest)).toBe(false);
      expect((await json<{ value: null }>(await request(a.access_token, `/me/moods/${expired}`))).value).toBeNull();
      expect((await request(a.access_token, `/me/moods?from=${expired}`)).status).toBe(422);
      expect((await request('', '/me/moods')).status).toBe(401);
      const cleared = await request(a.access_token, `/me/moods/${oldest}`, 'DELETE', undefined, randomUUID(), 3);
      expect(cleared.status).toBe(200);
      expect((await json<{ value: null; note: string; credit: string }>(cleared))).toMatchObject({ value: null, note: '', credit: '' });
      const oldRow = await pool.query('UPDATE moods SET value=$3 WHERE user_id=$1 AND day=$2::date RETURNING version', [a.profile.id, oldest, 'happy']);
      expect(oldRow.rowCount).toBe(1);
      expect((await app.get(LifeService).cleanupExpiredMoods()).cleared).toBe(0);
      expect((await pool.query('SELECT value FROM moods WHERE user_id=$1 AND day=$2::date', [a.profile.id, oldest])).rows[0].value).toBe('happy');
      await pool.query('UPDATE moods SET day=$3::date WHERE user_id=$1 AND day=$2::date', [a.profile.id, oldest, expired]);
      expect((await app.get(LifeService).cleanupExpiredMoods()).cleared).toBe(0);
      expect((await pool.query('SELECT value FROM moods WHERE user_id=$1 AND day=$2::date', [a.profile.id, expired])).rows[0].value).toBe('happy');
    } finally {
      delete process.env.CLOUD_MOOD_ENABLED;
    }
  });

  it('replicates a value-free clear event and prevents old-backup mood resurrection before opening reads', async () => {
    const day = today();
    const db = app.get(Database);
    const keys = new MoodEventKeys();
    const store = new IndependentMoodEventStore();
    process.env.CLOUD_MOOD_ENABLED = 'true';
    try {
      const set = await request(b.access_token, `/me/moods/${day}`, 'PUT', { value: 'low' });
      expect(set.status).toBe(200);
      const clearOp = randomUUID();
      const cleared = await request(b.access_token, `/me/moods/${day}`, 'DELETE', undefined, clearOp, 1);
      expect(cleared.status).toBe(200);
      const event = await pool.query<{ payload: Record<string, unknown>; id: string }>('SELECT id,payload FROM mood_clear_events WHERE user_id=$1 AND operation_id=$2', [b.profile.id, clearOp]);
      expect(event.rowCount).toBe(1);
      expect(JSON.stringify(event.rows[0].payload)).not.toContain('low');
      const replicator = new MoodEventReplicator(db, store, keys);
      for (let attempt = 0; attempt < 4 && !(await store.list()).some(row => row.payload.id === event.rows[0].id); attempt++) {
        expect((await replicator.replicateOne()).processed).toBe(true);
      }
      expect((await pool.query('SELECT last_error_code FROM mood_clear_outbox WHERE event_id=$1', [event.rows[0].id])).rows[0].last_error_code).toBeNull();
      expect((await store.list()).some(row => row.payload.id === event.rows[0].id)).toBe(true);
      await pool.query("UPDATE recovery_read_gate SET state='closed' WHERE singleton=true");
      await pool.query('UPDATE moods SET value=$3,version=1 WHERE user_id=$1 AND day=$2::date', [b.profile.id, day, 'low']);
      await pool.query('DELETE FROM mood_clear_outbox WHERE event_id=$1', [event.rows[0].id]);
      await pool.query('DELETE FROM mood_clear_events WHERE id=$1', [event.rows[0].id]);
      expect(await replayMoodClears(db, store, keys)).toBeGreaterThanOrEqual(1);
      const restored = await pool.query<{ value: string | null; version: number }>('SELECT value,version FROM moods WHERE user_id=$1 AND day=$2::date', [b.profile.id, day]);
      expect(restored.rows[0]).toMatchObject({ value: null, version: 2 });
      expect((await pool.query('SELECT 1 FROM mood_clear_events WHERE id=$1', [event.rows[0].id])).rowCount).toBe(1);
      const eventPool = new Pool({ connectionString: process.env.EVENT_DATABASE_URL });
      try {
        await eventPool.query('UPDATE independent_mood_clear_events SET event_hmac=$2 WHERE event_id=$1', [event.rows[0].id, '0'.repeat(64)]);
        await expect(replayMoodClears(db, store, keys)).rejects.toThrow('RECOVERY_MOOD_EVENT_INTEGRITY_MISMATCH');
      } finally {
        await eventPool.end();
      }
    } finally {
      delete process.env.CLOUD_MOOD_ENABLED;
      await store.close();
    }
  });

  it('rolls back mood cancellation and operation when the safety event cannot be written', async () => {
    const day = daysAgo(1);
    process.env.CLOUD_MOOD_ENABLED = 'true';
    try {
      expect((await request(a.access_token, `/me/moods/${day}`, 'PUT', { value: 'good' })).status).toBe(200);
      await pool.query(`CREATE FUNCTION reject_mood_event() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected mood event failure'; END $$`);
      await pool.query('CREATE TRIGGER reject_mood_event BEFORE INSERT ON mood_clear_events FOR EACH ROW EXECUTE FUNCTION reject_mood_event()');
      const op = randomUUID();
      expect((await request(a.access_token, `/me/moods/${day}`, 'DELETE', undefined, op, 1)).status).toBe(500);
      expect((await pool.query('SELECT value,version FROM moods WHERE user_id=$1 AND day=$2::date', [a.profile.id, day])).rows[0]).toMatchObject({ value: 'good', version: 1 });
      expect((await pool.query('SELECT 1 FROM operations WHERE user_id=$1 AND id=$2', [a.profile.id, op])).rowCount).toBe(0);
    } finally {
      await pool.query('DROP TRIGGER IF EXISTS reject_mood_event ON mood_clear_events');
      await pool.query('DROP FUNCTION IF EXISTS reject_mood_event()');
      delete process.env.CLOUD_MOOD_ENABLED;
    }
  });

  it('allows only one concurrent mood update at the same version', async () => {
    const day = daysAgo(2);
    process.env.CLOUD_MOOD_ENABLED = 'true';
    try {
      expect((await request(b.access_token, `/me/moods/${day}`, 'PUT', { value: 'calm' })).status).toBe(200);
      const results = await Promise.all([
        request(b.access_token, `/me/moods/${day}`, 'PUT', { value: 'good' }, randomUUID(), 1),
        request(b.access_token, `/me/moods/${day}`, 'PUT', { value: 'tired' }, randomUUID(), 1),
      ]);
      expect(results.map(result => result.status).sort()).toEqual([200, 409]);
      expect((await pool.query('SELECT version FROM moods WHERE user_id=$1 AND day=$2::date', [b.profile.id, day])).rows[0].version).toBe(2);
    } finally {
      delete process.env.CLOUD_MOOD_ENABLED;
    }
  });
});
