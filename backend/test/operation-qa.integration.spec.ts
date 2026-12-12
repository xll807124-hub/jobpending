import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Pool } from 'pg';
import { AppModule } from '../src/module';
import { WechatContentSafety } from '../src/wechat-content-safety';

const suite = process.env.DATABASE_URL && process.env.TEST_SESSION_SECRET && process.env.EXPORT_DOWNLOAD_SECRET ? describe : describe.skip;
type Session = { access_token: string; profile: { id: string } };
type Ticket = { export_id: string; download_url: string; download_token: string; expires_at: string };
type Operation = { id: string; status: string; resource_type: string; resource_id: string; result: Record<string, unknown> | null };

suite('D-07 owner operation result safety', () => {
  let app: INestApplication;
  let base: string;
  let db: Pool;
  let dir: string;
  let a: Session;
  let b: Session;
  const call = (token: string, path: string, method = 'GET', operationId?: string, body?: object, downloadToken?: string) => fetch(`${base}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...(operationId ? { 'operation-id': operationId } : {}), ...(downloadToken ? { 'download-token': downloadToken } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    dir = await mkdtemp(join(tmpdir(), 'gap-operation-qa-'));
    process.env.EXPORT_DIR = dir;
    db = new Pool({ connectionString: process.env.DATABASE_URL });
    app = await NestFactory.create(AppModule, { logger: false });
    jest.spyOn(app.get(WechatContentSafety), 'assertTextAllowed').mockResolvedValue(undefined);
    app.setGlobalPrefix('v1');
    await app.listen(0, '127.0.0.1');
    base = `http://127.0.0.1:${app.getHttpServer().address().port}/v1`;
    const login = async (identity: string): Promise<Session> => {
      const response = await fetch(`${base}/auth/test-session`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-test-session-secret': process.env.TEST_SESSION_SECRET || '' }, body: JSON.stringify({ test_identity: identity }) });
      expect(response.status).toBe(200);
      return response.json() as Promise<Session>;
    };
    a = await login('test_a'); b = await login('test_b');
  });
  afterAll(async () => { await app?.close(); await db?.end(); if (dir?.startsWith(tmpdir()) && dir.includes('gap-operation-qa-')) await rm(dir, { recursive: true, force: true }); });
  it('returns a safe profile result only to the owner', async () => {
    const operationId = randomUUID();
    const display_name = `QA ${randomUUID()}`;
    const patched = await call(a.access_token, '/me', 'PATCH', operationId, { display_name });
    expect(patched.status).toBe(200);
    const own = await call(a.access_token, `/operations/${operationId}`);
    expect(own.status).toBe(200);
    const operation = (await own.json()) as Operation;
    expect(operation).toMatchObject({ id: operationId, status: 'completed', resource_type: 'profile', resource_id: a.profile.id, result: { id: a.profile.id, display_name, avatar_url: null } });
    expect((await call(b.access_token, `/operations/${operationId}`)).status).toBe(404);
  });
  it('returns export task metadata without a reusable download token', async () => {
    const operationId = randomUUID();
    const created = await call(a.access_token, '/exports/cards', 'POST', operationId);
    expect(created.status).toBe(200);
    const ticket = (await created.json()) as Ticket;
    const own = await call(a.access_token, `/operations/${operationId}`);
    expect(own.status).toBe(200);
    const operation = (await own.json()) as Operation;
    expect(operation).toMatchObject({ id: operationId, status: 'completed', resource_type: 'export', resource_id: ticket.export_id, result: { export_id: ticket.export_id } });
    expect(JSON.stringify(operation)).not.toContain('download_token');
    expect(JSON.stringify(operation)).not.toContain(ticket.download_token);
    expect((await call(b.access_token, `/operations/${operationId}`)).status).toBe(404);
    const retried = await call(a.access_token, '/exports/cards', 'POST', operationId);
    expect(retried.status).toBe(200);
    expect(((await retried.json()) as Ticket).export_id).toBe(ticket.export_id);
    expect((await call(b.access_token, ticket.download_url, 'GET', undefined, undefined, ticket.download_token)).status).toBe(404);
    await db.query("UPDATE exports SET expires_at=now()-interval '1 second' WHERE id=$1", [ticket.export_id]);
    expect((await call(a.access_token, ticket.download_url, 'GET', undefined, undefined, ticket.download_token)).status).toBe(410);
  });
});
