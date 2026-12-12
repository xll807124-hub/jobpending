<script setup>
import { ref } from 'vue'
import { onShow, onHide } from '@dcloudio/uni-app'
import Icon from '../../components/Icon.vue'
import { m3, createOperationId, hasSession } from '../../lib/request.js'
import {
  canSubmitDispute,
  canSubmitSupportingMaterial,
  disputeBlockedReason,
  disputeErrorMessage,
  disputeStatusBanner,
  isDisputeProcessing,
  normalizeNotices,
  shouldClearDisputeOperationId,
  validateDisputeReason,
  validateSupportingMaterial,
} from '../../lib/recovery-ui.js'

const notices = ref([])
const currentCase = ref(null)
const reason = ref('')
const error = ref('')
const busy = ref(false)
const loggedIn = ref(false)
const operation = ref(null)
const disputeOperationId = ref('')
const submittedReason = ref('')
const supportContent = ref('')
const supportOperationId = ref('')
const submittedSupport = ref('')
const supportOperation = ref(null)

function message(problem) {
  error.value = disputeErrorMessage(problem)
}

async function load() {
  if (!hasSession()) {
    loggedIn.value = false
    notices.value = []
    currentCase.value = null
    error.value = '请先登录'
    return
  }
  loggedIn.value = true
  error.value = ''
  try {
    notices.value = normalizeNotices(await m3.notices())
  } catch (problem) {
    notices.value = []
    currentCase.value = null
    message(problem)
  }
}

async function openCase(caseId) {
  if (!hasSession()) {
    error.value = '请先登录'
    return
  }
  error.value = ''
  currentCase.value = null
  operation.value = null
  reason.value = ''
  disputeOperationId.value = ''
  submittedReason.value = ''
  supportContent.value = ''
  supportOperationId.value = ''
  submittedSupport.value = ''
  supportOperation.value = null
  try {
    currentCase.value = await m3.recoveryCase(caseId)
  } catch (problem) {
    message(problem)
  }
}

function disputeAllowed(item) {
  return canSubmitDispute(item, { pendingOperationId: disputeOperationId.value })
}

async function submit() {
  if (!currentCase.value || busy.value) return
  const checked = validateDisputeReason(reason.value)
  if (!checked.ok) {
    error.value = checked.error
    return
  }
  if (disputeOperationId.value && submittedReason.value !== checked.reason) {
    error.value = '上次提交仍待确认，请保留原理由并查询原操作状态'
    return
  }
  if (!disputeOperationId.value && !canSubmitDispute(currentCase.value)) {
    error.value = disputeBlockedReason(currentCase.value) || error.value
    return
  }
  busy.value = true
  error.value = ''
  try {
    disputeOperationId.value ||= createOperationId()
    submittedReason.value = checked.reason
    const result = await m3.submitDispute(currentCase.value.id, checked.reason, disputeOperationId.value)
    if (result.httpStatus === 202 || isDisputeProcessing(result.status)) {
      // 202 processing is not approval; keep Operation-Id and poll.
      operation.value = result
      currentCase.value = await m3.recoveryCase(currentCase.value.id)
    } else {
      currentCase.value = result
      operation.value = { id: disputeOperationId.value, status: 'completed' }
      disputeOperationId.value = ''
      submittedReason.value = ''
      reason.value = ''
    }
  } catch (problem) {
    if (shouldClearDisputeOperationId(problem?.code)) {
      disputeOperationId.value = ''
      submittedReason.value = ''
    }
    message(problem)
  } finally {
    busy.value = false
  }
}

async function refreshOperation() {
  if (!disputeOperationId.value || busy.value) return
  busy.value = true
  error.value = ''
  try {
    operation.value = await m3.operation(disputeOperationId.value)
    if (operation.value.status === 'completed') {
      currentCase.value = operation.value.result || await m3.recoveryCase(currentCase.value.id)
      disputeOperationId.value = ''
      submittedReason.value = ''
      reason.value = ''
    } else if (operation.value.status === 'recovery_blocked') {
      error.value = disputeStatusBanner('recovery_blocked')
    }
  } catch (problem) {
    message(problem)
  } finally {
    busy.value = false
  }
}

async function submitSupport() {
  if (!currentCase.value || busy.value) return
  const checked = validateSupportingMaterial(supportContent.value)
  if (!checked.ok) { error.value = checked.error; return }
  if (supportOperationId.value && submittedSupport.value !== checked.content) {
    error.value = '上次提交仍待确认，请保留原内容并查询原操作状态'
    return
  }
  if (!supportOperationId.value && !canSubmitSupportingMaterial(currentCase.value)) return
  busy.value = true
  error.value = ''
  try {
    supportOperationId.value ||= createOperationId()
    submittedSupport.value = checked.content
    const result = await m3.submitSupportingMaterial(currentCase.value.id, checked.content, supportOperationId.value)
    if (result.httpStatus === 202 || isDisputeProcessing(result.status)) {
      supportOperation.value = result
      currentCase.value = await m3.recoveryCase(currentCase.value.id)
    } else {
      currentCase.value = result
      supportOperation.value = { id: supportOperationId.value, status: 'completed' }
      supportOperationId.value = ''
      submittedSupport.value = ''
      supportContent.value = ''
    }
  } catch (problem) {
    if (shouldClearDisputeOperationId(problem?.code)) {
      supportOperationId.value = ''
      submittedSupport.value = ''
    }
    message(problem)
  } finally { busy.value = false }
}

async function refreshSupportOperation() {
  if (!supportOperationId.value || busy.value) return
  busy.value = true
  error.value = ''
  try {
    supportOperation.value = await m3.operation(supportOperationId.value)
    if (supportOperation.value.status === 'completed') {
      currentCase.value = await m3.recoveryCase(currentCase.value.id)
      supportOperationId.value = ''
      submittedSupport.value = ''
      supportContent.value = ''
    }
  } catch (problem) { message(problem) }
  finally { busy.value = false }
}

onShow(load)

onHide(() => {
  notices.value = []
  currentCase.value = null
  operation.value = null
  supportOperation.value = null
  error.value = ''
})
</script>

<template>
  <view class="page">
    <view class="page-heading recovery-heading">
      <text class="title">站内信</text>
      <button
        v-if="loggedIn && error !== '请先登录'"
        class="recovery-refresh"
        aria-label="刷新站内信"
        :disabled="busy"
        @tap="load"
      >
        <Icon name="Refresh" :size="20" />
      </button>
    </view>

    <view v-if="!loggedIn || error === '请先登录'" class="panel login-gate">
      <text class="muted-copy">登录后可查看与你的记录有关的站内信。</text>
      <view class="form-actions" style="justify-content:flex-start;margin-top:24rpx">
        <button class="primary-button" @tap="uni.navigateTo({url:'/pages/login/index'})">去登录</button>
      </view>
    </view>

    <template v-else>
      <view v-if="error && error !== '请先登录'" class="form-error">{{ error }}</view>
      <text v-if="!notices.length" class="empty-inline">暂无站内信。</text>

      <view v-for="notice in notices" :key="notice.id" class="panel">
        <text class="muted-copy">{{ notice.message }}</text>
        <text class="hint-text" style="margin-top:12rpx">发送时间：{{ notice.created_at }}</text>
        <text v-if="notice.notice_type" class="hint-text">类型：{{ notice.notice_type }}</text>
        <button class="outline-button" style="margin-top:20rpx" @tap="openCase(notice.case_id)">查看详情</button>
      </view>

      <view v-if="currentCase" class="panel form-grid">
        <text class="section-title">处理进展：{{ currentCase.status }}</text>
        <text class="muted-copy">{{ currentCase.summary }}</text>
        <text v-if="currentCase.recovery_blocked" class="hint-text">安全隔离中：恢复与异议可能需人工核查，相关记录暂不进入普通投递卡页。</text>
        <text v-if="currentCase.body_recovered" class="hint-text">原正文已从可用备份恢复。</text>
        <text v-if="currentCase.effective_restore_expires_at" class="hint-text">有效恢复期限：{{ currentCase.effective_restore_expires_at }}</text>
        <text v-if="currentCase.dispute_deadline_at" class="hint-text">异议截止：{{ currentCase.dispute_deadline_at }}</text>
        <template v-if="canSubmitSupportingMaterial(currentCase, supportOperationId)">
          <view class="form-field">
            <text class="field-label">补充材料</text>
            <textarea v-model="supportContent" maxlength="2000" placeholder="填写支持材料，提交后不可重复提交" />
          </view>
          <button class="primary-button" :disabled="busy || !supportContent.trim()" @tap="submitSupport">提交补充材料</button>
        </template>
        <template v-if="disputeAllowed(currentCase)">
          <view class="form-field">
            <text class="field-label">异议理由</text>
            <textarea v-model="reason" maxlength="2000" placeholder="填写一次异议理由" />
          </view>
          <button class="primary-button" :disabled="busy || !reason.trim()" @tap="submit">提交异议</button>
        </template>
        <text v-else class="hint-text">{{ disputeBlockedReason(currentCase, { pendingOperationId: disputeOperationId }) }}</text>
      </view>

      <view v-if="operation" class="confirm-panel">
        <text class="muted-copy">异议操作状态：{{ operation.status }}</text>
        <text class="hint-text">{{ disputeStatusBanner(operation.status) }}</text>
        <text v-if="disputeOperationId" class="hint-text">原操作 ID：{{ disputeOperationId }}</text>
        <view class="confirm-actions">
          <button v-if="disputeOperationId" class="outline-button" :disabled="busy" @tap="refreshOperation">查询原操作状态</button>
          <button v-if="disputeOperationId && submittedReason" class="primary-button" :disabled="busy" @tap="submit">按原内容重试</button>
        </view>
      </view>
      <view v-if="supportOperation" class="confirm-panel">
        <text class="muted-copy">补充材料操作状态：{{ supportOperation.status }}</text>
        <text class="hint-text">{{ supportOperation.status === 'completed' ? '安全事件已确认，请以处理进展为准' : '安全事件确认中，暂不视为完成' }}</text>
        <view v-if="supportOperationId" class="confirm-actions">
          <button class="outline-button" :disabled="busy" @tap="refreshSupportOperation">查询原操作状态</button>
          <button class="primary-button" :disabled="busy" @tap="submitSupport">按原内容重试</button>
        </view>
      </view>
    </template>
  </view>
</template>

<style scoped>
.recovery-heading {
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
  gap: 16rpx;
  width: 100%;
}
.recovery-heading .title {
  flex: 1 1 auto;
  min-width: 0;
}
.recovery-refresh {
  display: flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
  width: 64rpx;
  height: 64rpx;
  margin: 0;
  padding: 0;
  border: 0;
  background: transparent;
  background-color: transparent;
}
.recovery-refresh[disabled] {
  opacity: 0.45;
}
.recovery-refresh::after {
  border: 0;
}
</style>
