import { Pool } from 'pg';
import { Database } from '../src/database';
import { claimReminderJob, recoverUnsentReminderClaims } from '../src/reminder-claims';
import { createDailyReminderCandidates } from '../src/reminder-daily-candidates';
import { createPlanReminderCandidates } from '../src/reminder-plan-candidates';

const suite = process.env.DATABASE_URL ? describe : describe.skip;
const at = (local: string): Date => new Date(`${local}+08:00`);

suite('SUB-03 reminder pre-send claim', () => {
  let pool: Pool;
  let db: Database;
  let a: string;
  let b: string;
  beforeAll(async () => {
    pool = new Pool({ connectionString: process.env.DATABASE_URL });
    db = new Database();
    a = (await pool.query<{ id: string }>("INSERT INTO users(test_identity,display_name) VALUES('test_a','A') RETURNING id")).rows[0].id;
    b = (await pool.query<{ id: string }>("INSERT INTO users(test_identity,display_name) VALUES('test_b','B') RETURNING id")).rows[0].id;
  });
  afterAll(async () => { await db?.onModuleDestroy(); await pool?.end(); });

  it('rechecks daily facts and leaves unused permission intact when all items disappear', async () => {
    await pool.query("INSERT INTO reminder_subscriptions(user_id,client_request_id,kind,template_id,status,accepted_at) VALUES($1,gen_random_uuid(),'daily','test','available','2026-12-09')", [a]);
    const plan = (await pool.query<{ id: string }>("INSERT INTO life_plans(user_id,day,title,category) VALUES($1,'2026-12-10','A','生活') RETURNING id", [a])).rows[0].id;
    expect(await createDailyReminderCandidates(db, at('2026-12-10T08:00:00'))).toBe(1);
    await pool.query('UPDATE life_plans SET done=true WHERE id=$1', [plan]);
    expect(await claimReminderJob(db, at('2026-12-10T08:01:00'))).toBeNull();
    expect((await pool.query<{ status: string }>("SELECT status FROM reminder_delivery_jobs WHERE user_id=$1", [a])).rows[0].status).toBe('skipped');
    expect((await pool.query<{ status: string }>("SELECT status FROM reminder_subscriptions WHERE user_id=$1", [a])).rows[0].status).toBe('available');
  });

  it('claims one plan across workers, then safely recovers a lease without a started request', async () => {
    const plan = (await pool.query<{ id: string }>("INSERT INTO life_plans(user_id,day,time,title,category) VALUES($1,'2026-12-11','00:30','Late','生活') RETURNING id", [a])).rows[0].id;
    const sub = (await pool.query<{ id: string }>("INSERT INTO reminder_subscriptions(user_id,client_request_id,kind,template_id,status,plan_id) VALUES($1,gen_random_uuid(),'before_start','test','reserved',$2) RETURNING id", [a, plan])).rows[0].id;
    expect(await createPlanReminderCandidates(db, at('2026-12-10T23:30:00'))).toBe(1);
    const results = await Promise.all(Array.from({ length: 4 }, () => claimReminderJob(db, at('2026-12-10T23:30:01'))));
    const claims = results.filter(value => value !== null);
    expect(claims).toHaveLength(1);
    expect(claims[0]).toMatchObject({ userId: a, kind: 'before_start', subscriptionId: sub, todayCount: 0, followupCount: 0 });
    expect(await recoverUnsentReminderClaims(db, at('2026-12-10T23:31:59'))).toBe(0);
    expect(await recoverUnsentReminderClaims(db, at('2026-12-10T23:32:01'))).toBe(1);
    const recovered = await claimReminderJob(db, at('2026-12-10T23:32:02'));
    expect(recovered?.id).toBe(claims[0].id);
    expect(recovered?.claimToken).not.toBe(claims[0].claimToken);
    await pool.query("UPDATE reminder_delivery_jobs SET status='sending',request_started_at=$2 WHERE id=$1", [recovered?.id, at('2026-12-10T23:32:03')]);
    expect(await recoverUnsentReminderClaims(db, at('2026-12-11T00:00:00'))).toBe(0);
    expect((await pool.query<{ status: string }>("SELECT status FROM reminder_delivery_jobs WHERE id=$1", [recovered?.id])).rows[0].status).toBe('sending');
  });

  it('claims one daily plan without consuming the registration at claim time', async () => {
    await pool.query("INSERT INTO life_plans(user_id,day,title,category) VALUES($1,'2026-12-12','Today','生活')", [a]);
    expect(await createDailyReminderCandidates(db, at('2026-12-12T08:00:00'))).toBe(1);
    const claim = await claimReminderJob(db, at('2026-12-12T08:01:00'));
    expect(claim).toMatchObject({ userId: a, kind: 'daily', todayCount: 1, followupCount: 0 });
    expect((await pool.query<{ status: string }>("SELECT status FROM reminder_subscriptions WHERE id=$1", [claim?.subscriptionId])).rows[0].status).toBe('available');
    expect(await claimReminderJob(db, at('2026-12-12T08:01:00'))).toBeNull();
  });

  it('never claims a plan after cancellation and keeps accounts separate', async () => {
    const plan = (await pool.query<{ id: string }>("INSERT INTO life_plans(user_id,day,time,title,category) VALUES($1,'2026-12-12','14:00','Other','生活') RETURNING id", [b])).rows[0].id;
    await pool.query("INSERT INTO reminder_subscriptions(user_id,client_request_id,kind,template_id,status,plan_id) VALUES($1,gen_random_uuid(),'before_start','test','reserved',$2)", [b, plan]);
    expect(await createPlanReminderCandidates(db, at('2026-12-12T13:00:00'))).toBe(1);
    await pool.query('UPDATE users SET deleted_at=now() WHERE id=$1', [b]);
    expect(await claimReminderJob(db, at('2026-12-12T13:01:00'))).toBeNull();
    expect((await pool.query<{ status: string }>("SELECT status FROM reminder_delivery_jobs WHERE user_id=$1", [b])).rows[0].status).toBe('invalid');
  });
});
