<script setup>
import { computed, ref } from 'vue'
import { onLoad, onShow, onHide } from '@dcloudio/uni-app'
import { request, m3, createOperationId, hasSession } from '../../lib/request.js'
import {
  FILTER_HANDOFF_KEY,
  CARDS_PAGE_SIZE,
  buildCardsQuery,
  dedupeCardsById,
  describeCardsListError,
  emptyFilters,
  validateCardsDateFilter,
} from '../../lib/cards-filter.js'
import { createBottomLoadGate } from '../../lib/paged-list.js'
import {
  buildListFilterKey,
  readListCloudCache,
  writeListCloudCache,
} from '../../lib/list-cloud-cache.js'
import { formatDisplayDateTime } from '../../lib/datetime-display.js'
import { STATUS_OPTIONS, statusClassIndex, statusLabel } from '../../lib/status-labels.js'
import Icon from '../../components/Icon.vue'
import OptionSelect from '../../components/OptionSelect.vue'
import DateRangePicker from '../../components/DateRangePicker.vue'
import CardCreateDialog from '../../components/CardCreateDialog.vue'
import CardEditDialog from '../../components/CardEditDialog.vue'
import CardDetailDialog from '../../components/CardDetailDialog.vue'

const cards = ref([])
const preview = ref(null)
const operation = ref(null)
const error = ref('')
const busy = ref(false)
const loggedIn = ref(false)
const deleteOperationId = ref('')
const search = ref('')
const status = ref('')
const dateType = ref('')
const from = ref('')
const to = ref('')
const cursor = ref(null)
const filterLabel = ref('')
const loadingMore = ref(false)
const listLoading = ref(false)

function cardsFilterKey() {
  return buildListFilterKey({
    search: search.value.trim(),
    status: status.value,
    dateType: dateType.value,
    from: from.value,
    to: to.value,
  })
}

function persistCardsCache() {
  writeListCloudCache('cards', {
    items: cards.value,
    nextCursor: cursor.value,
    exhausted: !cursor.value,
    filterKey: cardsFilterKey(),
  })
}

function restoreCardsCache() {
  const cache = readListCloudCache('cards')
  if (!cache.filterKey || cache.filterKey !== cardsFilterKey() || !cache.items.length) return false
  cards.value = dedupeCardsById(cache.items)
  cursor.value = cache.nextCursor || null
  return true
}
const dateFilterOpen = ref(false)
const draftDateType = ref('')
const draftFrom = ref('')
const draftTo = ref('')
const dateFilterActive = computed(() => Boolean(dateType.value || from.value || to.value))
const createDialogOpen = ref(false)
const detailCardId = ref('')
const detailSummary = ref(null)
const editCardId = ref('')
const detailDialog = ref(null)
let createOnShow = false
let pendingDetailId = ''
const statusTabs = [['', '全部'], ...STATUS_OPTIONS]
const dateTypes = [['', '不限日期'], ['discovered_on', '发现日期'], ['applied_on', '投递日期'], ['latest_progress_on', '最近进展']]
const overviewStatuses = STATUS_OPTIONS.filter(([code]) => code !== 'contacting')
const loadedCounts = computed(() => Object.fromEntries(STATUS_OPTIONS.map(([code]) => [code, cards.value.filter(card => card.status === code).length])))

function message(problem) { error.value = describeCardsListError(problem) }

function currentFilters() {
  return {
    search: search.value,
    status: status.value,
    dateType: dateType.value,
    from: from.value,
    to: to.value,
    label: filterLabel.value,
  }
}

function applyFilters(next) {
  search.value = next.search || ''
  status.value = next.status || ''
  dateType.value = next.dateType || ''
  from.value = next.from || ''
  to.value = next.to || ''
  filterLabel.value = next.label || ''
}

function consumeHandoff() {
  try {
    const handoff = uni.getStorageSync(FILTER_HANDOFF_KEY)
    if (handoff && typeof handoff === 'object') {
      applyFilters({ ...emptyFilters(), ...handoff })
      uni.removeStorageSync(FILTER_HANDOFF_KEY)
      return true
    }
  } catch { /* ignore */ }
  return false
}

async function load(more = false) {
  error.value = ''
  loggedIn.value = hasSession()
  if (!loggedIn.value) {
    cards.value = []
    cursor.value = null
    error.value = '请先登录'
    return
  }
  if (more) {
    if (!cursor.value || loadingMore.value || listLoading.value) return
    loadingMore.value = true
  } else if (listLoading.value) {
    return
  } else {
    listLoading.value = true
  }
  try {
    const filters = currentFilters()
    const filterProblem = validateCardsDateFilter(filters)
    if (filterProblem) {
      error.value = filterProblem
      if (!more) {
        cards.value = []
        cursor.value = null
      }
      return
    }
    const query = buildCardsQuery(filters, more ? cursor.value : '', CARDS_PAGE_SIZE)
    const response = await request({ method: 'GET', path: `/cards${query ? '?' + query : ''}` })
    if (response.status >= 400) throw Object.assign(new Error(response.data?.message || '加载失败'), { data: response.data })
    const nextItems = response.data?.items || []
    cards.value = more ? dedupeCardsById([...cards.value, ...nextItems]) : dedupeCardsById(nextItems)
    cursor.value = response.data?.next_cursor || null
    persistCardsCache()
    bottomGate.reset()
  } catch (problem) {
    message(problem)
  } finally {
    loadingMore.value = false
    listLoading.value = false
  }
}

const bottomGate = createBottomLoadGate(() => {
  if (cursor.value && !loadingMore.value) load(true)
})

function clearFilters() {
  applyFilters(emptyFilters())
  load()
}

function openDateFilter() {
  draftDateType.value = dateType.value
  draftFrom.value = from.value
  draftTo.value = to.value
  dateFilterOpen.value = true
}

function closeDateFilter() {
  dateFilterOpen.value = false
}

function applyDateFilter() {
  const next = {
    dateType: draftDateType.value,
    from: draftFrom.value,
    to: draftTo.value,
  }
  // Choosing「不限日期」clears the range so we never send from/to alone.
  if (!next.dateType) {
    next.from = ''
    next.to = ''
    draftFrom.value = ''
    draftTo.value = ''
  }
  const problem = validateCardsDateFilter(next)
  if (problem) {
    error.value = problem
    uni.showToast({ title: problem, icon: 'none', duration: 2800 })
    return
  }
  dateType.value = next.dateType
  from.value = next.from
  to.value = next.to
  error.value = ''
  dateFilterOpen.value = false
  load()
}

function clearDateFilterDraft() {
  draftDateType.value = ''
  draftFrom.value = ''
  draftTo.value = ''
}

function setStatus(code, { toggle = true } = {}) {
  if (toggle && status.value === code) status.value = ''
  else status.value = code
  filterLabel.value = status.value ? statusLabel(status.value) : ''
  load()
}

function selectTab(code) {
  setStatus(code, { toggle: false })
}

function openCard(card) {
  detailSummary.value = card
  detailCardId.value = String(card.id)
}

function editCard(card) {
  editCardId.value = String(card.id)
}

function createCard() {
  if (!hasSession()) { uni.navigateTo({ url: '/pages/login/index' }); return }
  createDialogOpen.value = true
}

function cardCreated() {
  createDialogOpen.value = false
  applyFilters(emptyFilters())
  load()
  uni.showToast({ title: '记录已保存', icon: 'success' })
}

function closeDetail() {
  detailCardId.value = ''
  detailSummary.value = null
}

function closeEdit() {
  editCardId.value = ''
}

async function cardEdited() {
  editCardId.value = ''
  await load()
  if (detailCardId.value) detailDialog.value?.reload?.()
  uni.showToast({ title: '投递卡已更新', icon: 'success' })
}

function notifyDeleted(cardId = '') {
  const removedId = String(cardId || '')
  if (removedId) {
    cards.value = cards.value.filter(card => String(card.id) !== removedId)
  }
  detailCardId.value = ''
  detailSummary.value = null
  editCardId.value = ''
  preview.value = null
  operation.value = null
  deleteOperationId.value = ''
  load()
  uni.showToast({ title: '删除成功', icon: 'success' })
}

function cardDeleted(cardId = '') {
  notifyDeleted(cardId || detailCardId.value)
}

function openEditFromDetail(id) {
  editCardId.value = String(id)
}

function closeDeletePreview() {
  if (busy.value) return
  preview.value = null
}

async function inspect(card) {
  error.value = ''
  operation.value = null
  try {
    preview.value = await m3.previewDeletion(card.id)
    deleteOperationId.value = createOperationId()
  } catch (problem) {
    preview.value = null
    message(problem)
    uni.showToast({ title: problem?.message || '无法删除', icon: 'none' })
  }
}

async function remove() {
  if (!preview.value || busy.value) return
  const cardId = preview.value.card_id
  busy.value = true
  error.value = ''
  try {
    deleteOperationId.value ||= createOperationId()
    await m3.deleteCard(cardId, preview.value.card_version, deleteOperationId.value)
    // 服务端可能先返回 processing；确认删除后直接回列表，不再展示“删除确认中”弹窗
    notifyDeleted(cardId)
  } catch (problem) {
    if (problem?.code === 'VERSION_CONFLICT') { preview.value = null; deleteOperationId.value = '' }
    message(problem)
    uni.showToast({ title: problem?.message || '删除失败', icon: 'none' })
  } finally {
    busy.value = false
  }
}

function cardFollowup(card) {
  const action = card.current_action
  if (action?.content && action?.due_on) {
    return `${formatDisplayDateTime(action.due_on)} · ${action.content}`
  }
  return ''
}

onLoad(options => {
  createOnShow = options?.create === '1'
  pendingDetailId = options?.id || ''
})
onShow(() => {
  preview.value = null
  operation.value = null
  const hadHandoff = consumeHandoff()
  loggedIn.value = hasSession()
  if (!loggedIn.value) {
    cards.value = []
    cursor.value = null
    error.value = '请先登录'
  } else if (hadHandoff || !restoreCardsCache()) {
    cards.value = []
    cursor.value = null
    load()
  }
  bottomGate.reset()
  if (createOnShow) { createOnShow = false; createCard() }
  if (pendingDetailId) {
    detailCardId.value = String(pendingDetailId)
    pendingDetailId = ''
  } else if (detailCardId.value) {
    detailDialog.value?.reload?.()
  }
})
onHide(() => {
  if (cards.value.length) persistCardsCache()
  preview.value = null
  operation.value = null
})
</script>

<template>
  <view class="page cards-page">
    <CardCreateDialog v-if="createDialogOpen" @close="createDialogOpen = false" @saved="cardCreated" />
    <CardDetailDialog
      v-if="detailCardId"
      ref="detailDialog"
      :card-id="detailCardId"
      :summary="detailSummary"
      @close="closeDetail"
      @edit="openEditFromDetail"
      @deleted="cardDeleted"
    />
    <CardEditDialog
      v-if="editCardId"
      :card-id="editCardId"
      @close="closeEdit"
      @saved="cardEdited"
    />
    <view class="cards-intro">
      <view class="cards-intro-row">
        <view class="cards-intro-copy"><text class="cards-title">求职进度本</text><text class="cards-subtitle">每一次投递，都有迹可循。</text></view>
        <button class="cards-create-button" @tap="createCard"><Icon name="Plus" :size="16" />添加记录</button>
      </view>
    </view>

    <view v-if="error === '请先登录'" class="cards-login-card">
      <view class="cards-login-top">
        <view class="cards-login-icon"><Icon name="BriefcaseBusiness" :size="22" /></view>
        <text class="cards-login-eyebrow">你的投递卡</text>
      </view>
      <text class="cards-login-title">记录每一次尝试</text>
      <text class="cards-login-desc">登录后查看已保存的岗位与进展，继续整理下一步。</text>
      <button class="cards-login-button" @tap="uni.navigateTo({url:'/pages/login/index'})">去登录</button>
    </view>

    <template v-else>
      <view class="cards-overview" aria-label="已加载投递记录状态概览">
        <button v-for="[code, label] in overviewStatuses" :key="code" class="cards-overview-item" :class="{ selected: status === code }" @tap="setStatus(code)"><text class="cards-overview-number">{{ loadedCounts[code] }}</text><text class="cards-overview-label">{{ label }}</text></button>
      </view>
      <view class="list-toolbar cards-toolbar">
        <view class="search-box cards-search">
          <Icon class="search-glyph" name="Search" :size="20" />
          <input v-model="search" placeholder="搜索岗位、公司或来源" confirm-type="search" @confirm="load()" />
        </view>
        <scroll-view class="filter-tabs" scroll-x>
          <button
            v-for="[code, label] in statusTabs"
            :key="code || 'all'"
            class="filter-tab"
            :class="{ active: status === code }"
            @tap="selectTab(code)"
          >{{ label }}</button>
        </scroll-view>
      </view>

      <view v-if="error" class="form-error">{{ error }}</view>

      <view class="cards-section-head">
        <text class="cards-section-title">投递记录</text>
        <button class="cards-date-button" :class="{ active: dateFilterActive }" :aria-expanded="dateFilterOpen" @tap="openDateFilter">按日期筛选</button>
      </view>
      <view v-if="dateFilterOpen" class="date-filter-overlay" @tap.self="closeDateFilter">
        <view class="date-filter-dialog" role="dialog" aria-modal="true" aria-label="按日期筛选" @tap.stop>
          <view class="date-filter-header">
            <text>按日期筛选</text>
            <button aria-label="关闭弹窗" @tap="closeDateFilter"><Icon name="X" :size="19" /></button>
          </view>
          <view class="date-filter-body">
            <view class="date-filter-row">
              <text class="date-filter-label">日期类型</text>
              <OptionSelect class="date-filter-select" v-model="draftDateType" :options="dateTypes" aria-label="日期类型" />
            </view>
            <text class="date-filter-hint">选择起止日期前，请先指定按发现日期、投递日期还是最近进展筛选。</text>
            <DateRangePicker v-model:from="draftFrom" v-model:to="draftTo" />
          </view>
          <view class="date-filter-footer">
            <button class="date-filter-clear" @tap="clearDateFilterDraft">清空</button>
            <button class="date-filter-apply" @tap="applyDateFilter">应用筛选</button>
          </view>
        </view>
      </view>
      <scroll-view
        class="cards-list-scroll"
        scroll-y
        @scrolltolower="bottomGate.onScrollToLower"
        @scroll="bottomGate.onScroll"
      >
        <view class="records-grid">
          <view
            v-for="card in cards"
            :key="card.id"
            class="panel application-card"
            role="button"
            :aria-label="'查看' + (card.company || card.title) + '的投递卡'"
            @tap="openCard(card)"
          >
            <view class="cards-record-heading">
              <view class="record-title">
                <text class="record-company">{{ card.company || card.title }}</text>
                <text class="record-role">{{ card.role || card.title }}</text>
              </view>
              <text class="status-tag" :class="'status-' + statusClassIndex(card.status)">{{ statusLabel(card.status) }}</text>
            </view>
            <text class="record-meta">{{ card.applied_on ? '投递于 ' + card.applied_on : card.discovered_on ? '发现于 ' + card.discovered_on : '发现的岗位' }}</text>
            <view v-if="cardFollowup(card)" class="followup-note">
              <Icon class="followup-icon" name="CalendarDays" :size="15" />
              <text class="followup-text">{{ cardFollowup(card) }}</text>
            </view>
            <text v-else class="followup-note muted-followup">暂无待跟进动作</text>
            <view class="record-actions">
              <button class="cards-edit-button" hover-class="cards-action-hover" @tap.stop="editCard(card)">
                <Icon class="cards-edit-icon" name="EditCard" :size="16" />编辑进展
              </button>
              <button
                class="cards-delete-button"
                hover-class="cards-action-hover"
                :aria-label="'删除' + (card.company || card.title) + '的投递卡'"
                @tap.stop="inspect(card)"
              >
                <Icon class="cards-delete-icon" name="Trash" :size="18" />
              </button>
            </view>
          </view>
        </view>
        <text v-if="cards.length" class="cards-count">当前已加载 {{ cards.length }} 张投递卡</text>
        <view v-if="listLoading || loadingMore" class="cards-load-hint">加载中…</view>
        <view v-else-if="cursor" class="cards-load-hint">加载更多</view>

        <view v-if="!cards.length && !error && !listLoading" class="empty-state">
          <text class="empty-text">{{ (search || status || dateType || from || to) ? '这个状态下还没有记录' : '暂无投递卡' }}</text>
          <button class="text-button" @tap="(search || status || dateType || from || to) ? clearFilters() : createCard()">
            {{ (search || status || dateType || from || to) ? '清空筛选' : '＋ 新建一张' }}
          </button>
        </view>
      </scroll-view>
    </template>

    <view v-if="preview" class="delete-overlay" @tap.self="closeDeletePreview">
      <view class="delete-dialog" role="dialog" aria-modal="true" aria-label="确认删除投递卡" @tap.stop>
        <text class="delete-title">删除这张投递卡？</text>
        <text class="muted-copy">将删除此卡及关联的 {{ preview.progress_count }} 条进展、{{ preview.action_count }} 条动作。请确认；期限内可从“数据管理”恢复。</text>
        <view class="delete-actions">
          <button class="outline-button" :disabled="busy" @tap="closeDeletePreview">取消</button>
          <button class="danger-button" :disabled="busy" @tap="remove">{{ busy ? '删除中…' : '确认删除' }}</button>
        </view>
      </view>
    </view>
  </view>
</template>

<style scoped>
.cards-page { background: #f8f7f3; }
.cards-overview { display: flex; align-items: stretch; margin: 0 0 22rpx; padding: 14rpx 0; }
.cards-overview-item { display: flex; flex: 1 1 0; flex-direction: column; align-items: center; justify-content: center; box-sizing: border-box; min-width: 0; min-height: 116rpx; margin: 0; padding: 0 2rpx; border: 0; border-right: 2rpx solid #e8ebe3; border-radius: 0; background: transparent; }
.cards-overview-item:last-child { border-right: 0; }
.cards-overview-item.selected .cards-overview-number, .cards-overview-item.selected .cards-overview-label { color: #4f8061; font-weight: 700; }
.cards-overview-item::after { border: 0; }
.cards-overview-number { color: #6b8669; font-size: 40rpx; font-weight: 400; line-height: 1.2; }
.cards-overview-label { margin-top: 12rpx; color: #879482; font-size: 18rpx; white-space: nowrap; }
.cards-section-head { display: flex; align-items: center; justify-content: space-between; gap: 16rpx; margin: 26rpx 0 18rpx; }
.cards-section-title { color: #293a30; font-size: 27rpx; font-weight: 700; }
.cards-date-button { flex: 0 0 auto; min-height: 60rpx; margin: 0; padding: 0 12rpx; border: 0; border-radius: 10rpx; background: transparent; color: #638773; font-size: 22rpx; }
.cards-date-button.active { color: #4f8061; font-weight: 650; }
.cards-date-button::after { border: 0; }
.date-filter-overlay{position:fixed;inset:0;z-index:10000;display:flex;align-items:center;justify-content:center;box-sizing:border-box;padding:40rpx 28rpx;background:#27302050;backdrop-filter:blur(3px)}
.date-filter-dialog{display:flex;flex-direction:column;width:100%;max-width:1000rpx;max-height:calc(100vh - 80rpx);overflow:visible;border:2rpx solid #e5e9dc;border-radius:28rpx;background:#fffefa;box-shadow:0 20rpx 80rpx #25351c22}
.date-filter-header,.date-filter-footer{flex:0 0 auto;display:flex;align-items:center;justify-content:space-between;background:#fffefa}
.date-filter-header{padding:26rpx 34rpx;border-bottom:2rpx solid #edf0e4;color:#293a30;font-size:32rpx;font-weight:700}
.date-filter-header button{display:flex;align-items:center;justify-content:center;width:56rpx;height:56rpx;margin:0;padding:0;border:0;background:transparent}
.date-filter-body{position:relative;z-index:1;display:flex;flex-direction:column;gap:28rpx;padding:34rpx 34rpx 20rpx;overflow:visible}
.date-filter-row{position:relative;display:flex;align-items:center;gap:20rpx;overflow:visible}
.date-filter-label{flex:0 0 auto;width:140rpx;color:#4f6657;font-size:24rpx;font-weight:600;line-height:1.3}
.date-filter-select{flex:1 1 auto;width:0;min-width:0}
.date-filter-hint{display:block;margin-top:-8rpx;color:#8a9a88;font-size:22rpx;line-height:1.5}
.date-filter-footer{gap:24rpx;padding:20rpx 34rpx max(20rpx, env(safe-area-inset-bottom));border-top:2rpx solid #edf0e4}
.date-filter-footer button{display:flex;align-items:center;justify-content:center;flex:0 1 44%;box-sizing:border-box;min-height:88rpx;margin:0;padding:0 12rpx;border-radius:16rpx;font-size:26rpx;font-weight:600;line-height:1.4;text-align:center}
.date-filter-clear{border:2rpx solid #dfe5d7;background:#f5f7f1;color:#5f755f}
.date-filter-apply{border:2rpx solid #577b60;background:#577b60;color:#fff}
.date-filter-header button::after,.date-filter-footer button::after{border:0}
.cards-page .record-actions { display: flex; align-items: center; justify-content: space-between; border-top: 2rpx solid #f0f1ed; padding-top: 18rpx; }
.cards-edit-button, .cards-delete-button { display: flex; align-items: center; justify-content: center; gap: 8rpx; height: 62rpx; margin: 0; padding: 0; border: 0; background: transparent; color: #5f8065; font-size: 22rpx; }
.cards-delete-button { width: 62rpx; color: #a66b5d; }
.cards-action-hover { opacity: 0.72; }
.cards-edit-button :deep(.icon-image), .cards-edit-button :deep(.glyph) { transform: scale(1.3); transform-origin: center; pointer-events: none; }
.cards-delete-button :deep(.icon-image), .cards-delete-button :deep(.glyph) { transform: scale(0.8); transform-origin: center; pointer-events: none; }
.cards-edit-button::after, .cards-delete-button::after { border: 0; }
.delete-overlay { position: fixed; top: 0; right: 0; bottom: 0; left: 0; z-index: 10020; display: flex; align-items: center; justify-content: center; box-sizing: border-box; padding: 40rpx 36rpx; background: rgba(39, 48, 32, 0.42); }
.delete-dialog { width: 100%; max-width: 640rpx; padding: 36rpx 34rpx 30rpx; border: 2rpx solid #e5e9dc; border-radius: 24rpx; background: #fffefa; box-shadow: 0 20rpx 80rpx rgba(37, 53, 28, 0.18); }
.delete-title { display: block; margin-bottom: 16rpx; color: #293a30; font-size: 32rpx; font-weight: 700; }
.delete-dialog .muted-copy, .delete-dialog .hint-text { display: block; margin-top: 8rpx; }
.delete-actions { display: flex; gap: 16rpx; margin-top: 28rpx; }
.delete-actions button { flex: 1 1 0; margin: 0; }
.delete-actions .danger-button, .delete-actions .outline-button { min-height: 80rpx; }
.cards-intro { margin: 4rpx 0 30rpx; }
.cards-intro-row { display: flex; align-items: flex-end; justify-content: space-between; gap: 16rpx; }
.cards-intro-copy { min-width: 0; }
.cards-title { min-width: 0; color: #293a30; font-size: 38rpx; font-weight: 700; line-height: 1.3; }
.cards-subtitle { display: block; margin-top: 10rpx; color: #788a78; font-size: 23rpx; line-height: 1.4; }
.cards-create-button { display: flex; align-items: center; justify-content: center; flex: 0 0 auto; gap: 8rpx; box-sizing: border-box; min-height: 72rpx; margin: 0; padding: 0 19rpx; border: 2rpx solid #9bcba7; border-radius: 16rpx; background: transparent; color: #4f8061; font-size: 23rpx; font-weight: 650; }
.cards-toolbar { padding: 0; border: 0; background: transparent; }
.cards-search { height: 58rpx; margin: 0 0 22rpx; border-radius: 16rpx; background: #fff; }
.cards-search input { height: 58rpx; font-size: 24rpx; }
.cards-list-scroll { height: calc(100vh - 420rpx); min-height: 420rpx; }
.cards-count { display: block; margin: 18rpx 0 0; color: #889a86; font-size: 21rpx; text-align: center; }
.cards-load-hint { margin: 16rpx 0 28rpx; color: #9aa894; font-size: 21rpx; text-align: center; }
.cards-page .filter-tabs { margin-bottom: 0; padding: 0; }
.cards-page .filter-tab { min-height: 62rpx; margin-right: 4rpx; padding: 0 15rpx; border-radius: 12rpx; background: transparent; color: #879482; font-size: 21rpx; line-height: 1.2; }
.cards-page .filter-tab.active { background: #e9efe5; color: #5d805e; }
.cards-page .filter-tab::after { border: 0; }
.cards-page .application-card { border: 2rpx solid #e7ece4; border-radius: 26rpx; background: #fff; box-shadow: 0 8rpx 26rpx rgba(49, 75, 55, .04); }
.cards-page .application-card { padding: 26rpx 30rpx 20rpx; }
.cards-record-heading { display: flex; align-items: flex-start; justify-content: space-between; gap: 16rpx; }
.cards-record-heading .record-title { flex: 1 1 auto; min-width: 0; width: auto; margin: 0; padding: 0; line-height: 1.3; }
.cards-record-heading .record-company, .cards-record-heading .record-role { display: block; overflow-wrap: anywhere; }
.cards-record-heading .status-tag { flex: 0 0 auto; margin-top: 1rpx; }
.cards-page .record-meta { display: block; margin-top: 8rpx; overflow-wrap: anywhere; }
.cards-page .followup-note {
  display: flex;
  align-items: center;
  gap: 10rpx;
  margin-top: 8rpx;
  line-height: 1.4;
  overflow-wrap: anywhere;
}
.cards-page .followup-note.muted-followup { display: block; }
.cards-page .followup-icon {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  justify-content: center;
  line-height: 1;
}
.cards-page .followup-icon :deep(.icon-image),
.cards-page .followup-icon :deep(.glyph) {
  display: block;
  vertical-align: middle;
}
.cards-page .followup-text {
  flex: 1 1 auto;
  min-width: 0;
  color: #829087;
  font-size: 24rpx;
  line-height: 1.4;
}
.cards-page .record-actions { margin-top: 18rpx; }
.cards-login-card { position: relative; margin-bottom: 28rpx; padding: 34rpx 36rpx 30rpx; overflow: hidden; border: 2rpx solid #e2e9df; border-radius: 30rpx; background: #fffefa; box-shadow: 0 14rpx 36rpx rgba(49, 75, 55, .07); }
.cards-login-card::before { content: ''; position: absolute; top: -76rpx; right: -55rpx; width: 220rpx; height: 220rpx; border-radius: 50%; background: #f1f5ed; }
.cards-login-top { position: relative; display: flex; align-items: center; gap: 14rpx; }
.cards-login-icon { display: flex; align-items: center; justify-content: center; width: 62rpx; height: 62rpx; border-radius: 18rpx; background: #e9f0e6; color: #5f8065; }
.cards-login-eyebrow { color: #66806b; font-size: 22rpx; font-weight: 600; letter-spacing: 1rpx; }
.cards-login-title { position: relative; display: block; margin-top: 23rpx; color: #293d31; font-size: 33rpx; font-weight: 700; line-height: 1.35; }
.cards-login-desc { position: relative; display: block; margin-top: 12rpx; color: #7d8c80; font-size: 23rpx; line-height: 1.6; }
.cards-login-button { position: relative; display: flex; align-items: center; justify-content: center; box-sizing: border-box; width: 100%; min-height: 78rpx; margin: 29rpx 0 0; padding: 0 26rpx; border: 2rpx solid #9bcba7; border-radius: 19rpx; background: transparent; color: #4f8061; text-align: center; font-size: 26rpx; font-weight: 650; }
.cards-create-button::after, .cards-login-button::after { border: 0; }
</style>
