import { reactive, watch } from 'vue'
import { migrateJob, validateJob, pendingJobs, today, isMoodChoice, normalizeHabit } from './domain.js'
import { makeId } from './platform.js'
import { loadCardStorage } from './lib/card-storage.js'
import {
  LOCAL_LIFE_BASE_KEYS,
  resolveLocalOwnerId,
  readScopedStorage,
  writeScopedStorage,
} from './lib/local-scope.js'

const KEY = 'kongdangqi-v1'
const BACKUP_KEY = 'kongdangqi-v1-before-card-migration'
const MOOD_KEY = LOCAL_LIFE_BASE_KEYS.mood
const MOOD_JOURNAL_KEY = LOCAL_LIFE_BASE_KEYS.moodJournal
const MOOD_PRIVACY_KEY = LOCAL_LIFE_BASE_KEYS.moodPrivacy
const MOOD_CLOUD_CACHE_KEY = LOCAL_LIFE_BASE_KEYS.moodCloudCache
const LIFE_TOOLS_KEY = LOCAL_LIFE_BASE_KEYS.lifeTools
const WEEKLY_LEARNING_KEY = LOCAL_LIFE_BASE_KEYS.weeklyLearning
const INTERVIEWS_KEY = LOCAL_LIFE_BASE_KEYS.interviews
const STORIES_KEY = LOCAL_LIFE_BASE_KEYS.stories
const SKILLS_KEY = LOCAL_LIFE_BASE_KEYS.skills
const HABIT_CHECK_DRAFTS_KEY = LOCAL_LIFE_BASE_KEYS.habitCheckDrafts

function currentOwnerId() {
  try {
    const saved = uni.getStorageSync('gap_session')
    const session = saved && typeof saved === 'object' ? saved : null
    return resolveLocalOwnerId(session)
  } catch {
    return 'guest'
  }
}

function readOwnerStorage(baseKey) {
  return readScopedStorage(baseKey, {
    ownerId: currentOwnerId(),
    getStorageSync: key => uni.getStorageSync(key),
  })
}

function writeOwnerStorage(baseKey, value) {
  return writeScopedStorage(baseKey, value, {
    ownerId: currentOwnerId(),
    setStorageSync: (key, next) => uni.setStorageSync(key, next),
    removeStorageSync: key => uni.removeStorageSync(key),
  })
}
// The product build must never create demonstration records for a new user.
const loaded = loadCardStorage({
  getStorageSync: key => uni.getStorageSync(key),
  setStorageSync: (key, value) => uni.setStorageSync(key, value),
  key: KEY,
  backupKey: BACKUP_KEY,
  migrateJob,
})
export const state = reactive(loaded.state)
export const storageStatus = reactive({ warning: loaded.warning, readable: loaded.readable })
watch(state, () => {
  if (!loaded.writable) return
  try {
    uni.setStorageSync(KEY, { version: 1, data: { profile: state.profile, jobs: state.jobs } })
    storageStatus.warning = ''
  } catch { storageStatus.warning = '保存失败：关闭应用后本次修改可能丢失。' }
}, { deep: true, flush: 'sync' })

export function saveCard(draft) {
  const error = validateJob(draft)
  if (error) return error
  const card = migrateJob(draft)
  for (const key of ['title', 'company', 'role', 'source', 'link', 'nextAction', 'material', 'note']) card[key] = (card[key] || '').trim()
  if (!card.nextAction) { card.nextDate = ''; card.actionDone = false }
  const index = state.jobs.findIndex(item => item.id === card.id)
  if (index < 0) {
    card.id = makeId(); card.createdAt = today(); state.jobs.unshift(card)
  } else {
    const previous = state.jobs[index]
    if (previous.status !== card.status) card.updates = [...previous.updates, { id: makeId(), date: today(), status: card.status, note: `状态改为${card.status}` }]
    if (previous.nextAction !== card.nextAction || previous.nextDate !== card.nextDate) card.actionDone = false
    state.jobs[index] = card
  }
  return ''
}

export function addUpdate(card, note, status) {
  if (!note?.trim()) return '请填写进展内容'
  card.status = status
  card.updates.push({ id: makeId(), date: today(), status, note: note.trim() })
  return ''
}

export function finishAction(card) {
  if (card.actionDone || !pendingJobs([card]).length) return
  card.actionDone = true
  card.updates.push({ id: makeId(), date: today(), status: card.status, note: `已完成下一动作：${card.nextAction}` })
}

export function removeCard(id) { state.jobs = state.jobs.filter(card => card.id !== id) }

// 今日心情只保留最近一次本机选择，不进入旧记录或云端投递数据。
export function readTodayMood(day) {
  try {
    const saved = readOwnerStorage(MOOD_KEY).value
    if (!saved) return { value: '', error: '' }
    const record = typeof saved === 'string' ? JSON.parse(saved) : saved
    return { value: record?.date === day && isMoodChoice(record?.value) ? record.value : '', error: '' }
  } catch {
    return { value: '', error: '本机心情记录读取失败，请检查设备存储。' }
  }
}

export function writeTodayMood(day, value) {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day) || (value && !isMoodChoice(value))) return '心情记录无效'
  try {
    writeOwnerStorage(MOOD_KEY, value ? { date: day, value } : null)
    return ''
  } catch {
    return '心情记录保存失败，请检查设备存储。'
  }
}

function normalizeMoodJournal(records) {
  if (!Array.isArray(records)) return []
  return records
    .filter(item => item && typeof item === 'object' && /^\d{4}-\d{2}-\d{2}$/.test(item.date || '') && isMoodChoice(item.mood))
    .map(item => ({
      id: item.id || makeId(),
      date: item.date,
      mood: item.mood,
      note: typeof item.note === 'string' ? item.note : '',
      credit: typeof item.credit === 'string' ? item.credit : '',
    }))
    .sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id))
}

// 心情日记本机保存多天记录与文字，不与云端投递数据混用。
export function readMoodJournal() {
  try {
    const saved = readOwnerStorage(MOOD_JOURNAL_KEY).value
    if (!saved) return { records: [], error: '' }
    const records = typeof saved === 'string' ? JSON.parse(saved) : saved
    return { records: normalizeMoodJournal(records), error: '' }
  } catch {
    return { records: [], error: '本机心情日记读取失败，请检查设备存储。' }
  }
}

export function writeMoodJournal(records) {
  if (!Array.isArray(records)) return '心情日记格式无效'
  try {
    writeOwnerStorage(MOOD_JOURNAL_KEY, normalizeMoodJournal(records))
    return ''
  } catch {
    return '心情日记保存失败，请检查设备存储。'
  }
}

export function readMoodPrivacy() {
  try {
    return { value: Boolean(readOwnerStorage(MOOD_PRIVACY_KEY).value), error: '' }
  } catch {
    return { value: false, error: '心情隐私设置读取失败，请检查设备存储。' }
  }
}

export function writeMoodPrivacy(value) {
  try {
    writeOwnerStorage(MOOD_PRIVACY_KEY, Boolean(value))
    return ''
  } catch {
    return '心情隐私设置保存失败，请检查设备存储。'
  }
}

function normalizeMoodCloudCache(byDay) {
  if (!byDay || typeof byDay !== 'object' || Array.isArray(byDay)) return {}
  const next = {}
  for (const [day, entry] of Object.entries(byDay)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !entry || typeof entry !== 'object') continue
    const value = entry.value || entry.mood || ''
    if (!isMoodChoice(value)) continue
    next[day] = {
      id: entry.id || `cloud:${day}`,
      day,
      date: day,
      value,
      mood: value,
      note: typeof entry.note === 'string' ? entry.note : '',
      credit: typeof entry.credit === 'string' ? entry.credit : '',
      version: Number.isInteger(entry.version) ? entry.version : entry.version,
      created_at: entry.created_at || null,
      updated_at: entry.updated_at || null,
      source: 'cloud',
    }
  }
  return next
}

/** Cached cloud mood details (including history beyond the writable window). */
export function readMoodCloudCache() {
  try {
    const saved = readOwnerStorage(MOOD_CLOUD_CACHE_KEY).value
    if (!saved) return { byDay: {}, error: '' }
    const raw = typeof saved === 'string' ? JSON.parse(saved) : saved
    return { byDay: normalizeMoodCloudCache(raw), error: '' }
  } catch {
    return { byDay: {}, error: '本机心情云端缓存读取失败，请检查设备存储。' }
  }
}

export function writeMoodCloudCache(byDay) {
  try {
    writeOwnerStorage(MOOD_CLOUD_CACHE_KEY, normalizeMoodCloudCache(byDay))
    return ''
  } catch {
    return '本机心情云端缓存保存失败，请检查设备存储。'
  }
}

// 生活计划与习惯只保存在当前设备，并按登录账号分区（CLOUD-12）。
export function readLifeTools() {
  try {
    const saved = readOwnerStorage(LIFE_TOOLS_KEY).value
    if (!saved) {
      return { plans: [], habits: [], habitsInitialized: false, cloudHabitDefaultsEnsured: false, error: '' }
    }
    const data = typeof saved === 'string' ? JSON.parse(saved) : saved
    if (!data || !Array.isArray(data.plans) || !Array.isArray(data.habits)) throw new Error('invalid local data')
    return {
      plans: data.plans,
      habits: data.habits.map(normalizeHabit),
      habitsInitialized: data.habitsInitialized !== false,
      cloudHabitDefaultsEnsured: Boolean(data.cloudHabitDefaultsEnsured),
      error: '',
    }
  } catch {
    return {
      plans: [],
      habits: [],
      habitsInitialized: true,
      cloudHabitDefaultsEnsured: true,
      error: '本机生活记录读取失败，请检查设备存储。',
    }
  }
}

export function writeLifeTools({ plans, habits, habitsInitialized, cloudHabitDefaultsEnsured }) {
  if (!Array.isArray(plans) || !Array.isArray(habits)) return '生活记录格式无效'
  try {
    const previous = readOwnerStorage(LIFE_TOOLS_KEY).value
    const previousData = previous && typeof previous === 'string' ? JSON.parse(previous) : previous
    writeOwnerStorage(LIFE_TOOLS_KEY, {
      plans,
      habits: habits.map(normalizeHabit),
      habitsInitialized: habitsInitialized ?? (previous ? previousData.habitsInitialized !== false : false),
      cloudHabitDefaultsEnsured: cloudHabitDefaultsEnsured ?? Boolean(previousData?.cloudHabitDefaultsEnsured),
    })
    return ''
  } catch { return '本机保存失败，请检查设备存储。' }
}

export function readHabitCheckDrafts() {
  try {
    const saved = readOwnerStorage(HABIT_CHECK_DRAFTS_KEY).value
    if (!saved) return { drafts: {}, error: '' }
    const data = typeof saved === 'string' ? JSON.parse(saved) : saved
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('invalid habit check drafts')
    return { drafts: data, error: '' }
  } catch {
    return { drafts: {}, error: '本机习惯打卡草稿读取失败，请检查设备存储。' }
  }
}

export function writeHabitCheckDrafts(drafts) {
  if (!drafts || typeof drafts !== 'object' || Array.isArray(drafts)) return '习惯打卡草稿格式无效'
  try {
    writeOwnerStorage(HABIT_CHECK_DRAFTS_KEY, drafts)
    return ''
  } catch {
    return '本机习惯打卡草稿保存失败，请检查设备存储。'
  }
}

export function readWeeklyLearning() {
  try { return { value: readOwnerStorage(WEEKLY_LEARNING_KEY).value || null, error: '' } }
  catch { return { value: null, error: '本周学习记录读取失败，请检查设备存储。' } }
}

export function writeWeeklyLearning(value) {
  try { writeOwnerStorage(WEEKLY_LEARNING_KEY, value || null); return '' }
  catch { return '本周学习记录保存失败，请检查设备存储。' }
}

export function readInterviewReviews() {
  try {
    const saved = readOwnerStorage(INTERVIEWS_KEY).value
    if (!saved) return { records: [], error: '' }
    const records = typeof saved === 'string' ? JSON.parse(saved) : saved
    if (!Array.isArray(records)) throw new Error('invalid interview reviews')
    return { records, error: '' }
  } catch { return { records: [], error: '面试复盘读取失败，请检查设备存储。' } }
}

export function writeInterviewReviews(records) {
  if (!Array.isArray(records)) return '复盘记录格式无效'
  try { writeOwnerStorage(INTERVIEWS_KEY, records); return '' }
  catch { return '复盘保存失败，请检查设备存储。' }
}

export function readCareerStories() {
  try {
    const saved = readOwnerStorage(STORIES_KEY).value
    if (!saved) return { records: [], error: '' }
    const records = typeof saved === 'string' ? JSON.parse(saved) : saved
    if (!Array.isArray(records)) throw new Error('invalid career stories')
    return { records, error: '' }
  } catch { return { records: [], error: '职业经历读取失败，请检查设备存储。' } }
}

export function writeCareerStories(records) {
  if (!Array.isArray(records)) return '职业经历格式无效'
  try { writeOwnerStorage(STORIES_KEY, records); return '' }
  catch { return '职业经历保存失败，请检查设备存储。' }
}

export function readSkillGoals() {
  try {
    const saved = readOwnerStorage(SKILLS_KEY).value
    if (!saved) return { records: [], error: '' }
    const records = typeof saved === 'string' ? JSON.parse(saved) : saved
    if (!Array.isArray(records)) throw new Error('invalid skill goals')
    return { records, error: '' }
  } catch { return { records: [], error: '学习目标读取失败，请检查设备存储。' } }
}

export function writeSkillGoals(records) {
  if (!Array.isArray(records)) return '学习目标格式无效'
  try { writeOwnerStorage(SKILLS_KEY, records); return '' }
  catch { return '学习目标保存失败，请检查设备存储。' }
}
