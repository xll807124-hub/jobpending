<script setup>
import { computed, reactive, ref, watch } from 'vue'
import { onShow } from '@dcloudio/uni-app'
import { makeId } from '../../platform.js'
import { readCareerStories, writeCareerStories } from '../../store.js'
import { hasSession } from '../../lib/request.js'
import { lifeApi, describeLifeError, isUnknownFilterError, lifeCapabilities } from '../../lib/life-api.js'
import { requireCloudOrLocal, settleCloudOperation, mergeById } from '../../lib/life-sync.js'
import { createPagedList, loadMorePaged, createBottomLoadGate, resetPagedList } from '../../lib/paged-list.js'
import {
  buildListFilterKey,
  persistPagedListCache,
  restorePagedListFromCache,
} from '../../lib/list-cloud-cache.js'
import Icon from '../../components/Icon.vue'
import LocalSaveSwitch from '../../components/LocalSaveSwitch.vue'

const categories = ['全部', '项目经历', '岗位经历', '专业技能']
const categoryOptions = categories.slice(1)
const localRecords = ref([])
const cloudPage = reactive(createPagedList({ limit: lifeApi.pageLimit }))
const category = ref('全部')
const query = ref('')
const mode = ref('list')
const draft = ref({})
const error = ref('')
const readError = ref('')
const deleting = ref(false)
const categoryOpen = ref(false)
const saveLocal = ref(false)
const busy = ref(false)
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
  await refreshStoryList()
}

function cloudHasStory(id) {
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
      await refreshStoryList()
      return
    }
    await refreshStoryList()
    if (settled.status === 'completed' || !cloudHasStory(id)) {
      await finishDeleteSuccess(id)
    }
  } catch (problem) {
    error.value = describeLifeError(problem)
  }
}

const records = computed(() => mergeById(cloudPage.items, localRecords.value.map(item => ({ ...item, source: 'local' }))))
const visible = computed(() => {
  const needle = query.value.trim().toLowerCase()
  const categoryFilter = category.value
  const serverFilters = lifeCapabilities.storySearch === true
  const rows = records.value.filter(item => {
    if (!serverFilters && categoryFilter !== '全部' && item.category !== categoryFilter) return false
    if (!serverFilters && needle) {
      return [item.title, item.situation, item.task, item.action, item.result].join(' ').toLowerCase().includes(needle)
    }
    if (serverFilters && categoryFilter !== '全部' && item.source !== 'cloud' && item.category !== categoryFilter) return false
    if (serverFilters && needle && item.source !== 'cloud') {
      return [item.title, item.situation, item.task, item.action, item.result].join(' ').toLowerCase().includes(needle)
    }
    return true
  })
  const byId = new Map(rows.map(item => [item.id, item]))
  for (const pending of Object.values(pendingDeletes.value)) {
    if (!byId.has(pending.id) && pending.snapshot) {
      byId.set(pending.id, { ...pending.snapshot, source: pending.snapshot.source || 'cloud' })
    }
  }
  return [...byId.values()]
})

function mapStory(item) {
  return {
    id: item.id,
    title: item.title || '',
    category: item.category || '项目经历',
    situation: item.situation || '',
    task: item.task || '',
    action: item.action || '',
    result: item.result || '',
    version: item.version,
    source: 'cloud',
  }
}

function storiesFilterKey() {
  return buildListFilterKey({
    q: query.value.trim(),
    category: category.value === '全部' ? '' : category.value,
  })
}

async function loadCloud({ append = false } = {}) {
  if (!hasSession()) {
    cloudPage.items = []
    cloudPage.nextCursor = null
    cloudPage.exhausted = true
    return
  }
  const needle = query.value.trim()
  const categoryValue = category.value === '全部' ? undefined : category.value
  const tryServer = lifeCapabilities.storySearch !== false && Boolean(needle || categoryValue)
  const fetchPage = (cursor, limit, filters = {}) => lifeApi.listCareerStories({ cursor, limit, ...filters })
  try {
    await loadMorePaged(
      cloudPage,
      (cursor, limit) => fetchPage(cursor, limit, tryServer ? { q: needle || undefined, category: categoryValue } : {}),
      { append, mapItem: mapStory },
    )
    if (tryServer) lifeCapabilities.storySearch = true
    persistPagedListCache(cloudPage, 'stories', storiesFilterKey())
    bottomGate.reset()
  } catch (problem) {
    if (tryServer && isUnknownFilterError(problem)) {
      lifeCapabilities.storySearch = false
      resetPagedList(cloudPage)
      try {
        await loadMorePaged(cloudPage, (cursor, limit) => fetchPage(cursor, limit), {
          append: false,
          mapItem: mapStory,
        })
        persistPagedListCache(cloudPage, 'stories', storiesFilterKey())
      } catch (retryProblem) {
        error.value = describeLifeError(retryProblem)
      }
      return
    }
    error.value = describeLifeError(problem)
  }
}

const bottomGate = createBottomLoadGate(() => {
  if (!cloudPage.exhausted && !cloudPage.loading) loadCloud({ append: true })
})

let searchTimer = null
function reloadCloudForFilters() {
  if (lifeCapabilities.storySearch === false) return
  clearTimeout(searchTimer)
  searchTimer = setTimeout(() => {
    if (!hasSession()) return
    resetPagedList(cloudPage)
    loadCloud({ append: false })
  }, 320)
}
watch(query, reloadCloudForFilters)
watch(category, () => {
  if (lifeCapabilities.storySearch === false) return
  if (!hasSession()) return
  resetPagedList(cloudPage)
  loadCloud({ append: false })
})

async function refreshStoryList() {
  while (cloudPage.loading) {
    await new Promise(resolve => setTimeout(resolve, 40))
  }
  resetPagedList(cloudPage)
  await loadCloud({ append: false })
}

onShow(async () => {
  const saved = readCareerStories()
  localRecords.value = saved.records
  readError.value = saved.error
  error.value = saved.error
  if (!restorePagedListFromCache(cloudPage, 'stories', storiesFilterKey())) {
    resetPagedList(cloudPage)
    await loadCloud({ append: false })
  }
  bottomGate.reset()
  for (const pending of Object.values(pendingDeletes.value)) {
    if (pending.operationId) watchPendingDelete(pending.id)
  }
})

function edit(item) {
  if (isDeleting(item)) return
  draft.value = item ? { ...item } : { id: '', title: '', category: '项目经历', situation: '', task: '', action: '', result: '' }
  saveLocal.value = item?.source === 'local'
  error.value = ''
  categoryOpen.value = false
  mode.value = 'edit'
}
function detail(item) {
  if (isDeleting(item)) return
  draft.value = { ...item }
  error.value = ''
  categoryOpen.value = false
  mode.value = 'detail'
}
function back() { mode.value = 'list'; deleting.value = false; categoryOpen.value = false; error.value = readError.value }
function selectCategory(option) {
  draft.value.category = option
  categoryOpen.value = false
}
function persistLocal(next) {
  if (readError.value) { error.value = '原有经历未能读取，暂不能修改，以免覆盖记录。'; return false }
  const problem = writeCareerStories(next)
  error.value = problem
  if (problem) return false
  localRecords.value = next
  return true
}
async function save() {
  if (busy.value) return
  const item = Object.fromEntries(Object.entries(draft.value).map(([key, value]) => [key, typeof value === 'string' ? value.trim() : value]))
  if (!item.title || !item.action || !categoryOptions.includes(item.category)) {
    error.value = '请填写标题和“我做了什么”，并选择分类。'
    return
  }
  const gate = requireCloudOrLocal({ saveLocal: saveLocal.value })
  if (!gate.ok) { error.value = gate.message; return }

  const body = {
    title: item.title,
    category: item.category,
    situation: item.situation || '',
    task: item.task || '',
    action: item.action,
    result: item.result || '',
  }

  if (gate.mode === 'local' || item.source === 'local') {
    if (!item.id) item.id = makeId()
    item.source = 'local'
    const next = draft.value.id
      ? localRecords.value.map(record => record.id === item.id ? { ...record, ...item } : record)
      : [item, ...localRecords.value]
    if (persistLocal(next)) {
      await refreshStoryList()
      draft.value = item
      mode.value = 'detail'
      uni.showToast({ title: '经历已保存', icon: 'success' })
    }
    return
  }

  busy.value = true
  error.value = ''
  try {
    let saved
    if (item.source === 'cloud' && item.id) {
      saved = await lifeApi.updateCareerStory(item.id, item.version, body)
    } else {
      saved = await lifeApi.createCareerStory(body)
    }
    await refreshStoryList()
    draft.value = mapStory(saved)
    mode.value = 'detail'
    uni.showToast({ title: '经历已保存', icon: 'success' })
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
  mode.value = 'list'
  categoryOpen.value = false
  error.value = ''

  if (item.source !== 'cloud') {
    persistLocal(localRecords.value.filter(row => row.id !== item.id))
    return
  }

  markPendingDelete(item)
  busy.value = true
  try {
    // Soft-delete is applied before the 202 response. UI success follows the list,
    // not the slower independent-event confirmation (that was ~12s in the simulator).
    const result = await lifeApi.deleteCareerStory(item.id, item.version)
    const operationId = result?.id || result?.operation_id || ''
    await refreshStoryList()
    if (!cloudHasStory(item.id)) {
      clearPendingDelete(item.id)
      return
    }
    markPendingDelete(item, operationId)
    if (operationId) watchPendingDelete(item.id)
  } catch (problem) {
    clearPendingDelete(item.id)
    await refreshStoryList()
    error.value = describeLifeError(problem)
  } finally {
    busy.value = false
  }
}
function copy(item) {
  const text = [item.title, `分类：${item.category}`, `S 背景：${item.situation || '未填写'}`, `T 任务：${item.task || '未填写'}`, `A 行动：${item.action}`, `R 结果：${item.result || '未填写'}`].join('\n')
  uni.setClipboardData({ data: text, fail() { error.value = '复制失败，请稍后再试。' } })
}
</script>

<template>
  <view class="page stories-page">
    <view class="stories-intro">
      <view class="stories-intro-copy">
        <text class="stories-subtitle">整理那些做得不错的事。</text>
      </view>
      <button class="stories-create" @tap="edit(null)"><Icon name="Plus" :size="15" />添加经历</button>
    </view>
    <view v-if="error && mode === 'list'" class="error" role="alert">{{ error }}</view>
    <scroll-view class="filters" scroll-x>
      <button
        v-for="value in categories"
        :key="value"
        class="filter"
        :class="{ active: category === value }"
        @tap="category = value"
      >{{ value }}</button>
    </scroll-view>
    <view class="search">
      <Icon name="Search" :size="18" />
      <input v-model="query" aria-label="搜索职业经历" placeholder="搜索记录" confirm-type="search" />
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
          :aria-label="`查看${item.title}的完整经历`"
          @tap="detail(item)"
        >
          <view class="record-top">
            <text class="badge">{{ item.category }}</text>
            <view class="record-top-right">
              <text v-if="isDeleting(item)" class="deleting-hint">删除中</text>
              <text class="source-tag">{{ item.source === 'cloud' ? '云端' : '仅本机' }}</text>
            </view>
          </view>
          <text class="record-title">{{ item.title }}</text>
          <view class="record-actions">
            <text>查看完整经历</text>
            <button class="record-copy" aria-label="复制经历" :disabled="isDeleting(item)" @tap.stop="copy(item)"><Icon name="StoryCopy" :size="15" />复制经历</button>
          </view>
        </view>
        <view v-if="cloudPage.loading" class="load-hint">加载中…</view>
        <view v-else-if="!cloudPage.exhausted && hasSession()" class="load-hint">加载更多</view>
        <view v-if="!visible.length" class="empty">
          <Icon name="Layers3" :size="36" />
          <text class="empty-title">{{ query || category !== '全部' ? '没有找到匹配的记录' : '第一条记录，从这里开始' }}</text>
          <text class="empty-copy">不着急，想记下的时候再来。</text>
          <button class="outline" @tap="edit(null)">＋ 新增记录</button>
        </view>
      </view>
    </scroll-view>
    <view v-if="mode !== 'list'" class="modal-backdrop"><view class="modal" :class="{ 'detail-modal': mode === 'detail', 'edit-modal': mode === 'edit', 'delete-modal': mode === 'delete' }" role="dialog" aria-modal="true"><view class="modal-header"><view class="modal-heading"><text>{{ mode === 'edit' ? draft.id ? '编辑经历' : '添加经历' : mode === 'detail' ? '完整经历' : '删除经历' }}</text></view><button aria-label="关闭弹窗" @tap="back"><Icon name="X" :size="20" /></button></view>
      <scroll-view v-if="mode === 'edit'" scroll-y class="modal-body"><view class="modal-form-content"><view v-if="error" class="error" role="alert">{{ error }}</view><LocalSaveSwitch v-model="saveLocal" :disabled="draft.source === 'local'" :show-hint="false" /><view class="form-field form-field-inline"><text class="inline-label">标题 <text class="required">*</text></text><input v-model="draft.title" maxlength="100" aria-label="标题" placeholder="例如：让新用户更快完成第一次记录" /></view><view class="form-field form-field-inline"><text class="inline-label">分类</text><view class="category-select"><button class="field-select" @tap="categoryOpen = !categoryOpen"><text>{{ draft.category || '请选择分类' }}</text><text class="category-caret">{{ categoryOpen ? '▴' : '▾' }}</text></button><view v-if="categoryOpen" class="category-options"><button v-for="option in categoryOptions" :key="option" :class="['category-option', { active: draft.category === option }]" @tap="selectCategory(option)">{{ option }}</button></view></view></view><view class="form-field"><text>当时的背景</text><textarea v-model="draft.situation" maxlength="1000" placeholder="当时遇到了什么情况？" /></view><view class="form-field"><text>我的任务</text><textarea v-model="draft.task" maxlength="1000" placeholder="你负责什么？" /></view><view class="form-field"><text>我做了什么 *</text><textarea v-model="draft.action" maxlength="2000" placeholder="写下具体行动" /></view><view class="form-field"><text>最后的成果</text><textarea v-model="draft.result" maxlength="1000" placeholder="有哪些结果或收获？" /></view><button v-if="draft.id" class="danger-link" @tap="remove">删除这条记录</button></view></scroll-view>
      <scroll-view v-else-if="mode === 'detail'" scroll-y class="modal-body"><view class="modal-form-content"><view v-for="field in [['经历标题', draft.title], ['分类', draft.category], ['当时的背景', draft.situation], ['我的任务', draft.task], ['我做了什么', draft.action], ['最后的成果', draft.result], ['保存位置', draft.source === 'cloud' ? '云端' : '仅本机']]" :key="field[0]" class="detail-field"><text class="detail-label">{{ field[0] }}</text><text class="detail-value">{{ field[1] || '暂未填写' }}</text></view></view></scroll-view>
      <view v-else class="modal-body delete-body">
        <text>删除后无法恢复。确定不再需要这条记录了吗？</text>
      </view>
      <view class="modal-footer" :class="{ 'edit-footer': mode === 'edit', 'detail-footer': mode === 'detail' }"><template v-if="mode === 'edit'"><button class="outline" @tap="back">取消</button><button class="create" :disabled="busy" @tap="save">保存记录</button></template><template v-else-if="mode === 'detail'"><button class="detail-icon-action" aria-label="删除经历" @tap="remove"><Icon name="InterviewTrash" :size="14" /></button><view class="detail-footer-spacer" /><button class="detail-icon-action" aria-label="复制经历" @tap="copy(draft)"><Icon name="StoryCopy" :size="14" /></button><button class="detail-icon-action" aria-label="编辑经历" @tap="edit(draft)"><Icon name="StoryEdit" :size="28" /></button></template><template v-else><button class="outline" @tap="mode = deleting ? 'detail' : 'list'">再想想</button><button class="delete-button" :disabled="busy" @tap="confirmRemove">确认删除</button></template></view>
    </view></view>
  </view>
</template>

<style scoped>
.stories-page {
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  min-height: 100vh;
  padding: 20rpx 36rpx 40rpx;
  background: #f8f7f3;
  color: #25332e;
}
.stories-intro {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16rpx;
  margin-bottom: 24rpx;
}
.stories-intro-copy { min-width: 0; flex: 1 1 auto; }
.stories-subtitle {
  display: block;
  color: #758671;
  font-size: 24rpx;
  line-height: 1.5;
}
.stories-create,
.create,
.outline,
.delete-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6rpx;
  box-sizing: border-box;
  min-height: 72rpx;
  margin: 0;
  padding: 12rpx 18rpx;
  border-radius: 16rpx;
  font-size: 22rpx;
  white-space: nowrap;
}
.stories-create {
  flex: 0 0 auto;
  min-height: 68rpx;
  padding: 0 20rpx;
  border: 2rpx solid #9bcba7;
  background: transparent;
  color: #4f8061;
  font-size: 23rpx;
  font-weight: 600;
}
.create {
  border: 2rpx solid #577b60;
  background: #577b60;
  color: #fff;
}
.outline {
  border: 2rpx solid #dedfd4;
  background: #ffffff45;
  color: #68755f;
}
.delete-button {
  border: 0;
  background: #a95447;
  color: #fff;
}
.filters {
  flex: 0 0 auto;
  width: 100%;
  white-space: nowrap;
  margin-bottom: 18rpx;
}
.filter {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
  width: auto;
  min-height: 64rpx;
  margin: 0 8rpx 0 0;
  padding: 0 18rpx;
  border: 0;
  border-radius: 12rpx;
  background: transparent;
  color: #969b8d;
  font-size: 22rpx;
}
.filter.active {
  background: #eaf0e3;
  color: #698258;
  font-weight: 600;
}
.search {
  display: flex;
  align-items: center;
  gap: 14rpx;
  flex: 0 0 auto;
  box-sizing: border-box;
  height: 76rpx;
  margin-bottom: 8rpx;
  padding: 0 20rpx;
  border: 2rpx solid #e4e7dc;
  border-radius: 16rpx;
  background: #fff;
  color: #9aaa99;
}
.search input {
  flex: 1;
  min-width: 0;
  font-size: 24rpx;
}
.list-scroll {
  flex: 1 1 auto;
  height: 0;
  min-height: 360rpx;
  margin-top: 8rpx;
}
.list-content {
  padding-bottom: 24rpx;
}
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
  justify-content: space-between;
  align-items: center;
}
.badge {
  padding: 6rpx 12rpx;
  border-radius: 8rpx;
  background: #f6f3e9;
  color: #ba9b60;
  font-size: 20rpx;
}
.record-top-right {
  display: flex;
  align-items: center;
  gap: 12rpx;
}
.source-tag {
  color: #8a9a88;
  font-size: 20rpx;
}
.deleting-hint {
  color: #a85248;
  font-size: 20rpx;
  font-weight: 600;
}
.record-title {
  display: block;
  width: 100%;
  margin: 28rpx 0 0;
  padding: 0;
  border: 0;
  background: transparent;
  color: #25332e;
  text-align: left;
  font-size: 32rpx;
  font-weight: 700;
  line-height: 1.45;
  white-space: normal;
  overflow-wrap: anywhere;
}
.record-actions {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12rpx;
  margin-top: 28rpx;
  padding-top: 22rpx;
  border-top: 2rpx solid #eff1e9;
}
.record-actions text,
.record-actions button {
  display: inline-flex;
  align-items: center;
  gap: 6rpx;
  width: auto;
  min-height: 52rpx;
  margin: 0;
  padding: 0;
  border: 0;
  background: transparent;
  color: #627b51;
  font-size: 23rpx;
}
.record-copy {
  color: #8a9488;
}
.record-copy :deep(.icon-image) {
  filter: grayscale(1) opacity(0.75);
}
.empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 14rpx;
  margin-top: 48rpx;
  padding: 48rpx 20rpx;
  color: #89988a;
  text-align: center;
}
.empty-title {
  color: #80926e;
  font-size: 28rpx;
  font-weight: 700;
}
.empty-copy {
  font-size: 23rpx;
  line-height: 1.5;
}
.empty .outline {
  margin-top: 12rpx;
}
.error {
  margin-bottom: 16rpx;
  color: #a85248;
  font-size: 23rpx;
}
.load-hint {
  margin: 22rpx 0 8rpx;
  color: #9aa894;
  font-size: 21rpx;
  text-align: center;
}
.modal-backdrop {
  position: fixed;
  top: 0;
  right: 0;
  bottom: 0;
  left: 0;
  z-index: 80;
  display: flex;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
  padding: 30rpx 24rpx;
  background: rgba(39, 48, 32, 0.42);
}
.modal {
  display: flex;
  flex-direction: column;
  width: 100%;
  max-width: 1000rpx;
  height: 100%;
  max-height: none;
  overflow: hidden;
  border: 2rpx solid #e5e9dc;
  border-radius: 30rpx;
  background: #fffefa;
  box-shadow: 0 20rpx 80rpx rgba(37, 53, 28, 0.13);
}
.modal-header,
.modal-footer {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  background: #fffefa;
}
.modal-header {
  padding: 30rpx 36rpx;
  border-bottom: 2rpx solid #edf0e4;
  font-size: 32rpx;
  font-weight: 700;
}
.modal-heading {
  display: flex;
  align-items: center;
  gap: 12rpx;
}
.modal-header button {
  width: 54rpx;
  height: 54rpx;
  margin: 0;
  padding: 0;
  border: 0;
  background: transparent;
}
.modal-body {
  box-sizing: border-box;
  flex: 1 1 auto;
  height: 0;
  min-height: 0;
  padding: 0;
}
.modal-form-content {
  padding: 38rpx 36rpx 48rpx;
}
.modal-footer {
  position: relative;
  z-index: 2;
  justify-content: flex-end;
  gap: 12rpx;
  padding: 20rpx 30rpx max(20rpx, env(safe-area-inset-bottom));
  border-top: 2rpx solid #edf0e4;
}
.modal-footer button {
  min-height: 80rpx;
}
.form-field {
  box-sizing: border-box;
  width: 100%;
  margin-bottom: 32rpx;
  font-size: 26rpx;
}
.form-field > text {
  display: block;
  margin-bottom: 14rpx;
  color: #65705c;
}
.form-field input,
.form-field textarea,
.field-select {
  box-sizing: border-box;
  width: 100%;
  min-height: 82rpx;
  padding: 18rpx 22rpx;
  border: 2rpx solid #dfe5d7;
  border-radius: 14rpx;
  background: #fdfdfa;
  color: #46513f;
  font-size: 28rpx;
  line-height: 1.6;
}
.form-field textarea {
  height: 170rpx;
}
.form-field-inline {
  display: grid;
  grid-template-columns: 140rpx minmax(0, 1fr);
  align-items: center;
  column-gap: 20rpx;
  row-gap: 0;
}
.form-field-inline > .inline-label {
  display: block;
  width: auto;
  margin: 0;
  color: #4f6657;
  font-size: 23rpx;
  font-weight: 600;
  line-height: 1.3;
}
.form-field-inline .required {
  color: #bb7865;
}
.form-field-inline > input,
.form-field-inline > .category-select {
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
}
.form-field.form-field-inline > input,
.form-field.form-field-inline .field-select {
  width: 100%;
  min-height: 70rpx;
  height: 70rpx;
  padding: 12rpx 18rpx;
  border-radius: 16rpx;
  font-size: 26rpx;
  line-height: 1.35;
}
.category-select {
  position: relative;
  width: 100%;
}
.field-select {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16rpx;
  margin: 0;
  text-align: left;
}
.category-caret {
  flex: 0 0 auto;
  color: #8a9680;
  font-size: 22rpx;
  line-height: 1;
}
.category-options {
  position: absolute;
  left: 0;
  right: 0;
  top: calc(100% + 8rpx);
  z-index: 5;
  overflow: hidden;
  border: 2rpx solid #dfe5d7;
  border-radius: 14rpx;
  background: #fff;
  box-shadow: 0 12rpx 28rpx rgba(37, 53, 28, 0.1);
}
.category-option {
  display: block;
  width: 100%;
  margin: 0;
  padding: 22rpx;
  border: 0;
  border-bottom: 2rpx solid #eef1e8;
  border-radius: 0;
  background: transparent;
  color: #46513f;
  text-align: left;
  font-size: 28rpx;
  line-height: 1.4;
}
.category-option:last-child {
  border-bottom: 0;
}
.category-option.active {
  background: #eef4ea;
  color: #4f8061;
  font-weight: 600;
}
.detail-field {
  display: flex;
  align-items: flex-start;
  gap: 16rpx;
  margin-bottom: 28rpx;
}
.detail-label {
  flex: 0 0 auto;
  max-width: 46%;
  color: #2f3d33;
  font-size: 26rpx;
  font-weight: 700;
  line-height: 1.7;
}
.detail-value {
  flex: 1;
  min-width: 0;
  color: #6d7d5c;
  font-size: 26rpx;
  font-weight: 400;
  line-height: 1.7;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.danger-link {
  width: auto;
  margin: 12rpx 0 0;
  padding: 10rpx 0;
  border: 0;
  background: transparent;
  color: #ab7866;
  font-size: 23rpx;
}
.delete-body {
  padding: 38rpx 36rpx;
  color: #65705c;
  font-size: 26rpx;
  line-height: 1.8;
}
.edit-footer {
  justify-content: space-between;
  gap: 24rpx;
  padding-left: 36rpx;
  padding-right: 36rpx;
}
.edit-footer .outline,
.edit-footer .create {
  flex: 0 1 44%;
  box-sizing: border-box;
  min-height: 88rpx;
  margin: 0;
  border-radius: 16rpx;
  font-size: 26rpx;
  font-weight: 600;
}
.edit-footer .outline {
  border: 2rpx solid #dfe5d7;
  background: #f5f7f1;
  color: #5f755f;
}
.edit-footer .create {
  border: 2rpx solid #577b60;
  background: #577b60;
  color: #fff;
}
.modal.edit-modal {
  height: 80vh;
  max-height: 80vh;
}
.modal.detail-modal {
  height: 70vh;
  max-height: 86vh;
}
.modal.detail-modal .modal-body {
  flex: 1 1 auto;
  height: 0;
  min-height: 0;
}
.modal.delete-modal {
  height: auto;
  max-height: 80vh;
}
.modal.delete-modal .modal-body {
  flex: 0 0 auto;
  height: auto;
}
.detail-footer {
  justify-content: flex-start;
  gap: 18rpx;
}
.detail-footer-spacer {
  flex: 1 1 auto;
  min-width: 0;
}
.detail-footer .detail-icon-action {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 72rpx;
  min-height: 72rpx;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
}
.stories-create::after,
.create::after,
.outline::after,
.delete-button::after,
.filter::after,
.record-title::after,
.record-actions button::after,
.modal button::after {
  border: 0;
}
</style>
