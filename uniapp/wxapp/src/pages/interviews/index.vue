<script setup>
import { computed, reactive, ref, watch } from 'vue'
import { onShow } from '@dcloudio/uni-app'
import { today } from '../../domain.js'
import { makeId, isMiniProgram } from '../../platform.js'
import { readInterviewReviews, writeInterviewReviews, readLifeTools, writeLifeTools } from '../../store.js'
import { hasSession, createOperationId } from '../../lib/request.js'
import { reminderApi, askAndRegisterReminder, reminderErrorText, reminderSessionKey } from '../../lib/reminder-api.js'
import {
  lifeApi,
  describeLifeError,
  isFeatureDisabled,
  isUnknownFilterError,
  lifeCapabilities,
  planFromCloud,
} from '../../lib/life-api.js'
import { requireCloudOrLocal, settleCloudOperation, mergeById } from '../../lib/life-sync.js'
import { createPagedList, loadMorePaged, createBottomLoadGate, resetPagedList } from '../../lib/paged-list.js'
import {
  buildListFilterKey,
  persistPagedListCache,
  restorePagedListFromCache,
} from '../../lib/list-cloud-cache.js'
import Icon from '../../components/Icon.vue'
import LocalSaveSwitch from '../../components/LocalSaveSwitch.vue'
import FeatureDisabledBanner from '../../components/FeatureDisabledBanner.vue'
import DatePickerField from '../../components/DatePickerField.vue'

const localRecords = ref([])
const cloudPage = reactive(createPagedList({ limit: lifeApi.pageLimit }))
const plans = ref([])
const query = ref('')
const error = ref('')
const readError = ref('')
const editing = ref(false)
const detail = ref(null)
const closeFocused = ref(false)
const editorFocused = ref(false)
const draft = ref({})
const saveLocal = ref(false)
const busy = ref(false)
const featureDisabled = ref(false)
const deleting = ref(false)
const deleteLinkedPlan = ref(false)
const deleteTarget = ref(null)
/** @type {import('vue').Ref<Record<string, { id: string, operationId: string, snapshot: Record<string, unknown> }>>} */
const pendingDeletes = ref({})
const reminderState = ref(null)
const pendingPlanReminder = ref(null)
const reminderNotice = ref('')
const pendingLocalPlanLink = ref(null)

function isDeleting(item) {
  return Boolean(item?.id && pendingDeletes.value[item.id])
}

function markPendingDelete(item, operationId = '') {
  if (!item?.id) return
  pendingDeletes.value = {
    ...pendingDeletes.value,
    [item.id]: {
      id: item.id,
      operationId: operationId || '',
      snapshot: { ...item },
    },
  }
}

function clearPendingDelete(id) {
  if (!id || !pendingDeletes.value[id]) return
  const next = { ...pendingDeletes.value }
  delete next[id]
  pendingDeletes.value = next
}

async function refreshListAfterDelete() {
  while (cloudPage.loading) {
    await new Promise(resolve => setTimeout(resolve, 40))
  }
  resetPagedList(cloudPage)
  await loadCloud({ append: false })
  await loadLinkedPlans()
}

async function finishDeleteSuccess(id) {
  clearPendingDelete(id)
  await refreshListAfterDelete()
}

function cloudHasReview(id) {
  return cloudPage.items.some(record => record.id === id)
}

async function pollUntilSettled(operationId, { attempts = 8, delayMs = 300 } = {}) {
  if (!operationId) return null
  for (let i = 0; i < attempts; i += 1) {
    const op = await lifeApi.operation(operationId)
    if (op?.status === 'completed' || op?.status === 'failed') return op
    await new Promise(resolve => setTimeout(resolve, delayMs))
  }
  return { status: 'processing', id: operationId }
}

async function watchPendingDelete(id) {
  const entry = pendingDeletes.value[id]
  if (!entry?.operationId) return
  try {
    const settled = await settleCloudOperation(
      { id: entry.operationId, status: 'processing', httpStatus: 202 },
      { poll: (operationId) => pollUntilSettled(operationId) },
    )
    if (settled.status === 'failed') {
      clearPendingDelete(id)
      error.value = settled.message || '删除失败，请稍后重试'
      await refreshListAfterDelete()
      return
    }
    await refreshListAfterDelete()
    if (settled.status === 'completed' || !cloudHasReview(id)) {
      await finishDeleteSuccess(id)
    }
  } catch (problem) {
    error.value = describeLifeError(problem)
  }
}

const records = computed(() => mergeById(cloudPage.items, localRecords.value.map(item => ({ ...item, source: 'local' }))))
const visible = computed(() => {
  const needle = query.value.trim().toLowerCase()
  const rows = records.value.filter(item => {
    if (!needle) return true
    if (lifeCapabilities.interviewSearch === true && item.source === 'cloud') return true
    return `${item.company} ${item.role} ${item.improve}`.toLowerCase().includes(needle)
  })
  const byId = new Map(rows.map(item => [item.id, item]))
  for (const pending of Object.values(pendingDeletes.value)) {
    if (!byId.has(pending.id) && pending.snapshot) {
      byId.set(pending.id, { ...pending.snapshot, source: pending.snapshot.source || 'cloud' })
    }
  }
  return [...byId.values()].sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')))
})
const plannedInterviewIds = computed(() => new Set([
  ...plans.value.map(plan => plan.interviewId || plan.interview_review_id),
  ...localRecords.value.filter(item => item.linkedPlanId).map(item => item.id),
].filter(Boolean)))

function mapReview(item) {
  return {
    id: item.id,
    date: item.day || item.date || '',
    day: item.day || item.date || '',
    company: item.company || '',
    role: item.role || '',
    questions: item.questions || '',
    answer: item.answer || '',
    improve: item.improve || '',
    version: item.version,
    source: 'cloud',
  }
}

function interviewsFilterKey() {
  return buildListFilterKey({ q: query.value.trim() })
}

async function loadCloud({ append = false } = {}) {
  if (!hasSession()) {
    cloudPage.items = []
    cloudPage.nextCursor = null
    cloudPage.exhausted = true
    return
  }
  const needle = query.value.trim()
  const tryServerSearch = Boolean(needle) && lifeCapabilities.interviewSearch !== false
  const fetchPage = (cursor, limit, q) => lifeApi.listInterviewReviews({ cursor, limit, q })
  try {
    await loadMorePaged(cloudPage, (cursor, limit) => fetchPage(cursor, limit, tryServerSearch ? needle : undefined), {
      append,
      mapItem: mapReview,
    })
    if (tryServerSearch) lifeCapabilities.interviewSearch = true
    persistPagedListCache(cloudPage, 'interviews', interviewsFilterKey())
    bottomGate.reset()
  } catch (problem) {
    if (tryServerSearch && isUnknownFilterError(problem)) {
      lifeCapabilities.interviewSearch = false
      resetPagedList(cloudPage)
      try {
        await loadMorePaged(cloudPage, (cursor, limit) => fetchPage(cursor, limit), {
          append: false,
          mapItem: mapReview,
        })
        persistPagedListCache(cloudPage, 'interviews', interviewsFilterKey())
      } catch (retryProblem) {
        error.value = describeLifeError(retryProblem)
      }
      return
    }
    error.value = describeLifeError(problem)
  }
}

async function loadLinkedPlans() {
  const life = readLifeTools()
  const localLinked = life.plans.filter(plan => plan.interviewId || plan.interview_review_id)
  if (!hasSession()) {
    plans.value = localLinked
    return
  }
  try {
    // Prefer all recent cloud plans so links are not limited to Shanghai "today".
    const page = await lifeApi.listLifePlans({ limit: 50 })
    const cloudLinked = (page?.items || [])
      .filter(item => item.interview_review_id)
      .map(item => ({
        ...planFromCloud(item),
        interviewId: item.interview_review_id,
      }))
    const byInterview = new Map()
    for (const plan of [...cloudLinked, ...localLinked]) {
      const key = plan.interviewId || plan.interview_review_id
      if (key && !byInterview.has(key)) byInterview.set(key, plan)
    }
    plans.value = [...byInterview.values()]
  } catch {
    plans.value = localLinked
  }
}

const bottomGate = createBottomLoadGate(() => {
  if (!cloudPage.exhausted && !cloudPage.loading) loadCloud({ append: true })
})

let searchTimer = null
watch(query, () => {
  if (lifeCapabilities.interviewSearch === false) return
  clearTimeout(searchTimer)
  searchTimer = setTimeout(() => {
    if (!hasSession()) return
    resetPagedList(cloudPage)
    loadCloud({ append: false })
  }, 320)
})

onShow(async () => {
  if (pendingPlanReminder.value?.sessionKey !== reminderSessionKey()) pendingPlanReminder.value = null
  if (pendingLocalPlanLink.value?.sessionKey !== reminderSessionKey()) pendingLocalPlanLink.value = null
  reminderState.value = null
  if (hasSession()) reminderApi.get().then(state => { reminderState.value = state }).catch(() => {})
  const result = readInterviewReviews()
  localRecords.value = result.records
  readError.value = result.error
  error.value = result.error
  const life = readLifeTools()
  if (life.error) error.value = life.error
  await loadLinkedPlans()
  if (!restorePagedListFromCache(cloudPage, 'interviews', interviewsFilterKey())) {
    resetPagedList(cloudPage)
    await loadCloud({ append: false })
  }
  bottomGate.reset()
  for (const pending of Object.values(pendingDeletes.value)) {
    if (pending.operationId) watchPendingDelete(pending.id)
  }
})

function isInPlan(item) { return Boolean(item?.id && plannedInterviewIds.value.has(item.id)) }
function open(item) {
  detail.value = null
  draft.value = item
    ? { ...item, answer: item.answer || item.wentWell || '', improve: item.improve || item.next || '' }
    : { id: '', date: today(), company: '', role: '', questions: '', answer: '', wentWell: '', improve: '', next: '' }
  saveLocal.value = item?.source === 'local'
  featureDisabled.value = false
  error.value = ''
  editing.value = true
  editorFocused.value = true
}
function showDetail(item) {
  if (isDeleting(item)) return
  detail.value = item
  closeFocused.value = true
}
function closeDetail() { detail.value = null; closeFocused.value = false }
function close() { editing.value = false; editorFocused.value = false; error.value = readError.value || '' }
function persistLocal(next) {
  if (readError.value) { error.value = '复盘记录未能读取，暂不能保存，以免覆盖原记录。'; return false }
  const problem = writeInterviewReviews(next)
  error.value = problem
  if (problem) return false
  localRecords.value = next
  return true
}
async function save() {
  if (busy.value) return
  const next = {
    ...draft.value,
    company: draft.value.company?.trim(),
    role: draft.value.role?.trim(),
    questions: draft.value.questions?.trim(),
    answer: draft.value.answer?.trim(),
    improve: draft.value.improve?.trim(),
  }
  if (!next.company || !next.role || !/^\d{4}-\d{2}-\d{2}$/.test(next.date) || !next.questions) {
    error.value = '请填写面试公司、岗位、日期和遇到的问题。'
    return
  }
  const gate = requireCloudOrLocal({ saveLocal: saveLocal.value })
  if (!gate.ok) { error.value = gate.message; return }

  if (gate.mode === 'local' || next.source === 'local') {
    if (!next.id) next.id = makeId()
    next.source = 'local'
    const nextRecords = draft.value.id
      ? localRecords.value.map(item => item.id === next.id ? next : item)
      : [next, ...localRecords.value]
    if (persistLocal(nextRecords)) close()
    return
  }

  busy.value = true
  error.value = ''
  featureDisabled.value = false
  const body = {
    day: next.date,
    company: next.company,
    role: next.role,
    questions: next.questions,
    answer: next.answer || '',
    improve: next.improve || '',
  }
  try {
    let saved
    if (next.source === 'cloud' && next.id) {
      saved = await lifeApi.updateInterviewReview(next.id, next.version, body)
    } else {
      saved = await lifeApi.createInterviewReview(body)
    }
    await loadCloud({ append: false })
    close()
    uni.showToast({ title: '复盘已保存', icon: 'success' })
    draft.value = mapReview(saved)
  } catch (problem) {
    if (isFeatureDisabled(problem)) {
      featureDisabled.value = true
      error.value = describeLifeError(problem)
    } else {
      error.value = describeLifeError(problem)
    }
  } finally {
    busy.value = false
  }
}
function remove(item = draft.value) {
  deleteTarget.value = item
  deleteLinkedPlan.value = false
  deleting.value = true
}
function cancelDelete() {
  deleting.value = false
  deleteTarget.value = null
}
async function confirmRemove() {
  if (busy.value || !deleteTarget.value) return
  const item = { ...deleteTarget.value }
  const deleteLinked = Boolean(deleteLinkedPlan.value)
  // Close dialogs first; pending state moves onto the list card.
  editing.value = false
  closeDetail()
  cancelDelete()
  error.value = ''

  if (item.source !== 'cloud') {
    if (readError.value) { error.value = '复盘记录未能读取，暂不能删除。'; return }
    const nextRecords = localRecords.value.filter(record => record.id !== item.id)
    persistLocal(nextRecords)
    return
  }

  markPendingDelete(item)
  busy.value = true
  try {
    // Soft-delete is applied before the 202 response. UI success follows the list,
    // not the slower independent-event confirmation (that was ~12s in the simulator).
    const result = await lifeApi.deleteInterviewReview(item.id, item.version, {
      delete_linked_life_plan: deleteLinked,
    })
    const operationId = result?.id || result?.operation_id || ''
    await refreshListAfterDelete()
    if (!cloudHasReview(item.id)) {
      clearPendingDelete(item.id)
      return
    }
    markPendingDelete(item, operationId)
    if (operationId) watchPendingDelete(item.id)
  } catch (problem) {
    clearPendingDelete(item.id)
    if (problem?.code === 'VERSION_CONFLICT') {
      await loadCloud({ append: false })
      const refreshed = cloudPage.items.find(record => record.id === item.id)
      if (refreshed?.version) {
        if (detail.value?.id === item.id) detail.value = { ...detail.value, version: refreshed.version }
        if (draft.value?.id === item.id) draft.value = { ...draft.value, version: refreshed.version }
      }
    } else {
      await loadCloud({ append: false })
    }
    error.value = describeLifeError(problem)
  } finally {
    busy.value = false
  }
}
function togglePlan(item) {
  if (isInPlan(item)) removeFromPlan(item)
  else addToPlan(item)
}
async function retryPlanReminderBinding() {
  const pending = pendingPlanReminder.value
  if (!pending?.planId || busy.value) return
  if (!hasSession() || pending.sessionKey !== reminderSessionKey()) { pendingPlanReminder.value = null; return }
  busy.value = true
  try {
    if (!pending.subscriptionId && pending.registration) {
      const registered = await askAndRegisterReminder('daily', pending.registration.templateId, pending.registration)
      pending.subscriptionId = registered.subscriptionId
      pending.registration = null
    }
    await reminderApi.bind(pending.subscriptionId, pending.planId, pending.bindOperationId)
    pendingPlanReminder.value = null
    reminderNotice.value = '学习计划已订阅每日提醒'
  } catch (problem) {
    if (problem.code === 'DAILY_WINDOW_PASSED') pendingPlanReminder.value = null
    reminderNotice.value = reminderErrorText(problem)
  } finally { busy.value = false }
}
function rememberLocalCloudPlan(item, plan) {
  const next = localRecords.value.map(record => record.id === item.id
    ? { ...record, linkedPlanId: plan.id, linkedPlanVersion: plan.version, linkedPlanDay: plan.day || plan.date || today() }
    : record)
  if (!persistLocal(next)) return false
  if (detail.value?.id === item.id) detail.value = next.find(record => record.id === item.id)
  return true
}
async function retryLocalPlanLink() {
  const pending = pendingLocalPlanLink.value
  if (!pending || busy.value) return
  if (pending.sessionKey !== reminderSessionKey()) { pendingLocalPlanLink.value = null; return }
  const item = localRecords.value.find(record => record.id === pending.reviewId)
  if (!item) { pendingLocalPlanLink.value = null; return }
  if (rememberLocalCloudPlan(item, pending.plan)) {
    pendingLocalPlanLink.value = null
    reminderNotice.value = '学习计划已加入云端'
  }
}
async function addToPlan(item) {
  if (busy.value) return
  const title = (item.improve || item.next || '').trim().slice(0, 80)
  if (!title) { error.value = '请先写下次想改进的事，再加入学习计划。'; return }
  if (!hasSession()) {
    uni.showModal({ title: '请先登录', content: '登录后可将学习计划保存到云端，并申请微信提醒。', confirmText: '去登录', success: result => { if (result.confirm) uni.navigateTo({ url: '/pages/login/index' }) } })
    return
  }
  if (pendingLocalPlanLink.value) { await retryLocalPlanLink(); return }
  if (pendingPlanReminder.value?.planId && pendingPlanReminder.value.reviewId !== item.id) {
    error.value = '请先重试绑定上一条学习计划提醒。'
    return
  }
  busy.value = true
  error.value = ''
  reminderNotice.value = ''
  try {
    let pending = pendingPlanReminder.value?.reviewId === item.id ? pendingPlanReminder.value : null
    if (isMiniProgram && !pending) {
      try {
        const result = await askAndRegisterReminder('daily', reminderState.value?.template_id)
        if (result.accepted) pending = { reviewId: item.id, subscriptionId: result.subscriptionId, linkOperationId: createOperationId(), bindOperationId: createOperationId(), sessionKey: reminderSessionKey() }
        else reminderNotice.value = '未订阅提醒，学习计划仍会保存'
      } catch (problem) {
        if (problem.reminderPending) pending = { reviewId: item.id, registration: problem.reminderPending, linkOperationId: createOperationId(), bindOperationId: createOperationId(), sessionKey: reminderSessionKey() }
        reminderNotice.value = reminderErrorText(problem)
      }
      if (pending) pendingPlanReminder.value = pending
    }
    // Linking a cloud review creates a life plan without changing the review's If-Match version.
    const plan = pending?.planId
      ? { id: pending.planId, version: pending.planVersion, day: today() }
      : item.source === 'cloud'
        ? await lifeApi.addInterviewToLifePlan(item.id, item.version, { day: today() }, pending?.linkOperationId)
        : await lifeApi.createLifePlan({ day: today(), title, category: '学习', done: false, time: null }, pending?.linkOperationId)
    if (pending) { pending.planId = plan.id; pending.planVersion = plan.version }
    if (item.source === 'cloud') await loadLinkedPlans()
    else if (!rememberLocalCloudPlan(item, plan)) {
      pendingLocalPlanLink.value = { reviewId: item.id, plan, sessionKey: reminderSessionKey() }
      error.value = '学习计划已存云端，本机关联保存失败，请点重试关联。'
    }
    if (pending) {
      if (pending.subscriptionId && plan.id) {
        try {
          await reminderApi.bind(pending.subscriptionId, plan.id, pending.bindOperationId)
          pendingPlanReminder.value = null
          reminderNotice.value = '学习计划已加入，已订阅每日提醒'
        } catch (problem) {
          if (problem.code === 'DAILY_WINDOW_PASSED') pendingPlanReminder.value = null
          reminderNotice.value = reminderErrorText(problem)
        }
      } else reminderNotice.value = '学习计划已加入，提醒登记待重试'
    }
    if (!pendingLocalPlanLink.value) uni.showToast({ title: reminderNotice.value || '已加入学习计划', icon: reminderNotice.value ? 'none' : 'success' })
  } catch (problem) { error.value = describeLifeError(problem) }
  finally { busy.value = false }
}
async function removeFromPlan(item) {
  if (item.source === 'local' && item.linkedPlanId) {
    if (busy.value) return
    busy.value = true
    error.value = ''
    try {
      await lifeApi.deleteLifePlan(item.linkedPlanId, item.linkedPlanVersion)
      const next = localRecords.value.map(record => record.id === item.id
        ? { ...record, linkedPlanId: '', linkedPlanVersion: '', linkedPlanDay: '' }
        : record)
      if (persistLocal(next)) {
        if (detail.value?.id === item.id) detail.value = next.find(record => record.id === item.id)
        if (pendingPlanReminder.value?.planId === item.linkedPlanId) pendingPlanReminder.value = null
        uni.showToast({ title: '已取消计划', icon: 'success' })
      }
    } catch (problem) { error.value = describeLifeError(problem) }
    finally { busy.value = false }
    return
  }
  if (item.source === 'cloud') {
    if (busy.value) return
    // If-Match must be the interview-review version, not the linked plan version.
    const version = item.version
    if (!version) {
      error.value = '缺少复盘版本，请刷新后再解除关联。'
      return
    }
    if (lifeCapabilities.interviewUnlink === false) {
      plans.value = plans.value.filter(plan => (plan.interviewId || plan.interview_review_id) !== item.id)
      uni.showToast({ title: '已取消本页标记（云端解绑暂不可用）', icon: 'none' })
      return
    }
    busy.value = true
    error.value = ''
    try {
      const cleared = await lifeApi.removeInterviewLifePlan(item.id, version)
      lifeCapabilities.interviewUnlink = true
      if (cleared?.version) item.version = cleared.version
      await loadLinkedPlans()
      if (pendingPlanReminder.value?.reviewId === item.id) pendingPlanReminder.value = null
      uni.showToast({ title: '已解除关联', icon: 'success' })
    } catch (problem) {
      // CLOUD-10: 404 means no association left — clear page mark, do not disable the API.
      if (problem?.status === 404 || problem?.code === 'RESOURCE_NOT_FOUND') {
        await loadLinkedPlans()
        uni.showToast({ title: '已解除关联', icon: 'success' })
      } else {
        error.value = describeLifeError(problem)
      }
    } finally {
      busy.value = false
    }
    return
  }
  const saved = readLifeTools()
  if (saved.error) { error.value = '计划记录未能读取，暂不能取消，以免覆盖原记录。'; return }
  const nextPlans = saved.plans.filter(plan => plan.interviewId !== item.id)
  const problem = writeLifeTools({ plans: nextPlans, habits: saved.habits })
  error.value = problem
  if (!problem) {
    plans.value = nextPlans
    uni.showToast({ title: '已取消计划', icon: 'success' })
  }
}
</script>

<template>
  <view class="page review-page">
    <view class="intro">
      <view class="intro-copy">
        <text class="title">面试复盘本</text>
        <text class="subtitle">把这次经验，留给下一次。</text>
      </view>
      <button class="create" @tap="open(null)">＋ 写一次复盘</button>
    </view>
    <view v-if="error && !editing && !detail && !deleting" class="form-error" role="alert">{{ error }}</view>
    <view v-if="reminderNotice && !editing && !detail && !deleting" class="reminder-notice" role="status">{{ reminderNotice }}</view>
    <view v-if="pendingLocalPlanLink || pendingPlanReminder?.planId" class="retry-actions">
      <button v-if="pendingLocalPlanLink" :disabled="busy" @tap="retryLocalPlanLink">重试关联学习计划</button>
      <button v-if="pendingPlanReminder?.planId" :disabled="busy" @tap="retryPlanReminderBinding">重试保存提醒</button>
    </view>
    <scroll-view
      class="list-scroll"
      scroll-y
      @scrolltolower="bottomGate.onScrollToLower"
      @scroll="bottomGate.onScroll"
    >
      <view class="search"><Icon name="Search" :size="18" /><input v-model="query" aria-label="搜索复盘记录" placeholder="搜索记录" confirm-type="search" /></view>
      <view v-for="item in visible" :key="item.id" class="record" role="button" tabindex="0" :aria-label="`查看${item.company}的面试复盘`" @tap="showDetail(item)">
        <view class="record-top"><text class="date">{{ item.date }}</text><view class="record-top-right"><text v-if="isDeleting(item)" class="deleting-hint">删除中</text><text class="source-tag">{{ item.source === 'cloud' ? '云端' : '仅本机' }}</text><Icon name="MessagesSquare" :size="20" /></view></view>
        <text class="company">{{ item.company }}</text><text class="role">{{ item.role }}</text>
        <text class="hint">下次想改进的事</text><text class="improve">{{ item.improve || item.next || '还没有写下具体改进，点开复盘补充。' }}</text>
        <view class="record-actions"><text>查看复盘</text><button :disabled="isDeleting(item) || busy" @tap.stop="togglePlan(item)">{{ isInPlan(item) ? '取消学习计划' : '＋ 加入学习计划' }}</button></view>
      </view>
      <view v-if="cloudPage.loading" class="load-hint">加载中…</view>
      <view v-else-if="!cloudPage.exhausted && hasSession()" class="load-hint">加载更多</view>
      <view v-if="!visible.length" class="empty">{{ query ? '没有找到匹配的复盘记录。' : '还没有复盘记录。想记下的时候，从第一次开始。' }}</view>
    </scroll-view>
    <view v-if="editing" class="modal-shade" @keydown.esc="close">
      <view class="editor-modal" role="dialog" aria-modal="true" :aria-label="draft.id ? '编辑面试复盘' : '新增面试复盘'" @tap.stop>
        <view class="modal-head"><text class="modal-title">{{ draft.id ? '编辑面试复盘' : '新增面试复盘' }}</text><button class="close-button" :focus="editorFocused" aria-label="关闭复盘表单" @tap="close"><Icon name="X" :size="20" /></button></view>
        <scroll-view scroll-y :show-scrollbar="false" class="editor-body">
          <FeatureDisabledBanner v-if="featureDisabled" />
          <LocalSaveSwitch v-model="saveLocal" :disabled="draft.source === 'local'" :show-hint="false" />
          <view class="meta-fields">
            <view class="meta-field">
              <text class="meta-label">公司 <text class="required">*</text></text>
              <input v-model="draft.company" class="meta-input" maxlength="80" aria-label="公司" placeholder="面试公司" />
            </view>
            <view class="meta-field">
              <text class="meta-label">岗位 <text class="required">*</text></text>
              <input v-model="draft.role" class="meta-input" maxlength="80" aria-label="岗位" placeholder="面试岗位" />
            </view>
            <view class="meta-field">
              <text class="meta-label">面试日期</text>
              <DatePickerField
                v-model="draft.date"
                class="meta-date"
                label="面试日期"
                hide-label
                compact
                placeholder="请选择面试日期"
              />
            </view>
          </view>
          <view class="form-block">
            <text class="label">面试问题 <text class="required">*</text></text>
            <textarea v-model="draft.questions" class="field area" maxlength="1000" aria-label="面试问题" placeholder="对方问了哪些问题？" />
          </view>
          <view class="form-block">
            <text class="label">表现</text>
            <textarea v-model="draft.answer" class="field area" maxlength="1000" aria-label="表现" placeholder="可以简短写几句" />
          </view>
          <view class="form-block">
            <text class="label">下次改进</text>
            <textarea v-model="draft.improve" class="field area" maxlength="1000" aria-label="下次改进" placeholder="保存后，可以主动加入学习计划" />
          </view>
        </scroll-view>
        <text v-if="typeof error === 'string' && error" class="modal-error" role="alert">{{ error }}</text>
        <view class="editor-actions"><button class="secondary" @tap="close">取消</button><button class="edit-action" :disabled="busy" @tap="save">保存记录</button></view>
      </view>
    </view>
    <view v-if="detail" class="modal-shade" @tap.self="closeDetail" @keydown.esc="closeDetail">
      <view class="detail-modal" role="dialog" aria-modal="true" :aria-label="`${detail.company}面试复盘`">
        <view class="modal-head"><text class="modal-title">{{ detail.company }} · {{ detail.role }}</text><button class="close-button" :focus="closeFocused" aria-label="关闭复盘详情" @tap="closeDetail"><Icon name="X" :size="20" /></button></view>
        <scroll-view scroll-y class="modal-body">
          <view class="detail-field"><text class="detail-label">面试公司</text><text class="detail-value">{{ detail.company }}</text></view>
          <view class="detail-field"><text class="detail-label">面试岗位</text><text class="detail-value">{{ detail.role }}</text></view>
          <view class="detail-field"><text class="detail-label">面试日期</text><text class="detail-value">{{ detail.date }}</text></view>
          <view class="detail-field detail-field-stack"><text class="detail-label">面试问题</text><text class="detail-value">{{ detail.questions || '暂未填写' }}</text></view>
          <view class="detail-field detail-field-stack"><text class="detail-label">表现</text><text class="detail-value">{{ detail.answer || detail.wentWell || '暂未填写' }}</text></view>
          <view class="detail-field detail-field-stack"><text class="detail-label">下次改进</text><text class="detail-value">{{ detail.improve || '暂未填写' }}</text></view>
          <view class="detail-field"><text class="detail-label">保存位置</text><text class="detail-value">{{ detail.source === 'cloud' ? '云端' : '仅本机' }}</text></view>
        </scroll-view>
        <text v-if="typeof error === 'string' && error" class="modal-error" role="alert">{{ error }}</text>
        <text v-if="reminderNotice" class="modal-notice" role="status">{{ reminderNotice }}</text>
        <button v-if="pendingPlanReminder?.planId" class="modal-retry" :disabled="busy" @tap="retryPlanReminderBinding">重试保存提醒</button>
        <view class="modal-actions"><button class="delete-action" aria-label="删除复盘记录" @tap="remove(detail)"><Icon name="InterviewTrash" :size="20" /></button><button class="icon-edit-action" aria-label="编辑复盘记录" @tap="open(detail)"><Icon name="InterviewEdit" :size="20" /></button><button class="plan-action" :disabled="busy" @tap="togglePlan(detail)">{{ isInPlan(detail) ? '取消学习计划' : '加入学习计划' }}</button></view>
      </view>
    </view>
    <view v-if="deleting" class="modal-shade" @tap.self="cancelDelete">
      <view class="detail-modal delete-modal" role="dialog" aria-modal="true" aria-label="删除面试复盘" @tap.stop>
        <view class="modal-head"><text class="modal-title">删除这次复盘？</text><button class="close-button" aria-label="关闭" @tap="cancelDelete"><Icon name="X" :size="20" /></button></view>
        <view class="delete-body">
          <text>删除后无法恢复。</text>
          <label v-if="deleteTarget?.source === 'cloud'" class="delete-option">
            <checkbox :checked="deleteLinkedPlan" @tap="deleteLinkedPlan = !deleteLinkedPlan" color="#577b60" />
            <text>同时删除已关联的生活计划</text>
          </label>
        </view>
        <view class="editor-actions"><button class="secondary" @tap="cancelDelete">再想想</button><button class="edit-action danger-fill" :disabled="busy" @tap="confirmRemove">确认删除</button></view>
      </view>
    </view>
  </view>
</template>

<style scoped>
.review-page { min-height: 100vh; background: #f8f7f3; padding-bottom: 70rpx; }
.intro { display: flex; align-items: flex-end; justify-content: space-between; gap: 16rpx; margin-bottom: 28rpx; }
.intro-copy { min-width: 0; flex: 1 1 auto; }
.title, .subtitle, .company, .role, .hint, .improve { display: block; }
.title { color: #25332e; font-size: 40rpx; font-weight: 700; line-height: 1.3; }
.subtitle { margin-top: 10rpx; color: #758671; font-size: 23rpx; line-height: 1.45; }
.create { display: flex; align-items: center; justify-content: center; flex: 0 0 auto; box-sizing: border-box; width: auto; min-height: 68rpx; margin: 0; padding: 0 22rpx; border: 0; border-radius: 15rpx; background: #577d61; color: white; font-size: 22rpx; }
.list-scroll { height: calc(100vh - 190rpx); }
.search { display: flex; align-items: center; gap: 16rpx; height: 76rpx; padding: 0 22rpx; border: 2rpx solid #e6e9e2; border-radius: 17rpx; background: #fff; color: #9aaa99; }
.search input { flex: 1; min-width: 0; font-size: 23rpx; }
.record { margin-top: 32rpx; padding: 38rpx 40rpx; border: 2rpx solid #e9ebe5; border-radius: 24rpx; background: #fff; }
.record { cursor: pointer; }
.record-top { display: flex; justify-content: space-between; color: #afbeaa; }
.record-top-right { display: flex; align-items: center; gap: 12rpx; }
.source-tag { color: #8a9a88; font-size: 20rpx; }
.deleting-hint { color: #a85248; font-size: 20rpx; font-weight: 600; }
.date { padding: 6rpx 12rpx; border-radius: 6rpx; background: #f6f3e9; color: #ba9b60; font-size: 19rpx; }
.company { margin-top: 36rpx; color: #25332e; font-size: 31rpx; font-weight: 700; overflow-wrap: anywhere; }
.role { margin-top: 17rpx; color: #6d876d; font-size: 24rpx; overflow-wrap: anywhere; }
.hint { margin-top: 42rpx; color: #a3ae9d; font-size: 21rpx; }
.improve { margin-top: 20rpx; color: #617a61; font-size: 24rpx; line-height: 1.75; overflow-wrap: anywhere; }
.record-actions { display: flex; justify-content: space-between; gap: 10rpx; margin-top: 38rpx; padding-top: 26rpx; border-top: 2rpx solid #f0f2ec; }
.record-actions button, .record-actions text { width: auto; margin: 0; padding: 0; border: 0; background: transparent; color: #628265; font-size: 23rpx; }
.empty { margin-top: 30rpx; padding: 60rpx 20rpx; border-radius: 24rpx; background: #fff; color: #89988a; text-align: center; font-size: 23rpx; }
.load-hint { margin: 18rpx 0; color: #9aa894; font-size: 21rpx; text-align: center; }
.form-error { margin-bottom: 16rpx; color: #a85248; font-size: 22rpx; }
.reminder-notice { margin-bottom: 16rpx; color: #617a61; font-size: 22rpx; }
.retry-actions { display: flex; gap: 12rpx; margin-bottom: 16rpx; }
.retry-actions button { margin: 0; padding: 0 18rpx; border: 2rpx solid #b9ceb8; border-radius: 12rpx; background: #fff; color: #577d61; font-size: 22rpx; }
.modal-shade { position: fixed; z-index: 100; inset: 0; display: flex; align-items: center; justify-content: center; padding: 32rpx; background: rgba(40, 49, 42, .42); box-sizing: border-box; }
.detail-modal { display: flex; flex-direction: column; width: 100%; max-width: 720rpx; height: auto; max-height: 80vh; border-radius: 28rpx; background: #fffefa; overflow: hidden; }
.editor-modal { position: relative; z-index: 1; display: flex; flex-direction: column; box-sizing: border-box; width: 100%; max-width: 720rpx; height: 84vh; border-radius: 28rpx; background: #fffefa; overflow: hidden; }
.modal-head { display: flex; flex: 0 0 auto; align-items: center; justify-content: space-between; gap: 12rpx; padding: 32rpx 36rpx; border-bottom: 2rpx solid #edf0e9; }
.modal-title { flex: 1; min-width: 0; color: #303931; font-size: 27rpx; font-weight: 700; overflow-wrap: anywhere; }
.close-button { flex: 0 0 auto; width: 52rpx; height: 52rpx; margin: 0; padding: 0; border: 0; background: transparent; }
.detail-modal .modal-body { flex: 0 1 auto; width: 100%; height: auto; min-height: 0; max-height: calc(80vh - 240rpx); padding: 20rpx 36rpx 28rpx; box-sizing: border-box; }
.detail-field { display: flex; align-items: flex-start; gap: 16rpx; margin: 18rpx 0; }
.detail-field-stack { flex-direction: column; gap: 10rpx; }
.detail-label { flex: 0 0 auto; max-width: 46%; color: #2f3d33; font-size: 26rpx; font-weight: 700; line-height: 1.7; }
.detail-field-stack .detail-label { max-width: none; }
.detail-value { flex: 1; min-width: 0; color: #6c816b; font-size: 26rpx; font-weight: 400; line-height: 1.7; white-space: pre-wrap; overflow-wrap: anywhere; }
.detail-field-stack .detail-value { width: 100%; }
.modal-error { display: block; padding: 10rpx 36rpx; color: #a85248; font-size: 21rpx; }
.modal-notice { display: block; padding: 10rpx 36rpx; color: #617a61; font-size: 21rpx; }
.modal-retry { align-self: flex-start; margin: 0 36rpx 12rpx; padding: 0 18rpx; border: 2rpx solid #b9ceb8; border-radius: 12rpx; background: #fff; color: #577d61; font-size: 21rpx; }
.modal-actions { display: flex; flex: 0 0 auto; align-items: center; justify-content: flex-end; gap: 12rpx; padding: 22rpx 28rpx; border-top: 2rpx solid #edf0e9; background: #fffefa; }
.modal-actions button { display: flex; align-items: center; justify-content: center; box-sizing: border-box; flex: 0 0 auto; width: auto; min-height: 76rpx; margin: 0; border-radius: 13rpx; font-size: 21rpx; line-height: 1; white-space: nowrap; }
.modal-actions .delete-action, .modal-actions .icon-edit-action { width: 76rpx; padding: 0; border: 0; background: transparent; }
.modal-actions .delete-action { margin-right: auto; }
.modal-actions .plan-action { padding: 0 22rpx; border: 2rpx solid #b9ceb8; background: transparent; color: #5e7d61; }
.modal-actions .icon-edit-action :deep(.icon-image) { filter: none; }
.edit-action { border: 0; background: #577d61; color: #fff; }
.modal-actions .edit-action :deep(.icon-image) { filter: brightness(0) invert(1); }
.editor-body { flex: 1 1 0; height: 0; min-height: 0; box-sizing: border-box; padding: 18rpx 36rpx 48rpx; }
.editor-body::-webkit-scrollbar { width: 0; height: 0; display: none; }
.meta-fields { display: flex; flex-direction: column; gap: 16rpx; margin-top: 12rpx; }
.meta-field { display: flex; flex-direction: row; align-items: flex-start; gap: 16rpx; width: 100%; box-sizing: border-box; }
.meta-label {
  flex: 0 0 140rpx;
  width: 140rpx;
  height: 64rpx;
  color: #526b57;
  font-size: 23rpx;
  font-weight: 600;
  line-height: 64rpx;
}
.meta-input {
  flex: 1 1 0;
  width: 0;
  min-width: 0;
  box-sizing: border-box;
  height: 64rpx;
  min-height: 64rpx;
  max-height: 64rpx;
  padding: 0 18rpx;
  border: 2rpx solid #e3e8de;
  border-radius: 12rpx;
  background: #fffefa;
  color: #344b39;
  font-size: 25rpx;
  line-height: 60rpx;
}
.meta-date {
  flex: 1 1 0;
  width: 0;
  min-width: 0;
  display: block;
}
.meta-date :deep(.date-field),
.meta-date :deep(.date-field.trigger-only) { margin: 0; width: 100%; max-width: 100%; }
.meta-date :deep(.date-trigger) {
  box-sizing: border-box;
  width: 100%;
  height: 64rpx;
  min-height: 64rpx;
  max-height: 64rpx;
  padding: 0 18rpx;
  border-radius: 12rpx;
}
.meta-date :deep(.date-value) { font-size: 25rpx; line-height: 1.2; }
.meta-date :deep(.calendar) { box-sizing: border-box; width: 100%; margin-top: 10rpx; }
.form-block { margin-top: 8rpx; }
.label { display: block; margin: 22rpx 0 12rpx; color: #526b57; font-size: 23rpx; font-weight: 600; }
.required { color: #bb7865; }
.field { box-sizing: border-box; width: 100%; min-height: 88rpx; padding: 20rpx 22rpx; border: 2rpx solid #e3e8de; border-radius: 14rpx; background: #fffefa; color: #344b39; font-size: 26rpx; line-height: 1.4; }
.area { height: 180rpx; line-height: 1.55; }
.editor-actions { position: relative; z-index: 1; display: flex; flex: 0 0 auto; align-items: center; justify-content: space-between; gap: 16rpx; box-sizing: border-box; min-height: 116rpx; padding: 20rpx 36rpx; border-top: 2rpx solid #edf0e9; background: #fffefa; }
.editor-actions button { display: flex; align-items: center; justify-content: center; box-sizing: border-box; width: auto; min-height: 76rpx; margin: 0; padding: 0 26rpx; border-radius: 14rpx; font-size: 23rpx; line-height: 1; text-align: center; }
.editor-actions .secondary { border: 0; background: transparent; color: #6a7d68; }
.editor-actions .edit-action { min-width: 170rpx; min-height: 54rpx; border: 2rpx solid #577d61; background: transparent; color: #577d61; font-weight: 600; }
.danger-fill { border-color: #a95447 !important; background: #a95447 !important; color: #fff !important; }
.delete-body { padding: 28rpx 36rpx; color: #65705c; font-size: 26rpx; line-height: 1.7; }
.delete-option { display: flex; align-items: center; gap: 12rpx; margin-top: 24rpx; color: #526b57; font-size: 24rpx; }
.create::after, .record-actions button::after, .secondary::after, .editor-actions button::after, .modal-actions button::after, .close-button::after { border: 0; }
</style>
