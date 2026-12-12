import { Database } from './database';
import { allocateDailyReminderCredits } from './reminder-daily-allocation';

/** Creates one 08:00 candidate per subscribed plan. */
export async function createDailyReminderCandidates(db: Database, at: Date = new Date()): Promise<number> {
  if (!Number.isFinite(at.getTime())) throw new Error('Invalid scheduler time');
  return db.transaction(async client => {
    await allocateDailyReminderCredits(client, at);
    const result = await client.query<{ id: string }>(`
    WITH clock AS (
      SELECT ($1::timestamptz AT TIME ZONE 'Asia/Shanghai')::date AS day,
             ($1::timestamptz AT TIME ZONE 'Asia/Shanghai')::time AS local_time
    )
    INSERT INTO reminder_delivery_jobs(user_id,kind,business_day,plan_id,status)
    SELECT plan.user_id,'daily',clock.day,plan.id,'pending'
    FROM life_plans plan
    JOIN users u ON u.id=plan.user_id AND u.deleted_at IS NULL
    JOIN reminder_subscriptions sub ON sub.user_id=plan.user_id AND sub.plan_id=plan.id
      AND sub.kind='daily' AND sub.status='available'
    LEFT JOIN reminder_preferences pref ON pref.user_id=plan.user_id
    CROSS JOIN clock
    WHERE clock.local_time >= TIME '08:00' AND clock.local_time < TIME '09:00'
      AND plan.day=clock.day
        AND plan.done=false AND plan.deleted_at IS NULL
      AND COALESCE(pref.today,true)
    ON CONFLICT (user_id,plan_id,business_day) WHERE kind='daily' AND plan_id IS NOT NULL DO NOTHING
    RETURNING id`, [at.toISOString()]);
    return result.rowCount ?? 0;
  });
}
