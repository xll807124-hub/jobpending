<script setup>
import { computed, ref, watch } from 'vue'
import { coreApi } from '../lib/core-api.js'
import { m3, createOperationId } from '../lib/request.js'
import { isTerminalStatus } from '../lib/action-form.js'
import { formatDisplayDateTime, progressKindLabel } from '../lib/datetime-display.js'
import { statusClassIndex, statusLabel } from '../lib/status-labels.js'
import Icon from './Icon.vue'

const props = defineProps({
  cardId: { type: String, required: true },
  summary: { type: Object, default: null },
})
const emit = defineEmits(['close', 'edit', 'deleted'])

const card = ref(null)
const timeline = ref([])
const statusEvents = ref([])
const actionHistory = ref([])
const preview = ref(null)
const operation = ref(null)
const deleteOperationId = ref('')
const error = ref('')
const busy = ref(false)
const loading = ref(true)

const display = computed(() => card.value || props.summary || null)

async function load() {
  if (!props.cardId) return
  loading.value = true
  error.value = ''
  try {
    const [nextCard, nextTimeline, nextStatusEvents, nextActionHistory] = await Promise.all([
      coreApi.card(props.cardId),
      coreApi.progress(props.cardId),
      coreApi.statusEvents(props.cardId),
      coreApi.actionHistory(props.cardId),
    ])
    card.value = nextCard && typeof nextCard === 'object' ? nextCard : null
    if (!card.value) throw new Error('未读取到投递卡内容')
    timeline.value = Array.isArray(nextTimeline) ? nextTimeline : nextTimeline?.items || []
    statusEvents.value = Array.isArray(nextStatusEvents) ? nextStatusEvents : nextStatusEvents?.items || []
    actionHistory.value = Array.isArray(nextActionHistory) ? nextActionHistory : nextActionHistory?.items || []
  } catch (problem) {
    error.value = problem.message || '加载失败'
    if (!card.value && props.summary) card.value = { ...props.summary }
  } finally {
    loading.value = false
  }
}

watch(() => props.cardId, () => {
  card.value = props.summary ? { ...props.summary } : null
  timeline.value = []
  statusEvents.value = []
  actionHistory.value = []
  preview.value = null
  operation.value = null
  deleteOperationId.value = ''
  load()
}, { immediate: true })

function close() {
  if (busy.value) return
  emit('close')
}

function go(page) {
  uni.navigateTo({ url: `/pages/${page}/index?id=${props.cardId}` })
}

function openEdit() {
  emit('edit', props.cardId)
}

async function inspect() {
  try {
    preview.value = await m3.previewDeletion(props.cardId)
    deleteOperationId.value = createOperationId()
  } catch (problem) {
    error.value = problem.message
  }
}

async function remove() {
  if (!preview.value || busy.value) return
  busy.value = true
  error.value = ''
  try {
    deleteOperationId.value ||= createOperationId()
    await m3.deleteCard(props.cardId, preview.value.card_version, deleteOperationId.value)
    preview.value = null
    operation.value = null
    deleteOperationId.value = ''
    // 服务端可能先返回 processing；确认后直接关闭详情回到列表，不展示“删除确认中”
    emit('deleted', props.cardId)
  } catch (problem) {
    if (problem?.code === 'VERSION_CONFLICT') {
      preview.value = null
      deleteOperationId.value = ''
    }
    error.value = problem.message
    uni.showToast({ title: problem.message || '删除失败', icon: 'none' })
  } finally {
    busy.value = false
  }
}

defineExpose({ reload: load })
</script>

<template>
  <view class="detail-overlay" @tap.self="close">
    <view class="detail-dialog" role="dialog" aria-modal="true" aria-label="投递卡详情" @tap.stop>
      <view class="detail-header">
        <view class="detail-header-main">
          <text class="detail-header-title">{{ display ? (display.title || [display.company, display.role].filter(Boolean).join(' · ') || '未命名投递卡') : (loading ? '读取中…' : '投递卡') }}</text>
          <text v-if="display" class="status-tag" :class="'status-' + statusClassIndex(display.status)">{{ statusLabel(display.status) }}</text>
        </view>
        <button aria-label="关闭弹窗" :disabled="busy" @tap="close"><Icon name="X" :size="19" /></button>
      </view>

      <scroll-view scroll-y enable-flex class="detail-body">
        <view class="detail-content">
          <view v-if="error" class="form-error" role="alert">{{ error }}</view>
          <text v-if="loading && !display" class="hint-text">正在读取投递卡…</text>

          <view v-if="display" class="detail-block">
            <text class="muted-copy">{{ display.source || '来源待补充' }} · {{ display.company || '公司待补充' }} · {{ display.role || '岗位待补充' }}</text>
            <text v-if="display.location" class="detail-line">地点：{{ display.location }}</text>
            <text v-if="display.salary" class="detail-line">薪资：{{ display.salary }}</text>
            <text v-if="display.url" class="detail-line">岗位链接：{{ display.url }}</text>
            <text v-if="display.applied_on" class="detail-line">投递日期：{{ formatDisplayDateTime(display.applied_on) }}</text>
            <text v-if="display.resume_version" class="detail-line">简历版本：{{ display.resume_version }}</text>
            <text v-if="display.material" class="detail-line">准备材料：{{ display.material }}</text>
            <text v-if="display.note" class="detail-line">备注：{{ display.note }}</text>

            <view class="detail-section">
              <view class="detail-section-head">
                <text class="detail-section-title">下一动作</text>
                <button
                  v-if="display.current_action?.content && !isTerminalStatus(display.status)"
                  class="section-edit"
                  aria-label="编辑或改期下一动作"
                  @tap="go('action')"
                ><Icon name="CardEdit" :size="18" /></button>
              </view>
              <view v-if="display.current_action?.content" class="next-action">
                <text class="next-title">{{ display.current_action.content }}</text>
                <text class="next-sub">{{ display.current_action.due_on ? formatDisplayDateTime(display.current_action.due_on) : '未设日期' }}</text>
              </view>
              <text v-else class="empty-inline">还没有设定下一动作。</text>
              <text v-if="isTerminalStatus(display.status)" class="hint-text">终态卡片不提供待处理动作入口。</text>
            </view>

            <view class="detail-section">
              <text class="detail-section-title">进展时间线</text>
              <view v-for="item in timeline" :key="item.id" class="timeline-row">
                <text class="timeline-date">{{ formatDisplayDateTime(item.occurred_on) }}</text>
                <view class="timeline-body">
                  <text class="timeline-status">{{ progressKindLabel(item.kind) }}</text>
                  <text class="timeline-note">{{ item.note }}</text>
                </view>
              </view>
              <text v-if="!loading && !timeline.length" class="empty-inline">还没有进展记录。</text>
              <text v-else-if="loading" class="hint-text">进展加载中…</text>
            </view>

            <view class="detail-section">
              <text class="detail-section-title">状态变更</text>
              <view v-for="item in statusEvents" :key="item.id" class="timeline-row timeline-row-status">
                <text class="timeline-date timeline-date-inline">{{ formatDisplayDateTime(item.occurred_at) }}</text>
                <view class="timeline-body">
                  <text class="timeline-status">{{ statusLabel(item.from_status) }} → {{ statusLabel(item.to_status) }}</text>
                </view>
              </view>
              <text v-if="!loading && !statusEvents.length" class="empty-inline">暂无状态变更。</text>
            </view>

            <view class="detail-section">
              <text class="detail-section-title">动作历史</text>
              <view v-for="item in actionHistory" :key="item.id" class="timeline-row">
                <text class="timeline-date">{{ item.due_on ? formatDisplayDateTime(item.due_on) : '未设日期' }}</text>
                <view class="timeline-body">
                  <view class="timeline-main">
                    <text class="timeline-status">{{ item.content }}</text>
                    <text class="timeline-badge">{{ item.status === 'pending' ? '待处理' : item.status === 'completed' ? '已完成' : '已结束' }}</text>
                  </view>
                </view>
              </view>
              <text v-if="!loading && !actionHistory.length" class="empty-inline">暂无动作记录。</text>
            </view>
          </view>
        </view>
      </scroll-view>

      <view v-if="preview" class="confirm-inline">
        <text class="muted-copy">将删除本卡与 {{ preview.progress_count }} 条进展、{{ preview.action_count }} 条动作。请再次确认。</text>
        <view class="confirm-actions">
          <button class="outline-button" :disabled="busy" @tap="preview = null">取消</button>
          <button class="danger-button" :disabled="busy" @tap="remove">{{ busy ? '删除中…' : '确认删除' }}</button>
        </view>
      </view>

      <view v-else-if="display" class="detail-footer">
        <button class="detail-icon-button" aria-label="删除投递卡" @tap="inspect"><Icon name="Trash" :size="16" /></button>
        <button class="detail-icon-button" aria-label="编辑投递卡" @tap="openEdit"><Icon name="CardEdit" :size="26" /></button>
        <button class="detail-progress" @tap="go('progress')">记录进展</button>
        <button
          v-if="!isTerminalStatus(display.status)"
          class="detail-action"
          @tap="go('action')"
        >设定下一动作</button>
      </view>
    </view>
  </view>
</template>

<style scoped>
.detail-overlay{position:fixed;inset:0;z-index:9990;display:flex;align-items:center;justify-content:center;box-sizing:border-box;padding:24rpx;background:#27302050;backdrop-filter:blur(3px)}
.detail-dialog{display:flex;flex-direction:column;width:100%;max-width:1000rpx;height:85vh;overflow:hidden;border:2rpx solid #e5e9dc;border-radius:28rpx;background:#fffefa;box-shadow:0 20rpx 80rpx #25351c22}
.detail-header{flex:0 0 auto;display:flex;align-items:flex-start;justify-content:space-between;gap:12rpx;padding:26rpx 34rpx;border-bottom:2rpx solid #edf0e4;background:#fffefa}
.detail-header-main{flex:1;min-width:0;display:flex;align-items:flex-start;justify-content:space-between;gap:16rpx}
.detail-header-title{flex:1;min-width:0;color:#293a30;font-size:34rpx;font-weight:700;line-height:1.35;overflow-wrap:anywhere}
.detail-header .status-tag{flex:0 0 auto;margin-top:4rpx}
.detail-header button{display:flex;align-items:center;justify-content:center;flex:0 0 auto;width:56rpx;height:56rpx;margin:0;padding:0;border:0;background:transparent}
.detail-body{flex:1 1 auto;height:0;min-height:0;box-sizing:border-box}
.detail-content{box-sizing:border-box;min-height:100%;padding:28rpx 34rpx 40rpx}
.detail-block{display:flex;flex-direction:column}
.muted-copy,.detail-line,.empty-inline,.hint-text{display:block;overflow-wrap:anywhere}
.muted-copy{margin-top:0;color:#7d8c80;font-size:24rpx;line-height:1.6}
.detail-line{margin-top:14rpx;color:#526656;font-size:24rpx;line-height:1.6}
.empty-inline{margin-top:8rpx;color:#8a9a88;font-size:24rpx}
.hint-text{margin-top:10rpx;color:#9aa894;font-size:22rpx}
.detail-section{border-top:2rpx solid #edf0e9;margin-top:28rpx;padding-top:24rpx}
.detail-section-title{display:block;margin-bottom:16rpx;color:#293a30;font-size:28rpx;font-weight:700}
.detail-section-head{display:flex;align-items:center;justify-content:space-between;gap:12rpx;margin-bottom:16rpx}
.detail-section-head .detail-section-title{margin-bottom:0}
.section-edit{display:flex;align-items:center;justify-content:center;width:56rpx;height:56rpx;margin:0;padding:0;border:0;border-radius:14rpx;background:transparent}
.next-action{display:flex;flex-direction:column;padding:24rpx;border-radius:20rpx;background:#e8efe6}
.next-title{color:#314437;font-size:26rpx;font-weight:650}
.next-sub{margin-top:8rpx;color:#6e8174;font-size:22rpx}
.timeline-row{display:flex;flex-direction:row;align-items:flex-start;gap:18rpx;padding:18rpx 0;border-top:2rpx solid #f0f4ef}
.timeline-row:first-of-type{border-top:0}
.detail-dialog .timeline-row .timeline-date{flex:0 0 210rpx;width:210rpx;max-width:42%;color:#8a9a88;font-size:22rpx;line-height:1.45;overflow-wrap:anywhere}
.detail-dialog .timeline-row-status .timeline-date-inline{flex:0 0 auto;width:auto;max-width:none;white-space:nowrap;overflow-wrap:normal;word-break:keep-all}
.timeline-body{flex:1 1 auto;min-width:0;width:auto}
.timeline-main{display:flex;flex-wrap:wrap;align-items:center;gap:10rpx 14rpx}
.timeline-status{display:block;color:#5f8065;font-size:24rpx;font-weight:650;line-height:1.4}
.timeline-badge{display:inline-flex;align-items:center;padding:2rpx 12rpx;border-radius:999rpx;background:#eef4ea;color:#5f8065;font-size:20rpx;line-height:1.4}
.timeline-note{display:block;margin-top:6rpx;color:#819176;font-size:22rpx;white-space:pre-wrap}
.timeline-body .hint-text{margin-top:10rpx;line-height:1.5}
.detail-footer{flex:0 0 auto;display:flex;flex-wrap:wrap;align-items:center;gap:12rpx;padding:18rpx 24rpx max(18rpx, env(safe-area-inset-bottom));border-top:2rpx solid #edf0e4;background:#fffefa}
.detail-icon-button{display:flex;align-items:center;justify-content:center;flex:0 0 auto;width:76rpx;height:76rpx;margin:0;padding:0;border:0;border-radius:16rpx;background:transparent}
.detail-icon-button:nth-child(2){margin-right:auto}
.detail-progress,.detail-action{display:flex;align-items:center;justify-content:center;flex:0 1 auto;box-sizing:border-box;min-width:168rpx;min-height:76rpx;margin:0;padding:0 22rpx;border-radius:16rpx;font-size:23rpx;font-weight:650;line-height:1.3;text-align:center;white-space:nowrap}
.detail-progress{border:2rpx solid #577b60;background:#577b60;color:#fff}
.detail-action{border:2rpx solid #b9ceb8;background:transparent;color:#5e7d61}
.confirm-inline{flex:0 0 auto;padding:22rpx 28rpx max(18rpx, env(safe-area-inset-bottom));border-top:2rpx solid #edf0e4;background:#fffefa}
.confirm-actions{display:flex;gap:14rpx;margin-top:16rpx}
.confirm-actions button{flex:1 1 0;margin:0}
.form-error{margin-bottom:16rpx;color:#a85248;font-size:24rpx}
.detail-header button::after,.detail-footer button::after,.section-edit::after,.confirm-actions button::after{border:0}
</style>
