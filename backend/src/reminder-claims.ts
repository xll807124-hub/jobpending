import { randomUUID } from 'node:crypto';
import { Database } from './database';

export type ReminderClaim = {
  id: string;
  userId: string;
  kind: 'daily' | 'before_start';
  subscriptionId: string;
  claimToken: string;
  todayCount: number;
  followupCount: number;
  startsAt: string | null;
};

type Job = { id: string; user_id: string; kind: 'daily' | 'before_start'; business_day: string | null; plan_id: string | null; starts_at: Date | null };

/** Reclaims only leases for which no external request was started. */
export async function recoverUnsentReminderClaims(db: Database, at: Date = new Date()): Promise<number> {
  if (!Number.isFinite(at.getTime())) throw new Error('Invalid scheduler time');
  const result = await db.query(`
    UPDATE reminder_delivery_jobs SET status='pending',subscription_id=NULL,claim_token=NULL,
      claimed_until=NULL,updated_at=$1::timestamptz
    WHERE status='claimed' AND request_started_at IS NULL AND claimed_until<=$1::timestamptz`, [at.toISOString()]);
  return result.rowCount ?? 0;
}

/** Claims one candidate. Every fact is rechecked under locks; no external request is made. */
export async function claimReminderJob(db: Database, at: Date = new Date()): Promise<ReminderClaim | null> {
  if (!Number.isFinite(at.getTime())) throw new Error('Invalid scheduler time');
  return db.transaction(async client => {
    const now = at.toISOString();
    const found = await client.query<Job>(`
      SELECT id,user_id,kind,business_day::text AS business_day,plan_id,starts_at
      FROM reminder_delivery_jobs WHERE status='pending'
      ORDER BY created_at,id LIMIT 1 FOR UPDATE SKIP LOCKED`);
    const job = found.rows[0];
    if (!job) return null;
    const user = await client.query<{ wechat_openid: string | null }>('SELECT wechat_openid FROM users WHERE id=$1 AND deleted_at IS NULL FOR UPDATE', [job.user_id]);
    // Test identities may reach this local boundary; an actual sender requires openid.
    if (!user.rowCount) {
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
      const startsAt = plan.rows[0]?.starts_at;
      if (!startsAt || startsAt.getTime() !== job.starts_at.getTime() || at.getTime() < startsAt.getTime() - 3_600_000 || at.getTime() >= startsAt.getTime()) {
        await client.query("UPDATE reminder_delivery_jobs SET status='invalid',updated_at=$2 WHERE id=$1", [job.id, now]);
        return null;
      }
    }
    const subscription = await client.query<{ id: string }>(`
      SELECT sub.id FROM reminder_subscriptions sub
      WHERE sub.user_id=$1 AND sub.kind=$2 AND sub.status=$3
        AND sub.plan_id=$4
        AND NOT EXISTS (SELECT 1 FROM reminder_delivery_jobs other
          WHERE other.subscription_id=sub.id AND other.id<>$5
            AND other.status IN ('claimed','sending','retry_wait','delivery_unknown'))
      ORDER BY sub.created_at,sub.id LIMIT 1 FOR UPDATE SKIP LOCKED`,
      [job.user_id, job.kind, job.kind === 'daily' ? 'available' : 'reserved', job.plan_id, job.id]);
    if (!subscription.rowCount) return null;
    const token = randomUUID();
    await client.query("UPDATE reminder_delivery_jobs SET status='claimed',subscription_id=$2,claim_token=$3,claimed_until=$4::timestamptz+INTERVAL '2 minutes',updated_at=$4 WHERE id=$1", [job.id, subscription.rows[0].id, token, now]);
    return { id: job.id, userId: job.user_id, kind: job.kind, subscriptionId: subscription.rows[0].id, claimToken: token, todayCount, followupCount, startsAt: job.starts_at?.toISOString() ?? null };
  });
}
