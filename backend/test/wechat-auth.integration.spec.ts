import { randomUUID } from 'node:crypto';
import { createServer, IncomingMessage, Server, ServerResponse } from 'node:http';
import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Pool } from 'pg';
import { AppModule } from '../src/module';

const databaseUrl = process.env.DATABASE_URL;
const suite = databaseUrl && process.env.TEST_SESSION_SECRET ? describe : describe.skip;
type Session = { access_token: string; profile: { id: string; display_name: string } };
type ApiError = { code: string };

async function json<T>(response: Response): Promise<T> {
  return response.json() as Promise<T>;
}

function readUrl(req: IncomingMessage): URL {
  return new URL(req.url || '/', 'http://127.0.0.1');
}

suite('M4-00 WeChat auth integration (local mock exchange)', () => {
  let app: INestApplication;
  let base: string;
  let pool: Pool;
  let mock: Server;
  let mockBase: string;
  const codes = new Map<string, { openid?: string; errcode?: number }>();

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    process.env.WECHAT_APP_ID = 'local-mock-appid';
    process.env.WECHAT_APP_SECRET = 'local-mock-secret-not-for-production';
    process.env.SESSION_HMAC_SECRET = process.env.SESSION_HMAC_SECRET || process.env.TEST_SESSION_SECRET || '';
    process.env.DELETE_PRODUCTION_ENABLED = 'false';
    process.env.CLEANUP_PRODUCTION_ENABLED = 'false';

    mock = createServer((req: IncomingMessage, res: ServerResponse) => {
      const url = readUrl(req);
      const code = url.searchParams.get('js_code') || '';
      const appId = url.searchParams.get('appid') || '';
      const secret = url.searchParams.get('secret') || '';
      if (appId !== 'local-mock-appid' || secret !== 'local-mock-secret-not-for-production') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ errcode: 40013, errmsg: 'invalid appid' }));
        return;
      }
      const mapped = codes.get(code);
      res.writeHead(200, { 'content-type': 'application/json' });
      if (!mapped) {
        res.end(JSON.stringify({ errcode: 40029, errmsg: 'invalid code' }));
        return;
      }
      if (mapped.errcode) {
        res.end(JSON.stringify({ errcode: mapped.errcode, errmsg: 'fail' }));
        return;
      }
      // session_key must never be persisted by the backend under test.
      res.end(JSON.stringify({ openid: mapped.openid, session_key: 'must-not-be-stored' }));
    });
    await new Promise<void>(resolve => mock.listen(0, '127.0.0.1', resolve));
    const address = mock.address();
    if (!address || typeof address === 'string') throw new Error('mock listen failed');
    mockBase = `http://127.0.0.1:${address.port}/sns/jscode2session`;
    process.env.WECHAT_CODE_EXCHANGE_URL = mockBase;

    pool = new Pool({ connectionString: databaseUrl });
    app = await NestFactory.create(AppModule, { logger: false });
    app.setGlobalPrefix('v1');
    await app.listen(0, '127.0.0.1');
    const listen = app.getHttpServer().address();
    base = `http://127.0.0.1:${listen.port}/v1`;
  });

  afterAll(async () => {
    await app?.close();
    await pool?.end();
    await new Promise<void>((resolve, reject) => mock.close(err => (err ? reject(err) : resolve())));
    delete process.env.WECHAT_CODE_EXCHANGE_URL;
  });

  async function login(code: string): Promise<Response> {
    return fetch(`${base}/auth/wechat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code }),
    });
  }

  it('rejects invalid body, bad code, missing credentials and does not store session_key', async () => {
    expect((await login('')).status).toBe(422);
    expect((await json<ApiError>(await login('   '))).code).toBe('VALIDATION_FAILED');
    expect((await fetch(`${base}/auth/wechat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: 'x', user_id: 'forged' }) })).status).toBe(422);

    codes.set('bad-code', { errcode: 40029 });
    const bad = await login('bad-code');
    expect(bad.status).toBe(401);
    expect((await json<ApiError>(bad)).code).toBe('UNAUTHENTICATED');

    const previousSecret = process.env.WECHAT_APP_SECRET;
    delete process.env.WECHAT_APP_SECRET;
    const unavailable = await login('any');
    expect(unavailable.status).toBe(503);
    expect((await json<ApiError>(unavailable)).code).toBe('WECHAT_AUTH_UNAVAILABLE');
    process.env.WECHAT_APP_SECRET = previousSecret;

    codes.set('ok-a', { openid: 'openid_user_a_m400' });
    const ok = await json<Session>(await login('ok-a'));
    const leaked = await pool.query(`SELECT 1 FROM users WHERE wechat_openid=$1`, ['must-not-be-stored']);
    expect(leaked.rowCount).toBe(0);
    const row = await pool.query<{ wechat_openid: string; display_name: string }>(
      `SELECT wechat_openid,display_name FROM users WHERE id=$1`,
      [ok.profile.id],
    );
    expect(row.rows[0].wechat_openid).toBe('openid_user_a_m400');
    expect(row.rows[0].display_name).toBe('微信用户');
  });

  it('isolates two WeChat openids, retains cloud data on re-login, and rejects expired tokens', async () => {
    codes.set('code-a', { openid: 'openid_dual_a' });
    codes.set('code-b', { openid: 'openid_dual_b' });
    const a = await json<Session>(await login('code-a'));
    const b = await json<Session>(await login('code-b'));
    expect(a.profile.id).not.toBe(b.profile.id);

    const meA = await json<{ id: string }>(await fetch(`${base}/me`, { headers: { authorization: `Bearer ${a.access_token}` } }));
    const meB = await json<{ id: string }>(await fetch(`${base}/me`, { headers: { authorization: `Bearer ${b.access_token}` } }));
    expect(meA.id).toBe(a.profile.id);
    expect(meB.id).toBe(b.profile.id);

    codes.set('code-a-again', { openid: 'openid_dual_a' });
    const again = await json<Session>(await login('code-a-again'));
    expect(again.profile.id).toBe(a.profile.id);
    expect(again.access_token).not.toBe(a.access_token);

    await pool.query(`UPDATE sessions SET expires_at=now() - interval '1 second' WHERE user_id=$1`, [a.profile.id]);
    const expired = await fetch(`${base}/me`, { headers: { authorization: `Bearer ${a.access_token}` } });
    expect(expired.status).toBe(401);
    expect((await json<ApiError>(expired)).code).toBe('UNAUTHENTICATED');
    expect((await fetch(`${base}/me`, { headers: { authorization: `Bearer ${b.access_token}` } })).status).toBe(200);
    expect((await fetch(`${base}/me`, { headers: { authorization: `Bearer ${again.access_token}` } })).status).toBe(401);
  });
  it('enforces nickname moderation on direct API calls and preserves the last approved name', async () => {
    codes.set('moderation', { openid: 'openid_moderation' });
    const session = await json<Session>(await login('moderation'));
    const realFetch = global.fetch;
    const mockFetch = jest.spyOn(global, 'fetch');
    let result = 'pass';
    mockFetch.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === 'https://api.weixin.qq.com/cgi-bin/stable_token') {
        return Response.json({ access_token: 'mock-token', expires_in: 7200 });
      }
      if (url.startsWith('https://api.weixin.qq.com/wxa/msg_sec_check?')) {
        expect(JSON.parse(String(init?.body))).toMatchObject({ openid: 'openid_moderation', scene: 1, version: 2 });
        return Response.json({ errcode: 0, result: { suggest: result } });
      }
      return realFetch(input, init);
    });
    const patch = (name: string, operationId: string) => fetch(`${base}/me`, {
      method: 'PATCH',
      headers: { authorization: `Bearer ${session.access_token}`, 'content-type': 'application/json', 'operation-id': operationId },
      body: JSON.stringify({ display_name: name }),
    });
    try {
      const acceptedId = randomUUID();
      expect((await patch('已审核昵称', acceptedId)).status).toBe(200);
      result = 'risky';
      const rejectedId = randomUUID();
      const rejected = await patch('待检查昵称', rejectedId);
      expect(rejected.status).toBe(422);
      expect(await rejected.json()).toEqual({ code: 'CONTENT_VIOLATION', message: '您发布的内容含违规信息' });
      const stored = await pool.query('SELECT display_name FROM users WHERE id=$1', [session.profile.id]);
      expect(stored.rows[0].display_name).toBe('已审核昵称');
      const operation = await pool.query('SELECT id FROM operations WHERE user_id=$1 AND id=$2', [session.profile.id, rejectedId]);
      expect(operation.rowCount).toBe(0);
      expect((await patch('已审核昵称', acceptedId)).status).toBe(200);
    } finally {
      mockFetch.mockRestore();
    }
  });

});
