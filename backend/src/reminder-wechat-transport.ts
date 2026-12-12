import { ReminderAttempt, ReminderOutcome } from './reminder-attempts';
import { WechatContentSafety } from './wechat-content-safety';

const OFFICIAL_ENDPOINT = 'https://api.weixin.qq.com/cgi-bin/message/subscribe/send';
const configErrors = new Set([40003, 40037, 41030, 47003]);
const userRefusal = new Set([43101]);

export type ReminderSendConfig = { page: string; state: 'trial' | 'formal' };

export function reminderSendConfig(): ReminderSendConfig {
  const page = process.env.WECHAT_REMINDER_PAGE?.trim();
  const state = process.env.WECHAT_REMINDER_STATE;
  if (page !== 'pages/followups/index') throw new Error('Reminder page is not configured');
  if (state !== 'trial' && state !== 'formal') throw new Error('Reminder mini program state is not configured');
  if (!process.env.WECHAT_REMINDER_TEMPLATE_ID || !process.env.WECHAT_APP_ID || !process.env.WECHAT_APP_SECRET) throw new Error('Reminder WeChat credentials are not configured');
  return { page, state };
}

function shanghaiDate(value: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(value);
  const part = (name: string) => parts.find(item => item.type === name)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')} ${part('hour')}:${part('minute')}`;
}

export function reminderMessage(attempt: ReminderAttempt, at: Date, config: ReminderSendConfig): Record<string, unknown> {
  if (!attempt.planId) throw new Error('Plan target is missing');
  if (attempt.kind === 'before_start' && !attempt.startsAt) throw new Error('Plan start is missing');
  const date = attempt.kind === 'daily' ? `${shanghaiDate(at).slice(0, 10)} 08:00` : shanghaiDate(new Date(attempt.startsAt!));
  return {
    touser: attempt.openid,
    template_id: attempt.templateId,
    page: attempt.planId ? `${config.page}?plan_id=${attempt.planId}` : config.page,
    miniprogram_state: config.state,
    lang: 'zh_CN',
    data: {
      thing5: { value: attempt.kind === 'daily' ? '今日事项提醒' : '计划即将开始' },
      date4: { value: date },
      thing2: { value: attempt.kind === 'daily' ? '请查看这项计划' : '请按时处理' },
    },
  };
}

export class ReminderWechatTransport {
  private readonly tokenProvider: () => Promise<string>;
  private readonly endpoint: string;

  constructor(tokenProvider?: () => Promise<string>, endpoint = OFFICIAL_ENDPOINT) {
    if (endpoint !== OFFICIAL_ENDPOINT) {
      const url = new URL(endpoint);
      if (process.env.NODE_ENV !== 'test' || url.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(url.hostname)) throw new Error('Custom reminder endpoint requires loopback test mode');
    }
    const safety = new WechatContentSafety();
    this.tokenProvider = tokenProvider ?? (() => safety.getAccessToken());
    this.endpoint = endpoint;
  }

  async getToken(): Promise<string> { return this.tokenProvider(); }

  async send(attempt: ReminderAttempt, token: string, config: ReminderSendConfig, at: Date = new Date()): Promise<ReminderOutcome> {
    return this.sendPayload(reminderMessage(attempt, at, config), token);
  }

  async sendTest(openid: string, templateId: string, token: string, config: ReminderSendConfig, at: Date = new Date()): Promise<ReminderOutcome> {
    const date = shanghaiDate(at);
    return this.sendPayload({
      touser: openid, template_id: templateId, page: config.page,
      miniprogram_state: config.state, lang: 'zh_CN',
      data: { thing5: { value: '测试消息提醒' }, date4: { value: date }, thing2: { value: '这是一条测试提醒' } },
    }, token);
  }

  private async sendPayload(payload: Record<string, unknown>, token: string): Promise<ReminderOutcome> {
    const url = new URL(this.endpoint);
    url.searchParams.set('access_token', token);
    try {
      const response = await fetch(url, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(2000), redirect: 'error',
      });
      if (!response.ok) return { kind: 'unknown' };
      const data: unknown = await response.json();
      if (!data || typeof data !== 'object' || Array.isArray(data)) return { kind: 'unknown' };
      const code = (data as { errcode?: unknown }).errcode;
      if (!Number.isInteger(code)) return { kind: 'unknown' };
      if (code === 0) return { kind: 'accepted' };
      if (typeof code === 'number' && userRefusal.has(code)) return { kind: 'rejected', errcode: code };
      if (typeof code === 'number' && configErrors.has(code)) return { kind: 'configuration_error', errcode: code };
      return { kind: 'unknown' };
    } catch {
      return { kind: 'unknown' };
    }
  }
}
