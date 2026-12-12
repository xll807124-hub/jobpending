<script setup>
import { computed, nextTick, reactive, ref, watch } from 'vue'
import { onHide, onLoad, onShow } from '@dcloudio/uni-app'
import { today, nowTime, habitTemplates, habitIconOptions, normalizeHabitIcon, habitLogs, habitStreakDays, toggleHabitDate, validateHabit, validateHabitTitleUnique, moodOptionList, moodOption, defaultMoodNote, validateMoodJournal } from '../../domain.js'

// Capture function references once. Async regenerator + minify can shadow the domain
// module binding inside save handlers (local consts compressed to the same short name).
const checkHabitFields = validateHabit
const checkMoodEntry = validateMoodJournal
const toHabitIcon = normalizeHabitIcon
const streakDays = habitStreakDays
import { makeId, isMiniProgram } from '../../platform.js'
import { readLifeTools, writeLifeTools, readHabitCheckDrafts, writeHabitCheckDrafts, readTodayMood, writeTodayMood, readMoodJournal, writeMoodJournal, readMoodPrivacy, writeMoodPrivacy, readMoodCloudCache, writeMoodCloudCache } from '../../store.js'
import { hasSession, createOperationId } from '../../lib/request.js'
import { reminderApi, askAndRegisterReminder, reminderErrorText, reminderSessionKey } from '../../lib/reminder-api.js'
import { hasFutureReminderStart, reminderKindOnPlanSave } from '../../lib/reminder-rules.js'
import {
  lifeApi,
  describeLifeError,
  isFeatureDisabled,
  isHabitTitleConflict,
  isUnknownPlanFieldError,
  isProcessingResult,
  habitFromCloud,
  habitToCloudBody,
  moodFromCloud,
  moodWriteVersion,
  planFromCloud,
  planToCloudBody,
  planScheduleEchoed,
  lifeCapabilities,
} from '../../lib/life-api.js'
const mapHabitFromCloud = habitFromCloud
const toHabitCloudBody = habitToCloudBody
const mapMoodFromCloud = moodFromCloud
const toMoodWriteVersion = moodWriteVersion
import { requireCloudOrLocal, settleCloudOperation, mergeById, promptHabitSaveDestination } from '../../lib/life-sync.js'
import {
  buildLocalHabitDefaults,
  mergeHabitsPreferCloud,
  missingHabitTemplates,
  purgeLocalHabitShadows,
  shouldSeedLocalHabitDefaults,
} from '../../lib/life-habit-defaults.js'
import {
  absorbLocalHabitLogsIntoDrafts,
  applyHabitCheckDraft,
  clearSyncedHabitCheck,
  countPendingHabitChecks,
  effectiveHabitLogs,
  isLikelyOfflineHabitError,
  listHabitCheckSyncActions,
  normalizeHabitCheckDrafts,
  toggleHabitCheckDraft,
} from '../../lib/life-habit-sync.js'
import { createPagedList, loadMorePaged, createBottomLoadGate, resetPagedList } from '../../lib/paged-list.js'
import {
  MOOD_PAGE_SIZE,
  filterMoodPool,
  sliceMoodPage,
  previousMonthAnchor,
  pickOlderMoodDays,
  mergeMoodCloudCache,
} from '../../lib/mood-list.js'
import Icon from '../../components/Icon.vue'
import LocalSaveSwitch from '../../components/LocalSaveSwitch.vue'
import FeatureDisabledBanner from '../../components/FeatureDisabledBanner.vue'
import SaveStateHint from '../../components/SaveStateHint.vue'
import DatePickerField from '../../components/DatePickerField.vue'
import TimePickerSheet from '../../components/TimePickerSheet.vue'
import MoodCalendar from '../../components/MoodCalendar.vue'
import HabitCalendar from '../../components/HabitCalendar.vue'
import { collectPlanMarkedDates } from '../../lib/calendar-marks.js'

const mode = ref('plan')
const localPlans = ref([])
const calendarCloudPlans = ref([])
const calendarMarksError = ref('')
let calendarPlansGeneration = 0
let calendarPlansSession = ''
const localHabits = ref([])
const cloudHabits = ref([])
const habitCheckDrafts = ref({})
const cloudPlanPage = reactive(createPagedList({ limit: lifeApi.pageLimit }))
const error = ref('')
const storageReadError = ref('')
const planCategories = ['求职', '学习', '生活', '运动']
const planEditing = ref(false)
const planTimePicking = ref(false)
const planCategoryOpen = ref(false)
const planDraft = ref({ id: '', title: '', category: '生活', date: today(), time: '', important: false })
const planSaveLocal = ref(false)
const planReminderPending = ref(null)
const dailyReminderPending = ref(null)
const planReminderMessage = ref('')
const planReminderState = ref(null)
const editingPlanReminderState = ref(null)
const habitTitle = ref('')
const habitGoal = ref('')
const habitIcon = ref('ToolHeart')
const habitIconById = ref({})
const habitEditId = ref('')
const habitEditSource = ref('')
const habitEditVersion = ref(null)
const habitEditTemplateId = ref('')
const habitEditing = ref(false)
const habitSaveLocal = ref(false)

function loadHabitIconMap() {
  try {
    const value = uni.getStorageSync('gap-habit-icons-v1')
    habitIconById.value = value && typeof value === 'object' ? value : {}
  } catch {
    habitIconById.value = {}
  }
}

function rememberHabitIcon(id, icon) {
  if (!id) return
  const next = { ...habitIconById.value, [id]: toHabitIcon(icon) }
  habitIconById.value = next
  try { uni.setStorageSync('gap-habit-icons-v1', next) } catch { /* keep in-memory */ }
}
let habitReturnFocus = null
const selectedDate = ref(today())
const busy = ref(false)
const featureDisabled = ref(false)
const pendingOperationId = ref('')
const saveKind = ref('idle')
/** @type {import('vue').Ref<Record<string, { id: string, operationId: string, snapshot: Record<string, unknown> }>>} */
const pendingHabitDeletes = ref({})
const cloudMoodVersion = ref(null)
const cloudMoodByDay = ref({})

function isDeletingHabit(item) {
  return Boolean(item?.id && pendingHabitDeletes.value[item.id])
}

function markPendingHabitDelete(item, operationId = '') {
  if (!item?.id) return
  pendingHabitDeletes.value = {
    ...pendingHabitDeletes.value,
    [item.id]: {
      id: item.id,
      operationId: operationId || '',
      snapshot: { ...item },
    },
  }
}

function clearPendingHabitDelete(id) {
  if (!id || !pendingHabitDeletes.value[id]) return
  const next = { ...pendingHabitDeletes.value }
  delete next[id]
  pendingHabitDeletes.value = next
}

function cloudHasHabit(id) {
  return cloudHabits.value.some(item => item.id === id)
}

async function pollHabitDeleteUntilSettled(operationId, { attempts = 8, delayMs = 300 } = {}) {
  if (!operationId) return null
  for (let i = 0; i < attempts; i += 1) {
    const op = await lifeApi.operation(operationId)
    if (op?.status === 'completed' || op?.status === 'failed') return op
    await new Promise(resolve => setTimeout(resolve, delayMs))
  }
  return { status: 'processing', id: operationId }
}

async function watchPendingHabitDelete(id) {
  const entry = pendingHabitDeletes.value[id]
  if (!entry?.operationId) return
  try {
    const settled = await settleCloudOperation(
      { id: entry.operationId, status: 'processing', httpStatus: 202 },
      { poll: (operationId) => pollHabitDeleteUntilSettled(operationId) },
    )
    if (settled.status === 'failed') {
      clearPendingHabitDelete(id)
      error.value = settled.message || '删除失败，请稍后重试'
      await loadCloudHabits()
      return
    }
    await loadCloudHabits()
    if (settled.status === 'completed' || !cloudHasHabit(id)) {
      clearPendingHabitDelete(id)
      const nextDrafts = { ...normalizeHabitCheckDrafts(habitCheckDrafts.value) }
      delete nextDrafts[id]
      persistHabitCheckDrafts(nextDrafts)
    }
  } catch (problem) {
    error.value = describeLifeError(problem)
  }
}

function clearPendingOperation() {
  pendingOperationId.value = ''
  if (saveKind.value === 'processing' || saveKind.value === 'submitting') saveKind.value = 'idle'
}

async function checkPendingOperation() {
  if (!pendingOperationId.value || busy.value) return
  busy.value = true
  try {
    const op = await lifeApi.operation(pendingOperationId.value)
    if (op?.status === 'completed') {
      clearPendingOperation()
      await Promise.all([loadCloudHabits(), loadCloudPlans({ append: false })])
      if (habitEditing.value) closeHabit()
      uni.showToast({ title: '操作已确认', icon: 'success' })
      return
    }
    if (op?.status === 'failed') {
      error.value = op.message || '操作失败，请保留原操作 ID 后重试'
      saveKind.value = 'processing'
      return
    }
    error.value = '原操作仍在确认中，请稍后按原操作 ID 重试'
    saveKind.value = 'processing'
  } catch (problem) {
    error.value = describeLifeError(problem)
  } finally {
    busy.value = false
  }
}

const habits = computed(() => mergeHabitsPreferCloud(
  cloudHabits.value,
  localHabits.value.map(item => ({ ...item, source: item.source || 'local' })),
))
const localHabitShadowCount = computed(() => purgeLocalHabitShadows(
  cloudHabits.value,
  localHabits.value,
).removed.length)
const cloudHabitsLoadOk = ref(false)
let ensuringCloudHabitDefaults = false
const visibleHabits = computed(() => {
  const byId = new Map(habits.value.map(item => [item.id, item]))
  for (const pending of Object.values(pendingHabitDeletes.value)) {
    if (!byId.has(pending.id) && pending.snapshot) {
      byId.set(pending.id, { ...pending.snapshot, source: pending.snapshot.source || 'cloud' })
    }
  }
  return [...byId.values()]
})
const planListTitle = computed(() => `${Number(selectedDate.value.slice(5, 7))}月${Number(selectedDate.value.slice(8))}日今日事项`)
const monthLabel = computed(() => `${selectedDate.value.slice(0, 7).replace('-', '年')}月`)
const mood = ref('')
const moodRecords = ref([])
const moodQuery = ref('')
const moodPrivacy = ref(false)
const moodEditing = ref(false)
const moodDraft = ref({ id: '', date: today(), mood: 'good', note: '', credit: '' })
const moodSaveLocal = ref(false)
const moodReadError = ref('')
const moodCalendarOpen = ref(false)
const moodCalendarSelected = ref(today())
const moodReadOnly = computed(() => moodDraft.value.source === 'cloud' && !recentDates.value.includes(moodDraft.value.date))
const moodCalendarItems = ref([])
const moodCalendarLoading = ref(false)
const moodCalendarError = ref('')
const cloudMoodStreakDays = ref(0)
const moodVisibleCount = ref(MOOD_PAGE_SIZE)
const moodListLoading = ref(false)
const moodHistoryExhausted = ref(false)
const moodRecordedDays = ref([])
let moodCalendarRequest = 0
let moodCalendarRange = { period: 'month', anchor: today() }
const categoryFilter = ref('全部')
const moodOptions = moodOptionList
const pageTitle = computed(() => ({ plan: '每日生活计划', habit: '健康习惯打卡', mood: '心情记录本' })[mode.value])
const plans = computed(() => mergeById(
  cloudPlanPage.items,
  localPlans.value.filter(item => item.date === selectedDate.value).map(item => ({ ...item, source: item.source || 'local' })),
))
const planMarkedDates = computed(() => collectPlanMarkedDates({
  localPlans: localPlans.value,
  cloudPlans: calendarCloudPlans.value,
  selectedDayPlans: cloudPlanPage.items,
}))
const dailyPlans = computed(() => plans.value)
const visiblePlans = computed(() => dailyPlans.value.filter(item => categoryFilter.value === '全部' || item.category === categoryFilter.value))
const moodPool = computed(() => filterMoodPool(moodRecords.value, {
  anchor: moodCalendarSelected.value || today(),
  query: moodQuery.value,
  matchText: item => [item.date, moodOption(item.mood)?.label || '', item.note, item.credit].join(' '),
}))
const visibleMoods = computed(() => sliceMoodPage(moodPool.value, moodVisibleCount.value))
const moodCanLoadMore = computed(() => {
  if (moodPool.value.length > moodVisibleCount.value) return true
  return hasSession() && !moodHistoryExhausted.value
})

function rememberMoodRecordedDays(items = []) {
  const next = new Set(moodRecordedDays.value)
  for (const item of items) {
    const day = item?.day || item?.date
    if (day && /^\d{4}-\d{2}-\d{2}$/.test(day) && (item?.value || item?.mood)) next.add(day)
  }
  for (const [day, entry] of Object.entries(cloudMoodByDay.value || {})) {
    if (entry?.value || entry?.mood) next.add(day)
  }
  for (const item of moodRecords.value) {
    if (item?.date) next.add(item.date)
  }
  moodRecordedDays.value = [...next].sort((a, b) => b.localeCompare(a))
}

function persistCloudMoodCache(map = cloudMoodByDay.value) {
  writeMoodCloudCache(map)
}

function applyCloudMoodEntries(entries = []) {
  const merged = mergeMoodCloudCache(cloudMoodByDay.value, entries)
  cloudMoodByDay.value = merged
  rememberMoodRecordedDays(entries)
  persistCloudMoodCache(merged)
}
function moodForDay(day) {
  const cloud = cloudMoodByDay.value[day]?.value
  if (cloud) return cloud
  const record = moodRecords.value.find(item => item.date === day)
  if (record) return record.mood
  return day === today() ? mood.value : ''
}
const moodMarkers = computed(() => {
  const map = {}
  for (const item of moodRecords.value) {
    if (item?.date && item?.mood) map[item.date] = item.mood
  }
  for (const [day, entry] of Object.entries(cloudMoodByDay.value || {})) {
    if (entry?.value) map[day] = entry.value
  }
  for (const entry of moodCalendarItems.value) {
    if (entry?.day && entry?.value) map[entry.day] = entry.value
  }
  if (mood.value) map[today()] = map[today()] || mood.value
  return map
})
const moodStreakDays = computed(() => {
  if (hasSession()) return cloudMoodStreakDays.value
  return streakDays({ logs: moodRecords.value.filter(item => item?.mood).map(item => item.date) })
})
async function loadMoodCalendar({ period, anchor }) {
  moodCalendarRange = { period, anchor }
  if (!hasSession()) return
  const requestId = ++moodCalendarRequest
  moodCalendarItems.value = []
  moodCalendarLoading.value = true
  moodCalendarError.value = ''
  try {
    const result = await lifeApi.listMoodCalendar(period, anchor)
    if (requestId === moodCalendarRequest && moodCalendarOpen.value) {
      moodCalendarItems.value = Array.isArray(result?.items) ? result.items : []
      rememberMoodRecordedDays(moodCalendarItems.value)
    }
  } catch (problem) {
    if (requestId === moodCalendarRequest) moodCalendarError.value = describeLifeError(problem)
  } finally {
    if (requestId === moodCalendarRequest) moodCalendarLoading.value = false
  }
}
function toggleMoodCalendar() {
  moodCalendarOpen.value = !moodCalendarOpen.value
  if (moodCalendarOpen.value) {
    const anchor = moodCalendarSelected.value || today()
    loadMoodCalendar({ period: 'month', anchor })
  } else {
    moodCalendarRequest += 1
    moodCalendarItems.value = []
  }
}
/** Month calendar: close panel and jump the week strip to the chosen day. */
function selectMoodCalendarDay(day) {
  if (!day || day > today()) return
  moodCalendarSelected.value = day
  moodCalendarOpen.value = false
  moodCalendarRequest += 1
  moodCalendarItems.value = []
  resetMoodListPaging()
}
function goMoodToday() {
  moodCalendarSelected.value = today()
  moodCalendarOpen.value = false
  moodCalendarRequest += 1
  moodCalendarItems.value = []
  resetMoodListPaging()
}
/** Week strip / explicit record entry: open the mood editor for that day. */
async function openMoodForDay(day) {
  if (!day || day > today()) return
  moodCalendarSelected.value = day
  moodCalendarOpen.value = false
  const cloudMarker = cloudMoodByDay.value[day]?.value || moodCalendarItems.value.some(item => item.day === day && item.value)
  if (hasSession() && (cloudMarker || !recentDates.value.includes(day))) {
    try {
      const cloud = await lifeApi.getMood(day)
      if (cloud?.value) {
        const mapped = mapMoodFromCloud(cloud, day)
        openMood({
          id: mapped.id,
          date: day,
          mood: mapped.mood,
          note: mapped.note,
          credit: mapped.credit,
          version: mapped.version,
          created_at: mapped.created_at,
          source: 'cloud',
        })
        return
      }
    } catch (problem) {
      if (cloudMarker) {
        error.value = describeLifeError(problem)
        return
      }
    }
  }
  const existing = moodRecords.value.find(item => item.date === day)
  if (existing) {
    openMood(existing)
    return
  }
  openMood({
    id: '',
    date: day,
    mood: moodForDay(day) || 'good',
    note: '',
    credit: '',
    source: hasSession() && recentDates.value.includes(day) ? 'cloud' : 'local',
  })
}
function rebuildMoodRecords(localRecords = null) {
  const locals = Array.isArray(localRecords) ? localRecords : (readMoodJournal().records || [])
  const byDate = new Map()
  for (const item of locals) {
    byDate.set(item.date, { ...item, source: item.source || 'local' })
  }
  for (const [day, cloud] of Object.entries(cloudMoodByDay.value || {})) {
    if (!cloud?.value) continue
    byDate.set(day, {
      id: cloud.id || `cloud:${day}`,
      date: day,
      mood: cloud.value,
      note: cloud.note || '',
      credit: cloud.credit || '',
      version: cloud.version,
      source: 'cloud',
    })
  }
  moodRecords.value = [...byDate.values()].sort((a, b) => String(b.date).localeCompare(String(a.date)))
}
const weekDates = computed(() => {
  const current = new Date(`${selectedDate.value}T12:00:00`)
  const monday = new Date(current)
  monday.setDate(current.getDate() - (current.getDay() + 6) % 7)
  return Array.from({ length: 7 }, (_, index) => {
    const date = new Date(monday)
    date.setDate(monday.getDate() + index)
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
  })
})
const recentDates = computed(() => Array.from({ length: 7 }, (_, index) => {
  const date = new Date(`${today()}T12:00:00`)
  date.setDate(date.getDate() - 6 + index)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}))
const moodPreviewDates = computed(() => {
  const anchor = moodCalendarSelected.value || today()
  const current = new Date(`${anchor}T12:00:00`)
  const monday = new Date(current)
  monday.setDate(current.getDate() - (current.getDay() + 6) % 7)
  return Array.from({ length: 7 }, (_, index) => {
    const date = new Date(monday)
    date.setDate(monday.getDate() + index)
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
  })
})
const checkedToday = computed(() => habits.value.filter(item => habitCheckedDays(item).includes(today())).length)
const pendingHabitCheckCount = computed(() => countPendingHabitChecks(habitCheckDrafts.value))
const habitCalendarOpenId = ref('')
const habitHistoryDays = ref([])
const habitHistoryError = ref('')
const habitHistoryLoading = ref(false)
let habitHistoryRequest = 0
let habitHistoryRange = { period: 'week', anchor: today() }

function habitCheckedDays(item) {
  return effectiveHabitLogs(item, habitCheckDrafts.value)
}

function habitCalendarCheckedDays(item) {
  if (item?.source !== 'cloud') return habitLogs(item)
  return applyHabitCheckDraft(habitHistoryDays.value, habitCheckDrafts.value[item.id])
}

function persistHabitCheckDrafts(next) {
  const drafts = normalizeHabitCheckDrafts(next)
  const problem = writeHabitCheckDrafts(drafts)
  if (problem) {
    error.value = problem
    return false
  }
  habitCheckDrafts.value = drafts
  return true
}

function queueHabitCheckOffline(item, day, currentlyChecked) {
  if (!item?.id) return false
  const result = toggleHabitCheckDraft(habitCheckDrafts.value, item.id, day, currentlyChecked)
  if (!result.changed) return false
  if (!persistHabitCheckDrafts(result.drafts)) return false
  uni.showToast({ title: '已先记在本机，联网后同步', icon: 'none' })
  return true
}

function clearHabitCheckDraftDay(habitId, day) {
  let next = clearSyncedHabitCheck(habitCheckDrafts.value, habitId, day, 'check')
  next = clearSyncedHabitCheck(next, habitId, day, 'uncheck')
  return persistHabitCheckDrafts(next)
}

async function syncPendingHabitChecks() {
  if (!hasSession()) return
  let drafts = normalizeHabitCheckDrafts(habitCheckDrafts.value)
  if (!countPendingHabitChecks(drafts)) return
  if (!cloudHabits.value.length) await loadCloudHabits()
  const actions = listHabitCheckSyncActions(drafts, cloudHabits.value)
  for (const action of actions) {
    const habit = cloudHabits.value.find(row => row.id === action.habitId)
    if (!habit) continue
    try {
      if (action.type === 'check') await lifeApi.checkHabit(habit.id, action.day, habit.version)
      else await lifeApi.uncheckHabit(habit.id, action.day, habit.version)
      drafts = clearSyncedHabitCheck(drafts, action.habitId, action.day, action.type)
      persistHabitCheckDrafts(drafts)
      await loadCloudHabits()
    } catch (problem) {
      if (isFeatureDisabled(problem) || isLikelyOfflineHabitError(problem)) return
      error.value = describeLifeError(problem)
      await loadCloudHabits()
      return
    }
  }
}

async function absorbAndSyncHabitChecks() {
  if (!hasSession()) return
  const absorbed = absorbLocalHabitLogsIntoDrafts(cloudHabits.value, localHabits.value, habitCheckDrafts.value)
  const draftsChanged = JSON.stringify(absorbed.drafts) !== JSON.stringify(normalizeHabitCheckDrafts(habitCheckDrafts.value))
  const localChanged = absorbed.localHabits.length !== localHabits.value.length
    || absorbed.localHabits.some((item, index) => item.id !== localHabits.value[index]?.id)
  if (draftsChanged) persistHabitCheckDrafts(absorbed.drafts)
  if (localChanged) saveLocalLife(localPlans.value, absorbed.localHabits)
  await syncPendingHabitChecks()
}

async function loadHabitHistory(item, { period, anchor }) {
  habitHistoryRange = { period, anchor }
  if (item?.source !== 'cloud') return
  const requestId = ++habitHistoryRequest
  habitHistoryLoading.value = true
  habitHistoryError.value = ''
  habitHistoryDays.value = []
  try {
    const result = await lifeApi.listHabitChecks(item.id, period, anchor)
    if (requestId === habitHistoryRequest && habitCalendarOpenId.value === item.id) {
      habitHistoryDays.value = Array.isArray(result?.checked_days) ? result.checked_days : []
    }
  } catch (problem) {
    if (requestId === habitHistoryRequest) habitHistoryError.value = describeLifeError(problem)
  } finally {
    if (requestId === habitHistoryRequest) habitHistoryLoading.value = false
  }
}

function toggleHabitCalendar(item) {
  if (!item?.id || isDeletingHabit(item)) return
  habitCalendarOpenId.value = habitCalendarOpenId.value === item.id ? '' : item.id
  habitHistoryRequest += 1
  habitHistoryDays.value = []
  habitHistoryError.value = ''
  if (habitCalendarOpenId.value) loadHabitHistory(item, { period: 'week', anchor: today() })
}

function displayHabitStreak(item) {
  if (item?.source === 'cloud') {
    const draft = habitCheckDrafts.value[item.id]
    if (draft && (draft.add?.length || draft.remove?.length)) {
      return streakDays({ logs: habitCheckedDays(item) })
    }
    if (Number.isInteger(item.streak_days)) return item.streak_days
  }
  return streakDays(item)
}


const weekCalendarOpen = ref(false)

function closeWeekCalendar() {
  weekCalendarOpen.value = false
}

function toggleWeekCalendar() {
  weekCalendarOpen.value = !weekCalendarOpen.value
}

/** 周历卡片留白：收起时展开月历；展开时点空白收起，回到所选日期的周条。 */
function onWeekPanelBlankTap() {
  weekCalendarOpen.value = !weekCalendarOpen.value
}

function onWeekPickerOpenChange(isOpen) {
  if (!isOpen) weekCalendarOpen.value = false
}

function selectWeekDay(day) {
  if (!day) return
  selectedDate.value = day
  closeWeekCalendar()
}

function shiftWeek(days) {
  const date = new Date(`${selectedDate.value}T12:00:00`)
  date.setDate(date.getDate() + days)
  selectedDate.value = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
  closeWeekCalendar()
}

async function loadCloudHabits() {
  if (!hasSession()) {
    cloudHabits.value = []
    cloudHabitsLoadOk.value = false
    return false
  }
  try {
    const page = await lifeApi.listHabits()
    const items = Array.isArray(page?.items) ? page.items : Array.isArray(page) ? page : []
    cloudHabits.value = items.map(item => {
      const mapped = mapHabitFromCloud(item)
      const template = habitTemplates.find(row => row.templateId === mapped.templateId || row.title === mapped.title)
      const localMatch = localHabits.value.find(row => row.id === mapped.id)
      return {
        ...mapped,
        icon: toHabitIcon(
          mapped.icon
          || habitIconById.value[mapped.id]
          || localMatch?.icon
          || template?.icon
          || 'ToolHeart',
        ),
      }
    })
    cloudHabitsLoadOk.value = true
    return true
  } catch (problem) {
    cloudHabitsLoadOk.value = false
    error.value = describeLifeError(problem)
    return false
  }
}

async function ensureCloudHabitDefaults() {
  if (!hasSession() || ensuringCloudHabitDefaults || !cloudHabitsLoadOk.value) return
  const saved = readLifeTools()
  if (saved.error || saved.cloudHabitDefaultsEnsured) return
  const missing = missingHabitTemplates(habitTemplates, cloudHabits.value)
  ensuringCloudHabitDefaults = true
  try {
    for (const template of missing) {
      try {
        const created = await lifeApi.createHabit(toHabitCloudBody({
          title: template.title,
          goal: template.goal,
          icon: template.icon,
          templateId: template.templateId,
        }))
        const createdId = created?.id || created?.result?.id
        if (createdId) rememberHabitIcon(createdId, template.icon)
      } catch (problem) {
        if (isHabitTitleConflict(problem)) continue
        if (isFeatureDisabled(problem)) {
          featureDisabled.value = true
          break
        }
        error.value = describeLifeError(problem)
        return
      }
    }
    if (missing.length) await loadCloudHabits()
    writeLifeTools({
      plans: localPlans.value,
      habits: localHabits.value,
      habitsInitialized: true,
      cloudHabitDefaultsEnsured: true,
    })
  } finally {
    ensuringCloudHabitDefaults = false
  }
}

async function loadCloudPlans({ append = false } = {}) {
  if (!hasSession()) {
    resetPagedList(cloudPlanPage)
    cloudPlanPage.exhausted = true
    return
  }
  try {
    await loadMorePaged(
      cloudPlanPage,
      (cursor, limit) => lifeApi.listLifePlans({ day: selectedDate.value, cursor, limit }),
      { append, mapItem: planFromCloud },
    )
  } catch (problem) {
    error.value = describeLifeError(problem)
  }
}

async function loadCalendarCloudPlans() {
  const generation = ++calendarPlansGeneration
  const session = reminderSessionKey()
  calendarPlansSession = session
  calendarCloudPlans.value = []
  calendarMarksError.value = ''
  if (!hasSession() || mode.value !== 'plan') return
  try {
    const collected = []
    let cursor
    do {
      const page = await lifeApi.listLifePlans({ limit: 50, cursor })
      if (generation !== calendarPlansGeneration || session !== reminderSessionKey()) return
      collected.push(...(page?.items || []).map(planFromCloud))
      cursor = page?.next_cursor
    } while (cursor)
    calendarCloudPlans.value = collected
  } catch {
    if (generation === calendarPlansGeneration && session === reminderSessionKey()) calendarMarksError.value = '云端日期标记暂未读全，请重试'
  }
}

async function loadCloudMoods() {
  if (!hasSession()) {
    cloudMoodByDay.value = {}
    cloudMoodVersion.value = null
    cloudMoodStreakDays.value = 0
    moodHistoryExhausted.value = true
    return
  }
  const cached = readMoodCloudCache()
  if (cached.byDay && Object.keys(cached.byDay).length) {
    cloudMoodByDay.value = { ...cached.byDay }
    rememberMoodRecordedDays(Object.values(cached.byDay))
  }
  try {
    const page = await lifeApi.listMoods()
    cloudMoodStreakDays.value = Number.isInteger(page?.streak_days) ? page.streak_days : 0
    const fresh = []
    for (const item of page?.items || []) {
      const mapped = mapMoodFromCloud(item)
      if (!mapped?.day || !mapped.value) continue
      fresh.push(mapped)
    }
    applyCloudMoodEntries(fresh)
    const todayEntry = cloudMoodByDay.value[today()]
    if (todayEntry?.value) {
      mood.value = todayEntry.value
      cloudMoodVersion.value = toMoodWriteVersion(todayEntry) ?? null
    } else {
      try {
        const cloud = await lifeApi.getMood(today())
        cloudMoodVersion.value = toMoodWriteVersion(cloud) ?? null
        if (cloud?.value) {
          const mapped = mapMoodFromCloud(cloud, today())
          mood.value = mapped.value
          applyCloudMoodEntries([mapped])
        }
      } catch {
        /* keep local mood */
      }
    }
  } catch (problem) {
    if (isFeatureDisabled(problem)) featureDisabled.value = true
  }
}

async function discoverOlderMoodDays(beforeDay, need) {
  const already = new Set(moodRecords.value.map(item => item.date).filter(Boolean))
  for (const day of Object.keys(cloudMoodByDay.value || {})) already.add(day)
  let found = pickOlderMoodDays(moodRecordedDays.value, { beforeDay, already, limit: need })
  if (found.length >= need) return found

  let anchor = beforeDay
  for (let guard = 0; guard < 36 && found.length < need; guard += 1) {
    anchor = previousMonthAnchor(anchor)
    if (!anchor || anchor < '2000-01-01') break
    try {
      const result = await lifeApi.listMoodCalendar('month', anchor)
      rememberMoodRecordedDays(result?.items || [])
    } catch (problem) {
      if (isFeatureDisabled(problem)) featureDisabled.value = true
      break
    }
    found = pickOlderMoodDays(moodRecordedDays.value, { beforeDay, already, limit: need })
  }
  return found
}

async function fetchOlderCloudMoods(limit = MOOD_PAGE_SIZE) {
  if (!hasSession()) return 0
  const beforeDay = moodPool.value[moodPool.value.length - 1]?.date || moodCalendarSelected.value || today()
  const days = await discoverOlderMoodDays(beforeDay, limit)
  if (!days.length) return 0
  const fetched = []
  await Promise.all(days.map(async day => {
    try {
      const cloud = await lifeApi.getMood(day)
      const mapped = mapMoodFromCloud(cloud, day)
      if (mapped?.value) fetched.push(mapped)
    } catch {
      /* skip missing / failed days */
    }
  }))
  if (fetched.length) {
    applyCloudMoodEntries(fetched)
    rebuildMoodRecords()
  }
  return fetched.length
}

async function loadMoreMoods() {
  if (moodListLoading.value) return
  if (moodPool.value.length > moodVisibleCount.value) {
    moodVisibleCount.value += MOOD_PAGE_SIZE
    return
  }
  if (!hasSession() || moodHistoryExhausted.value) {
    moodHistoryExhausted.value = true
    return
  }
  moodListLoading.value = true
  try {
    const added = await fetchOlderCloudMoods(MOOD_PAGE_SIZE)
    if (!added) {
      moodHistoryExhausted.value = true
      return
    }
    moodVisibleCount.value += MOOD_PAGE_SIZE
  } catch (problem) {
    error.value = describeLifeError(problem)
  } finally {
    moodListLoading.value = false
  }
}

async function saveCloudPlan(draft, operationId) {
  const withSchedule = lifeCapabilities.planSchedule !== false
  const body = planToCloudBody(draft, { includeSchedule: withSchedule })
  const run = async payload => {
    if (draft.source === 'cloud' && draft.id) {
      return lifeApi.updateLifePlan(draft.id, draft.version, payload, operationId)
    }
    return lifeApi.createLifePlan(payload, operationId)
  }
  try {
    const saved = await run(body)
    if (isProcessingResult(saved)) {
      throw Object.assign(new Error(saved.message || '提交结果确认中，请保留原操作 ID 查询或重试'), {
        code: 'OPERATION_PROCESSING',
        operationId: saved.operation_id || saved.id,
      })
    }
    if (withSchedule) lifeCapabilities.planSchedule = true
    return { saved, schedulePersisted: withSchedule && planScheduleEchoed(saved, draft) }
  } catch (problem) {
    if (withSchedule && !operationId && isUnknownPlanFieldError(problem)) {
      lifeCapabilities.planSchedule = false
      const saved = await run(planToCloudBody(draft, { includeSchedule: false }))
      if (isProcessingResult(saved)) {
        throw Object.assign(new Error(saved.message || '提交结果确认中，请保留原操作 ID 查询或重试'), {
          code: 'OPERATION_PROCESSING',
          operationId: saved.operation_id || saved.id,
        })
      }
      return { saved, schedulePersisted: false }
    }
    throw problem
  }
}

const planBottomGate = createBottomLoadGate(() => {
  if (!cloudPlanPage.exhausted && !cloudPlanPage.loading) loadCloudPlans({ append: true })
})

const moodBottomGate = createBottomLoadGate(() => {
  if (moodCanLoadMore.value && !moodListLoading.value) loadMoreMoods()
})

function resetMoodListPaging() {
  moodVisibleCount.value = MOOD_PAGE_SIZE
  moodHistoryExhausted.value = !hasSession()
  moodBottomGate.reset()
}

watch(selectedDate, () => {
  if (mode.value === 'plan') loadCloudPlans({ append: false })
})

watch([moodCalendarSelected, moodQuery], () => {
  if (mode.value === 'mood') resetMoodListPaging()
})

onLoad(options => {
  mode.value = ['plan', 'habit', 'mood'].includes(options?.tool) ? options.tool : 'plan'
  uni.setNavigationBarTitle({ title: pageTitle.value })
})
onShow(async () => {
  if (calendarPlansSession !== reminderSessionKey()) {
    ++calendarPlansGeneration
    calendarCloudPlans.value = []
    calendarMarksError.value = ''
    resetPagedList(cloudPlanPage)
  }
  if (planReminderPending.value?.sessionKey !== reminderSessionKey()) planReminderPending.value = null
  if (dailyReminderPending.value?.sessionKey !== reminderSessionKey()) dailyReminderPending.value = null
  planReminderState.value = null
  if (mode.value === 'plan' && hasSession()) {
    try { planReminderState.value = await reminderApi.get() }
    catch { /* Plan saving remains available when reminders are unavailable. */ }
  }
  loadHabitIconMap()
  const saved = readLifeTools()
  localPlans.value = saved.plans
  localHabits.value = saved.habits.map(item => ({ ...item, icon: toHabitIcon(item.icon), source: 'local' }))
  error.value = saved.error
  storageReadError.value = saved.error
  const draftSaved = readHabitCheckDrafts()
  habitCheckDrafts.value = normalizeHabitCheckDrafts(draftSaved.drafts)
  if (draftSaved.error) error.value = draftSaved.error
  // 已登录：本机不再自动种四套基础习惯，避免与云端影子重复。未登录才允许本机默认播种。
  if (
    (mode.value === 'habit' || mode.value === 'plan')
    && shouldSeedLocalHabitDefaults({
      hasSession: hasSession(),
      habitsInitialized: saved.habitsInitialized,
      storageError: Boolean(saved.error),
    })
  ) {
    const defaults = buildLocalHabitDefaults(habitTemplates, saved.habits, makeId)
      .map(item => ({ ...item, icon: toHabitIcon(item.icon) }))
    const nextHabits = [...saved.habits.map(item => ({ ...item, icon: toHabitIcon(item.icon), source: 'local' })), ...defaults]
    const problem = writeLifeTools({ plans: saved.plans, habits: nextHabits, habitsInitialized: true })
    if (problem) error.value = problem
    else localHabits.value = nextHabits
  }
  await loadCloudHabits()
  if ((mode.value === 'habit' || mode.value === 'plan') && hasSession()) {
    await ensureCloudHabitDefaults()
    await absorbAndSyncHabitChecks()
  }
  for (const pending of Object.values(pendingHabitDeletes.value)) {
    if (pending.operationId) watchPendingHabitDelete(pending.id)
  }
  if (mode.value === 'plan') {
    await loadCloudPlans({ append: false })
    loadCalendarCloudPlans()
  }
  if (mode.value === 'mood') {
    const current = readTodayMood(today())
    mood.value = current.value
    const journal = readMoodJournal()
    moodReadError.value = journal.error
    const privacy = readMoodPrivacy()
    moodPrivacy.value = privacy.value
    error.value = journal.error || current.error || privacy.error || ''
    featureDisabled.value = false
    resetMoodListPaging()
    await loadCloudMoods()
    rebuildMoodRecords(journal.records || [])
    rememberMoodRecordedDays()
  }
})
onHide(() => { ++calendarPlansGeneration; calendarCloudPlans.value = []; calendarMarksError.value = '' })

function saveLocalLife(nextPlans, nextHabits) {
  if (storageReadError.value) { error.value = '本机记录未能读取，暂不能保存新内容，以免覆盖原记录。'; return false }
  const problem = writeLifeTools({ plans: nextPlans, habits: nextHabits })
  error.value = problem
  if (problem) return false
  localPlans.value = nextPlans
  localHabits.value = nextHabits.map(item => ({ ...item, source: 'local' }))
  return true
}

function cleanupLocalHabitShadows() {
  const { kept, removed } = purgeLocalHabitShadows(cloudHabits.value, localHabits.value)
  if (!removed.length) {
    uni.showToast({ title: '没有可清理的本机重复习惯', icon: 'none' })
    return
  }
  uni.showModal({
    title: '清理本机重复习惯？',
    content: `将删除 ${removed.length} 条与云端重复（或本机互相重复）的习惯，只影响本机，不会改云端记录。`,
    confirmText: '清理',
    success(result) {
      if (!result.confirm) return
      if (!saveLocalLife(localPlans.value, kept)) return
      uni.showToast({ title: `已清理 ${removed.length} 条`, icon: 'none' })
    },
  })
}

function openPlan(item = null) {
  planReminderPending.value = null
  planReminderMessage.value = ''
  editingPlanReminderState.value = null
  planDraft.value = item
    ? { id: item.id, title: item.title || '', category: item.category || '生活', date: item.date || selectedDate.value, time: item.time || '', important: Boolean(item.important), done: Boolean(item.done), version: item.version, source: item.source }
    : { id: '', title: '', category: '生活', date: selectedDate.value, time: '', important: false, done: false }
  planSaveLocal.value = item?.source === 'local'
  planCategoryOpen.value = false
  featureDisabled.value = false
  error.value = storageReadError.value
  planEditing.value = true
  if (item?.source === 'cloud' && item.id && hasSession()) {
    reminderApi.get(item.id).then(state => {
      if (planEditing.value && planDraft.value.id === item.id) editingPlanReminderState.value = state
    }).catch(() => { /* 提醒状态不可用时仍可编辑和保存事项 */ })
  }
}
function closePlan() {
  planTimePicking.value = false
  if (!planReminderPending.value?.planId) planReminderPending.value = null
  planCategoryOpen.value = false
  planEditing.value = false
  error.value = storageReadError.value
}
async function retryPlanReminderBinding() {
  const pending = planReminderPending.value
  if (!pending?.planId || busy.value) return
  if (!hasSession() || pending.sessionKey !== reminderSessionKey()) { planReminderPending.value = null; return }
  busy.value = true
  try {
    if (!pending.subscriptionId && pending.registration) {
      const result = await askAndRegisterReminder('before_start', pending.registration.templateId, pending.registration)
      pending.subscriptionId = result.subscriptionId
      pending.registration = null
    }
    await reminderApi.bind(pending.subscriptionId, pending.planId, pending.bindOperationId)
    planReminderPending.value = null
    planReminderMessage.value = '提醒已设置'
  } catch (problem) { planReminderMessage.value = reminderErrorText(problem) }
  finally { busy.value = false }
}
async function retryDailyReminderRegistration() {
  const pending = dailyReminderPending.value
  if (!pending || busy.value) return
  if (!hasSession() || pending.sessionKey !== reminderSessionKey()) { dailyReminderPending.value = null; return }
  busy.value = true
  try {
    if (!pending.subscriptionId && pending.registration) {
      const result = await askAndRegisterReminder('daily', pending.registration.templateId, pending.registration)
      pending.subscriptionId = result.subscriptionId
      pending.registration = null
    }
    await reminderApi.bind(pending.subscriptionId, pending.planId, pending.bindOperationId)
    dailyReminderPending.value = null
    planReminderMessage.value = '提醒已设置'
  } catch (problem) {
    if (problem.code === 'DAILY_WINDOW_PASSED') dailyReminderPending.value = null
    planReminderMessage.value = reminderErrorText(problem)
  }
  finally { busy.value = false }
}
function togglePlanCategory() {
  planCategoryOpen.value = !planCategoryOpen.value
}
function choosePlanCategory(category) {
  planDraft.value.category = category
  planCategoryOpen.value = false
}
async function savePlan(reminderKind = reminderKindOnPlanSave(planDraft.value, {
  saveLocal: planSaveLocal.value, state: editingPlanReminderState.value, miniProgram: isMiniProgram,
})) {
  if (busy.value) return
  const withReminder = reminderKind === 'before_start'
  if (!withReminder) planReminderPending.value = null
  const title = planDraft.value.title?.trim() || ''
  const date = planDraft.value.date
  const category = planDraft.value.category || '生活'
  const time = planDraft.value.time || ''
  const important = Boolean(planDraft.value.important)
  if (!title || title.length > 80) { error.value = '请填写不超过80字的想完成的事情'; return }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { error.value = '请选择计划日期'; return }
  if (important && (planSaveLocal.value || planDraft.value.source === 'local')) {
    const count = localPlans.value.filter(item => item.date === date && item.important && item.id !== planDraft.value.id).length
    if (count >= 3) { error.value = '一天先安排三件重要的事就好，可以取消勾选后保存'; return }
  }
  const gate = requireCloudOrLocal({ saveLocal: planSaveLocal.value })
  if (!gate.ok) { error.value = gate.message; return }
  if (withReminder && (gate.mode === 'local' || planDraft.value.source === 'local' || !hasFutureReminderStart(date, time) || !isMiniProgram)) {
    error.value = '请使用微信小程序保存云端计划，并设置尚未开始的时间'
    return
  }
  if (withReminder && planDraft.value.source === 'cloud' && planDraft.value.id && !['not_subscribed', 'needs_subscription'].includes(editingPlanReminderState.value?.plan_status)) {
    error.value = '请先确认这项计划的提醒状态'
    return
  }

  if (gate.mode === 'local' || planDraft.value.source === 'local') {
    const previous = localPlans.value.find(item => item.id === planDraft.value.id)
    const entry = previous
      ? { ...previous, title, category, date, time, important, source: 'local' }
      : { id: makeId(), title, category, date, time, important, done: false, source: 'local' }
    const next = previous
      ? localPlans.value.map(item => item.id === entry.id ? entry : item)
      : [entry, ...localPlans.value]
    if (saveLocalLife(next, localHabits.value)) {
      selectedDate.value = date
      closePlan()
      uni.showToast({ title: '事项已保存', icon: 'success' })
    }
    return
  }

  busy.value = true
  error.value = ''
  featureDisabled.value = false
  try {
    const draftKey = JSON.stringify([planDraft.value.id, title, date, time, category, important])
    if (planReminderPending.value?.draftKey !== draftKey) planReminderPending.value = null
    if (dailyReminderPending.value?.draftKey !== draftKey) dailyReminderPending.value = null
    planReminderMessage.value = ''
    if (reminderKind === 'daily' && !dailyReminderPending.value?.subscriptionId && !dailyReminderPending.value?.registration) {
      try {
        const permission = await askAndRegisterReminder('daily', planReminderState.value?.template_id)
        if (permission.accepted) dailyReminderPending.value = { draftKey, subscriptionId: permission.subscriptionId, saveOperationId: createOperationId(), bindOperationId: createOperationId(), sessionKey: reminderSessionKey() }
      } catch (problem) {
        if (problem.reminderPending) dailyReminderPending.value = { draftKey, registration: problem.reminderPending, saveOperationId: createOperationId(), bindOperationId: createOperationId(), sessionKey: reminderSessionKey() }
      }
    }
    if (withReminder && !planReminderPending.value?.subscriptionId) {
      try {
        const permission = await askAndRegisterReminder('before_start', planReminderState.value?.template_id, planReminderPending.value?.registration || {})
        if (permission.accepted) {
          const previous = planReminderPending.value
          planReminderPending.value = {
            draftKey, subscriptionId: permission.subscriptionId, saveOperationId: previous?.saveOperationId || createOperationId(), bindOperationId: previous?.bindOperationId || createOperationId(), sessionKey: reminderSessionKey(),
          }
        }
      } catch (problem) {
        if (problem.reminderPending) planReminderPending.value = {
          draftKey, registration: problem.reminderPending, saveOperationId: planReminderPending.value?.saveOperationId || createOperationId(), bindOperationId: planReminderPending.value?.bindOperationId || createOperationId(), sessionKey: reminderSessionKey(),
        }
      }
    }
    const result = await saveCloudPlan({
      ...planDraft.value,
      day: date,
      date,
      title,
      category,
      time,
      important,
      done: Boolean(planDraft.value.done),
    }, planReminderPending.value?.saveOperationId || dailyReminderPending.value?.saveOperationId)
    if (reminderKind === 'daily' && dailyReminderPending.value) {
      const planId = result.saved?.id || result.saved?.value?.id || planDraft.value.id
      dailyReminderPending.value.planId = planId
      if (dailyReminderPending.value.subscriptionId && planId) {
        try {
          await reminderApi.bind(dailyReminderPending.value.subscriptionId, planId, dailyReminderPending.value.bindOperationId)
          dailyReminderPending.value = null
        } catch (problem) {
          if (problem.code === 'DAILY_WINDOW_PASSED') dailyReminderPending.value = null
        }
      }
    }
    if (planReminderPending.value?.subscriptionId) {
      const planId = result.saved?.id || result.saved?.value?.id || planDraft.value.id
      if (planId) {
        try {
          await reminderApi.bind(planReminderPending.value.subscriptionId, planId, planReminderPending.value.bindOperationId)
          planReminderPending.value = null
        } catch (problem) {
          planReminderPending.value.planId = planId
        }
      } else planReminderPending.value = null
    }
    if (planReminderPending.value?.registration) {
      planReminderPending.value.planId = result.saved?.id || result.saved?.value?.id || planDraft.value.id
    }
    selectedDate.value = date
    await loadCloudPlans({ append: false })
    loadCalendarCloudPlans()
    closePlan()
    const toast = result.schedulePersisted || (!time && !important)
      ? '事项已保存'
      : '事项已保存（时间/重要暂仅本机）'
    uni.showToast({ title: toast, icon: result.schedulePersisted || (!time && !important) ? 'success' : 'none' })
  } catch (problem) {
    if (isFeatureDisabled(problem)) featureDisabled.value = true
    error.value = describeLifeError(problem)
  } finally {
    busy.value = false
  }
}

function openHabit(item = null, event = null) {
  if (item && isDeletingHabit(item)) return
  habitReturnFocus = event?.currentTarget?.focus ? event.currentTarget : null
  habitEditId.value = item?.id || ''
  habitEditSource.value = item?.source || ''
  habitEditVersion.value = item?.version ?? null
  habitEditTemplateId.value = item?.templateId || item?.template_id || ''
  habitTitle.value = item?.title || ''
  habitGoal.value = item?.goal || ''
  habitIcon.value = toHabitIcon(item?.icon || 'ToolHeart')
  habitSaveLocal.value = item?.source === 'local'
  featureDisabled.value = false
  error.value = storageReadError.value
  habitEditing.value = true
}
function closeHabit() {
  habitEditing.value = false
  habitEditId.value = ''
  habitEditSource.value = ''
  habitEditVersion.value = null
  habitEditTemplateId.value = ''
  habitTitle.value = ''
  habitGoal.value = ''
  habitIcon.value = 'ToolHeart'
  error.value = storageReadError.value
  nextTick(() => habitReturnFocus?.focus?.())
}
async function saveHabit() {
  if (busy.value) return
  try {
    await commitHabit()
  } catch (problem) {
    error.value = describeLifeError(problem) || '保存失败，请稍后重试'
    busy.value = false
    if (saveKind.value === 'submitting') saveKind.value = 'idle'
  }
}
async function commitHabit() {
  const title = habitTitle.value.trim()
  const goal = habitGoal.value.trim()
  const icon = toHabitIcon(habitIcon.value)
  const templateId = habitEditTemplateId.value
  const problem = checkHabitFields(title, goal)
    || validateHabitTitleUnique(title, habits.value, { excludeId: habitEditId.value })
  if (problem) { error.value = problem; return }
  let gate = requireCloudOrLocal({ saveLocal: habitSaveLocal.value })
  if (!gate.ok && !hasSession()) {
    error.value = gate.message
    busy.value = true
    try {
      const choice = await promptHabitSaveDestination()
      if (choice === 'login') { uni.navigateTo({ url: '/pages/login/index' }); return }
      if (choice !== 'local') return
      habitSaveLocal.value = true
      error.value = ''
      gate = requireCloudOrLocal({ saveLocal: true })
    } finally { busy.value = false }
  }
  if (!gate.ok) { error.value = gate.message; return }

  if (gate.mode === 'local' || habitEditSource.value === 'local') {
    const nextHabits = habitEditId.value
      ? localHabits.value.map(item => item.id === habitEditId.value ? { ...item, title, goal, icon, templateId, source: 'local' } : item)
      : [...localHabits.value, { id: makeId(), title, goal, icon, templateId, logs: [], lastChecked: '', source: 'local' }]
    if (saveLocalLife(localPlans.value, nextHabits)) {
      closeHabit()
      uni.showToast({ title: '习惯已保存', icon: 'success' })
    }
    return
  }

  busy.value = true
  error.value = ''
  featureDisabled.value = false
  saveKind.value = 'submitting'
  try {
    // Always include template_id: backend PATCH clears it when omitted.
    const body = toHabitCloudBody({ title, goal, icon, templateId })
    let saved
    if (habitEditSource.value === 'cloud' && habitEditId.value) {
      saved = await lifeApi.updateHabit(habitEditId.value, habitEditVersion.value, body)
    } else {
      saved = await lifeApi.createHabit(body)
    }
    const settled = await settleCloudOperation(saved)
    if (settled.status === 'failed') {
      error.value = settled.message || '保存失败，请稍后重试'
      return
    }
    if (settled.status === 'processing') {
      pendingOperationId.value = settled.operationId
      saveKind.value = 'processing'
      error.value = settled.message || '保存结果尚未确认，请稍后查询原提交状态'
      return
    }
    const savedId = settled.result?.id || settled.result?.value?.id || habitEditId.value
    if (savedId) rememberHabitIcon(savedId, body.icon)
    closeHabit()
    uni.showToast({ title: '习惯已保存', icon: 'success' })
    if (!await loadCloudHabits()) error.value = '习惯已保存，但列表暂未刷新；请稍后重新进入页面查看。'
  } catch (problem) {
    if (isHabitTitleConflict(problem)) await loadCloudHabits()
    if (isFeatureDisabled(problem)) featureDisabled.value = true
    error.value = describeLifeError(problem)
  } finally {
    busy.value = false
    if (saveKind.value === 'submitting') saveKind.value = 'idle'
  }
}

async function togglePlan(item) {
  if (busy.value) return
  if (item.source !== 'cloud') {
    saveLocalLife(localPlans.value.map(value => value.id === item.id ? { ...value, done: !value.done } : value), localHabits.value)
    return
  }
  busy.value = true
  error.value = ''
  try {
    await lifeApi.updateLifePlan(item.id, item.version, {
      day: item.date || item.day,
      title: item.title,
      category: item.category || '生活',
      done: !item.done,
    })
    await loadCloudPlans({ append: false })
  } catch (problem) {
    error.value = describeLifeError(problem)
  } finally {
    busy.value = false
  }
}
async function toggleHabit(item) {
  if (busy.value || isDeletingHabit(item)) return
  if (item.source !== 'cloud') {
    saveLocalLife(localPlans.value, localHabits.value.map(value => value.id === item.id ? toggleHabitDate(value, today()) : value))
    return
  }
  const day = today()
  const checked = habitCheckedDays(item).includes(day)
  if (!hasSession()) {
    queueHabitCheckOffline(item, day, checked)
    return
  }
  busy.value = true
  error.value = ''
  try {
    if (checked) await lifeApi.uncheckHabit(item.id, day, item.version)
    else await lifeApi.checkHabit(item.id, day, item.version)
    clearHabitCheckDraftDay(item.id, day)
    await loadCloudHabits()
    if (habitCalendarOpenId.value === item.id) await loadHabitHistory(item, habitHistoryRange)
  } catch (problem) {
    if (isFeatureDisabled(problem) || isLikelyOfflineHabitError(problem)) {
      if (isFeatureDisabled(problem)) featureDisabled.value = true
      queueHabitCheckOffline(item, day, checked)
    } else {
      error.value = describeLifeError(problem)
    }
  } finally {
    busy.value = false
  }
}
function removeHabit() {
  const item = habits.value.find(value => value.id === habitEditId.value)
  if (!item || isDeletingHabit(item)) return
  uni.showModal({
    title: '删除习惯？',
    content: `“${item.title}”及其打卡记录会一并删除，无法恢复。`,
    success(result) {
      if (result.confirm) confirmRemoveHabit(item)
    },
  })
}

async function confirmRemoveHabit(item) {
  if (busy.value || !item?.id) return
  const target = { ...item }
  // Close dialog first; pending state moves onto the list card.
  clearPendingOperation()
  closeHabit()
  error.value = ''

  if (target.source !== 'cloud') {
    saveLocalLife(localPlans.value, localHabits.value.filter(value => value.id !== target.id))
    return
  }

  markPendingHabitDelete(target)
  busy.value = true
  try {
    // Soft-delete is applied before the 202 response. UI success follows the list,
    // not the slower independent-event confirmation.
    const result = await lifeApi.deleteHabit(target.id, target.version)
    const operationId = result?.id || result?.operation_id || ''
    await loadCloudHabits()
    if (!cloudHasHabit(target.id)) {
      clearPendingHabitDelete(target.id)
      const nextDrafts = { ...normalizeHabitCheckDrafts(habitCheckDrafts.value) }
      delete nextDrafts[target.id]
      persistHabitCheckDrafts(nextDrafts)
      return
    }
    markPendingHabitDelete(target, operationId)
    if (operationId) watchPendingHabitDelete(target.id)
  } catch (problem) {
    clearPendingHabitDelete(target.id)
    await loadCloudHabits()
    error.value = describeLifeError(problem)
  } finally {
    busy.value = false
  }
}
function confirmRemove(kind, item) {
  uni.showModal({ title: '删除这条记录？', content: '删除后无法恢复。', async success(result) {
    if (!result.confirm) return
    if (kind === 'plan') {
      if (item.source !== 'cloud') {
        saveLocalLife(localPlans.value.filter(value => value.id !== item.id), localHabits.value)
        return
      }
      busy.value = true
      saveKind.value = 'submitting'
      error.value = ''
      try {
        const op = await lifeApi.deleteLifePlan(item.id, item.version)
        const settled = await settleCloudOperation(op)
        if (settled.status !== 'completed') {
          pendingOperationId.value = settled.operationId
          saveKind.value = 'processing'
          error.value = settled.message
          return
        }
        clearPendingOperation()
        await loadCloudPlans({ append: false })
        loadCalendarCloudPlans()
      } catch (problem) {
        error.value = describeLifeError(problem)
        saveKind.value = pendingOperationId.value ? 'processing' : 'idle'
      } finally {
        busy.value = false
      }
    } else {
      confirmRemoveHabit(item)
    }
  } })
}
function openMood(item = null) {
  moodDraft.value = item
    ? { ...item }
    : { id: '', date: today(), mood: mood.value || 'good', note: '', credit: '' }
  moodSaveLocal.value = item?.source === 'local' || !hasSession()
  featureDisabled.value = false
  error.value = moodReadError.value
  moodEditing.value = true
}
function closeMood() {
  moodEditing.value = false
  error.value = moodReadError.value
}
function toggleMoodPrivacy() {
  const next = !moodPrivacy.value
  const problem = writeMoodPrivacy(next)
  error.value = problem
  if (!problem) moodPrivacy.value = next
}
function persistMoodJournal(next) {
  if (moodReadError.value) { error.value = '本机心情日记未能读取，暂不能修改，以免覆盖原记录。'; return false }
  const problem = writeMoodJournal(next)
  error.value = problem
  if (problem) return false
  moodRecords.value = next
  const todayRecord = next.find(item => item.date === today())
  const sync = writeTodayMood(today(), todayRecord?.mood || '')
  if (sync) error.value = sync
  else mood.value = todayRecord?.mood || ''
  return true
}
async function syncCloudMood(day, { value, note, credit } = {}) {
  if (!hasSession()) return { ok: false, skipped: true }
  if (!recentDates.value.includes(day)) return { ok: false, skipped: true, reason: 'out-of-window' }
  const known = cloudMoodByDay.value[day]
    || (day === today() && cloudMoodVersion.value
      ? { version: cloudMoodVersion.value, created_at: true }
      : null)
  const version = toMoodWriteVersion(known)
  try {
    if (value) {
      const body = { value }
      if (note !== undefined) body.note = note
      if (credit !== undefined) body.credit = credit
      const saved = await lifeApi.setMood(day, body, version)
      if (isProcessingResult(saved)) {
        return { ok: false, error: describeLifeError({ code: 'OPERATION_PROCESSING', message: saved.message }) }
      }
      const mapped = mapMoodFromCloud(saved, day) || {
        id: `cloud:${day}`,
        day,
        value: saved?.value || value,
        note: saved?.note ?? note ?? '',
        credit: saved?.credit ?? credit ?? '',
        version: saved?.version ?? version,
        created_at: saved?.created_at || true,
        source: 'cloud',
      }
      applyCloudMoodEntries([mapped])
      if (day === today()) {
        mood.value = mapped.value || value
        cloudMoodVersion.value = toMoodWriteVersion(mapped) ?? mapped.version ?? cloudMoodVersion.value
        writeTodayMood(today(), mood.value)
      }
    } else if (version) {
      const cleared = await lifeApi.clearMood(day, version)
      if (isProcessingResult(cleared)) {
        return { ok: false, error: describeLifeError({ code: 'OPERATION_PROCESSING', message: cleared.message }) }
      }
      const next = { ...cloudMoodByDay.value }
      delete next[day]
      cloudMoodByDay.value = next
      persistCloudMoodCache(next)
      if (day === today()) {
        mood.value = ''
        cloudMoodVersion.value = toMoodWriteVersion(cleared) ?? null
        writeTodayMood(today(), '')
      }
    } else {
      return { ok: false, error: '云端心情版本无效，请刷新后重试' }
    }
    await loadCloudMoods()
    return { ok: true }
  } catch (problem) {
    if (isFeatureDisabled(problem)) featureDisabled.value = true
    return { ok: false, error: describeLifeError(problem) }
  }
}
async function saveMood() {
  if (busy.value) return
  const entry = {
    ...moodDraft.value,
    note: moodDraft.value.note?.trim() || '',
    credit: moodDraft.value.credit?.trim() || '',
  }
  if (!entry.note) entry.note = defaultMoodNote(entry.mood)
  const problem = checkMoodEntry(entry, moodRecords.value)
  if (problem) { error.value = problem; return }

  if (moodSaveLocal.value || !hasSession()) {
    if (!entry.id || String(entry.id).startsWith('cloud:')) entry.id = makeId()
    entry.source = 'local'
    const locals = (readMoodJournal().records || []).filter(item => item.date !== entry.date)
    const nextMoods = [entry, ...locals]
    if (!persistMoodJournal(nextMoods)) return
    rebuildMoodRecords(nextMoods)
    closeMood()
    uni.showToast({ title: '已保存在本机', icon: 'success' })
    return
  }

  if (!recentDates.value.includes(entry.date)) {
    error.value = '云端仅支持近 7 日。请改日期，或打开「保存在本机」。'
    return
  }

  busy.value = true
  featureDisabled.value = false
  try {
    const sync = await syncCloudMood(entry.date, {
      value: entry.mood,
      note: entry.note,
      credit: entry.credit,
    })
    if (sync.ok) {
      const locals = (readMoodJournal().records || []).filter(item => item.date !== entry.date)
      writeMoodJournal(locals)
      rebuildMoodRecords(locals)
      closeMood()
      uni.showToast({ title: '已保存到云端', icon: 'success' })
      return
    }
    if (sync.skipped && sync.reason === 'out-of-window') {
      error.value = '云端仅支持近 7 日。请改日期，或打开「保存在本机」。'
      return
    }
    error.value = sync.error || '云端保存失败'
  } finally {
    busy.value = false
  }
}
function removeMood(item) {
  uni.showModal({
    title: '删除这条记录？',
    content: item.source === 'cloud'
      ? '删除后无法恢复。将清除该日云端心情与日记文字。'
      : '删除后无法恢复。仅删除本机日记；若该日另有云端记录请另行清除。',
    async success(asyncResult) {
      if (!asyncResult.confirm) return
      if (item.source === 'cloud') {
        busy.value = true
        try {
          const sync = await syncCloudMood(item.date, { value: '' })
          if (!sync.ok && sync.error) {
            error.value = sync.error
            return
          }
          rebuildMoodRecords()
          uni.showToast({ title: '记录已删除', icon: 'success' })
        } finally {
          busy.value = false
        }
        return
      }
      const locals = (readMoodJournal().records || []).filter(record => record.id !== item.id)
      if (persistMoodJournal(locals)) {
        rebuildMoodRecords(locals)
        uni.showToast({ title: '记录已删除', icon: 'success' })
      }
    },
  })
}
</script>

<template>
  <view class="page life-page">
    <view class="life-intro" :class="{ 'habit-intro': mode === 'habit', 'mood-intro': mode === 'mood', 'plan-intro': mode === 'plan' }">
      <view class="life-intro-copy"><text v-if="mode === 'plan'" class="life-kicker">ONE THING AT A TIME</text>
      <text class="life-title">{{ mode === 'plan' ? '今天，按自己的节奏来' : pageTitle }}</text>
      <text v-if="mode !== 'plan'" class="life-desc">{{ mode === 'habit' ? '照顾身体，也照顾节奏。' : '给今天的心情留个位置。' }}</text></view>
      <button
        v-if="mode === 'plan'"
        class="plan-create-button"
        hover-class="tap-fast-hover"
        hover-start-time="0"
        hover-stay-time="60"
        @tap="openPlan()"
      ><text class="plan-create-plus">+</text><text>添加事项</text></button>
      <view v-if="mode === 'habit'" class="habit-intro-actions">
        <button
          v-if="localHabitShadowCount"
          class="habit-cleanup-button"
          :disabled="busy"
          @tap="cleanupLocalHabitShadows"
        >清理重复 {{ localHabitShadowCount }}</button>
        <button class="habit-new-button" @tap="openHabit(null, $event)">添加习惯</button>
      </view>
      <button v-if="mode === 'mood'" class="mood-create-button" @tap="openMood()">记录心情</button>
    </view>
    <FeatureDisabledBanner v-if="featureDisabled && mode === 'mood'" />
    <SaveStateHint :kind="saveKind" :operation-id="pendingOperationId" />
    <view v-if="mode === 'plan' && planReminderPending?.planId" class="life-panel">
      <text class="life-label">{{ planReminderMessage || '事项已保存' }}</text>
      <button class="life-link-button" :disabled="busy" @tap="retryPlanReminderBinding">继续设置提醒</button>
    </view>
    <view v-if="mode === 'plan' && dailyReminderPending?.planId" class="life-panel">
      <text class="life-label">{{ planReminderMessage || '事项已保存' }}</text>
      <button class="life-link-button" :disabled="busy" @tap="retryDailyReminderRegistration">继续设置提醒</button>
    </view>
    <button v-if="pendingOperationId" class="life-link-button" :disabled="busy" @tap="checkPendingOperation">查询原提交状态</button>
    <view v-if="error && !(mode === 'habit' && habitEditing) && !(mode === 'mood' && moodEditing) && !(mode === 'plan' && planEditing)" class="form-error" role="alert">{{ error }}</view>

    <template v-if="mode === 'plan'">
      <view
        class="life-panel life-week-panel"
        :class="{ open: weekCalendarOpen }"
        @tap="onWeekPanelBlankTap"
      >
        <view class="life-week-heading">
          <button
            class="life-week-nav"
            hover-class="tap-fast-hover"
            hover-start-time="0"
            hover-stay-time="60"
            aria-label="上一周"
            @tap.stop="shiftWeek(-7)"
          >‹</button>
          <view class="life-week-heading-main">
            <button
              class="life-month-title"
              :class="{ open: weekCalendarOpen }"
              hover-class="tap-fast-hover"
              hover-start-time="0"
              hover-stay-time="60"
              :aria-expanded="weekCalendarOpen"
              aria-label="展开或收起月份日历"
              @tap.stop="toggleWeekCalendar"
            >{{ monthLabel }}</button>
            <button
              class="life-today-link"
              hover-class="tap-fast-hover"
              hover-start-time="0"
              hover-stay-time="60"
              @tap.stop="selectedDate = today(); closeWeekCalendar()"
            >回到今天</button>
          </view>
          <button
            class="life-week-nav"
            hover-class="tap-fast-hover"
            hover-start-time="0"
            hover-stay-time="60"
            aria-label="下一周"
            @tap.stop="shiftWeek(7)"
          >›</button>
        </view>
        <view class="life-week-body">
          <view class="life-week-strip" :class="{ collapsed: weekCalendarOpen }" :aria-hidden="weekCalendarOpen">
            <button
              v-for="(day, index) in weekDates"
              :key="day"
              hover-class="tap-fast-hover"
              hover-start-time="0"
              hover-stay-time="60"
              :class="{ selected: selectedDate === day, today: today() === day }"
              :disabled="weekCalendarOpen"
              @tap.stop="selectWeekDay(day)"
            >
              <text>{{ ['一', '二', '三', '四', '五', '六', '日'][index] }}</text>
              <view class="life-week-daynum">{{ Number(day.slice(-2)) }}</view>
              <view class="life-week-dot" :class="{ filled: planMarkedDates.includes(day) }" aria-hidden="true" />
            </button>
          </view>
          <view v-show="weekCalendarOpen" class="life-week-month-expand" @tap.stop>
            <DatePickerField
              v-model="selectedDate"
              class="life-week-date-picker"
              label="选择日期"
              hide-label
              hide-trigger
              compact
              :clearable="false"
              :marked-dates="planMarkedDates"
              :default-open="weekCalendarOpen"
              @open-change="onWeekPickerOpenChange"
            />
          </view>
        </view>
        <view v-if="calendarMarksError" class="life-calendar-error" role="alert"><text>{{ calendarMarksError }}</text><button @tap.stop="loadCalendarCloudPlans">重试</button></view>
      </view>
      <scroll-view class="life-list-scroll" scroll-y @scrolltolower="planBottomGate.onScrollToLower" @scroll="planBottomGate.onScroll">
        <view class="life-list">
          <view class="life-list-head"><text class="life-section-title">{{ planListTitle }}</text><text class="life-count">{{ dailyPlans.filter(item => item.done).length }} / {{ dailyPlans.length }}</text></view>
          <view class="life-filters"><button v-for="category in ['全部', ...planCategories]" :key="category" :class="{ active: categoryFilter === category }" @tap="categoryFilter = category">{{ category }}</button></view>
          <text v-if="!dailyPlans.length" class="life-empty">还没有计划，先写下一件想做的事。</text>
          <text v-else-if="!visiblePlans.length" class="life-empty">这个分类还没有事项。</text>
          <view v-for="item in visiblePlans" :key="item.id" class="life-row">
            <button class="life-check" :aria-label="item.done ? '标记未完成' : '标记完成'" @tap="togglePlan(item)"><view class="life-check-box" :class="{ done: item.done }">{{ item.done ? '✓' : '' }}</view></button>
            <view class="life-row-copy"><text class="life-row-title" :class="{ done: item.done }">{{ item.title }}</text><text class="life-row-sub">{{ item.category || '生活' }}{{ item.time ? ` · ${item.time}` : '' }}{{ item.important ? ' · 重要' : '' }} · {{ item.source === 'cloud' ? '云端' : '仅本机' }}</text></view>
            <button class="life-edit" :aria-label="`编辑${item.title}`" @tap="openPlan(item)"><Icon name="PlanPencil" :size="13" /></button>
            <button class="life-edit" :aria-label="`删除${item.title}`" :disabled="busy" @tap="confirmRemove('plan', item)"><Icon name="Trash" :size="13" /></button>
          </view>
          <view v-if="cloudPlanPage.loading" class="load-hint">加载中…</view>
          <view v-else-if="!cloudPlanPage.exhausted && hasSession()" class="load-hint">滑到底部再滑一次，加载更多</view>
        </view>
      </scroll-view>
      <view class="life-panel">
        <view class="life-section-head"><text class="life-section-title">记得跟进</text><Icon name="BriefcaseBusiness" :size="20" /></view>
        <text class="life-empty">投递跟进请到「计划」页查看与处理。</text>
        <button class="life-link-button" @tap="uni.switchTab({ url: '/pages/followups/index' })">打开计划</button>
      </view>
      <view class="life-panel plan-care">
        <view class="life-section-head"><text class="life-section-title">照顾自己，不用等到有空</text><button class="life-text-link" @tap="uni.navigateTo({ url: '/pages/life/index?tool=habit' })">习惯记录 ›</button></view>
        <view v-if="visibleHabits.length" class="life-habit-mini-grid">
          <button
            v-for="item in visibleHabits.slice(0, 4)"
            :key="item.id"
            :class="{ checked: habitCheckedDays(item).includes(today()) }"
            :disabled="isDeletingHabit(item)"
            @tap="toggleHabit(item)"
          >
            <Icon :name="item.icon || 'ToolHeart'" :size="18" />
            <view><text>{{ item.title }}</text><text class="habit-goal">{{ item.goal }}</text></view>
            <Icon :name="habitCheckedDays(item).includes(today()) ? 'Check' : 'Plus'" :size="14" />
          </button>
        </view>
        <view v-else class="life-habit-mini-empty">
          <text>还没有自己的习惯。</text>
          <button class="life-text-link" @tap="uni.navigateTo({ url: '/pages/life/index?tool=habit' })">去添加 ›</button>
        </view>
      </view>
    </template>

    <template v-else-if="mode === 'habit'">
      <view class="life-banner habit-banner"><Icon name="HabitHeartHandshake" :size="25" /><view><text>今天照顾了自己 {{ checkedToday }} 次。</text></view></view>
      <view v-if="pendingHabitCheckCount" class="life-banner habit-sync-banner">
        <text>有 {{ pendingHabitCheckCount }} 次打卡还在本机，联网后会同步到云端。</text>
        <button class="life-text-link" :disabled="busy" @tap="syncPendingHabitChecks">现在同步</button>
      </view>
      <view class="life-habit-grid">
        <view v-for="item in visibleHabits" :key="item.id" class="life-habit-card" :class="{ open: habitCalendarOpenId === item.id }">
          <view class="life-habit-top">
            <view class="life-habit-leading">
              <view class="life-habit-icon"><Icon :name="item.icon || 'ToolHeart'" :size="23" /></view>
              <view class="life-habit-copy">
                <text class="life-habit-title">{{ item.title }}</text>
                <text class="life-habit-goal">{{ item.goal }}</text>
              </view>
            </view>
            <view class="habit-top-right">
              <text v-if="isDeletingHabit(item)" class="deleting-hint">删除中</text>
              <text class="source-tag">{{ item.source === 'cloud' ? '云端' : '仅本机' }}</text>
              <button class="habit-edit-button" aria-label="编辑习惯" :disabled="isDeletingHabit(item)" @tap="openHabit(item, $event)"><Icon name="HabitPencil" :size="18" /></button>
            </view>
          </view>
          <view v-if="habitCalendarOpenId !== item.id"
            class="life-habit-week-toggle" role="button" :aria-expanded="false" aria-label="展开打卡日期查询"
            :aria-disabled="isDeletingHabit(item) ? 'true' : 'false'" @tap="toggleHabitCalendar(item)">
            <view class="life-habit-week">
              <view v-for="day in recentDates" :key="day">
                <text>{{ ['日', '一', '二', '三', '四', '五', '六'][new Date(`${day}T12:00:00`).getDay()] }}</text>
                <text :class="{ done: habitCheckedDays(item).includes(day), current: day === today() }">{{ habitCheckedDays(item).includes(day) ? '✓' : Number(day.slice(-2)) }}</text>
              </view>
            </view>
          </view>
          <view v-else class="life-habit-history">
            <button class="life-habit-week-toggle" :aria-expanded="true" aria-label="收起打卡日期查询" @tap="toggleHabitCalendar(item)">收起日期查询</button>
            <HabitCalendar
              :checked-days="item.source === 'cloud' ? habitCalendarCheckedDays(item) : habitLogs(item)"
              :selected="today()"
              :loading="item.source === 'cloud' && habitHistoryLoading"
              :error="item.source === 'cloud' ? habitHistoryError : ''"
              @range-change="range => loadHabitHistory(item, range)"
            />
          </view>
          <button class="life-habit-check" :class="{ done: habitCheckedDays(item).includes(today()) }" :disabled="isDeletingHabit(item)" :aria-pressed="habitCheckedDays(item).includes(today())" @tap="toggleHabit(item)">{{ habitCheckedDays(item).includes(today()) ? '✓  今天已完成 · 点击可取消' : '＋  记下今天的完成' }}</button>
          <text class="life-habit-streak">已连续打卡 {{ displayHabitStreak(item) }} 天</text>
        </view>
        <view v-if="!visibleHabits.length" class="life-habit-empty"><text>还没有习惯记录。</text><button @tap="openHabit(null, $event)">添加习惯</button></view>
      </view>
    </template>

    <template v-else>
      <view class="mood-banner">
        <Icon name="ShieldCheck" :size="18" />
        <text class="mood-banner-copy">心情没有标准答案。记录只是为了认识自己。</text>
        <button class="mood-privacy-button" @tap="toggleMoodPrivacy">{{ moodPrivacy ? '显示内容' : '隐藏内容' }}</button>
      </view>
      <view
        class="life-panel life-mood-timeline"
        :class="{ open: moodCalendarOpen }"
        role="button"
        :aria-expanded="moodCalendarOpen"
        aria-label="展开或收起心情月份预览"
        @tap="toggleMoodCalendar"
      >
        <view class="mood-timeline-head" @tap.stop>
          <text class="mood-timeline-hint">已连续记录 {{ moodStreakDays }} 天</text>
          <button class="mood-timeline-today" @tap="goMoodToday">回到今天</button>
        </view>
        <view v-if="!moodCalendarOpen" class="life-mood-days" @tap.stop>
          <view
            v-for="day in moodPreviewDates"
            :key="day"
            class="life-mood-day"
            :class="{ future: day > today() }"
            @tap="day > today() || openMoodForDay(day)"
          >
            <text>{{ day.slice(5).replace('-', '/') }}</text>
            <image v-if="moodForDay(day)" class="life-mood-day-icon" :class="{ recorded: Boolean(moodForDay(day)) }" :src="moodOption(moodForDay(day))?.icon" mode="aspectFit" />
            <image v-else class="life-mood-day-icon" src="/static/icons/mood-unrecorded.png" mode="aspectFit" aria-hidden="true" />
            <text :class="{ recorded: Boolean(moodForDay(day)), selected: day === moodCalendarSelected }">{{ moodPrivacy ? (moodForDay(day) ? '已隐藏' : '未记录') : (moodOption(moodForDay(day))?.shortLabel || '未记录') }}</text>
          </view>
        </view>
        <view v-else class="mood-calendar-wrap" @tap.stop>
          <MoodCalendar
            :markers="moodMarkers"
            :privacy="moodPrivacy"
            :selected="moodCalendarSelected"
            :loading="moodCalendarLoading"
            :error="moodCalendarError"
            @select="selectMoodCalendarDay"
            @range-change="loadMoodCalendar"
          />
        </view>
      </view>
      <view v-if="!moodPrivacy" class="mood-search"><Icon name="Search" :size="17" /><input v-model="moodQuery" aria-label="搜索心情记录" placeholder="搜索记录" confirm-type="search" /></view>
      <scroll-view
        class="life-list-scroll mood-list-scroll"
        scroll-y
        @scrolltolower="moodBottomGate.onScrollToLower"
        @scroll="moodBottomGate.onScroll"
      >
        <view v-for="item in visibleMoods" :key="item.id" class="mood-card">
          <view class="mood-card-top"><text class="mood-date">{{ item.date }}</text><image class="mood-card-icon" :src="moodOption(item.mood)?.icon" mode="aspectFit" /></view>
          <template v-if="moodPrivacy"><view class="mood-hidden"><text>内容已隐藏</text></view></template>
          <template v-else>
            <view class="mood-card-heading">
              <text class="mood-card-title">{{ item.note || '今天没有留下文字。' }}</text>
              <text class="mood-card-mood">{{ moodOption(item.mood)?.label || '' }}</text>
            </view>
            <view v-if="item.credit" class="mood-credit"><Icon name="Leaf" :size="15" /><text>{{ item.credit }}</text></view>
            <view class="mood-card-actions">
              <button @tap="openMood(item)">编辑记录</button>
              <button class="mood-delete" aria-label="删除心情记录" @tap="removeMood(item)"><Icon name="Trash" :size="16" /></button>
            </view>
          </template>
        </view>
        <view v-if="!visibleMoods.length" class="mood-empty">
          <image class="mood-empty-icon" src="/static/icons/mood-good.png" mode="aspectFit" aria-hidden="true" />
          <text class="mood-empty-title">{{ moodQuery ? '没有找到匹配的记录' : '第一条记录，从这里开始' }}</text>
          <text>不着急，想记下的时候再来。</text>
          <button
            class="mood-empty-button"
            hover-class="tap-fast-hover"
            hover-start-time="0"
            hover-stay-time="60"
            @tap="openMood()"
          >记录心情</button>
        </view>
        <view v-else-if="moodListLoading" class="load-hint">加载中…</view>
        <view v-else-if="moodCanLoadMore" class="load-hint">加载更多</view>
      </scroll-view>
    </template>
    <view v-if="mode === 'habit' && habitEditing" class="habit-modal-backdrop" @keydown.esc="closeHabit">
      <view class="habit-modal-mask" aria-hidden="true" @tap="closeHabit" />
      <view class="habit-modal" role="dialog" aria-modal="true" :aria-label="habitEditId ? '编辑健康习惯打卡' : '新增健康习惯打卡'">
        <view class="habit-modal-head"><text>{{ habitEditId ? '编辑健康习惯打卡' : '新增健康习惯打卡' }}</text><button aria-label="关闭" @tap="closeHabit">×</button></view>
        <scroll-view scroll-y enable-flex class="habit-modal-body">
          <FeatureDisabledBanner v-if="featureDisabled" />
          <SaveStateHint :kind="saveKind" :operation-id="pendingOperationId" />
          <LocalSaveSwitch v-model="habitSaveLocal" :disabled="habitEditSource === 'local'" :show-hint="false" />
          <text class="habit-field-label">图标</text>
          <view class="habit-icon-grid" role="radiogroup" aria-label="选择习惯图标">
            <button
              v-for="option in habitIconOptions"
              :key="option.value"
              class="habit-icon-option"
              :class="{ selected: habitIcon === option.value }"
              role="radio"
              :aria-checked="habitIcon === option.value"
              :aria-label="option.label"
              @tap="habitIcon = option.value"
            >
              <view class="habit-icon-glyph" :style="{ transform: `scale(${option.scale || 1})` }">
                <Icon :name="option.value" :size="22" />
              </view>
            </button>
          </view>
          <text class="habit-field-label">习惯名称 <text>*</text></text>
          <input v-model="habitTitle" class="habit-modal-input" maxlength="40" :focus="habitEditing && !isMiniProgram" placeholder="例如：出去走走" />
          <text class="habit-field-label">一个轻松的目标 <text>*</text></text>
          <input v-model="habitGoal" class="habit-modal-input" maxlength="80" placeholder="例如：在户外待 20 分钟" />
        </scroll-view>
        <view v-if="error || pendingOperationId" class="habit-modal-feedback">
          <text v-if="error" class="form-error" role="alert">{{ error }}</text>
          <button v-if="pendingOperationId" class="life-link-button" :disabled="busy" @tap="checkPendingOperation">查询原提交状态</button>
        </view>
        <view class="habit-modal-foot">
          <button v-if="habitEditId" class="habit-delete-icon" aria-label="删除这条记录" :disabled="busy" @tap="removeHabit"><Icon name="Trash" :size="16" /></button>
          <view class="habit-modal-foot-spacer" />
          <button class="habit-cancel" @tap="closeHabit">取消</button>
          <button class="habit-save" :disabled="busy || Boolean(pendingOperationId)" @tap="saveHabit"><text v-if="busy">保存中…</text><text v-else>保存记录</text></button>
        </view>
      </view>
    </view>
    <view v-if="mode === 'mood' && moodEditing" class="habit-modal-backdrop" @keydown.esc="closeMood">
      <view class="habit-modal-mask" aria-hidden="true" @tap="closeMood" />
      <view class="habit-modal mood-modal mood-edit-modal" role="dialog" aria-modal="true" :aria-label="moodDraft.id ? '编辑心情记录' : '新增心情记录'">
        <view class="habit-modal-head"><text>{{ moodDraft.id ? '编辑心情记录' : '新增心情记录' }}</text><button aria-label="关闭" @tap="closeMood"><Icon name="X" :size="18" /></button></view>
        <view class="mood-modal-body mood-edit-body">
          <FeatureDisabledBanner v-if="featureDisabled" />
                    <LocalSaveSwitch
            v-model="moodSaveLocal"
            :disabled="moodDraft.source === 'local' || moodReadOnly"
            label="保存在本机"
            :show-hint="false"
            compact
          />
          <text v-if="moodReadOnly" class="data-hint">这条云端历史记录仅供查看；云端只允许修改近 7 日。</text>
                    <view class="mood-date-row">
            <text class="mood-date-label">记录日期 <text>*</text></text>
            <DatePickerField
              v-model="moodDraft.date"
              class="mood-date-field"
              hide-label
              compact
              disable-future
              :clearable="false"
              placeholder="选择日期"
            >
              <template #trigger="{ toggle, display, open }">
                <view
                  class="mood-date-trigger"
                  :class="{ disabled: moodReadOnly, open }"
                  role="button"
                  :aria-expanded="open"
                  aria-label="记录日期"
                  @tap.stop="moodReadOnly || toggle()"
                >
                  <text>{{ display || '选择日期' }}</text>
                  <Icon name="CalendarDays" :size="16" />
                </view>
              </template>
            </DatePickerField>
          </view>
          <text class="habit-field-label">今天的心情</text>
          <view class="mood-choice-row" role="radiogroup" aria-label="今天的心情">
            <button
              v-for="item in moodOptions"
              :key="item.value"
              class="mood-choice"
              :class="{ selected: moodDraft.mood === item.value }"
              role="radio"
              :aria-checked="moodDraft.mood === item.value"
              :aria-label="item.label"
              :disabled="moodReadOnly"
              @tap="moodDraft.mood = item.value"
            >
              <view class="mood-choice-glyph">
                <image class="mood-choice-icon" :src="item.icon" mode="aspectFit" />
              </view>
              <text class="mood-choice-label">{{ item.shortLabel }}</text>
            </button>
          </view>
          <text class="habit-field-label">今天发生了什么</text>
          <textarea v-model="moodDraft.note" class="mood-textarea" maxlength="2000" :disabled="moodReadOnly" placeholder="想写就写，不必组织语言。" />
          <text class="habit-field-label">一件值得肯定的小事</text>
          <textarea v-model="moodDraft.credit" class="mood-textarea" maxlength="1000" :disabled="moodReadOnly" placeholder="再小的事，也值得记下来。" />
          <text v-if="error" class="form-error" role="alert">{{ error }}</text>
        </view>
                <view class="habit-modal-foot mood-modal-foot">
          <button class="habit-cancel" @tap="closeMood">{{ moodReadOnly ? '关闭' : '取消' }}</button>
          <button v-if="!moodReadOnly" class="habit-save" :disabled="busy" @tap="saveMood">保存记录</button>
        </view>
      </view>
    </view>
    <view v-if="mode === 'plan' && planEditing" class="habit-modal-backdrop">
      <view class="habit-modal-mask" aria-hidden="true" @tap="closePlan" />
      <view class="habit-modal mood-modal plan-modal" role="dialog" aria-modal="true" :aria-label="planDraft.id ? '编辑每日生活计划' : '新增每日生活计划'">
        <view class="habit-modal-head"><text>{{ planDraft.id ? '编辑每日生活计划' : '新增每日生活计划' }}</text><button aria-label="关闭" @tap="closePlan"><Icon name="X" :size="18" /></button></view>
        <view class="mood-modal-body plan-modal-body">
          <FeatureDisabledBanner v-if="featureDisabled" />
          <LocalSaveSwitch
            v-model="planSaveLocal"
            :disabled="planDraft.source === 'local'"
            :show-hint="false"
            compact
          />

          <view class="plan-inline-field" :class="{ open: planCategoryOpen }">
            <text class="plan-inline-label">事项分类</text>
            <button
              class="plan-inline-trigger"
              :aria-expanded="planCategoryOpen"
              aria-label="选择事项分类"
              @tap="togglePlanCategory"
            >
              <text>{{ planDraft.category || '生活' }}</text>
              <text class="plan-inline-caret">{{ planCategoryOpen ? '▴' : '▾' }}</text>
            </button>
            <view v-if="planCategoryOpen" class="plan-category-mask" @tap="planCategoryOpen = false" />
            <view v-if="planCategoryOpen" class="plan-category-panel" role="listbox" aria-label="事项分类" @tap.stop>
              <view class="plan-category-rail">
                <text class="plan-category-rail-title">分类</text>
                <text class="plan-category-rail-item active">日常</text>
              </view>
              <view class="plan-category-options">
                <button
                  v-for="category in planCategories"
                  :key="category"
                  class="plan-category-option"
                  :class="{ selected: (planDraft.category || '生活') === category }"
                  role="option"
                  :aria-selected="(planDraft.category || '生活') === category"
                  @tap="choosePlanCategory(category)"
                >{{ category }}</button>
              </view>
            </view>
          </view>

                    <view @tap="planCategoryOpen = false">
<DatePickerField
            v-model="planDraft.date"
            v-model:time-value="planDraft.time"
            class="plan-date-field"
            label="计划日期"
            inline
            compact
            show-time
            time-optional
            @timeopen="planTimePicking = true"
            :clearable="false"
            placeholder="选择日期与时间"
          />
          </view>

          <view class="plan-important-row compact">
            <text class="habit-field-label">设为当天重要事项（最多三项）</text>
            <view class="plan-important-switch">
              <switch :checked="planDraft.important" color="#577b60" @change="planDraft.important = $event.detail.value" />
            </view>
          </view>

          <text class="habit-field-label">想完成的事情 <text>*</text></text>
          <textarea v-model="planDraft.title" class="mood-textarea plan-title-textarea" maxlength="80" placeholder="写下一件想完成的事" />
          <text v-if="error" class="form-error" role="alert">{{ error }}</text>
        </view>
        <view class="habit-modal-foot"><button @tap="closePlan">取消</button><button class="habit-save" :disabled="busy" @tap="savePlan()">保存</button></view>
      </view>
    </view>
    <TimePickerSheet v-if="mode === 'plan' && planEditing && planTimePicking" :value="planDraft.time" @close="planTimePicking = false" @confirm="planDraft.time = $event; planTimePicking = false" />
  </view>
</template>

<style scoped>
.life-page { background: #f8f7f3; }
.life-intro { padding: 28rpx 0 22rpx; }
.life-kicker { display: block; color: #9a87ad; font-size: 21rpx; letter-spacing: 1rpx; }
.life-title { display: block; margin-top: 14rpx; color: #293a30; font-size: 38rpx; font-weight: 700; }
.life-desc { display: block; margin-top: 10rpx; color: #7d8b7b; font-size: 23rpx; }
.life-panel, .life-list { margin-bottom: 22rpx; padding: 30rpx; border: 2rpx solid #e8ece5; border-radius: 28rpx; background: #fff; }
.life-list-scroll { max-height: 720rpx; margin-bottom: 22rpx; }
.load-hint { margin-top: 12rpx; color: #9aa894; font-size: 21rpx; text-align: center; }
.source-tag { color: #8a9a88; font-size: 20rpx; }
.habit-top-right { display: flex; align-items: center; gap: 8rpx; }
.deleting-hint { color: #a85248; font-size: 20rpx; font-weight: 600; }
.life-label { display: block; margin: 0 0 12rpx; color: #435a49; font-size: 24rpx; font-weight: 600; }
.life-input, .life-picker { box-sizing: border-box; width: 100%; min-height: 82rpx; margin-bottom: 24rpx; padding: 0 20rpx; border: 2rpx solid #e4eae0; border-radius: 16rpx; background: #fffefa; color: #344b39; font-size: 24rpx; }
.life-picker { display: flex; align-items: center; }
.life-add { display: flex; align-items: center; justify-content: center; width: 100%; min-height: 80rpx; margin: 0; border: 2rpx solid #9bcba7; border-radius: 17rpx; background: transparent; color: #4f8061; font-size: 25rpx; font-weight: 600; }
.life-section-title { display: block; color: #293a30; font-size: 28rpx; font-weight: 700; }
.life-empty { display: block; padding: 36rpx 0 12rpx; color: #8e9b8d; font-size: 23rpx; line-height: 1.6; }
.life-row { display: flex; align-items: center; gap: 15rpx; min-height: 92rpx; border-bottom: 2rpx solid #eef1eb; }
.life-row:last-child { border-bottom: 0; }
.life-check { display: flex; align-items: center; justify-content: center; flex: 0 0 48rpx; width: 48rpx; height: 48rpx; margin: 0; padding: 0; border: 0; background: transparent; }
.life-check-box { display: flex; align-items: center; justify-content: center; box-sizing: border-box; width: 28rpx; height: 28rpx; border: 2rpx solid #a9c4a9; border-radius: 7rpx; background: #fff; color: #fff; font-size: 21rpx; line-height: 1; }
.life-check-box.done { background: #64866b; border-color: #64866b; }
.life-row-copy { flex: 1; min-width: 0; }
.life-row-title { flex: 1; min-width: 0; color: #344a39; font-size: 25rpx; overflow-wrap: anywhere; }
.life-row-title.done { color: #9ba89c; text-decoration: line-through; }
.life-row-sub { display: block; margin-top: 6rpx; color: #8b9b8b; font-size: 21rpx; }
.life-remove { display: flex; align-items: center; justify-content: center; flex: 0 0 52rpx; width: 52rpx; height: 52rpx; margin: 0; padding: 0; border: 0; background: transparent; color: #9a8f8d; }
.life-add::after, .life-check::after, .life-remove::after { border: 0; }
.life-week-panel { position: relative; overflow: visible; padding: 26rpx 20rpx; z-index: 2; }
.life-week-panel.open { z-index: 40; }
.life-week-body { position: relative; margin-top: 8rpx; min-height: 24rpx; }
.life-week-date-picker { display: block; width: 100%; }
.life-week-date-picker :deep(.date-field),
.life-week-date-picker :deep(.date-field.hide-trigger) { display: block; width: 100%; }
.life-week-date-picker :deep(.calendar) {
  margin-top: 0;
  padding: 4rpx 0 8rpx;
  border: 0;
  border-radius: 0;
  background: transparent;
  box-shadow: none;
}
.life-week-date-picker :deep(.date-mask) { z-index: 1; }
.life-calendar-error{display:flex;align-items:center;justify-content:space-between;gap:12rpx;margin-top:12rpx;color:#a85248;font-size:21rpx}
.life-calendar-error button{width:auto;min-height:48rpx;margin:0;padding:0 10rpx;border:0;background:transparent;color:#4f8061;font-size:21rpx}
.life-calendar-error button::after{border:0}
.life-week-heading { display: flex; align-items: center; justify-content: space-between; gap: 12rpx; color: #344739; font-size: 28rpx; font-weight: 600; }
.life-week-heading .life-week-nav { flex: 0 0 56rpx; width: 56rpx; height: 56rpx; margin: 0; padding: 0; color: #71846c; font-size: 40rpx; line-height: 1; }
.life-week-heading-main { display: flex; flex: 1; align-items: center; justify-content: center; gap: 12rpx; min-width: 0; }
.life-month-title {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 1 1 auto;
  width: auto;
  min-width: 0;
  min-height: 64rpx;
  margin: 0;
  padding: 0 18rpx;
  border: 0;
  border-radius: 12rpx;
  background: transparent;
  color: #344739;
  font-size: 28rpx;
  font-weight: 600;
  line-height: 1.2;
  white-space: nowrap;
}
.life-month-title.open { background: #edf3e8; color: #4f8061; }
.life-month-title::after { border: 0; }
.life-week-heading .life-today-link {
  flex: 0 0 auto;
  width: auto;
  min-width: 0;
  height: auto;
  margin: 0;
  padding: 12rpx 8rpx;
  color: #66805e;
  font-size: 22rpx;
  font-weight: 500;
  line-height: 1.2;
  white-space: nowrap;
}
.life-week-strip {
  display: flex;
  overflow: hidden;
  max-height: 180rpx;
  margin-top: 16rpx;
  opacity: 1;
  transform: translateY(0);
  transition: max-height 0.22s ease, opacity 0.16s ease, transform 0.22s ease, margin-top 0.22s ease;
}
.life-week-strip.collapsed {
  max-height: 0;
  margin-top: 0;
  opacity: 0;
  transform: translateY(-12rpx);
  pointer-events: none;
}
.life-week-month-expand {
  overflow: hidden;
  width: 100%;
  animation: life-week-month-expand 0.24s ease;
}
@keyframes life-week-month-expand {
  from { opacity: 0; transform: translateY(-18rpx); }
  to { opacity: 1; transform: translateY(0); }
}
.life-week-strip button { box-sizing: border-box; flex: 0 0 14.285714%; width: 14.285714%; }
.life-week-strip button { display: flex; flex-direction: column; align-items: center; gap: 8rpx; min-width: 0; margin: 0; padding: 16rpx 0; border-radius: 16rpx; color: #4e5e48; font-size: 20rpx; }
.life-week-strip button.today { background: #f4f6ef; }
.life-week-strip button.selected { background: #6f8c65; color: #fff; }
.life-week-strip button.future,
.life-week-strip button[disabled] { opacity: 0.36; color: #9aa69a; }
.life-week-daynum { font-size: 34rpx; font-weight: 500; }
.life-week-dot { width: 7rpx; height: 7rpx; border-radius: 50%; }
.life-week-dot.filled { background: #9bad8f; }
.life-week-strip button.selected .life-week-dot.filled { background: #f0f5e8; }
.life-count { margin-left: 12rpx; color: #9da68e; font-size: 21rpx; font-weight: 400; }
.life-list-head { display: flex; align-items: baseline; justify-content: space-between; gap: 12rpx; }
.life-filters { display: flex; align-items: center; justify-content: flex-start; flex-wrap: wrap; gap: 6rpx; margin: 22rpx 0 10rpx; }
.life-filters button { display: flex; align-items: center; justify-content: center; width: auto; min-height: 52rpx; margin: 0; padding: 0 15rpx; border-radius: 10rpx; color: #879282; font-size: 21rpx; line-height: 1; text-align: center; }
.life-filters button.active { background: #eaf0e3; color: #698258; }
.plan-intro { display: flex; align-items: center; justify-content: space-between; gap: 12rpx; padding-bottom: 12rpx; }
.plan-intro .life-title { margin-top: 10rpx; }
.plan-create-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8rpx;
  flex: 0 0 auto;
  width: auto;
  min-height: 68rpx;
  margin: 0;
  padding: 0 20rpx;
  border: 0;
  border-radius: 14rpx;
  background: #587d65;
  color: #fff;
  font-size: 22rpx;
  font-weight: 600;
}
.plan-create-plus {
  color: #fff;
  font-size: 30rpx;
  font-weight: 500;
  line-height: 1;
}
.life-today-link { width: auto; min-width: 0; margin: 0; padding: 0 8rpx; color: #66805e; font-size: 22rpx; }
.life-edit { display: flex; align-items: center; justify-content: center; flex: 0 0 48rpx; width: 48rpx; height: 48rpx; margin: 0; padding: 0; border: 0; background: transparent; }
.life-section-head { display: flex; align-items: center; justify-content: space-between; gap: 12rpx; }
.life-text-link, .life-link-button { width: auto; margin: 0; padding: 0; border: 0; background: transparent; color: #66805e; font-size: 22rpx; }
.life-link-button { margin-top: 8rpx; }
.plan-care { background: #fbfcf8; }
.life-habit-mini-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12rpx; margin-top: 20rpx; }
.life-habit-mini-grid button { display: flex; align-items: center; gap: 10rpx; min-width: 0; margin: 0; padding: 18rpx; border: 2rpx solid #dce6d5; border-radius: 16rpx; background: #f8faf5; color: #71896b; text-align: left; font-size: 22rpx; }
.life-habit-mini-grid button.checked { background: #edf2e6; }
.life-habit-mini-grid button view { flex: 1; min-width: 0; }
.life-habit-mini-grid button text { display: block; overflow-wrap: anywhere; }
.life-habit-mini-empty {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12rpx;
  margin-top: 18rpx;
  padding: 22rpx 8rpx 6rpx;
  color: #8a9a88;
  font-size: 22rpx;
}
.habit-icon-grid {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  row-gap: 12rpx;
  margin: 0 0 28rpx;
}
.habit-icon-option {
  display: flex;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
  flex: 0 0 18%;
  width: 18%;
  min-height: 84rpx;
  margin: 0;
  padding: 0;
  border: 2rpx solid #e2e8dd;
  border-radius: 14rpx;
  background: #fcfcfa;
  color: #648268;
}
.habit-icon-glyph {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 44rpx;
  height: 44rpx;
}
.habit-icon-option.selected {
  border-color: #7ea284;
  background: #edf3e8;
}
.plan-important-row { display: flex; align-items: center; justify-content: space-between; gap: 16rpx; margin-bottom: 18rpx; }
.plan-important-row .habit-field-label { margin: 0; flex: 1; }
.plan-important-switch { flex: 0 0 auto; display: flex; align-items: center; }
.plan-inline-field {
  position: relative;
  z-index: 1;
  display: flex;
  align-items: center;
  gap: 16rpx;
  margin-bottom: 22rpx;
}
.plan-inline-field.open { z-index: 60; }
.plan-inline-label {
  flex: 0 0 auto;
  width: 140rpx;
  color: #4f6657;
  font-size: 23rpx;
  font-weight: 600;
  line-height: 1.3;
}
.plan-inline-trigger {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex: 1 1 auto;
  box-sizing: border-box;
  width: 0;
  min-width: 0;
  height: 56rpx;
  min-height: 56rpx;
  max-height: 56rpx;
  margin: 0;
  padding: 0 16rpx;
  border: 2rpx solid #dfe6dc;
  border-radius: 12rpx;
  background: #fffefa;
  color: #344b39;
  font-size: 24rpx;
  font-weight: 400;
  text-align: left;
  line-height: 1.2;
}
.plan-inline-caret { color: #7f9178; font-size: 22rpx; }
.plan-category-mask {
  position: fixed;
  inset: 0;
  z-index: 1;
  background: rgba(37, 53, 28, 0.08);
}
.plan-category-panel {
  position: absolute;
  top: calc(100% + 8rpx);
  left: 156rpx;
  right: 0;
  z-index: 2;
  display: flex;
  min-height: 220rpx;
  overflow: hidden;
  border: 2rpx solid #d7e4d4;
  border-radius: 18rpx;
  background: #fffefa;
  box-shadow: 0 16rpx 48rpx #25351c28;
}
.plan-category-rail {
  display: flex;
  flex-direction: column;
  gap: 8rpx;
  flex: 0 0 120rpx;
  padding: 18rpx 12rpx;
  background: #f3f6ef;
  border-right: 2rpx solid #e8eee3;
}
.plan-category-rail-title {
  margin-bottom: 8rpx;
  color: #9aa894;
  font-size: 20rpx;
}
.plan-category-rail-item {
  padding: 12rpx 10rpx;
  border-radius: 12rpx;
  color: #6f8466;
  font-size: 22rpx;
  text-align: center;
}
.plan-category-rail-item.active {
  background: #e5efe2;
  color: #4b6d50;
  font-weight: 650;
}
.plan-category-options {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 6rpx;
  padding: 14rpx;
}
.plan-category-option {
  display: flex;
  align-items: center;
  width: 100%;
  min-height: 64rpx;
  margin: 0;
  padding: 0 18rpx;
  border: 0;
  border-radius: 12rpx;
  background: transparent;
  color: #425b49;
  font-size: 24rpx;
  text-align: left;
}
.plan-category-option.selected {
  background: #edf3e8;
  color: #4b6d50;
  font-weight: 650;
}
.plan-date-field {
  display: flex;
  flex-direction: row;
  flex-wrap: wrap;
  align-items: center;
  box-sizing: border-box;
  width: 100%;
  max-width: 100%;
  margin-bottom: 22rpx;
  column-gap: 12rpx;
  row-gap: 0;
}
.plan-date-field :deep(.field-label),
.plan-date-field.date-field .field-label {
  flex: 0 0 auto;
  width: 140rpx;
}
.plan-date-field :deep(.date-trigger),
.plan-date-field.date-field .date-trigger {
  flex: 1 1 auto;
  width: 0;
  min-width: 0;
  max-width: none;
}
.plan-important-row.compact .plan-important-switch {
  transform: scale(0.85);
  transform-origin: right center;
}
.plan-title-textarea {
  margin-bottom: 8rpx;
}
.plan-inline-trigger::after,
.plan-category-option::after {
  border: 0;
}

.life-banner { display: flex; align-items: center; gap: 20rpx; margin-bottom: 25rpx; padding: 28rpx; border: 2rpx solid #e4eadc; border-radius: 24rpx; background: #edf2e7; color: #7d916c; font-size: 25rpx; }
.life-banner > view { flex: 1; min-width: 0; }
.life-banner-sub { display: block; margin-top: 8rpx; color: #9ba88c; font-size: 20rpx; line-height: 1.5; }
.life-habit-list { background: transparent; border: 0; padding: 0; }
.life-habit-grid { display: flex; flex-direction: column; gap: 22rpx; margin-top: 20rpx; }
.life-habit-card { padding: 30rpx; border: 2rpx solid #e8ece5; border-radius: 28rpx; background: #fff; }
.life-habit-top { display: flex; align-items: flex-start; justify-content: space-between; gap: 16rpx; }
.life-habit-leading { display: flex; align-items: flex-start; gap: 18rpx; flex: 1; min-width: 0; }
.life-habit-icon { display: flex; align-items: center; justify-content: center; flex: 0 0 auto; width: 66rpx; height: 66rpx; border-radius: 18rpx; background: #eaf0e7; color: #648268; }
.life-habit-copy { flex: 1; min-width: 0; }
.life-habit-title { display: block; margin-top: 2rpx; color: #293a30; font-size: 32rpx; font-weight: 700; line-height: 1.35; overflow-wrap: anywhere; word-break: break-word; }
.life-habit-goal { display: block; margin-top: 10rpx; color: #91a37e; font-size: 22rpx; line-height: 1.5; overflow-wrap: anywhere; word-break: break-word; }
.habit-top-right { flex: 0 0 auto; }
.life-habit-week-toggle { display: block; box-sizing: border-box; width: 100%; margin: 28rpx 0 24rpx; padding: 0; border: 0; background: transparent; text-align: left; line-height: 1.2; }
.life-habit-week { display: flex; width: 100%; box-sizing: border-box; margin: 0; gap: 0; }
.life-habit-week > view { display: flex; flex: 1 1 0; flex-direction: column; align-items: center; gap: 8rpx; min-width: 0; color: #a0ac92; font-size: 18rpx; }
.life-habit-week > view > text:last-child { display: flex; align-items: center; justify-content: center; box-sizing: border-box; width: 100%; max-width: 42rpx; height: 42rpx; border-radius: 50%; background: #f4f6f0; color: #a9b39c; font-size: 17rpx; }
.life-habit-week > view > text.done { background: #e7efdd; color: #809b68; }
.life-habit-week > view > text.current { border: 2rpx solid #bccbaa; }
.life-habit-check { min-height: 72rpx; border: 2rpx solid #dce7d5; border-radius: 15rpx; background: #fff; color: #6d8a60; font-size: 24rpx; }
.life-habit-check.done { background: #eff5e8; border-color: #d9e4cb; }
.life-habit-streak { display: block; margin-top: 16rpx; color: #8a9a88; font-size: 22rpx; text-align: center; }
.life-mood-timeline { padding: 28rpx 22rpx 24rpx; }
.life-mood-timeline.open { background: #fcfdf9; }
.mood-timeline-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12rpx;
}
.mood-timeline-hint { color: #9aa894; font-size: 20rpx; }
.mood-timeline-today {
  flex: 0 0 auto;
  width: auto;
  margin: 0;
  padding: 0 4rpx;
  border: 0;
  background: transparent;
  color: #66805e;
  font-size: 22rpx;
  font-weight: 550;
}
.mood-timeline-today::after { border: 0; }
.life-mood-days { display: flex; margin-top: 28rpx; }
.life-mood-day { box-sizing: border-box; flex: 0 0 14.285714%; width: 14.285714%; }
.life-mood-day { display: flex; flex-direction: column; align-items: center; gap: 12rpx; min-width: 0; color: #a2ae93; font-size: 16rpx; text-align: center; }
.life-mood-day.future { opacity: .38; }
.life-mood-day-icon { width: 44rpx; height: 44rpx; border-radius: 50%; }
.life-mood-day-icon.recorded { box-shadow: 0 0 0 4rpx #d7e6cf; }
.life-mood-day > text.selected { color: #5f8065; font-weight: 650; }
.life-mood-day .recorded { color: #99b17d; }
.mood-calendar-wrap { margin-top: 8rpx; }
.mood-intro { display: flex; align-items: flex-end; justify-content: space-between; gap: 12rpx; }
.mood-create-button { display: flex; align-items: center; justify-content: center; flex: 0 0 auto; box-sizing: border-box; width: auto; min-height: 68rpx; margin: 0; padding: 0 22rpx; border: 0; border-radius: 14rpx; background: #587d65; color: #fff; text-align: center; font-size: 22rpx; font-weight: 600; line-height: 1.2; }
.mood-banner { display: flex; align-items: center; gap: 14rpx; margin-bottom: 22rpx; padding: 22rpx 24rpx; border: 2rpx solid #e2eadc; border-radius: 22rpx; background: #edf3e8; color: #6f8466; }
.mood-banner-copy { flex: 1; min-width: 0; font-size: 21rpx; line-height: 1.55; }
.mood-privacy-button { flex: 0 0 auto; width: auto; margin: 0; padding: 0 8rpx; border: 0; background: transparent; color: #5f7a5f; font-size: 20rpx; white-space: nowrap; }
.mood-search { display: flex; align-items: center; gap: 14rpx; height: 80rpx; margin-bottom: 22rpx; padding: 0 22rpx; border: 2rpx solid #e4e7dc; border-radius: 18rpx; background: #fff; color: #9aaa99; }
.mood-search input { flex: 1; min-width: 0; font-size: 24rpx; }
.mood-card { margin-bottom: 22rpx; padding: 34rpx 32rpx; border: 2rpx solid #e8ece5; border-radius: 26rpx; background: #fff; }
.mood-card-top { display: flex; align-items: center; justify-content: space-between; }
.mood-date { padding: 6rpx 12rpx; border-radius: 8rpx; background: #f6f3e9; color: #ba9b60; font-size: 20rpx; }
.mood-card-icon { width: 44rpx; height: 44rpx; }
.mood-card-heading {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16rpx;
  margin-top: 28rpx;
}
.mood-card-title {
  flex: 1;
  min-width: 0;
  color: #293a30;
  font-size: 30rpx;
  font-weight: 700;
  line-height: 1.45;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.mood-card-mood {
  flex: 0 0 auto;
  max-width: 36%;
  color: #7d8d74;
  font-size: 22rpx;
  font-weight: 400;
  line-height: 1.45;
  text-align: right;
}
.mood-credit { display: flex; align-items: flex-start; gap: 12rpx; margin-top: 22rpx; padding: 18rpx 20rpx; border-radius: 16rpx; background: #eef4ea; color: #6a8260; font-size: 23rpx; line-height: 1.6; }
.mood-credit text { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.mood-card-actions { display: flex; align-items: center; justify-content: space-between; margin-top: 30rpx; padding-top: 22rpx; border-top: 2rpx solid #eff1e9; }
.mood-card-actions button { width: auto; margin: 0; padding: 0; border: 0; background: transparent; color: #628265; font-size: 24rpx; }
.mood-delete { display: inline-flex; align-items: center; justify-content: center; color: #9a8f8d; }
.mood-hidden { margin-top: 28rpx; padding: 36rpx 20rpx; border-radius: 16rpx; background: #f5f7f1; color: #8a9680; text-align: center; font-size: 24rpx; }
.mood-empty { display: flex; flex-direction: column; align-items: center; gap: 14rpx; margin: 20rpx 0 40rpx; padding: 50rpx 20rpx; color: #89988a; text-align: center; font-size: 23rpx; }
.mood-empty-icon { width: 72rpx; height: 72rpx; }
.mood-empty-title { color: #80926e; font-size: 30rpx; font-weight: 700; }
.mood-empty-button { display: flex; align-items: center; justify-content: center; width: auto; min-height: 68rpx; margin-top: 10rpx; padding: 0 28rpx; border: 2rpx solid #dfe5d7; border-radius: 14rpx; background: #ffffff45; color: #68755f; text-align: center; font-size: 22rpx; line-height: 1.2; }
.mood-modal { height: 80vh; max-height: 80vh; display: flex; flex-direction: column; }
.mood-modal-body { flex: 1 1 auto; height: 0; min-height: 0; padding: 30rpx 38rpx 20rpx; box-sizing: border-box; }

.mood-edit-modal { overflow: visible; }
.mood-edit-body {
  position: relative;
  overflow-x: hidden;
  overflow-y: auto;
  max-height: calc(80vh - 240rpx);
}
.mood-edit-body::-webkit-scrollbar {
  width: 0;
  height: 0;
  display: none;
}
.mood-date-row {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 12rpx;
  margin-bottom: 24rpx;
  position: relative;
  z-index: 6;
}
.mood-date-label {
  flex: 0 0 auto;
  width: auto;
  color: #6f7d69;
  font-size: 23rpx;
}
.mood-date-label text { color: #b18d74; }
.mood-date-field {
  display: block;
  width: 100%;
  position: relative;
  z-index: 6;
}
.mood-date-trigger {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12rpx;
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  min-height: 75rpx;
  padding: 14rpx 20rpx;
  border: 2rpx solid #dfe6dc;
  border-radius: 16rpx;
  background: #fffefa;
  color: #344b39;
  font-size: 26rpx;
  font-weight: 400;
  line-height: 1.35;
}
.mood-date-trigger.open {
  border-color: #9bc3a1;
}
.mood-date-trigger.disabled {
  opacity: 0.55;
}
.mood-modal-foot {
  justify-content: space-between;
}
.mood-picker { display: flex; align-items: center; justify-content: space-between; box-sizing: border-box; width: 100%; min-height: 88rpx; margin-bottom: 28rpx; padding: 0 22rpx; border: 2rpx solid #e2e8dd; border-radius: 14rpx; background: #fcfcfa; color: #344a39; font-size: 26rpx; }
.mood-choice-row { display: flex; justify-content: space-between; gap: 6rpx; margin: 4rpx 0 28rpx; }
.mood-choice { display: flex; flex: 1; flex-direction: column; align-items: center; gap: 10rpx; min-width: 0; margin: 0; padding: 0; border: 0; background: transparent; color: #8b9786; font-size: 20rpx; line-height: 1.3; }
.mood-choice-glyph { display: flex; align-items: center; justify-content: center; width: 72rpx; height: 72rpx; border-radius: 50%; }
.mood-choice-icon { display: block; width: 62rpx; height: 62rpx; }
.mood-choice-label { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mood-choice.selected { color: #4b6d50; font-weight: 600; }
.mood-choice.selected .mood-choice-glyph { background: #e5efe2; }
.mood-textarea { box-sizing: border-box; width: 100%; height: 160rpx; margin-bottom: 28rpx; padding: 18rpx 22rpx; border: 2rpx solid #e2e8dd; border-radius: 14rpx; background: #fcfcfa; color: #344a39; font-size: 26rpx; line-height: 1.55; }
.mood-choice::after { border: 0; }
.life-week-heading .life-week-nav::after, .life-week-heading .life-today-link::after, .life-month-title::after, .life-week-strip button::after, .life-filters button::after, .life-habit-check::after, .life-habit-week-toggle::after, .mood-create-button::after, .mood-privacy-button::after, .mood-card-actions button::after, .mood-empty-button::after, .plan-create-button::after, .life-edit::after, .life-text-link::after, .life-link-button::after, .life-habit-mini-grid button::after { border: 0; }
.habit-intro { display: flex; align-items: flex-start; justify-content: space-between; gap: 12rpx; padding-top: 10rpx; padding-bottom: 42rpx; }
.life-intro-copy { flex: 1; min-width: 0; }
.habit-intro .life-title { margin-top: 0; font-size: 40rpx; }
.habit-intro .life-desc { margin-top: 18rpx; color: #8b997f; }
.habit-intro-actions { display: flex; align-items: center; justify-content: flex-end; gap: 12rpx; flex: 0 0 auto; }
.habit-cleanup-button,
.habit-new-button { display: flex; align-items: center; justify-content: center; flex: 0 0 auto; box-sizing: border-box; width: auto; min-height: 68rpx; margin: 0; padding: 0 22rpx; border-radius: 13rpx; text-align: center; font-size: 22rpx; font-weight: 650; line-height: 1.2; }
.habit-cleanup-button { border: 0; background: transparent; color: #7d8b7b; }
.habit-new-button { border: 2rpx solid #9bcba7; background: transparent; color: #4f8061; }
.habit-banner { min-height: 128rpx; margin-bottom: 46rpx; padding: 24rpx 32rpx; border-radius: 26rpx; box-sizing: border-box; }
.habit-sync-banner { display: flex; align-items: center; justify-content: space-between; gap: 16rpx; margin-top: -30rpx; margin-bottom: 28rpx; padding: 20rpx 24rpx; border: 2rpx solid #e6ebdf; border-radius: 18rpx; background: #f7faf3; color: #7a8d6f; font-size: 22rpx; line-height: 1.45; }
.habit-sync-banner .life-text-link { flex: 0 0 auto; margin: 0; padding: 0; }
.life-habit-grid { display: flex; flex-direction: column; gap: 30rpx; margin-bottom: 35rpx; }
.life-habit-card { padding: 42rpx 36rpx 36rpx; border: 2rpx solid #e8ece5; border-radius: 25rpx; background: #fff; }
.life-habit-top { display: flex; align-items: flex-start; justify-content: space-between; gap: 18rpx; }
.life-habit-leading { display: flex; align-items: flex-start; gap: 18rpx; flex: 1; min-width: 0; }
.life-habit-icon { display: flex; align-items: center; justify-content: center; flex: 0 0 auto; width: 60rpx; height: 60rpx; border-radius: 15rpx; background: #eaf0e7; color: #648268; }
.life-habit-copy { flex: 1; min-width: 0; }
.habit-edit-button { display: flex; align-items: center; justify-content: center; width: 58rpx; height: 58rpx; margin: 0; padding: 0; border: 0; background: transparent; color: #7c887c; font-size: 34rpx; line-height: 1; }
.life-habit-title { display: block; margin-top: 2rpx; color: #293a30; font-size: 34rpx; font-weight: 700; line-height: 1.35; overflow-wrap: anywhere; word-break: break-word; }
.life-habit-goal { display: block; margin-top: 12rpx; color: #91a37e; font-size: 23rpx; line-height: 1.5; overflow-wrap: anywhere; word-break: break-word; }
.habit-top-right { flex: 0 0 auto; }
.life-habit-week-toggle { display: block; box-sizing: border-box; width: 100%; margin: 36rpx 0 28rpx; padding: 0; border: 0; background: transparent; text-align: left; line-height: 1.2; }
.life-habit-week { display: flex; width: 100%; box-sizing: border-box; margin: 0; gap: 0; }
.life-habit-week > view { display: flex; flex: 1 1 0; flex-direction: column; align-items: center; gap: 8rpx; min-width: 0; box-sizing: border-box; color: #a0ac92; font-size: 18rpx; }
.life-habit-week > view > text:last-child { display: flex; align-items: center; justify-content: center; box-sizing: border-box; width: 100%; max-width: 42rpx; height: 42rpx; border-radius: 50%; background: #f4f6f0; color: #a9b39c; font-size: 17rpx; }
.life-habit-week > view > text.done { background: #e7efdd; color: #809b68; }
.life-habit-week > view > text.current { border: 2rpx solid #bccbaa; }
.life-habit-check { display: flex; align-items: center; justify-content: center; width: 100%; min-height: 76rpx; margin: 0; border: 2rpx solid #dce2d5; border-radius: 13rpx; background: #fff; color: #6d8a60; font-size: 22rpx; }
.life-habit-check.done { background: #eff5e8; border-color: #d9e4cb; }
.life-habit-streak { display: block; margin-top: 18rpx; color: #8a9a88; font-size: 22rpx; text-align: center; }
.life-habit-empty { padding: 45rpx 25rpx; border: 2rpx solid #e8ece5; border-radius: 25rpx; background: #fff; color: #879481; text-align: center; }
.life-habit-empty button { display: flex; align-items: center; justify-content: center; width: auto; min-height: 68rpx; margin: 20rpx auto 0; padding: 0 24rpx; border: 2rpx solid #9bcba7; border-radius: 13rpx; background: transparent; color: #4f8061; font-size: 23rpx; font-weight: 650; }
.habit-modal-backdrop { position: fixed; inset: 0; z-index: 100; display: flex; align-items: center; justify-content: center; padding: 30rpx; background: #29332955; box-sizing: border-box; }
.habit-modal-mask { position: absolute; inset: 0; }
.habit-modal { position: relative; z-index: 1; display: flex; flex-direction: column; width: 100%; max-width: 690rpx; max-height: 80vh; border-radius: 28rpx; background: #fffefa; overflow: hidden; }
.habit-modal.mood-edit-modal,
.habit-modal.plan-modal { overflow: visible; }
.plan-modal-body { position: relative; overflow: visible; max-height: calc(80vh - 240rpx); }
.habit-modal-head { display: flex; align-items: center; justify-content: space-between; flex: 0 0 auto; padding: 30rpx 38rpx; border-bottom: 2rpx solid #eef0e8; color: #303a32; font-size: 28rpx; font-weight: 700; }
.habit-modal-head button { width: 48rpx; height: 48rpx; margin: 0; padding: 0; border: 0; background: transparent; color: #829083; font-size: 42rpx; line-height: 1; }
.habit-modal-body { flex: 0 1 auto; height: auto; min-height: 0; max-height: calc(80vh - 240rpx); padding: 40rpx 38rpx 35rpx; box-sizing: border-box; }
.habit-modal-feedback { flex: 0 0 auto; max-height: 24vh; overflow-y: auto; padding: 12rpx 38rpx; background: #fffefa; }
.habit-modal-feedback .form-error { display: block; margin: 0; line-height: 1.45; overflow-wrap: anywhere; }
.habit-field-label { display: block; margin-bottom: 13rpx; color: #6f7d69; font-size: 23rpx; }
.habit-field-label text { color: #b18d74; }
.habit-modal-input { width: 100%; height: 88rpx; margin-bottom: 30rpx; padding: 0 22rpx; border: 2rpx solid #e2e8dd; border-radius: 14rpx; background: #fcfcfa; color: #344a39; font-size: 26rpx; box-sizing: border-box; }
.habit-modal-foot {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 16rpx;
  padding: 22rpx 38rpx max(22rpx, env(safe-area-inset-bottom));
  border-top: 2rpx solid #eef0e8;
  background: #fffefa;
}
.habit-modal-foot-spacer { flex: 1 1 auto; min-width: 0; }
.habit-modal-foot .habit-delete-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 68rpx;
  width: 68rpx;
  min-width: 68rpx;
  min-height: 68rpx;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: 12rpx;
  background: transparent;
  color: #a85248;
  line-height: 1;
}
.habit-modal-foot .habit-cancel,
.habit-modal-foot .habit-save {
  display: flex;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
  flex: 0 0 auto;
  width: auto;
  min-width: 148rpx;
  min-height: 68rpx;
  margin: 0;
  padding: 0 24rpx;
  border-radius: 12rpx;
  font-size: 22rpx;
  font-weight: 600;
  line-height: 1.2;
  text-align: center;
}
.habit-modal-foot .habit-cancel {
  border: 2rpx solid #e4e8de;
  background: #fffefa;
  color: #6e7b69;
}
.habit-modal-foot .habit-save {
  border: 2rpx solid #587d65;
  background: #587d65;
  color: #fff;
}
.form-error { margin-bottom: 16rpx; color: #a85248; font-size: 22rpx; }
.habit-cleanup-button::after, .habit-new-button::after, .habit-edit-button::after, .life-habit-empty button::after, .habit-modal button::after { border: 0; }
</style>
