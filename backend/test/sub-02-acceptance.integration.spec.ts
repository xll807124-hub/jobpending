import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Pool } from 'pg';
import { AppModule } from '../src/module';

const suite = process.env.DATABASE_URL && process.env.TEST_SESSION_SECRET ? describe : describe.skip;
type Session = { access_token: string; profile: { id: string } };

suite('SUB-02 independent acceptance', () => {
  let app: INestApplication;
  let db: Pool;
  let base: string;
  let owner: Session;
  let stranger: Session;
  const template = 'local-test-template-id-571';

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    process.env.WECHAT_REMINDER_TEMPLATE_ID = template;
    db = new Pool({ connectionString: process.env.DATABASE_URL });
    app = await NestFactory.create(AppModule, { logger: false });
    app.setGlobalPrefix('v1');
    await app.listen(0, '127.0.0.1');
    base = `http://127.0.0.1:${app.getHttpServer().address().port}/v1`;
    async function login(identity: string): Promise<Session> {
      const response = await fetch(`${base}/auth/test-session`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-test-session-secret': process.env.TEST_SESSION_SECRET || '' }, body: JSON.stringify({ test_identity: identity }) });
      return response.json() as Promise<Session>;
    }
    owner = await login('test_a');
    stranger = await login('test_b');
  });

  afterAll(async () => { await app?.close(); await db?.end(); });

  function request(token: string, path: string, method = 'GET', body?: object, operation?: string): Promise<Response> {
    return fetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...(operation ? { 'operation-id': operation } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  }

  it('requires an operation ID and keeps failed requests out of persistence', async () => {
    const body = { kind: 'daily', template_id: template, result: 'accept', client_request_id: randomUUID() };
    expect((await request(owner.access_token, '/me/reminders/subscriptions', 'POST', body)).status).toBe(422);
    expect((await request(owner.access_token, '/me/reminders/subscriptions', 'POST', { ...body, result: 'reject' }, randomUUID())).status).toBe(422);
    expect((await request(owner.access_token, '/me/reminders/subscriptions', 'POST', { ...body, result: 'cancel' }, randomUUID())).status).toBe(422);
    const count = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM reminder_subscriptions WHERE user_id=$1 AND client_request_id=$2', [owner.profile.id, body.client_request_id]);
    expect(count.rows[0].n).toBe(0);
  });

  it('hides another account’s plan and retains authorization when preferences are disabled', async () => {
    const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const planResponse = await request(owner.access_token, '/me/life-plans', 'POST', { day: date, title: '验收隔离计划', category: '生活', done: false }, randomUUID());
    expect(planResponse.status).toBe(201);
    const plan = await planResponse.json() as { id: string };
    expect((await request(stranger.access_token, `/me/reminders?plan_id=${plan.id}`)).status).toBe(404);
    const body = { kind: 'daily', template_id: template, result: 'accept', client_request_id: randomUUID() };
    expect((await request(owner.access_token, '/me/reminders/subscriptions', 'POST', body, randomUUID())).status).toBe(200);
    expect((await request(owner.access_token, '/me/reminders/preferences', 'PATCH', { today: false, followups: false })).status).toBe(200);
    const state = await (await request(owner.access_token, '/me/reminders')).json() as { daily_status: string };
    expect(state.daily_status).toBe('disabled');
    const persisted = await db.query<{ status: string }>('SELECT status FROM reminder_subscriptions WHERE user_id=$1 AND client_request_id=$2', [owner.profile.id, body.client_request_id]);
    expect(persisted.rows[0].status).toBe('available');
  });
});
