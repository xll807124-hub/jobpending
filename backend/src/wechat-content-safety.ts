import { Injectable, ServiceUnavailableException, UnprocessableEntityException } from '@nestjs/common';

type Credentials = { appId: string; secret: string };
type Token = { value: string; refreshAt: number };
type WechatResponse = {
  errcode?: number;
  trace_id?: string;
  access_token?: string;
  expires_in?: number;
  result?: { suggest?: string };
};

export function readWechatCredentials(): Credentials | null {
  const appId = process.env.WECHAT_APP_ID?.trim();
  const secret = process.env.WECHAT_APP_SECRET;
  return appId && secret ? { appId, secret } : null;
}

function unavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException({
    code: 'CONTENT_CHECK_UNAVAILABLE',
    message: '内容检测暂不可用，请稍后重试',
  });
}

@Injectable()
export class WechatContentSafety {
  private token?: Token;
  private tokenRequest?: Promise<Token>;

  private async post(url: URL, body: object, signal: AbortSignal): Promise<WechatResponse> {
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal,
        redirect: 'error',
      });
      if (!response.ok) throw unavailable();
      const data = await response.json();
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw unavailable();
      return data as WechatResponse;
    } catch {
      throw unavailable();
    }
  }

  private async fetchToken(credentials: Credentials): Promise<Token> {
    const startedAt = Date.now();
    const data = await this.post(new URL('https://api.weixin.qq.com/cgi-bin/stable_token'), {
      grant_type: 'client_credential',
      appid: credentials.appId,
      secret: credentials.secret,
      force_refresh: false,
    }, AbortSignal.timeout(2000));
    if ((data.errcode !== undefined && data.errcode !== 0) ||
        typeof data.access_token !== 'string' || !data.access_token.trim() ||
        typeof data.expires_in !== 'number' || !Number.isFinite(data.expires_in) || data.expires_in <= 0) {
      throw unavailable();
    }
    return {
      value: data.access_token,
      refreshAt: startedAt + data.expires_in * 1000 - Math.min(60000, data.expires_in * 100),
    };
  }

  private async getToken(credentials: Credentials): Promise<Token> {
    if (this.token && Date.now() < this.token.refreshAt) return this.token;
    if (!this.tokenRequest) {
      this.tokenRequest = this.fetchToken(credentials)
        .then(token => (this.token = token))
        .finally(() => { this.tokenRequest = undefined; });
    }
    return this.tokenRequest;
  }

  async getAccessToken(): Promise<string> {
    const credentials = readWechatCredentials();
    if (!credentials) throw unavailable();
    return (await this.getToken(credentials)).value;
  }

  private async check(credentials: Credentials, path: string, body: object): Promise<WechatResponse> {
    const request = (token: Token) => {
      const url = new URL(path, 'https://api.weixin.qq.com');
      url.searchParams.set('access_token', token.value);
      return this.post(url, body, AbortSignal.timeout(2000));
    };
    const token = await this.getToken(credentials);
    const data = await request(token);
    if (data.errcode !== 40001 && data.errcode !== 42001) return data;
    if (this.token === token) this.token = undefined;
    return request(await this.getToken(credentials));
  }

  async submitAvatar(appId: string, openid: string, mediaUrl: string): Promise<string> {
    const credentials = readWechatCredentials();
    if (!credentials || credentials.appId !== appId) throw unavailable();
    const data = await this.check(credentials, '/wxa/media_check_async', {
      openid, media_url: mediaUrl, media_type: 2, scene: 1, version: 2,
    });
    if (data.errcode !== 0 || typeof data.trace_id !== 'string' || !data.trace_id || data.trace_id.length > 128) {
      throw unavailable();
    }
    return data.trace_id;
  }

  async assertTextAllowed(openid: string | null, content: string, scene: 1 | 2 | 3 | 4): Promise<void> {
    const credentials = readWechatCredentials();
    if (!credentials || !openid) throw unavailable();
    const data = await this.check(credentials, '/wxa/msg_sec_check', { openid, content, scene, version: 2 });
    if (data.errcode === 87014 || (data.errcode === 0 && data.result?.suggest === 'risky')) {
      throw new UnprocessableEntityException({ code: 'CONTENT_VIOLATION', message: '您发布的内容含违规信息' });
    }
    if (data.errcode === 0 && data.result?.suggest === 'review') {
      throw new UnprocessableEntityException({ code: 'CONTENT_REVIEW_REQUIRED', message: '内容暂未通过审核，请修改后重试' });
    }
    if (data.errcode !== 0 || data.result?.suggest !== 'pass') throw unavailable();
  }
}
