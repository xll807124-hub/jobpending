import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import ExcelJS from 'exceljs';
import { AppModule } from '../src/module';
import { Database } from '../src/database';
import { EventKeys, EventReplicator, IndependentEventStore } from '../src/deletion-events';

const suite = process.env.DATABASE_URL && process.env.EVENT_DATABASE_URL && process.env.EVENT_HMAC_KEYS && process.env.TEST_SESSION_SECRET && process.env.EXPORT_DOWNLOAD_SECRET ? describe : describe.skip;
type Session = { access_token: string };
type CardResult = { card: { id: string; version: number } };
type Ticket = { download_url: string; download_token: string };

suite('M3 QA deleted card read path regression', () => {
  let app: INestApplication;
  let base: string;
  let token: string;
  const call = (path: string, method = 'GET', body?: object, operationId?: string, version?: number, downloadToken?: string) =>
    fetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...(operationId ? { 'operation-id': operationId } : {}), ...(version ? { 'if-match': `"${version}"` } : {}), ...(downloadToken ? { 'download-token': downloadToken } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    app = await NestFactory.create(AppModule, { logger: false });
    app.setGlobalPrefix('v1');
    await app.listen(0, '127.0.0.1');
    base = `http://127.0.0.1:${app.getHttpServer().address().port}/v1`;
    const session = await fetch(`${base}/auth/test-session`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-test-session-secret': process.env.TEST_SESSION_SECRET || '' }, body: JSON.stringify({ test_identity: 'test_a' }) });
    expect(session.status).toBe(200);
    token = ((await session.json()) as Session).access_token;
  });
  afterAll(async () => { await app?.close(); });
  it('hides a deleted card from dashboard, action queue, weekly review and default export', async () => {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const title = `M3 QA visible-before-delete ${randomUUID()}`;
    const created = await call('/cards', 'POST', { title, source: 'QA', action_command: { content: 'follow up', due_on: today } }, randomUUID());
    expect(created.status).toBe(201);
    const card = (await created.json()) as CardResult;
    const cardId = card.card.id;
    const dashboardBefore = (await (await call('/me/dashboard')).json()) as { due_today_or_overdue: number; active_cards: number };
    const weeklyBefore = (await (await call('/me/weekly-review')).json()) as { pending_due_this_week: number };
    const actionsBefore = (await (await call('/actions')).json()) as { card_id: string }[];
    expect(actionsBefore.some(action => action.card_id === cardId)).toBe(true);
    const deleteOp = randomUUID();
    const deleted = await call(`/cards/${cardId}`, 'DELETE', undefined, deleteOp, card.card.version);
    expect(deleted.status).toBe(202);
    const dashboardAfter = (await (await call('/me/dashboard')).json()) as { due_today_or_overdue: number; active_cards: number };
    const weeklyAfter = (await (await call('/me/weekly-review')).json()) as { pending_due_this_week: number };
    const actionsAfter = (await (await call('/actions')).json()) as { card_id: string }[];
    expect(dashboardAfter.due_today_or_overdue).toBe(dashboardBefore.due_today_or_overdue - 1);
    expect(dashboardAfter.active_cards).toBe(dashboardBefore.active_cards - 1);
    expect(weeklyAfter.pending_due_this_week).toBe(weeklyBefore.pending_due_this_week - 1);
    expect(actionsAfter.some(action => action.card_id === cardId)).toBe(false);
    const exportResponse = await call('/exports/cards', 'POST', undefined, randomUUID());
    expect(exportResponse.status).toBe(200);
    const ticket = (await exportResponse.json()) as Ticket;
    const download = await call(ticket.download_url, 'GET', undefined, undefined, undefined, ticket.download_token);
    expect(download.status).toBe(200);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(Buffer.from(await download.arrayBuffer()) as unknown as Parameters<typeof workbook.xlsx.load>[0]);
    const rows = workbook.getWorksheet('投递卡')!;
    const values = rows.getSheetValues().flat().map(String);
    expect(values).not.toContain(cardId);
    expect(values).not.toContain(title);
    const workerDb = new Database();
    const store = new IndependentEventStore();
    try {
      const worker = new EventReplicator(workerDb, store, new EventKeys());
      for (let attempt = 0; attempt < 20; attempt += 1) {
        const state = await call(`/operations/${deleteOp}`);
        if (((await state.json()) as { status: string }).status === 'completed') break;
        expect((await worker.replicateOne()).processed).toBe(true);
      }
      expect(((await (await call(`/operations/${deleteOp}`)).json()) as { status: string }).status).toBe('completed');
    } finally {
      await store.close();
      await workerDb.onModuleDestroy();
    }
  });
});
