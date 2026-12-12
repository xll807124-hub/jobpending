import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './module';
import { AvatarReviewService } from './avatar-review';

async function main(): Promise<void> {
  if (process.env.AVATAR_OSS_RECONCILE !== 'true') throw new Error('Set AVATAR_OSS_RECONCILE=true for this manual operation');
  const app = await NestFactory.createApplicationContext(AppModule, { logger: false });
  try {
    const result = await app.get(AvatarReviewService).reconcileOrphans();
    process.stdout.write(`Avatar OSS reconciliation: scanned=${result.scanned}, removed=${result.removed}\n`);
  } finally {
    await app.close();
  }
}

main().catch(error => { process.stderr.write(`${error instanceof Error ? error.name : 'Error'} during avatar OSS reconciliation\n`); process.exitCode = 1; });
