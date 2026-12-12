<script setup>
import { computed, ref, watch } from 'vue'
import { coreApi } from '../lib/core-api.js'
import { createOperationId } from '../lib/request.js'
import { resolveFormSaveState } from '../lib/save-state.js'
import { isValidSalaryInput, sanitizeSalaryInput } from '../lib/salary-input.js'
import SaveStateHint from './SaveStateHint.vue'
import DatePickerField from './DatePickerField.vue'
import StatusSelect from './StatusSelect.vue'
import Icon from './Icon.vue'

const props = defineProps({
  cardId: { type: String, required: true },
})
const emit = defineEmits(['close', 'saved'])

const empty = { title: '', source: '', company: '', role: '', url: '', discovered_on: '', applied_on: '', location: '', salary: '', resume_version: '', material: '', status: 'pending_application', note: '' }
const version = ref(0)
const draft = ref({ ...empty })
const error = ref('')
const busy = ref(false)
const loading = ref(true)
const operationId = ref('')
const submittedBody = ref('')
const sessionExpired = ref(false)
const salaryKey = ref(0)
const saveKind = computed(() => resolveFormSaveState({
  hasDraft: false,
  busy: busy.value,
  operationId: operationId.value,
  sessionExpired: sessionExpired.value,
}))

async function load() {
  loading.value = true
  error.value = ''
  try {
    const card = await coreApi.card(props.cardId)
    version.value = card.version
    draft.value = { ...empty }
    for (const key of Object.keys(empty)) draft.value[key] = card[key] ?? ''
    draft.value.salary = sanitizeSalaryInput(draft.value.salary)
  } catch (problem) {
    error.value = problem.message
    sessionExpired.value = problem?.status === 401 || problem.message === '请先登录'
  } finally {
    loading.value = false
  }
}

watch(() => props.cardId, () => { if (props.cardId) load() }, { immediate: true })

function close() {
  if (busy.value) return
  if (operationId.value) { error.value = '提交结果尚未确认，请先查询原提交状态'; return }
  emit('close')
}

function onSalaryInput(event) {
  const next = sanitizeSalaryInput(event.detail?.value ?? '')
  if (next !== draft.value.salary) draft.value.salary = next
  else if (String(event.detail?.value ?? '') !== next) salaryKey.value += 1
}

async function save() {
  if (busy.value || !props.cardId || !version.value) return
  if (!draft.value.title.trim() || !draft.value.source.trim()) { error.value = '标题和投递方式必须填写'; return }
  if (draft.value.url.trim() && !/^https?:\/\//i.test(draft.value.url.trim())) { error.value = '岗位链接只支持 HTTP 或 HTTPS'; return }
  if (!isValidSalaryInput(draft.value.salary)) { error.value = '薪资范围只能填写数字和符号“-”“k”'; return }
  const body = {
    title: draft.value.title.trim(),
    source: draft.value.source.trim(),
    company: draft.value.company.trim() || null,
    role: draft.value.role.trim() || null,
    location: draft.value.location.trim() || null,
    salary: draft.value.salary.trim() || null,
    resume_version: draft.value.resume_version.trim() || null,
    material: draft.value.material.trim() || null,
    url: draft.value.url.trim() || null,
    applied_on: draft.value.applied_on || null,
    note: draft.value.note || null,
    status: draft.value.status,
    ...(draft.value.discovered_on ? { discovered_on: draft.value.discovered_on } : {}),
  }
  if (operationId.value && submittedBody.value !== JSON.stringify(body)) {
    error.value = '上一次提交结果未确认，请恢复原输入并重试，或查询原操作状态'
    return
  }
  busy.value = true
  error.value = ''
  try {
    operationId.value ||= createOperationId()
    submittedBody.value = JSON.stringify(body)
    await coreApi.editCard(props.cardId, version.value, body, operationId.value)
    operationId.value = ''
    submittedBody.value = ''
    sessionExpired.value = false
    emit('saved')
  } catch (problem) {
    sessionExpired.value = problem?.status === 401
    error.value = problem?.status === 401
      ? '登录已过期，请重新登录；当前输入已保留'
      : problem?.code === 'VERSION_CONFLICT'
        ? '卡片已在别处修改，请保留输入并核对最新内容'
        : problem.message
  } finally {
    busy.value = false
  }
}

async function checkOperation() {
  if (!operationId.value || busy.value) return
  busy.value = true
  try {
    const result = await coreApi.operation(operationId.value)
    if (result.status === 'completed') {
      operationId.value = ''
      submittedBody.value = ''
      emit('saved')
    } else {
      error.value = '原操作仍在确认中，请稍后按原操作 ID 重试'
    }
  } catch (problem) {
    error.value = problem.message
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <view class="edit-overlay" @tap.self="close">
    <view class="edit-dialog" role="dialog" aria-modal="true" aria-label="编辑投递卡" @tap.stop>
      <view class="edit-header">
        <text>编辑投递卡</text>
        <button aria-label="关闭弹窗" :disabled="busy" @tap="close"><Icon name="X" :size="19" /></button>
      </view>
      <scroll-view scroll-y class="edit-body">
        <view class="edit-fields">
          <SaveStateHint :kind="saveKind" :operation-id="operationId" />
          <text v-if="loading" class="hint-text">正在读取投递卡…</text>
          <template v-else>
            <view class="form-field form-field-inline"><text class="field-label">标题 *</text><input v-model="draft.title" maxlength="120" placeholder="例如：有光科技 · 产品设计师" /></view>
            <view class="form-field form-field-inline"><text class="field-label">投递方式 *</text><input v-model="draft.source" maxlength="80" placeholder="请填写投递方式" /></view>
            <view class="form-field form-field-inline"><text class="field-label">公司</text><input v-model="draft.company" maxlength="120" /></view>
            <view class="form-field form-field-inline"><text class="field-label">岗位</text><input v-model="draft.role" maxlength="120" /></view>
            <view class="form-field form-field-inline"><text class="field-label">地点</text><input v-model="draft.location" maxlength="120" /></view>
            <view class="form-field form-field-inline"><text class="field-label">薪资范围</text><input :key="salaryKey" :value="draft.salary" :controlled="true" maxlength="120" placeholder="例如：10-15k" @input="onSalaryInput" /></view>
            <view class="form-field form-field-inline"><text class="field-label">简历版本</text><input v-model="draft.resume_version" maxlength="120" /></view>
            <view class="form-field form-field-inline"><text class="field-label">岗位链接</text><input v-model="draft.url" maxlength="2048" placeholder="https://" /></view>
            <DatePickerField
              v-model="draft.applied_on"
              class="inline-date"
              label="投递日期"
              inline
              floating
              compact
              placeholder="请选择投递日期"
            />
            <view class="form-field form-field-inline">
              <text class="field-label">当前状态</text>
              <StatusSelect class="status-field" v-model="draft.status" />
            </view>
            <text v-if="draft.status === 'applied' && !draft.applied_on" class="hint-text">已投递但未填投递日期，可保存；建议稍后补充实际日期。</text>
            <view class="form-field form-field-stack"><text class="field-label">面试材料</text><textarea v-model="draft.material" maxlength="5000" /></view>
            <view class="form-field form-field-stack"><text class="field-label">备注</text><textarea v-model="draft.note" maxlength="5000" /></view>
          </template>
          <view v-if="error" class="form-error" role="alert">{{ error }}</view>
          <button v-if="error.includes('登录')" class="outline-button edit-extra" @tap="uni.navigateTo({url:'/pages/login/index'})">重新登录</button>
          <button v-if="operationId" class="outline-button edit-extra" :disabled="busy" @tap="checkOperation">查询原提交状态</button>
        </view>
      </scroll-view>
      <view class="edit-footer">
        <button class="edit-cancel" :disabled="busy" @tap="close">取消</button>
        <button class="edit-save" :disabled="busy || loading || !version" @tap="save">{{ busy ? '保存中…' : '保存' }}</button>
      </view>
    </view>
  </view>
</template>

<style scoped>
.edit-overlay{position:fixed;inset:0;z-index:10000;display:flex;align-items:center;justify-content:center;box-sizing:border-box;padding:24rpx;background:#27302050;backdrop-filter:blur(3px)}
.edit-dialog{display:flex;flex-direction:column;width:100%;max-width:1000rpx;height:100%;overflow:hidden;border:2rpx solid #e5e9dc;border-radius:28rpx;background:#fffefa;box-shadow:0 20rpx 80rpx #25351c22}
.edit-header,.edit-footer{flex:0 0 auto;display:flex;align-items:center;justify-content:space-between;background:#fffefa}
.edit-header{padding:26rpx 34rpx;border-bottom:2rpx solid #edf0e4;color:#293a30;font-size:32rpx;font-weight:700}
.edit-header button{display:flex;align-items:center;justify-content:center;width:56rpx;height:56rpx;margin:0;padding:0;border:0;background:transparent}
.edit-body{flex:1 1 auto;height:0;min-height:0}
.edit-fields{display:flex;flex-direction:column;gap:28rpx;padding:38rpx 34rpx 58rpx;overflow:visible}
.edit-fields .form-field{gap:16rpx}
.edit-fields .form-field .field-label{margin-bottom:0;color:#4f6657;font-weight:600}
.edit-fields .form-field-inline{position:relative;flex-direction:row;align-items:center;gap:20rpx;overflow:visible}
.edit-fields .form-field-inline .field-label{flex:0 0 auto;width:140rpx;line-height:1.3}
.edit-fields .form-field-inline input,.edit-fields .form-field-inline .status-field{flex:1 1 auto;width:0;min-width:0}
.edit-fields .form-field-inline input{min-height:75rpx;padding:14rpx 20rpx;border-color:#dfe6dc;border-radius:16rpx;font-size:26rpx;line-height:1.35}
.edit-fields .inline-date{position:relative;z-index:1;display:block;width:100%;margin:0}
.edit-fields .inline-date.is-open{z-index:60}
.edit-fields .inline-date :deep(.date-trigger){min-height:75rpx}
.edit-fields .inline-date :deep(.calendar.floating){width:100%;left:0;right:0}
.edit-fields .form-field-stack input,.edit-fields .form-field-stack textarea{border-color:#dfe6dc;border-radius:18rpx}
.edit-fields textarea{height:150rpx}
.edit-footer{gap:24rpx;padding:20rpx 34rpx max(20rpx, env(safe-area-inset-bottom));border-top:2rpx solid #edf0e4}
.edit-footer button{display:flex;align-items:center;justify-content:center;flex:0 1 44%;box-sizing:border-box;min-height:88rpx;margin:0;padding:0 12rpx;border-radius:16rpx;font-size:26rpx;font-weight:600;line-height:1.4;text-align:center}
.edit-cancel{border:2rpx solid #dfe5d7;background:#f5f7f1;color:#5f755f}
.edit-save{border:2rpx solid #577b60;background:#577b60;color:#fff}
.edit-extra{margin:12rpx 0}
.edit-header button::after,.edit-footer button::after{border:0}
</style>
