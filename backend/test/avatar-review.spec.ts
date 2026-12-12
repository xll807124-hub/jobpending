import { AvatarReviewService } from '../src/avatar-review';
import { Database } from '../src/database';
import { WechatContentSafety } from '../src/wechat-content-safety';
import { AvatarOss } from '../src/avatar-oss';

describe('CS-03 avatar callback transitions', () => {
  const originalAppId = process.env.WECHAT_APP_ID;
  const userId = '11111111-1111-4111-8111-111111111111';
  const operationId = '22222222-2222-4222-8222-222222222222';
  const image = Buffer.from('normalized image fixture');
  const event = { Event: 'wxa_media_check', version: 2, appid: 'mock-app', trace_id: 'mock-trace', errcode: 0 };
  let reviews: AvatarReviewService;
  let query: jest.Mock;
  let pending: Buffer | null;
  let expired: boolean;

  beforeEach(() => {
    process.env.WECHAT_APP_ID = 'mock-app';
    process.env.AVATAR_OSS_WRITE_ENABLED = 'false';
    pending = image;
    expired = false;
    query = jest.fn(async (sql: string) => {
      if (sql.includes('FROM users')) return { rows: [{ avatar_key: 'review:other', display_name: '旧昵称', deleted_at: null }] };
      if (sql.includes('WHERE app_id=')) return { rows: [{ user_id: userId, operation_id: operationId }] };
      if (sql.startsWith('SELECT') && sql.includes('FROM avatar_reviews')) {
        return { rows: [{ image: pending, expires_at: new Date(Date.now() + (expired ? -60000 : 60000)) }] };
      }
      if (sql.startsWith('UPDATE avatar_reviews')) pending = null;
      return { rows: [] };
    });
    const db = { query, transaction: (work: (client: { query: typeof query }) => unknown) => work({ query }) } as unknown as Database;
    reviews = new AvatarReviewService(db, new WechatContentSafety(), {} as AvatarOss);
  });
  afterEach(() => {
    if (originalAppId === undefined) delete process.env.WECHAT_APP_ID;
    else process.env.WECHAT_APP_ID = originalAppId;
  });

  function mutation(table: string) {
    return query.mock.calls.filter(([sql]) => String(sql).startsWith('UPDATE ' + table + ' '));
  }

  it('publishes the exact staged bytes once, then removes the staging data', async () => {
    await reviews.callback({ ...event, result: { suggest: 'pass' } });
    await reviews.callback({ ...event, result: { suggest: 'pass' } });
    expect(mutation('users')).toEqual([[expect.any(String), [userId, 'review:' + operationId, image]]]);
    expect(mutation('avatar_reviews')).toHaveLength(1);
    expect(JSON.parse(mutation('operations')[0][1][2])).toEqual({
      outcome: 'applied', profile: { id: userId, display_name: '旧昵称', avatar_url: '/v1/me/avatar' },
    });
  });

  it.each([
    ['risky', false, 'CONTENT_VIOLATION'],
    ['review', false, 'CONTENT_REVIEW_REQUIRED'],
    ['unknown', false, 'CONTENT_CHECK_UNAVAILABLE'],
    ['pass', true, 'CONTENT_CHECK_UNAVAILABLE'],
  ])('preserves the previous avatar for %s (expired=%s)', async (suggest, isExpired, code) => {
    expired = isExpired;
    await reviews.callback({ ...event, result: { suggest } });
    expect(mutation('users')).toHaveLength(0);
    expect(mutation('avatar_reviews')).toHaveLength(1);
    expect(JSON.parse(mutation('operations')[0][1][2])).toMatchObject({ outcome: 'not_applied', error: { code } });
  });

  it('ignores a late callback after its staged submission was cleared', async () => {
    pending = null;
    await reviews.callback({ ...event, result: { suggest: 'pass' } });
    expect(mutation('users')).toHaveLength(0);
    expect(mutation('operations')).toHaveLength(0);
  });

  it('rejects a result for a different application before accessing storage', async () => {
    await expect(reviews.callback({ ...event, appid: 'other-app' })).rejects.toMatchObject({ status: 401 });
    expect(query).not.toHaveBeenCalled();
  });
});
