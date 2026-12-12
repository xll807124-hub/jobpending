import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import { decodeWechatCallback, verifyCallbackChallenge } from '../src/wechat-callback';

describe('CS-03 WeChat callback authentication', () => {
  const previous = process.env;
  const key = randomBytes(32);
  const token = 'local-token';
  const appid = 'local-app';
  const timestamp = '1796609590';
  const nonce = '123456';
  const payload = { Event: 'wxa_media_check', appid, result: { suggest: 'pass' } };

  function signature(...values: string[]): string {
    return createHash('sha1').update([token, timestamp, nonce, ...values].sort().join('')).digest('hex');
  }

  function encryptedFor(receiver: string) {
    const bytes = Buffer.from(JSON.stringify(payload));
    const size = Buffer.alloc(4);
    size.writeUInt32BE(bytes.length);
    const data = Buffer.concat([randomBytes(16), size, bytes, Buffer.from(receiver)]);
    const padding = 32 - data.length % 32;
    const cipher = createCipheriv('aes-256-cbc', key, key.subarray(0, 16));
    cipher.setAutoPadding(false);
    const Encrypt = Buffer.concat([cipher.update(Buffer.concat([data, Buffer.alloc(padding, padding)])), cipher.final()]).toString('base64');
    return { body: { Encrypt }, query: { timestamp, nonce, msg_signature: signature(Encrypt) } };
  }

  beforeEach(() => {
    process.env = { ...previous, WECHAT_APP_ID: appid, WECHAT_CALLBACK_TOKEN: token, WECHAT_CALLBACK_AES_KEY: key.toString('base64').slice(0, -1) };
  });

  afterEach(() => { process.env = previous; });

  it('authenticates the platform challenge', () => {
    expect(verifyCallbackChallenge({ timestamp, nonce, signature: signature(), echostr: 'platform-challenge' })).toBe('platform-challenge');
  });

  it('decrypts the signed content and ignores outer plaintext', () => {
    const { query, body } = encryptedFor(appid);
    expect(decodeWechatCallback(query, { ...body, result: { suggest: 'risky' } })).toEqual(payload);
  });

  it('rejects signed ciphertext for a different AppID', () => {
    const { query, body } = encryptedFor('other-app');
    expect(() => decodeWechatCallback(query, body)).toThrow('Invalid WeChat callback');
  });

  it('rejects modified signatures and plaintext-only posts', () => {
    const { query, body } = encryptedFor(appid);
    expect(() => decodeWechatCallback({ ...query, msg_signature: '0'.repeat(40) }, body)).toThrow('Invalid WeChat callback');
    expect(() => decodeWechatCallback(query, payload)).toThrow('Invalid WeChat callback');
  });
});
