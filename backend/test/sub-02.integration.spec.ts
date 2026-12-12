import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Pool } from 'pg';
import { AppModule } from '../src/module';
import { ReminderService } from '../src/reminders';
import { ReminderWechatTransport } from '../src/reminder-wechat-transport';

const suite = process.env.DATABASE_URL && process.env.TEST_SESSION_SECRET ? describe : describe.skip;
type Session = { access_token: string; profile: { id: string } };
const json = <T>(response: Response): Promise<T> => response.json() as Promise<T>;
function day(offset: number): string {
  const current = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const date = new Date(`${current}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

suite('SUB-02 reminder registration', () => {
  let app: INestApplication, base: string, db: Pool, a: Session, b: Session;
  const template = 'local-test-template-id-571';
  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    process.env.WECHAT_REMINDER_TEMPLATE_ID = template;
    db = new Pool({ connectionString: process.env.DATABASE_URL });
    app = await NestFactory.create(AppModule, { logger: false });
    app.setGlobalPrefix('v1');
    await app.listen(0, '127.0.0.1');
    base = `http://127.0.0.1:${app.getHttpServer().address().port}/v1`;
    const login = (test_identity: string) => fetch(`${base}/auth/test-session`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-test-session-secret': process.env.TEST_SESSION_SECRET || '' }, body: JSON.stringify({ test_identity }) }).then(response => json<Session>(response));
    a = await login('test_a'); b = await login('test_b');
  });
  afterAll(async () => { await app?.close(); await db?.end(); });
  function call(token: string, path: string, method = 'GET', body?: object, op = randomUUID()): Promise<Response> {
    return fetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'operation-id': op }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  }

  it('test sending is gated, private, consumes one authorization and never repeats an unknown send', async () => {
    const previous = {
      flag: process.env.REMINDER_TEST_SEND_ENABLED,
      page: process.env.WECHAT_REMINDER_PAGE,
      state: process.env.WECHAT_REMINDER_STATE,
      appId: process.env.WECHAT_APP_ID,
      appSecret: process.env.WECHAT_APP_SECRET,
    };
    const authorization = async () => json<{ subscription_id: string }>(await call(a.access_token, '/me/reminders/subscriptions', 'POST', { kind: 'daily', template_id: template, result: 'accept', client_request_id: randomUUID() }));
    const sub = await authorization();
    process.env.REMINDER_TEST_SEND_ENABLED = 'false';
    expect((await call(a.access_token, '/me/reminders/test-send', 'POST', { subscription_id: sub.subscription_id })).status).toBe(422);
    const token = jest.spyOn(ReminderWechatTransport.prototype, 'getToken').mockResolvedValue('mock-token');
    const send = jest.spyOn(ReminderWechatTransport.prototype, 'sendTest').mockResolvedValue({ kind: 'accepted' });
    try {
      process.env.REMINDER_TEST_SEND_ENABLED = 'true';
      process.env.WECHAT_REMINDER_PAGE = 'pages/followups/index';
      process.env.WECHAT_REMINDER_STATE = 'trial';
      process.env.WECHAT_APP_ID = 'mock-test-app';
      process.env.WECHAT_APP_SECRET = 'mock-test-secret';
      expect((await call(a.access_token, '/me/reminders/test-send', 'POST', { subscription_id: sub.subscription_id })).status).toBe(422);
      await db.query('UPDATE users SET wechat_openid=$2 WHERE id=$1', [a.profile.id, 'mock-openid-test-a']);
      await db.query('UPDATE users SET wechat_openid=$2 WHERE id=$1', [b.profile.id, 'mock-openid-test-b']);
      expect((await json<{ test_send_enabled: boolean }>(await call(a.access_token, '/me/reminders'))).test_send_enabled).toBe(true);
      expect((await call(b.access_token, '/me/reminders/test-send', 'POST', { subscription_id: sub.subscription_id })).status).toBe(404);
      expect(await json(await call(a.access_token, '/me/reminders/test-send', 'POST', { subscription_id: sub.subscription_id }))).toEqual({ status: 'sent' });
      expect((await call(a.access_token, '/me/reminders/test-send', 'POST', { subscription_id: sub.subscription_id })).status).toBe(409);
      expect((await db.query<{ status: string }>('SELECT status FROM reminder_subscriptions WHERE id=$1', [sub.subscription_id])).rows[0].status).toBe('consumed');
      const uncertain = await authorization();
      send.mockResolvedValue({ kind: 'unknown' });
      expect(await json(await call(a.access_token, '/me/reminders/test-send', 'POST', { subscription_id: uncertain.subscription_id }))).toEqual({ status: 'delivery_unknown' });
      expect((await call(a.access_token, '/me/reminders/test-send', 'POST', { subscription_id: uncertain.subscription_id })).status).toBe(409);
      expect(send).toHaveBeenCalledTimes(2);
    } finally {
      token.mockRestore(); send.mockRestore();
      await db.query('DELETE FROM reminder_subscriptions WHERE user_id=$1', [a.profile.id]);
      await db.query('UPDATE users SET wechat_openid=NULL WHERE id=$1', [a.profile.id]);
      await db.query('UPDATE users SET wechat_openid=NULL WHERE id=$1', [b.profile.id]);
      for (const [key, value] of Object.entries({ REMINDER_TEST_SEND_ENABLED: previous.flag, WECHAT_REMINDER_PAGE: previous.page, WECHAT_REMINDER_STATE: previous.state, WECHAT_APP_ID: previous.appId, WECHAT_APP_SECRET: previous.appSecret })) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
    }
  });

  it('keeps preferences and subscriptions private, idempotent, and disallows duplicate authorization counts', async () => {
    expect((await call('', '/me/reminders')).status).toBe(401);
    const defaults = await json<{ preferences: object; daily_status: string }>(await call(a.access_token, '/me/reminders'));
    expect(defaults.preferences).toEqual({ today: true, followups: true, before_start: true });
    expect(defaults.daily_status).toBe('not_subscribed');
    expect((await call(a.access_token, '/me/reminders/preferences', 'PATCH', { today: false, extra: true })).status).toBe(422);
    expect(await json(await call(a.access_token, '/me/reminders/preferences', 'PATCH', { today: false }))).toEqual({ today: false, followups: true, before_start: true });
    expect((await json<{ preferences: { today: boolean } }>(await call(b.access_token, '/me/reminders'))).preferences.today).toBe(true);

    const body = { kind: 'daily', template_id: template, result: 'accept', client_request_id: randomUUID() };
    const op = randomUUID();
    const first = await json<{ subscription_id: string; status: string }>(await call(a.access_token, '/me/reminders/subscriptions', 'POST', body, op));
    expect(first.status).toBe('available');
    expect(await json(await call(a.access_token, '/me/reminders/subscriptions', 'POST', body, op))).toEqual(first);
    expect(await json(await call(a.access_token, '/me/reminders/subscriptions', 'POST', body))).toEqual(first);
    expect((await call(a.access_token, '/me/reminders/subscriptions', 'POST', { ...body, kind: 'before_start' })).status).toBe(409);
    expect((await call(a.access_token, '/me/reminders/subscriptions', 'POST', { ...body, result: 'reject', client_request_id: randomUUID() })).status).toBe(422);
    expect((await call(a.access_token, '/me/reminders/subscriptions', 'POST', { ...body, template_id: 'another-template-id', client_request_id: randomUUID() })).status).toBe(422);
    expect((await db.query<{ n: number }>('SELECT count(*)::int AS n FROM reminder_subscriptions WHERE user_id=$1', [a.profile.id])).rows[0].n).toBe(1);
    const concurrent = { ...body, client_request_id: randomUUID() };
    const raced = await Promise.all([1, 2].map(() => call(a.access_token, '/me/reminders/subscriptions', 'POST', concurrent)));
    expect(raced.map(response => response.status)).toEqual([200, 200]);
    const racedIds = await Promise.all(raced.map(async response => (await json<{ subscription_id: string }>(response)).subscription_id));
    expect(racedIds[0]).toBe(racedIds[1]);
    expect((await db.query<{ n: number }>('SELECT count(*)::int AS n FROM reminder_subscriptions WHERE user_id=$1 AND client_request_id=$2', [a.profile.id, concurrent.client_request_id])).rows[0].n).toBe(1);
  });

  it('binds only the owner’s valid future plan and keeps unbound permission out of scheduling', async () => {
    const body = { kind: 'before_start', template_id: template, result: 'accept', client_request_id: randomUUID() };
    const sub = await json<{ subscription_id: string; status: string }>(await call(a.access_token, '/me/reminders/subscriptions', 'POST', body));
    expect(sub.status).toBe('unbound');
    expect((await db.query<{ plan_id: string | null }>('SELECT plan_id FROM reminder_subscriptions WHERE id=$1', [sub.subscription_id])).rows[0].plan_id).toBeNull();
    const foreign = await json<{ id: string }>(await call(b.access_token, '/me/life-plans', 'POST', { day: day(1), title: '外账号计划', category: '生活', done: false, time: '12:00' }));
    expect((await call(a.access_token, `/me/reminders/subscriptions/${sub.subscription_id}/plan`, 'PUT', { plan_id: foreign.id })).status).toBe(404);
    const plan = await json<{ id: string }>(await call(a.access_token, '/me/life-plans', 'POST', { day: day(1), title: '本人计划', category: '生活', done: false, time: '12:00' }));
    const op = randomUUID();
    const bound = await json<{ plan_id: string; status: string; scheduled_at: string }>(await call(a.access_token, `/me/reminders/subscriptions/${sub.subscription_id}/plan`, 'PUT', { plan_id: plan.id }, op));
    expect(bound).toMatchObject({ plan_id: plan.id, status: 'scheduled' });
    expect(await json(await call(a.access_token, `/me/reminders/subscriptions/${sub.subscription_id}/plan`, 'PUT', { plan_id: plan.id }, op))).toEqual(bound);
    expect((await call(b.access_token, `/me/reminders/subscriptions/${sub.subscription_id}/plan`, 'PUT', { plan_id: plan.id })).status).toBe(404);
    expect((await json<{ plan_status: string }>(await call(a.access_token, `/me/reminders?plan_id=${plan.id}`))).plan_status).toBe('scheduled');
    const anotherPlan = await json<{ id: string }>(await call(a.access_token, '/me/life-plans', 'POST', { day: day(1), title: '另一个计划', category: '生活', done: false, time: '13:00' }));
    expect((await call(a.access_token, `/me/reminders/subscriptions/${sub.subscription_id}/plan`, 'PUT', { plan_id: anotherPlan.id })).status).toBe(409);
    const anotherSub = await json<{ subscription_id: string }>(await call(a.access_token, '/me/reminders/subscriptions', 'POST', { ...body, client_request_id: randomUUID() }));
    expect((await call(a.access_token, `/me/reminders/subscriptions/${anotherSub.subscription_id}/plan`, 'PUT', { plan_id: plan.id })).status).toBe(409);
  });

  it('binds a daily credit to its date-only plan and prevents cross-account or duplicate binding', async () => {
    await call(a.access_token, '/me/reminders/preferences', 'PATCH', { today: true });
    const plan = await json<{ id: string }>(await call(a.access_token, '/me/life-plans', 'POST', { day: day(2), title: '每日事项', category: '生活', done: false }));
    const other = await json<{ id: string }>(await call(a.access_token, '/me/life-plans', 'POST', { day: day(3), title: '另一事项', category: '生活', done: false }));
    const foreign = await json<{ id: string }>(await call(b.access_token, '/me/life-plans', 'POST', { day: day(2), title: '外账号事项', category: '生活', done: false }));
    const body = { kind: 'daily', template_id: template, result: 'accept', client_request_id: randomUUID() };
    const sub = await json<{ subscription_id: string }>(await call(a.access_token, '/me/reminders/subscriptions', 'POST', body));
    expect((await call(a.access_token, `/me/reminders/subscriptions/${sub.subscription_id}/plan`, 'PUT', { plan_id: foreign.id })).status).toBe(404);
    const bound = await call(a.access_token, `/me/reminders/subscriptions/${sub.subscription_id}/plan`, 'PUT', { plan_id: plan.id });
    expect(bound.status).toBe(200);
    const state = await json<{ plan_status: string; daily_available_credits: number; daily_allocations: { plan_id: string }[] }>(await call(a.access_token, `/me/reminders?plan_id=${plan.id}`));
    expect(state.plan_status).toBe('scheduled');
    expect(state.daily_available_credits).toBeGreaterThanOrEqual(1);
    expect(state.daily_allocations.some(item => item.plan_id === plan.id)).toBe(true);
    expect((await call(a.access_token, `/me/reminders/subscriptions/${sub.subscription_id}/plan`, 'PUT', { plan_id: other.id })).status).toBe(409);
    const second = await json<{ subscription_id: string }>(await call(a.access_token, '/me/reminders/subscriptions', 'POST', { ...body, client_request_id: randomUUID() }));
    expect((await call(a.access_token, `/me/reminders/subscriptions/${second.subscription_id}/plan`, 'PUT', { plan_id: plan.id })).status).toBe(409);
  });

  it('keeps a daily credit unbound after the reminder window has passed', async () => {
    const plan = await json<{ id: string }>(await call(a.access_token, '/me/life-plans', 'POST', { day: day(0), title: '今日晚建事项', category: '生活', done: false }));
    const sub = await json<{ subscription_id: string }>(await call(a.access_token, '/me/reminders/subscriptions', 'POST', { kind: 'daily', template_id: template, result: 'accept', client_request_id: randomUUID() }));
    await expect(app.get(ReminderService).bind(a.profile.id, sub.subscription_id, { plan_id: plan.id }, randomUUID(), new Date(`${day(0)}T09:00:00+08:00`))).rejects.toThrow('Daily reminder time has passed');
    expect((await db.query<{ plan_id: string | null }>('SELECT plan_id FROM reminder_subscriptions WHERE id=$1', [sub.subscription_id])).rows[0].plan_id).toBeNull();
  });

  it('returns today’s cloud plans and overdue followups without consuming a subscription', async () => {
    const plan = await json<{ id: string }>(await call(a.access_token, '/me/life-plans', 'POST', { day: day(0), title: '今日计划', category: '生活', done: false }));
    const before = (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM reminder_subscriptions WHERE user_id=$1 AND status='available'", [a.profile.id])).rows[0].n;
    const today = await json<{ day: string; today_count: number; entries: { id: string }[] }>(await call(a.access_token, '/me/reminders/today'));
    expect(today.day).toBe(day(0));
    expect(today.today_count).toBeGreaterThanOrEqual(1);
    expect(today.entries.some(entry => entry.id === plan.id)).toBe(true);
    expect((await db.query<{ n: number }>("SELECT count(*)::int AS n FROM reminder_subscriptions WHERE user_id=$1 AND status='available'", [a.profile.id])).rows[0].n).toBe(before);
  });

  it('hides reminders after account cancellation', async () => {
    const authorization = await json<{ subscription_id: string }>(await call(b.access_token, '/me/reminders/subscriptions', 'POST', { kind: 'daily', template_id: template, result: 'accept', client_request_id: randomUUID() }));
    const cancelled = await call(b.access_token, '/me/account', 'DELETE');
    expect(cancelled.status).toBe(200);
    expect((await call(b.access_token, '/me/reminders')).status).toBe(401);
    expect((await db.query<{ deleted_at: Date | null }>('SELECT deleted_at FROM users WHERE id=$1', [b.profile.id])).rows[0].deleted_at).not.toBeNull();
    expect((await db.query<{ status: string }>('SELECT status FROM reminder_subscriptions WHERE id=$1', [authorization.subscription_id])).rows[0].status).toBe('invalid');
  });

  it('reverses and reapplies per-plan daily binding migration inside an isolated transaction', async () => {
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      await client.query(readFileSync(join(__dirname, '..', 'migrations', '033_daily_reminder_plan_binding.down.sql'), 'utf8'));
      await client.query(readFileSync(join(__dirname, '..', 'migrations', '033_daily_reminder_plan_binding.up.sql'), 'utf8'));
      expect((await client.query<{ name: string | null }>("SELECT to_regclass('reminder_one_daily_plan_credit')::text AS name")).rows[0].name).toBe('reminder_one_daily_plan_credit');
    } finally { await client.query('ROLLBACK'); client.release(); }
  });

  it('can reverse and reapply the reminder migration in an isolated transaction', async () => {
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      await client.query(readFileSync(join(__dirname, '..', 'migrations', '031_reminder_delivery_jobs.down.sql'), 'utf8'));
      await client.query(readFileSync(join(__dirname, '..', 'migrations', '030_reminder_subscriptions.down.sql'), 'utf8'));
      expect((await client.query<{ name: string | null }>("SELECT to_regclass('reminder_subscriptions')::text AS name")).rows[0].name).toBeNull();
      await client.query(readFileSync(join(__dirname, '..', 'migrations', '030_reminder_subscriptions.up.sql'), 'utf8'));
      await client.query(readFileSync(join(__dirname, '..', 'migrations', '031_reminder_delivery_jobs.up.sql'), 'utf8'));
      expect((await client.query<{ name: string | null }>("SELECT to_regclass('reminder_subscriptions')::text AS name")).rows[0].name).toBe('reminder_subscriptions');
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});
