/**
 * CLOUD-12 / GAP-11: partition device-local life records by account.
 * Legacy unscoped keys stay readable for guest fallback / later attribution; never cleared here.
 */

export const LOCAL_LIFE_BASE_KEYS = Object.freeze({
  mood: 'gap-today-mood-v1',
  moodJournal: 'gap-mood-journal-v1',
  moodPrivacy: 'gap-mood-privacy-v1',
  moodCloudCache: 'gap-mood-cloud-cache-v1',
  lifeTools: 'gap-life-tools-v1',
  weeklyLearning: 'gap-weekly-learning-v1',
  interviews: 'gap-interview-reviews-v1',
  stories: 'gap-career-stories-v1',
  skills: 'gap-skill-goals-v1',
  habitCheckDrafts: 'gap-habit-check-drafts-v1',
})

export function resolveLocalOwnerId(session) {
  const userId = typeof session?.user_id === 'string' ? session.user_id.trim() : ''
  return userId || 'guest'
}

export function scopedLocalKey(baseKey, ownerId) {
  return `${baseKey}::${ownerId || 'guest'}`
}

export function readScopedStorage(baseKey, { ownerId, getStorageSync }) {
  const scoped = scopedLocalKey(baseKey, ownerId)
  const scopedValue = getStorageSync(scoped)
  if (scopedValue !== undefined && scopedValue !== null && scopedValue !== '') return { value: scopedValue, key: scoped, legacy: false }
  // Guest may still see pre-CLOUD-12 unscoped records; logged-in accounts do not auto-inherit them.
  if (ownerId === 'guest') {
    const legacyValue = getStorageSync(baseKey)
    if (legacyValue !== undefined && legacyValue !== null && legacyValue !== '') {
      return { value: legacyValue, key: baseKey, legacy: true }
    }
  }
  return { value: null, key: scoped, legacy: false }
}

export function writeScopedStorage(baseKey, value, { ownerId, setStorageSync, removeStorageSync }) {
  const key = scopedLocalKey(baseKey, ownerId)
  if (value === undefined || value === null || value === '') removeStorageSync(key)
  else setStorageSync(key, value)
  return key
}

/** Read-only discovery of pre-CLOUD-12 unscoped keys; never deletes or migrates them. */
export function listLegacyUnscopedKeys({ getStorageSync, baseKeys = Object.values(LOCAL_LIFE_BASE_KEYS) } = {}) {
  if (typeof getStorageSync !== 'function') return []
  return baseKeys.filter(baseKey => {
    const value = getStorageSync(baseKey)
    return value !== undefined && value !== null && value !== ''
  })
}
