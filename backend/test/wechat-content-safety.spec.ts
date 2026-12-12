import { createHash, randomUUID } from 'node:crypto';
import { AuthController, AuthService } from '../src/auth';
import { AvatarReviewService } from '../src/avatar-review';
import { Database } from '../src/database';
import { WechatContentSafety } from '../src/wechat-content-safety';
import { AvatarOss } from '../src/avatar-oss';

describe('CS-02 nickname moderation', () => {
  const originalEnv = process.env;
  const bearer = 'Bearer ' + 'A'.repeat(43);
  const identity = { id: 'owner', display_name: '原昵称', avatar_key: null, session_id: 'session', wechat_openid: 'owner-openid' };
  let controller: AuthController;
  let wechat: jest.SpiedFunction<typeof fetch>;
  let write: jest.Mock;
  let lookup: jest.Mock;

  beforeEach(() => {
    process.env = { ...originalEnv, NODE_ENV: 'test', SESSION_HMAC_SECRET: 'a'.repeat(32), WECHAT_APP_ID: 'mock-appid', WECHAT_APP_SECRET: 'mock-secret' };
    wechat = jest.spyOn(global, 'fetch');
    wechat.mockResolvedValueOnce(Response.json({ access_token: 'mock-token', expires_in: 7200 }));
    let hash: unknown;
    const client = { query: jest.fn(async (sql: string, parameters: unknown[]) => {
      if (sql.includes('INSERT INTO operations')) {
        hash = parameters[2];
        return { rows: [] };
      }
      if (sql.includes('FOR UPDATE')) {
        return { rows: [{ method: 'PATCH', path: '/me', request_hash: hash, status: 'processing', result: null }] };
      }
      if (sql.includes('UPDATE users')) return write(parameters[0]);
      return { rows: [] };
    }) };
    write = jest.fn((name: string) => ({ rowCount: 1, rows: [{ ...identity, display_name: name }] }));
    lookup = jest.fn().mockResolvedValue({ rows: [] });
    const db = {
      query: jest.fn((sql: string) => sql.includes('FROM sessions') ? { rowCount: 1, rows: [identity] } : lookup()),
      transaction: (work: (client: object) => unknown) => work(client),
    } as unknown as Database;
    const wechatClient = new WechatContentSafety();
    const oss = {} as AvatarOss;
    controller = new AuthController(new AuthService(db, wechatClient, new AvatarReviewService(db, wechatClient, oss), oss));
  });

  afterEach(() => {
    jest.restoreAllMocks();
    process.env = originalEnv;
  });

  it('checks the exact normalized nickname with the session openid before writing', async () => {
    wechat.mockResolvedValueOnce(Response.json({ errcode: 0, result: { suggest: 'pass' } }));
    await expect(controller.patchMe(bearer, randomUUID(), { display_name: '  新昵称  ' }))
      .resolves.toMatchObject({ display_name: '新昵称' });
    const [tokenUrl, tokenRequest] = wechat.mock.calls[0];
    expect(String(tokenUrl)).toBe('https://api.weixin.qq.com/cgi-bin/stable_token');
    expect(JSON.parse(String(tokenRequest?.body))).toEqual({
      grant_type: 'client_credential', appid: 'mock-appid', secret: 'mock-secret', force_refresh: false,
    });
    const [checkUrl, checkRequest] = wechat.mock.calls[1];
    expect(String(checkUrl)).toBe('https://api.weixin.qq.com/wxa/msg_sec_check?access_token=mock-token');
    expect(JSON.parse(String(checkRequest?.body))).toEqual({
      openid: 'owner-openid', content: '新昵称', version: 2, scene: 1,
    });
    expect(write).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledWith('新昵称');
  });

  it.each([
    [{ errcode: 0, result: { suggest: 'risky' } }, 422, 'CONTENT_VIOLATION', '您发布的内容含违规信息'],
    [{ errcode: 87014 }, 422, 'CONTENT_VIOLATION', '您发布的内容含违规信息'],
    [{ errcode: 0, result: { suggest: 'review' } }, 422, 'CONTENT_REVIEW_REQUIRED', '内容暂未通过审核，请修改后重试'],
    [{ errcode: 61010 }, 503, 'CONTENT_CHECK_UNAVAILABLE', '内容检测暂不可用，请稍后重试'],
    [{ errcode: 0 }, 503, 'CONTENT_CHECK_UNAVAILABLE', '内容检测暂不可用，请稍后重试'],
  ])('keeps the original nickname for WeChat response %j', async (payload, status, code, message) => {
    wechat.mockResolvedValueOnce(Response.json(payload));
    await expect(controller.patchMe(bearer, randomUUID(), { display_name: '候选昵称' }))
      .rejects.toMatchObject({ status, response: { code, message } });
    expect(write).not.toHaveBeenCalled();
  });

  it('returns a safe error when the WeChat request times out', async () => {
    wechat.mockRejectedValueOnce(new DOMException('upstream detail', 'TimeoutError'));
    await expect(controller.patchMe(bearer, randomUUID(), { display_name: '候选昵称' }))
      .rejects.toMatchObject({ status: 503, response: { code: 'CONTENT_CHECK_UNAVAILABLE' } });
    expect(write).not.toHaveBeenCalled();
  });

  it('refreshes an invalid token once and reuses the refreshed token', async () => {
    wechat.mockResolvedValueOnce(Response.json({ errcode: 42001 }));
    wechat.mockResolvedValueOnce(Response.json({ access_token: 'refreshed-token', expires_in: 7200 }));
    wechat.mockResolvedValueOnce(Response.json({ errcode: 0, result: { suggest: 'pass' } }));
    wechat.mockResolvedValueOnce(Response.json({ errcode: 0, result: { suggest: 'pass' } }));
    await controller.patchMe(bearer, randomUUID(), { display_name: '第一次更新' });
    await controller.patchMe(bearer, randomUUID(), { display_name: '第二次更新' });
    expect(wechat).toHaveBeenCalledTimes(5);
    expect(String(wechat.mock.calls[3][0])).toContain('access_token=refreshed-token');
    expect(String(wechat.mock.calls[4][0])).toContain('access_token=refreshed-token');
  });

  it('replays a completed operation and rejects reuse with a different nickname', async () => {
    const operation = randomUUID();
    const name = '已保存昵称';
    lookup.mockResolvedValue({ rows: [{
      method: 'PATCH', path: '/me', status: 'completed',
      request_hash: createHash('sha256').update(JSON.stringify({ display_name: name })).digest('hex'),
      result: { id: identity.id, display_name: name, avatar_url: null },
    }] });
    await expect(controller.patchMe(bearer, operation, { display_name: name }))
      .resolves.toMatchObject({ display_name: name });
    await expect(controller.patchMe(bearer, operation, { display_name: '其他昵称' }))
      .rejects.toMatchObject({ status: 409, response: { code: 'OPERATION_ID_CONFLICT' } });
    expect(wechat).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it('rejects a client-supplied openid without contacting WeChat', async () => {
    await expect(controller.patchMe(bearer, randomUUID(), { display_name: '昵称', openid: 'forged' }))
      .rejects.toMatchObject({ status: 422, response: { code: 'VALIDATION_FAILED' } });
    expect(wechat).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it('fails closed when the session has no WeChat identity', async () => {
    await expect(new WechatContentSafety().assertTextAllowed(null, '昵称', 1))
      .rejects.toMatchObject({ status: 503, response: { code: 'CONTENT_CHECK_UNAVAILABLE' } });
    expect(wechat).not.toHaveBeenCalled();
  });
});
