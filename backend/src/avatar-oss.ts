import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { Readable } from 'node:stream';
import { createRequire } from 'node:module';
import { avatarContentType } from './avatar-storage';

type OssClient = {
  put(key: string, body: Buffer, options: { headers: Record<string, string> }): Promise<unknown>;
  getStream(key: string): Promise<{ stream: Readable }>;
  delete(key: string): Promise<unknown>;
  listV2(query: Record<string, unknown>): Promise<{ objects: { name: string; lastModified: string }[]; nextContinuationToken: string | null }>;
};
type OssConstructor = new (options: Record<string, unknown>) => OssClient;

export const ossEnabled = () => process.env.AVATAR_OSS_WRITE_ENABLED === 'true';
export const ossKey = (userId: string, operationId: string) => `avatars/${userId}/${operationId}.png`;
export const ossReference = (key: string) => `oss:${key}`;
export const isOssReference = (key: string | null | undefined): key is string => !!key && key.startsWith('oss:');
const validKey = (key: string) => /^avatars\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.png$/.test(key);

@Injectable()
export class AvatarOss {
  private client(): OssClient {
    const bucket = process.env.AVATAR_OSS_BUCKET?.trim();
    const region = process.env.AVATAR_OSS_REGION?.trim();
    const endpoint = process.env.AVATAR_OSS_ENDPOINT?.trim();
    const accessKeyId = process.env.AVATAR_OSS_ACCESS_KEY_ID?.trim();
    const accessKeySecret = process.env.AVATAR_OSS_ACCESS_KEY_SECRET?.trim();
    if (!bucket || !region || !endpoint || !accessKeyId || !accessKeySecret || !endpoint.startsWith('https://')) {
      throw new ServiceUnavailableException({ code: 'CONTENT_CHECK_UNAVAILABLE', message: '内容检测暂不可用，请稍后重试' });
    }
    // ali-oss 6.23 supplies V4 signing; credentials remain server-side only.
    const OSS = createRequire(__filename)('ali-oss') as OssConstructor;
    return new OSS({ bucket, region, endpoint, accessKeyId, accessKeySecret, authorizationV4: true, secure: true, timeout: 20000 });
  }

  async put(key: string, image: Buffer): Promise<void> {
    await this.client().put(key, image, { headers: { 'Content-Type': 'image/png' } });
  }

  async open(reference: string): Promise<{ stream: Readable; contentType: string }> {
    const key = reference.slice(4);
    const contentType = avatarContentType(key);
    if (!validKey(key) || !contentType) throw new Error('Invalid OSS avatar key');
    const result = await this.client().getStream(key);
    return { stream: result.stream, contentType };
  }

  async delete(key: string): Promise<void> {
    if (!validKey(key)) throw new Error('Invalid OSS avatar key');
    await this.client().delete(key);
  }

  async list(continuationToken?: string): Promise<{ objects: { name: string; lastModified: string }[]; nextContinuationToken: string | null }> {
    return this.client().listV2({ prefix: 'avatars/', 'max-keys': 1000, ...(continuationToken ? { continuationToken } : {}) });
  }
}
