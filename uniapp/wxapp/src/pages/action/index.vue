<script setup>
import { computed, ref, watch } from 'vue'
import { onLoad } from '@dcloudio/uni-app'
import { coreApi } from '../../lib/core-api.js'
import { createOperationId } from '../../lib/request.js'
import { DRAFT_KEYS, clearDraft, readDraft, resolveFormSaveState, writeDraft } from '../../lib/save-state.js'
import { isTerminalStatus, pairErrorMessage, terminalActionMessage, validateActionPair } from '../../lib/action-form.js'
import DatePickerField from '../../components/DatePickerField.vue'
import SaveStateHint from '../../components/SaveStateHint.vue'

const cardId = ref('')
const card = ref(null)
const content = ref('')
const dueOn = ref('')
const error = ref('')
const busy = ref(false)
const operationId = ref('')
const submittedBody = ref('')
const hasLocalDraft = ref(false)
const sessionExpired = ref(false)
const terminal = computed(() => isTerminalStatus(card.value?.status))
const saveKind = computed(() => resolveFormSaveState({
  hasDraft: hasLocalDraft.value,
  busy: busy.value,
  operationId: operationId.value,
  sessionExpired: sessionExpired.value,
}))

onLoad(async options => {
  cardId.value = options?.id || ''
  const saved = readDraft(DRAFT_KEYS.action)
  if (saved?.card_id === cardId.value) {
    content.value = saved.content || ''
    dueOn.value = saved.due_on || ''
    hasLocalDraft.value = Boolean(saved.content || saved.due_on)
  }
  try {
    card.value = await coreApi.card(cardId.value)
    if (!saved && !isTerminalStatus(card.value.status)) {
      content.value = card.value.current_action?.content || ''
      dueOn.value = card.value.current_action?.due_on || ''
    }
  } catch (problem) {
    error.value = problem.message
    sessionExpired.value = problem?.status === 401 || problem.message === '请先登录'
  }
})

watch([content, dueOn], ([nextContent, nextDue]) => {
  if (!cardId.value || terminal.value) return
  writeDraft(DRAFT_KEYS.action, { card_id: cardId.value, content: nextContent, due_on: nextDue })
  hasLocalDraft.value = Boolean(nextContent?.trim() || nextDue)
})

async function save() {
  if (busy.value || !card.value) return
  if (terminal.value) {
    error.value = terminalActionMessage()
    return
  }
  const pair = validateActionPair(content.value, dueOn.value)
  if (pair === 'PAIR_REQUIRED') {
    error.value = pairErrorMessage(pair)
    return
  }
  busy.value = true
  error.value = ''
  const body = { content: content.value.trim() || null, due_on: dueOn.value || null }
  if (operationId.value && submittedBody.value !== JSON.stringify(body)) {
    busy.value = false
    error.value = '上一次提交结果未确认，请恢复原输入并重试，或查询原操作状态'
    return
  }
  try {
    operationId.value ||= createOperationId()
    submittedBody.value = JSON.stringify(body)
    await coreApi.createAction(cardId.value, card.value.version, body, operationId.value)
    operationId.value = ''
    submittedBody.value = ''
    sessionExpired.value = false
    clearDraft(DRAFT_KEYS.action)
    hasLocalDraft.value = false
    uni.navigateBack()
  } catch (problem) {
    sessionExpired.value = problem?.status === 401
    if (problem?.code === 'ACTION_NOT_ALLOWED_IN_TERMINAL') error.value = terminalActionMessage(problem.code)
    else if (problem?.status === 401) error.value = '登录已过期，请重新登录；当前输入已保留'
    else if (problem?.code === 'VERSION_CONFLICT') error.value = '卡片已变化，请保留输入并刷新后再提交'
    else error.value = problem.message
  } finally {
    busy.value = false
  }
}

async function checkOperation() {
  if (!operationId.value) return
  try {
    const result = await coreApi.operation(operationId.value)
    if (result.status === 'completed') {
      clearDraft(DRAFT_KEYS.action)
      hasLocalDraft.value = false
      uni.navigateBack()
    } else {
      error.value = '原操作仍在确认中，请稍后按原操作 ID 重试'
    }
  } catch (problem) {
    error.value = problem.message
  }
}
</script>

<template>
  <view class="page">
    <view v-if="terminal" class="panel">
      <text class="muted-copy">{{ terminalActionMessage() }}</text>
      <text v-if="card?.current_action" class="hint-text">服务端当前不应保留待处理动作；若仍见旧内容请刷新卡片详情。</text>
      <button class="outline-button" style="margin-top:20rpx" @tap="uni.navigateBack()">返回详情</button>
    </view>

    <template v-else>
      <SaveStateHint :kind="saveKind" :operation-id="operationId" />
      <view class="panel form-grid action-form">
        <view class="form-field">
          <text class="field-label">下一步做什么</text>
          <textarea v-model="content" maxlength="500" placeholder="例如：回复招聘方、准备面试材料" />
        </view>
        <DatePickerField
          v-model="dueOn"
          label="计划日期"
          placeholder="请选择"
          inline
        />
        <view v-if="error" class="form-error">{{ error }}</view>
        <view class="form-actions">
          <button class="danger-link" @tap="content = ''; dueOn = ''">清空</button>
          <button v-if="error && error.includes('登录')" class="outline-button" @tap="uni.navigateTo({url:'/pages/login/index'})">重新登录</button>
          <button v-if="operationId" class="outline-button" @tap="checkOperation">查询原提交状态</button>
          <button class="save-button" :disabled="busy || !card" @tap="save">{{ busy ? '保存中' : '保存' }}</button>
        </view>
      </view>
    </template>
  </view>
</template>

<style scoped>
.action-form {
  position: relative;
  overflow: visible;
}
.action-form :deep(.date-field.inline) {
  width: 100%;
}
.action-form :deep(.date-trigger) {
  width: 0;
  flex: 1 1 auto;
  min-width: 0;
}
.save-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
  width: auto;
  min-height: 44rpx;
  margin: 0;
  padding: 6rpx 28rpx;
  border-radius: 22rpx;
  border: 2rpx solid var(--green);
  background: transparent;
  color: var(--green);
  font-size: 24rpx;
  font-weight: 650;
  line-height: 1.2;
}
.save-button[disabled] {
  opacity: 0.5;
}
</style>
