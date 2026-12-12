import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  ConflictException,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Injectable,
  NotFoundException,
  Patch,
  Post,
  Body,
  Res,
  ServiceUnavailableException,
  UnauthorizedException,
  UnprocessableEntityException,
  UploadedFile,
  UseFilters,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import type { Response } from 'express';
import { Database } from './database';
import { AVATAR_MAX_BYTES, openAvatarStream, removeAvatarFile } from './avatar-storage';
import { MulterValidationFilter } from './multer-validation.filter';
import { AvatarReviewCapability, AvatarReviewService, type AvatarUpload } from './avatar-review';
import { AvatarOss, isOssReference } from './avatar-oss';
import { readWechatCredentials, WechatContentSafety } from './wechat-content-safety';

type Profile = { id: string; display_name: string; avatar_url: string | null };
type SessionResult = { access_token: string; expires_at: string; profile: Profile };
type UserRow = { id: string; display_name: string; avatar_key: string | null };
type UserIdentity = UserRow & { test_identity: string | null; wechat_openid: string | null };
export type SessionPrincipal = UserRow & { session_id: string; wechat_openid: string | null };
type WechatExchange = { openid?: string; errcode?: number; errmsg?: string; session_key?: string };
type CancelledAccount = { id: string; cancelled: true };

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DEFAULT_WECHAT_ENDPOINT = 'https://api.weixin.qq.com/sns/jscode2session';
const AVATAR_URL = '/v1/me/avatar';

function error(code: string, message: string): { code: string; message: string } {
  return { code, message };
}
function validBody(body: unknown, keys: string[]): body is Record<string, unknown> {
  return !!body && typeof body === 'object' && !Array.isArray(body) && Object.keys(body).every(k => keys.includes(k));
}
function toProfile(row: UserRow): Profile {
  return { id: row.id, display_name: row.display_name, avatar_url: row.avatar_key ? AVATAR_URL : null };
}
function defaultDisplayName(testIdentity: string | null): string {
  if (testIdentity === 'test_a') return '测试账号 A';
  if (testIdentity === 'test_b') return '测试账号 B';
  return '微信用户';
}
function requireOperationId(operationId: string | undefined): string {
  if (!operationId || !uuid.test(operationId)) {
    throw new UnprocessableEntityException(error('VALIDATION_FAILED', 'Operation-Id must be UUID'));
  }
  return operationId;
}

@Injectable()
export class AuthService {
  constructor(private readonly db: Database, private readonly contentSafety: WechatContentSafety, private readonly avatarReviews: AvatarReviewService, private readonly avatarOss: AvatarOss) {}

  /** Gate secret for development/test session issuance only. */
  private testGateSecret(): Buffer {
    const value = process.env.TEST_SESSION_SECRET;
    if (!value || Buffer.byteLength(value) < 32) {
      throw new NotFoundException(error('RESOURCE_NOT_FOUND', 'Resource not found'));
    }
    return Buffer.from(value);
  }

  /**
   * HMAC key for all opaque session tokens (test + WeChat).
   * Prefer SESSION_HMAC_SECRET; development/test may fall back to TEST_SESSION_SECRET.
   */
  private sessionHmacSecret(): Buffer {
    const primary = process.env.SESSION_HMAC_SECRET;
    if (primary && Buffer.byteLength(primary) >= 32) return Buffer.from(primary);
    const fallback = process.env.TEST_SESSION_SECRET;
    if (['development', 'test'].includes(process.env.NODE_ENV || '') && fallback && Buffer.byteLength(fallback) >= 32) {
      return Buffer.from(fallback);
    }
    throw new ServiceUnavailableException(error('WECHAT_AUTH_UNAVAILABLE', 'Session signing is unavailable'));
  }

  private tokenHash(token: string): string {
    return createHmac('sha256', this.sessionHmacSecret()).update(token).digest('hex');
  }

  private async issueSession(user: UserRow): Promise<SessionResult> {
    const token = randomBytes(32).toString('base64url');
    const tokenHash = this.tokenHash(token);
    const session = await this.db.query<{ expires_at: Date }>(
      `INSERT INTO sessions(user_id,token_hash,expires_at) VALUES($1,$2,now()+interval '24 hours') RETURNING expires_at`,
      [user.id, tokenHash],
    );
    return { access_token: token, expires_at: session.rows[0].expires_at.toISOString(), profile: toProfile(user) };
  }

  async issueTestSession(body: unknown, gate: string | undefined): Promise<SessionResult> {
    if (!['development', 'test'].includes(process.env.NODE_ENV || '') || !gate) {
      throw new NotFoundException(error('RESOURCE_NOT_FOUND', 'Resource not found'));
    }
    const expected = this.testGateSecret();
    const received = Buffer.from(gate);
    if (received.length !== expected.length || !timingSafeEqual(received, expected)) {
      throw new NotFoundException(error('RESOURCE_NOT_FOUND', 'Resource not found'));
    }
    if (!validBody(body, ['test_identity']) || !['test_a', 'test_b'].includes(String(body.test_identity))) {
      throw new UnprocessableEntityException(error('VALIDATION_FAILED', 'Invalid test identity'));
    }
    const identity = body.test_identity as string;
    const user = await this.db.transaction(async client => {
      const result = await client.query<UserRow>(
        `INSERT INTO users(test_identity,display_name) VALUES($1,$2)
         ON CONFLICT(test_identity) DO UPDATE SET test_identity=EXCLUDED.test_identity
         RETURNING id,display_name,avatar_key`,
        [identity, identity === 'test_a' ? '测试账号 A' : '测试账号 B'],
      );
      return result.rows[0];
    });
    return this.issueSession(user);
  }

  private wechatCredentials(): { appId: string; secret: string } {
    const credentials = readWechatCredentials();
    if (!credentials) {
      throw new ServiceUnavailableException(error('WECHAT_AUTH_UNAVAILABLE', 'WeChat login is unavailable'));
    }
    return credentials;
  }

  private wechatEndpoint(): string {
    const override = process.env.WECHAT_CODE_EXCHANGE_URL?.trim();
    if (override) {
      if (!['development', 'test'].includes(process.env.NODE_ENV || '')) {
        throw new ServiceUnavailableException(error('WECHAT_AUTH_UNAVAILABLE', 'WeChat login is unavailable'));
      }
      return override;
    }
    return DEFAULT_WECHAT_ENDPOINT;
  }

  private async exchangeWechatCode(code: string): Promise<string> {
    const { appId, secret } = this.wechatCredentials();
    const endpoint = new URL(this.wechatEndpoint());
    endpoint.searchParams.set('appid', appId);
    endpoint.searchParams.set('secret', secret);
    endpoint.searchParams.set('js_code', code);
    endpoint.searchParams.set('grant_type', 'authorization_code');
    let payload: WechatExchange;
    try {
      const response = await fetch(endpoint, { method: 'GET' });
      payload = (await response.json()) as WechatExchange;
    } catch {
      throw new ServiceUnavailableException(error('WECHAT_AUTH_UNAVAILABLE', 'WeChat login is unavailable'));
    }
    if (payload.errcode && payload.errcode !== 0) {
      throw new UnauthorizedException(error('UNAUTHENTICATED', 'WeChat login failed'));
    }
    const openid = typeof payload.openid === 'string' ? payload.openid.trim() : '';
    if (!openid || openid.length > 128) {
      throw new UnauthorizedException(error('UNAUTHENTICATED', 'WeChat login failed'));
    }
    return openid;
  }

  async issueWechatSession(body: unknown): Promise<SessionResult> {
    if (!validBody(body, ['code']) || typeof body.code !== 'string') {
      throw new UnprocessableEntityException(error('VALIDATION_FAILED', 'Invalid WeChat code'));
    }
    const code = body.code.trim();
    if (!code || code.length > 1024) {
      throw new UnprocessableEntityException(error('VALIDATION_FAILED', 'Invalid WeChat code'));
    }
    const openid = await this.exchangeWechatCode(code);
    const user = await this.db.transaction(async client => {
      const result = await client.query<UserRow>(
        `INSERT INTO users(wechat_openid,display_name) VALUES($1,$2)
         ON CONFLICT(wechat_openid) DO UPDATE SET wechat_openid=EXCLUDED.wechat_openid
         RETURNING id,display_name,avatar_key`,
        [openid, '微信用户'],
      );
      return result.rows[0];
    });
    return this.issueSession(user);
  }

  async requireSession(authorization: string | undefined): Promise<SessionPrincipal> {
    const match = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(authorization || '');
    if (!match) throw new UnauthorizedException(error('UNAUTHENTICATED', 'Authentication required'));
    let tokenHash: string;
    try {
      tokenHash = this.tokenHash(match[1]);
    } catch {
      throw new UnauthorizedException(error('UNAUTHENTICATED', 'Authentication required'));
    }
    const result = await this.db.query<SessionPrincipal>(
      `SELECT u.id,u.display_name,u.avatar_key,u.wechat_openid,s.id AS session_id
       FROM sessions s JOIN users u ON u.id=s.user_id
       WHERE s.token_hash=$1 AND s.expires_at>now() AND u.deleted_at IS NULL`,
      [tokenHash],
    );
    if (!result.rowCount) throw new UnauthorizedException(error('UNAUTHENTICATED', 'Authentication required'));
    return result.rows[0];
  }

  async requireUser(authorization: string | undefined): Promise<UserRow> {
    const { id, display_name, avatar_key } = await this.requireSession(authorization);
    return { id, display_name, avatar_key };
  }

  async getProfile(authorization: string | undefined): Promise<Profile> {
    return toProfile(await this.requireUser(authorization));
  }

  private assertProfileOperation(operation: { method: string; path: string; request_hash: string }, hash: string): void {
    if (operation.method !== 'PATCH' || operation.path !== '/me' || operation.request_hash !== hash) {
      throw new ConflictException(error('OPERATION_ID_CONFLICT', 'Operation-Id already used'));
    }
  }

  async updateProfile(user: SessionPrincipal, body: unknown, operationIdHeader: string | undefined): Promise<Profile> {
    const operationId = requireOperationId(operationIdHeader);
    if (!validBody(body, ['display_name']) || typeof body.display_name !== 'string') {
      throw new UnprocessableEntityException(error('VALIDATION_FAILED', 'Invalid display name'));
    }
    const name = body.display_name.trim();
    if (!name || [...name].length > 80) {
      throw new UnprocessableEntityException(error('VALIDATION_FAILED', 'Invalid display name'));
    }
    const hash = createHash('sha256').update(JSON.stringify({ display_name: name })).digest('hex');
    type ProfileOperation = { method: string; path: string; request_hash: string; status: string; result: Profile | null };
    const selectOperation = 'SELECT method,path,request_hash,status,result FROM operations WHERE user_id=$1 AND id=$2';
    const operationKey = [user.id, operationId];
    const prior = (await this.db.query<ProfileOperation>(selectOperation, operationKey)).rows[0];
    if (prior) {
      this.assertProfileOperation(prior, hash);
      if (prior.status === 'completed' && prior.result) return this.normalizeStoredProfile(prior.result, user.id);
    }
    // Keep the database connection free while waiting for WeChat.
    await this.contentSafety.assertTextAllowed(user.wechat_openid, name, 1);
    return this.db.transaction(async client => {
      await client.query(
        `INSERT INTO operations(user_id,id,method,path,request_hash,status)
         VALUES($1,$2,'PATCH','/me',$3,'processing') ON CONFLICT(user_id,id) DO NOTHING`,
        [user.id, operationId, hash],
      );
      const existing = await client.query<ProfileOperation>(selectOperation + ' FOR UPDATE', operationKey);
      const operation = existing.rows[0];
      this.assertProfileOperation(operation, hash);
      if (operation.status === 'completed' && operation.result) return this.normalizeStoredProfile(operation.result, user.id);
      const updated = await client.query<UserRow>(
        'UPDATE users SET display_name=$1,updated_at=now() WHERE id=$2 AND deleted_at IS NULL RETURNING id,display_name,avatar_key',
        [name, user.id],
      );
      if (!updated.rowCount) throw new UnauthorizedException(error('UNAUTHENTICATED', 'Authentication required'));
      const profile = toProfile(updated.rows[0]);
      await client.query(`UPDATE operations SET status='completed',result=$3,updated_at=now() WHERE user_id=$1 AND id=$2`, [
        user.id,
        operationId,
        JSON.stringify(profile),
      ]);
      return profile;
    });
  }

  async resetDisplayName(user: UserRow, operationIdHeader: string | undefined): Promise<Profile> {
    const operationId = requireOperationId(operationIdHeader);
    const hash = createHash('sha256').update('reset-display-name').digest('hex');
    return this.db.transaction(async client => {
      await client.query(
        `INSERT INTO operations(user_id,id,method,path,request_hash,status)
         VALUES($1,$2,'DELETE','/me/display-name',$3,'processing') ON CONFLICT(user_id,id) DO NOTHING`,
        [user.id, operationId, hash],
      );
      const existing = await client.query<{ method: string; path: string; request_hash: string; status: string; result: Profile | null }>(
        'SELECT method,path,request_hash,status,result FROM operations WHERE user_id=$1 AND id=$2 FOR UPDATE',
        [user.id, operationId],
      );
      const operation = existing.rows[0];
      if (operation.method !== 'DELETE' || operation.path !== '/me/display-name' || operation.request_hash !== hash) {
        throw new ConflictException(error('OPERATION_ID_CONFLICT', 'Operation-Id already used'));
      }
      if (operation.status === 'completed' && operation.result) return this.normalizeStoredProfile(operation.result, user.id);
      const current = await client.query<UserIdentity>(
        'SELECT id,display_name,avatar_key,test_identity,wechat_openid FROM users WHERE id=$1 AND deleted_at IS NULL FOR UPDATE',
        [user.id],
      );
      if (!current.rowCount) throw new UnauthorizedException(error('UNAUTHENTICATED', 'Authentication required'));
      const name = defaultDisplayName(current.rows[0].test_identity);
      const updated = await client.query<UserRow>(
        'UPDATE users SET display_name=$1,updated_at=now() WHERE id=$2 RETURNING id,display_name,avatar_key',
        [name, user.id],
      );
      const profile = toProfile(updated.rows[0]);
      await client.query(`UPDATE operations SET status='completed',result=$3,updated_at=now() WHERE user_id=$1 AND id=$2`, [
        user.id,
        operationId,
        JSON.stringify(profile),
      ]);
      return profile;
    });
  }

  async uploadAvatar(user: SessionPrincipal, file: AvatarUpload | undefined, operationIdHeader: string | undefined) {
    return this.avatarReviews.submit(user, requireOperationId(operationIdHeader), file);
  }

  async clearAvatar(user: UserRow, operationIdHeader: string | undefined): Promise<Profile> {
    const operationId = requireOperationId(operationIdHeader);
    const hash = createHash('sha256').update('clear-avatar').digest('hex');
    let removedKey: string | null = null;
    const profile = await this.db.transaction(async client => {
      await client.query(
        `INSERT INTO operations(user_id,id,method,path,request_hash,status)
         VALUES($1,$2,'DELETE','/me/avatar',$3,'processing') ON CONFLICT(user_id,id) DO NOTHING`,
        [user.id, operationId, hash],
      );
      const existing = await client.query<{ method: string; path: string; request_hash: string; status: string; result: Profile | null }>(
        'SELECT method,path,request_hash,status,result FROM operations WHERE user_id=$1 AND id=$2 FOR UPDATE',
        [user.id, operationId],
      );
      const operation = existing.rows[0];
      if (operation.method !== 'DELETE' || operation.path !== '/me/avatar' || operation.request_hash !== hash) {
        throw new ConflictException(error('OPERATION_ID_CONFLICT', 'Operation-Id already used'));
      }
      if (operation.status === 'completed' && operation.result) return this.normalizeStoredProfile(operation.result, user.id);
      const locked = await client.query<UserRow>(
        'SELECT id,display_name,avatar_key FROM users WHERE id=$1 AND deleted_at IS NULL FOR UPDATE',
        [user.id],
      );
      if (!locked.rowCount) throw new UnauthorizedException(error('UNAUTHENTICATED', 'Authentication required'));
      removedKey = locked.rows[0].avatar_key;
      await this.avatarReviews.supersede(client, user.id);
      await this.avatarReviews.queueDelete(client, user.id, operationId, removedKey);
      const updated = await client.query<UserRow>(
        'UPDATE users SET avatar_key=NULL,avatar_review_image=NULL,updated_at=now() WHERE id=$1 RETURNING id,display_name,avatar_key',
        [user.id],
      );
      const next = toProfile(updated.rows[0]);
      await client.query(`UPDATE operations SET status='completed',result=$3,updated_at=now() WHERE user_id=$1 AND id=$2`, [
        user.id,
        operationId,
        JSON.stringify(next),
      ]);
      return next;
    });
    removeAvatarFile(removedKey);
    return profile;
  }

  async streamAvatar(user: UserRow, res: Response): Promise<void> {
    if (!user.avatar_key) {
      throw new NotFoundException(error('RESOURCE_NOT_FOUND', 'Avatar not found'));
    }
    if (user.avatar_key.startsWith('review:')) {
      const image = (await this.db.query<{ avatar_review_image: Buffer }>(
        'SELECT avatar_review_image FROM users WHERE id=$1 AND avatar_key=$2 AND deleted_at IS NULL', [user.id, user.avatar_key],
      )).rows[0]?.avatar_review_image;
      if (!image) throw new NotFoundException(error('RESOURCE_NOT_FOUND', 'Avatar not found'));
      res.set({ 'Content-Type': 'image/png', 'Cache-Control': 'private, no-store' }).send(image);
      return;
    }
    if (isOssReference(user.avatar_key)) {
      try {
        const opened = await this.avatarOss.open(user.avatar_key);
        res.setHeader('Content-Type', opened.contentType);
        res.setHeader('Cache-Control', 'private, no-store');
        opened.stream.on('error', () => res.destroy());
        opened.stream.pipe(res);
        return;
      } catch {
        throw new ServiceUnavailableException(error('CONTENT_CHECK_UNAVAILABLE', '内容检测暂不可用，请稍后重试'));
      }
    }
    const opened = openAvatarStream(user.avatar_key);
    if (!opened) throw new NotFoundException(error('RESOURCE_NOT_FOUND', 'Avatar not found'));
    res.setHeader('Content-Type', opened.contentType);
    res.setHeader('Cache-Control', 'private, no-store');
    opened.stream.pipe(res);
  }

  async cancelAccount(user: UserRow, operationIdHeader: string | undefined): Promise<CancelledAccount> {
    const operationId = requireOperationId(operationIdHeader);
    const hash = createHash('sha256').update('cancel-account').digest('hex');
    let removedKey: string | null = null;
    const result = await this.db.transaction(async client => {
      await client.query(
        `INSERT INTO operations(user_id,id,method,path,request_hash,status)
         VALUES($1,$2,'DELETE','/me/account',$3,'processing') ON CONFLICT(user_id,id) DO NOTHING`,
        [user.id, operationId, hash],
      );
      const existing = await client.query<{ method: string; path: string; request_hash: string; status: string; result: CancelledAccount | null }>(
        'SELECT method,path,request_hash,status,result FROM operations WHERE user_id=$1 AND id=$2 FOR UPDATE',
        [user.id, operationId],
      );
      const operation = existing.rows[0];
      if (operation.method !== 'DELETE' || operation.path !== '/me/account' || operation.request_hash !== hash) {
        throw new ConflictException(error('OPERATION_ID_CONFLICT', 'Operation-Id already used'));
      }
      if (operation.status === 'completed' && operation.result) {
        return operation.result.cancelled ? operation.result : { id: user.id, cancelled: true as const };
      }
      const locked = await client.query<UserRow & { deleted_at: Date | null }>(
        'SELECT id,display_name,avatar_key,deleted_at FROM users WHERE id=$1 FOR UPDATE',
        [user.id],
      );
      if (!locked.rowCount) throw new UnauthorizedException(error('UNAUTHENTICATED', 'Authentication required'));
      if (locked.rows[0].deleted_at) throw new UnauthorizedException(error('UNAUTHENTICATED', 'Authentication required'));
      removedKey = locked.rows[0].avatar_key;
      await this.avatarReviews.supersede(client, user.id);
      await this.avatarReviews.queueDelete(client, user.id, operationId, removedKey);
      await client.query(
        `UPDATE users
         SET deleted_at=now(), avatar_key=NULL, avatar_review_image=NULL, wechat_openid=NULL, test_identity=NULL,
             display_name='已注销', updated_at=now()
         WHERE id=$1`,
        [user.id],
      );
      await client.query(
        "UPDATE reminder_subscriptions SET status='invalid',updated_at=now() WHERE user_id=$1 AND status IN ('available','unbound','reserved')",
        [user.id],
      );
      // Expire sessions but keep rows briefly so same Operation-Id retries can still authenticate
      // against the cancelled principal before callers drop the token.
      await client.query(`UPDATE sessions SET expires_at=now() - interval '1 second' WHERE user_id=$1`, [user.id]);
      const cancelled: CancelledAccount = { id: user.id, cancelled: true };
      await client.query(`UPDATE operations SET status='completed',result=$3,updated_at=now() WHERE user_id=$1 AND id=$2`, [
        user.id,
        operationId,
        JSON.stringify(cancelled),
      ]);
      return cancelled;
    });
    removeAvatarFile(removedKey);
    return result;
  }

  /** Session lookup for cancel replay: allow deleted users and ignore expiry only when resolving cancel ops. */
  async requireCancelPrincipal(authorization: string | undefined): Promise<UserRow> {
    const match = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(authorization || '');
    if (!match) throw new UnauthorizedException(error('UNAUTHENTICATED', 'Authentication required'));
    let tokenHash: string;
    try {
      tokenHash = this.tokenHash(match[1]);
    } catch {
      throw new UnauthorizedException(error('UNAUTHENTICATED', 'Authentication required'));
    }
    const result = await this.db.query<UserRow>(
      `SELECT u.id,u.display_name,u.avatar_key
       FROM sessions s JOIN users u ON u.id=s.user_id
       WHERE s.token_hash=$1`,
      [tokenHash],
    );
    if (!result.rowCount) throw new UnauthorizedException(error('UNAUTHENTICATED', 'Authentication required'));
    return result.rows[0];
  }

  private normalizeStoredProfile(result: Profile, userId: string): Profile {
    return {
      id: typeof result.id === 'string' ? result.id : userId,
      display_name: typeof result.display_name === 'string' ? result.display_name : '',
      avatar_url: result.avatar_url === AVATAR_URL ? AVATAR_URL : result.avatar_url ?? null,
    };
  }
}

@Controller()
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post('auth/test-session')
  @HttpCode(200)
  testSession(@Body() body: unknown, @Headers('x-test-session-secret') gate: string | undefined): Promise<SessionResult> {
    return this.auth.issueTestSession(body, gate);
  }

  @Post('auth/wechat')
  @HttpCode(200)
  wechat(@Body() body: unknown): Promise<SessionResult> {
    return this.auth.issueWechatSession(body);
  }

  @Get('me')
  me(@Headers('authorization') authorization: string | undefined): Promise<Profile> {
    return this.auth.getProfile(authorization);
  }

  @Patch('me')
  async patchMe(
    @Headers('authorization') authorization: string | undefined,
    @Headers('operation-id') operationId: string | undefined,
    @Body() body: unknown,
  ): Promise<Profile> {
    const user = await this.auth.requireSession(authorization);
    return this.auth.updateProfile(user, body, operationId);
  }

  @Delete('me/display-name')
  async resetDisplayName(
    @Headers('authorization') authorization: string | undefined,
    @Headers('operation-id') operationId: string | undefined,
  ): Promise<Profile> {
    const user = await this.auth.requireUser(authorization);
    return this.auth.resetDisplayName(user, operationId);
  }

  @Post('me/avatar')
  @UseGuards(AvatarReviewCapability)
  @UseFilters(MulterValidationFilter)
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: AVATAR_MAX_BYTES },
    }),
  )
  async uploadAvatar(
    @Headers('authorization') authorization: string | undefined,
    @Headers('operation-id') operationId: string | undefined,
    @UploadedFile() file: AvatarUpload | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    const user = await this.auth.requireSession(authorization);
    const review = await this.auth.uploadAvatar(user, file, operationId);
    const pending = review.status === 'processing';
    if (pending) response.location('/v1/operations/' + review.id);
    response.status(pending ? 202 : 200);
    return review;
  }

  @Get('me/avatar')
  async getAvatar(@Headers('authorization') authorization: string | undefined, @Res() res: Response): Promise<void> {
    const user = await this.auth.requireUser(authorization);
    await this.auth.streamAvatar(user, res);
  }

  @Delete('me/avatar')
  async clearAvatar(
    @Headers('authorization') authorization: string | undefined,
    @Headers('operation-id') operationId: string | undefined,
  ): Promise<Profile> {
    const user = await this.auth.requireUser(authorization);
    return this.auth.clearAvatar(user, operationId);
  }

  @Delete('me/account')
  @HttpCode(200)
  async cancelAccount(
    @Headers('authorization') authorization: string | undefined,
    @Headers('operation-id') operationId: string | undefined,
  ): Promise<CancelledAccount> {
    const user = await this.auth.requireCancelPrincipal(authorization);
    return this.auth.cancelAccount(user, operationId);
  }
}
