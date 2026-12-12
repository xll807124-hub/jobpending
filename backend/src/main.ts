import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './module';

async function bootstrap(): Promise<void> {
  if (!process.env.CURSOR_SIGNING_SECRET || Buffer.byteLength(process.env.CURSOR_SIGNING_SECRET) < 32) {
    throw new Error('CURSOR_SIGNING_SECRET must be at least 32 bytes');
  }
  if (!process.env.EXPORT_DOWNLOAD_SECRET || Buffer.byteLength(process.env.EXPORT_DOWNLOAD_SECRET) < 32) {
    throw new Error('EXPORT_DOWNLOAD_SECRET must be at least 32 bytes');
  }
  // Database exceptions can contain row values; never write raw exception objects to logs.
  const app = await NestFactory.create(AppModule, { logger: ['warn', 'log'] });
  app.setGlobalPrefix('v1');
  await app.listen(Number(process.env.PORT || 3000), '127.0.0.1');
}
void bootstrap();
