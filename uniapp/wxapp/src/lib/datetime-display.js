/** Display helpers for card detail timelines (Asia/Shanghai, no Intl dependency). */

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/

function pad2(value) {
  return String(value).padStart(2, '0')
}

/** Convert Date/ISO to Shanghai wall-clock parts via fixed UTC+8 offset. */
function shanghaiParts(input) {
  const date = input instanceof Date ? input : new Date(input)
  if (Number.isNaN(date.getTime())) return null
  const shanghai = new Date(date.getTime() + 8 * 3600000)
  return {
    year: shanghai.getUTCFullYear(),
    month: pad2(shanghai.getUTCMonth() + 1),
    day: pad2(shanghai.getUTCDate()),
    hour: pad2(shanghai.getUTCHours()),
    minute: pad2(shanghai.getUTCMinutes()),
  }
}

/** Format YYYY-MM-DD or ISO datetime as 2026年12月04日 / 2026年12月04日 10:00. */
export function formatDisplayDateTime(value, { withTime = 'auto' } = {}) {
  if (value == null || value === '') return ''
  const text = String(value).trim()
  if (!text) return ''

  const dateOnly = text.match(DATE_ONLY)
  if (dateOnly) {
    return `${dateOnly[1]}年${dateOnly[2]}月${dateOnly[3]}日`
  }

  const parts = shanghaiParts(text)
  if (!parts) return text

  const dateLabel = `${parts.year}年${parts.month}月${parts.day}日`
  const showTime = withTime === true || (withTime === 'auto' && /T|\d{2}:\d{2}/.test(text))
  if (!showTime) return dateLabel
  return `${dateLabel} ${parts.hour}:${parts.minute}`
}

const ACTION_EVENT_LABELS = {
  created: '设定动作',
  completed: '标记完成',
  ended: '结束动作',
  cancelled: '结束动作',
  rescheduled: '改期',
  reschedule: '改期',
  due_changed: '改期',
}

const PROGRESS_KIND_LABELS = {
  applied: '投递',
  contact: '沟通',
  interview: '面试',
  feedback: '反馈',
  closed: '结束',
  other: '其他',
}

export function progressKindLabel(kind) {
  if (!kind) return ''
  return PROGRESS_KIND_LABELS[kind] || kind
}

export function actionEventLabel(eventType) {
  if (!eventType) return '记录变更'
  return ACTION_EVENT_LABELS[eventType] || eventType
}

/**
 * Friendly copy for action history event lines.
 * occurred_at = when the change happened; new_due_on = updated plan date (if any).
 * Example: created + due → “设定动作 · 2026年12月04日 10:00 · 计划 2026年12月05日”
 */
export function formatActionEventLine(event) {
  if (!event || typeof event !== 'object') return ''
  const when = formatDisplayDateTime(event.occurred_at)
  const label = actionEventLabel(event.event_type)
  const due = event.new_due_on ? formatDisplayDateTime(event.new_due_on) : ''
  if (when && due) return `${label} · ${when} · 计划 ${due}`
  if (when) return `${label} · ${when}`
  if (due) return `${label} · 计划 ${due}`
  return label
}
