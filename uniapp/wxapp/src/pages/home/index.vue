<script setup>
import { computed, ref } from 'vue'
import { onShow, onHide } from '@dcloudio/uni-app'
import { coreApi } from '../../lib/core-api.js'
import { createOperationId, hasSession } from '../../lib/request.js'
import { FILTER_HANDOFF_KEY, filtersForHomeMetric } from '../../lib/cards-filter.js'
import { makeId } from '../../platform.js'
import { readTodayMood, writeTodayMood, readMoodJournal, writeMoodJournal, readLifeTools } from '../../store.js'
import { greetingForShanghaiHour, moodChoices, defaultMoodNote } from '../../domain.js'
import { lifeApi, describeLifeError, isFeatureDisabled, moodWriteVersion, planFromCloud } from '../../lib/life-api.js'
import { listLifePlansForDay, mergeById } from '../../lib/life-sync.js'
import Icon from '../../components/Icon.vue'
import FeatureDisabledBanner from '../../components/FeatureDisabledBanner.vue'

function isAutoMoodNote(note) {
  const text = String(note || '').trim()
  if (!text) return true
  return moodChoices.some(value => defaultMoodNote(value) === text)
}

/** 首页未写文案时补默认日记；已有手写内容则保留。 */
function resolveHomeMoodNote(day, moodValue, existingNote = '') {
  const current = String(existingNote || '').trim()
  if (!current || isAutoMoodNote(current)) return defaultMoodNote(moodValue)
  return current
}

function persistLocalMoodJournal(day, moodValue, note) {
  const { records, error: readError } = readMoodJournal()
  if (readError) return readError
  const rest = records.filter(item => item.date !== day)
  if (!moodValue) return writeMoodJournal(rest)
  const previous = records.find(item => item.date === day)
  const next = {
    id: previous?.id && !String(previous.id).startsWith('cloud:') ? previous.id : makeId(),
    date: day,
    mood: moodValue,
    note: note || defaultMoodNote(moodValue),
    credit: previous?.credit || '',
    source: 'local',
  }
  return writeMoodJournal([next, ...rest])
}

function chinaToday() {
  const now = new Date()
  const shifted = new Date(now.getTime() + 8 * 3600 * 1000)
  return shifted.toISOString().slice(0, 10)
}

const dashboard = ref(null)
const weekly = ref(null)
const pending = ref([])
const dayPlans = ref([])
const error = ref('')
const today = ref(chinaToday())
const shanghaiHour = () => (new Date().getUTCHours() + 8) % 24
const greeting = ref(greetingForShanghaiHour(shanghaiHour()))
const greetingIconPath = computed(() => ({
  sun: '/static/icons/sun-home.png',
  sunset: '/static/icons/sunset-home.png',
  moon: '/static/icons/moon-home.png',
})[greeting.value.icon])
let clockTimer = null
const busyId = ref('')
const pendingOperations = new Map()
const dayParts = computed(() => {
  const date = new Date(`${today.value}T12:00:00+08:00`)
  return {
    date: `${Number(today.value.slice(5, 7))}月${Number(today.value.slice(8))}日`,
    weekday: `星期${'日一二三四五六'[date.getUTCDay()]}`,
  }
})
/** 未完成的投递动作：今天到期或已逾期。 */
const unfinishedActions = computed(() => (
  pending.value.filter(action => action.status === 'pending' && action.due_on <= today.value)
))
/** 当天未完成的生活事项（云端 + 本机）。 */
const unfinishedDayPlans = computed(() => (
  dayPlans.value.filter(item => item?.date === today.value && !item.done)
))
/** 今日计划卡片：动作 + 当天所有未完成事项。 */
const todayPlanCount = computed(() => unfinishedActions.value.length + unfinishedDayPlans.value.length)
const todayActions = computed(() => unfinishedActions.value.slice(0, 4))
const pendingCount = computed(() => todayPlanCount.value)
const moodOptions = [
  { value: 'happy', icon: '/static/icons/mood-happy.png', label: '开心' },
  { value: 'good', icon: '/static/icons/mood-good.png', label: '不错' },
  { value: 'calm', icon: '/static/icons/mood-calm.png', label: '平静' },
  { value: 'low', icon: '/static/icons/mood-low.png', label: '低落' },
  { value: 'tired', icon: '/static/icons/mood-tired.png', label: '疲惫' },
]
const mood = ref('')
const moodNote = ref('')
const moodError = ref('')
const moodFeatureDisabled = ref(false)
const moodVersion = ref(null)
const moodBusy = ref(false)

async function loadMood() {
  const day = today.value
  const saved = readTodayMood(day)
  mood.value = saved.value
  moodError.value = saved.error
  const localEntry = (readMoodJournal().records || []).find(item => item.date === day)
  moodNote.value = localEntry?.note || ''
  if (!hasSession()) {
    moodVersion.value = null
    return
  }
  try {
    const cloud = await lifeApi.getMood(day)
    // Placeholder GET (no DB row) returns version 1 without created_at — do not send If-Match.
    moodVersion.value = moodWriteVersion(cloud) ?? null
    if (cloud?.value) mood.value = cloud.value
    if (typeof cloud?.note === 'string') moodNote.value = cloud.note
  } catch {
    /* keep local */
  }
}

async function chooseMood(value) {
  if (moodBusy.value) return
  const day = today.value
  const next = mood.value === value ? '' : value
  const note = next ? resolveHomeMoodNote(day, next, moodNote.value) : ''

  const localError = writeTodayMood(day, next) || persistLocalMoodJournal(day, next, note)
  moodError.value = localError
  if (localError) return
  mood.value = next
  moodNote.value = note
  if (!hasSession()) return
  moodBusy.value = true
  moodFeatureDisabled.value = false
  try {
    if (next) {
      const saved = await lifeApi.setMood(day, { value: next, note }, moodVersion.value || undefined)
      moodVersion.value = moodWriteVersion(saved) ?? saved?.version ?? moodVersion.value
      if (typeof saved?.note === 'string') moodNote.value = saved.note
    } else if (moodVersion.value) {
      const cleared = await lifeApi.clearMood(day, moodVersion.value)
      moodVersion.value = moodWriteVersion(cleared) ?? null
      moodNote.value = ''
    }
  } catch (problem) {
    if (isFeatureDisabled(problem)) moodFeatureDisabled.value = true
    moodError.value = describeLifeError(problem)
  } finally {
    moodBusy.value = false
  }
}

async function loadDayPlans() {
  const day = today.value
  const local = (readLifeTools().plans || [])
    .filter(item => item?.date === day)
    .map(item => ({ ...item, source: item.source || 'local' }))
  if (!hasSession()) {
    dayPlans.value = local
    return
  }
  try {
    const cloud = (await listLifePlansForDay(day)).map(planFromCloud)
    dayPlans.value = mergeById(cloud, local)
  } catch {
    dayPlans.value = local
  }
}

async function load() {
  error.value = ''
  today.value = chinaToday()
  if (!hasSession()) {
    dashboard.value = null
    weekly.value = null
    pending.value = []
    await loadDayPlans()
    error.value = '请先登录'
    return
  }
  try {
    const [summary, review, actions] = await Promise.all([
      coreApi.dashboard(),
      coreApi.weeklyReview(),
      coreApi.actions('all'),
      loadDayPlans(),
    ])
    dashboard.value = summary
    weekly.value = review
    pending.value = Array.isArray(actions) ? actions : (actions?.items || [])
  } catch (problem) {
    error.value = problem.message
    await loadDayPlans()
  }
}

function refreshClock(reloadOnDayChange = true) {
  const nextDay = chinaToday()
  const dayChanged = nextDay !== today.value
  today.value = nextDay
  greeting.value = greetingForShanghaiHour(shanghaiHour())
  if (dayChanged && reloadOnDayChange) {
    loadMood()
    load()
  }
}

function scheduleClockTick() {
  const delay = 60_000 - Date.now() % 60_000 + 50
  clockTimer = setTimeout(() => {
    refreshClock()
    scheduleClockTick()
  }, delay)
}

onShow(() => {
  dashboard.value = null
  weekly.value = null
  pending.value = []
  dayPlans.value = []
  refreshClock(false)
  load()
  loadMood()
  if (clockTimer) clearTimeout(clockTimer)
  scheduleClockTick()
})
onHide(() => {
  if (clockTimer) clearTimeout(clockTimer)
  clockTimer = null
  dashboard.value = null
  weekly.value = null
  pending.value = []
  dayPlans.value = []
})

function goTab(path) {
  if (path === 'cards') uni.navigateTo({ url: '/pages/cards/index' })
  else uni.switchTab({ url: `/pages/${path}/index` })
}

function openCards(metric) {
  const next = filtersForHomeMetric(metric, weekly.value)
  try { uni.setStorageSync(FILTER_HANDOFF_KEY, next) }
  catch { uni.showToast({ title: '筛选条件未保存，请在列表中筛选', icon: 'none' }) }
  goTab('cards')
}

function openFollowups() {
  goTab('followups')
}

function openNotices() {
  uni.navigateTo({ url: '/pages/recovery/index' })
}

function scrollToMood() {
  uni.pageScrollTo({ selector: '#home-mood', duration: 300 })
}

function openAction(action) {
  uni.navigateTo({ url: `/pages/cards/index?id=${action.card_id}` })
}

function createCard() {
  uni.navigateTo({ url: '/pages/cards/index?create=1' })
}

async function completeAction(action) {
  if (busyId.value) return
  busyId.value = action.id
  error.value = ''
  try {
    const operation = pendingOperations.get(action.id) || { id: createOperationId(), cardVersion: (await coreApi.card(action.card_id)).version }
    pendingOperations.set(action.id, operation)
    await coreApi.completeAction(action.id, operation.cardVersion, operation.id)
    pendingOperations.delete(action.id)
    await load()
  } catch (problem) {
    if (problem?.code === 'VERSION_CONFLICT') pendingOperations.delete(action.id)
    error.value = problem?.message || '完成失败，请稍后重试'
  } finally {
    busyId.value = ''
  }
}

function goLogin() {
  uni.navigateTo({ url: '/pages/login/index' })
}

</script>

<template>
  <view class="page home-page">
    <view class="home-intro">
      <view class="home-intro-main">
        <view class="home-greeting-line">
          <text class="home-greeting">{{ greeting.label }}</text>
          <image class="home-sun-icon" :src="greetingIconPath" mode="aspectFit" />
        </view>
        <view class="home-intro-actions">
          <button class="home-notice-button" aria-label="查看站内信" @tap="openNotices"><Icon name="Bell" :size="21" /></button>
          <button class="home-plan-button" @tap="openFollowups"><Icon name="CalendarDays" :size="16" /> 我的计划</button>
        </view>
      </view>
      <text class="home-subtitle">今天想先做哪件事？一件一件来。</text>
    </view>

    <view class="home-hero">
      <view class="home-hero-copy">
        <view class="home-hero-top">
          <text class="home-hero-kicker">● 留一点空档，给自己</text>
          <view class="home-hero-date" aria-label="今天日期">
            <text class="home-hero-date-main">{{ dayParts.date }}</text>
            <text class="home-hero-date-week">{{ dayParts.weekday }}</text>
          </view>
        </view>
        <view class="home-hero-title"><text>暂时停一停，</text><text>也是生活的一部分。</text></view>
        <text class="home-hero-desc">准备下一步，也别忘了过好今天。</text>
        <button class="home-hero-button" @tap="openFollowups">安排一下今天 ›</button>
      </view>
      <image class="home-hero-scene" src="/static/icons/quiet-scene-home.png" mode="aspectFit" aria-hidden="true" />
    </view>

    <view v-if="error === '请先登录'" class="home-login-card">
      <view class="home-login-top">
        <view class="home-login-icon"><Icon name="BriefcaseBusiness" :size="22" /></view>
        <text class="home-login-eyebrow">你的求职记录</text>
      </view>
      <text class="home-login-title">每一步，都有迹可循</text>
      <text class="home-login-desc">登录后查看投递卡与待跟进，接着记录你的下一步。</text>
      <button class="home-login-button" @tap="goLogin">去登录</button>
    </view>
    <view v-else-if="error" class="form-error">{{ error }}</view>

    <view v-if="dashboard || !error" class="home-section-head">
      <text>今天的小小进展</text>
      <text class="home-section-note">每一步，都算数</text>
    </view>

    <view v-if="dashboard" class="home-overview">
      <button class="home-overview-card" @tap="openFollowups">
        <text class="home-card-label">今日计划</text>
        <view class="home-card-number">{{ todayPlanCount }} <text>项</text></view>
        <view class="home-card-icon"><Icon name="HomeListTodo" :size="29.4" /></view>
        <text class="home-card-foot">今天未完成事项</text>
      </button>
      <button class="home-overview-card" @tap="goTab('cards')">
        <text class="home-card-label">求职进度</text>
        <view class="home-card-number">{{ dashboard.active_cards }} <text>张</text></view>
        <view class="home-card-icon"><Icon name="HomeBriefcaseBusiness" :size="29.4" /></view>
        <text class="home-card-foot">本周 {{ dashboard.updated_this_week }} 张有进展</text>
      </button>
      <button class="home-overview-card" @tap="goTab('cards')">
        <text class="home-card-label">本周新增</text>
        <view class="home-card-number">{{ dashboard.new_this_week }} <text>张</text></view>
        <view class="home-card-icon"><Icon name="HomeNewThisWeek" :size="29.4" /></view>
        <text class="home-card-foot">新建的投递卡</text>
      </button>
      <button class="home-overview-card" @tap="openCards('updated_this_week')">
        <text class="home-card-label">本周有进展</text>
        <view class="home-card-number">{{ dashboard.updated_this_week }} <text>张</text></view>
        <view class="home-card-icon"><Icon name="HomeUpdatedThisWeek" :size="29.4" /></view>
        <text class="home-card-foot">查看本周更新</text>
      </button>
    </view>
    <text v-else-if="!error" class="empty-inline">正在加载本人数据…</text>

    <view class="home-section-head">
      <text>随手记一下</text>
      <text class="home-section-note">让进展有迹可循</text>
    </view>
    <view class="home-shortcuts">
      <button @tap="createCard">
        <view class="home-icon-box"><Icon name="Plus" :size="20" /></view>
        <text>记录一次投递</text>
      </button>
      <button @tap="goTab('cards')">
        <view class="home-icon-box warm"><Icon name="Pencil" :size="20" /></view>
        <text>记录岗位进展</text>
      </button>
      <button @tap="openFollowups">
        <view class="home-icon-box"><Icon name="CalendarDays" :size="20" /></view>
        <text>安排待跟进</text>
      </button>
      <button @tap="scrollToMood">
        <view class="home-icon-box peach"><Icon name="Sparkles" :size="20" /></view>
        <text>记录今日心情</text>
      </button>
    </view>

    <view v-if="error !== '请先登录'" class="home-tasks">
      <view class="home-tasks-head"><text>今日计划</text><button @tap="openFollowups">全部待跟进 ›</button></view>
      <text v-if="!dashboard && !error" class="home-task-empty">正在加载待跟进动作…</text>
      <text v-else-if="error === '请先登录'" class="home-task-empty">登录后查看待跟进动作</text>
      <button v-else-if="error" class="home-task-add" @tap="load">加载失败，点此重试</button>
      <view v-else-if="todayActions.length">
        <view v-for="action in todayActions" :key="action.id" class="home-task-row">
          <button class="home-task-check" :disabled="Boolean(busyId)" :aria-label="`完成${action.content}`" @tap="completeAction(action)"></button>
          <button class="home-task-content" @tap="openAction(action)"><text>{{ action.content }}</text><text>{{ action.card_title || '投递卡' }} · {{ action.due_on < today ? '已逾期' : '今天' }}</text></button>
          <text v-if="busyId === action.id" class="home-task-busy">处理中</text>
        </view>
      </view>
      <text v-else class="home-task-empty">今天暂无未完成事项</text>
      <button class="home-task-add" @tap="openFollowups">查看全部 {{ pendingCount }} 项未完成 ›</button>
    </view>

    <view id="home-mood" class="home-mood">
      <view class="home-mood-heading"><text class="home-mood-title">此刻，心情怎么样？</text><image class="home-mood-sun" src="/static/icons/sun-home.png" mode="aspectFit" aria-hidden="true" /></view>
      <text class="home-mood-subtitle">不用每天都开心，真实就好。</text>
      <FeatureDisabledBanner v-if="moodFeatureDisabled" />
      <view class="home-mood-options">
        <button v-for="option in moodOptions" :key="option.value" class="home-mood-option" :class="{ selected: mood === option.value }" :aria-label="`记录今天心情：${option.label}`" :disabled="moodBusy" @tap="chooseMood(option.value)"><view class="home-mood-glyph"><image class="home-mood-icon" :src="option.icon" mode="aspectFit" aria-hidden="true" /></view><text>{{ option.label }}</text></button>
      </view>
      <text v-if="moodError" class="home-mood-error">{{ moodError }}</text>
    </view>

    <view v-if="weekly" class="home-weekly"><text>本周回顾</text><text>新增 {{ weekly.new_cards }} 张投递卡，{{ weekly.updated_cards }} 张有进展。</text><button @tap="openFollowups">查看本周待跟进 ›</button></view>

  </view>
</template>

<style scoped>
.home-page { background: #f8f7f3; }
.home-intro { margin: 4rpx 0 38rpx; }
.home-intro-main, .home-greeting-line, .home-intro-actions { display: flex; align-items: center; }
.home-intro-main { justify-content: space-between; gap: 16rpx; }
.home-greeting-line { min-width: 0; gap: 10rpx; }
.home-intro-actions { flex: 0 0 auto; gap: 8rpx; }
.home-greeting { display: block; color: #293a30; font-size: 40rpx; font-weight: 700; line-height: 1.35; white-space: nowrap; }
.home-sun-icon { width: 46rpx; height: 46rpx; flex: 0 0 46rpx; }
.home-notice-button { display: flex; align-items: center; justify-content: center; width: 62rpx; height: 62rpx; margin: 0; border: 0; background: transparent; }
.home-plan-button { display: inline-flex; align-items: center; justify-content: center; gap: 8rpx; flex: 0 0 auto; min-height: 64rpx; margin: 0; padding: 0 15rpx; border: 2rpx solid #e1e4d9; border-radius: 13rpx; background: #fffefa; color: #62795f; font-size: 20rpx; }
.home-subtitle { display: block; margin-top: 10rpx; color: #7b8779; font-size: 23rpx; }
.home-hero { position: relative; min-height: 430rpx; margin-bottom: 40rpx; padding: 38rpx; overflow: hidden; border: 2rpx solid #e3e9d9; border-radius: 30rpx; background: #eaf0e1; box-sizing: border-box; }
.home-hero-copy { position: relative; z-index: 1; }
.home-hero-top { display: flex; align-items: flex-start; justify-content: space-between; gap: 20rpx; }
.home-hero-kicker { display: block; flex: 1 1 auto; min-width: 0; color: #728367; font-size: 19rpx; line-height: 1.4; }
.home-hero-date {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  flex: 0 0 auto;
  min-width: 0;
  padding-top: 2rpx;
}
.home-hero-date-main {
  color: #4f6550;
  font-size: 28rpx;
  font-weight: 500;
  line-height: 1.2;
  letter-spacing: 2rpx;
  font-family: 'Songti SC', 'STSong', SimSun, serif;
}
.home-hero-date-week {
  margin-top: 6rpx;
  color: #7d9178;
  font-size: 18rpx;
  font-weight: 400;
  line-height: 1.2;
  letter-spacing: 4rpx;
}
.home-hero-title { display: flex; flex-direction: column; margin: 22rpx 0 10rpx; color: #485a3f; font-size: 39rpx; line-height: 1.65; font-family: 'Songti SC', SimSun, serif; font-weight: 500; }
.home-hero-desc { display: block; color: #829078; font-size: 20rpx; }
.home-hero-button { display: inline-flex; align-items: center; min-height: 64rpx; margin: 28rpx 0 0; padding: 0 24rpx; border-radius: 13rpx; background: #69855e; color: #fff; font-size: 21rpx; }
.home-hero-scene { position: absolute; right: -40rpx; bottom: -8rpx; width: 360rpx; height: 205rpx; pointer-events: none; }
.home-login-card { position: relative; margin-bottom: 28rpx; padding: 34rpx 36rpx 30rpx; overflow: hidden; border: 2rpx solid #e2e9df; border-radius: 30rpx; background: #fffefa; box-shadow: 0 14rpx 36rpx rgba(49, 75, 55, .07); }
.home-login-card::before { content: ''; position: absolute; top: -76rpx; right: -55rpx; width: 220rpx; height: 220rpx; border-radius: 50%; background: #f1f5ed; }
.home-login-top { position: relative; display: flex; align-items: center; gap: 14rpx; }
.home-login-icon { display: flex; align-items: center; justify-content: center; width: 62rpx; height: 62rpx; border-radius: 18rpx; background: #e9f0e6; color: #5f8065; }
.home-login-eyebrow { color: #66806b; font-size: 22rpx; font-weight: 600; letter-spacing: 1rpx; }
.home-login-title { position: relative; display: block; margin-top: 23rpx; color: #293d31; font-size: 33rpx; font-weight: 700; line-height: 1.35; }
.home-login-desc { position: relative; display: block; margin-top: 12rpx; color: #7d8c80; font-size: 23rpx; line-height: 1.6; }
.home-login-button { position: relative; display: flex; align-items: center; justify-content: center; width: 100%; min-height: 78rpx; margin: 29rpx 0 0; padding: 0 26rpx; border: 2rpx solid #9bcba7; border-radius: 19rpx; background: transparent; color: #4f8061; text-align: center; font-size: 26rpx; font-weight: 650; box-sizing: border-box; }
.home-section-head { display: flex; align-items: baseline; justify-content: space-between; gap: 12rpx; margin: 38rpx 0 18rpx; }
.home-section-head > text:first-child { color: #293a30; font-size: 29rpx; font-weight: 700; }
.home-section-note { color: #9aa695; font-size: 20rpx; white-space: nowrap; }
.home-overview, .home-shortcuts { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 18rpx; }
.home-overview-card { position: relative; display: flex; flex-direction: column; align-items: flex-start; width: 100%; min-width: 0; min-height: 218rpx; margin: 0; padding: 28rpx 22rpx 20rpx; border: 2rpx solid #e9ede5; border-radius: 24rpx; background: #fff; text-align: left; box-sizing: border-box; }
.home-card-icon { position: absolute; top: 55%; right: 22rpx; width: 58.8rpx; height: 58.8rpx; transform: translateY(-50%); opacity: .62; pointer-events: none; }
.home-icon-box { display: inline-flex; align-items: center; justify-content: center; width: 54rpx; height: 54rpx; flex: 0 0 54rpx; border-radius: 14rpx; background: #edf2e8; }
.home-icon-box.warm { background: #f8eee2; }
.home-icon-box.violet { background: #efedf5; }
.home-icon-box.peach { background: #fbefea; }
.home-card-label { display: block; color: #405b46; font-size: 25rpx; font-weight: 700; line-height: 1.35; }
.home-card-number { position: relative; z-index: 1; margin-top: 10rpx; color: #26382e; font-size: 42rpx; font-weight: 700; line-height: 1.2; }
.home-card-number > text { font-size: 21rpx; font-weight: 400; }
.home-card-foot { display: block; width: calc(100% - 72rpx); margin-top: 6rpx; color: #80917d; font-size: 20rpx; line-height: 1.4; }
.home-shortcuts > button { display: flex; align-items: center; gap: 16rpx; width: 100%; min-height: 88rpx; margin: 0; padding: 14rpx; border: 2rpx solid #e9ede5; border-radius: 22rpx; background: #fff; text-align: left; box-sizing: border-box; color: #344638; font-size: 23rpx; }
.home-tasks { margin-top: 38rpx; padding: 28rpx 30rpx; border: 2rpx solid #e9ede5; border-radius: 26rpx; background: #fff; }
.home-tasks-head { display: flex; align-items: center; justify-content: space-between; gap: 12rpx; margin-bottom: 14rpx; }
.home-tasks-head > text { color: #293a30; font-size: 29rpx; font-weight: 700; }
.home-tasks-head > button { width: auto; margin: 0; padding: 0; border: 0; background: transparent; color: #69856a; font-size: 21rpx; white-space: nowrap; }
.home-task-row { display: flex; align-items: center; gap: 18rpx; min-height: 104rpx; border-bottom: 2rpx solid #edf0e9; }
.home-task-check { width: 38rpx; height: 38rpx; flex: 0 0 38rpx; margin: 0; padding: 0; border: 2rpx solid #cbd9c7; border-radius: 11rpx; background: #fff; }
.home-task-check:disabled { opacity: .5; }
.home-task-content { display: flex; flex: 1; flex-direction: column; align-items: flex-start; min-width: 0; margin: 0; padding: 0; border: 0; background: transparent; text-align: left; }
.home-task-content > text:first-child { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #35483b; font-size: 24rpx; }
.home-task-content > text:last-child { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #8d9b89; font-size: 20rpx; }
.home-task-busy, .home-task-empty { color: #95a091; font-size: 21rpx; }
.home-task-empty { display: block; padding: 30rpx 0; text-align: center; }
.home-task-add { display: block; width: auto; margin: 20rpx 0 0; padding: 0; border: 0; background: transparent; color: #739071; font-size: 21rpx; text-align: left; }
.home-mood { margin-top: 24rpx; padding: 30rpx; border: 2rpx solid #e9ede5; border-radius: 26rpx; background: #fbfaf6; }
.home-mood-heading { display: flex; align-items: center; justify-content: space-between; gap: 16rpx; }
.home-mood-title { display: block; color: #293a30; font-size: 29rpx; font-weight: 700; }
.home-mood-sun { width: 44rpx; height: 44rpx; flex: 0 0 44rpx; }
.home-mood-subtitle { display: block; margin-top: 10rpx; color: #8a9687; font-size: 21rpx; }
.home-mood-options { display: flex; justify-content: space-between; gap: 6rpx; margin-top: 26rpx; }
.home-mood-option { display: flex; flex: 1; flex-direction: column; align-items: center; gap: 10rpx; min-width: 0; margin: 0; padding: 0; border: 0; background: transparent; color: #8b9786; font-size: 20rpx; }
.home-mood-glyph { display: flex; align-items: center; justify-content: center; width: 66rpx; height: 66rpx; border-radius: 50%; }
.home-mood-icon { display: block; width: 62rpx; height: 62rpx; }
.home-mood-option.selected .home-mood-glyph { background: #e5efe2; box-shadow: none; }
.home-mood-option.selected { color: #4b6d50; font-weight: 600; }
.home-mood-error { display: block; margin-top: 24rpx; color: #b7706a; font-size: 21rpx; }
.home-weekly { display: flex; flex-direction: column; gap: 10rpx; margin-top: 24rpx; padding: 24rpx 30rpx; border: 2rpx solid #e9ede5; border-radius: 24rpx; background: #fff; }
.home-weekly > text:first-child { color: #354638; font-size: 25rpx; font-weight: 600; }
.home-weekly > text:nth-child(2) { color: #788978; font-size: 21rpx; }
.home-weekly > button { align-self: flex-start; width: auto; margin: 0; padding: 0; border: 0; background: transparent; color: #668566; font-size: 21rpx; }
.home-notice-button::after, .home-plan-button::after, .home-login-button::after, .home-tasks-head > button::after, .home-task-check::after, .home-task-content::after, .home-task-add::after, .home-mood-option::after, .home-weekly > button::after { border: 0; }
</style>
