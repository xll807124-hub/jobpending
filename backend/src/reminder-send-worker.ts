import { Database } from './database';
import { quarantineExpiredReminderAttempts, settleReminderAttempt, startReminderRequest } from './reminder-attempts';
import { claimReminderJob, recoverUnsentReminderClaims } from './reminder-claims';
import { createDailyReminderCandidates } from './reminder-daily-candidates';
import { createPlanReminderCandidates } from './reminder-plan-candidates';
import { ReminderSendConfig, ReminderWechatTransport, reminderSendConfig } from './reminder-wechat-transport';

export async function runReminderSendTick(db: Database, transport: ReminderWechatTransport, config: ReminderSendConfig, at: Date = new Date()): Promise<string> {
  await quarantineExpiredReminderAttempts(db, at);
  await recoverUnsentReminderClaims(db, at);
  await createDailyReminderCandidates(db, at);
  await createPlanReminderCandidates(db, at);
  const claim = await claimReminderJob(db, at);
  if (!claim) return 'no_job';
  let token: string;
  try { token = await transport.getToken(); }
  catch { return 'token_unavailable'; }
  const attempt = await startReminderRequest(db, claim.id, claim.claimToken, at);
  if (!attempt) return 'skipped';
  const outcome = await transport.send(attempt, token, config, at);
  const status = await settleReminderAttempt(db, attempt.jobId, attempt.attemptId, attempt.claimToken, outcome, new Date());
  if (outcome.kind === 'configuration_error') throw new Error('Reminder configuration rejected by platform');
  return status ?? 'stale';
}

async function main(): Promise<void> {
  if (process.env.REMINDER_SEND_ENABLED !== 'true') {
    process.stdout.write('Reminder sending disabled\n');
    return;
  }
  const config = reminderSendConfig();
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
  const db = new Database();
  try {
    const result = await runReminderSendTick(db, new ReminderWechatTransport(), config);
    process.stdout.write(`Reminder send tick: ${result}\n`);
  } finally { await db.onModuleDestroy(); }
}

if (require.main === module) main().catch(() => {
  process.stderr.write('Reminder send tick failed; inspect sanitized task status\n');
  process.exitCode = 1;
});
