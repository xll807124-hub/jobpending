import { Database } from './database';

/** Maintains plan candidates only; no permission is consumed and no message is sent. */
export async function createPlanReminderCandidates(db: Database, at: Date = new Date()): Promise<number> {
  if (!Number.isFinite(at.getTime())) throw new Error('Invalid scheduler time');
  return db.transaction(async client => {
    const now = at.toISOString();
    await client.query(`
      UPDATE reminder_delivery_jobs job SET status='invalid',updated_at=$1::timestamptz
      WHERE job.kind='before_start' AND job.status='pending'
        AND NOT EXISTS (
          SELECT 1 FROM life_plans plan
          JOIN users u ON u.id=plan.user_id AND u.deleted_at IS NULL
          JOIN reminder_subscriptions sub ON sub.user_id=u.id AND sub.plan_id=plan.id
             AND sub.kind='before_start' AND sub.status='reserved'
          LEFT JOIN reminder_preferences pref ON pref.user_id=u.id
          WHERE plan.id=job.plan_id AND plan.user_id=job.user_id
            AND plan.deleted_at IS NULL AND plan.done=false AND plan.time IS NOT NULL
            AND COALESCE(pref.before_start,true)
            AND ((plan.day+plan.time) AT TIME ZONE 'Asia/Shanghai')=job.starts_at
            AND job.starts_at>$1::timestamptz
        )`, [now]);
    const inserted = await client.query<{ id: string }>(`
      INSERT INTO reminder_delivery_jobs(user_id,kind,plan_id,starts_at,status)
      SELECT u.id,'before_start',plan.id,
             (plan.day+plan.time) AT TIME ZONE 'Asia/Shanghai','pending'
      FROM reminder_subscriptions sub
      JOIN users u ON u.id=sub.user_id AND u.deleted_at IS NULL
      JOIN life_plans plan ON plan.id=sub.plan_id AND plan.user_id=u.id
      LEFT JOIN reminder_preferences pref ON pref.user_id=u.id
      WHERE sub.kind='before_start' AND sub.status='reserved'
        AND plan.deleted_at IS NULL AND plan.done=false AND plan.time IS NOT NULL
        AND COALESCE(pref.before_start,true)
        AND ((plan.day+plan.time) AT TIME ZONE 'Asia/Shanghai')>$1::timestamptz
        AND ((plan.day+plan.time) AT TIME ZONE 'Asia/Shanghai')-INTERVAL '60 minutes'<=$1::timestamptz
      ON CONFLICT (user_id,plan_id,starts_at) WHERE kind='before_start'
      DO UPDATE SET status='pending',updated_at=$1::timestamptz
        WHERE reminder_delivery_jobs.status='invalid'
      RETURNING id`, [now]);
    return inserted.rowCount ?? 0;
  });
}
