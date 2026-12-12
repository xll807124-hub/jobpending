import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Pool } from 'pg';
import { AppModule } from '../src/module';

const suite = process.env.DATABASE_URL && process.env.TEST_SESSION_SECRET ? describe : describe.skip;
type Session = { access_token: string; profile: { id: string } };
async function json<T>(response: Response): Promise<T> { return response.json() as Promise<T>; }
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

suite('CLOUD-04 weekly learning / interviews / stories / skills', () => {
  let app: INestApplication;
  let base: string;
  let pool: Pool;
  let a: Session;
  let b: Session;

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    delete process.env.CLOUD_INTERVIEW_ENABLED;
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

  it('saves weekly learning on Monday and blocks over-complete', async () => {
    const week = shanghaiMonday();
    expect((await request(a.access_token, '/me/weekly-learning/2026-12-02')).status).toBe(422);
    const saved = await json<{ week_start: string; value: { version: number; completed: number; target: number } }>(
      await request(a.access_token, `/me/weekly-learning/${week}`, 'PUT', { title: '英语', target: 2 }),
    );
    expect(saved).toMatchObject({ week_start: week, value: { version: 1, completed: 0, target: 2 } });
    const once = await json<{ value: { completed: number; version: number } }>(
      await request(a.access_token, `/me/weekly-learning/${week}/completions`, 'POST', undefined, randomUUID(), 1),
    );
    expect(once.value).toMatchObject({ completed: 1, version: 2 });
    await request(a.access_token, `/me/weekly-learning/${week}/completions`, 'POST', undefined, randomUUID(), 2);
    const over = await request(a.access_token, `/me/weekly-learning/${week}/completions`, 'POST', undefined, randomUUID(), 3);
    expect(over.status).toBe(409);
    expect((await json<{ code: string }>(over)).code).toBe('GOAL_PROGRESS_COMPLETE');
  });

  it('keeps interview writes disabled by default and links life plan when enabled', async () => {
    const disabled = await request(a.access_token, '/me/interview-reviews', 'POST', {
      day: '2026-12-03', company: 'Acme', role: 'FE', questions: 'Q1',
    });
    expect(disabled.status).toBe(422);
    expect((await json<{ code: string }>(disabled)).code).toBe('FEATURE_DISABLED');
    process.env.CLOUD_INTERVIEW_ENABLED = 'true';
    try {
      const created = await json<{ id: string; version: number }>(await request(a.access_token, '/me/interview-reviews', 'POST', {
        day: '2026-12-03', company: 'Acme', role: 'FE', questions: 'Q1', answer: 'A1', improve: 'I1',
      }));
      expect(created.version).toBe(1);
      expect((await request(b.access_token, `/me/interview-reviews/${created.id}`)).status).toBe(404);
      const plan = await json<{ id: string; interview_review_id: string; category: string }>(
        await request(a.access_token, `/me/interview-reviews/${created.id}/life-plan`, 'POST', { day: '2026-12-04' }, randomUUID(), 1),
      );
      expect(plan).toMatchObject({ interview_review_id: created.id, category: '求职' });
      const again = await request(a.access_token, `/me/interview-reviews/${created.id}/life-plan`, 'POST', { day: '2026-12-05' }, randomUUID(), 1);
      expect(again.status).toBe(409);
      expect((await json<{ code: string }>(again)).code).toBe('LIFE_PLAN_ALREADY_LINKED');
      const deleteOp = randomUUID();
      const deletedResponse = await request(a.access_token, `/me/interview-reviews/${created.id}`, 'DELETE', { delete_linked_life_plan: true }, deleteOp, 1);
      expect(deletedResponse.status).toBe(202);
      expect(deletedResponse.headers.get('location')).toBe(`/v1/operations/${deleteOp}`);
      const deleted = await json<{ status: string; restore_expires_at: null }>(deletedResponse);
      expect(deleted).toMatchObject({ status: 'processing', restore_expires_at: null });
      expect((await pool.query('SELECT deleted_at IS NOT NULL AS gone FROM life_plans WHERE id=$1', [plan.id])).rows[0].gone).toBe(true);
    } finally {
      delete process.env.CLOUD_INTERVIEW_ENABLED;
    }
  });

  it('supports career stories and skill goal completions without exceeding target', async () => {
    const story = await json<{ id: string; version: number }>(await request(a.access_token, '/me/career-stories', 'POST', {
      title: '项目', category: '项目经历', action: '落地接口', result: '上线',
    }));
    expect(story.version).toBe(1);
    expect((await request(b.access_token, `/me/career-stories/${story.id}`)).status).toBe(404);
    expect((await request(a.access_token, '/me/career-stories', 'POST', {
      title: '超长'.repeat(100), category: '项目经历', action: 'x',
    })).status).toBe(422);

    const goal = await json<{ id: string; progress: number; target: number; version: number }>(
      await request(a.access_token, '/me/skill-goals', 'POST', { title: '算法', weekly: '每天一题', target: 1 }),
    );
    expect(goal).toMatchObject({ progress: 0, target: 1, version: 1 });
    expect((await request(a.access_token, `/me/skill-goals/${goal.id}`, 'PATCH', { progress: 1 }, randomUUID(), 1)).status).toBe(422);
    const done = await json<{ progress: number; version: number }>(
      await request(a.access_token, `/me/skill-goals/${goal.id}/completions`, 'POST', undefined, randomUUID(), 1),
    );
    expect(done).toMatchObject({ progress: 1, version: 2 });
    const over = await request(a.access_token, `/me/skill-goals/${goal.id}/completions`, 'POST', undefined, randomUUID(), 2);
    expect(over.status).toBe(409);
    expect((await json<{ code: string }>(over)).code).toBe('GOAL_PROGRESS_COMPLETE');
  });
});
