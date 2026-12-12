async function main(): Promise<void> {
  process.stdout.write(JSON.stringify({ event: 'mood_cleanup_retired', cleared: 0, reason: 'full_history_retained' }) + '\n');
}

void main().catch(error => {
  process.stderr.write(JSON.stringify({ event: 'mood_cleanup_failed', message: error instanceof Error ? error.message : 'failed' }) + '\n');
  process.exitCode = 1;
});
