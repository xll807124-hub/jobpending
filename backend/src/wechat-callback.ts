import { createDecipheriv, createHash, timingSafeEqual } from 'node:crypto';
import { UnauthorizedException } from '@nestjs/common';

type SignatureQuery = { timestamp?: string; nonce?: string; signature?: string; msg_signature?: string };

function reject(): never {
  throw new UnauthorizedException({ code: 'UNAUTHENTICATED', message: 'Invalid WeChat callback' });
}

export function callbackConfig() {
  const token = process.env.WECHAT_CALLBACK_TOKEN;
  const appId = process.env.WECHAT_APP_ID?.trim();
  const encodingKey = process.env.WECHAT_CALLBACK_AES_KEY ?? '';
  if (!token || !appId || !/^[A-Za-z0-9+/]{43}$/.test(encodingKey)) return null;
  return { token, appId, key: Buffer.from(encodingKey + '=', 'base64') };
}

function verify(query: SignatureQuery, token: string, encrypted?: string): void {
  const { timestamp, nonce } = query;
  const presented = encrypted === undefined ? query.signature : query.msg_signature;
  if (typeof timestamp !== 'string' || !/^\d{1,12}$/.test(timestamp) ||
      typeof nonce !== 'string' || !/^[A-Za-z0-9]{1,64}$/.test(nonce) ||
      typeof presented !== 'string' || !/^[a-f0-9]{40}$/.test(presented)) reject();
  const values = [token, timestamp, nonce];
  if (encrypted !== undefined) values.push(encrypted);
  const digest = createHash('sha1').update(values.sort().join('')).digest();
  if (!timingSafeEqual(digest, Buffer.from(presented, 'hex'))) reject();
}

export function verifyCallbackChallenge(query: SignatureQuery & { echostr?: string }): string {
  const config = callbackConfig();
  if (!config || typeof query.echostr !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(query.echostr)) reject();
  verify(query, config.token);
  return query.echostr;
}

export function decodeWechatCallback(query: SignatureQuery, body: unknown): Record<string, unknown> {
  const config = callbackConfig();
  const encrypted = (body as { Encrypt?: unknown } | null)?.Encrypt;
  if (!config || typeof encrypted !== 'string' || encrypted.length > 64 * 1024 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(encrypted)) reject();
  verify(query, config.token, encrypted);
  try {
    const decipher = createDecipheriv('aes-256-cbc', config.key, config.key.subarray(0, 16));
    decipher.setAutoPadding(false);
    const padded = Buffer.concat([decipher.update(Buffer.from(encrypted, 'base64')), decipher.final()]);
    const padding = padded[padded.length - 1];
    if (padding < 1 || padding > 32 || padded.length < 20 + padding ||
        !padded.subarray(-padding).every(byte => byte === padding)) reject();
    const end = padded.length - padding;
    const messageEnd = 20 + padded.readUInt32BE(16);
    if (messageEnd >= end || padded.toString('utf8', messageEnd, end) !== config.appId) reject();
    const message = JSON.parse(padded.toString('utf8', 20, messageEnd));
    if (!message || typeof message !== 'object' || Array.isArray(message)) reject();
    return message as Record<string, unknown>;
  } catch {
    return reject();
  }
}
