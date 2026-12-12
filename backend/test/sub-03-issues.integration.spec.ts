import { Pool } from 'pg';
import { Database } from '../src/database';
import { ReminderService } from '../src/reminders';

const suite = process.env.DATABASE_URL ? describe : describe.skip;
const at = (local: string) => new Date(`${local}+08:00`);

suite('SUB-03 configuration issue read model', () => {
  let pool: Pool;
  let database: Database;
  let service: ReminderService;
  let owner: string;
  let other: string;

  beforeAll(async () => {
    pool = new Pool({ connectionString: process.env.DATABASE_URL });
    database = new Database();
    service = new ReminderService(database);
    owner = (await pool.query<{ id: string }>("INSERT INTO users(test_identity,display_name) VALUES('test_a','Owner') RETURNING id")).rows[0].id;
    other = (await pool.query<{ id: string }>("INSERT INTO users(test_identity,display_name) VALUES('test_b','Other') RETURNING id")).rows[0].id;
  });
  afterAll(async () => { await database?.onModuleDestroy(); await pool?.end(); });

  it('shows a current daily configuration failure only to its owner and clears it when the task is no longer valid', async () => {
    const plan = (await pool.query<{ id: string }>("INSERT INTO life_plans(user_id,day,title,category) VALUES($1,'2026-12-12','Today','生活') RETURNING id", [owner])).rows[0].id;
    const sub = (await pool.query<{ id: string }>("INSERT INTO reminder_subscriptions(user_id,client_request_id,kind,template_id,status,plan_id) VALUES($1,gen_random_uuid(),'daily','test-template','available',$2) RETURNING id", [owner, plan])).rows[0].id;
    const job = (await pool.query<{ id: string }>("INSERT INTO reminder_delivery_jobs(user_id,kind,business_day,plan_id,subscription_id,status,last_wechat_errcode) VALUES($1,'daily','2026-12-12',$2,$3,'retry_wait',47003) RETURNING id", [owner, plan, sub])).rows[0].id;

    const current = await service.get(owner, undefined, at('2026-12-12T08:05:00'));
    expect(current).toMatchObject({ daily_status: 'scheduled', daily_issue: 'configuration_error' });
    expect((await service.get(other, undefined, at('2026-12-12T08:05:00'))).daily_issue).toBeUndefined();
    expect((await service.get(owner, undefined, at('2026-12-12T09:00:00'))).daily_issue).toBeUndefined();
    await pool.query('UPDATE life_plans SET done=true WHERE id=$1', [plan]);
    expect((await service.get(owner, undefined, at('2026-12-12T08:05:00'))).daily_issue).toBeUndefined();
    await pool.query('UPDATE life_plans SET done=false WHERE id=$1', [plan]);
    await pool.query("UPDATE reminder_delivery_jobs SET status='pending' WHERE id=$1", [job]);
    expect((await service.get(owner, undefined, at('2026-12-12T08:05:00'))).daily_issue).toBeUndefined();
  });

  it('scopes the plan issue to the requested current start and keeps the registration available', async () => {
    const plan = (await pool.query<{ id: string }>("INSERT INTO life_plans(user_id,day,time,title,category) VALUES($1,'2026-12-13','14:00','Plan','生活') RETURNING id", [owner])).rows[0].id;
    const another = (await pool.query<{ id: string }>("INSERT INTO life_plans(user_id,day,time,title,category) VALUES($1,'2026-12-13','14:00','Another','生活') RETURNING id", [owner])).rows[0].id;
    const sub = (await pool.query<{ id: string }>("INSERT INTO reminder_subscriptions(user_id,client_request_id,kind,template_id,status,plan_id) VALUES($1,gen_random_uuid(),'before_start','test-template','reserved',$2) RETURNING id", [owner, plan])).rows[0].id;
    const job = (await pool.query<{ id: string }>("INSERT INTO reminder_delivery_jobs(user_id,kind,plan_id,starts_at,subscription_id,status,last_wechat_errcode) VALUES($1,'before_start',$2,'2026-12-13T14:00:00+08:00',$3,'retry_wait',40037) RETURNING id", [owner, plan, sub])).rows[0].id;

    expect((await service.get(owner, plan, at('2026-12-13T13:10:00'))).plan_issue).toBe('configuration_error');
    expect((await service.get(owner, another, at('2026-12-13T13:10:00'))).plan_issue).toBeUndefined();
    expect((await service.get(owner, plan, at('2026-12-13T12:59:00'))).plan_issue).toBeUndefined();
    expect((await service.get(owner, plan, at('2026-12-13T14:00:00'))).plan_issue).toBeUndefined();
    expect((await pool.query<{ status: string }>('SELECT status FROM reminder_subscriptions WHERE id=$1', [sub])).rows[0].status).toBe('reserved');
    await pool.query("UPDATE life_plans SET time='15:00' WHERE id=$1", [plan]);
    expect((await service.get(owner, plan, at('2026-12-13T13:10:00'))).plan_issue).toBeUndefined();
    await pool.query("UPDATE reminder_delivery_jobs SET status='delivery_unknown' WHERE id=$1", [job]);
  });

  it('keeps a configuration issue visible for an unfinished plan that has started by the 08:00 reminder window', async () => {
    const plan = (await pool.query<{ id: string }>("INSERT INTO life_plans(user_id,day,time,title,category) VALUES($1,'2026-12-14','08:00','Unfinished earlier plan','生活') RETURNING id", [other])).rows[0].id;
    const sub = (await pool.query<{ id: string }>("INSERT INTO reminder_subscriptions(user_id,client_request_id,kind,template_id,status,plan_id) VALUES($1,gen_random_uuid(),'daily','test-template','available',$2) RETURNING id", [other, plan])).rows[0].id;
    await pool.query("INSERT INTO reminder_delivery_jobs(user_id,kind,business_day,plan_id,subscription_id,status,last_wechat_errcode) VALUES($1,'daily','2026-12-14',$2,$3,'retry_wait',47003)", [other, plan, sub]);
    expect((await service.get(other, undefined, at('2026-12-14T08:05:00'))).daily_issue).toBe('configuration_error');
  });
});
