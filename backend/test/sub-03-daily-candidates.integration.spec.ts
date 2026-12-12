import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Pool } from 'pg';
import { Database } from '../src/database';
import { createDailyReminderCandidates } from '../src/reminder-daily-candidates';

const suite = process.env.DATABASE_URL ? describe : describe.skip;
const at = (local: string): Date => new Date(`${local}+08:00`);

suite('SUB-03 daily candidate generation', () => {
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

  async function subscribe(userId: string): Promise<void> {
    await pool.query("INSERT INTO reminder_subscriptions(user_id,client_request_id,kind,template_id,status,accepted_at) VALUES($1,gen_random_uuid(),'daily','test-template','available','2026-12-09')", [userId]);
  }
  async function plan(userId: string, day: string): Promise<void> {
    await pool.query("INSERT INTO life_plans(user_id,day,title,category) VALUES($1,$2,'Plan','生活')", [userId, day]);
  }
  async function count(userId: string): Promise<number> {
    return (await pool.query<{ n: number }>("SELECT count(*)::int AS n FROM reminder_delivery_jobs WHERE user_id=$1 AND kind='daily'", [userId])).rows[0].n;
  }

  it('enforces the Shanghai 08:00 inclusive and 09:00 exclusive window and persists one candidate under concurrent scans', async () => {
    await subscribe(a);
    await plan(a, '2026-12-10');
    expect(await createDailyReminderCandidates(db, at('2026-12-10T07:59:59'))).toBe(0);
    expect(await createDailyReminderCandidates(db, at('2026-12-10T09:00:00'))).toBe(0);
    const results = await Promise.all(Array.from({ length: 6 }, () => createDailyReminderCandidates(db, at('2026-12-10T08:00:00'))));
    expect(results.reduce((sum, n) => sum + n, 0)).toBe(1);
    expect(await count(a)).toBe(1);
    expect(await createDailyReminderCandidates(db, at('2026-12-10T08:59:59'))).toBe(0);
    expect((await pool.query<{ day: string }>("SELECT business_day::text AS day FROM reminder_delivery_jobs WHERE user_id=$1", [a])).rows[0].day).toBe('2026-12-10');
  });

  it('does not schedule another user without permission, and excludes empty, disabled and deleted items', async () => {
    await plan(b, '2026-12-10');
    expect(await createDailyReminderCandidates(db, at('2026-12-10T08:30:00'))).toBe(0);
    await subscribe(b);
    await pool.query('INSERT INTO reminder_preferences(user_id,today) VALUES($1,false) ON CONFLICT(user_id) DO UPDATE SET today=false', [b]);
    expect(await createDailyReminderCandidates(db, at('2026-12-10T08:30:00'))).toBe(0);
    await pool.query('UPDATE reminder_preferences SET today=true WHERE user_id=$1', [b]);
    await pool.query('UPDATE life_plans SET done=true WHERE user_id=$1', [b]);
    expect(await createDailyReminderCandidates(db, at('2026-12-10T08:30:00'))).toBe(0);
    await pool.query('UPDATE life_plans SET done=false,deleted_at=now() WHERE user_id=$1', [b]);
    expect(await createDailyReminderCandidates(db, at('2026-12-10T08:30:00'))).toBe(0);
    await pool.query('UPDATE life_plans SET deleted_at=NULL WHERE user_id=$1', [b]);
    expect(await createDailyReminderCandidates(db, at('2026-12-10T08:30:00'))).toBe(1);
    expect(await count(b)).toBe(1);
  });

  it('does not use a plan credit for due followups and stops after account cancellation', async () => {
    await pool.query('UPDATE reminder_preferences SET today=false,followups=true WHERE user_id=$1', [b]);
    const card = (await pool.query<{ id: string }>("INSERT INTO cards(user_id,title,source,discovered_on) VALUES($1,'Job','site','2026-12-10') RETURNING id", [b])).rows[0].id;
    await pool.query("INSERT INTO actions(user_id,card_id,content,due_on,status) VALUES($1,$2,'Follow up','2026-12-11','pending')", [b, card]);
    expect(await createDailyReminderCandidates(db, at('2026-12-11T08:00:00'))).toBe(0);
    expect(await createDailyReminderCandidates(db, at('2026-12-11T08:30:00'))).toBe(0);
    await pool.query("UPDATE cards SET status='closed' WHERE id=$1", [card]);
    expect(await createDailyReminderCandidates(db, at('2026-12-12T08:00:00'))).toBe(0);
    await pool.query("UPDATE cards SET status='applied' WHERE id=$1", [card]);
    await pool.query('UPDATE users SET deleted_at=now() WHERE id=$1', [b]);
    expect(await createDailyReminderCandidates(db, at('2026-12-12T08:00:00'))).toBe(0);
  });

  it('assigns surplus credits by date and creates one message candidate per plan', async () => {
    const first = (await pool.query<{ id: string }>("INSERT INTO life_plans(user_id,day,title,category) VALUES($1,'2026-12-20','First','生活') RETURNING id", [a])).rows[0].id;
    const second = (await pool.query<{ id: string }>("INSERT INTO life_plans(user_id,day,title,category) VALUES($1,'2026-12-21','Second','生活') RETURNING id", [a])).rows[0].id;
    await subscribe(a);
    await subscribe(a);
    await createDailyReminderCandidates(db, at('2026-12-19T12:00:00'));
    const assigned = await pool.query<{ plan_id: string }>("SELECT plan_id FROM reminder_subscriptions WHERE user_id=$1 AND kind='daily' AND status='available' AND plan_id IN ($2,$3) ORDER BY plan_id", [a, first, second]);
    expect(assigned.rows.map(row => row.plan_id).sort()).toEqual([first, second].sort());
    expect(await createDailyReminderCandidates(db, at('2026-12-20T08:00:00'))).toBe(1);
    expect(await createDailyReminderCandidates(db, at('2026-12-21T08:00:00'))).toBe(1);
  });

  it('creates two distinct jobs for two subscribed plans on the same date', async () => {
    const third = (await pool.query<{ id: string }>("INSERT INTO life_plans(user_id,day,title,category) VALUES($1,'2026-12-22','Third','生活') RETURNING id", [a])).rows[0].id;
    const fourth = (await pool.query<{ id: string }>("INSERT INTO life_plans(user_id,day,title,category) VALUES($1,'2026-12-22','Fourth','生活') RETURNING id", [a])).rows[0].id;
    await subscribe(a);
    await subscribe(a);
    expect(await createDailyReminderCandidates(db, at('2026-12-22T08:00:00'))).toBe(2);
    const jobs = await pool.query<{ plan_id: string }>("SELECT plan_id FROM reminder_delivery_jobs WHERE user_id=$1 AND business_day='2026-12-22' ORDER BY plan_id", [a]);
    expect(jobs.rows.map(row => row.plan_id)).toEqual([third, fourth].sort());
    const credit = (await pool.query<{ id: string }>("SELECT id FROM reminder_subscriptions WHERE user_id=$1 AND kind='daily' AND plan_id=$2 AND status='available'", [a, third])).rows[0].id;
    await pool.query('UPDATE life_plans SET done=true WHERE id=$1', [third]);
    const next = (await pool.query<{ id: string }>("INSERT INTO life_plans(user_id,day,title,category) VALUES($1,'2026-12-23','Next','生活') RETURNING id", [a])).rows[0].id;
    await createDailyReminderCandidates(db, at('2026-12-22T08:30:00'));
    expect((await pool.query<{ plan_id: string }>('SELECT plan_id FROM reminder_subscriptions WHERE id=$1', [credit])).rows[0].plan_id).toBe(next);
  });

  it('keeps a candidate pending without consuming authorization and supports migration down/up in isolation', async () => {
    const status = await pool.query<{ status: string }>("SELECT status FROM reminder_subscriptions WHERE user_id=$1 AND kind='daily'", [a]);
    expect(status.rows[0].status).toBe('available');
    expect((await pool.query<{ status: string }>("SELECT status FROM reminder_delivery_jobs WHERE user_id=$1", [a])).rows[0].status).toBe('pending');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(readFileSync(join(__dirname, '..', 'migrations', '031_reminder_delivery_jobs.down.sql'), 'utf8'));
      expect((await client.query<{ name: string | null }>("SELECT to_regclass('reminder_delivery_jobs')::text AS name")).rows[0].name).toBeNull();
      await client.query(readFileSync(join(__dirname, '..', 'migrations', '031_reminder_delivery_jobs.up.sql'), 'utf8'));
      expect((await client.query<{ name: string | null }>("SELECT to_regclass('reminder_delivery_jobs')::text AS name")).rows[0].name).toBe('reminder_delivery_jobs');
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
    expect(await count(a)).toBe(5);
  });

  it('uses an extra daily credit for an unbound later plan but skips plans with start reminders', async () => {
    const dailyPlan = (await pool.query<{ id: string }>("INSERT INTO life_plans(user_id,day,time,title,category) VALUES($1,'2026-12-24','14:00','Later','生活') RETURNING id", [a])).rows[0].id;
    const startPlan = (await pool.query<{ id: string }>("INSERT INTO life_plans(user_id,day,time,title,category) VALUES($1,'2026-12-24','15:00','Has start reminder','生活') RETURNING id", [a])).rows[0].id;
    await pool.query("INSERT INTO reminder_subscriptions(user_id,client_request_id,kind,template_id,status,plan_id) VALUES($1,gen_random_uuid(),'before_start','test-template','reserved',$2)", [a, startPlan]);
    await subscribe(a);
    await createDailyReminderCandidates(db, at('2026-12-23T12:00:00'));
    expect((await pool.query<{ plan_id: string }>("SELECT plan_id FROM reminder_subscriptions WHERE user_id=$1 AND kind='daily' AND status='available' AND plan_id=$2", [a, dailyPlan])).rowCount).toBe(1);
    expect((await pool.query("SELECT 1 FROM reminder_subscriptions WHERE user_id=$1 AND kind='daily' AND plan_id=$2", [a, startPlan])).rowCount).toBe(0);
    expect(await createDailyReminderCandidates(db, at('2026-12-24T08:00:00'))).toBe(1);
  });
});
