<script setup>
import { ref, watch } from 'vue'
import { nowTime } from '../domain.js'

const props = defineProps({ value: { type: String, default: '' } })
const emit = defineEmits(['confirm', 'close'])
const hours = Array.from({ length: 24 }, (_, i) => i)
const minutes = Array.from({ length: 60 }, (_, i) => i)
const wheelValue = ref([0, 0])

watch(() => props.value, value => {
  const [hour, minute] = (value || nowTime()).split(':').map(Number)
  wheelValue.value = [hour || 0, minute || 0]
}, { immediate: true })

function onChange(event) {
  const value = event?.detail?.value
  if (Array.isArray(value) && value.length === 2) wheelValue.value = value
}

function confirm() {
  emit('confirm', wheelValue.value.map(value => String(value).padStart(2, '0')).join(':'))
}
</script>

<template>
  <view class="time-sheet-mask" @tap.stop="emit('close')">
    <view class="time-sheet" role="dialog" aria-modal="true" aria-label="选择时间" @tap.stop>
      <view class="time-sheet-head">
        <button class="time-sheet-cancel" @tap="emit('close')">取消</button>
        <text class="time-sheet-title">选择时间</text>
        <button class="time-sheet-ok" @tap="confirm">完成</button>
      </view>
      <picker-view class="time-wheel" :value="wheelValue" indicator-style="height: 44px; background: rgba(95,128,101,0.12); border: none; border-radius: 10px;" @change="onChange">
        <picker-view-column><view v-for="hour in hours" :key="hour" class="time-wheel-item">{{ hour }}时</view></picker-view-column>
        <picker-view-column><view v-for="minute in minutes" :key="minute" class="time-wheel-item">{{ minute }}分</view></picker-view-column>
      </picker-view>
    </view>
  </view>
</template>

<style scoped>
.time-sheet-mask { position: fixed; inset: 0; z-index: 1000; display: flex; align-items: flex-end; justify-content: center; background: rgba(37,53,28,0.28); }
.time-sheet { box-sizing: border-box; width: 100%; padding-bottom: env(safe-area-inset-bottom); border-radius: 28rpx 28rpx 0 0; background: #fffefa; box-shadow: 0 -16rpx 48rpx #25351c28; }
.time-sheet-head { display: flex; align-items: center; justify-content: space-between; padding: 10rpx 8rpx 6rpx; border-bottom: 2rpx solid #eef0e8; }
.time-sheet-head button { min-width: 120rpx; min-height: 72rpx; margin: 0; padding: 0 24rpx; border: 0; background: transparent; font-size: 28rpx; }
.time-sheet-head button::after { border: 0; }
.time-sheet-cancel { color: #6e7b69; }
.time-sheet-ok { color: #577d61; font-weight: 650; }
.time-sheet-title { color: #34463b; font-size: 30rpx; font-weight: 650; }
.time-wheel { width: 100%; height: 440rpx; background: #fffefa; }
.time-wheel-item { display: flex; align-items: center; justify-content: center; height: 88rpx; color: #34463b; font-size: 34rpx; }
</style>
