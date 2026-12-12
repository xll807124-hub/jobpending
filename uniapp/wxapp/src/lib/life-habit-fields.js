import { normalizeHabitIcon } from '../domain.js'

const HABIT_TEMPLATE_IDS = new Set(['move', 'water', 'rest', 'outside'])

/**
 * Build CLOUD habit write body.
 * - Omit null/empty optional fields: mp-weixin may turn JSON null into "".
 * - Include template_id only when set; omitting it clears the field on PATCH (backend default).
 */
export function habitToCloudBody(input = {}) {
  const title = typeof input.title === 'string' ? input.title.trim() : ''
  const goalText = typeof input.goal === 'string' ? input.goal.trim() : ''
  const rawTemplate = input.template_id ?? input.templateId
  const template_id = typeof rawTemplate === 'string' && HABIT_TEMPLATE_IDS.has(rawTemplate)
    ? rawTemplate
    : ''
  const body = {
    title,
    icon: normalizeHabitIcon(input.icon),
  }
  if (goalText) body.goal = goalText
  if (template_id) body.template_id = template_id
  return body
}

/** Map cloud habit to local-shaped record for existing week UI. */
export function habitFromCloud(item) {
  const logs = Array.isArray(item?.recent_checked_days) ? item.recent_checked_days : []
  const templateId = typeof item?.template_id === 'string' ? item.template_id : ''
  return {
    id: item.id,
    title: item.title || '',
    goal: item.goal || '',
    icon: normalizeHabitIcon(item?.icon),
    templateId,
    template_id: HABIT_TEMPLATE_IDS.has(templateId) ? templateId : null,
    logs,
    lastChecked: item.last_checked_day || logs.at(-1) || '',
    version: item.version,
    streak_days: Number.isInteger(item.streak_days) ? item.streak_days : undefined,
    source: 'cloud',
    created_at: item.created_at,
    updated_at: item.updated_at,
  }
}
