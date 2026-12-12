import { Pool } from 'pg';
import { Database } from '../src/database';
import { createPlanReminderCandidates } from '../src/reminder-plan-candidates';

const suite = process.env.DATABASE_URL ? describe : describe.skip;
const at = (local: string): Date => new Date(`${local}+08:00`);

suite('SUB-03 plan candidate generation', () => {
  let pool: Pool;
  let db: Database;
  let a: string;
  let b: string;
  let planId: string;

  beforeAll(async () => {
    pool = new Pool({ connectionString: process.env.DATABASE_URL });
    db = new Database();
    a = (await pool.query<{ id: string }>("INSERT INTO users(test_identity,display_name) VALUES('test_a','A') RETURNING id")).rows[0].id;
    b = (await pool.query<{ id: string }>("INSERT INTO users(test_identity,display_name) VALUES('test_b','B') RETURNING id")).rows[0].id;
    planId = (await pool.query<{ id: string }>("INSERT INTO life_plans(user_id,day,time,title,category) VALUES($1,'2026-12-11','00:30','Late plan','生活') RETURNING id", [a])).rows[0].id;
  });
  afterAll(async () => { await db?.onModuleDestroy(); await pool?.end(); });

  async function subscribe(userId: string, id: string): Promise<string> {
    return (await pool.query<{ id: string }>("INSERT INTO reminder_subscriptions(user_id,client_request_id,kind,template_id,status,plan_id) VALUES($1,gen_random_uuid(),'before_start','test-template','reserved',$2) RETURNING id", [userId, id])).rows[0].id;
  }
  async function jobs(): Promise<{ id: string; status: string; starts_at: Date }[]> {
    return (await pool.query<{ id: string; status: string; starts_at: Date }>("SELECT id,status,starts_at FROM reminder_delivery_jobs WHERE plan_id=$1 ORDER BY starts_at", [planId])).rows;
  }

  it('requires a bound permission and applies a 60-minute window across Shanghai midnight', async () => {
    expect(await createPlanReminderCandidates(db, at('2026-12-10T23:30:00'))).toBe(0);
    const foreign = (await pool.query<{ id: string }>("INSERT INTO life_plans(user_id,day,time,title,category) VALUES($1,'2026-12-11','00:30','Other','生活') RETURNING id", [b])).rows[0].id;
    await subscribe(b, foreign);
    expect(await createPlanReminderCandidates(db, at('2026-12-10T23:29:59'))).toBe(0);
    await subscribe(a, planId);
    expect(await createPlanReminderCandidates(db, at('2026-12-10T23:29:59'))).toBe(0);
    const raced = await Promise.all(Array.from({ length: 6 }, () => createPlanReminderCandidates(db, at('2026-12-10T23:30:00'))));
    expect(raced.reduce((sum, n) => sum + n, 0)).toBe(2);
    expect((await jobs()).length).toBe(1);
    expect((await jobs())[0].starts_at.toISOString()).toBe('2026-12-10T16:30:00.000Z');
    expect(await createPlanReminderCandidates(db, at('2026-12-11T00:29:59'))).toBe(0);
  });

  it('invalidates an old time, reuses the reserved permission after rescheduling, and never revives a sent job', async () => {
    const old = (await jobs())[0];
    await pool.query("UPDATE life_plans SET time='01:00' WHERE id=$1", [planId]);
    expect(await createPlanReminderCandidates(db, at('2026-12-11T00:00:00'))).toBe(1);
    expect((await jobs()).map(row => row.status)).toEqual(['invalid', 'pending']);
    expect((await jobs())[0].id).toBe(old.id);
    await pool.query('UPDATE reminder_delivery_jobs SET status=$2 WHERE id=$1', [(await jobs())[1].id, 'sent']);
    expect(await createPlanReminderCandidates(db, at('2026-12-11T00:01:00'))).toBe(0);
    expect((await jobs())[1].status).toBe('sent');
    expect((await pool.query<{ status: string }>("SELECT status FROM reminder_subscriptions WHERE plan_id=$1 AND user_id=$2", [planId, a])).rows[0].status).toBe('reserved');
  });

  it('blocks completed, deleted, disabled, cancelled and already-started plans', async () => {
    await pool.query("UPDATE life_plans SET time='02:00',done=true WHERE id=$1", [planId]);
    expect(await createPlanReminderCandidates(db, at('2026-12-11T01:00:00'))).toBe(0);
    await pool.query('UPDATE life_plans SET done=false,deleted_at=now() WHERE id=$1', [planId]);
    expect(await createPlanReminderCandidates(db, at('2026-12-11T01:00:00'))).toBe(0);
    await pool.query('UPDATE life_plans SET deleted_at=NULL WHERE id=$1', [planId]);
    await pool.query('INSERT INTO reminder_preferences(user_id,before_start) VALUES($1,false)', [a]);
    expect(await createPlanReminderCandidates(db, at('2026-12-11T01:00:00'))).toBe(0);
    await pool.query('UPDATE reminder_preferences SET before_start=true WHERE user_id=$1', [a]);
    expect(await createPlanReminderCandidates(db, at('2026-12-11T02:00:00'))).toBe(0);
    await pool.query('UPDATE users SET deleted_at=now() WHERE id=$1', [a]);
    expect(await createPlanReminderCandidates(db, at('2026-12-11T01:30:00'))).toBe(0);
  });
});
