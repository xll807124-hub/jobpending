/** Cloud mood exists in DB when created_at is present (cleared rows keep the timestamp). */
export function moodRowExists(item) {
  return Boolean(item && item.created_at)
}

/** If-Match version only when a mood row already exists. */
export function moodWriteVersion(item) {
  if (!moodRowExists(item)) return undefined
  return Number.isInteger(item.version) && item.version >= 1 ? item.version : undefined
}

export function moodFromCloud(item, day = item?.day) {
  if (!item || !day) return null
  return {
    id: `cloud:${day}`,
    day,
    date: day,
    mood: item.value || '',
    value: item.value || null,
    note: item.note || '',
    credit: item.credit || '',
    version: item.version,
    created_at: item.created_at || null,
    updated_at: item.updated_at || null,
    source: 'cloud',
  }
}
