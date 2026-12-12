/**
 * Habit default seeding / merge rules.
 * Logged-in users treat cloud as source of truth; local auto-seed is guest/offline only.
 */

function habitTemplateId(item = {}) {
  if (typeof item.templateId === 'string' && item.templateId.trim()) return item.templateId.trim()
  if (typeof item.template_id === 'string' && item.template_id.trim()) return item.template_id.trim()
  return ''
}

export function habitDedupeKeys(item = {}) {
  const keys = []
  const templateId = habitTemplateId(item)
  if (templateId) keys.push(`template:${templateId}`)
  const title = typeof item.title === 'string' ? item.title.trim() : ''
  if (title) keys.push(`title:${title}`)
  if (!keys.length && item.id) keys.push(`id:${item.id}`)
  return keys
}

/** Preferred single key for tests / logging; template id wins over title. */
export function habitDedupeKey(item = {}) {
  return habitDedupeKeys(item)[0] || ''
}

export function shouldSeedLocalHabitDefaults({ hasSession = false, habitsInitialized = false, storageError = false } = {}) {
  if (storageError) return false
  if (hasSession) return false
  return !habitsInitialized
}

export function missingHabitTemplates(templates = [], existingHabits = []) {
  const taken = new Set()
  for (const item of existingHabits || []) {
    for (const key of habitDedupeKeys(item)) taken.add(key)
  }
  return (templates || []).filter(template => {
    const keys = habitDedupeKeys(template)
    return keys.length > 0 && !keys.some(key => taken.has(key))
  })
}

export function buildLocalHabitDefaults(templates, existingHabits, makeId) {
  if (typeof makeId !== 'function') throw new TypeError('makeId is required')
  return missingHabitTemplates(templates, existingHabits).map(template => ({
    ...template,
    id: makeId(),
    logs: [],
    lastChecked: '',
    source: 'local',
  }))
}

/**
 * Cloud first, then local-only habits that do not collide on template/title.
 * Same identity keeps the cloud row (and ignores the local shadow copy).
 */
export function mergeHabitsPreferCloud(cloudItems = [], localItems = []) {
  return [
    ...(cloudItems || []).filter(item => item?.id).map(item => ({ ...item, source: item.source || 'cloud' })),
    ...purgeLocalHabitShadows(cloudItems, localItems).kept,
  ].filter((item, index, list) => list.findIndex(row => row.id === item.id) === index)
}

/**
 * Drop local habits that shadow cloud rows (same template/title),
 * and collapse local-only duplicates keeping the first occurrence.
 */
export function purgeLocalHabitShadows(cloudItems = [], localItems = []) {
  const cloudKeys = new Set()
  for (const item of cloudItems || []) {
    for (const key of habitDedupeKeys(item)) cloudKeys.add(key)
  }

  const kept = []
  const removed = []
  const localKeys = new Set()

  for (const item of localItems || []) {
    if (!item?.id) {
      removed.push(item)
      continue
    }
    const keys = habitDedupeKeys(item)
    if (keys.some(key => cloudKeys.has(key))) {
      removed.push({ ...item, source: item.source || 'local' })
      continue
    }
    if (keys.some(key => localKeys.has(key))) {
      removed.push({ ...item, source: item.source || 'local' })
      continue
    }
    for (const key of keys) localKeys.add(key)
    kept.push({ ...item, source: item.source || 'local' })
  }

  return { kept, removed }
}
