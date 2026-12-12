/** Mood journal list: page by 7 relative to the selected date, cache older cloud days. */

export const MOOD_PAGE_SIZE = 7

export function shiftDay(day, delta) {
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return ''
  const date = new Date(`${day}T12:00:00`)
  date.setDate(date.getDate() + delta)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

export function previousMonthAnchor(day) {
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return ''
  const year = Number(day.slice(0, 4))
  const month = Number(day.slice(5, 7))
  const prev = new Date(year, month - 2, 1)
  return `${prev.getFullYear()}-${String(prev.getMonth() + 1).padStart(2, '0')}-01`
}

/** Records on/before the selected day, newest first, then apply search. */
export function filterMoodPool(records, { anchor, query = '', matchText } = {}) {
  const end = anchor && /^\d{4}-\d{2}-\d{2}$/.test(anchor) ? anchor : ''
  const needle = String(query || '').trim().toLowerCase()
  return (Array.isArray(records) ? records : [])
    .filter(item => {
      if (!item?.date) return false
      if (end && item.date > end) return false
      if (!needle) return true
      const haystack = typeof matchText === 'function'
        ? matchText(item)
        : [item.date, item.mood, item.note, item.credit].join(' ')
      return String(haystack || '').toLowerCase().includes(needle)
    })
    .slice()
    .sort((a, b) => String(b.date).localeCompare(String(a.date)) || String(b.id || '').localeCompare(String(a.id || '')))
}

export function sliceMoodPage(records, limit = MOOD_PAGE_SIZE) {
  const size = Number.isInteger(limit) && limit > 0 ? limit : MOOD_PAGE_SIZE
  return (Array.isArray(records) ? records : []).slice(0, size)
}

/** Prefer days that are recorded but not yet present in the local/cloud detail pool. */
export function pickOlderMoodDays(recordedDays, { beforeDay, already = new Set(), limit = MOOD_PAGE_SIZE } = {}) {
  const size = Number.isInteger(limit) && limit > 0 ? limit : MOOD_PAGE_SIZE
  const known = new Set(already)
  return (Array.isArray(recordedDays) ? recordedDays : [])
    .filter(day => day && /^\d{4}-\d{2}-\d{2}$/.test(day) && (!beforeDay || day < beforeDay) && !known.has(day))
    .slice()
    .sort((a, b) => b.localeCompare(a))
    .slice(0, size)
}

export function mergeMoodCloudCache(existing, entries, { maxDays = 400 } = {}) {
  const next = { ...(existing && typeof existing === 'object' ? existing : {}) }
  for (const entry of entries || []) {
    const day = entry?.day || entry?.date
    if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day) || !entry?.value && !entry?.mood) continue
    next[day] = {
      ...next[day],
      ...entry,
      day,
      date: day,
      value: entry.value || entry.mood || next[day]?.value || '',
      mood: entry.mood || entry.value || next[day]?.mood || '',
      source: 'cloud',
    }
  }
  const days = Object.keys(next).sort((a, b) => b.localeCompare(a))
  if (days.length <= maxDays) return next
  const kept = {}
  for (const day of days.slice(0, maxDays)) kept[day] = next[day]
  return kept
}
