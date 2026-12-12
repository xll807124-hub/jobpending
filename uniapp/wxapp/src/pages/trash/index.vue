<script setup>
import { ref } from 'vue'
import { onShow, onHide } from '@dcloudio/uni-app'
import Icon from '../../components/Icon.vue'
import { m3, createOperationId, hasSession } from '../../lib/request.js'
import {
  canDiscardDeletedCard,
  canRestoreDeletedCard,
  discardBlockedReason,
  discardErrorMessage,
  isDiscardCompleted,
  isOperationCompleted,
  isOperationProcessing,
  processingBanner,
  restoreBlockedReason,
} from '../../lib/deletion-ui.js'
import { formatDisplayDateTime } from '../../lib/datetime-display.js'

const busy = ref(false)
const error = ref('')
const loggedIn = ref(false)
const deleted = ref([])
const operation = ref(null)
const restoreOperationIds = ref({})
const discardOperationIds = ref({})

function message(problem) {
  error.value = discardErrorMessage(problem)
}

function formatDeadline(value) {
  const label = formatDisplayDateTime(value, { withTime: true })
  return label || '即将到期'
}

function restoreDeadlineLabel(card) {
  if (!card?.restore_expires_at) return '恢复期限以系统记录为准'
  return `可恢复至 ${formatDeadline(card.restore_expires_at)}`
}

function restoreHint(card) {
  return restoreBlockedReason(card, operation.value)
}

function restoreAllowed(card) {
  return canRestoreDeletedCard(card, operation.value)
}

function discardAllowed(card) {
  return canDiscardDeletedCard(card, operation.value)
}

async function loadDeleted() {
  if (!hasSession()) {
    deleted.value = []
    return
  }
  try {
    const list = await m3.deletedCards()
    deleted.value = Array.isArray(list) ? list : []
  } catch (problem) {
    message(problem)
  }
}

async function pollDiscardOperation(operationId, { attempts = 12, delayMs = 300 } = {}) {
  let latest = null
  for (let i = 0; i < attempts; i += 1) {
    latest = await m3.operation(operationId)
    if (isDiscardCompleted(latest) || latest?.status === 'failed') return latest
    if (!isOperationProcessing(latest?.status) && isOperationCompleted(latest?.status)) return latest
    await new Promise(resolve => setTimeout(resolve, delayMs))
  }
  return latest || { id: operationId, status: 'processing' }
}

async function refreshOperation() {
  if (!operation.value?.id) return
  try {
    let next = await m3.operation(operation.value.id)
    if (isOperationProcessing(next?.status)) {
      next = await pollDiscardOperation(operation.value.id, { attempts: 4, delayMs: 250 })
    }
    operation.value = next
    clearFinishedOperationIds(next)
    await loadDeleted()
    if (isDiscardCompleted(next)) {
      uni.showToast({ title: '已彻底删除', icon: 'success' })
    }
  } catch (problem) {
    message(problem)
  }
}

function clearFinishedOperationIds(op) {
  if (!op?.id || !isOperationCompleted(op.status)) return
  const restoreNext = { ...restoreOperationIds.value }
  for (const [cardId, opId] of Object.entries(restoreNext)) {
    if (opId === op.id) delete restoreNext[cardId]
  }
  restoreOperationIds.value = restoreNext
  const discardNext = { ...discardOperationIds.value }
  for (const [cardId, opId] of Object.entries(discardNext)) {
    if (opId === op.id) delete discardNext[cardId]
  }
  discardOperationIds.value = discardNext
}

async function restore(card) {
  if (busy.value || !restoreAllowed(card)) {
    error.value = restoreBlockedReason(card, operation.value) || error.value
    return
  }
  busy.value = true
  error.value = ''
  try {
    if (!restoreOperationIds.value[card.id]) {
      restoreOperationIds.value = { ...restoreOperationIds.value, [card.id]: createOperationId() }
    }
    const opId = restoreOperationIds.value[card.id]
    operation.value = await m3.restoreCard(card.id, card.version, opId)
    if (isOperationCompleted(operation.value?.status)) {
      const next = { ...restoreOperationIds.value }
      delete next[card.id]
      restoreOperationIds.value = next
      uni.showToast({ title: '已恢复', icon: 'success' })
    }
    await loadDeleted()
  } catch (problem) {
    if (['VERSION_CONFLICT', 'RESTORE_EXPIRED', 'CARD_DISCARDED'].includes(problem?.code)) {
      const next = { ...restoreOperationIds.value }
      delete next[card.id]
      restoreOperationIds.value = next
      await loadDeleted()
    }
    message(problem)
  } finally {
    busy.value = false
  }
}

function confirmDiscard(card) {
  if (busy.value || !discardAllowed(card)) {
    error.value = discardBlockedReason(card, operation.value) || error.value
    return
  }
  uni.showModal({
    title: '彻底删除？',
    content: '删除后无法从回收站恢复。系统仍会按原清理期限处理底层数据。',
    confirmText: '彻底删除',
    confirmColor: '#a85248',
    cancelText: '再想想',
    success: (result) => {
      if (result.confirm) discard(card)
    },
  })
}

async function discard(card) {
  if (busy.value || !discardAllowed(card)) {
    error.value = discardBlockedReason(card, operation.value) || error.value
    return
  }
  busy.value = true
  error.value = ''
  try {
    if (!discardOperationIds.value[card.id]) {
      discardOperationIds.value = { ...discardOperationIds.value, [card.id]: createOperationId() }
    }
    const opId = discardOperationIds.value[card.id]
    let op = await m3.discardCard(card.id, card.version, opId)
    if (!isDiscardCompleted(op) && isOperationProcessing(op?.status)) {
      op = await pollDiscardOperation(op.id || opId)
    }
    operation.value = op
    if (isDiscardCompleted(op)) {
      const next = { ...discardOperationIds.value }
      delete next[card.id]
      discardOperationIds.value = next
      uni.showToast({ title: '已彻底删除', icon: 'success' })
    }
    await loadDeleted()
  } catch (problem) {
    if (['VERSION_CONFLICT', 'CARD_ALREADY_DISCARDED', 'CARD_NOT_DELETED'].includes(problem?.code)) {
      const next = { ...discardOperationIds.value }
      delete next[card.id]
      discardOperationIds.value = next
      await loadDeleted()
    }
    message(problem)
  } finally {
    busy.value = false
  }
}

onShow(() => {
  loggedIn.value = hasSession()
  operation.value = null
  deleted.value = []
  error.value = ''
  if (!loggedIn.value) {
    error.value = '请先登录'
    return
  }
  loadDeleted()
})

onHide(() => {
  deleted.value = []
  operation.value = null
})
</script>

<template>
  <view class="page trash-page">
    <view v-if="!loggedIn || error === '请先登录'" class="login-panel">
      <view class="login-icon"><Icon name="RecycleBin" :size="22" /></view>
      <text class="login-title">登录后查看回收站</text>
      <text class="login-desc">登录后可恢复期限内删除的投递卡。</text>
      <button class="primary-button" @tap="uni.navigateTo({ url: '/pages/login/index' })">去登录</button>
    </view>

    <template v-else>
      <view v-if="error && error !== '请先登录'" class="form-error" role="alert">{{ error }}</view>

      <view v-if="operation" class="status-panel">
        <text class="status-title">{{
          isDiscardCompleted(operation)
            ? '已彻底删除'
            : processingBanner(operation.status)
        }}</text>
        <button
          v-if="isOperationProcessing(operation.status)"
          class="ghost-button"
          @tap="refreshOperation"
        >刷新状态</button>
      </view>

      <view v-if="!deleted.length" class="empty-panel">
        <view class="empty-icon"><Icon name="RecycleBin" :size="28" /></view>
        <text class="empty-title">回收站是空的</text>
        <text class="empty-desc">删除的投递卡会出现在这里。</text>
      </view>

      <view v-else class="trash-list">
        <view v-for="card in deleted" :key="card.id" class="trash-card">
          <view class="trash-card-main">
            <text class="trash-card-title">{{ card.title }}</text>
            <text class="trash-card-meta">{{ restoreDeadlineLabel(card) }}</text>
            <text v-if="!restoreAllowed(card)" class="trash-card-warn">{{ restoreHint(card) }}</text>
          </view>
          <view class="trash-card-actions">
            <button
              class="ghost-button danger-text"
              :disabled="busy || !discardAllowed(card)"
              @tap="confirmDiscard(card)"
            >彻底删除</button>
            <button
              class="primary-button compact"
              :disabled="busy || !restoreAllowed(card)"
              @tap="restore(card)"
            >恢复</button>
          </view>
        </view>
      </view>
    </template>
  </view>
</template>

<style scoped>
.trash-page {
  box-sizing: border-box;
  min-height: 100vh;
  padding: 12rpx 32rpx 48rpx;
  background: #f7f6f2;
  color: #2a372f;
}
.login-panel,
.empty-panel,
.status-panel,
.trash-card {
  margin-bottom: 18rpx;
  padding: 32rpx;
  border-radius: 22rpx;
  background: #fffefa;
  border: 2rpx solid #ecefe7;
}
.login-icon,
.empty-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 72rpx;
  height: 72rpx;
  border-radius: 20rpx;
  background: #eef3ea;
}
.login-title,
.empty-title {
  display: block;
  margin-top: 20rpx;
  color: #2a372f;
  font-size: 30rpx;
  font-weight: 700;
}
.login-desc,
.empty-desc {
  display: block;
  margin-top: 10rpx;
  color: #7d8b7c;
  font-size: 22rpx;
  line-height: 1.55;
}
.login-panel .primary-button { margin-top: 28rpx; }

.trash-card-title {
  display: block;
  color: #2a372f;
  font-size: 28rpx;
  font-weight: 650;
  line-height: 1.4;
  overflow-wrap: anywhere;
}
.trash-card-meta {
  display: block;
  margin-top: 10rpx;
  color: #849182;
  font-size: 21rpx;
}
.trash-card-warn {
  display: block;
  margin-top: 10rpx;
  color: #a85248;
  font-size: 21rpx;
  line-height: 1.45;
}
.trash-card-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 12rpx;
  margin-top: 22rpx;
}

.primary-button,
.ghost-button {
  display: flex;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
  margin: 0;
  border-radius: 14rpx;
  font-size: 23rpx;
  font-weight: 600;
  line-height: 1.2;
}
.primary-button {
  width: 100%;
  min-height: 78rpx;
  border: 0;
  background: #577d61;
  color: #fff;
}
.primary-button.compact {
  width: auto;
  min-width: 128rpx;
  min-height: 64rpx;
  padding: 0 24rpx;
}
.ghost-button {
  width: auto;
  min-height: 64rpx;
  padding: 0 20rpx;
  border: 0;
  background: transparent;
  color: #6f7f6d;
}
.ghost-button.danger-text { color: #a85248; }
.ghost-button[disabled] { opacity: 0.45; }
.status-title {
  display: block;
  color: #526656;
  font-size: 24rpx;
  font-weight: 650;
}
.status-panel .ghost-button { margin-top: 12rpx; padding: 0; }
.form-error {
  margin: 0 0 16rpx;
  color: #a85248;
  font-size: 22rpx;
}
.primary-button::after,
.ghost-button::after { border: 0; }
</style>
