import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Pool } from 'pg';
import { AppModule } from '../src/module';
import { AvatarReviewService } from '../src/avatar-review';
import { saveAvatar } from '../src/avatar-storage';
import { WechatContentSafety } from '../src/wechat-content-safety';
import { AvatarOss } from '../src/avatar-oss';
import { Database } from '../src/database';
import { Readable } from 'node:stream';

const databaseUrl = process.env.DATABASE_URL;
const suite = databaseUrl && process.env.TEST_SESSION_SECRET ? describe : describe.skip;

type Session = { access_token: string; profile: { id: string; display_name: string; avatar_url: string | null } };
type Profile = { id: string; display_name: string; avatar_url: string | null };
type Cancelled = { id: string; cancelled: true };
type ApiError = { code: string };

/** Small valid PNG fixture. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP8zwACTGCSAQANHQEDgslx/wAAAABJRU5ErkJggg==',
  'base64',
);

async function json<T>(response: Response): Promise<T> {
  return response.json() as Promise<T>;
}

suite('CLOUD-17 profile avatar / nickname / cancel account', () => {
  let app: INestApplication;
  let base: string;
  let pool: Pool;
  let avatarDir: string;
  let reviews: AvatarReviewService;
  let submitted: { trace: string; ticket: string };
  const secret = process.env.TEST_SESSION_SECRET || '';

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    process.env.WECHAT_APP_ID = 'avatar-local-app';
    process.env.WECHAT_APP_SECRET = 'mock-app-secret';
    process.env.WECHAT_CALLBACK_TOKEN = 'mock-callback-token';
    process.env.WECHAT_CALLBACK_AES_KEY = Buffer.alloc(32).toString('base64').slice(0, -1);
    process.env.WECHAT_AVATAR_MEDIA_ORIGIN = 'https://avatars.example.test';
    process.env.AVATAR_OSS_WRITE_ENABLED = 'false';
    avatarDir = mkdtempSync(join(tmpdir(), 'gap-avatars-'));
    process.env.AVATAR_DIR = avatarDir;
    pool = new Pool({ connectionString: databaseUrl });
    app = await NestFactory.create(AppModule, { logger: false });
    jest.spyOn(app.get(WechatContentSafety), 'assertTextAllowed').mockResolvedValue(undefined);
    reviews = app.get(AvatarReviewService);
    jest.spyOn(app.get(WechatContentSafety), 'submitAvatar').mockImplementation(async (appId, openid, url) => {
      expect(appId).toBe(process.env.WECHAT_APP_ID);
      expect(openid).toMatch(/^local-avatar-/);
      submitted = { trace: randomUUID(), ticket: new URL(url).pathname.split('/').pop()! };
      return submitted.trace;
    });
    app.setGlobalPrefix('v1');
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address();
    base = `http://127.0.0.1:${(address as { port: number }).port}/v1`;
  });

  afterAll(async () => {
    await app?.close();
    await pool?.end();
    try {
      rmSync(avatarDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  });

  async function issue(identity: string): Promise<Session> {
    const response = await fetch(`${base}/auth/test-session`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-test-session-secret': secret },
      body: JSON.stringify({ test_identity: identity }),
    });
    expect(response.status).toBe(200);
    const session = await json<Session>(response);
    await pool.query('UPDATE users SET wechat_openid=$2 WHERE id=$1', [session.profile.id, 'local-avatar-' + identity]);
    return session;
  }

  function authHeaders(token: string, operationId?: string): Record<string, string> {
    return {
      authorization: `Bearer ${token}`,
      ...(operationId ? { 'operation-id': operationId } : {}),
    };
  }

  async function upload(token: string, operationId: string, body: Buffer, mime = 'image/png', filename = 'a.png', capability = 'async-v1') {
    const form = new FormData();
    form.append('file', new Blob([body], { type: mime }), filename);
    return fetch(`${base}/me/avatar`, {
      method: 'POST',
      headers: { ...authHeaders(token, operationId), 'x-avatar-review': capability },
      body: form,
    });
  }

  const verdict = (trace: string, suggest: string) => reviews.callback({
    Event: 'wxa_media_check', appid: process.env.WECHAT_APP_ID, version: 2, trace_id: trace, errcode: 0, result: { suggest },
  });
  const poll = (token: string, id: string) => fetch(base + '/operations/' + id, { headers: authHeaders(token) });
  const media = (ticket: string) => fetch(base + '/wechat/avatar-media/' + ticket);

  it('uploads, reads, replaces, clears avatar and resets nickname', async () => {
    const a = await issue('test_a');
    const b = await issue('test_b');
    const me = await json<Profile>(await fetch(`${base}/me`, { headers: authHeaders(a.access_token) }));
    expect(me).toMatchObject({ id: a.profile.id, avatar_url: null });

    expect((await upload(a.access_token, randomUUID(), PNG, 'image/png', 'a.png', 'legacy')).status).toBe(409);
    const legacyKey = saveAvatar(a.profile.id, PNG, 'image/png');
    await pool.query('UPDATE users SET avatar_key=$2 WHERE id=$1', [a.profile.id, legacyKey]);
    const opUpload = randomUUID();
    const uploaded = await upload(a.access_token, opUpload, PNG);
    expect(uploaded.status).toBe(202);
    expect(uploaded.headers.get('location')).toBe('/v1/operations/' + opUpload);
    expect(await uploaded.json()).toMatchObject({ status: 'processing', operation_kind: 'avatar_review', result: null });
    expect((await upload(a.access_token, opUpload, PNG)).status).toBe(202);
    expect((await upload(a.access_token, opUpload, Buffer.from('changed'))).status).toBe(409);
    expect((await poll(b.access_token, opUpload)).status).toBe(404);
    const original = await fetch(base + '/me/avatar', { headers: authHeaders(a.access_token) });
    expect(original.status).toBe(200);
    expect(Buffer.from(await original.arrayBuffer())).toEqual(PNG);
    const sent = { ...submitted };
    const staged = await media(sent.ticket);
    expect(staged.status).toBe(200);
    const approved = Buffer.from(await staged.arrayBuffer());
    await verdict(sent.trace, 'pass');
    await verdict(sent.trace, 'risky');
    expect((await media(sent.ticket)).status).toBe(404);
    const completed = await upload(a.access_token, opUpload, PNG);
    expect(completed.status).toBe(200);
    expect(await completed.json()).toMatchObject({ status: 'completed', result: { outcome: 'applied', profile: { avatar_url: '/v1/me/avatar' } } });
    const image = await fetch(base + '/me/avatar', { headers: authHeaders(a.access_token) });
    expect(image.status).toBe(200);
    expect(Buffer.from(await image.arrayBuffer())).toEqual(approved);
    expect((await fetch(base + '/me/avatar', { headers: authHeaders(b.access_token) })).status).toBe(404);

    const risky = randomUUID();
    expect((await upload(a.access_token, risky, PNG)).status).toBe(202);
    await verdict(submitted.trace, 'risky');
    expect(await (await poll(a.access_token, risky)).json()).toMatchObject({
      result: { outcome: 'not_applied', error: { code: 'CONTENT_VIOLATION', message: '您发布的内容含违规信息' } },
    });
    expect(Buffer.from(await (await fetch(base + '/me/avatar', { headers: authHeaders(a.access_token) })).arrayBuffer())).toEqual(approved);

    const expired = randomUUID();
    expect((await upload(a.access_token, expired, PNG)).status).toBe(202);
    await pool.query("UPDATE avatar_reviews SET expires_at=now()-interval '1 minute' WHERE operation_id=$1", [expired]);
    await verdict(submitted.trace, 'pass');
    expect(await (await poll(a.access_token, expired)).json()).toMatchObject({
      result: { outcome: 'not_applied', error: { code: 'CONTENT_CHECK_UNAVAILABLE' } },
    });

    const older = randomUUID();
    expect((await upload(a.access_token, older, PNG)).status).toBe(202);
    const olderTrace = submitted.trace;
    expect((await upload(a.access_token, randomUUID(), PNG)).status).toBe(202);
    await verdict(olderTrace, 'pass');
    expect(await (await poll(a.access_token, older)).json()).toMatchObject({
      result: { outcome: 'not_applied', error: { code: 'AVATAR_REVIEW_SUPERSEDED' } },
    });
    const pendingAtClear = submitted.trace;
    const badType = await upload(a.access_token, randomUUID(), Buffer.from('not-an-image'), 'text/plain', 'x.txt');
    expect(badType.status).toBe(422);
    expect((await json<ApiError>(badType)).code).toBe('VALIDATION_FAILED');

    const oversized = Buffer.alloc(2 * 1024 * 1024 + 1, 1);
    const tooBig = await upload(a.access_token, randomUUID(), oversized, 'image/png');
    expect(tooBig.status).toBe(422);

    await fetch(`${base}/me`, {
      method: 'PATCH',
      headers: { ...authHeaders(a.access_token, randomUUID()), 'content-type': 'application/json' },
      body: JSON.stringify({ display_name: '临时称呼' }),
    });
    const resetOp = randomUUID();
    const reset = await fetch(`${base}/me/display-name`, { method: 'DELETE', headers: authHeaders(a.access_token, resetOp) });
    expect(reset.status).toBe(200);
    expect((await json<Profile>(reset)).display_name).toBe('测试账号 A');
    expect(await json<Profile>(await fetch(`${base}/me/display-name`, { method: 'DELETE', headers: authHeaders(a.access_token, resetOp) }))).toMatchObject({
      display_name: '测试账号 A',
    });

    const clearOp = randomUUID();
    const cleared = await fetch(`${base}/me/avatar`, { method: 'DELETE', headers: authHeaders(a.access_token, clearOp) });
    expect(cleared.status).toBe(200);
    expect((await json<Profile>(cleared)).avatar_url).toBeNull();
    expect((await fetch(`${base}/me/avatar`, { headers: authHeaders(a.access_token) })).status).toBe(404);
    await verdict(pendingAtClear, 'pass');
    expect((await fetch(base + '/me/avatar', { headers: authHeaders(a.access_token) })).status).toBe(404);
  });

  it('cancels account on a dedicated endpoint and frees identity for re-login', async () => {
    const a = await issue('test_a');
    const oldId = a.profile.id;
    const uploadOp = randomUUID();
    expect((await upload(a.access_token, uploadOp, PNG)).status).toBe(202);
    const pendingAtCancel = submitted.trace;

    const cancelOp = randomUUID();
    const cancelled = await fetch(`${base}/me/account`, { method: 'DELETE', headers: authHeaders(a.access_token, cancelOp) });
    expect(cancelled.status).toBe(200);
    expect(await json<Cancelled>(cancelled)).toEqual({ id: oldId, cancelled: true });
    expect(await json<Cancelled>(await fetch(`${base}/me/account`, { method: 'DELETE', headers: authHeaders(a.access_token, cancelOp) }))).toEqual({
      id: oldId,
      cancelled: true,
    });

    expect((await fetch(`${base}/me`, { headers: authHeaders(a.access_token) })).status).toBe(401);

    const row = await pool.query<{ deleted_at: Date | null; test_identity: string | null; avatar_key: string | null }>(
      'SELECT deleted_at,test_identity,avatar_key FROM users WHERE id=$1',
      [oldId],
    );
    expect(row.rows[0].deleted_at).not.toBeNull();
    expect(row.rows[0].test_identity).toBeNull();
    await verdict(pendingAtCancel, 'pass');
    expect((await pool.query('SELECT avatar_key FROM users WHERE id=$1', [oldId])).rows[0].avatar_key).toBeNull();
    expect(row.rows[0].avatar_key).toBeNull();

    const again = await issue('test_a');
    expect(again.profile.id).not.toBe(oldId);
    expect(again.profile.display_name).toBe('测试账号 A');
    expect((await fetch(`${base}/me`, { headers: authHeaders(again.access_token) })).status).toBe(200);
  });

  it('keeps the old avatar until OSS commit, survives retry, and cleans after removal', async () => {
    const a = await issue('test_a');
    const b = await issue('test_b');
    const oldKey = saveAvatar(a.profile.id, PNG, 'image/png');
    await pool.query('UPDATE users SET avatar_key=$2 WHERE id=$1', [a.profile.id, oldKey]);
    const objects = new Map<string, Buffer>();
    const oss = app.get(AvatarOss);
    const put = jest.spyOn(oss, 'put').mockImplementation(async (key, bytes) => { objects.set(key, bytes); });
    const open = jest.spyOn(oss, 'open').mockImplementation(async reference => ({
      stream: Readable.from(objects.get(reference.slice(4)) ?? Buffer.alloc(0)), contentType: 'image/png',
    }));
    const remove = jest.spyOn(oss, 'delete').mockImplementation(async key => { objects.delete(key); });
    process.env.AVATAR_OSS_WRITE_ENABLED = 'true';
    try {
      const op = randomUUID();
      expect((await upload(a.access_token, op, PNG)).status).toBe(202);
      const trace = submitted.trace;
      await verdict(trace, 'pass');
      await verdict(trace, 'pass');
      expect((await pool.query("SELECT count(*)::int AS count FROM avatar_oss_jobs WHERE operation_id=$1 AND kind='upload'", [op])).rows[0].count).toBe(1);
      expect(await json(await poll(a.access_token, op))).toMatchObject({ status: 'processing' });
      expect(Buffer.from(await (await fetch(base + '/me/avatar', { headers: authHeaders(a.access_token) })).arrayBuffer())).toEqual(PNG);
      expect((await fetch(base + '/me/avatar', { headers: authHeaders(b.access_token) })).status).toBe(404);
      await reviews.runOssJobs();
      expect(put).toHaveBeenCalledTimes(1);
      expect(await json(await poll(a.access_token, op))).toMatchObject({ status: 'completed', result: { outcome: 'applied' } });
      expect(Buffer.from(await (await fetch(base + '/me/avatar', { headers: authHeaders(a.access_token) })).arrayBuffer())).toEqual(objects.values().next().value);
      expect(open).toHaveBeenCalled();
      const clear = randomUUID();
      expect((await fetch(base + '/me/avatar', { method: 'DELETE', headers: authHeaders(a.access_token, clear) })).status).toBe(200);
      await reviews.runOssJobs();
      expect(remove).toHaveBeenCalled();
      expect(objects.size).toBe(0);
      const second = randomUUID();
      expect((await upload(a.access_token, second, PNG)).status).toBe(202);
      await verdict(submitted.trace, 'pass');
      await reviews.runOssJobs();
      expect(objects.size).toBe(1);
      const cancel = await fetch(base + '/me/account', { method: 'DELETE', headers: authHeaders(a.access_token, randomUUID()) });
      expect(cancel.status).toBe(200);
      await reviews.runOssJobs();
      expect(objects.size).toBe(0);
    } finally {
      delete process.env.AVATAR_OSS_WRITE_ENABLED;
      put.mockRestore(); open.mockRestore(); remove.mockRestore();
    }
  });

  it('retries the same object after an OSS write succeeds but the database switch rolls back', async () => {
    const a = await issue('test_a');
    const oldKey = saveAvatar(a.profile.id, PNG, 'image/png');
    await pool.query('UPDATE users SET avatar_key=$2 WHERE id=$1', [a.profile.id, oldKey]);
    const objects = new Map<string, Buffer>();
    const oss = app.get(AvatarOss);
    const put = jest.spyOn(oss, 'put').mockImplementation(async (key, bytes) => { objects.set(key, bytes); });
    process.env.AVATAR_OSS_WRITE_ENABLED = 'true';
    try {
      const op = randomUUID();
      expect((await upload(a.access_token, op, PNG)).status).toBe(202);
      await verdict(submitted.trace, 'pass');
      await pool.query(`CREATE FUNCTION cs08_fail_avatar_switch() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN IF NEW.avatar_key LIKE 'oss:%' THEN RAISE EXCEPTION 'injected commit failure'; END IF; RETURN NEW; END $$`);
      await pool.query('CREATE TRIGGER cs08_fail_avatar_switch BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION cs08_fail_avatar_switch()');
      await reviews.runOssJobs();
      expect(objects.size).toBe(1);
      expect((await pool.query('SELECT avatar_key FROM users WHERE id=$1', [a.profile.id])).rows[0].avatar_key).toBe(oldKey);
      expect(await json(await poll(a.access_token, op))).toMatchObject({ status: 'processing' });
      await pool.query('DROP TRIGGER cs08_fail_avatar_switch ON users');
      await pool.query('DROP FUNCTION cs08_fail_avatar_switch()');
      await pool.query("UPDATE avatar_oss_jobs SET lease_until=now()-interval '1 second' WHERE user_id=$1 AND operation_id=$2 AND kind='upload'", [a.profile.id, op]);
      const resumed = new AvatarReviewService(app.get(Database), app.get(WechatContentSafety), oss);
      await resumed.runOssJobs();
      expect(put).toHaveBeenCalledTimes(2);
      expect(objects.size).toBe(1);
      expect(await json(await poll(a.access_token, op))).toMatchObject({ status: 'completed', result: { outcome: 'applied' } });
    } finally {
      await pool.query('DROP TRIGGER IF EXISTS cs08_fail_avatar_switch ON users');
      await pool.query('DROP FUNCTION IF EXISTS cs08_fail_avatar_switch()');
      delete process.env.AVATAR_OSS_WRITE_ENABLED;
      put.mockRestore();
    }
  });

  it('keeps the old avatar when OSS remains unavailable past the transfer deadline', async () => {
    const a = await issue('test_a');
    const oldKey = saveAvatar(a.profile.id, PNG, 'image/png');
    await pool.query('UPDATE users SET avatar_key=$2 WHERE id=$1', [a.profile.id, oldKey]);
    const put = jest.spyOn(app.get(AvatarOss), 'put').mockRejectedValue(new Error('OSS timeout'));
    const remove = jest.spyOn(app.get(AvatarOss), 'delete').mockResolvedValue(undefined);
    process.env.AVATAR_OSS_WRITE_ENABLED = 'true';
    try {
      const op = randomUUID();
      expect((await upload(a.access_token, op, PNG)).status).toBe(202);
      await verdict(submitted.trace, 'pass');
      await reviews.runOssJobs();
      expect(await json(await poll(a.access_token, op))).toMatchObject({ status: 'processing' });
      await pool.query("UPDATE avatar_reviews SET expires_at=now()-interval '1 second' WHERE operation_id=$1", [op]);
      await reviews.expirePending();
      expect(await json(await poll(a.access_token, op))).toMatchObject({ result: { outcome: 'not_applied', error: { code: 'CONTENT_CHECK_UNAVAILABLE' } } });
      expect((await pool.query('SELECT avatar_key FROM users WHERE id=$1', [a.profile.id])).rows[0].avatar_key).toBe(oldKey);
      expect(Buffer.from(await (await fetch(base + '/me/avatar', { headers: authHeaders(a.access_token) })).arrayBuffer())).toEqual(PNG);
    } finally {
      delete process.env.AVATAR_OSS_WRITE_ENABLED;
      put.mockRestore(); remove.mockRestore();
    }
  });

  it('does not publish a superseded approved avatar', async () => {
    const a = await issue('test_a');
    const oldKey = saveAvatar(a.profile.id, PNG, 'image/png');
    await pool.query('UPDATE users SET avatar_key=$2 WHERE id=$1', [a.profile.id, oldKey]);
    const objects = new Map<string, Buffer>();
    const oss = app.get(AvatarOss);
    const put = jest.spyOn(oss, 'put').mockImplementation(async (key, bytes) => { objects.set(key, bytes); });
    const remove = jest.spyOn(oss, 'delete').mockImplementation(async key => { objects.delete(key); });
    process.env.AVATAR_OSS_WRITE_ENABLED = 'true';
    try {
      const older = randomUUID();
      expect((await upload(a.access_token, older, PNG)).status).toBe(202);
      await verdict(submitted.trace, 'pass');
      const newer = randomUUID();
      expect((await upload(a.access_token, newer, PNG)).status).toBe(202);
      expect(await json(await poll(a.access_token, older))).toMatchObject({ result: { outcome: 'not_applied' } });
      expect((await pool.query('SELECT avatar_key FROM users WHERE id=$1', [a.profile.id])).rows[0].avatar_key).toBe(oldKey);
      await verdict(submitted.trace, 'pass');
      await reviews.runOssJobs();
      expect(await json(await poll(a.access_token, newer))).toMatchObject({ result: { outcome: 'applied' } });
      expect((await pool.query('SELECT avatar_key FROM users WHERE id=$1', [a.profile.id])).rows[0].avatar_key).toContain(newer);
      expect(objects.size).toBe(1);
    } finally {
      delete process.env.AVATAR_OSS_WRITE_ENABLED;
      put.mockRestore(); remove.mockRestore();
    }
  });
});
