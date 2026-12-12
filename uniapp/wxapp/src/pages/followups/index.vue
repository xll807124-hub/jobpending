<script setup>
import { computed, ref, watch } from 'vue'
import { onLoad, onShow, onHide } from '@dcloudio/uni-app'
import { coreApi } from '../../lib/core-api.js'
import { createOperationId, hasSession } from '../../lib/request.js'
import { reminderApi, askAndRegisterReminder, reminderErrorText, reminderSessionKey } from '../../lib/reminder-api.js'
import { recordReminderPageQuery, pendingReminderPlanId, clearReminderPlanId } from '../../lib/reminder-landing.js'
import { hasFutureReminderStart, reminderKindOnPlanSave } from '../../lib/reminder-rules.js'
import { isMiniProgram } from '../../platform.js'
import { isTerminalStatus, terminalActionMessage } from '../../lib/action-form.js'
import { readLifeTools, writeLifeTools, readHabitCheckDrafts, writeHabitCheckDrafts, readWeeklyLearning, writeWeeklyLearning } from '../../store.js'
import { makeId } from '../../platform.js'
import { habitTemplates, normalizeHabitIcon, habitLogs, toggleHabitDate, nowTime } from '../../domain.js'
import {
  absorbLocalHabitLogsIntoDrafts,
  clearSyncedHabitCheck,
  effectiveHabitLogs,
  isLikelyOfflineHabitError,
  listHabitCheckSyncActions,
  normalizeHabitCheckDrafts,
  toggleHabitCheckDraft,
  countPendingHabitChecks,
} from '../../lib/life-habit-sync.js'
import {
  lifeApi,
  describeLifeError,
  isFeatureDisabled,
  isHabitTitleConflict,
  isUnknownPlanFieldError,
  isProcessingResult,
  habitFromCloud,
  habitToCloudBody,
  planFromCloud,
  planToCloudBody,
  planScheduleEchoed,
  lifeCapabilities,
} from '../../lib/life-api.js'
import { requireCloudOrLocal, mergeById, weeklyLearningFromCloud, listLifePlansForDay, promptHabitSaveDestination } from '../../lib/life-sync.js'
import { mergeHabitsPreferCloud, missingHabitTemplates } from '../../lib/life-habit-defaults.js'
import Icon from '../../components/Icon.vue'
import LocalSaveSwitch from '../../components/LocalSaveSwitch.vue'
import FeatureDisabledBanner from '../../components/FeatureDisabledBanner.vue'
import DatePickerField from '../../components/DatePickerField.vue'
import TimePickerSheet from '../../components/TimePickerSheet.vue'
import { collectPlanMarkedDates } from '../../lib/calendar-marks.js'
import { actionCalendarRange } from '../../lib/action-calendar.js'
import { formatDisplayDateTime } from '../../lib/datetime-display.js'

function chinaToday() {
  const now = new Date()
  const shifted = new Date(now.getTime() + 8 * 3600 * 1000)
  return shifted.toISOString().slice(0, 10)
}

function weekDays(anchor) {
  const date = new Date(`${anchor}T12:00:00`)
  const monday = new Date(date)
  monday.setDate(date.getDate() - (date.getDay() + 6) % 7)
  return Array.from({ length: 7 }, (_, index) => {
    const day = new Date(monday)
    day.setDate(monday.getDate() + index)
    return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`
  })
}

const actions = ref([])
const weekly = ref(null)
const error = ref('')
const busyId = ref('')
const pendingOperations = new Map()
const dueDraft = ref({})
const loggedIn = ref(hasSession())
const lastOperationId = ref('')
const today = ref(chinaToday())
const selectedDay = ref(chinaToday())
const weekCalendarOpen = ref(false)
const openDueActionId = ref('')
const weekdayLabels = ['一', '二', '三', '四', '五', '六', '日']

function closeWeekCalendar() {
  weekCalendarOpen.value = false
  if (calendarVisibleMonth.value !== selectedDay.value.slice(0, 7)) loadActionMarks(selectedDay.value.slice(0, 7))
}

function toggleWeekCalendar() {
  weekCalendarOpen.value = !weekCalendarOpen.value
  if (!weekCalendarOpen.value && calendarVisibleMonth.value !== selectedDay.value.slice(0, 7)) loadActionMarks(selectedDay.value.slice(0, 7))
}

/** 周条四周留白点按即可展开月历（日期按钮自行 stop）。 */
function onWeekPanelBlankTap() {
  weekCalendarOpen.value = !weekCalendarOpen.value
  if (!weekCalendarOpen.value && calendarVisibleMonth.value !== selectedDay.value.slice(0, 7)) loadActionMarks(selectedDay.value.slice(0, 7))
}

function onWeekPickerOpenChange(isOpen) {
  if (!isOpen) weekCalendarOpen.value = false
}

function selectWeekDay(day) {
  if (!day) return
  selectedDay.value = day
  closeWeekCalendar()
}

function onDuePickerOpenChange(actionId, isOpen) {
  openDueActionId.value = isOpen ? actionId : (openDueActionId.value === actionId ? '' : openDueActionId.value)
}
const localPlans = ref([])
const localHabits = ref([])
const cloudHabits = ref([])
const cloudDayPlans = ref([])
const calendarCloudPlans = ref([])
const calendarMarksError = ref('')
const historyDates = ref([])
const historyActions = ref([])
const historyError = ref('')
const marksError = ref('')
const historyLoading = ref(false)
let historyGeneration = 0
let marksGeneration = 0
let calendarSession = ''
const calendarVisibleMonth = ref(selectedDay.value.slice(0, 7))
async function loadActionMarks(month = calendarVisibleMonth.value) {
  calendarVisibleMonth.value = month
  const generation = ++marksGeneration
  const session = reminderSessionKey()
  historyDates.value = []
  marksError.value = ''
  if (!hasSession()) return
  try {
    const result = await coreApi.actionCalendar({ ...actionCalendarRange(month), limit: 1 })
    if (generation === marksGeneration && session === reminderSessionKey()) historyDates.value = Array.isArray(result.dates) ? result.dates : []
  } catch (problem) {
    if (generation === marksGeneration && session === reminderSessionKey()) marksError.value = '求职动作日期暂未读到，请稍后重试'
  }
}
async function loadActionHistory(day = selectedDay.value) {
  const generation = ++historyGeneration
  const session = reminderSessionKey()
  historyActions.value = []
  historyError.value = ''
  historyLoading.value = hasSession()
  if (!hasSession()) return
  try {
    const items = []
    let offset = 0
    let hasMore
    do {
      const result = await coreApi.actionCalendar({ from: day, to: day, limit: 100, offset })
      if (generation !== historyGeneration || session !== reminderSessionKey()) return
      items.push(...(result.items || []))
      offset = items.length
      hasMore = result.has_more
      if (hasMore && !(result.items || []).length) throw new Error('分页未前进')
    } while (hasMore)
    historyActions.value = items
  } catch (problem) {
    if (generation === historyGeneration && session === reminderSessionKey()) historyError.value = '历史求职动作暂未读到，请稍后重试'
  } finally {
    if (generation === historyGeneration) historyLoading.value = false
  }
}
const habitCheckDrafts = ref({})
const habitIconById = ref({})
const habits = computed(() => mergeHabitsPreferCloud(
  cloudHabits.value,
  localHabits.value.map(item => ({ ...item, source: item.source || 'local' })),
))
const cloudHabitsLoadOk = ref(false)

function habitCheckedDays(item) {
  return effectiveHabitLogs(item, habitCheckDrafts.value)
}

function persistHabitCheckDrafts(next) {
  const drafts = normalizeHabitCheckDrafts(next)
  const problem = writeHabitCheckDrafts(drafts)
  if (problem) {
    localError.value = problem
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
  const actions = listHabitCheckSyncActions(drafts, cloudHabits.value)
  for (const action of actions) {
    const habit = cloudHabits.value.find(row => row.id === action.habitId)
    if (!habit) continue
    try {
      if (action.type === 'check') await lifeApi.checkHabit(habit.id, action.day, habit.version)
      else await lifeApi.uncheckHabit(habit.id, action.day, habit.version)
      drafts = clearSyncedHabitCheck(drafts, action.habitId, action.day, action.type)
      persistHabitCheckDrafts(drafts)
      await loadLifeCloud()
    } catch (problem) {
      if (isFeatureDisabled(problem) || isLikelyOfflineHabitError(problem)) return
      localError.value = describeLifeError(problem)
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
  if (localChanged) saveLocal(localPlans.value, absorbed.localHabits)
  await syncPendingHabitChecks()
}
let ensuringCloudHabitDefaults = false

function loadHabitIconMap() {
  try {
    const value = uni.getStorageSync('gap-habit-icons-v1')
    habitIconById.value = value && typeof value === 'object' ? value : {}
  } catch {
    habitIconById.value = {}
  }
}
const category = ref('全部')
const categories = ['全部', '求职', '学习', '生活', '运动']
const learning = ref(null)
const learningEditing = ref(false)
const learningDraft = ref({ title: '', detail: '', target: 4 })
const learningSaveLocal = ref(false)
const learningVersion = ref(null)
const localError = ref('')
const featureDisabled = ref(false)
const busyLife = ref(false)
const planEditing = ref(false)
const planTimePicking = ref(false)
const reminderState = ref(null)
const reminderBusy = ref(false)
const reminderMessage = ref('')
const planReminderPending = ref(null)
const dailyReminderPending = ref(null)
const editingPlanReminderState = ref(null)
const landingPlanId = ref('')
const landingPlan = ref(null)
const landingPlanSessionKey = ref('')
onLoad(options => {
  landingPlanId.value = recordReminderPageQuery(options)
})
async function locateLandingPlan() {
  const id = landingPlanId.value || pendingReminderPlanId()
  if (!id || !hasSession()) return
  landingPlanId.value = ''
  clearReminderPlanId()
  try {
    let cursor
    for (let page = 0; page < 40; page += 1) {
      const result = await lifeApi.listLifePlans({ limit: 50, cursor })
      const found = result?.items?.find(item => item.id === id)
      if (found) {
        landingPlan.value = planFromCloud(found)
        landingPlanSessionKey.value = reminderSessionKey()
        selectedDay.value = found.day
        category.value = '全部'
        await loadLifeCloud()
        reminderMessage.value = `已定位到 ${found.day} 的计划`
        return
      }
      cursor = result?.next_cursor
      if (!cursor) break
    }
    reminderMessage.value = '这项计划暂不可查看，已回到计划列表'
  } catch { reminderMessage.value = '暂未能读取目标计划，已回到计划列表' }
}
async function retryPlanReminderBinding() {
  const pending = planReminderPending.value
  if (!pending?.planId || reminderBusy.value) return
  if (!hasSession() || pending.sessionKey !== reminderSessionKey()) { planReminderPending.value = null; return }
  reminderBusy.value = true
  try {
    if (!pending.subscriptionId && pending.registration) {
      const result = await askAndRegisterReminder('before_start', pending.registration.templateId, pending.registration)
      pending.subscriptionId = result.subscriptionId
      pending.registration = null
    }
    await reminderApi.bind(pending.subscriptionId, pending.planId, pending.bindOperationId)
    planReminderPending.value = null
    reminderMessage.value = '提醒已设置'
  } catch (problem) { reminderMessage.value = reminderErrorText(problem) }
  finally { reminderBusy.value = false }
}
async function retryDailyReminderRegistration() {
  const pending = dailyReminderPending.value
  if (!pending || reminderBusy.value) return
  if (!hasSession() || pending.sessionKey !== reminderSessionKey()) { dailyReminderPending.value = null; return }
  reminderBusy.value = true
  try {
    if (!pending.subscriptionId && pending.registration) {
      const result = await askAndRegisterReminder('daily', pending.registration.templateId, pending.registration)
      pending.subscriptionId = result.subscriptionId
      pending.registration = null
    }
    await reminderApi.bind(pending.subscriptionId, pending.planId, pending.bindOperationId)
    dailyReminderPending.value = null
    reminderMessage.value = '提醒已设置'
  } catch (problem) {
    if (problem.code === 'DAILY_WINDOW_PASSED') dailyReminderPending.value = null
    reminderMessage.value = reminderErrorText(problem)
  }
  finally { reminderBusy.value = false }
}
const planSaveLocal = ref(false)
const planLoginError = '未登录，请登录或打开“保存在本机”。'
function onPlanSaveLocalChange(value) {
  planSaveLocal.value = value
  if (value && localError.value === planLoginError) localError.value = ''
}
const planCategoryOpen = ref(false)
const planDraft = ref({ id: '', title: '', category: '生活', date: chinaToday(), time: '', important: false })
const planCategories = computed(() => categories.slice(1))
const mergedDayPlans = computed(() => {
  const local = localPlans.value
    .filter(item => selectedDay.value === today.value ? item.date <= today.value : item.date === selectedDay.value)
    .map(item => ({ ...item, source: item.source || 'local' }))
  return mergeById(cloudDayPlans.value, local)
})
const filteredLocalPlans = computed(() => mergedDayPlans.value.filter(item => category.value === '全部' || (item.category || '生活') === category.value))
const filteredActions = computed(() => ['全部', '求职'].includes(category.value) ? selectedActions.value : [])
const learningProgress = computed(() => learning.value ? Math.min(100, Math.round((learning.value.completed || 0) / Math.max(1, learning.value.target) * 100)) : 0)

/** 完成 / 结束的动作都按已完成样式保留展示。 */
function isActionDone(action) {
  return action?.status === 'completed' || action?.status === 'ended'
}

function actionBelongsToSelectedDay(action) {
  if (!action?.due_on) return false
  if (selectedDay.value === today.value) return action.due_on <= today.value
  return action.due_on === selectedDay.value
}

/** 服务端完成/结束后可能不再返回该动作，本机暂存以便继续展示。 */
const retainedDoneActions = ref([])

const week = computed(() => weekDays(selectedDay.value))
const markedDates = computed(() => collectPlanMarkedDates({
  actions: actions.value,
  historyDates: historyDates.value,
  retainedActions: retainedDoneActions.value,
  localPlans: localPlans.value,
  cloudPlans: calendarCloudPlans.value,
  selectedDayPlans: cloudDayPlans.value,
}))
const selectedActions = computed(() => {
  return actions.value.filter(action => action.status === 'pending' && actionBelongsToSelectedDay(action))
    .sort((a, b) => String(a.due_on || '').localeCompare(String(b.due_on || '')) || String(a.id).localeCompare(String(b.id)))
})
const historicalActions = computed(() => {
  const byId = new Map()
  for (const action of [...actions.value, ...retainedDoneActions.value, ...historyActions.value]) {
    if (action?.id && isActionDone(action) && action.due_on === selectedDay.value) byId.set(action.id, action)
  }
  return [...byId.values()].sort((a, b) => String(a.id).localeCompare(String(b.id)))
})
const filteredHistoricalActions = computed(() => ['全部', '求职'].includes(category.value) ? historicalActions.value : [])
function historyOperationLabel(action) {
  const time = action.status === 'ended' ? action.ended_at : action.completed_at
  return `${action.status === 'ended' ? '已结束' : '已完成'}${time ? ` · ${formatDisplayDateTime(time)}` : ''}`
}
const upcomingActions = computed(() => actions.value.filter(action => action.due_on > today.value).slice(0, 4))
const overdueCount = computed(() => {
  if (weekly.value) return weekly.value.overdue_pending || 0
  return actions.value.filter(action => action.due_on < today.value).length
})
const dueCount = computed(() => {
  if (weekly.value) return weekly.value.pending_due_this_week || 0
  return actions.value.length
})
const progressWidth = computed(() => {
  if (!dueCount.value) return 100
  return Math.max(0, 100 - overdueCount.value / dueCount.value * 100)
})
const listTitle = computed(() => `${Number(selectedDay.value.slice(5, 7))}月${Number(selectedDay.value.slice(8))}日今日事项`)
const monthLabel = computed(() => `${selectedDay.value.slice(0, 7).replace('-', '年')}月`)
let actionLoadGeneration = 0
async function load() {
  const generation = ++actionLoadGeneration
  const session = reminderSessionKey()
  error.value = ''
  loggedIn.value = hasSession()
  today.value = chinaToday()
  if (!loggedIn.value) {
    actions.value = []
    weekly.value = null
    dueDraft.value = {}
    error.value = '请先登录'
    return
  }
  try {
    const [nextActions, review] = await Promise.all([
      coreApi.actions('all'),
      coreApi.weeklyReview(),
    ])
    if (generation !== actionLoadGeneration || session !== reminderSessionKey()) return
    actions.value = Array.isArray(nextActions) ? nextActions : (nextActions?.items || [])
    weekly.value = review
    dueDraft.value = Object.fromEntries(actions.value.map(action => [action.id, action.due_on]))
  } catch (problem) {
    if (generation === actionLoadGeneration && session === reminderSessionKey()) error.value = problem.message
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
        await lifeApi.createHabit(habitToCloudBody({
          title: template.title,
          goal: template.goal,
          icon: template.icon,
          templateId: template.templateId,
        }))
      } catch (problem) {
        if (isHabitTitleConflict(problem)) continue
        if (isFeatureDisabled(problem)) {
          featureDisabled.value = true
          break
        }
        localError.value = describeLifeError(problem)
        return
      }
    }
    if (missing.length) {
      const page = await lifeApi.listHabits()
      const habitItems = Array.isArray(page?.items) ? page.items : Array.isArray(page) ? page : []
      cloudHabits.value = habitItems.map(item => {
        const mapped = habitFromCloud(item)
        const template = habitTemplates.find(row => row.templateId === mapped.templateId || row.title === mapped.title)
        return {
          ...mapped,
          icon: normalizeHabitIcon(mapped.icon || habitIconById.value[mapped.id] || template?.icon || 'ToolHeart'),
        }
      })
    }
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

let lifeLoadGeneration = 0
async function loadLifeCloud() {
  const generation = ++lifeLoadGeneration
  const session = reminderSessionKey()
  if (!hasSession()) {
    cloudHabits.value = []
    cloudDayPlans.value = []
    learningVersion.value = null
    cloudHabitsLoadOk.value = false
    return
  }
  try {
    const weekStart = weekDays(chinaToday())[0]
    const [habitPage, planItems, weekly] = await Promise.all([
      lifeApi.listHabits(),
      listLifePlansForDay(selectedDay.value),
      lifeApi.getWeeklyLearning(weekStart),
    ])
    if (generation !== lifeLoadGeneration || session !== reminderSessionKey()) return
    const habitItems = Array.isArray(habitPage?.items) ? habitPage.items : Array.isArray(habitPage) ? habitPage : []
    cloudHabits.value = habitItems.map(item => {
      const mapped = habitFromCloud(item)
      const template = habitTemplates.find(row => row.templateId === mapped.templateId || row.title === mapped.title)
      const localMatch = localHabits.value.find(row => row.id === mapped.id)
      return {
        ...mapped,
        icon: normalizeHabitIcon(
          mapped.icon
          || habitIconById.value[mapped.id]
          || localMatch?.icon
          || template?.icon
          || 'ToolHeart',
        ),
      }
    })
    cloudHabitsLoadOk.value = true
    cloudDayPlans.value = planItems.map(planFromCloud)
    const cloudLearning = weeklyLearningFromCloud(weekly, weekStart)
    if (cloudLearning) {
      learning.value = cloudLearning
      learningVersion.value = cloudLearning.version
      learningSaveLocal.value = false
    } else if (!learning.value || learning.value.source === 'cloud') {
      const saved = readWeeklyLearning()
      learning.value = saved.value?.weekStart === weekStart ? { ...saved.value, source: 'local' } : null
      learningVersion.value = null
    }
    await ensureCloudHabitDefaults()
  } catch (problem) {
    if (generation !== lifeLoadGeneration || session !== reminderSessionKey()) return
    cloudHabitsLoadOk.value = false
    localError.value = describeLifeError(problem)
  }
}

let calendarLoadGeneration = 0
async function loadCalendarCloudPlans() {
  const generation = ++calendarLoadGeneration
  const session = reminderSessionKey()
  calendarMarksError.value = ''
  if (!hasSession()) { calendarCloudPlans.value = []; return }
  calendarCloudPlans.value = []
  try {
    const collected = []
    let cursor
    do {
      const page = await lifeApi.listLifePlans({ limit: 50, cursor })
      if (generation !== calendarLoadGeneration || session !== reminderSessionKey()) return
      collected.push(...(page?.items || []).map(planFromCloud))
      cursor = page?.next_cursor
    } while (cursor)
    if (generation === calendarLoadGeneration && session === reminderSessionKey()) calendarCloudPlans.value = collected
  } catch {
    if (generation === calendarLoadGeneration && session === reminderSessionKey()) calendarMarksError.value = '云端日期标记暂未读全，请重试'
  }
}

onShow(async () => {
  const nextSession = reminderSessionKey()
  loggedIn.value = hasSession()
  error.value = loggedIn.value ? '' : '请先登录'
  ++calendarLoadGeneration
  calendarCloudPlans.value = []
  calendarMarksError.value = ''
  cloudDayPlans.value = []
  cloudHabits.value = []
  actions.value = []
  weekly.value = null
  retainedDoneActions.value = []
  if (calendarSession !== nextSession) {
    localPlans.value = []
    localHabits.value = []
  }
  calendarSession = nextSession
  calendarVisibleMonth.value = selectedDay.value.slice(0, 7)
  loadActionMarks()
  loadActionHistory()
  landingPlanId.value = pendingReminderPlanId() || landingPlanId.value
  if (landingPlanSessionKey.value !== reminderSessionKey()) landingPlan.value = null
  if (planReminderPending.value?.sessionKey !== reminderSessionKey()) planReminderPending.value = null
  if (dailyReminderPending.value?.sessionKey !== reminderSessionKey()) dailyReminderPending.value = null
  reminderMessage.value = ''
  reminderState.value = null
  if (hasSession()) {
    try { reminderState.value = await reminderApi.get() }
    catch { /* The reminder settings page explains service availability. */ }
  }
  if (nextSession !== reminderSessionKey()) return
  load()
  loadHabitIconMap()
  const local = readLifeTools()
  localPlans.value = local.plans
  localHabits.value = local.habits.map(item => ({ ...item, icon: normalizeHabitIcon(item.icon), source: 'local' }))
  localError.value = local.error
  const draftSaved = readHabitCheckDrafts()
  habitCheckDrafts.value = normalizeHabitCheckDrafts(draftSaved.drafts)
  if (draftSaved.error) localError.value = draftSaved.error
  const saved = readWeeklyLearning()
  learning.value = saved.value?.weekStart === weekDays(chinaToday())[0] ? { ...saved.value, source: 'local' } : null
  if (saved.error) localError.value = saved.error
  await loadLifeCloud()
  if (nextSession !== reminderSessionKey()) return
  loadCalendarCloudPlans()
  await locateLandingPlan()
  if (hasSession()) await absorbAndSyncHabitChecks()
})
onHide(() => { actions.value = []; dueDraft.value = {}; landingPlan.value = null; historyDates.value = []; historyActions.value = []; calendarCloudPlans.value = []; calendarMarksError.value = ''; cloudDayPlans.value = []; retainedDoneActions.value = []; ++marksGeneration; ++historyGeneration; ++calendarLoadGeneration; ++actionLoadGeneration; ++lifeLoadGeneration })

function moveWeek(days) {
  const date = new Date(`${selectedDay.value}T12:00:00`)
  date.setDate(date.getDate() + days)
  selectedDay.value = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

watch(selectedDay, () => {
  loadLifeCloud()
  if (calendarSession !== reminderSessionKey()) { calendarSession = reminderSessionKey(); historyDates.value = []; historyActions.value = []; retainedDoneActions.value = [] }
  loadActionMarks(selectedDay.value.slice(0, 7))
  loadActionHistory()
})

function hasActionOn(day) {
  return markedDates.value.includes(day)
}

function openCard(action) {
  uni.navigateTo({ url: `/pages/cards/index?id=${action.card_id}` })
}

function createCard() {
  uni.navigateTo({ url: '/pages/cards/index?create=1' })
}

function openLocalPlan(item = null) {
  planReminderPending.value = null
  editingPlanReminderState.value = null
  planDraft.value = item
    ? { id: item.id, title: item.title || '', category: item.category || '生活', date: item.date || selectedDay.value, time: item.time || '', important: Boolean(item.important), done: Boolean(item.done), version: item.version, source: item.source }
    : { id: '', title: '', category: '生活', date: selectedDay.value, time: '', important: false, done: false }
  planSaveLocal.value = item?.source === 'local'
  planCategoryOpen.value = false
  featureDisabled.value = false
  localError.value = ''
  planEditing.value = true
  if (item?.source === 'cloud' && item.id && hasSession()) {
    reminderApi.get(item.id).then(state => {
      if (planEditing.value && planDraft.value.id === item.id) editingPlanReminderState.value = state
    }).catch(() => { /* 提醒状态不可用时仍可编辑和保存事项 */ })
  }
}
function closeLocalPlan() {
  planTimePicking.value = false
  if (!planReminderPending.value?.planId) planReminderPending.value = null
  planCategoryOpen.value = false
  planEditing.value = false
  localError.value = ''
}
function togglePlanCategory() {
  planCategoryOpen.value = !planCategoryOpen.value
}
function choosePlanCategory(value) {
  planDraft.value.category = value
  planCategoryOpen.value = false
}
async function saveLocalPlan(reminderKind = reminderKindOnPlanSave(planDraft.value, {
  saveLocal: planSaveLocal.value, state: editingPlanReminderState.value, miniProgram: isMiniProgram,
})) {
  if (busyLife.value) return
  const withReminder = reminderKind === 'before_start'
  if (!withReminder) planReminderPending.value = null
  const title = planDraft.value.title?.trim() || ''
  const date = planDraft.value.date
  const categoryValue = planDraft.value.category || '生活'
  const time = planDraft.value.time || ''
  const important = Boolean(planDraft.value.important)
  if (!title || title.length > 80) { localError.value = '请填写不超过80字的想完成的事情'; return }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { localError.value = '请选择计划日期'; return }
  const gate = requireCloudOrLocal({ saveLocal: planSaveLocal.value })
  if (!gate.ok) { localError.value = planLoginError; return }
  if (withReminder && (gate.mode === 'local' || planDraft.value.source === 'local' || !hasFutureReminderStart(date, time) || !isMiniProgram)) {
    localError.value = '请使用微信小程序保存云端计划，并设置尚未开始的时间'
    return
  }
  if (withReminder && planDraft.value.source === 'cloud' && planDraft.value.id && !['not_subscribed', 'needs_subscription'].includes(editingPlanReminderState.value?.plan_status)) {
    localError.value = '请先确认这项计划的提醒状态'
    return
  }
  if (gate.mode === 'local' || planDraft.value.source === 'local') {
    if (important) {
      const importantCount = localPlans.value.filter(item => item.date === date && item.important && item.id !== planDraft.value.id).length
      if (importantCount >= 3) { localError.value = '一天先安排三件重要的事就好，可以取消勾选后保存'; return }
    }
    const previous = localPlans.value.find(item => item.id === planDraft.value.id)
    const entry = previous
      ? { ...previous, title, category: categoryValue, date, time, important, source: 'local' }
      : { id: makeId(), title, category: categoryValue, date, time, important, done: false, source: 'local' }
    const next = previous
      ? localPlans.value.map(item => item.id === entry.id ? entry : item)
      : [entry, ...localPlans.value]
    if (saveLocal(next, localHabits.value)) {
      selectedDay.value = date
      closeLocalPlan()
      uni.showToast({ title: '事项已保存', icon: 'success' })
    }
    return
  }
  busyLife.value = true
  localError.value = ''
  featureDisabled.value = false
  try {
    const draftKey = JSON.stringify([planDraft.value.id, title, date, time, categoryValue, important])
    if (planReminderPending.value?.draftKey !== draftKey) planReminderPending.value = null
    if (dailyReminderPending.value?.draftKey !== draftKey) dailyReminderPending.value = null
    if (reminderKind === 'daily' && !dailyReminderPending.value?.subscriptionId && !dailyReminderPending.value?.registration) {
      try {
        const permission = await askAndRegisterReminder('daily', reminderState.value?.template_id)
        if (permission.accepted) dailyReminderPending.value = { draftKey, subscriptionId: permission.subscriptionId, saveOperationId: createOperationId(), bindOperationId: createOperationId(), sessionKey: reminderSessionKey() }
      } catch (problem) {
        if (problem.reminderPending) dailyReminderPending.value = { draftKey, registration: problem.reminderPending, saveOperationId: createOperationId(), bindOperationId: createOperationId(), sessionKey: reminderSessionKey() }
      }
    }
    if (withReminder && !planReminderPending.value?.subscriptionId) {
      try {
        const permission = await askAndRegisterReminder('before_start', reminderState.value?.template_id, planReminderPending.value?.registration || {})
        if (permission.accepted) {
          const previous = planReminderPending.value
          planReminderPending.value = { draftKey, subscriptionId: permission.subscriptionId, saveOperationId: previous?.saveOperationId || createOperationId(), bindOperationId: previous?.bindOperationId || createOperationId(), sessionKey: reminderSessionKey() }
        }
      } catch (problem) {
        if (problem.reminderPending) planReminderPending.value = {
          draftKey, registration: problem.reminderPending, saveOperationId: planReminderPending.value?.saveOperationId || createOperationId(), bindOperationId: planReminderPending.value?.bindOperationId || createOperationId(), sessionKey: reminderSessionKey(),
        }
      }
    }
    const draft = {
      ...planDraft.value,
      day: date,
      date,
      title,
      category: categoryValue,
      time,
      important,
      done: Boolean(planDraft.value.done),
    }
    const withSchedule = lifeCapabilities.planSchedule !== false
    const run = async payload => {
      if (draft.source === 'cloud' && draft.id) {
        return lifeApi.updateLifePlan(draft.id, draft.version, payload, planReminderPending.value?.saveOperationId || dailyReminderPending.value?.saveOperationId)
      }
      return lifeApi.createLifePlan(payload, planReminderPending.value?.saveOperationId || dailyReminderPending.value?.saveOperationId)
    }
    let saved
    let schedulePersisted = withSchedule
    try {
      saved = await run(planToCloudBody(draft, { includeSchedule: withSchedule }))
      if (withSchedule) lifeCapabilities.planSchedule = true
      schedulePersisted = withSchedule && planScheduleEchoed(saved, draft)
    } catch (problem) {
      if (withSchedule && !planReminderPending.value && !dailyReminderPending.value && isUnknownPlanFieldError(problem)) {
        lifeCapabilities.planSchedule = false
        schedulePersisted = false
        saved = await run(planToCloudBody(draft, { includeSchedule: false }))
      } else {
        throw problem
      }
    }
    if (isProcessingResult(saved)) {
      throw Object.assign(new Error(saved.message || '提交结果确认中，请保留原操作 ID 查询或重试'), {
        code: 'OPERATION_PROCESSING',
        operationId: saved.operation_id || saved.id,
      })
    }
    if (reminderKind === 'daily' && dailyReminderPending.value) {
      const planId = saved?.id || saved?.value?.id || draft.id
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
      const planId = saved?.id || saved?.value?.id || draft.id
      if (!planId) {
        planReminderPending.value = null
      } else {
        try {
          await reminderApi.bind(planReminderPending.value.subscriptionId, planId, planReminderPending.value.bindOperationId)
          planReminderPending.value = null
        } catch (problem) {
          planReminderPending.value.planId = planId
        }
      }
    }
    if (planReminderPending.value?.registration) {
      planReminderPending.value.planId = saved?.id || saved?.value?.id || draft.id
    }
    selectedDay.value = date
    await loadLifeCloud()
    loadCalendarCloudPlans()
    closeLocalPlan()
    const toast = schedulePersisted || (!time && !important)
      ? '事项已保存'
      : '事项已保存（时间/重要暂仅本机）'
    uni.showToast({ title: toast, icon: schedulePersisted || (!time && !important) ? 'success' : 'none' })
  } catch (problem) {
    if (isFeatureDisabled(problem)) featureDisabled.value = true
    localError.value = describeLifeError(problem)
  } finally {
    busyLife.value = false
  }
}
function saveLocal(plans, habits) { const problem = writeLifeTools({ plans, habits }); localError.value = problem; if (!problem) { localPlans.value = plans; localHabits.value = habits.map(item => ({ ...item, source: 'local' })) }; return !problem }
async function finishLocal(item) {
  if (item.source === 'cloud') {
    busyLife.value = true
    try {
      await lifeApi.updateLifePlan(item.id, item.version, {
        day: item.date || item.day,
        title: item.title,
        category: item.category || '生活',
        done: !item.done,
      })
      await loadLifeCloud()
    } catch (problem) {
      localError.value = describeLifeError(problem)
    } finally {
      busyLife.value = false
    }
    return
  }
  saveLocal(localPlans.value.map(plan => plan.id === item.id ? { ...plan, done: !plan.done } : plan), localHabits.value)
}
async function toggleLocalHabit(item) {
  if (item.source === 'cloud') {
    const day = today.value
    const checked = habitCheckedDays(item).includes(day)
    if (!hasSession()) {
      queueHabitCheckOffline(item, day, checked)
      return
    }
    busyLife.value = true
    try {
      if (checked) await lifeApi.uncheckHabit(item.id, day, item.version)
      else await lifeApi.checkHabit(item.id, day, item.version)
      clearHabitCheckDraftDay(item.id, day)
      await loadLifeCloud()
    } catch (problem) {
      if (isFeatureDisabled(problem) || isLikelyOfflineHabitError(problem)) {
        if (isFeatureDisabled(problem)) featureDisabled.value = true
        queueHabitCheckOffline(item, day, checked)
      } else {
        localError.value = describeLifeError(problem)
      }
    } finally {
      busyLife.value = false
    }
    return
  }
  saveLocal(localPlans.value, localHabits.value.map(habit => habit.id === item.id ? toggleHabitDate(habit, today.value) : habit))
}
async function chooseHabitLocalSave(tile) {
  const choice = await promptHabitSaveDestination()
  if (choice === 'login') {
    uni.navigateTo({ url: '/pages/login/index' })
    return
  }
  if (choice !== 'local') return
  saveLocal(localPlans.value, [...localHabits.value, {
    id: makeId(),
    templateId: tile.id || tile.templateId,
    title: tile.title,
    goal: tile.goal,
    icon: normalizeHabitIcon(tile.icon),
    logs: [today.value],
    lastChecked: today.value,
    source: 'local',
  }])
}

async function toggleHabitTemplate(tile) {
  if (tile.record) {
    await toggleLocalHabit(tile.record)
    return
  }
  if (!hasSession()) {
    await chooseHabitLocalSave(tile)
    return
  }
  busyLife.value = true
  try {
    const templateId = tile.id || tile.templateId
    let existingId = ''
    try {
      await lifeApi.createHabit(habitToCloudBody({
        title: tile.title,
        goal: tile.goal,
        templateId,
        icon: tile.icon,
      }))
    } catch (problem) {
      if (!isHabitTitleConflict(problem)) throw problem
      existingId = problem.existingId || ''
    }
    await loadLifeCloud()
    const record = (existingId && cloudHabits.value.find(item => item.id === existingId))
      || cloudHabits.value.find(item => item.templateId === templateId || item.title === tile.title)
    if (!record) {
      localError.value = describeLifeError({ code: 'HABIT_TITLE_CONFLICT' })
      return
    }
    if (!habitLogs(record).includes(today.value)) {
      await lifeApi.checkHabit(record.id, today.value, record.version)
    }
    await loadLifeCloud()
  } catch (problem) {
    if (isFeatureDisabled(problem)) {
      featureDisabled.value = true
      await chooseHabitLocalSave(tile)
    }
    localError.value = describeLifeError(problem)
  } finally {
    busyLife.value = false
  }
}
function startLearning() {
  learningDraft.value = learning.value ? { ...learning.value } : { title: '', detail: '', target: 4, completed: 0 }
  learningSaveLocal.value = learning.value?.source === 'local'
  featureDisabled.value = false
  localError.value = ''
  learningEditing.value = true
}
function closeLearning() {
  learningEditing.value = false
  localError.value = ''
}
async function saveLearning() {
  if (busyLife.value) return
  const title = learningDraft.value.title?.trim()
  const target = Number(learningDraft.value.target)
  if (!title || !Number.isInteger(target) || target < 1 || target > 30) { localError.value = '请填写学习内容和 1 至 30 次的计划'; return }
  const weekStart = weekDays(chinaToday())[0]
  const gate = requireCloudOrLocal({ saveLocal: learningSaveLocal.value })
  if (!gate.ok) { localError.value = gate.message; return }
  if (gate.mode === 'local' || learning.value?.source === 'local') {
    const next = { weekStart, title: title.slice(0, 100), detail: (learningDraft.value.detail || '').trim().slice(0, 200), target, completed: Math.min(target, learningDraft.value.completed || 0), source: 'local' }
    const problem = writeWeeklyLearning(next)
    localError.value = problem
    if (!problem) { learning.value = next; learningEditing.value = false }
    return
  }
  busyLife.value = true
  localError.value = ''
  featureDisabled.value = false
  try {
    const saved = await lifeApi.saveWeeklyLearning(weekStart, {
      title: title.slice(0, 100),
      detail: (learningDraft.value.detail || '').trim().slice(0, 200) || null,
      target,
    }, learningVersion.value || undefined)
    const cloudLearning = weeklyLearningFromCloud(saved, weekStart)
    if (!cloudLearning) throw new Error('学习计划已提交，但返回内容无法解析，请下拉刷新后查看')
    learning.value = cloudLearning
    learningVersion.value = cloudLearning.version
    learningEditing.value = false
  } catch (problem) {
    if (isFeatureDisabled(problem)) featureDisabled.value = true
    localError.value = describeLifeError(problem)
  } finally {
    busyLife.value = false
  }
}
async function finishLearning() {
  if (!learning.value || learning.value.completed >= learning.value.target || busyLife.value) return
  if (learning.value.source !== 'cloud') {
    const next = { ...learning.value, completed: learning.value.completed + 1 }
    const problem = writeWeeklyLearning(next)
    localError.value = problem
    if (!problem) learning.value = next
    return
  }
  busyLife.value = true
  try {
    const saved = await lifeApi.completeWeeklyLearning(learning.value.weekStart, learningVersion.value)
    const cloudLearning = weeklyLearningFromCloud(saved, learning.value.weekStart)
    if (!cloudLearning) throw new Error('完成次数已提交，但返回内容无法解析，请下拉刷新后查看')
    learning.value = cloudLearning
    learningVersion.value = cloudLearning.version
  } catch (problem) {
    localError.value = describeLifeError(problem)
  } finally {
    busyLife.value = false
  }
}

function rememberDoneAction(action, status) {
  if (!action?.id) return
  const done = { ...action, status }
  retainedDoneActions.value = [
    ...retainedDoneActions.value.filter(item => item.id !== action.id),
    done,
  ]
  actions.value = actions.value.map(item => (item.id === action.id ? done : item))
}

async function command(action, kind) {
  if (busyId.value) return
  busyId.value = action.id
  error.value = ''
  try {
    const key = `${action.id}:${kind}`
    if (!pendingOperations.has(key)) {
      const card = await coreApi.card(action.card_id)
      if (isTerminalStatus(card.status) && kind === 'reschedule') {
        error.value = terminalActionMessage('ACTION_NOT_ALLOWED_IN_TERMINAL')
        busyId.value = ''
        return
      }
      pendingOperations.set(key, {
        id: createOperationId(),
        cardVersion: card.version,
        actionVersion: action.version,
        dueOn: dueDraft.value[action.id],
      })
    }
    const pending = pendingOperations.get(key)
    lastOperationId.value = pending.id
    if (kind === 'complete') await coreApi.completeAction(action.id, pending.cardVersion, pending.id)
    else if (kind === 'end') await coreApi.endAction(action.id, pending.cardVersion, '用户结束', pending.id)
    else await coreApi.reschedule(action.id, pending.cardVersion, pending.actionVersion, pending.dueOn, pending.id)
    pendingOperations.delete(key)
    lastOperationId.value = ''
    if (kind === 'complete' || kind === 'end') {
      rememberDoneAction(action, kind === 'end' ? 'ended' : 'completed')
      openDueActionId.value = openDueActionId.value === action.id ? '' : openDueActionId.value
    }
    await load()
  } catch (problem) {
    if (problem?.code === 'VERSION_CONFLICT') pendingOperations.delete(`${action.id}:${kind}`)
    if (problem?.code === 'ACTION_NOT_ALLOWED_IN_TERMINAL') error.value = terminalActionMessage(problem.code)
    else if (problem?.code === 'VERSION_CONFLICT') error.value = '动作已变化，请核对最新内容后重试；输入仍保留'
    else if (problem?.code === 'OPERATION_PROCESSING') error.value = problem.message
    else error.value = problem.message
  } finally {
    busyId.value = ''
  }
}

async function refreshLastOperation() {
  if (!lastOperationId.value) return
  try {
    const result = await coreApi.operation(lastOperationId.value)
    if (result.status === 'completed') {
      lastOperationId.value = ''
      await load()
    } else {
      error.value = '原操作仍在确认中，请稍后用原操作 ID 重试'
    }
  } catch (problem) {
    error.value = problem.message
  }
}
</script>

<template>
  <view class="page followups-page">
    <view class="plan-intro"><text class="plan-eyebrow">ONE THING AT A TIME</text><text class="plan-title">今天，按自己的节奏来</text><button class="followups-create-button" @tap="openLocalPlan"><Icon name="Plus" :size="17" />添加事项</button></view>

    <view v-if="!loggedIn" class="followups-login-card">
      <view class="followups-login-top">
        <view class="followups-login-icon"><Icon name="CalendarDays" :size="22" /></view>
        <text class="followups-login-eyebrow">你的待跟进</text>
      </view>
      <text class="followups-login-title">下一步，慢慢来</text>
      <text class="followups-login-desc">登录后查看待跟进的事项，让每一步都有安排。</text>
      <button class="followups-login-button" @tap="uni.navigateTo({url:'/pages/login/index'})">去登录</button>
    </view>

    <view v-if="reminderMessage || planReminderPending?.planId || dailyReminderPending?.planId" class="panel reminder-panel">
      <text v-if="reminderMessage" class="hint-text" role="status">{{ reminderMessage }}</text>
      <button v-if="planReminderPending?.planId" class="outline-button" :disabled="reminderBusy" @tap="retryPlanReminderBinding">继续设置提醒</button>
      <button v-if="dailyReminderPending?.planId" class="outline-button" :disabled="reminderBusy" @tap="retryDailyReminderRegistration">继续设置提醒</button>
    </view>
    <view v-if="landingPlan" class="panel reminder-panel">
      <text class="section-title">通知中的计划</text>
      <text class="hint-text">{{ landingPlan.title }} · {{ landingPlan.date }}{{ landingPlan.time ? ` ${landingPlan.time}` : '' }}</text>
      <button class="outline-button" @tap="openLocalPlan(landingPlan)">查看这项计划</button>
    </view>

      <view v-if="error && error !== '请先登录'" class="form-error">{{ error }}</view>
      <view v-if="localError" class="form-error" role="alert">{{ localError }}</view>
      <view v-if="lastOperationId" class="panel">
        <text class="hint-text">原操作 ID：{{ lastOperationId }}</text>
        <button class="outline-button" style="margin-top:16rpx" @tap="refreshLastOperation">查询原操作状态</button>
      </view>

      <view class="panel week-panel" :class="{ open: weekCalendarOpen }" @tap="onWeekPanelBlankTap">
        <view class="week-heading">
          <button
            class="week-nav"
            hover-class="tap-fast-hover"
            hover-start-time="0"
            hover-stay-time="60"
            aria-label="上一周"
            @tap.stop="moveWeek(-7)"
          >‹</button>
          <view class="week-heading-main">
            <button
              class="week-month-title"
              :class="{ open: weekCalendarOpen }"
              hover-class="tap-fast-hover"
              hover-start-time="0"
              hover-stay-time="60"
              :aria-expanded="weekCalendarOpen"
              aria-label="展开或收起月份日历"
              @tap.stop="toggleWeekCalendar"
            >{{ monthLabel }}</button>
            <button
              class="week-today-link"
              hover-class="tap-fast-hover"
              hover-start-time="0"
              hover-stay-time="60"
              @tap.stop="selectedDay = today; closeWeekCalendar()"
            >回到今天</button>
          </view>
          <button
            class="week-nav"
            hover-class="tap-fast-hover"
            hover-start-time="0"
            hover-stay-time="60"
            aria-label="下一周"
            @tap.stop="moveWeek(7)"
          >›</button>
        </view>
        <view class="week-body">
          <view class="week-strip" :class="{ collapsed: weekCalendarOpen }" :aria-hidden="weekCalendarOpen">
            <button
              v-for="(day, index) in week"
              :key="day"
              class="week-day"
              hover-class="tap-fast-hover"
              hover-start-time="0"
              hover-stay-time="60"
              :class="{ selected: selectedDay === day, today: day === today }"
              :disabled="weekCalendarOpen"
              @tap.stop="selectWeekDay(day)"
            >
              <text class="weekday">{{ weekdayLabels[index] }}</text>
              <text class="daynum">{{ Number(day.slice(-2)) }}</text>
              <view class="dot" :class="{ filled: hasActionOn(day) }"></view>
            </button>
          </view>
          <view v-show="weekCalendarOpen" class="week-month-expand" @tap.stop>
            <DatePickerField
              v-model="selectedDay"
              class="week-date-picker"
              label="选择日期"
              hide-label
              hide-trigger
              compact
              :clearable="false"
              :marked-dates="markedDates"
              :default-open="weekCalendarOpen"
              @open-change="onWeekPickerOpenChange"
              @month-change="loadActionMarks"
            />
          </view>
        </view>
      </view>

      <view class="panel plan-list">
        <view v-if="calendarMarksError" class="form-error" role="alert">{{ calendarMarksError }} <button class="text-button" @tap="loadCalendarCloudPlans">重试</button></view>
        <view v-if="marksError || historyError" class="form-error" role="alert">{{ marksError || historyError }} <button class="text-button" @tap="loadActionMarks(); loadActionHistory()">重试</button></view>
        <text v-if="historyLoading" class="hint-text">正在读取历史求职动作…</text>
        <view class="row-between">
          <text class="section-title-text">{{ listTitle }}</text>
          <text class="pill">{{ historicalActions.length + mergedDayPlans.filter(item => item.done).length }} / {{ selectedActions.length + historicalActions.length + mergedDayPlans.length }}</text>
        </view>
        <view class="plan-category-tabs"><button v-for="item in categories" :key="item" :class="{ active: category === item }" @tap="category = item">{{ item }}</button></view>

        <view v-if="filteredActions.length || filteredLocalPlans.length">
          <view v-for="item in filteredLocalPlans" :key="item.id">
            <view class="check-row" :class="{ 'plan-done': item.done }"><button class="checkbox" :class="{ done: item.done }" :aria-label="item.done ? `恢复${item.title}` : `完成${item.title}`" @tap="finishLocal(item)"><Icon v-if="item.done" name="PlanCheckWhite" :size="14" /></button><view class="action-body"><text class="action-title">{{ item.title }}</text></view><button class="plan-edit-button" :aria-label="`编辑${item.title}`" @tap="openLocalPlan(item)"><Icon name="PlanPencil" :size="13" /></button></view>
          </view>
          <view v-for="action in filteredActions" :key="action.id" class="action-card"
              :class="{ 'picker-open': openDueActionId === action.id }"
            >
              <view class="check-row action-card-row">
                <button class="checkbox" :disabled="busyId === action.id" aria-label="完成动作" @tap="command(action, 'complete')"></button>
                <view class="action-body">
                  <text class="action-title">{{ action.content }}</text>
                  <text class="action-sub">{{ action.card_title || '投递卡' }} · {{ action.due_on < today ? '已逾期' : action.due_on }}</text>
                </view>
                <button class="plan-edit-button" :aria-label="`查看${action.content}`" @tap="openCard(action)"><Icon name="PlanPencil" :size="13" /></button>
                <button class="mini-button" :disabled="busyId === action.id" @tap="command(action, 'complete')">完成</button>
              </view>
              <DatePickerField
                v-model="dueDraft[action.id]"
                class="due-date-picker"
                label="改期至"
                hide-label
                compact
                floating
                :clearable="false"
                @open-change="open => onDuePickerOpenChange(action.id, open)"
              />
              <view class="filter-actions action-card-actions">
                <button class="outline-button" :disabled="busyId === action.id" @tap="command(action, 'reschedule')">保存改期</button>
                <button class="outline-button" :disabled="busyId === action.id" @tap="command(action, 'end')">结束动作</button>
              </view>
          </view>
        </view>
        <view v-if="filteredHistoricalActions.length" class="history-list">
          <text class="section-title-text">历史跟进</text>
          <view v-for="action in filteredHistoricalActions" :key="action.id" class="check-row plan-done action-done-row">
            <view class="action-body">
              <text class="action-title">{{ action.content }}</text>
              <text class="action-sub">{{ action.card_title || '投递卡' }} · {{ historyOperationLabel(action) }}</text>
            </view>
            <button class="plan-edit-button" :aria-label="`查看${action.content}`" @tap="openCard(action)"><Icon name="ChevronRight" :size="13" /></button>
          </view>
        </view>
        <view v-if="!filteredActions.length && !filteredLocalPlans.length && !filteredHistoricalActions.length && !historyLoading && !historyError" class="empty-state">
          <text class="empty-text">这一天，还可以自由安排。</text>
          <button class="text-button" @tap="openLocalPlan">添加事项</button>
        </view>
      </view>

      <view class="panel plan-learning">
        <view class="section-heading">
          <text class="section-title">本周学一点</text>
          <button class="text-button" @tap="startLearning">{{ learning ? '查看' : '添加计划' }} <Icon name="ChevronRight" :size="14" /></button>
        </view>
        <template v-if="learning">
          <text class="learning-title">{{ learning.title }}</text>
          <text v-if="learning.detail" class="learning-detail">{{ learning.detail }}</text>
          <view class="progress-bar"><view class="fill" :style="{ width: learningProgress + '%' }"></view></view>
          <view class="row-between">
            <text class="side-caption">已完成 {{ learning.completed }} / {{ learning.target }} 次</text>
            <button v-if="learning.completed < learning.target" class="text-button" :disabled="busyLife" @tap="finishLearning">完成一次</button>
          </view>
        </template>
        <text v-else class="empty-inline">想学的内容，可以先记在这里。</text>
      </view>

      <view v-if="loggedIn" class="panel">
        <view class="section-heading">
          <text class="section-title">本周进展</text>
          <text class="muted">{{ weekly ? `${weekly.week_start} — ${weekly.week_end}` : `待处理 ${dueCount} 项` }}</text>
        </view>
        <text class="review-copy">
          {{ weekly
            ? `新增 ${weekly.new_cards} 张投递卡，${weekly.updated_cards} 张有进展。`
            : `当前共有 ${dueCount} 项待跟进，其中逾期 ${overdueCount} 项。` }}
        </text>
        <view class="progress-bar"><view class="fill" :style="{ width: progressWidth + '%' }"></view></view>
        <text class="side-caption">本周待处理 {{ dueCount }} 项</text>
      </view>

      <view class="panel">
        <view class="section-heading">
          <text class="section-title">待跟进求职进度动作</text>
          <Icon name="BriefcaseBusiness" :size="22" />
        </view>
        <template v-if="loggedIn">
          <button
            v-for="action in upcomingActions"
            :key="action.id"
            class="followup-item"
            @tap="openCard(action)"
          >
            <view class="item-main">
              <text class="item-title">{{ action.card_title || action.content }}</text>
              <text class="item-sub">{{ action.card_title ? action.content : ('计划 ' + action.due_on) }}</text>
            </view>
            <text class="item-date">{{ action.due_on === today ? '今天' : action.due_on.slice(5) }}</text>
          </button>
          <text v-if="!upcomingActions.length" class="empty-inline">暂时没有之后要做的事。</text>
        </template>
        <view v-else class="empty-state">
          <text class="empty-text">登录后可查看投递跟进。</text>
          <button class="text-button" @tap="uni.navigateTo({url:'/pages/login/index'})">去登录</button>
        </view>
      </view>
      <view class="panel plan-care">
        <view class="section-heading">
          <text class="section-title">照顾自己，不用等到有空</text>
          <button class="text-button" @tap="uni.navigateTo({url:'/pages/life/index?tool=habit'})">习惯记录 <Icon name="ChevronRight" :size="14" /></button>
        </view>
        <view v-if="habits.length" class="habit-grid">
          <button
            v-for="item in habits.slice(0, 4)"
            :key="item.id"
            :class="{ checked: habitCheckedDays(item).includes(today) }"
            @tap="toggleLocalHabit(item)"
          >
            <Icon :name="item.icon || 'ToolHeart'" :size="20" />
            <view><text>{{ item.title }}</text><text class="habit-goal">{{ item.goal }}</text></view>
            <Icon :name="habitCheckedDays(item).includes(today) ? 'PlanCheck' : 'Plus'" :size="15" />
          </button>
        </view>
        <view v-else class="habit-empty-row">
          <text>还没有自己的习惯。</text>
          <button class="text-button" @tap="uni.navigateTo({url:'/pages/life/index?tool=habit'})">去添加 ›</button>
        </view>
      </view>
    <view v-if="planEditing" class="plan-modal-backdrop" @tap="closeLocalPlan">
      <view class="plan-modal plan-edit-modal" role="dialog" aria-modal="true" :aria-label="planDraft.id ? '编辑每日生活计划' : '新增每日生活计划'" @tap.stop>
        <view class="plan-modal-head">
          <text>{{ planDraft.id ? '编辑每日生活计划' : '新增每日生活计划' }}</text>
          <button aria-label="关闭" @tap="closeLocalPlan"><Icon name="X" :size="18" /></button>
        </view>
        <view class="plan-modal-body plan-edit-body">
          <FeatureDisabledBanner v-if="featureDisabled" />
          <LocalSaveSwitch
            :model-value="planSaveLocal"
            @update:model-value="onPlanSaveLocalChange"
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
                  v-for="item in planCategories"
                  :key="item"
                  class="plan-category-option"
                  :class="{ selected: (planDraft.category || '生活') === item }"
                  role="option"
                  :aria-selected="(planDraft.category || '生活') === item"
                  @tap="choosePlanCategory(item)"
                >{{ item }}</button>
              </view>
            </view>
          </view>

          <view class="plan-date-wrap" @tap="planCategoryOpen = false">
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

          <text class="plan-field-label" @tap="planCategoryOpen = false">想完成的事情 <text>*</text></text>
          <textarea v-model="planDraft.title" class="plan-textarea plan-title-textarea" maxlength="80" placeholder="写下一件想完成的事" @tap="planCategoryOpen = false" />

          <view class="plan-important-row compact" @tap="planCategoryOpen = false">
            <text class="plan-field-label">设为当天重要事项（最多三项）</text>
            <view class="plan-important-switch">
              <switch :checked="planDraft.important" color="#577b60" @change="planDraft.important = $event.detail.value" />
            </view>
          </view>
          <view v-if="localError" class="plan-form-error" role="alert">{{ localError }}</view>
        </view>
        <view class="plan-modal-foot">
          <button class="plan-cancel" @tap="closeLocalPlan">取消</button>
          <button class="plan-save" :disabled="busyLife" @tap="saveLocalPlan()">保存</button>
        </view>
      </view>
    </view>
    <TimePickerSheet v-if="planEditing && planTimePicking" :value="planDraft.time" @close="planTimePicking = false" @confirm="planDraft.time = $event; planTimePicking = false" />
    <view v-if="learningEditing" class="plan-modal-backdrop" @tap="closeLearning">
      <view class="plan-modal learning-modal" role="dialog" aria-modal="true" :aria-label="learning ? '编辑本周学习计划' : '添加本周学习计划'" @tap.stop>
        <view class="plan-modal-head">
          <text>{{ learning ? '编辑本周学习' : '添加本周学习' }}</text>
          <button aria-label="关闭" @tap="closeLearning"><Icon name="X" :size="18" /></button>
        </view>
        <view class="plan-modal-body learning-modal-body">
          <FeatureDisabledBanner v-if="featureDisabled" />
          <LocalSaveSwitch
            v-model="learningSaveLocal"
            :disabled="learning?.source === 'local'"
            :show-hint="false"
            compact
          />
          <text class="plan-field-label">本周学习内容 <text>*</text></text>
          <input
            v-model="learningDraft.title"
            class="learning-modal-input"
            maxlength="100"
            placeholder="写下本周想学的内容"
          />
          <text class="plan-field-label">补充说明</text>
          <textarea
            v-model="learningDraft.detail"
            class="learning-modal-textarea"
            maxlength="200"
            placeholder="可选，补充进度或资源"
          />
          <text class="plan-field-label">学习次数 <text>*</text></text>
          <input
            v-model="learningDraft.target"
            class="learning-modal-input learning-modal-target"
            type="number"
            placeholder="1 至 30"
          />
          <text v-if="localError" class="form-error" role="alert">{{ localError }}</text>
        </view>
        <view class="plan-modal-foot">
          <button class="plan-cancel" @tap="closeLearning">取消</button>
          <button class="plan-save" :disabled="busyLife" @tap="saveLearning">保存学习</button>
        </view>
      </view>
    </view>

  </view>
</template>

<style scoped>
.plan-intro { position: relative; min-height: 140rpx; margin: 12rpx 0 20rpx; padding-right: 164rpx; }
.plan-eyebrow { display: block; color: #748a70; font-size: 20rpx; letter-spacing: 2rpx; }
.plan-title { display: block; margin-top: 10rpx; color: #293d31; font-size: 42rpx; font-weight: 700; line-height: 1.4; }
.plan-care { background: #fbfcf8; }
.plan-care-copy { display: block; margin-top: 20rpx; color: #7c8b76; font-size: 24rpx; line-height: 1.7; }
.plan-category-tabs { display: flex; justify-content: flex-start; flex-wrap: wrap; gap: 8rpx; margin: 18rpx 0 10rpx; }
.plan-category-tabs button { flex: 0 0 auto; width: auto; min-width: 0; margin: 0; padding: 10rpx 18rpx; color: #8e9b8b; font-size: 21rpx; }
.plan-category-tabs button.active { border-radius: 10rpx; background: #e9f0e3; color: #66805e; }
.plan-input { box-sizing: border-box; width: 100%; min-height: 72rpx; margin-bottom: 12rpx; padding: 0 16rpx; border: 2rpx solid #e3e9df; border-radius: 12rpx; font-size: 23rpx; }
.learning-title { display: block; margin-top: 20rpx; font-size: 25rpx; color: #344838; }
.learning-detail { display: block; margin-top: 10rpx; color: #829279; font-size: 22rpx; }
.habit-grid { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); gap: 12rpx; margin-top: 20rpx; }
.habit-grid button { display: flex; align-items: center; gap: 10rpx; min-width: 0; margin: 0; padding: 18rpx; border: 2rpx solid #dce6d5; border-radius: 16rpx; background: #f8faf5; color: #71896b; text-align: left; font-size: 22rpx; }
.habit-grid button.checked { background: #edf2e6; }
.habit-grid button view { flex: 1; min-width: 0; }
.habit-grid button text { display: block; overflow-wrap: anywhere; }
.habit-goal { color: #9aa994; font-size: 19rpx; margin-top: 6rpx; }
.habit-empty-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12rpx;
  margin-top: 18rpx;
  color: #8a9a88;
  font-size: 22rpx;
}
.plan-done .action-title { color: #a2aa9d; text-decoration: line-through; }
.plan-done .action-sub { color: #b0b8a8; }
.plan-done .checkbox, .checkbox.done { background: #91a986; color: #fff; border-color: #91a986; }
.action-done-row { margin-bottom: 8rpx; }
.history-list { margin-top: 24rpx; padding-top: 20rpx; border-top: 2rpx solid #edf0e9; }
.plan-learning, .followups-page .plan-learning { padding-top: 22rpx; }
.followups-page .panel > .section-heading:first-child { margin-top: 0; }
.followups-create-button { position: absolute; right: 0; top: 42rpx; display: flex; align-items: center; justify-content: center; gap: 6rpx; box-sizing: border-box; width: 154rpx; min-height: 68rpx; margin: 0; padding: 0 8rpx; border: 0; border-radius: 16rpx; background: #638773; color: #fff; font-size: 22rpx; font-weight: 600; }
.followups-create-button :deep(.icon-image) { filter: brightness(0) invert(1); }
.followups-login-card { position: relative; margin-bottom: 28rpx; padding: 34rpx 36rpx 30rpx; overflow: hidden; border: 2rpx solid #e2e9df; border-radius: 30rpx; background: #fffefa; box-shadow: 0 14rpx 36rpx rgba(49, 75, 55, .07); }
.followups-login-card::before { content: ''; position: absolute; top: -76rpx; right: -55rpx; width: 220rpx; height: 220rpx; border-radius: 50%; background: #f1f5ed; }
.followups-login-top { position: relative; display: flex; align-items: center; gap: 14rpx; }
.followups-login-icon { display: flex; align-items: center; justify-content: center; width: 62rpx; height: 62rpx; border-radius: 18rpx; background: #e9f0e6; color: #5f8065; }
.followups-login-eyebrow { color: #66806b; font-size: 22rpx; font-weight: 600; letter-spacing: 1rpx; }
.followups-login-title { position: relative; display: block; margin-top: 23rpx; color: #293d31; font-size: 33rpx; font-weight: 700; line-height: 1.35; }
.followups-login-desc { position: relative; display: block; margin-top: 12rpx; color: #7d8c80; font-size: 23rpx; line-height: 1.6; }
.followups-login-button { position: relative; display: flex; align-items: center; justify-content: center; box-sizing: border-box; width: 100%; min-height: 78rpx; margin: 29rpx 0 0; padding: 0 26rpx; border: 2rpx solid #9bcba7; border-radius: 19rpx; background: transparent; color: #4f8061; text-align: center; font-size: 26rpx; font-weight: 650; }
.followups-page .week-panel, .followups-page .plan-list { border: 2rpx solid #e2e9df; border-radius: 28rpx; background: #fffefa; }
.followups-page .plan-list { overflow: visible; }
.week-panel { position: relative; overflow: visible; z-index: 2; }
.week-panel.open { z-index: 40; }
.week-body { position: relative; margin-top: 8rpx; }
.week-strip {
  overflow: hidden;
  max-height: 180rpx;
  opacity: 1;
  transform: translateY(0);
  transition: max-height 0.2s ease, opacity 0.14s ease, transform 0.2s ease, margin-top 0.2s ease;
}
.week-strip.collapsed {
  max-height: 0;
  margin-top: 0;
  opacity: 0;
  transform: translateY(-12rpx);
  pointer-events: none;
}
.week-month-expand {
  overflow: hidden;
  width: 100%;
  animation: week-month-expand 0.2s ease;
}
@keyframes week-month-expand {
  from {
    opacity: 0;
    transform: translateY(-16rpx);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}
.week-date-picker { display: block; width: 100%; }
.week-date-picker :deep(.date-field),
.week-date-picker :deep(.date-field.hide-trigger) {
  display: block;
  width: 100%;
}
.week-date-picker :deep(.calendar) {
  margin-top: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
  box-shadow: none;
  padding: 4rpx 0 8rpx;
}
.week-date-picker :deep(.date-mask) {
  z-index: 1;
}
.action-card {
  position: relative;
  z-index: 1;
  box-sizing: border-box;
  width: 100%;
  margin-bottom: 18rpx;
  padding: 28rpx;
  overflow: visible;
  border: 2rpx solid #e8ece6;
  border-radius: 28rpx;
  background: #fff;
}
.action-card.picker-open { z-index: 90; }
.action-card-row {
  margin: 0;
  padding: 0;
  border: 0;
  background: transparent;
}
.due-date-picker {
  display: block;
  width: 100%;
  margin-top: 18rpx;
}
.due-date-picker :deep(.date-trigger) {
  width: 100%;
}
.due-date-picker :deep(.calendar) {
  left: 0;
  right: 0;
  width: 100%;
}
.action-card-actions {
  margin-top: 16rpx;
  margin-bottom: 0;
}
.week-heading { display: flex; align-items: center; justify-content: space-between; gap: 12rpx; color: #344739; font-size: 28rpx; font-weight: 600; }
.week-heading .week-nav { flex: 0 0 56rpx; width: 56rpx; height: 56rpx; margin: 0; padding: 0; color: #71846c; font-size: 40rpx; line-height: 1; }
.week-heading-main { display: flex; flex: 1; align-items: center; justify-content: center; gap: 16rpx; min-width: 0; }
.week-month-title {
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
.week-month-title.open {
  background: #edf3e8;
  color: #4f8061;
}
.week-month-title::after { border: 0; }
.week-heading .week-today-link {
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
.week-heading .week-nav::after,
.week-heading .week-today-link::after { border: 0; }
.followups-create-button::after, .followups-login-button::after { border: 0; }
.plan-edit-button { display: inline-flex; align-items: center; justify-content: center; width: auto; min-width: 48rpx; min-height: 48rpx; margin: 0; padding: 0; border: 0; border-radius: 0; background: transparent; color: #5a5a68; }
.plan-edit-button::after { border: 0; }
.plan-modal-backdrop { position: fixed; inset: 0; z-index: 120; display: flex; align-items: center; justify-content: center; padding: 30rpx; background: #27302055; box-sizing: border-box; }
.plan-modal { display: flex; flex-direction: column; width: 100%; max-width: 720rpx; height: 80vh; max-height: 80vh; overflow: hidden; border-radius: 28rpx; background: #fffefa; }
.plan-edit-modal { height: 80vh; max-height: 80vh; overflow: hidden; }
.plan-modal-head { flex: 0 0 auto; display: flex; align-items: center; justify-content: space-between; padding: 28rpx 34rpx; border-bottom: 2rpx solid #eef0e8; color: #303a32; font-size: 28rpx; font-weight: 700; }
.plan-modal-head button { display: flex; align-items: center; justify-content: center; width: 52rpx; height: 52rpx; margin: 0; padding: 0; border: 0; background: transparent; }
.plan-modal-body { flex: 1 1 auto; height: 0; min-height: 0; padding: 28rpx 34rpx 24rpx; box-sizing: border-box; }
.plan-edit-body {
  position: relative;
  flex: 1 1 auto;
  height: 0;
  min-height: 0;
  overflow-x: hidden;
  overflow-y: auto;
}
.plan-edit-body::-webkit-scrollbar {
  width: 0;
  height: 0;
  display: none;
}
.plan-field-label { display: block; margin: 0 0 12rpx; color: #6f7d69; font-size: 23rpx; }
.plan-field-label text { color: #b18d74; }
.plan-textarea { box-sizing: border-box; width: 100%; height: 140rpx; margin-bottom: 24rpx; padding: 18rpx 22rpx; border: 2rpx solid #e2e8dd; border-radius: 14rpx; background: #fcfcfa; color: #344a39; font-size: 26rpx; line-height: 1.55; }
.plan-title-textarea { margin-bottom: 18rpx; }
.plan-important-row { display: flex; align-items: center; justify-content: space-between; gap: 16rpx; margin: 4rpx 0 8rpx; }
.plan-important-row .plan-field-label { margin: 0; flex: 1; }
.plan-important-switch { flex: 0 0 auto; display: flex; align-items: center; }
.plan-important-row.compact .plan-important-switch {
  transform: scale(0.85);
  transform-origin: right center;
}
.plan-edit-body .plan-important-row { min-height: 60rpx; margin-bottom: 20rpx; }
.plan-form-error { display: block; box-sizing: border-box; width: 100%; margin: 0; padding: 14rpx 18rpx; border-radius: 12rpx; background: #faefed; color: #a85248; font-size: 22rpx; line-height: 1.5; white-space: normal; word-break: break-word; }
.plan-inline-field,
.plan-date-wrap {
  position: relative;
  z-index: 1;
  display: flex;
  align-items: center;
  gap: 12rpx;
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
.plan-date-wrap {
  display: block;
  width: 100%;
}
.plan-date-field {
  display: flex;
  flex-direction: row;
  flex-wrap: wrap;
  align-items: center;
  box-sizing: border-box;
  width: 100%;
  max-width: 100%;
  margin-bottom: 0;
  column-gap: 12rpx;
  row-gap: 0;
}
.plan-date-field :deep(.field-label),
.plan-date-field.date-field .field-label {
  flex: 0 0 auto;
  width: 140rpx;
  color: #4f6657;
  font-size: 23rpx;
  font-weight: 600;
}
.plan-date-field :deep(.date-field.inline) {
  width: 100%;
  column-gap: 12rpx;
}
.plan-date-field :deep(.date-trigger),
.plan-date-field.date-field .date-trigger {
  flex: 1 1 auto;
  width: 0;
  min-width: 0;
  max-width: none;
}
.plan-date-field :deep(.calendar),
.plan-date-field.date-field .calendar {
  left: 0;
  right: 0;
  width: 100%;
}
.plan-category-mask {
  position: fixed;
  inset: 0;
  z-index: 1;
  background: rgba(37, 53, 28, 0.08);
}
.plan-category-panel {
  position: absolute;
  top: calc(100% + 8rpx);
  left: 132rpx;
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
.plan-modal-foot { flex: 0 0 auto; display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 12rpx; padding: 22rpx 34rpx max(22rpx, env(safe-area-inset-bottom)); border-top: 2rpx solid #eef0e8; background: #fffefa; }
.plan-modal-foot .plan-cancel, .plan-modal-foot .plan-save { display: flex; align-items: center; justify-content: center; box-sizing: border-box; flex: 0 0 auto; min-width: 168rpx; min-height: 76rpx; margin: 0; padding: 0 28rpx; border-radius: 14rpx; text-align: center; font-size: 24rpx; font-weight: 650; line-height: 1.2; }
.plan-modal-foot .plan-cancel { border: 0; background: transparent; color: #6e7b69; }
.plan-modal-foot .plan-save { border: 2rpx solid #577d61; background: #577d61; color: #fff; }
.plan-modal-head button::after, .plan-modal-foot button::after, .plan-inline-trigger::after, .plan-category-option::after { border: 0; }

.learning-modal { height: auto; max-height: 80vh; overflow: hidden; }
.learning-modal-body {
  flex: 0 1 auto;
  height: auto;
  min-height: 0;
  max-height: calc(80vh - 220rpx);
  overflow-x: hidden;
  overflow-y: auto;
}
.learning-modal-body::-webkit-scrollbar {
  width: 0;
  height: 0;
  display: none;
}
.learning-modal-input {
  box-sizing: border-box;
  width: 100%;
  min-height: 80rpx;
  margin-bottom: 24rpx;
  padding: 0 22rpx;
  border: 2rpx solid #e2e8dd;
  border-radius: 14rpx;
  background: #fcfcfa;
  color: #344a39;
  font-size: 26rpx;
}
.learning-modal-textarea {
  box-sizing: border-box;
  width: 100%;
  height: 140rpx;
  margin-bottom: 24rpx;
  padding: 18rpx 22rpx;
  border: 2rpx solid #e2e8dd;
  border-radius: 14rpx;
  background: #fcfcfa;
  color: #344a39;
  font-size: 26rpx;
  line-height: 1.55;
}
.learning-modal-target {
  width: 240rpx;
}
</style>
