import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Pool } from 'pg';
import { AppModule } from '../src/module';
import { AvatarReviewService } from '../src/avatar-review';
import { AvatarOss } from '../src/avatar-oss';
import { WechatContentSafety } from '../src/wechat-content-safety';

const enabled =
  process.env.DATABASE_URL &&
  process.env.TEST_SESSION_SECRET &&
  process.env.AVATAR_OSS_REAL === 'true' &&
  process.env.AVATAR_OSS_WRITE_ENABLED === 'true' &&
  process.env.AVATAR_OSS_BUCKET &&
  process.env.AVATAR_OSS_ACCESS_KEY_ID &&
  process.env.AVATAR_OSS_ACCESS_KEY_SECRET;

const suite = enabled ? describe : describe.skip;

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP8zwACTGCSAQANHQEDgslx/wAAAABJRU5ErkJggg==',
  'base64',
);

suite('CS-08 real OSS transfer (mock WeChat callback)', () => {
  let app: INestApplication;
  let base: string;
  let pool: Pool;
  let avatarDir: string;
  let reviews: AvatarReviewService;
  let oss: AvatarOss;
  let submitted: { trace: string };
  const secret = process.env.TEST_SESSION_SECRET || '';
  const createdKeys: string[] = [];

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    process.env.WECHAT_APP_ID = 'avatar-local-app';
    process.env.WECHAT_APP_SECRET = 'mock-app-secret';
    process.env.WECHAT_CALLBACK_TOKEN = 'mock-callback-token';
    process.env.WECHAT_CALLBACK_AES_KEY = Buffer.alloc(32).toString('base64').slice(0, -1);
    process.env.WECHAT_AVATAR_MEDIA_ORIGIN = 'https://avatars.example.test';
    avatarDir = mkdtempSync(join(tmpdir(), 'gap-avatars-real-oss-'));
    process.env.AVATAR_DIR = avatarDir;
    pool = new Pool({ connectionString: process.env.DATABASE_URL });
    app = await NestFactory.create(AppModule, { logger: false });
    jest.spyOn(app.get(WechatContentSafety), 'assertTextAllowed').mockResolvedValue(undefined);
    reviews = app.get(AvatarReviewService);
    oss = app.get(AvatarOss);
    jest.spyOn(app.get(WechatContentSafety), 'submitAvatar').mockImplementation(async () => {
      submitted = { trace: randomUUID() };
      return submitted.trace;
    });
    app.setGlobalPrefix('v1');
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address() as { port: number };
    base = `http://127.0.0.1:${address.port}/v1`;
  });

  afterAll(async () => {
    for (const key of createdKeys) {
      try {
        await oss.delete(key);
      } catch {
        /* ignore cleanup errors */
      }
    }
    await app?.close();
    await pool?.end();
    try {
      rmSync(avatarDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  });

  async function issue(identity: string) {
    const response = await fetch(`${base}/auth/test-session`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-test-session-secret': secret },
      body: JSON.stringify({ test_identity: identity }),
    });
    expect(response.status).toBe(200);
    const session = (await response.json()) as { access_token: string; profile: { id: string } };
    await pool.query('UPDATE users SET wechat_openid=$2 WHERE id=$1', [session.profile.id, 'local-avatar-' + identity]);
    return session;
  }

  it('uploads, approves via callback, transfers to real OSS, then reads and cleans up', async () => {
    const a = await issue('test_a');
    const b = await issue('test_b');
    const op = randomUUID();
    const form = new FormData();
    form.append('file', new Blob([PNG], { type: 'image/png' }), 'a.png');
    const upload = await fetch(`${base}/me/avatar`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${a.access_token}`,
        'operation-id': op,
        'x-avatar-review': 'async-v1',
      },
      body: form,
    });
    expect(upload.status).toBe(202);

    await reviews.callback({
      Event: 'wxa_media_check',
      appid: process.env.WECHAT_APP_ID,
      version: 2,
      trace_id: submitted.trace,
      errcode: 0,
      result: { suggest: 'pass' },
    });

    const jobs = await pool.query(
      "SELECT object_key FROM avatar_oss_jobs WHERE operation_id=$1 AND kind='upload'",
      [op],
    );
    expect(jobs.rowCount).toBe(1);
    const objectKey = jobs.rows[0].object_key as string;
    createdKeys.push(objectKey);

    let poll = await (await fetch(`${base}/operations/${op}`, { headers: { authorization: `Bearer ${a.access_token}` } })).json();
    expect(poll).toMatchObject({ status: 'processing' });

    await reviews.runOssJobs();

    poll = await (await fetch(`${base}/operations/${op}`, { headers: { authorization: `Bearer ${a.access_token}` } })).json();
    expect(poll).toMatchObject({ status: 'completed', result: { outcome: 'applied' } });

    const keyRow = await pool.query('SELECT avatar_key FROM users WHERE id=$1', [a.profile.id]);
    expect(keyRow.rows[0].avatar_key).toBe(`oss:${objectKey}`);

    const opened = await oss.open(`oss:${objectKey}`);
    const chunks: Buffer[] = [];
    for await (const chunk of opened.stream as Readable) chunks.push(Buffer.from(chunk));
    const stored = Buffer.concat(chunks);
    // normalize-avatar may rewrite bytes; require a non-empty PNG signature from real OSS.
    expect(stored.length).toBeGreaterThan(32);
    expect(stored.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(true);

    const self = await fetch(`${base}/me/avatar`, { headers: { authorization: `Bearer ${a.access_token}` } });
    expect(self.status).toBe(200);
    const selfBytes = Buffer.from(await self.arrayBuffer());
    expect(selfBytes.equals(stored)).toBe(true);

    const other = await fetch(`${base}/me/avatar`, { headers: { authorization: `Bearer ${b.access_token}` } });
    expect(other.status).toBe(404);

    const clearId = randomUUID();
    const cleared = await fetch(`${base}/me/avatar`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${a.access_token}`, 'operation-id': clearId },
    });
    expect(cleared.status).toBe(200);
    await reviews.runOssJobs();

    await expect(oss.open(`oss:${objectKey}`)).rejects.toBeTruthy();
    createdKeys.length = 0;
  }, 60000);
});
