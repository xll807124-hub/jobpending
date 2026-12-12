import { createServer, Server } from 'node:http';
import { Pool } from 'pg';
import { Database } from '../src/database';
import { runReminderSendTick } from '../src/reminder-send-worker';
import { ReminderWechatTransport, reminderSendConfig, type ReminderSendConfig } from '../src/reminder-wechat-transport';
import { ReminderService } from '../src/reminders';
import { createDailyReminderCandidates } from '../src/reminder-daily-candidates';
import { claimReminderJob } from '../src/reminder-claims';
import { startReminderRequest } from '../src/reminder-attempts';

const suite = process.env.DATABASE_URL ? describe : describe.skip;
const at = (local: string): Date => new Date(`${local}+08:00`);

suite('SUB-03 WeChat send transport', () => {
  let pool: Pool;
  let db: Database;
  let server: Server;
  let endpoint: string;
  let a: string;
  let b: string;
  const config: ReminderSendConfig = { page: 'pages/followups/index', state: 'trial' };
  const requests: { url: string; body: Record<string, unknown> }[] = [];
  let reply: (res: import('node:http').ServerResponse) => void = res => res.end(JSON.stringify({ errcode: 0 }));

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    process.env.WECHAT_REMINDER_TEMPLATE_ID = 'mock-template';
    pool = new Pool({ connectionString: process.env.DATABASE_URL });
    db = new Database();
    a = (await pool.query<{ id: string }>("INSERT INTO users(test_identity,wechat_openid,display_name) VALUES('test_a','mock-openid-a','A') RETURNING id")).rows[0].id;
    b = (await pool.query<{ id: string }>("INSERT INTO users(test_identity,wechat_openid,display_name) VALUES('test_b','mock-openid-b','B') RETURNING id")).rows[0].id;
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', chunk => chunks.push(Buffer.from(chunk)));
      req.on('end', () => {
        requests.push({ url: req.url ?? '', body: JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown> });
        res.setHeader('content-type', 'application/json');
        reply(res);
      });
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    endpoint = `http://127.0.0.1:${(server.address() as { port: number }).port}/subscribe`;
  });
  afterAll(async () => { await new Promise<void>(resolve => server?.close(() => resolve())); await db?.onModuleDestroy(); await pool?.end(); });

  async function daily(userId: string, day: string): Promise<string> {
    const sub = (await pool.query<{ id: string }>("INSERT INTO reminder_subscriptions(user_id,client_request_id,kind,template_id,status,accepted_at) VALUES($1,gen_random_uuid(),'daily','mock-template','available','2026-12-09') RETURNING id", [userId])).rows[0].id;
    await pool.query("INSERT INTO life_plans(user_id,day,title,category) VALUES($1,$2,'Sensitive title','生活')", [userId, day]);
    return sub;
  }
  async function plan(userId: string, day: string, time: string): Promise<string> {
    const id = (await pool.query<{ id: string }>("INSERT INTO life_plans(user_id,day,time,title,category) VALUES($1,$2,$3,'Private plan','生活') RETURNING id", [userId, day, time])).rows[0].id;
    await pool.query("INSERT INTO reminder_subscriptions(user_id,client_request_id,kind,template_id,status,plan_id) VALUES($1,gen_random_uuid(),'before_start','mock-template','reserved',$2)", [userId, id]);
    return id;
  }
  const transport = () => new ReminderWechatTransport(async () => 'mock-access-token', endpoint);

  it('accepts only the product-confirmed notification landing route', () => {
    const beforePage = process.env.WECHAT_REMINDER_PAGE;
    const beforeState = process.env.WECHAT_REMINDER_STATE;
    try {
      process.env.WECHAT_REMINDER_PAGE = 'pages/followups/index';
      process.env.WECHAT_REMINDER_STATE = 'trial';
      expect(reminderSendConfig()).toEqual(config);
      process.env.WECHAT_REMINDER_PAGE = 'pages/other/index';
      expect(() => reminderSendConfig()).toThrow('Reminder page is not configured');
    } finally {
      if (beforePage === undefined) delete process.env.WECHAT_REMINDER_PAGE; else process.env.WECHAT_REMINDER_PAGE = beforePage;
      if (beforeState === undefined) delete process.env.WECHAT_REMINDER_STATE; else process.env.WECHAT_REMINDER_STATE = beforeState;
    }
  });

  it('sends one plan-targeted message and consumes one registration on confirmed success', async () => {
    const sub = await daily(a, '2026-12-10');
    reply = res => res.end(JSON.stringify({ errcode: 0, errmsg: 'ok' }));
    const before = requests.length;
    const outcomes = await Promise.all([runReminderSendTick(db, transport(), config, at('2026-12-10T08:00:00')), runReminderSendTick(db, transport(), config, at('2026-12-10T08:00:00'))]);
    expect(outcomes.sort()).toEqual(['no_job', 'sent']);
    expect(requests.length - before).toBe(1);
    expect(requests[before].url).toContain('/subscribe?access_token=mock-access-token');
    expect(requests[before].body).toMatchObject({ touser: 'mock-openid-a', template_id: 'mock-template', miniprogram_state: 'trial', data: { thing5: { value: '今日事项提醒' }, date4: { value: '2026-12-10 08:00' }, thing2: { value: '请查看这项计划' } } });
    expect(requests[before].body.page).toMatch(/^pages\/followups\/index\?plan_id=/);
    expect(JSON.stringify(requests[before].body)).not.toContain('Sensitive title');
    expect((await pool.query<{ status: string }>('SELECT status FROM reminder_subscriptions WHERE id=$1', [sub])).rows[0].status).toBe('consumed');
    expect((await new ReminderService(db).get(a, undefined, at('2026-12-10T08:01:00'))).daily_status).toBe('sent');
  });

  it('sends at 08:00 for an unfinished plan that started earlier that morning', async () => {
    const plan = (await pool.query<{ id: string }>("INSERT INTO life_plans(user_id,day,time,title,category) VALUES($1,'2026-12-19','07:30','Early unfinished','生活') RETURNING id", [a])).rows[0].id;
    const sub = (await pool.query<{ id: string }>("INSERT INTO reminder_subscriptions(user_id,client_request_id,kind,template_id,status,plan_id,accepted_at) VALUES($1,gen_random_uuid(),'daily','mock-template','available',$2,'2026-12-18') RETURNING id", [a, plan])).rows[0].id;
    reply = res => res.end(JSON.stringify({ errcode: 0 }));
    const before = requests.length;
    expect(await runReminderSendTick(db, transport(), config, at('2026-12-19T08:05:00'))).toBe('sent');
    expect(requests.length - before).toBe(1);
    expect((await pool.query<{ status: string }>('SELECT status FROM reminder_subscriptions WHERE id=$1', [sub])).rows[0].status).toBe('consumed');
    expect(await runReminderSendTick(db, transport(), config, at('2026-12-19T09:00:00'))).toBe('no_job');
  });

  it('classifies explicit refusal separately from configuration failure and unknown response', async () => {
    const refused = await daily(b, '2026-12-11');
    reply = res => res.end(JSON.stringify({ errcode: 43101, errmsg: 'refused' }));
    expect(await runReminderSendTick(db, transport(), config, at('2026-12-11T08:00:00'))).toBe('invalid');
    expect((await pool.query<{ status: string }>('SELECT status FROM reminder_subscriptions WHERE id=$1', [refused])).rows[0].status).toBe('invalid');

    const configSub = await daily(a, '2026-12-12');
    reply = res => res.end(JSON.stringify({ errcode: 47003, errmsg: 'bad template value' }));
    await expect(runReminderSendTick(db, transport(), config, at('2026-12-12T08:00:00'))).rejects.toThrow('Reminder configuration rejected by platform');
    expect((await pool.query<{ status: string }>('SELECT status FROM reminder_subscriptions WHERE id=$1', [configSub])).rows[0].status).toBe('available');
    expect((await pool.query<{ status: string }>("SELECT status FROM reminder_delivery_jobs WHERE subscription_id=$1", [configSub])).rows[0].status).toBe('retry_wait');

    const unknown = await daily(b, '2026-12-13');
    reply = res => res.end('{invalid');
    expect(await runReminderSendTick(db, transport(), config, at('2026-12-13T08:00:00'))).toBe('delivery_unknown');
    expect((await pool.query<{ status: string }>('SELECT status FROM reminder_subscriptions WHERE id=$1', [unknown])).rows[0].status).toBe('delivery_unknown');
    expect((await new ReminderService(db).get(b, undefined, at('2026-12-13T08:01:00'))).daily_status).toBe('delivery_unknown');
    const before = requests.length;
    expect(await runReminderSendTick(db, transport(), config, at('2026-12-13T08:03:00'))).toBe('no_job');
    expect(requests.length).toBe(before);
  });

  it('does not persist a sending attempt when token acquisition fails before HTTP', async () => {
    await daily(a, '2026-12-14');
    const before = requests.length;
    const unavailable = new ReminderWechatTransport(async () => { throw new Error('token unavailable'); }, endpoint);
    expect(await runReminderSendTick(db, unavailable, config, at('2026-12-14T08:00:00'))).toBe('token_unavailable');
    expect(requests.length).toBe(before);
    expect((await pool.query<{ status: string; request_started_at: Date | null }>("SELECT status,request_started_at FROM reminder_delivery_jobs WHERE user_id=$1 AND business_day='2026-12-14'", [a])).rows[0]).toMatchObject({ status: 'claimed', request_started_at: null });
    reply = res => res.end(JSON.stringify({ errcode: 0 }));
    expect(await runReminderSendTick(db, transport(), config, at('2026-12-14T08:02:01'))).toBe('sent');
    expect(requests.length).toBe(before + 1);
  });

  it('quarantines an HTTP timeout without another send on a later tick', async () => {
    const sub = await daily(b, '2026-12-15');
    reply = res => { setTimeout(() => res.end(JSON.stringify({ errcode: 0 })), 2500); };
    const before = requests.length;
    expect(await runReminderSendTick(db, transport(), config, at('2026-12-15T08:00:00'))).toBe('delivery_unknown');
    expect(requests.length).toBe(before + 1);
    expect((await pool.query<{ status: string }>('SELECT status FROM reminder_subscriptions WHERE id=$1', [sub])).rows[0].status).toBe('delivery_unknown');
    expect(await runReminderSendTick(db, transport(), config, at('2026-12-15T08:03:00'))).toBe('no_job');
    expect(requests.length).toBe(before + 1);
  });

  it('uses the confirmed plan landing path without exposing the plan title', async () => {
    const id = await plan(a, '2026-12-16', '14:00');
    reply = res => res.end(JSON.stringify({ errcode: 0 }));
    const before = requests.length;
    expect(await runReminderSendTick(db, transport(), config, at('2026-12-16T13:00:00'))).toBe('sent');
    expect(requests[before].body.page).toBe(`pages/followups/index?plan_id=${id}`);
    expect(JSON.stringify(requests[before].body)).not.toContain('Private plan');
  });

  it('isolates a simulated rate-limit response and never logs token, openid or remote errmsg', async () => {
    const sub = await daily(b, '2026-12-17');
    reply = res => res.end(JSON.stringify({ errcode: 45009, errmsg: 'mock-access-token mock-openid-b secret-remote-text' }));
    const stdout = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const stderr = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
    let output = '';
    try {
      expect(await runReminderSendTick(db, transport(), config, at('2026-12-17T08:00:00'))).toBe('delivery_unknown');
      output = [...stdout.mock.calls, ...stderr.mock.calls].map(call => String(call[0])).join('');
    } finally { stdout.mockRestore(); stderr.mockRestore(); }
    expect(output).not.toMatch(/mock-access-token|mock-openid-b|secret-remote-text/);
    expect((await pool.query<{ status: string }>('SELECT status FROM reminder_subscriptions WHERE id=$1', [sub])).rows[0].status).toBe('delivery_unknown');
    const before = requests.length;
    expect(await runReminderSendTick(db, transport(), config, at('2026-12-17T08:03:00'))).toBe('no_job');
    expect(requests.length).toBe(before);
  });

  it('quarantines a persisted attempt after a simulated process crash without issuing another HTTP request', async () => {
    await daily(a, '2026-12-18');
    await createDailyReminderCandidates(db, at('2026-12-18T08:00:00'));
    const claim = await claimReminderJob(db, at('2026-12-18T08:00:01'));
    const attempt = await startReminderRequest(db, claim!.id, claim!.claimToken, at('2026-12-18T08:00:02'));
    expect(attempt).not.toBeNull();
    const before = requests.length;
    // A new Database/transport instance has no worker memory from the committed attempt.
    const restartedDb = new Database();
    try {
      expect(await runReminderSendTick(restartedDb, transport(), config, at('2026-12-18T08:03:00'))).toBe('no_job');
    } finally { await restartedDb.onModuleDestroy(); }
    expect(requests.length).toBe(before);
    expect((await pool.query<{ status: string; attempt_id: string; attempts: number }>('SELECT status,attempt_id,attempts FROM reminder_delivery_jobs WHERE id=$1', [attempt!.jobId])).rows[0]).toMatchObject({ status: 'delivery_unknown', attempt_id: attempt!.attemptId, attempts: 1 });
  });
});
