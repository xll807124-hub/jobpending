import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import {
  Body, CanActivate, ConflictException, Controller, ExecutionContext, Get, Header, HttpCode, Injectable, Logger,
  NotFoundException, OnModuleDestroy, OnModuleInit, Param, Post, Query, Res,
  ServiceUnavailableException, UnauthorizedException, UnprocessableEntityException,
} from '@nestjs/common';
import type { Response } from 'express';
import type { PoolClient } from 'pg';
import { AVATAR_MAX_BYTES, removeAvatarFile } from './avatar-storage';
import { AvatarOss, isOssReference, ossEnabled, ossKey, ossReference } from './avatar-oss';
import { Database } from './database';
import { callbackConfig, decodeWechatCallback, verifyCallbackChallenge } from './wechat-callback';
import { readWechatCredentials, WechatContentSafety } from './wechat-content-safety';
import type { SessionPrincipal } from './auth';

const messages = {
  CONTENT_VIOLATION: '您发布的内容含违规信息',
  CONTENT_REVIEW_REQUIRED: '内容暂未通过审核，请修改后重试',
  CONTENT_CHECK_UNAVAILABLE: '内容检测暂不可用，请稍后重试',
  AVATAR_REVIEW_SUPERSEDED: '本次头像审核已失效',
};
type FailureCode = keyof typeof messages;
type ReviewRow = { user_id: string; operation_id: string; expires_at: Date; approved_at: Date | null; image: Buffer | null };
type User = { avatar_key: string | null; display_name: string; deleted_at: Date | null };
type Op = { method: string; path: string; request_hash: string; status: string; result: object | null; created_at: Date; updated_at: Date };
export type AvatarUpload = { buffer: Buffer; mimetype: string; size: number };

const photoPath = '/me/avatar';
const columns = 'method,path,request_hash,status,result,created_at,updated_at';
const sha256 = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
const failure = (code: FailureCode) => ({ code, message: messages[code] });
const unavailable = () => new ServiceUnavailableException(failure('CONTENT_CHECK_UNAVAILABLE'));

function normalizeAvatar(buffer: Buffer): Promise<Buffer> {
  return new Promise((done, fail) => {
    const child = execFile(process.env.AVATAR_PYTHON || 'python',
      [resolve(__dirname, '../scripts/normalize-avatar.py')],
      { encoding: 'buffer', timeout: 4000, maxBuffer: AVATAR_MAX_BYTES, windowsHide: true }, (error, output) => {
        if (!error && output.length) done(output);
        else if (error?.code === 2) fail(new UnprocessableEntityException({ code: 'VALIDATION_FAILED', message: 'Invalid avatar image' }));
        else fail(unavailable());
      });
    child.stdin?.on('error', () => { /* execFile callback handles child failure */ });
    child.stdin?.end(buffer);
  });
}

function mediaAddress(ticket: string): URL {
  try {
    const base = new URL(process.env.WECHAT_AVATAR_MEDIA_ORIGIN || '');
    if (base.protocol !== 'https:' || base.username || base.password || base.pathname !== '/' || base.search || base.hash) throw unavailable();
    return new URL('/v1/wechat/avatar-media/' + ticket, base);
  } catch {
    throw unavailable();
  }
}

export function avatarReviewView(userId: string, id: string, op: Pick<Op, 'status' | 'result' | 'created_at' | 'updated_at'>) {
  const pending = op.status === 'processing';
  return {
    id, status: pending ? 'processing' as const : 'completed' as const,
    operation_kind: 'avatar_review' as const, resource_type: 'profile' as const, resource_id: userId,
    business_effective_at: (pending ? op.created_at : op.updated_at).toISOString(),
    message: pending ? '头像审核中' : '头像审核已结束',
    result: pending ? null : op.result,
  };
}

@Injectable()
export class AvatarReviewService implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private sweeping = false;
  private readonly logger = new Logger(AvatarReviewService.name);

  constructor(private readonly db: Database, private readonly wechat: WechatContentSafety, private readonly oss: AvatarOss) {}

  onModuleInit(): void {
    if (process.env.NODE_ENV === 'test') return;
    this.timer = setInterval(() => {
      if (this.sweeping || process.env.RECOVERY_MODE === 'true') return;
      this.sweeping = true;
      void this.expirePending().then(() => this.runOssJobs()).catch(() => this.logger.warn('Avatar review or OSS sweep failed'))
        .finally(() => { this.sweeping = false; });
    }, 30000);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.timer);
  }

  private assertOperation(op: Op, hash: string): void {
    if (op.method !== 'POST' || op.path !== photoPath || op.request_hash !== hash) {
      throw new ConflictException({ code: 'OPERATION_ID_CONFLICT', message: 'Operation-Id already used' });
    }
  }

  async submit(user: SessionPrincipal, id: string, file: AvatarUpload | undefined) {
    if (!file || !Buffer.isBuffer(file.buffer) || file.size !== file.buffer.length ||
        file.size < 1 || file.size > AVATAR_MAX_BYTES || !['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype)) {
      throw new UnprocessableEntityException({ code: 'VALIDATION_FAILED', message: 'Avatar must be JPEG, PNG or WebP and at most 2 MB' });
    }
    const hash = sha256('avatar-review:' + sha256(file.buffer));
    const args = [user.id, id];
    const prior = (await this.db.query<Op>('SELECT ' + columns + ' FROM operations WHERE user_id=$1 AND id=$2', args)).rows[0];
    if (prior) {
      this.assertOperation(prior, hash);
      return (await this.operation(user.id, id)) ?? avatarReviewView(user.id, id, prior);
    }

    const config = callbackConfig();
    if (!config || !readWechatCredentials() || !user.wechat_openid) throw unavailable();
    const ticket = randomBytes(32).toString('base64url');
    const url = mediaAddress(ticket);
    const image = await normalizeAvatar(file.buffer);
    const accepted = await this.db.transaction(async client => {
      const inserted = await client.query<Op>(
        "INSERT INTO operations(user_id,id,method,path,request_hash,status) VALUES($1,$2,'POST','/me/avatar',$3,'processing') ON CONFLICT(user_id,id) DO NOTHING RETURNING " + columns,
        [...args, hash],
      );
      if (!inserted.rowCount) {
        const existing = (await client.query<Op>('SELECT ' + columns + ' FROM operations WHERE user_id=$1 AND id=$2', args)).rows[0];
        this.assertOperation(existing, hash);
        return { fresh: false, op: existing };
      }
      const account = await this.lockUser(client, user.id);
      if (!account || account.deleted_at) {
        throw new UnauthorizedException({ code: 'UNAUTHENTICATED', message: 'Authentication required' });
      }
      await this.supersede(client, user.id);
      await client.query(
        "INSERT INTO avatar_reviews(user_id,operation_id,app_id,fetch_hash,image,expires_at) VALUES($1,$2,$3,$4,$5,clock_timestamp()+interval '35 minutes')",
        [...args, config.appId, sha256(ticket), image],
      );
      return { fresh: true, op: inserted.rows[0] };
    });
    if (!accepted.fresh) return (await this.operation(user.id, id)) ?? avatarReviewView(user.id, id, accepted.op);
    try {
      const trace = await this.wechat.submitAvatar(config.appId, user.wechat_openid, url.toString());
      await this.db.query('UPDATE avatar_reviews SET trace_id=$3 WHERE user_id=$1 AND operation_id=$2', [...args, trace]);
    } catch {
      await this.finish(user.id, id, 'CONTENT_CHECK_UNAVAILABLE');
      throw unavailable();
    }
    return avatarReviewView(user.id, id, accepted.op);
  }

  private async lockUser(client: PoolClient, id: string): Promise<User | undefined> {
    const result = await client.query<User>('SELECT avatar_key,display_name,deleted_at FROM users WHERE id=$1 FOR UPDATE', [id]);
    return result.rows[0];
  }

  async supersede(client: PoolClient, userId: string): Promise<void> {
    const pending = (await client.query<ReviewRow>('SELECT user_id,operation_id,expires_at FROM avatar_reviews WHERE user_id=$1 AND image IS NOT NULL', [userId])).rows[0];
    if (!pending) return;
    const code = this.expired(pending) ? 'CONTENT_CHECK_UNAVAILABLE' : 'AVATAR_REVIEW_SUPERSEDED';
    await this.complete(client, userId, pending.operation_id, { outcome: 'not_applied', error: failure(code) });
  }

  private expired(review: ReviewRow): boolean {
    return review.expires_at.getTime() <= Date.now();
  }

  private async complete(client: PoolClient, userId: string, id: string, result: object): Promise<void> {
    await client.query('UPDATE avatar_reviews SET image=NULL,fetch_hash=NULL WHERE user_id=$1 AND operation_id=$2', [userId, id]);
    await client.query("UPDATE operations SET status='completed',result=$3,updated_at=clock_timestamp() WHERE user_id=$1 AND id=$2", [userId, id, JSON.stringify(result)]);
  }

  private async finish(userId: string, id: string, verdict: FailureCode | 'pass' | 'expired'): Promise<void> {
    const previous = await this.db.transaction(async client => {
      const user = await this.lockUser(client, userId);
      if (!user) return null;
      const review = (await client.query<ReviewRow>(
        'SELECT user_id,operation_id,expires_at,approved_at,image FROM avatar_reviews WHERE user_id=$1 AND operation_id=$2', [userId, id],
      )).rows[0];
      if (!review?.image || (verdict === 'expired' && !this.expired(review))) return null;
      if (review.approved_at) return null;
      const outcome = this.expired(review) || verdict === 'expired' ? 'CONTENT_CHECK_UNAVAILABLE'
        : user.deleted_at ? 'AVATAR_REVIEW_SUPERSEDED' : verdict;
      if (outcome !== 'pass') {
        await this.complete(client, userId, id, { outcome: 'not_applied', error: failure(outcome) });
        return null;
      }
      if (ossEnabled()) {
        const key = ossKey(userId, id);
        await client.query("UPDATE avatar_reviews SET approved_at=clock_timestamp(),expires_at=clock_timestamp()+interval '5 minutes',fetch_hash=NULL WHERE user_id=$1 AND operation_id=$2", [userId, id]);
        await client.query("INSERT INTO avatar_oss_jobs(user_id,operation_id,kind,object_key,deadline_at) VALUES($1,$2,'upload',$3,clock_timestamp()+interval '5 minutes') ON CONFLICT DO NOTHING", [userId, id, key]);
        return null;
      }
      await client.query('UPDATE users SET avatar_key=$2,avatar_review_image=$3,updated_at=now() WHERE id=$1', [userId, 'review:' + id, review.image]);
      await this.complete(client, userId, id, {
        outcome: 'applied', profile: { id: userId, display_name: user.display_name, avatar_url: '/v1/me/avatar' },
      });
      return user.avatar_key;
    });
    removeAvatarFile(previous);
  }

  async operation(userId: string, id: string) {
    const args = [userId, id];
    const select = 'SELECT o.method,o.path,o.request_hash,o.status,o.result,o.created_at,o.updated_at,r.expires_at FROM operations o JOIN avatar_reviews r ON r.user_id=o.user_id AND r.operation_id=o.id WHERE o.user_id=$1 AND o.id=$2';
    let op = (await this.db.query<Op & { expires_at: Date }>(select, args)).rows[0];
    if (!op) return null;
    if (op.status === 'processing' && op.expires_at.getTime() <= Date.now()) {
      if ((await this.db.query<{ approved_at: Date | null }>('SELECT approved_at FROM avatar_reviews WHERE user_id=$1 AND operation_id=$2', args)).rows[0]?.approved_at) {
        await this.failUpload(userId, id);
      } else await this.finish(userId, id, 'expired');
      op = (await this.db.query<Op & { expires_at: Date }>(select, args)).rows[0];
      if (!op) return null;
    }
    return avatarReviewView(userId, id, op);
  }

  async expirePending(): Promise<void> {
    const expired = await this.db.query<ReviewRow>('SELECT user_id,operation_id,approved_at FROM avatar_reviews WHERE image IS NOT NULL AND expires_at<=clock_timestamp() ORDER BY expires_at LIMIT 100');
    for (const review of expired.rows) {
      if (review.approved_at) await this.failUpload(review.user_id, review.operation_id);
      else await this.finish(review.user_id, review.operation_id, 'expired');
    }
  }

  async queueDelete(client: PoolClient, userId: string, operationId: string, reference: string | null): Promise<void> {
    if (!isOssReference(reference)) return;
    await client.query("INSERT INTO avatar_oss_jobs(user_id,operation_id,kind,object_key) VALUES($1,$2,'delete',$3) ON CONFLICT DO NOTHING", [userId, operationId, reference.slice(4)]);
  }

  private async failUpload(userId: string, id: string): Promise<void> {
    await this.db.transaction(async client => {
      const user = await this.lockUser(client, userId);
      if (!user) return;
      const review = (await client.query<ReviewRow>('SELECT user_id,operation_id,expires_at,approved_at,image FROM avatar_reviews WHERE user_id=$1 AND operation_id=$2', [userId, id])).rows[0];
      if (!review?.image || !review.approved_at || !this.expired(review)) return;
      await this.complete(client, userId, id, { outcome: 'not_applied', error: failure('CONTENT_CHECK_UNAVAILABLE') });
      await this.queueDelete(client, userId, id, ossReference(ossKey(userId, id)));
    });
  }

  async runOssJobs(): Promise<void> {
    if (process.env.RECOVERY_MODE === 'true') return;
    type Job = { user_id: string; operation_id: string; kind: 'upload' | 'delete'; object_key: string; deadline_at: Date | null };
    for (let count = 0; count < 20; count++) {
      const job = (await this.db.query<Job>(`UPDATE avatar_oss_jobs SET state='leased',lease_until=clock_timestamp()+interval '1 minute',attempts=attempts+1
        WHERE (user_id,operation_id,kind,object_key) IN (SELECT user_id,operation_id,kind,object_key FROM avatar_oss_jobs
          WHERE state='pending' OR (state='leased' AND lease_until<clock_timestamp()) ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED)
        RETURNING user_id,operation_id,kind,object_key,deadline_at`)).rows[0];
      if (!job) break;
      try {
        if (job.kind === 'upload') await this.uploadJob(job);
        else await this.deleteJob(job);
      } catch {
        await this.db.query("UPDATE avatar_oss_jobs SET state='leased',lease_until=clock_timestamp()+interval '30 seconds' WHERE user_id=$1 AND operation_id=$2 AND kind=$3 AND object_key=$4 AND state='leased'", [job.user_id, job.operation_id, job.kind, job.object_key]);
      }
    }
  }

  private async uploadJob(job: { user_id: string; operation_id: string; object_key: string; deadline_at: Date | null }): Promise<void> {
    const args = [job.user_id, job.operation_id];
    if (job.deadline_at && job.deadline_at.getTime() <= Date.now()) {
      await this.failUpload(job.user_id, job.operation_id);
      return;
    }
    const review = (await this.db.query<ReviewRow>('SELECT user_id,operation_id,expires_at,approved_at,image FROM avatar_reviews WHERE user_id=$1 AND operation_id=$2', args)).rows[0];
    if (!review?.image || !review.approved_at) {
      await this.db.transaction(async client => {
        await this.lockUser(client, job.user_id);
        await this.queueDelete(client, job.user_id, job.operation_id, ossReference(job.object_key));
        await client.query("UPDATE avatar_oss_jobs SET state='done' WHERE user_id=$1 AND operation_id=$2 AND kind='upload'", args);
      });
      return;
    }
    await this.oss.put(job.object_key, review.image);
    const previous = await this.db.transaction(async client => {
      const user = await this.lockUser(client, job.user_id);
      const current = (await client.query<ReviewRow>('SELECT user_id,operation_id,expires_at,approved_at,image FROM avatar_reviews WHERE user_id=$1 AND operation_id=$2', args)).rows[0];
      if (!user || user.deleted_at || !current?.image || !current.approved_at || this.expired(current)) {
        await this.queueDelete(client, job.user_id, job.operation_id, ossReference(job.object_key));
        await client.query("UPDATE avatar_oss_jobs SET state='done' WHERE user_id=$1 AND operation_id=$2 AND kind='upload'", args);
        return null;
      }
      await client.query('UPDATE users SET avatar_key=$2,avatar_review_image=NULL,updated_at=clock_timestamp() WHERE id=$1', [job.user_id, ossReference(job.object_key)]);
      await this.complete(client, job.user_id, job.operation_id, {
        outcome: 'applied', profile: { id: job.user_id, display_name: user.display_name, avatar_url: '/v1/me/avatar' },
      });
      await this.queueDelete(client, job.user_id, job.operation_id, user.avatar_key);
      await client.query("UPDATE avatar_oss_jobs SET state='done' WHERE user_id=$1 AND operation_id=$2 AND kind='upload'", args);
      return user.avatar_key;
    });
    removeAvatarFile(previous);
  }

  private async deleteJob(job: { user_id: string; operation_id: string; object_key: string }): Promise<void> {
    await this.db.transaction(async client => {
      const current = await this.lockUser(client, job.user_id);
      const active = await client.query('SELECT 1 FROM avatar_oss_jobs WHERE object_key=$1 AND kind=$2 AND state<>$3 LIMIT 1', [job.object_key, 'upload', 'done']);
      if (current?.avatar_key === ossReference(job.object_key) || active.rowCount) {
        await client.query("UPDATE avatar_oss_jobs SET state='leased',lease_until=clock_timestamp()+interval '1 minute' WHERE user_id=$1 AND operation_id=$2 AND kind='delete' AND object_key=$3", [job.user_id, job.operation_id, job.object_key]);
        return;
      }
      await this.oss.delete(job.object_key);
      await client.query("UPDATE avatar_oss_jobs SET state='done' WHERE user_id=$1 AND operation_id=$2 AND kind='delete' AND object_key=$3", [job.user_id, job.operation_id, job.object_key]);
    });
  }

  /** Manual reconciliation after a backup restore; only objects older than one hour are candidates. */
  async reconcileOrphans(): Promise<{ scanned: number; removed: number }> {
    if (process.env.RECOVERY_MODE === 'true') throw unavailable();
    let scanned = 0;
    let removed = 0;
    let token: string | undefined;
    do {
      const page = await this.oss.list(token);
      for (const object of page.objects) {
        scanned++;
        const match = /^avatars\/([0-9a-f-]{36})\/[0-9a-f-]{36}\.png$/.exec(object.name);
        if (!match || Date.now() - new Date(object.lastModified).getTime() < 60 * 60 * 1000) continue;
        const deleted = await this.db.transaction(async client => {
          const user = await this.lockUser(client, match[1]);
          const active = await client.query('SELECT 1 FROM avatar_oss_jobs WHERE object_key=$1 AND kind=$2 AND state<>$3 LIMIT 1', [object.name, 'upload', 'done']);
          if (user?.avatar_key === ossReference(object.name) || active.rowCount) return false;
          await this.oss.delete(object.name);
          return true;
        });
        if (deleted) removed++;
      }
      token = page.nextContinuationToken || undefined;
    } while (token);
    return { scanned, removed };
  }

  async media(ticket: string): Promise<Buffer> {
    if (!/^[A-Za-z0-9_-]{43}$/.test(ticket)) throw new NotFoundException();
    const result = await this.db.query<{ image: Buffer }>('SELECT image FROM avatar_reviews WHERE fetch_hash=$1 AND expires_at>clock_timestamp()', [sha256(ticket)]);
    if (!result.rows[0]?.image) throw new NotFoundException();
    return result.rows[0].image;
  }

  async callback(payload: Record<string, unknown>): Promise<void> {
    if (payload.Event !== 'wxa_media_check') return;
    if (payload.appid !== process.env.WECHAT_APP_ID?.trim() || payload.version !== 2 ||
        typeof payload.trace_id !== 'string' || !payload.trace_id || payload.trace_id.length > 128) {
      throw new UnauthorizedException({ code: 'UNAUTHENTICATED', message: 'Invalid WeChat callback' });
    }
    const record = (await this.db.query<ReviewRow>(
      'SELECT user_id,operation_id FROM avatar_reviews WHERE app_id=$1 AND trace_id=$2', [payload.appid, payload.trace_id],
    )).rows[0];
    // The callback can reach us before the create response binds the trace.
    if (!record) throw unavailable();
    const suggest = (payload.result as { suggest?: unknown } | null)?.suggest;
    const verdict = payload.errcode === 87014 || (payload.errcode === 0 && suggest === 'risky') ? 'CONTENT_VIOLATION'
      : payload.errcode === 0 && suggest === 'review' ? 'CONTENT_REVIEW_REQUIRED'
      : payload.errcode === 0 && suggest === 'pass' ? 'pass' : 'CONTENT_CHECK_UNAVAILABLE';
    await this.finish(record.user_id, record.operation_id, verdict);
  }
}

@Injectable()
export class AvatarReviewCapability implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    if (context.switchToHttp().getRequest().headers['x-avatar-review'] !== 'async-v1') {
      throw new ConflictException({ code: 'CLIENT_UPGRADE_REQUIRED', message: '请更新小程序后再上传头像' });
    }
    return true;
  }
}

@Controller('wechat')
export class AvatarReviewController {
  constructor(private readonly reviews: AvatarReviewService) {}

  @Get('avatar-media/:ticket')
  async media(@Param('ticket') ticket: string, @Res() response: Response): Promise<void> {
    const bytes = await this.reviews.media(ticket);
    response.set({ 'Content-Type': 'image/png', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' }).send(bytes);
  }

  @Get('avatar-review-callback')
  @Header('Content-Type', 'text/plain')
  verify(@Query() query: Parameters<typeof verifyCallbackChallenge>[0]): string {
    return verifyCallbackChallenge(query);
  }

  @Post('avatar-review-callback')
  @HttpCode(200)
  @Header('Content-Type', 'text/plain')
  async callback(@Query() query: Parameters<typeof decodeWechatCallback>[0], @Body() body: unknown): Promise<string> {
    await this.reviews.callback(decodeWechatCallback(query, body));
    return 'success';
  }
}
