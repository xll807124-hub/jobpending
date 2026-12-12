import { Database } from './database';
import { createDailyReminderCandidates } from './reminder-daily-candidates';
import { createPlanReminderCandidates } from './reminder-plan-candidates';

async function main(): Promise<void> {
  if (process.env.REMINDER_CANDIDATES_ENABLED !== 'true') {
    process.stdout.write('Reminder candidate generation disabled\n');
    return;
  }
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
  const db = new Database();
  try {
    const daily = await createDailyReminderCandidates(db);
    const plans = await createPlanReminderCandidates(db);
    process.stdout.write(`Reminder candidates created: daily=${daily}, plans=${plans}\n`);
  } finally {
    await db.onModuleDestroy();
  }
}

main().catch(error => {
  process.stderr.write(`Reminder candidate generation failed: ${error instanceof Error ? error.message : 'unknown error'}\n`);
  process.exitCode = 1;
});
