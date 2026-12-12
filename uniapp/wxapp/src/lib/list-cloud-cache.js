/**
 * Persist already-fetched cloud list pages on device (account-scoped).
 * Keeps previous pages when loading more; restores on page re-entry for the same filter.
 */

import {
  resolveLocalOwnerId,
  readScopedStorage,
  writeScopedStorage,
} from './local-scope.js'

export const LIST_PAGE_SIZE = 5
export const LIST_CLOUD_CACHE_BASE_KEY = 'gap-list-cloud-cache-v1'
const MAX_ITEMS = 200

function currentOwnerId() {
  try {
    const saved = uni.getStorageSync('gap_session')
    const session = saved && typeof saved === 'object' ? saved : null
    return resolveLocalOwnerId(session)
  } catch {
    return 'guest'
  }
}

function readAll() {
  try {
    const saved = readScopedStorage(LIST_CLOUD_CACHE_BASE_KEY, {
      ownerId: currentOwnerId(),
      getStorageSync: key => uni.getStorageSync(key),
    }).value
    if (!saved) return {}
    const raw = typeof saved === 'string' ? JSON.parse(saved) : saved
    return raw && typeof raw === 'object' ? raw : {}
  } catch {
    return {}
  }
}

function writeAll(next) {
  writeScopedStorage(LIST_CLOUD_CACHE_BASE_KEY, next, {
    ownerId: currentOwnerId(),
    setStorageSync: (key, value) => uni.setStorageSync(key, value),
    removeStorageSync: key => uni.removeStorageSync(key),
  })
}

/** Stable fingerprint for the active list filters. */
export function buildListFilterKey(parts = {}) {
  const entries = Object.keys(parts)
    .sort()
    .map(key => [key, parts[key] == null ? '' : String(parts[key])])
  return JSON.stringify(entries)
}

export function readListCloudCache(kind) {
  const all = readAll()
  const entry = all?.[kind]
  if (!entry || typeof entry !== 'object') {
    return { items: [], nextCursor: null, exhausted: false, filterKey: '' }
  }
  return {
    items: Array.isArray(entry.items) ? entry.items.slice(0, MAX_ITEMS) : [],
    nextCursor: entry.nextCursor || null,
    exhausted: Boolean(entry.exhausted),
    filterKey: typeof entry.filterKey === 'string' ? entry.filterKey : '',
  }
}

export function writeListCloudCache(kind, { items = [], nextCursor = null, exhausted = false, filterKey = '' } = {}) {
  if (!kind) return
  const all = readAll()
  const list = Array.isArray(items) ? items.slice(0, MAX_ITEMS) : []
  all[kind] = {
    items: list,
    nextCursor: nextCursor || null,
    exhausted: Boolean(exhausted),
    filterKey: String(filterKey || ''),
    updatedAt: Date.now(),
  }
  try {
    writeAll(all)
  } catch {
    /* storage full / private mode — ignore, list still works in memory */
  }
}

export function clearListCloudCache(kind) {
  if (!kind) return
  const all = readAll()
  if (!(kind in all)) return
  delete all[kind]
  try {
    writeAll(Object.keys(all).length ? all : null)
  } catch {
    /* ignore */
  }
}

/** Apply a matching cache entry onto a createPagedList() state. */
export function restorePagedListFromCache(state, kind, filterKey) {
  const cache = readListCloudCache(kind)
  if (!cache.filterKey || cache.filterKey !== filterKey || !cache.items.length) return false
  state.items = cache.items.slice()
  state.nextCursor = cache.nextCursor
  state.exhausted = Boolean(cache.exhausted) || !cache.nextCursor
  state.cursor = null
  state.loading = false
  state.error = ''
  return true
}

export function persistPagedListCache(state, kind, filterKey) {
  writeListCloudCache(kind, {
    items: state.items || [],
    nextCursor: state.nextCursor || null,
    exhausted: Boolean(state.exhausted),
    filterKey,
  })
}
