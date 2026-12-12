/** Progress form defaults aligned with OpenAPI / M2-01 update_current_status rules. */

export function chinaToday(now = Date.now()) {
  return new Date(now + 8 * 3600000).toISOString().slice(0, 10)
}

export function isFutureProgressDate(occurredOn, asOf = chinaToday()) {
  return Boolean(occurredOn) && occurredOn > asOf
}

/** Historical dates default off; Shanghai today defaults on. Caller may override. */
export function defaultUpdateCurrentStatus(occurredOn, today = chinaToday()) {
  return Boolean(occurredOn) && occurredOn === today
}
