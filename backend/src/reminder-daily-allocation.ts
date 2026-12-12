import { PoolClient } from 'pg';

/** Assign unused daily credits to the earliest unfinished plans without a reminder. */
export async function allocateDailyReminderCredits(client: PoolClient, at: Date): Promise<void> {
  const now = at.toISOString();
  await client.query('SELECT pg_advisory_xact_lock(7100102)');
  await client.query(`
    UPDATE reminder_subscriptions sub SET plan_id=NULL,updated_at=$1::timestamptz
    WHERE sub.kind='daily' AND sub.status='available' AND sub.plan_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM reminder_delivery_jobs job WHERE job.subscription_id=sub.id
        AND job.status IN ('claimed','sending','retry_wait','delivery_unknown'))
      AND NOT EXISTS (
        SELECT 1 FROM life_plans plan JOIN users u ON u.id=plan.user_id AND u.deleted_at IS NULL
        WHERE plan.id=sub.plan_id AND plan.user_id=sub.user_id AND plan.deleted_at IS NULL
          AND plan.done=false
          AND NOT EXISTS (SELECT 1 FROM reminder_subscriptions other WHERE other.plan_id=plan.id
            AND other.kind='before_start' AND other.status IN ('reserved','delivery_unknown'))
          AND plan.day>=($1::timestamptz AT TIME ZONE 'Asia/Shanghai')::date
      )`, [now]);
  const credits = await client.query<{ id: string; user_id: string }>(`
    SELECT sub.id,sub.user_id FROM reminder_subscriptions sub
    JOIN users u ON u.id=sub.user_id AND u.deleted_at IS NULL
    WHERE sub.kind='daily' AND sub.status='available' AND sub.plan_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM reminder_delivery_jobs job WHERE job.subscription_id=sub.id
        AND job.status IN ('claimed','sending','retry_wait','delivery_unknown'))
      AND sub.accepted_at<=$1::timestamptz-INTERVAL '2 minutes'
    ORDER BY sub.user_id,sub.accepted_at,sub.id FOR UPDATE OF sub SKIP LOCKED`, [now]);
  for (const credit of credits.rows) {
    const plan = await client.query<{ id: string }>(`
      SELECT plan.id FROM life_plans plan
      WHERE plan.user_id=$1 AND plan.deleted_at IS NULL AND plan.done=false
        AND plan.day>=($2::timestamptz AT TIME ZONE 'Asia/Shanghai')::date
        AND NOT EXISTS (SELECT 1 FROM reminder_subscriptions sub WHERE sub.plan_id=plan.id
          AND sub.kind='daily' AND sub.status IN ('available','delivery_unknown'))
        AND NOT EXISTS (SELECT 1 FROM reminder_subscriptions sub WHERE sub.plan_id=plan.id
          AND sub.kind='before_start' AND sub.status IN ('reserved','delivery_unknown'))
      ORDER BY plan.day,plan.created_at,plan.id LIMIT 1 FOR UPDATE OF plan SKIP LOCKED`, [credit.user_id, now]);
    if (plan.rows[0]) await client.query('UPDATE reminder_subscriptions SET plan_id=$2,updated_at=$3 WHERE id=$1', [credit.id, plan.rows[0].id, now]);
  }
}
