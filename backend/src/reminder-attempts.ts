import { randomUUID } from 'node:crypto';
import { Database } from './database';

type SendingJob = { id: string; user_id: string; kind: 'daily' | 'before_start'; business_day: string | null; plan_id: string | null; starts_at: Date | null; subscription_id: string; claim_token: string; claimed_until: Date };
export type ReminderAttempt = { jobId: string; attemptId: string; claimToken: string; openid: string; templateId: string; kind: 'daily' | 'before_start'; planId: string | null; todayCount: number; followupCount: number; startsAt: string | null };
export type ReminderOutcome = { kind: 'accepted' } | { kind: 'rejected'; errcode: number } | { kind: 'configuration_error'; errcode: number } | { kind: 'unknown' };

/** Commits the irreversible boundary before any caller may invoke WeChat. */
export async function startReminderRequest(db: Database, jobId: string, claimToken: string, at: Date = new Date()): Promise<ReminderAttempt | null> {
  if (!Number.isFinite(at.getTime())) throw new Error('Invalid scheduler time');
  return db.transaction(async client => {
    const now = at.toISOString();
    const found = await client.query<SendingJob>("SELECT id,user_id,kind,business_day::text AS business_day,plan_id,starts_at,subscription_id,claim_token,claimed_until FROM reminder_delivery_jobs WHERE id=$1 AND status='claimed' AND claim_token=$2 FOR UPDATE", [jobId, claimToken]);
    const job = found.rows[0];
    if (!job || job.claimed_until.getTime() <= at.getTime()) return null;
    const user = await client.query<{ wechat_openid: string | null }>('SELECT wechat_openid FROM users WHERE id=$1 AND deleted_at IS NULL FOR UPDATE', [job.user_id]);
    if (!user.rowCount || !user.rows[0].wechat_openid) {
      await client.query("UPDATE reminder_delivery_jobs SET status='invalid',updated_at=$2 WHERE id=$1", [job.id, now]);
      return null;
    }
    const pref = await client.query<{ today: boolean; followups: boolean; before_start: boolean }>('SELECT today,followups,before_start FROM reminder_preferences WHERE user_id=$1', [job.user_id]);
    const preferences = pref.rows[0] ?? { today: true, followups: true, before_start: true };
    let todayCount = 0;
    const followupCount = 0;
    if (job.kind === 'daily') {
      const clock = await client.query<{ day: string; local_time: string }>("SELECT ($1::timestamptz AT TIME ZONE 'Asia/Shanghai')::date::text AS day,($1::timestamptz AT TIME ZONE 'Asia/Shanghai')::time::text AS local_time", [now]);
      const current = clock.rows[0];
      if (current.day !== job.business_day || current.local_time < '08:00:00' || current.local_time >= '09:00:00') {
        await client.query("UPDATE reminder_delivery_jobs SET status='invalid',updated_at=$2 WHERE id=$1", [job.id, now]);
        return null;
      }
      const target = await client.query("SELECT 1 FROM life_plans WHERE id=$1 AND user_id=$2 AND day=$3::date AND done=false AND deleted_at IS NULL FOR UPDATE", [job.plan_id, job.user_id, job.business_day]);
      if (!preferences.today || !job.plan_id || !target.rowCount) {
        await client.query("UPDATE reminder_delivery_jobs SET status='skipped',updated_at=$2 WHERE id=$1", [job.id, now]);
        return null;
      }
      todayCount = 1;
    } else {
      if (!preferences.before_start || !job.plan_id || !job.starts_at) {
        await client.query("UPDATE reminder_delivery_jobs SET status='invalid',updated_at=$2 WHERE id=$1", [job.id, now]);
        return null;
      }
      const plan = await client.query<{ starts_at: Date }>("SELECT (day+time) AT TIME ZONE 'Asia/Shanghai' AS starts_at FROM life_plans WHERE id=$1 AND user_id=$2 AND done=false AND deleted_at IS NULL AND time IS NOT NULL FOR UPDATE", [job.plan_id, job.user_id]);
      const start = plan.rows[0]?.starts_at;
      if (!start || start.getTime() !== job.starts_at.getTime() || at.getTime() < start.getTime() - 3_600_000 || at.getTime() >= start.getTime()) {
        await client.query("UPDATE reminder_delivery_jobs SET status='invalid',updated_at=$2 WHERE id=$1", [job.id, now]);
        return null;
      }
    }
    const sub = await client.query<{ template_id: string }>('SELECT template_id FROM reminder_subscriptions WHERE id=$1 AND user_id=$2 AND kind=$3 AND status=$4 AND plan_id=$5 FOR UPDATE', [job.subscription_id, job.user_id, job.kind, job.kind === 'daily' ? 'available' : 'reserved', job.plan_id]);
    if (!sub.rowCount) {
      await client.query("UPDATE reminder_delivery_jobs SET status='invalid',updated_at=$2 WHERE id=$1", [job.id, now]);
      return null;
    }
    const configuredTemplate = process.env.WECHAT_REMINDER_TEMPLATE_ID;
    if (!configuredTemplate) throw new Error('Reminder template is not configured');
    if (sub.rows[0].template_id !== configuredTemplate) {
      await client.query("UPDATE reminder_delivery_jobs SET status='invalid',updated_at=$2 WHERE id=$1", [job.id, now]);
      await client.query("UPDATE reminder_subscriptions SET status='invalid',updated_at=$2 WHERE id=$1", [job.subscription_id, now]);
      return null;
    }
    const attemptId = randomUUID();
    await client.query("UPDATE reminder_delivery_jobs SET status='sending',attempt_id=$2,request_started_at=$3::timestamptz,attempts=attempts+1,updated_at=$3 WHERE id=$1", [job.id, attemptId, now]);
    return { jobId: job.id, attemptId, claimToken, openid: user.rows[0].wechat_openid, templateId: sub.rows[0].template_id, kind: job.kind, planId: job.plan_id, todayCount, followupCount, startsAt: job.starts_at?.toISOString() ?? null };
  });
}

/** Applies only a result attributable to the persisted attempt. Late contrary results cannot overwrite a terminal result. */
export async function settleReminderAttempt(db: Database, jobId: string, attemptId: string, claimToken: string, outcome: ReminderOutcome, at: Date = new Date()): Promise<string | null> {
  if (!Number.isFinite(at.getTime())) throw new Error('Invalid scheduler time');
  if ((outcome.kind === 'rejected' || outcome.kind === 'configuration_error') && (!Number.isInteger(outcome.errcode) || outcome.errcode === 0)) throw new Error('Invalid error code');
  return db.transaction(async client => {
    const job = await client.query<{ status: string; subscription_id: string }>("SELECT status,subscription_id FROM reminder_delivery_jobs WHERE id=$1 AND attempt_id=$2 AND claim_token=$3 FOR UPDATE", [jobId, attemptId, claimToken]);
    if (!job.rowCount) return null;
    if (!['sending','delivery_unknown'].includes(job.rows[0].status)) return job.rows[0].status;
    const now = at.toISOString();
    const status = outcome.kind === 'accepted' ? 'sent' : outcome.kind === 'rejected' ? 'invalid' : outcome.kind === 'configuration_error' ? 'retry_wait' : 'delivery_unknown';
    await client.query('UPDATE reminder_delivery_jobs SET status=$2,last_wechat_errcode=$3,sent_at=CASE WHEN $2=\'sent\' THEN $4::timestamptz ELSE sent_at END,updated_at=$4 WHERE id=$1', [jobId, status, outcome.kind === 'rejected' || outcome.kind === 'configuration_error' ? outcome.errcode : null, now]);
    if (outcome.kind !== 'configuration_error') await client.query("UPDATE reminder_subscriptions SET status=$2,consumed_at=CASE WHEN $2='consumed' THEN $3::timestamptz ELSE consumed_at END,updated_at=$3 WHERE id=$1", [job.rows[0].subscription_id, outcome.kind === 'accepted' ? 'consumed' : outcome.kind === 'rejected' ? 'invalid' : 'delivery_unknown', now]);
    return status;
  });
}

/** A timed-out HTTP attempt is unknown, even if its worker has crashed. */
export async function quarantineExpiredReminderAttempts(db: Database, at: Date = new Date()): Promise<number> {
  if (!Number.isFinite(at.getTime())) throw new Error('Invalid scheduler time');
  return db.transaction(async client => {
    const jobs = await client.query<{ subscription_id: string }>("UPDATE reminder_delivery_jobs SET status='delivery_unknown',updated_at=$1::timestamptz WHERE status='sending' AND request_started_at<=$1::timestamptz-INTERVAL '2 minutes' RETURNING subscription_id", [at.toISOString()]);
    for (const row of jobs.rows) await client.query("UPDATE reminder_subscriptions SET status='delivery_unknown',updated_at=$2 WHERE id=$1 AND status IN ('available','reserved')", [row.subscription_id, at.toISOString()]);
    return jobs.rowCount ?? 0;
  });
}
