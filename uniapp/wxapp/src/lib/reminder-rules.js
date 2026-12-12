/** A plan can use a fresh one-time reminder only before its Shanghai start time. */
export function hasFutureReminderStart(day, time, nowMs = Date.now()) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day || '') || !/^\d{2}:\d{2}$/.test(time || '')) return false
  const startsAt = new Date(`${day}T${time}:00+08:00`).getTime()
  return Number.isFinite(startsAt) && startsAt > nowMs
}

export function canInspectPlanReminder(item, nowMs = Date.now(), miniProgram = true) {
  return miniProgram && item?.source === 'cloud' && !item.done && hasFutureReminderStart(item.date, item.time, nowMs)
}

export function canSubscribeExistingPlan(item, state, nowMs = Date.now(), miniProgram = true) {
  return canInspectPlanReminder(item, nowMs, miniProgram)
    && Boolean(state?.template_id)
    && state?.preferences?.before_start !== false
    && ['not_subscribed', 'needs_subscription'].includes(state?.plan_status)
}

/** Saving an eligible plan asks WeChat for one before-start message. */
export function shouldRequestPlanReminderOnSave(draft, { saveLocal = false, state = null, nowMs = Date.now(), miniProgram = true } = {}) {
  if (!miniProgram || saveLocal || draft?.source === 'local' || draft?.done || !hasFutureReminderStart(draft?.date, draft?.time, nowMs)) return false
  return !draft?.id || ['not_subscribed', 'needs_subscription'].includes(state?.plan_status)
}

export function reminderKindOnPlanSave(draft, options = {}) {
  if (shouldRequestPlanReminderOnSave(draft, options)) return 'before_start'
  if (options.miniProgram === false || options.saveLocal || draft?.source === 'local' || draft?.done || draft?.id) return null
  if (!/^\d{4}-\d{2}-\d{2}$/.test(draft?.date || '') || draft?.time) return null
  return 'daily'
}
