import { createHash } from 'node:crypto';
import { Body, ConflictException, Controller, Get, Headers, HttpCode, Injectable, NotFoundException, Param, Patch, Post, Put, Query, ServiceUnavailableException, UnprocessableEntityException } from '@nestjs/common';
import { PoolClient } from 'pg';
import { AuthService } from './auth';
import { Database } from './database';
import { ReminderWechatTransport, reminderSendConfig } from './reminder-wechat-transport';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const fail = (code: string, message: string) => ({ code, message });
const invalid = (message: string): never => { throw new UnprocessableEntityException(fail('VALIDATION_FAILED', message)); };
const missing = (): never => { throw new NotFoundException(fail('RESOURCE_NOT_FOUND', 'Resource not found')); };
export function testSendEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.REMINDER_TEST_SEND_ENABLED === 'true'
    || (env.NODE_ENV === 'production' && env.REMINDER_TEST_SEND_ENABLED !== 'false');
}
function object(body: unknown, allowed: string[]): Record<string, unknown> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) invalid('Invalid body');
  const value = body as Record<string, unknown>;
  if (Object.keys(value).some(key => !allowed.includes(key))) invalid('Unknown field');
  return value!;
}
function operationId(value: string | undefined): string {
  if (!value || !uuid.test(value)) invalid('Operation-Id must be UUID');
  return value!;
}
function shanghaiDay(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
function shanghaiHourMinute(at: Date): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at);
}
type Preference = { today: boolean; followups: boolean; before_start: boolean };
type Subscription = { id: string; user_id: string; client_request_id: string; kind: 'daily' | 'before_start'; template_id: string; status: string; plan_id: string | null };

@Injectable()
export class ReminderService {
  constructor(private readonly db: Database) {}

  private template(): string {
    const value = process.env.WECHAT_REMINDER_TEMPLATE_ID;
    if (!value || !/^[A-Za-z0-9_-]{10,128}$/.test(value)) throw new UnprocessableEntityException(fail('FEATURE_DISABLED', 'Reminder template is not configured'));
    return value!;
  }

  private async preferences(client: PoolClient, userId: string): Promise<Preference> {
    const found = await client.query<Preference>('SELECT today,followups,before_start FROM reminder_preferences WHERE user_id=$1', [userId]);
    return found.rows[0] ?? { today: true, followups: true, before_start: true };
  }

  private async reserve(client: PoolClient, userId: string, id: string, method: string, path: string, body: Record<string, unknown>): Promise<unknown | null> {
    const hash = createHash('sha256').update(JSON.stringify(Object.fromEntries(Object.keys(body).sort().map(key => [key, body[key]])))).digest('hex');
    await client.query("INSERT INTO operations(user_id,id,method,path,request_hash,status) VALUES($1,$2,$3,$4,$5,'processing') ON CONFLICT(user_id,id) DO NOTHING", [userId, id, method, path, hash]);
    const found = await client.query<{ method: string; path: string; request_hash: string; status: string; result: unknown }>('SELECT method,path,request_hash,status,result FROM operations WHERE user_id=$1 AND id=$2 FOR UPDATE', [userId, id]);
    const row = found.rows[0];
    if (row.method !== method || row.path !== path || row.request_hash !== hash) throw new ConflictException(fail('OPERATION_ID_CONFLICT', 'Operation-Id already used'));
    return row.status === 'completed' ? row.result : null;
  }

  private async complete(client: PoolClient, userId: string, id: string, result: unknown): Promise<void> {
    await client.query("UPDATE operations SET status='completed',result=$3,updated_at=now() WHERE user_id=$1 AND id=$2", [userId, id, JSON.stringify(result)]);
  }

  async get(userId: string, planId?: string, at: Date = new Date()): Promise<Record<string, unknown>> {
    if (planId && !uuid.test(planId)) missing();
    return this.db.transaction(async client => {
      const preferences = await this.preferences(client, userId);
      let plan: { id: string; day: string; time: string | null; done: boolean } | undefined;
      if (planId) {
        const found = await client.query<{ id: string; day: string; time: string | null; done: boolean }>("SELECT id,day::text AS day,to_char(time,'HH24:MI') AS time,done FROM life_plans WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL", [planId, userId]);
        plan = found.rows[0];
        if (!plan) missing();
      }
      const daily = await client.query<{ status: string }>("SELECT status FROM reminder_subscriptions WHERE user_id=$1 AND kind='daily' ORDER BY (status='available') DESC,created_at DESC,id DESC LIMIT 1", [userId]);
      const dailyCredits = await client.query<{ available: number; unbound: number }>("SELECT count(*) FILTER (WHERE status='available')::int AS available,count(*) FILTER (WHERE status='available' AND plan_id IS NULL)::int AS unbound FROM reminder_subscriptions WHERE user_id=$1 AND kind='daily'", [userId]);
      const dailyAllocations = await client.query<{ plan_id: string; title: string; day: string }>("SELECT plan.id AS plan_id,plan.title,plan.day::text AS day FROM reminder_subscriptions sub JOIN life_plans plan ON plan.id=sub.plan_id AND plan.user_id=sub.user_id AND plan.deleted_at IS NULL AND plan.done=false WHERE sub.user_id=$1 AND sub.kind='daily' AND sub.status='available' ORDER BY plan.day,plan.created_at,plan.id LIMIT 20", [userId]);
      const dailyJob = await client.query<{ status: string }>("SELECT status FROM reminder_delivery_jobs WHERE user_id=$1 AND kind='daily' AND business_day=($2::timestamptz AT TIME ZONE 'Asia/Shanghai')::date ORDER BY created_at DESC,id DESC LIMIT 1", [userId, at.toISOString()]);
      const dailyStatus = !preferences.today ? 'disabled' : dailyCredits.rows[0].available > 0 ? 'scheduled' : dailyJob.rows[0]?.status === 'sent' ? 'sent' : dailyJob.rows[0]?.status === 'delivery_unknown' ? 'delivery_unknown' : daily.rows[0]?.status === 'delivery_unknown' ? 'delivery_unknown' : daily.rows[0]?.status === 'consumed' || daily.rows[0]?.status === 'invalid' ? 'needs_subscription' : 'not_subscribed';
      const response: Record<string, unknown> = { template_id: process.env.WECHAT_REMINDER_TEMPLATE_ID ?? null, test_send_enabled: testSendEnabled(), preferences, daily_status: dailyStatus, daily_available_credits: dailyCredits.rows[0].available, daily_unbound_credits: dailyCredits.rows[0].unbound, daily_allocations: dailyAllocations.rows };
      const now = at.toISOString();
      if (preferences.today) {
        const dailyIssue = await client.query(`
          SELECT 1 FROM reminder_delivery_jobs job
          JOIN life_plans plan ON plan.id=job.plan_id AND plan.user_id=job.user_id
          WHERE job.user_id=$1 AND job.kind='daily' AND job.status='retry_wait'
            AND job.last_wechat_errcode IN (40003,40037,41030,47003)
            AND job.business_day=($2::timestamptz AT TIME ZONE 'Asia/Shanghai')::date
            AND ($2::timestamptz AT TIME ZONE 'Asia/Shanghai')::time>=TIME '08:00'
            AND ($2::timestamptz AT TIME ZONE 'Asia/Shanghai')::time<TIME '09:00'
            AND plan.day=job.business_day
            AND plan.done=false AND plan.deleted_at IS NULL
          LIMIT 1`, [userId, now]);
        if (dailyIssue.rowCount) response.daily_issue = 'configuration_error';
      }
      if (planId && plan) {
        const subscription = await client.query<{ status: string; kind: string }>("SELECT status,kind FROM reminder_subscriptions WHERE user_id=$1 AND plan_id=$2 ORDER BY (status IN ('available','reserved')) DESC,created_at DESC,id DESC LIMIT 1", [userId, planId]);
        const planJob = await client.query<{ status: string }>("SELECT status FROM reminder_delivery_jobs WHERE user_id=$1 AND plan_id=$2 AND starts_at=(($3::date+$4::time) AT TIME ZONE 'Asia/Shanghai') ORDER BY created_at DESC,id DESC LIMIT 1", [userId, planId, plan.day, plan.time]);
        response.plan_status = (!preferences.before_start && subscription.rows[0]?.kind !== 'daily') || (!preferences.today && subscription.rows[0]?.kind === 'daily') ? 'disabled' : plan.done || !plan.time ? 'not_subscribed' : planJob.rows[0]?.status === 'sent' ? 'sent' : planJob.rows[0]?.status === 'delivery_unknown' ? 'delivery_unknown' : ['reserved','available'].includes(subscription.rows[0]?.status) ? 'scheduled' : subscription.rows[0]?.status === 'delivery_unknown' ? 'delivery_unknown' : subscription.rows[0]?.status === 'consumed' ? 'sent' : subscription.rows[0]?.status === 'invalid' ? 'needs_subscription' : 'not_subscribed';
        if (!plan.time && !plan.done) {
          const dailyPlan = await client.query<{ status: string }>("SELECT status FROM reminder_subscriptions WHERE user_id=$1 AND plan_id=$2 AND kind='daily' ORDER BY created_at DESC,id DESC LIMIT 1", [userId, planId]);
          response.plan_status = !preferences.today ? 'disabled' : dailyPlan.rows[0]?.status === 'available' ? 'scheduled' : dailyPlan.rows[0]?.status === 'delivery_unknown' ? 'delivery_unknown' : dailyPlan.rows[0]?.status === 'consumed' ? 'sent' : 'not_subscribed';
        }
        if (preferences.before_start && !plan.done && plan.time) {
          const planIssue = await client.query(`
            SELECT 1 FROM reminder_delivery_jobs job
            WHERE job.user_id=$1 AND job.kind='before_start' AND job.plan_id=$2
              AND job.status='retry_wait'
              AND job.last_wechat_errcode IN (40003,40037,41030,47003)
              AND job.starts_at=(($3::date+$4::time) AT TIME ZONE 'Asia/Shanghai')
              AND $5::timestamptz>=job.starts_at-INTERVAL '1 hour'
              AND $5::timestamptz<job.starts_at
            LIMIT 1`, [userId, planId, plan.day, plan.time, now]);
          if (planIssue.rowCount) response.plan_issue = 'configuration_error';
        }
      }
      return response;
    });
  }

  async patchPreferences(userId: string, body: unknown): Promise<Preference> {
    const value = object(body, ['today', 'followups', 'before_start']);
    if (!Object.keys(value).length || Object.values(value).some(item => typeof item !== 'boolean')) invalid('Preferences must contain booleans');
    return this.db.transaction(async client => {
      await client.query('SELECT id FROM users WHERE id=$1 AND deleted_at IS NULL FOR UPDATE', [userId]);
      await client.query('INSERT INTO reminder_preferences(user_id) VALUES($1) ON CONFLICT(user_id) DO NOTHING', [userId]);
      const result = await client.query<Preference>('UPDATE reminder_preferences SET today=COALESCE($2,today),followups=COALESCE($3,followups),before_start=COALESCE($4,before_start),updated_at=now() WHERE user_id=$1 RETURNING today,followups,before_start', [userId, value.today ?? null, value.followups ?? null, value.before_start ?? null]);
      return result.rows[0];
    });
  }

  async subscribe(userId: string, body: unknown, opHeader?: string): Promise<Record<string, unknown>> {
    const value = object(body, ['kind', 'template_id', 'result', 'client_request_id']);
    if (!['daily', 'before_start'].includes(value.kind as string) || value.result !== 'accept' || typeof value.template_id !== 'string' || value.template_id !== this.template() || typeof value.client_request_id !== 'string' || !uuid.test(value.client_request_id)) invalid('Invalid subscription');
    const op = operationId(opHeader);
    return this.db.transaction(async client => {
      const replay = await this.reserve(client, userId, op, 'POST', '/me/reminders/subscriptions', value);
      if (replay) return replay as Record<string, unknown>;
      const user = await client.query('SELECT id FROM users WHERE id=$1 AND deleted_at IS NULL FOR UPDATE', [userId]);
      if (!user.rowCount) missing();
      const existing = await client.query<Subscription>('SELECT id,user_id,client_request_id,kind,template_id,status,plan_id FROM reminder_subscriptions WHERE user_id=$1 AND client_request_id=$2', [userId, value.client_request_id]);
      let row = existing.rows[0];
      if (row && (row.kind !== value.kind || row.template_id !== value.template_id)) throw new ConflictException(fail('SUBSCRIPTION_REQUEST_CONFLICT', 'Subscription request already used'));
      if (!row) {
        const inserted = await client.query<Subscription>("INSERT INTO reminder_subscriptions(user_id,client_request_id,kind,template_id,status) VALUES($1,$2,$3,$4,$5) RETURNING id,user_id,client_request_id,kind,template_id,status,plan_id", [userId, value.client_request_id, value.kind, value.template_id, value.kind === 'daily' ? 'available' : 'unbound']);
        row = inserted.rows[0];
      }
      const result = { subscription_id: row.id, status: row.status };
      await this.complete(client, userId, op, result);
      return result;
    });
  }

  async testSend(userId: string, body: unknown): Promise<Record<string, unknown>> {
    if (!testSendEnabled()) throw new UnprocessableEntityException(fail('FEATURE_DISABLED', 'Test sending is disabled'));
    const value = object(body, ['subscription_id']);
    if (typeof value.subscription_id !== 'string' || !uuid.test(value.subscription_id)) invalid('Invalid subscription_id');
    let config;
    try { config = reminderSendConfig(); }
    catch { throw new UnprocessableEntityException(fail('FEATURE_DISABLED', 'Reminder sending is not configured')); }
    const transport = new ReminderWechatTransport();
    let token: string;
    try { token = await transport.getToken(); }
    catch { throw new ServiceUnavailableException(fail('REMINDER_TOKEN_UNAVAILABLE', 'WeChat token is unavailable')); }
    const target = await this.db.transaction(async client => {
      const user = await client.query<{ wechat_openid: string | null }>('SELECT wechat_openid FROM users WHERE id=$1 AND deleted_at IS NULL FOR UPDATE', [userId]);
      if (!user.rowCount || !user.rows[0].wechat_openid) throw new UnprocessableEntityException(fail('WECHAT_LOGIN_REQUIRED', 'WeChat login is required'));
      const found = await client.query<Subscription>('SELECT id,user_id,client_request_id,kind,template_id,status,plan_id FROM reminder_subscriptions WHERE id=$1 AND user_id=$2 FOR UPDATE', [value.subscription_id, userId]);
      const sub = found.rows[0];
      if (!sub) missing();
      if (sub.kind !== 'daily' || sub.status !== 'available' || sub.plan_id) throw new ConflictException(fail('SUBSCRIPTION_NOT_AVAILABLE', 'Subscription is not available for a test send'));
      await client.query("UPDATE reminder_subscriptions SET status='delivery_unknown',consumed_at=now(),updated_at=now() WHERE id=$1", [sub.id]);
      return { openid: user.rows[0].wechat_openid!, templateId: sub.template_id, subscriptionId: sub.id };
    });
    const outcome = await transport.sendTest(target.openid, target.templateId, token, config);
    const status = outcome.kind === 'accepted' ? 'sent' : outcome.kind === 'unknown' ? 'delivery_unknown' : 'rejected';
    const subscriptionStatus = outcome.kind === 'accepted' ? 'consumed' : outcome.kind === 'unknown' ? 'delivery_unknown' : 'invalid';
    await this.db.query('UPDATE reminder_subscriptions SET status=$2,updated_at=now() WHERE id=$1 AND status=\'delivery_unknown\'', [target.subscriptionId, subscriptionStatus]);
    return { status };
  }

  async bind(userId: string, id: string, body: unknown, opHeader?: string, at: Date = new Date()): Promise<Record<string, unknown>> {
    if (!uuid.test(id)) missing();
    const value = object(body, ['plan_id']);
    if (typeof value.plan_id !== 'string' || !uuid.test(value.plan_id)) invalid('Invalid plan_id');
    const op = operationId(opHeader);
    return this.db.transaction(async client => {
      const replay = await this.reserve(client, userId, op, 'PUT', `/me/reminders/subscriptions/${id}/plan`, value);
      if (replay) return replay as Record<string, unknown>;
      const user = await client.query('SELECT id FROM users WHERE id=$1 AND deleted_at IS NULL FOR UPDATE', [userId]);
      if (!user.rowCount) missing();
      const sub = await client.query<Subscription>('SELECT id,user_id,client_request_id,kind,template_id,status,plan_id FROM reminder_subscriptions WHERE id=$1 AND user_id=$2 FOR UPDATE', [id, userId]);
      if (!sub.rowCount) missing();
      if (sub.rows[0].plan_id && sub.rows[0].plan_id !== value.plan_id) throw new ConflictException(fail('SUBSCRIPTION_ALREADY_BOUND', 'Subscription already bound'));
      if (sub.rows[0].kind === 'daily') {
        if (sub.rows[0].status !== 'available') invalid('Subscription cannot be bound');
        const dailyPlan = await client.query<{ day: string }>("SELECT day::text AS day FROM life_plans WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL AND done=false FOR UPDATE", [value.plan_id, userId]);
        if (!dailyPlan.rowCount) missing();
        const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
        if (dailyPlan.rows[0].day < today || (dailyPlan.rows[0].day === today && shanghaiHourMinute(at) >= '09:00')) {
          throw new UnprocessableEntityException(fail('DAILY_WINDOW_PASSED', 'Daily reminder time has passed'));
        }
        const otherDaily = await client.query("SELECT 1 FROM reminder_subscriptions WHERE user_id=$1 AND plan_id=$2 AND id<>$3 AND kind='daily' AND status IN ('available','delivery_unknown')", [userId, value.plan_id, id]);
        if (otherDaily.rowCount) throw new ConflictException(fail('PLAN_ALREADY_SUBSCRIBED', 'Plan already has a daily subscription'));
        await client.query('UPDATE reminder_subscriptions SET plan_id=$3,updated_at=now() WHERE id=$1 AND user_id=$2', [id, userId, value.plan_id]);
        const result = { plan_id: value.plan_id, status: 'scheduled', day: dailyPlan.rows[0].day };
        await this.complete(client, userId, op, result);
        return result;
      }
      const plan = await client.query<{ scheduled_at: Date; version: number; done: boolean }>("SELECT ((day + time) AT TIME ZONE 'Asia/Shanghai') AS scheduled_at,version,done FROM life_plans WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL AND time IS NOT NULL FOR UPDATE", [value.plan_id, userId]);
      if (!plan.rowCount) missing();
      if (plan.rows[0].done || plan.rows[0].scheduled_at.getTime() <= Date.now()) invalid('Plan has already started or completed');
      if (sub.rows[0].kind !== 'before_start' || !['unbound', 'reserved'].includes(sub.rows[0].status)) invalid('Subscription cannot be bound');
      const other = await client.query('SELECT 1 FROM reminder_subscriptions WHERE user_id=$1 AND plan_id=$2 AND id<>$3 AND status IN (\'reserved\',\'available\',\'delivery_unknown\')', [userId, value.plan_id, id]);
      if (other.rowCount) throw new ConflictException(fail('PLAN_ALREADY_SUBSCRIBED', 'Plan already has a subscription'));
      await client.query("UPDATE reminder_subscriptions SET plan_id=$3,status='reserved',updated_at=now() WHERE id=$1 AND user_id=$2", [id, userId, value.plan_id]);
      const result = { plan_id: value.plan_id, status: 'scheduled', scheduled_at: new Date(plan.rows[0].scheduled_at.getTime() - 3_600_000).toISOString() };
      await this.complete(client, userId, op, result);
      return result;
    });
  }

  async today(userId: string): Promise<Record<string, unknown>> {
    const day = shanghaiDay();
    const plans = await this.db.query<{ id: string; title: string; due_on: string; starts_at: Date | null }>("SELECT id,title,day::text AS due_on,CASE WHEN time IS NULL THEN NULL ELSE ((day+time) AT TIME ZONE 'Asia/Shanghai') END AS starts_at FROM life_plans WHERE user_id=$1 AND day=$2::date AND done=false AND deleted_at IS NULL ORDER BY id", [userId, day]);
    const followups = await this.db.query<{ id: string; title: string; due_on: string }>("SELECT a.id,a.content AS title,a.due_on::text AS due_on FROM actions a JOIN cards c ON c.id=a.card_id AND c.user_id=a.user_id WHERE a.user_id=$1 AND a.status='pending' AND a.due_on<=$2::date AND c.deleted_at IS NULL AND c.status<>'closed' ORDER BY a.due_on,a.id", [userId, day]);
    return { day, today_count: plans.rowCount, followup_count: followups.rowCount, entries: [...plans.rows.map(row => ({ kind: 'life_plan', id: row.id, title: row.title, due_on: row.due_on, starts_at: row.starts_at?.toISOString() ?? null })), ...followups.rows.map(row => ({ kind: 'followup', ...row }))] };
  }
}

@Controller('me/reminders')
export class ReminderController {
  constructor(private readonly reminders: ReminderService, private readonly auth: AuthService) {}
  @Get() get(@Headers('authorization') token?: string, @Query('plan_id') planId?: string) { return this.auth.requireUser(token).then(user => this.reminders.get(user.id, planId)); }
  @Patch('preferences') patch(@Headers('authorization') token: string | undefined, @Body() body: unknown) { return this.auth.requireUser(token).then(user => this.reminders.patchPreferences(user.id, body)); }
  @Get('today') today(@Headers('authorization') token?: string) { return this.auth.requireUser(token).then(user => this.reminders.today(user.id)); }
  @Post('subscriptions') @HttpCode(200) subscribe(@Headers('authorization') token: string | undefined, @Headers('operation-id') op: string | undefined, @Body() body: unknown) { return this.auth.requireUser(token).then(user => this.reminders.subscribe(user.id, body, op)); }
  @Post('test-send') @HttpCode(200) testSend(@Headers('authorization') token: string | undefined, @Body() body: unknown) { return this.auth.requireUser(token).then(user => this.reminders.testSend(user.id, body)); }
  @Put('subscriptions/:id/plan') @HttpCode(200) bind(@Headers('authorization') token: string | undefined, @Headers('operation-id') op: string | undefined, @Param('id') id: string, @Body() body: unknown) { return this.auth.requireUser(token).then(user => this.reminders.bind(user.id, id, body, op)); }
}
