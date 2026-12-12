const PLAN_PAGE = 'pages/followups/index'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
let pendingPlanId = ''

/** App.onShow runs even when the existing tab is reused by a service notification. */
export function recordReminderEntry(options) {
  const path = String(options?.path || '').replace(/^\//, '').split('?')[0]
  const id = options?.query?.plan_id
  pendingPlanId = path === PLAN_PAGE && typeof id === 'string' && UUID.test(id) ? id : ''
  return pendingPlanId
}

/** Page onLoad also receives the query on a cold launch. */
export function recordReminderPageQuery(options) {
  const id = options?.plan_id
  if (typeof id === 'string' && UUID.test(id)) pendingPlanId = id
  return pendingPlanId
}

export function pendingReminderPlanId() { return pendingPlanId }
export function clearReminderPlanId() { pendingPlanId = '' }
