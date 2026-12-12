const { Pool } = require('pg');
const fs = require('node:fs');
const path = require('node:path');

async function main() {
  const direction = process.argv[2];
  if (!['up', 'down'].includes(direction)) throw new Error('Use up or down');
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(7100101)');
    await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    const files = direction === 'up' ? ['001_base', '002_sessions', '003_progress', '004_actions', '005_exports', '006_export_cleanup', '007_deletion_outbox', '008_purge', '009_recovery_quarantine', '010_recovery_cases', '011_recovery_release_gate', '012_recovery_disputes', '013_dispute_body_integrity', '014_recovery_supporting_materials', '015_recovery_duty_alerts', '016_life_records', '017_preparation_records', '018_life_data_control', '019_habit_recent_checks', '020_mood_clear_events', '021_plan_fields_and_limit', '022_life_import_batches', '023_mood_journal_text', '024_habit_icon', '025_user_profile_avatar', '026_avatar_reviews', '027_avatar_oss_jobs', '028_card_user_discard', '029_habit_unique_title', '030_reminder_subscriptions', '031_reminder_delivery_jobs', '032_reminder_attempts', '033_daily_reminder_plan_binding', '034_action_calendar'] : ['034_action_calendar', '033_daily_reminder_plan_binding', '032_reminder_attempts', '031_reminder_delivery_jobs', '030_reminder_subscriptions', '029_habit_unique_title', '028_card_user_discard', '027_avatar_oss_jobs', '026_avatar_reviews', '025_user_profile_avatar', '024_habit_icon', '023_mood_journal_text', '022_life_import_batches', '021_plan_fields_and_limit', '020_mood_clear_events', '019_habit_recent_checks', '018_life_data_control', '017_preparation_records', '016_life_records', '015_recovery_duty_alerts', '014_recovery_supporting_materials', '013_dispute_body_integrity', '012_recovery_disputes', '011_recovery_release_gate', '010_recovery_cases', '009_recovery_quarantine', '008_purge', '007_deletion_outbox', '006_export_cleanup', '005_exports', '004_actions', '003_progress', '002_sessions', '001_base'];
    for (const file of files) {
      const applied = await client.query('SELECT 1 FROM schema_migrations WHERE name=$1', [file]);
      if ((direction === 'up') !== (applied.rowCount > 0)) {
        const sql = fs.readFileSync(path.join(__dirname, '..', 'migrations', `${file}.${direction}.sql`), 'utf8');
        await client.query(sql);
        await client.query(direction === 'up' ? 'INSERT INTO schema_migrations(name) VALUES($1)' : 'DELETE FROM schema_migrations WHERE name=$1', [file]);
      }
      process.stdout.write(`${file} ${direction} ok\n`);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}
main().catch(error => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; });
