/**
 * Offline / local check drafts for cloud habits.
 * Cloud habit id is the single identity; local only caches add/remove dates until sync.
 */

import { habitLogs } from '../domain.js'
import { habitDedupeKeys } from './life-habit-defaults.js'

function emptyEntry() {
  return { add: [], remove: [] }
}

function normalizeDateList(values) {
  return [...new Set((Array.isArray(values) ? values : []).filter(value => /^\d{4}-\d{2}-\d{2}$/.test(value)))].sort()
}

export function normalizeHabitCheckDrafts(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const next = {}
  for (const [habitId, entry] of Object.entries(raw)) {
    if (!habitId || !entry || typeof entry !== 'object') continue
    const add = normalizeDateList(entry.add)
    const remove = normalizeDateList(entry.remove)
    if (!add.length && !remove.length) continue
    next[habitId] = { add, remove }
  }
  return next
}

export function countPendingHabitChecks(drafts = {}) {
  return Object.values(normalizeHabitCheckDrafts(drafts)).reduce(
    (sum, entry) => sum + entry.add.length + entry.remove.length,
    0,
  )
}

export function applyHabitCheckDraft(logs, draft) {
  const base = new Set(normalizeDateList(logs))
  const entry = draft && typeof draft === 'object' ? draft : emptyEntry()
  for (const day of normalizeDateList(entry.remove)) base.delete(day)
  for (const day of normalizeDateList(entry.add)) base.add(day)
  return [...base].sort()
}

export function effectiveHabitLogs(habit, drafts = {}) {
  if (!habit?.id) return habitLogs(habit)
  if (habit.source !== 'cloud') return habitLogs(habit)
  return applyHabitCheckDraft(habitLogs(habit), drafts[habit.id])
}

export function toggleHabitCheckDraft(drafts, habitId, date, currentlyChecked) {
  if (!habitId || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return { drafts: normalizeHabitCheckDrafts(drafts), changed: false }
  }
  const next = { ...normalizeHabitCheckDrafts(drafts) }
  const entry = {
    add: [...(next[habitId]?.add || [])],
    remove: [...(next[habitId]?.remove || [])],
  }

  if (currentlyChecked) {
    // Undo a pending add, otherwise queue an uncheck against cloud.
    if (entry.add.includes(date)) entry.add = entry.add.filter(day => day !== date)
    else if (!entry.remove.includes(date)) entry.remove.push(date)
  } else {
    // Undo a pending remove, otherwise queue a check against cloud.
    if (entry.remove.includes(date)) entry.remove = entry.remove.filter(day => day !== date)
    else if (!entry.add.includes(date)) entry.add.push(date)
  }

  entry.add = normalizeDateList(entry.add)
  entry.remove = normalizeDateList(entry.remove)
  if (!entry.add.length && !entry.remove.length) delete next[habitId]
  else next[habitId] = entry
  return { drafts: next, changed: true }
}

/**
 * Move overlapping local habit logs onto cloud-habit pending drafts, then return
 * remaining local habits (shadows removed) and updated drafts.
 */
export function absorbLocalHabitLogsIntoDrafts(cloudItems = [], localItems = [], drafts = {}) {
  const nextDrafts = normalizeHabitCheckDrafts(drafts)
  const cloudByKey = new Map()
  for (const item of cloudItems || []) {
    if (!item?.id) continue
    for (const key of habitDedupeKeys(item)) cloudByKey.set(key, item)
  }

  const keptLocal = []
  let absorbed = 0

  for (const local of localItems || []) {
    if (!local?.id) continue
    const match = habitDedupeKeys(local).map(key => cloudByKey.get(key)).find(Boolean)
    if (!match) {
      keptLocal.push(local)
      continue
    }
    const cloudChecked = new Set(habitLogs(match))
    const localChecked = habitLogs(local)
    const entry = {
      add: [...(nextDrafts[match.id]?.add || [])],
      remove: [...(nextDrafts[match.id]?.remove || [])],
    }
    for (const day of localChecked) {
      if (cloudChecked.has(day)) continue
      entry.remove = entry.remove.filter(value => value !== day)
      if (!entry.add.includes(day)) entry.add.push(day)
      absorbed += 1
    }
    entry.add = normalizeDateList(entry.add)
    entry.remove = normalizeDateList(entry.remove)
    if (entry.add.length || entry.remove.length) nextDrafts[match.id] = entry
    else delete nextDrafts[match.id]
  }

  return { localHabits: keptLocal, drafts: nextDrafts, absorbed }
}

export function listHabitCheckSyncActions(drafts = {}, cloudHabits = []) {
  const byId = new Map((cloudHabits || []).filter(item => item?.id).map(item => [item.id, item]))
  const actions = []
  for (const [habitId, entry] of Object.entries(normalizeHabitCheckDrafts(drafts))) {
    const habit = byId.get(habitId)
    if (!habit) continue
    for (const day of entry.add) actions.push({ habitId, day, type: 'check', version: habit.version })
    for (const day of entry.remove) actions.push({ habitId, day, type: 'uncheck', version: habit.version })
  }
  return actions
}

export function clearSyncedHabitCheck(drafts, habitId, day, type) {
  const next = normalizeHabitCheckDrafts(drafts)
  const entry = next[habitId]
  if (!entry) return next
  if (type === 'check') entry.add = entry.add.filter(value => value !== day)
  if (type === 'uncheck') entry.remove = entry.remove.filter(value => value !== day)
  if (!entry.add.length && !entry.remove.length) delete next[habitId]
  else next[habitId] = entry
  return next
}

export function isLikelyOfflineHabitError(problem) {
  const text = `${problem?.message || ''} ${problem?.errMsg || ''}`
  return /暂时无法连接|网络不太稳定|连接超时|request:fail|ERR_|ECONN|net::|Failed to fetch|timeout/i.test(text)
}
