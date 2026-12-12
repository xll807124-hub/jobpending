import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Pool } from 'pg';
import ExcelJS from 'exceljs';
import { AppModule } from '../src/module';

const suite = process.env.DATABASE_URL && process.env.TEST_SESSION_SECRET && process.env.EXPORT_DOWNLOAD_SECRET ? describe : describe.skip;
suite('M3 QA D-09 export ticket invalidation', () => {
  let app: INestApplication, base: string, db: Pool, token: string, userId: string;
  const call = (path: string, method = 'GET', op?: string, body?: object, extra?: Record<string, string>) => fetch(`${base}${path}`, {
    method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...(op ? { 'operation-id': op } : {}), ...extra },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    db = new Pool({ connectionString: process.env.DATABASE_URL });
    app = await NestFactory.create(AppModule, { logger: false }); app.setGlobalPrefix('v1');
    await app.listen(0, '127.0.0.1'); base = `http://127.0.0.1:${app.getHttpServer().address().port}/v1`;
    const response = await fetch(`${base}/auth/test-session`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-test-session-secret': process.env.TEST_SESSION_SECRET || '' }, body: JSON.stringify({ test_identity: 'test_a' }) });
    expect(response.status).toBe(200);
    const session = await response.json() as { access_token: string; profile: { id: string } };
    token = session.access_token; userId = session.profile.id;
  });
  afterAll(async () => { await app?.close(); await db?.end(); });

  it('revokes a pre-quarantine download and retry, while new export excludes the isolated card', async () => {
    const title = `D09 isolated ${randomUUID()}`;
    const created = await call('/cards', 'POST', randomUUID(), { title, source: 'QA' });
    expect(created.status).toBe(201);
    const cardId = ((await created.json()) as { card: { id: string } }).card.id;
    const oldOp = randomUUID();
    const oldResponse = await call('/exports/cards', 'POST', oldOp);
    expect(oldResponse.status).toBe(200);
    const oldTicket = await oldResponse.json() as { download_url: string; download_token: string };
    expect((await call(oldTicket.download_url, 'GET', undefined, undefined, { 'download-token': oldTicket.download_token })).status).toBe(200);

    await db.query('INSERT INTO recovery_quarantines(user_id,card_id,case_id,reason) VALUES($1,$2,$3,$4)', [userId, cardId, randomUUID(), 'D09_QA']);
    expect((await call(oldTicket.download_url, 'GET', undefined, undefined, { 'download-token': oldTicket.download_token })).status).toBe(404);
    const retry = await call('/exports/cards', 'POST', oldOp);
    expect(retry.status).toBe(410);
    expect((await retry.json() as { code: string }).code).toBe('EXPORT_INVALIDATED');
    const operation = await call(`/operations/${oldOp}`);
    expect(operation.status).toBe(200);
    const view = await operation.json() as { result: { file_available: boolean; download_token?: string; download_url?: string } };
    expect(view.result.file_available).toBe(false);
    expect(view.result.download_token).toBeUndefined();
    expect(view.result.download_url).toBeUndefined();

    const next = await call('/exports/cards', 'POST', randomUUID());
    expect(next.status).toBe(200);
    const ticket = await next.json() as { download_url: string; download_token: string };
    const file = await call(ticket.download_url, 'GET', undefined, undefined, { 'download-token': ticket.download_token });
    expect(file.status).toBe(200);
    const book = new ExcelJS.Workbook(); await book.xlsx.load(Buffer.from(await file.arrayBuffer()) as never);
    for (const sheet of book.worksheets) for (const row of sheet.getRows(2, sheet.rowCount) || []) {
      expect(JSON.stringify(row.values)).not.toContain(cardId);
      expect(JSON.stringify(row.values)).not.toContain(title);
    }
  });
});
