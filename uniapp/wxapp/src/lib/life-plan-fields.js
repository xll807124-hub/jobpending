/**
 * Pure helpers for CLOUD-10/11 life-plan schedule fields and probe errors.
 * Kept free of request/env imports so Node unit tests can load them directly.
 */

/** True when a write response is still processing (202) and must not be toasted as success. */
export function isProcessingResult(result) {
  return result?.httpStatus === 202 || result?.status === 'processing' || result?.code === 'OPERATION_PROCESSING'
}

export function isUnknownFilterError(error) {
  return error?.code === 'VALIDATION_FAILED' && /Unknown filter/i.test(String(error?.message || ''))
}

export function isUnknownPlanFieldError(error) {
  return error?.code === 'VALIDATION_FAILED' && /Unknown life plan field/i.test(String(error?.message || ''))
}

export function planFromCloud(item) {
  return {
    id: item.id,
    title: item.title || '',
    category: item.category || '生活',
    date: item.day,
    day: item.day,
    done: Boolean(item.done),
    time: typeof item.time === 'string' ? item.time : '',
    important: Boolean(item.important),
    version: item.version,
    interview_review_id: item.interview_review_id || null,
    source: 'cloud',
    created_at: item.created_at,
    updated_at: item.updated_at,
  }
}

/** Cloud body for life plans. Defaults to including CLOUD-10 time/important. */
export function planToCloudBody(plan, { includeSchedule = true } = {}) {
  const body = {
    day: plan.day || plan.date,
    title: plan.title,
    category: plan.category || '生活',
    done: Boolean(plan.done),
  }
  if (includeSchedule) {
    body.time = plan.time || null
    body.important = Boolean(plan.important)
  }
  return body
}

/** Whether the saved cloud plan echoed schedule fields (success path, not just request intent). */
export function planScheduleEchoed(saved, draft) {
  if (!saved || typeof saved !== 'object') return false
  const wantTime = draft?.time || ''
  const gotTime = typeof saved.time === 'string' ? saved.time : ''
  if (wantTime !== gotTime) return false
  return Boolean(draft?.important) === Boolean(saved.important)
}
