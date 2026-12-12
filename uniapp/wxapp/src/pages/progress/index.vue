<script setup>
import { computed, ref, watch } from 'vue'
import { onLoad } from '@dcloudio/uni-app'
import { coreApi } from '../../lib/core-api.js'
import { createOperationId } from '../../lib/request.js'
import { DRAFT_KEYS, clearDraft, readDraft, resolveFormSaveState, writeDraft } from '../../lib/save-state.js'
import { chinaToday, defaultUpdateCurrentStatus, isFutureProgressDate } from '../../lib/progress-form.js'
import DatePickerField from '../../components/DatePickerField.vue'
import OptionSelect from '../../components/OptionSelect.vue'
import SaveStateHint from '../../components/SaveStateHint.vue'
import StatusSelect from '../../components/StatusSelect.vue'
import { STATUS_OPTIONS } from '../../lib/status-labels.js'

const id = ref('')
const cardVersion = ref(0)
const draft = ref({
  occurred_on: chinaToday(),
  kind: 'other',
  stage: 'pending_application',
  note: '',
  update_current_status: defaultUpdateCurrentStatus(chinaToday()),
})
const error = ref('')
const busy = ref(false)
const operationId = ref('')
const submittedBody = ref('')
const hasLocalDraft = ref(false)
const sessionExpired = ref(false)
const futureDateMessage = '进展日期不能晚于今天；未来安排请记为下一动作'
const kinds = [['applied', '投递'], ['contact', '沟通'], ['interview', '面试'], ['feedback', '反馈'], ['closed', '结束'], ['other', '其他']]
const stages = STATUS_OPTIONS
const saveKind = computed(() => resolveFormSaveState({
  hasDraft: hasLocalDraft.value,
  busy: busy.value,
  operationId: operationId.value,
  sessionExpired: sessionExpired.value,
}))

onLoad(async options => {
  id.value = options?.id || ''
  const saved = readDraft(DRAFT_KEYS.progress)
  if (saved?.card_id === id.value) {
    draft.value = { ...draft.value, ...saved.data }
    hasLocalDraft.value = Boolean(saved.data?.note)
  }
  try {
    const card = await coreApi.card(id.value)
    cardVersion.value = card.version
    if (!saved?.data) draft.value.stage = card.status
  } catch (problem) {
    error.value = problem.message
    sessionExpired.value = problem?.status === 401 || problem.message === '请先登录'
  }
})

watch(draft, value => {
  if (!id.value) return
  writeDraft(DRAFT_KEYS.progress, { card_id: id.value, data: value })
  hasLocalDraft.value = Boolean(value.note?.trim())
}, { deep: true })

function setOccurred(date) {
  draft.value.occurred_on = date
  draft.value.update_current_status = defaultUpdateCurrentStatus(date)
  if (error.value === futureDateMessage && !isFutureProgressDate(date)) error.value = ''
}

async function save() {
  if (busy.value) return
  if (!draft.value.occurred_on || !draft.value.note.trim()) { error.value = '请填写日期和进展内容'; return }
  if (isFutureProgressDate(draft.value.occurred_on)) { error.value = futureDateMessage; return }
  busy.value = true
  error.value = ''
  const body = { ...draft.value, note: draft.value.note.trim() }
  if (operationId.value && submittedBody.value !== JSON.stringify(body)) {
    busy.value = false
    error.value = '上一次提交结果未确认，请恢复原输入并重试，或查询原操作状态'
    return
  }
  try {
    operationId.value ||= createOperationId()
    submittedBody.value = JSON.stringify(body)
    await coreApi.addProgress(id.value, cardVersion.value, body, operationId.value)
    operationId.value = ''
    submittedBody.value = ''
    sessionExpired.value = false
    clearDraft(DRAFT_KEYS.progress)
    hasLocalDraft.value = false
    uni.navigateBack()
  } catch (problem) {
    if (problem?.status === 422) {
      operationId.value = ''
      submittedBody.value = ''
    }
    sessionExpired.value = problem?.status === 401
    error.value = problem?.status === 401
      ? '登录已过期，请重新登录；当前输入已保留'
      : problem?.status === 422 && problem?.message === 'Progress date cannot be in the future'
        ? futureDateMessage
      : problem?.code === 'VERSION_CONFLICT'
        ? '卡片版本已变化，请保留内容并核对最新状态'
        : problem.message
  } finally {
    busy.value = false
  }
}

async function checkOperation() {
  if (!operationId.value) return
  try {
    const result = await coreApi.operation(operationId.value)
    if (result.status === 'completed') {
      clearDraft(DRAFT_KEYS.progress)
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
    <SaveStateHint :kind="saveKind" :operation-id="operationId" />

    <view class="panel form-grid progress-form">
      <DatePickerField
        class="inline-date"
        :model-value="draft.occurred_on"
        label="发生日期"
        inline
        floating
        compact
        disable-future
        placeholder="请选择日期"
        @update:model-value="setOccurred"
      />
      <text v-if="isFutureProgressDate(draft.occurred_on)" class="future-date-hint">已选日期晚于上海时间今天，请重新选择</text>
      <view class="form-field form-field-inline">
        <text class="field-label">进展类型</text>
        <OptionSelect class="field-select" v-model="draft.kind" :options="kinds" aria-label="进展类型" />
      </view>
      <view class="form-field form-field-inline">
        <text class="field-label">当时阶段</text>
        <StatusSelect class="field-select" v-model="draft.stage" :options="stages" aria-label="当时阶段" />
      </view>
      <view class="form-field">
        <text class="field-label">进展或结果 *</text>
        <textarea v-model="draft.note" maxlength="5000" placeholder="例如：收到面试通知，约定下周二沟通" />
      </view>
      <view class="form-field status-toggle">
        <text class="field-label">同时更新当前状态</text>
        <view class="compact-switch-wrap">
          <switch
            class="compact-switch"
            :checked="draft.update_current_status"
            @change="draft.update_current_status = $event.detail.value"
            color="#577b60"
          />
        </view>
      </view>
      <view v-if="error" class="form-error">{{ error }}</view>
      <view class="form-actions progress-actions">
        <button v-if="error && error.includes('登录')" class="outline-button" @tap="uni.navigateTo({url:'/pages/login/index'})">重新登录</button>
        <button v-if="operationId" class="outline-button" @tap="checkOperation">查询原提交状态</button>
        <button class="progress-save-button" :disabled="busy" @tap="save">{{ busy ? '保存中' : '保存' }}</button>
      </view>
    </view>
  </view>
</template>

<style scoped>
.progress-form {
  position: relative;
  overflow: visible;
}
.progress-form .form-field {
  gap: 16rpx;
}
.progress-form .form-field .field-label {
  margin-bottom: 0;
  color: #4f6657;
  font-weight: 600;
}
.progress-form .form-field-inline {
  position: relative;
  flex-direction: row;
  align-items: center;
  gap: 20rpx;
  overflow: visible;
}
.progress-form .form-field-inline .field-label {
  flex: 0 0 auto;
  width: 140rpx;
  line-height: 1.3;
}
.progress-form .form-field-inline .field-select {
  flex: 1 1 auto;
  width: 0;
  min-width: 0;
}
.progress-form .inline-date {
  position: relative;
  z-index: 1;
  display: block;
  width: 100%;
  margin: 0;
}
.progress-form .inline-date.is-open {
  z-index: 60;
}
.progress-form .inline-date :deep(.date-trigger) {
  min-height: 75rpx;
}
.progress-form .inline-date :deep(.calendar.floating) {
  width: 100%;
  left: 0;
  right: 0;
}
.future-date-hint {
  display: block;
  color: #a3544d;
  font-size: 22rpx;
  line-height: 1.45;
}
.status-toggle {
  flex-direction: row;
  align-items: center;
  gap: 8rpx;
}
.status-toggle .field-label {
  margin-bottom: 0;
  flex: none;
  line-height: 1.2;
}
.compact-switch-wrap {
  width: 58rpx;
  height: 32rpx;
  display: flex;
  align-items: center;
  overflow: visible;
}
.compact-switch {
  transform: scale(0.58);
  transform-origin: left center;
}
.progress-actions {
  justify-content: center;
  flex-direction: column;
  align-items: center;
}
.progress-save-button {
  width: 80vw;
  min-height: 88rpx;
  margin: 0;
  padding: 20rpx 36rpx;
  border: 2rpx solid var(--green);
  border-radius: 28rpx;
  background: transparent;
  color: var(--green);
  font-size: 28rpx;
  font-weight: 650;
  display: flex;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
}
.progress-save-button[disabled] {
  opacity: 0.55;
}
</style>
