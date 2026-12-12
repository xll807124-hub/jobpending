<script setup>
import { computed, reactive, ref } from 'vue'
import { onShow } from '@dcloudio/uni-app'
import { makeId } from '../../platform.js'
import { readSkillGoals, writeSkillGoals } from '../../store.js'
import { hasSession } from '../../lib/request.js'
import { lifeApi, describeLifeError } from '../../lib/life-api.js'
import { requireCloudOrLocal, settleCloudOperation, mergeById } from '../../lib/life-sync.js'
import { createPagedList, loadMorePaged, createBottomLoadGate, resetPagedList } from '../../lib/paged-list.js'
import {
  buildListFilterKey,
  persistPagedListCache,
  restorePagedListFromCache,
} from '../../lib/list-cloud-cache.js'
import Icon from '../../components/Icon.vue'
import LocalSaveSwitch from '../../components/LocalSaveSwitch.vue'
import SaveStateHint from '../../components/SaveStateHint.vue'

const localRecords = ref([])
const cloudPage = reactive(createPagedList({ limit: lifeApi.pageLimit }))
const query = ref('')
const error = ref('')
const readError = ref('')
const mode = ref('')
const draft = ref({})
const saveLocal = ref(false)
const busy = ref(false)
const deleting = ref(false)
const pendingOperationId = ref('')
const saveKind = ref('idle')
/** @type {import('vue').Ref<Record<string, { id: string, operationId: string, snapshot: Record<string, unknown> }>>} */
const pendingDeletes = ref({})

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

async function finishDeleteSuccess(id) {
  clearPendingDelete(id)
  await refreshSkillList()
}

function cloudHasSkill(id) {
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
      await refreshSkillList()
      return
    }
    await refreshSkillList()
    if (settled.status === 'completed' || !cloudHasSkill(id)) {
      await finishDeleteSuccess(id)
    }
  } catch (problem) {
    error.value = describeLifeError(problem)
  }
}

function clearPendingOperation() {
  pendingOperationId.value = ''
  saveKind.value = 'idle'
}

async function checkPendingOperation() {
  if (!pendingOperationId.value || busy.value) return
  busy.value = true
  try {
    const op = await lifeApi.operation(pendingOperationId.value)
    if (op?.status === 'completed') {
      clearPendingOperation()
      error.value = ''
      await refreshSkillList()
      close()
      uni.showToast({ title: '操作已确认', icon: 'success' })
      return
    }
    if (op?.status === 'failed') {
      saveKind.value = 'processing'
      error.value = op.message || '操作失败，请保留原操作 ID 后重试'
      return
    }
    saveKind.value = 'processing'
    error.value = '原操作仍在确认中，请稍后按原操作 ID 重试'
  } catch (problem) {
    error.value = describeLifeError(problem)
  } finally {
    busy.value = false
  }
}

const records = computed(() => mergeById(cloudPage.items, localRecords.value.map(item => ({ ...item, source: 'local' }))))
const visible = computed(() => {
  const needle = query.value.trim().toLowerCase()
  const rows = records.value.filter(item => `${item.title || ''} ${item.weekly || ''} ${item.outcome || ''}`.toLowerCase().includes(needle))
  const byId = new Map(rows.map(item => [item.id, item]))
  for (const pending of Object.values(pendingDeletes.value)) {
    if (!byId.has(pending.id) && pending.snapshot) {
      byId.set(pending.id, { ...pending.snapshot, source: pending.snapshot.source || 'cloud' })
    }
  }
  return [...byId.values()]
})

function mapSkill(item) {
  return {
    id: item.id,
    title: item.title || '',
    weekly: item.weekly || '',
    target: Number(item.target) || 1,
    progress: Number(item.progress) || 0,
    outcome: item.outcome || '',
    version: item.version,
    source: 'cloud',
  }
}

function progressPercent(item) {
  const target = Number(item.target) || 1
  const progress = Number(item.progress) || 0
  return Math.min(100, Math.round((progress / target) * 100))
}

function skillsFilterKey() {
  return buildListFilterKey({ q: '' })
}

async function loadCloud({ append = false } = {}) {
  if (!hasSession()) {
    cloudPage.items = []
    cloudPage.nextCursor = null
    cloudPage.exhausted = true
    return
  }
  try {
    await loadMorePaged(cloudPage, (cursor, limit) => lifeApi.listSkillGoals({ cursor, limit }), {
      append,
      mapItem: mapSkill,
    })
    persistPagedListCache(cloudPage, 'skills', skillsFilterKey())
    bottomGate.reset()
  } catch (problem) {
    error.value = describeLifeError(problem)
  }
}

async function refreshSkillList() {
  while (cloudPage.loading) {
    await new Promise(resolve => setTimeout(resolve, 40))
  }
  resetPagedList(cloudPage)
  await loadCloud({ append: false })
}

const bottomGate = createBottomLoadGate(() => {
  if (!cloudPage.exhausted && !cloudPage.loading) loadCloud({ append: true })
})

onShow(async () => {
  const result = readSkillGoals()
  localRecords.value = result.records
  readError.value = result.error
  error.value = result.error
  if (!restorePagedListFromCache(cloudPage, 'skills', skillsFilterKey())) {
    resetPagedList(cloudPage)
    await loadCloud({ append: false })
  }
  bottomGate.reset()
  for (const pending of Object.values(pendingDeletes.value)) {
    if (pending.operationId) watchPendingDelete(pending.id)
  }
})

function open(item, nextMode = 'edit') {
  if (item && isDeleting(item)) return
  draft.value = item ? { ...item } : { id: '', title: '', weekly: '', target: 4, progress: 0, outcome: '' }
  saveLocal.value = item?.source === 'local'
  error.value = ''
  deleting.value = false
  mode.value = nextMode
}
function close() {
  mode.value = ''
  deleting.value = false
  error.value = readError.value
}
function persistLocal(next) {
  if (readError.value) { error.value = '学习目标未能读取，暂不能修改，以免覆盖原记录。'; return false }
  const problem = writeSkillGoals(next)
  error.value = problem
  if (problem) return false
  localRecords.value = next
  return true
}
async function save() {
  if (busy.value) return
  const target = Number(draft.value.target)
  const progress = Number(draft.value.progress)
  const title = draft.value.title?.trim()
  const weekly = draft.value.weekly?.trim()
  if (!title || !weekly || !Number.isInteger(target) || target < 1) {
    error.value = '请填写学习目标、本周任务，并设置至少 1 次计划次数。'
    return
  }
  const gate = requireCloudOrLocal({ saveLocal: saveLocal.value })
  if (!gate.ok) { error.value = gate.message; return }

  const body = {
    title,
    weekly,
    target,
    outcome: draft.value.outcome?.trim() || '',
  }

  if (gate.mode === 'local' || draft.value.source === 'local') {
    const item = {
      ...draft.value,
      title,
      weekly,
      target,
      progress: Number.isInteger(progress) && progress >= 0 ? progress : 0,
      outcome: body.outcome,
      source: 'local',
    }
    if (!item.id) item.id = makeId()
    const next = draft.value.id
      ? localRecords.value.map(record => record.id === item.id ? item : record)
      : [item, ...localRecords.value]
    if (persistLocal(next)) {
      await refreshSkillList()
      draft.value = item
      mode.value = 'detail'
      uni.showToast({ title: '目标已保存', icon: 'success' })
    }
    return
  }

  busy.value = true
  error.value = ''
  try {
    let saved
    if (draft.value.source === 'cloud' && draft.value.id) {
      saved = await lifeApi.updateSkillGoal(draft.value.id, draft.value.version, body)
    } else {
      saved = await lifeApi.createSkillGoal(body)
    }
    await refreshSkillList()
    draft.value = mapSkill(saved)
    mode.value = 'detail'
    uni.showToast({ title: '目标已保存', icon: 'success' })
  } catch (problem) {
    error.value = describeLifeError(problem)
  } finally {
    busy.value = false
  }
}

async function complete(item) {
  if (busy.value || isDeleting(item) || Number(item.progress) >= Number(item.target)) return
  if (item.source !== 'cloud') {
    const next = localRecords.value.map(record => record.id === item.id
      ? { ...record, progress: Number(record.progress) + 1 }
      : record)
    if (persistLocal(next)) uni.showToast({ title: '已记录一次', icon: 'success' })
    return
  }
  busy.value = true
  error.value = ''
  try {
    await lifeApi.completeSkillGoal(item.id, item.version)
    await refreshSkillList()
    uni.showToast({ title: '已记录一次', icon: 'success' })
  } catch (problem) {
    error.value = describeLifeError(problem)
  } finally {
    busy.value = false
  }
}

function remove() {
  if (isDeleting(draft.value)) return
  deleting.value = true
  mode.value = 'delete'
}

async function confirmRemove() {
  if (busy.value) return
  const item = { ...draft.value }
  // Close dialog first; pending state moves onto the list card.
  deleting.value = false
  mode.value = ''
  error.value = ''

  if (item.source !== 'cloud') {
    persistLocal(localRecords.value.filter(row => row.id !== item.id))
    return
  }

  markPendingDelete(item)
  busy.value = true
  try {
    // Soft-delete is applied before the 202 response. UI success follows the list,
    // not the slower independent-event confirmation.
    const result = await lifeApi.deleteSkillGoal(item.id, item.version)
    const operationId = result?.id || result?.operation_id || ''
    await refreshSkillList()
    if (!cloudHasSkill(item.id)) {
      clearPendingDelete(item.id)
      return
    }
    markPendingDelete(item, operationId)
    if (operationId) watchPendingDelete(item.id)
  } catch (problem) {
    clearPendingDelete(item.id)
    await refreshSkillList()
    error.value = describeLifeError(problem)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <view class="page skills-page">
    <view class="skills-intro">
      <view class="skills-intro-copy">
        <text class="skills-subtitle">想学的东西，慢慢来。</text>
      </view>
      <button class="skills-create" @tap="open(null)"><Icon name="Plus" :size="15" />添加目标</button>
    </view>
    <view v-if="error && !mode" class="form-error" role="alert">{{ error }}</view>
    <view class="search">
      <Icon name="Search" :size="18" />
      <input v-model="query" aria-label="搜索技能提升计划" placeholder="搜索记录" confirm-type="search" />
    </view>
    <scroll-view
      class="list-scroll"
      scroll-y
      @scrolltolower="bottomGate.onScrollToLower"
      @scroll="bottomGate.onScroll"
    >
      <view class="list-content">
        <view
          v-for="item in visible"
          :key="item.id"
          class="record"
          role="button"
          tabindex="0"
          :aria-label="`查看${item.title}`"
          @tap="open(item, 'detail')"
        >
          <view class="record-top">
            <view class="book"><Icon name="BookOpen" :size="18" /></view>
            <view class="record-top-right">
              <text v-if="isDeleting(item)" class="deleting-hint">删除中</text>
              <text class="source-tag">{{ item.source === 'cloud' ? '云端' : '仅本机' }}</text>
              <button class="icon-edit" aria-label="编辑学习目标" :disabled="isDeleting(item)" @tap.stop="open(item)"><Icon name="PlanPencil" :size="16" /></button>
            </view>
          </view>
          <text class="record-title">{{ item.title }}</text>
          <text class="task">{{ item.weekly || '还没有写下本周任务' }}</text>
          <view class="track"><view class="fill" :style="{ width: `${progressPercent(item)}%` }"></view></view>
          <view class="progress-row">
            <text>{{ item.progress }} / {{ item.target }} 次</text>
            <button
              :disabled="busy || isDeleting(item) || Number(item.progress) >= Number(item.target)"
              @tap.stop="complete(item)"
            >{{ Number(item.progress) >= Number(item.target) ? '已完成' : '＋ 完成一次' }}</button>
          </view>
          <text v-if="item.outcome" class="outcome">最近收获：{{ item.outcome }}</text>
        </view>
        <view v-if="cloudPage.loading" class="load-hint">加载中…</view>
        <view v-else-if="!cloudPage.exhausted && hasSession()" class="load-hint">加载更多</view>
        <view v-if="!visible.length" class="empty">
          <Icon name="BookOpen" :size="36" />
          <text class="empty-title">{{ query ? '没有找到匹配的学习目标' : '还没有学习目标' }}</text>
          <text class="empty-copy">想学的东西，可以从这里慢慢记起。</text>
          <button class="outline" @tap="open(null)">＋ 添加目标</button>
        </view>
      </view>
    </scroll-view>

    <view v-if="mode" class="modal-backdrop" @tap.self="close">
      <view
        class="modal"
        :class="{ 'detail-modal': mode === 'detail', 'edit-modal': mode === 'edit', 'delete-modal': mode === 'delete' }"
        role="dialog"
        aria-modal="true"
        :aria-label="mode === 'detail' ? draft.title : mode === 'delete' ? '删除学习目标' : draft.id ? '编辑技能提升计划' : '新增技能提升计划'"
        @tap.stop
      >
        <view class="modal-header">
          <text class="modal-title">{{ mode === 'detail' ? '目标详情' : mode === 'delete' ? '删除目标' : draft.id ? '编辑目标' : '添加目标' }}</text>
          <button class="modal-close" aria-label="关闭弹窗" @tap="close"><Icon name="X" :size="20" /></button>
        </view>
        <SaveStateHint v-if="mode !== 'delete'" :kind="saveKind" :operation-id="pendingOperationId" />
        <button v-if="pendingOperationId && mode !== 'delete'" class="secondary query-op" :disabled="busy" @tap="checkPendingOperation">查询原提交状态</button>
        <scroll-view v-if="mode === 'edit'" scroll-y class="modal-body">
          <view class="modal-form-content">
            <view v-if="error" class="form-error" role="alert">{{ error }}</view>
            <LocalSaveSwitch v-model="saveLocal" :disabled="draft.source === 'local'" :show-hint="false" />
            <view class="inline-field">
              <text class="inline-label">学习目标 <text class="required">*</text></text>
              <input v-model="draft.title" class="inline-input" maxlength="150" aria-label="学习目标" />
            </view>
            <view class="inline-field">
              <text class="inline-label">计划次数 <text class="required">*</text></text>
              <input v-model="draft.target" class="inline-input" type="number" aria-label="计划学习次数" />
            </view>
            <template v-if="saveLocal || draft.source === 'local'">
              <view class="inline-field">
                <text class="inline-label">已完成次数</text>
                <input v-model="draft.progress" class="inline-input" type="number" aria-label="已完成次数" />
              </view>
            </template>
            <text class="label">本周学习任务 <text class="required">*</text></text>
            <textarea v-model="draft.weekly" class="field area" maxlength="5000" aria-label="本周学习任务" placeholder="可以简短写几句" />
            <text class="label">学习成果 / 笔记</text>
            <textarea v-model="draft.outcome" class="field area" maxlength="5000" aria-label="学习成果 / 笔记" placeholder="可以简短写几句" />
          </view>
        </scroll-view>
        <scroll-view v-else-if="mode === 'detail'" scroll-y class="modal-body">
          <view class="modal-form-content">
            <view class="detail-field detail-field-inline"><text class="detail-label">学习目标</text><text class="detail-value">{{ draft.title }}</text></view>
            <view class="detail-field detail-field-inline"><text class="detail-label">计划次数</text><text class="detail-value">{{ draft.target }}</text></view>
            <view class="detail-field detail-field-inline"><text class="detail-label">已完成</text><text class="detail-value">{{ draft.progress }}</text></view>
            <view class="detail-field detail-field-stack"><text class="detail-label">本周学习任务</text><text class="detail-value">{{ draft.weekly }}</text></view>
            <view class="detail-field detail-field-stack"><text class="detail-label">学习成果</text><text class="detail-value">{{ draft.outcome || '暂未填写' }}</text></view>
            <view class="detail-field detail-field-inline"><text class="detail-label">保存位置</text><text class="detail-value">{{ draft.source === 'cloud' ? '云端' : '仅本机' }}</text></view>
          </view>
        </scroll-view>
        <view v-else class="modal-body delete-body">
          <text>删除后无法恢复。确定不再需要这个学习目标了吗？</text>
        </view>
        <view class="modal-footer" :class="{ 'detail-footer': mode === 'detail' }">
          <template v-if="mode === 'detail'">
            <button class="danger-text" :disabled="busy || isDeleting(draft)" @tap="remove">删除</button>
            <button class="create" :disabled="busy || isDeleting(draft)" @tap="mode = 'edit'">编辑</button>
          </template>
          <template v-else-if="mode === 'delete'">
            <button class="secondary" @tap="mode = deleting ? 'detail' : ''">再想想</button>
            <button class="delete-button" :disabled="busy" @tap="confirmRemove">确认删除</button>
          </template>
          <template v-else>
            <button class="secondary" @tap="close">取消</button>
            <button class="create" :disabled="busy" @tap="save">保存记录</button>
          </template>
        </view>
      </view>
    </view>
  </view>
</template>

<style scoped>
.skills-page {
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  min-height: 100vh;
  padding: 20rpx 36rpx 40rpx;
  background: #f8f7f3;
  color: #25332e;
}
.skills-intro {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16rpx;
  margin-bottom: 24rpx;
}
.skills-intro-copy { min-width: 0; flex: 1 1 auto; }
.skills-subtitle {
  display: block;
  color: #758671;
  font-size: 24rpx;
  line-height: 1.5;
}
.skills-create {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8rpx;
  flex: 0 0 auto;
  width: auto;
  min-height: 68rpx;
  margin: 0;
  padding: 0 22rpx;
  border: 0;
  border-radius: 16rpx;
  background: #577d61;
  color: #fff;
  font-size: 22rpx;
  font-weight: 600;
}
.skills-create :deep(.icon-image) { filter: brightness(0) invert(1); }
.search {
  display: flex;
  align-items: center;
  gap: 16rpx;
  height: 76rpx;
  margin-bottom: 8rpx;
  padding: 0 22rpx;
  border: 2rpx solid #e6e9e2;
  border-radius: 17rpx;
  background: #fff;
  color: #9aaa99;
}
.search input { flex: 1; min-width: 0; font-size: 23rpx; }
.list-scroll {
  flex: 1 1 auto;
  height: 0;
  min-height: 360rpx;
  margin-top: 8rpx;
}
.list-content { padding-bottom: 24rpx; }
.record {
  box-sizing: border-box;
  margin-top: 22rpx;
  padding: 34rpx 36rpx 28rpx;
  border: 2rpx solid #e9ebe5;
  border-radius: 24rpx;
  background: #fff;
  box-shadow: 0 8rpx 26rpx rgba(49, 75, 55, 0.04);
  cursor: pointer;
}
.record-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 24rpx;
}
.record-top-right {
  display: flex;
  align-items: center;
  gap: 10rpx;
}
.book {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 56rpx;
  height: 56rpx;
  border-radius: 16rpx;
  background: #edf2e8;
}
.source-tag { color: #8a9a88; font-size: 20rpx; }
.icon-edit {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 52rpx;
  height: 52rpx;
  margin: 0;
  padding: 0;
  border: 0;
  background: transparent;
}
.record-title {
  display: block;
  color: #25332e;
  font-size: 32rpx;
  font-weight: 700;
  line-height: 1.45;
  overflow-wrap: anywhere;
}
.task {
  display: block;
  margin-top: 12rpx;
  color: #6d876d;
  font-size: 24rpx;
  line-height: 1.7;
  overflow-wrap: anywhere;
}
.track {
  height: 10rpx;
  margin: 28rpx 0 16rpx;
  overflow: hidden;
  border-radius: 8rpx;
  background: #edf0e7;
}
.fill {
  height: 100%;
  border-radius: 8rpx;
  background: #9cb791;
}
.progress-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12rpx;
  color: #98aa94;
  font-size: 22rpx;
}
.progress-row button {
  width: auto;
  margin: 0;
  padding: 0;
  border: 0;
  background: transparent;
  color: #628265;
  font-size: 22rpx;
}
.progress-row button[disabled] { color: #a6b3a1; }
.outcome {
  display: block;
  margin-top: 22rpx;
  padding: 18rpx 20rpx;
  border-radius: 14rpx;
  background: #f6f8f1;
  color: #7f8f78;
  font-size: 22rpx;
  line-height: 1.7;
  overflow-wrap: anywhere;
}
.empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12rpx;
  margin-top: 22rpx;
  padding: 64rpx 28rpx;
  border: 2rpx solid #e9ebe5;
  border-radius: 24rpx;
  background: #fff;
  color: #89988a;
  text-align: center;
}
.empty-title {
  margin-top: 8rpx;
  color: #526b57;
  font-size: 28rpx;
  font-weight: 600;
}
.empty-copy { font-size: 22rpx; line-height: 1.6; }
.outline {
  margin-top: 12rpx;
  padding: 0 28rpx;
  min-height: 68rpx;
  border: 2rpx solid #cfe0cb;
  border-radius: 16rpx;
  background: #edf4ea;
  color: #577d61;
  font-size: 22rpx;
}
.load-hint {
  margin: 18rpx 0;
  color: #9aa894;
  font-size: 21rpx;
  text-align: center;
}
.form-error {
  margin-bottom: 16rpx;
  color: #a85248;
  font-size: 22rpx;
}
.modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 100;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 28rpx 24rpx;
  background: rgba(39, 48, 32, 0.42);
}
.modal {
  display: flex;
  flex-direction: column;
  width: 100%;
  max-width: 720rpx;
  overflow: hidden;
  border: 2rpx solid #e5e9dc;
  border-radius: 28rpx;
  background: #fffefa;
  box-shadow: 0 20rpx 80rpx rgba(37, 53, 28, 0.13);
}
.modal.edit-modal {
  height: 80vh;
  max-height: 80vh;
}
.modal.detail-modal {
  height: auto;
  max-height: 80vh;
}
.modal.delete-modal {
  height: auto;
  max-height: 80vh;
}
.modal.delete-modal .modal-body {
  flex: 0 0 auto;
  height: auto;
}
.delete-body {
  padding: 38rpx 36rpx;
  color: #65705c;
  font-size: 26rpx;
  line-height: 1.8;
}
.deleting-hint {
  color: #a85248;
  font-size: 20rpx;
  font-weight: 600;
}
.modal-header {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: space-between;
  gap: 12rpx;
  padding: 30rpx 36rpx;
  border-bottom: 2rpx solid #edf0e4;
}
.modal-title {
  flex: 1;
  min-width: 0;
  color: #303931;
  font-size: 30rpx;
  font-weight: 700;
}
.modal-close {
  width: 52rpx;
  height: 52rpx;
  margin: 0;
  padding: 0;
  border: 0;
  background: transparent;
}
.modal-body {
  flex: 1 1 auto;
  height: 0;
  min-height: 0;
}
.modal.detail-modal .modal-body {
  flex: 0 1 auto;
  height: auto;
  max-height: calc(80vh - 220rpx);
}
.modal-form-content { padding: 28rpx 36rpx 40rpx; }
.label {
  display: block;
  margin: 22rpx 0 12rpx;
  color: #737c69;
  font-size: 23rpx;
}
.required { color: #b7706a; }
.inline-field {
  display: flex;
  align-items: center;
  gap: 20rpx;
  margin-top: 22rpx;
}
.inline-label {
  flex: 0 0 auto;
  width: 160rpx;
  color: #4f6657;
  font-size: 23rpx;
  font-weight: 600;
  line-height: 1.3;
}
.inline-input {
  flex: 1 1 auto;
  width: 0;
  min-width: 0;
  box-sizing: border-box;
  min-height: 74rpx;
  padding: 12rpx 18rpx;
  border: 2rpx solid #dfe4d8;
  border-radius: 13rpx;
  background: #fffefa;
  color: #303c31;
  font-size: 26rpx;
}
.field {
  box-sizing: border-box;
  width: 100%;
  min-height: 87rpx;
  padding: 18rpx 22rpx;
  border: 2rpx solid #dfe4d8;
  border-radius: 13rpx;
  background: #fffefa;
  color: #303c31;
  font-size: 26rpx;
}
.area { height: 180rpx; }
.detail-field { margin: 18rpx 0; }
.detail-field-inline { display: flex; align-items: flex-start; gap: 16rpx; }
.detail-field-stack { display: flex; flex-direction: column; gap: 10rpx; }
.detail-label {
  flex: 0 0 auto;
  color: #2f3d33;
  font-size: 26rpx;
  font-weight: 700;
  line-height: 1.7;
}
.detail-field-inline .detail-label { max-width: 46%; }
.detail-value {
  flex: 1;
  min-width: 0;
  color: #6c816b;
  font-size: 26rpx;
  line-height: 1.7;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.modal-footer {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: flex-end;
  gap: 16rpx;
  padding: 20rpx 36rpx max(20rpx, env(safe-area-inset-bottom));
  border-top: 2rpx solid #edf0e4;
  background: #fffefa;
}
.detail-footer { justify-content: space-between; }
.secondary,
.create,
.danger-text,
.delete-button,
.outline,
.query-op {
  display: flex;
  align-items: center;
  justify-content: center;
  width: auto;
  min-height: 72rpx;
  margin: 0;
  padding: 0 24rpx;
  border-radius: 14rpx;
  font-size: 23rpx;
}
.secondary {
  border: 2rpx solid #dfe4d8;
  background: #fffefa;
  color: #737c69;
}
.create {
  border: 0;
  background: #577d61;
  color: #fff;
  font-weight: 600;
}
.danger-text {
  border: 0;
  background: transparent;
  color: #a85248;
}
.delete-button {
  border: 0;
  background: #a95447;
  color: #fff;
  font-weight: 600;
}
.query-op {
  margin: 0 36rpx 12rpx;
  width: auto;
}
.skills-create::after,
.icon-edit::after,
.progress-row button::after,
.secondary::after,
.create::after,
.danger-text::after,
.delete-button::after,
.outline::after,
.modal-close::after {
  border: 0;
}
</style>
