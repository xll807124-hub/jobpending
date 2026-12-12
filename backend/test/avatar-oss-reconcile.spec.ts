import { AvatarReviewService } from '../src/avatar-review';
import { AvatarOss } from '../src/avatar-oss';
import { Database } from '../src/database';
import { WechatContentSafety } from '../src/wechat-content-safety';

describe('CS-08A orphan reconciliation', () => {
  it('removes only an old object without a current reference or active upload', async () => {
    const user = '11111111-1111-4111-8111-111111111111';
    const object = (id: string, ageHours: number) => ({
      name: `avatars/${user}/${id}.png`, lastModified: new Date(Date.now() - ageHours * 3600000).toISOString(),
    });
    const keep = object('22222222-2222-4222-8222-222222222222', 2);
    const active = object('33333333-3333-4333-8333-333333333333', 2);
    const orphan = object('44444444-4444-4444-8444-444444444444', 2);
    const fresh = object('55555555-5555-4555-8555-555555555555', 0.5);
    const remove = jest.fn().mockResolvedValue(undefined);
    const oss = { list: jest.fn().mockResolvedValue({ objects: [keep, active, orphan, fresh], nextContinuationToken: null }), delete: remove } as unknown as AvatarOss;
    const query = jest.fn(async (sql: string, args: string[]) => {
      if (sql.includes('FROM users')) return { rows: [{ avatar_key: `oss:${keep.name}`, deleted_at: null }] };
      if (sql.includes('FROM avatar_oss_jobs')) return { rowCount: args[0] === active.name ? 1 : 0, rows: [] };
      throw new Error('Unexpected query');
    });
    const db = { transaction: (fn: (client: { query: typeof query }) => Promise<unknown>) => fn({ query }) } as unknown as Database;
    const review = new AvatarReviewService(db, new WechatContentSafety(), oss);
    await expect(review.reconcileOrphans()).resolves.toEqual({ scanned: 4, removed: 1 });
    expect(remove).toHaveBeenCalledWith(orphan.name);
  });
});
