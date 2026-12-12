import { request, createOperationId, getSession } from './request.js'
import { requestReminderPermission } from '../platform.js'

async function call(method, path, body, operationId) {
  const result = await request({ method, path, body, headers: operationId ? { 'Operation-Id': operationId } : {} })
  if (result.status >= 400) throw Object.assign(new Error(result.data?.message || '提醒请求失败'), { code: result.data?.code, status: result.status })
  return result.data
}

export const reminderApi = {
  get: planId => call('GET', `/me/reminders${planId ? `?plan_id=${encodeURIComponent(planId)}` : ''}`),
  today: () => call('GET', '/me/reminders/today'),
  subscribe: (kind, templateId, clientRequestId, operationId) => call('POST', '/me/reminders/subscriptions', {
    kind, template_id: templateId, result: 'accept', client_request_id: clientRequestId,
  }, operationId),
  bind: (subscriptionId, planId, operationId) => call('PUT', `/me/reminders/subscriptions/${subscriptionId}/plan`, { plan_id: planId }, operationId),
  testSend: subscriptionId => call('POST', '/me/reminders/test-send', { subscription_id: subscriptionId }),
}

export function reminderStatusText(status) {
  return ({ scheduled: '已订阅下一次', sent: '提醒已发送', needs_subscription: '待续订', disabled: '提醒已关闭', delivery_unknown: '发送结果待确认', not_subscribed: '尚未订阅' })[status] || '提醒状态暂不可用'
}

export function reminderErrorText(error) {
  if (error?.code === 'FEATURE_DISABLED') return '提醒暂未开放，计划仍可正常使用'
  if (error?.status === 401) return '请先登录后订阅提醒'
  if (error?.status === 404) return '提醒暂不可用，请稍后再试'
  if (error?.code === 'PLAN_ALREADY_SUBSCRIBED') return '这项计划已有待发送提醒'
  if (error?.code === 'DAILY_WINDOW_PASSED') return '本次提醒未能设置'
  if (error?.code === 'WECHAT_LOGIN_REQUIRED') return '请先使用微信登录测试账号'
  if (error?.code === 'REMINDER_TOKEN_UNAVAILABLE') return '微信服务暂不可用，请稍后重试'
  if (error?.code === 'SUBSCRIPTION_NOT_AVAILABLE') return '这次授权已使用或发送结果待确认，请重新授权后测试'
  return '提醒暂未设置，请稍后重试'
}

export function reminderSessionKey() {
  const session = getSession()
  return session?.user_id || session?.access_token || ''
}

/** Only call this directly from a user tap handler. A remembered WeChat choice still needs a fresh request. */
export async function askAndRegisterReminder(kind, templateId, pending = {}) {
  if (pending.kind && pending.kind !== kind) throw new Error('提醒重试类型不一致')
  const requestedTemplateId = pending.templateId || templateId
  if (!requestedTemplateId) throw Object.assign(new Error('提醒模板暂未配置'), { code: 'FEATURE_DISABLED' })
  // A failed registration retry reuses the accepted WeChat request. It must not
  // show another permission prompt or mint a second estimated message credit.
  if (!pending.clientRequestId) {
    const permission = await requestReminderPermission(requestedTemplateId)
    if (permission !== 'accept') return { accepted: false, permission }
  }
  const clientRequestId = pending.clientRequestId || createOperationId()
  const operationId = pending.operationId || createOperationId()
  try {
    const registered = await reminderApi.subscribe(kind, requestedTemplateId, clientRequestId, operationId)
    return { accepted: true, subscriptionId: registered.subscription_id, clientRequestId, operationId }
  } catch (error) {
    error.reminderPending = { clientRequestId, operationId, kind, templateId: requestedTemplateId }
    throw error
  }
}
