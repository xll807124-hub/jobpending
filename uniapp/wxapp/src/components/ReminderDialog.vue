<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import Icon from './Icon.vue'
import { hasSession } from '../lib/request.js'
import { isMiniProgram } from '../platform.js'
import { askAndRegisterReminder, reminderApi, reminderErrorText, reminderSessionKey, reminderStatusText } from '../lib/reminder-api.js'

const props = defineProps({ loggedIn: { type: Boolean, default: false } })
const emit = defineEmits(['close'])
const loading = ref(false)
const busy = ref(false)
const reminderState = ref(null)
const message = ref('')
const loadError = ref('')
const registrationPending = ref(null)
const statusText = computed(() => reminderState.value ? reminderStatusText(reminderState.value.daily_status) : '提醒状态暂不可用')
const canSubscribe = computed(() => props.loggedIn && isMiniProgram && reminderState.value?.template_id)

async function load() {
  if (registrationPending.value?.sessionKey !== reminderSessionKey()) registrationPending.value = null
  reminderState.value = null
  loadError.value = ''
  if (!hasSession()) return
  loading.value = true
  try { reminderState.value = await reminderApi.get() }
  catch (problem) { loadError.value = reminderErrorText(problem) }
  finally { loading.value = false }
}

function onKeyDown(event) {
  if (event.key !== 'Escape') return
  event.preventDefault()
  emit('close')
}

onMounted(() => {
  load()
  if (typeof document !== 'undefined') {
    document.addEventListener('keydown', onKeyDown)
    nextTick(() => document.querySelector('.reminder-close')?.focus())
  }
})
onUnmounted(() => {
  if (typeof document !== 'undefined') document.removeEventListener('keydown', onKeyDown)
})
watch(() => props.loggedIn, () => { message.value = ''; load() })

async function subscribeDaily() {
  if (busy.value || !canSubscribe.value) return
  busy.value = true
  message.value = ''
  try {
    const result = await askAndRegisterReminder('daily', reminderState.value.template_id, registrationPending.value || {})
    registrationPending.value = null
    message.value = result.accepted ? '已允许一次事项提醒' : '已取消'
    await load()
  } catch (problem) {
    if (problem.reminderPending) registrationPending.value = { ...problem.reminderPending, sessionKey: reminderSessionKey() }
    message.value = reminderErrorText(problem)
  } finally { busy.value = false }
}

</script>

<template>
  <view class="reminder-backdrop" @tap="emit('close')">
    <view class="reminder-dialog" role="dialog" aria-modal="true" aria-label="订阅消息推送" @tap.stop>
      <view class="reminder-dialog-head">
        <text>订阅消息推送</text>
        <button class="reminder-close" tabindex="0" aria-label="关闭订阅消息推送" @tap="emit('close')"><Icon name="X" :size="18" /></button>
      </view>
      <scroll-view scroll-y class="reminder-dialog-body">
        <view class="reminder-card">
          <view class="reminder-card-head">
            <view class="reminder-icon"><Icon name="Bell" :size="23" /></view>
            <view class="reminder-card-copy">
              <text class="reminder-card-title">每日提醒</text>
              <text class="reminder-card-subtitle">每次允许后，可为一条事项设置 08:00 提醒</text>
            </view>
          </view>
          <view class="reminder-status-row">
            <text class="reminder-status-label">当前状态</text>
            <text class="reminder-status" :class="{ active: reminderState?.daily_status === 'scheduled' }">{{ !loggedIn ? '登录后可查看' : loading ? '正在读取…' : statusText }}</text>
          </view>
          <text v-if="loggedIn && reminderState?.daily_available_credits" class="reminder-note">还可为 {{ reminderState.daily_available_credits }} 条事项设置提醒</text>
          <view v-for="item in reminderState?.daily_allocations || []" :key="item.plan_id" class="reminder-status-row">
            <text class="reminder-status-label">{{ item.day }} · {{ item.title }}</text>
            <text class="reminder-status active">已设置</text>
          </view>
          <text v-if="loggedIn && !loading && !loadError && !reminderState?.template_id" class="reminder-note">提醒暂未开放</text>
          <text v-if="!isMiniProgram" class="reminder-note">请在微信小程序中订阅</text>
          <button v-if="canSubscribe && !loadError" class="reminder-primary" :disabled="busy" @tap="subscribeDaily">{{ busy ? '正在处理…' : registrationPending ? '继续设置提醒' : reminderState?.daily_available_credits ? '再添加一条提醒' : '添加一条提醒' }}</button>
          <button v-if="!loggedIn" class="reminder-primary" @tap="uni.navigateTo({ url: '/pages/login/index' })">前往登录</button>
          <text v-if="message" class="reminder-feedback" role="status">{{ message }}</text>
        </view>

      </scroll-view>
      <view v-if="loadError" class="reminder-dialog-error" role="alert"><text>{{ loadError }}</text></view>
    </view>
  </view>
</template>

<style scoped>
.reminder-backdrop { position: fixed; inset: 0; z-index: 130; display: flex; align-items: center; justify-content: center; box-sizing: border-box; padding: 28rpx; background: #27302088; }
.reminder-dialog { display: flex; flex-direction: column; box-sizing: border-box; width: 100%; max-width: 680rpx; max-height: 84vh; overflow: hidden; border-radius: 28rpx; background: #fffefa; box-shadow: 0 20rpx 70rpx #27302033; }
.reminder-dialog-head { display: flex; flex: 0 0 auto; align-items: center; justify-content: space-between; min-height: 86rpx; padding: 0 28rpx 0 34rpx; border-bottom: 2rpx solid #eef0e8; color: #293d31; font-size: 28rpx; font-weight: 700; }
.reminder-close { display: flex; align-items: center; justify-content: center; width: 60rpx; height: 60rpx; margin: 0; padding: 0; border: 0; background: transparent; color: #70806d; }
.reminder-dialog-body { flex: 1 1 auto; min-height: 0; max-height: 70vh; box-sizing: border-box; padding: 26rpx 30rpx 32rpx; }
.reminder-card, .reminder-guide { box-sizing: border-box; padding: 26rpx; border: 2rpx solid #e2e9df; border-radius: 24rpx; background: #fff; }
.reminder-card-head { display: flex; align-items: center; gap: 16rpx; }
.reminder-icon { display: flex; align-items: center; justify-content: center; flex: 0 0 66rpx; width: 66rpx; height: 66rpx; border-radius: 18rpx; background: #e9f0e6; color: #5f8065; }
.reminder-card-copy { flex: 1; min-width: 0; }
.reminder-card-title { display: block; color: #293b30; font-size: 27rpx; font-weight: 650; }
.reminder-card-subtitle { display: block; margin-top: 6rpx; color: #8a9988; font-size: 20rpx; line-height: 1.45; }
.reminder-status-row { display: flex; align-items: center; justify-content: space-between; gap: 14rpx; margin-top: 26rpx; padding-top: 22rpx; border-top: 2rpx solid #edf0e9; }
.reminder-status-label { min-width: 0; color: #7d8d7d; font-size: 22rpx; overflow-wrap: anywhere; }
.reminder-status { color: #8b978a; font-size: 22rpx; font-weight: 600; text-align: right; }
.reminder-status.active { color: #4f8061; }
.reminder-note, .reminder-feedback { display: block; margin-top: 18rpx; color: #7d8d7d; font-size: 21rpx; line-height: 1.55; }
.reminder-feedback { color: #4f8061; }
.reminder-primary { display: flex; align-items: center; justify-content: center; box-sizing: border-box; width: 100%; min-height: 76rpx; margin: 24rpx 0 0; padding: 14rpx 20rpx; border: 0; border-radius: 16rpx; background: #638773; color: #fff; font-size: 23rpx; font-weight: 650; line-height: 1.3; }
.reminder-primary[disabled] { opacity: .6; }
.reminder-dialog-error { flex: 0 0 auto; margin: 0 30rpx 28rpx; padding: 16rpx 20rpx; border: 2rpx solid #efb4ad; border-radius: 14rpx; background: #fff3f1; color: #b33b34; font-size: 22rpx; line-height: 1.5; }
.reminder-close::after, .reminder-primary::after { border: 0; }
</style>

