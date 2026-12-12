import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Pool } from 'pg';
import { AppModule } from '../src/module';
import { WechatContentSafety } from '../src/wechat-content-safety';

const databaseUrl = process.env.DATABASE_URL;
const suite = databaseUrl && process.env.TEST_SESSION_SECRET ? describe : describe.skip;
type Session = { access_token: string; profile: { id: string; display_name: string } };
type Profile = { id: string; display_name: string };
type ApiError = { code: string };
async function body<T>(response: Response): Promise<T> { return response.json() as Promise<T>; }

suite('M1-03 identity integration', () => {
  let app: INestApplication;
  let base: string;
  let pool: Pool;
  const secret = process.env.TEST_SESSION_SECRET || '';

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    pool = new Pool({ connectionString: databaseUrl });
    app = await NestFactory.create(AppModule, { logger: false });
    jest.spyOn(app.get(WechatContentSafety), 'assertTextAllowed').mockResolvedValue(undefined);
    app.setGlobalPrefix('v1');
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address();
    base = `http://127.0.0.1:${address.port}/v1`;
  });

  afterAll(async () => {
    await app?.close();
    await pool?.end();
  });

  async function issue(identity: string, gate = secret) {
    return fetch(`${base}/auth/test-session`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-test-session-secret': gate }, body: JSON.stringify({ test_identity: identity }) });
  }

  it('rejects absent or invalid credentials and disables test sign-in in production', async () => {
    expect((await fetch(`${base}/me`)).status).toBe(401);
    expect((await fetch(`${base}/auth/test-session`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ test_identity: 'test_a' }) })).status).toBe(404);
    expect((await issue('test_a', 'wrong')).status).toBe(404);
    process.env.NODE_ENV = 'production';
    expect((await issue('test_a')).status).toBe(404);
    process.env.NODE_ENV = 'test';
  });

  it('isolates two identities, retains profile on re-login, and rejects expired tokens', async () => {
    const a = await body<Session>(await issue('test_a'));
    const b = await body<Session>(await issue('test_b'));
    expect(a.profile.id).not.toBe(b.profile.id);
    const meA = await fetch(`${base}/me`, { headers: { authorization: `Bearer ${a.access_token}` } });
    const meB = await fetch(`${base}/me`, { headers: { authorization: `Bearer ${b.access_token}` } });
    expect((await body<Profile>(meA)).id).toBe(a.profile.id);
    expect((await body<Profile>(meB)).id).toBe(b.profile.id);
    const operation = randomUUID();
    const headers = { authorization: `Bearer ${a.access_token}`, 'operation-id': operation, 'content-type': 'application/json' };
    const update = () => fetch(`${base}/me`, { method: 'PATCH', headers, body: JSON.stringify({ display_name: '本地测试 A' }) });
    expect((await update()).status).toBe(200);
    expect((await update()).status).toBe(200);
    const invalidId = randomUUID();
    const invalid = await fetch(`${base}/me`, { method: 'PATCH', headers: { ...headers, 'operation-id': invalidId }, body: JSON.stringify({ display_name: '   ' }) });
    expect(invalid.status).toBe(422);
    const forged = await fetch(`${base}/me`, { method: 'PATCH', headers: { ...headers, 'operation-id': randomUUID() }, body: JSON.stringify({ display_name: '越权', user_id: b.profile.id }) });
    expect(forged.status).toBe(422);
    const noWrite = await pool.query('SELECT 1 FROM operations WHERE user_id=$1 AND id=$2', [a.profile.id, invalidId]);
    expect(noWrite.rowCount).toBe(0);
    const conflict = await fetch(`${base}/me`, { method: 'PATCH', headers, body: JSON.stringify({ display_name: '不同内容' }) });
    expect(conflict.status).toBe(409);
    expect((await body<ApiError>(conflict)).code).toBe('OPERATION_ID_CONFLICT');
    const concurrentId = randomUUID();
    const concurrentHeaders = { ...headers, 'operation-id': concurrentId };
    const concurrent = await Promise.all(['并发甲', '并发乙'].map(display_name => fetch(`${base}/me`, { method: 'PATCH', headers: concurrentHeaders, body: JSON.stringify({ display_name }) })));
    expect(concurrent.map(x => x.status).sort()).toEqual([200, 409]);
    const bProfile = await body<Profile>(await fetch(`${base}/me`, { headers: { authorization: `Bearer ${b.access_token}` } }));
    expect(bProfile.display_name).not.toBe('本地测试 A');
    const again = await body<Session>(await issue('test_a'));
    expect(again.profile.id).toBe(a.profile.id);
    expect(['并发甲', '并发乙']).toContain(again.profile.display_name);
    await pool.query('UPDATE sessions SET expires_at=now() - interval \'1 second\' WHERE user_id=$1', [a.profile.id]);
    const expired = await fetch(`${base}/me`, { headers: { authorization: `Bearer ${a.access_token}` } });
    expect(expired.status).toBe(401);
    expect((await body<ApiError>(expired)).code).toBe('UNAUTHENTICATED');
    expect((await fetch(`${base}/me`, { headers: { authorization: `Bearer ${b.access_token}` } })).status).toBe(200);
  });
});
