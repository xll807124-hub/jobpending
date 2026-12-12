import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Pool } from 'pg';
import { Database } from '../src/database';
import { claimReminderJob } from '../src/reminder-claims';
import { createDailyReminderCandidates } from '../src/reminder-daily-candidates';
import { createPlanReminderCandidates } from '../src/reminder-plan-candidates';
import { quarantineExpiredReminderAttempts, settleReminderAttempt, startReminderRequest } from '../src/reminder-attempts';

const suite = process.env.DATABASE_URL ? describe : describe.skip;
const at = (local: string): Date => new Date(`${local}+08:00`);

suite('SUB-03 persisted send attempts', () => {
  let pool: Pool;
  let db: Database;
  let a: string;
  let b: string;
  beforeAll(async () => {
    process.env.WECHAT_REMINDER_TEMPLATE_ID = 'mock-template';
    pool = new Pool({ connectionString: process.env.DATABASE_URL });
    db = new Database();
    a = (await pool.query<{ id: string }>("INSERT INTO users(test_identity,wechat_openid,display_name) VALUES('test_a','mock-openid-a','A') RETURNING id")).rows[0].id;
    b = (await pool.query<{ id: string }>("INSERT INTO users(test_identity,wechat_openid,display_name) VALUES('test_b','mock-openid-b','B') RETURNING id")).rows[0].id;
  });
  afterAll(async () => { await db?.onModuleDestroy(); await pool?.end(); });
  async function daily(userId: string, day: string): Promise<void> {
    await pool.query("INSERT INTO reminder_subscriptions(user_id,client_request_id,kind,template_id,status,accepted_at) VALUES($1,gen_random_uuid(),'daily','mock-template','available','2026-12-09')", [userId]);
    await pool.query("INSERT INTO life_plans(user_id,day,title,category) VALUES($1,$2,'Plan','生活')", [userId, day]);
    await createDailyReminderCandidates(db, at(`${day}T08:00:00`));
  }
  async function plan(userId: string, day: string, time: string): Promise<string> {
    const id = (await pool.query<{ id: string }>("INSERT INTO life_plans(user_id,day,time,title,category) VALUES($1,$2,$3,'Plan','生活') RETURNING id", [userId, day, time])).rows[0].id;
    await pool.query("INSERT INTO reminder_subscriptions(user_id,client_request_id,kind,template_id,status,plan_id) VALUES($1,gen_random_uuid(),'before_start','mock-template','reserved',$2)", [userId, id]);
    return id;
  }

  it('commits sending before a result, accepts once, consumes one permission and ignores a contrary replay', async () => {
    await daily(a, '2026-12-10');
    const claim = await claimReminderJob(db, at('2026-12-10T08:01:00'));
    expect(claim).not.toBeNull();
    const started = await startReminderRequest(db, claim!.id, claim!.claimToken, at('2026-12-10T08:01:01'));
    expect(started).toMatchObject({ openid: 'mock-openid-a', templateId: 'mock-template', todayCount: 1, followupCount: 0 });
    expect((await pool.query<{ status: string; attempt_id: string; request_started_at: Date }>('SELECT status,attempt_id,request_started_at FROM reminder_delivery_jobs WHERE id=$1', [claim!.id])).rows[0]).toMatchObject({ status: 'sending', attempt_id: started!.attemptId });
    expect(await startReminderRequest(db, claim!.id, claim!.claimToken, at('2026-12-10T08:01:02'))).toBeNull();
    expect(await settleReminderAttempt(db, claim!.id, started!.attemptId, claim!.claimToken, { kind: 'accepted' }, at('2026-12-10T08:01:03'))).toBe('sent');
    expect(await settleReminderAttempt(db, claim!.id, started!.attemptId, claim!.claimToken, { kind: 'rejected', errcode: 43101 }, at('2026-12-10T08:01:04'))).toBe('sent');
    expect(await settleReminderAttempt(db, claim!.id, '00000000-0000-4000-8000-000000000001', claim!.claimToken, { kind: 'unknown' })).toBeNull();
    expect((await pool.query<{ status: string; consumed_at: Date }>('SELECT status,consumed_at FROM reminder_subscriptions WHERE id=$1', [claim!.subscriptionId])).rows[0]).toMatchObject({ status: 'consumed' });
  });

  it('quarantines a timed-out request and permits only the same attempt to reconcile', async () => {
    await daily(b, '2026-12-11');
    const claim = await claimReminderJob(db, at('2026-12-11T08:01:00'));
    const started = await startReminderRequest(db, claim!.id, claim!.claimToken, at('2026-12-11T08:01:01'));
    expect(await quarantineExpiredReminderAttempts(db, at('2026-12-11T08:03:00'))).toBe(0);
    expect(await quarantineExpiredReminderAttempts(db, at('2026-12-11T08:03:01'))).toBe(1);
    expect((await pool.query<{ status: string }>('SELECT status FROM reminder_subscriptions WHERE id=$1', [claim!.subscriptionId])).rows[0].status).toBe('delivery_unknown');
    expect(await claimReminderJob(db, at('2026-12-11T08:03:02'))).toBeNull();
    expect(await settleReminderAttempt(db, claim!.id, started!.attemptId, claim!.claimToken, { kind: 'accepted' }, at('2026-12-11T08:03:03'))).toBe('sent');
    expect((await pool.query<{ status: string }>('SELECT status FROM reminder_subscriptions WHERE id=$1', [claim!.subscriptionId])).rows[0].status).toBe('consumed');
  });

  it('rejects stale plans before sending and preserves their permission', async () => {
    const id = await plan(a, '2026-12-12', '14:00');
    expect(await createPlanReminderCandidates(db, at('2026-12-12T13:00:00'))).toBe(1);
    const claim = await claimReminderJob(db, at('2026-12-12T13:00:01'));
    await pool.query("UPDATE life_plans SET time='15:00' WHERE id=$1", [id]);
    expect(await startReminderRequest(db, claim!.id, claim!.claimToken, at('2026-12-12T13:00:02'))).toBeNull();
    expect((await pool.query<{ status: string }>('SELECT status FROM reminder_delivery_jobs WHERE id=$1', [claim!.id])).rows[0].status).toBe('invalid');
    expect((await pool.query<{ status: string }>('SELECT status FROM reminder_subscriptions WHERE id=$1', [claim!.subscriptionId])).rows[0].status).toBe('reserved');
  });

  it('records a definite refusal without retry and can reverse migration 032 in a transaction', async () => {
    const id = await plan(b, '2026-12-13', '14:00');
    await createPlanReminderCandidates(db, at('2026-12-13T13:00:00'));
    const claim = await claimReminderJob(db, at('2026-12-13T13:00:01'));
    const started = await startReminderRequest(db, claim!.id, claim!.claimToken, at('2026-12-13T13:00:02'));
    expect(started?.kind).toBe('before_start');
    expect(await settleReminderAttempt(db, claim!.id, started!.attemptId, claim!.claimToken, { kind: 'rejected', errcode: 43101 }, at('2026-12-13T13:00:03'))).toBe('invalid');
    expect((await pool.query<{ status: string }>('SELECT status FROM reminder_subscriptions WHERE plan_id=$1', [id])).rows[0].status).toBe('invalid');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(readFileSync(join(__dirname, '..', 'migrations', '032_reminder_attempts.down.sql'), 'utf8'));
      expect((await client.query<{ exists: boolean }>("SELECT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_name='reminder_delivery_jobs' AND column_name='attempt_id') AS exists")).rows[0].exists).toBe(false);
      await client.query(readFileSync(join(__dirname, '..', 'migrations', '032_reminder_attempts.up.sql'), 'utf8'));
    } finally { await client.query('ROLLBACK'); client.release(); }
  });

  it('rejects a registration tied to an obsolete template before any request starts', async () => {
    await daily(a, '2026-12-14');
    const claim = await claimReminderJob(db, at('2026-12-14T08:01:00'));
    await pool.query("UPDATE reminder_subscriptions SET template_id='old-template' WHERE id=$1", [claim!.subscriptionId]);
    expect(await startReminderRequest(db, claim!.id, claim!.claimToken, at('2026-12-14T08:01:01'))).toBeNull();
    expect((await pool.query<{ status: string }>('SELECT status FROM reminder_delivery_jobs WHERE id=$1', [claim!.id])).rows[0].status).toBe('invalid');
    expect((await pool.query<{ status: string }>('SELECT status FROM reminder_subscriptions WHERE id=$1', [claim!.subscriptionId])).rows[0].status).toBe('invalid');
  });
});
