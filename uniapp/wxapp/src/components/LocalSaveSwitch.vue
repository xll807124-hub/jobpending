<script setup>
const props = defineProps({
  modelValue: { type: Boolean, default: false },
  disabled: { type: Boolean, default: false },
  label: { type: String, default: '保存在本机' },
  showHint: { type: Boolean, default: true },
  hintOn: { type: String, default: '仅当前设备可见，不上传云端' },
  hintOff: { type: String, default: '默认保存到云端（需登录）' },
  compact: { type: Boolean, default: false },
})
const emit = defineEmits(['update:modelValue'])
</script>

<template>
  <view class="local-save-row" :class="{ compact: props.compact }">
    <view class="local-save-copy">
      <text class="local-save-label">{{ props.label }}</text>
      <text v-if="props.showHint && (modelValue ? props.hintOn : props.hintOff)" class="local-save-hint">{{ modelValue ? props.hintOn : props.hintOff }}</text>
    </view>
    <view class="local-save-switch" :class="{ compact: props.compact }">
      <switch
        :checked="modelValue"
        :disabled="disabled"
        color="#577b60"
        @change="emit('update:modelValue', $event.detail.value)"
      />
    </view>
  </view>
</template>

<style scoped>
.local-save-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16rpx;
  margin: 8rpx 0 18rpx;
  padding: 18rpx 20rpx;
  border: 2rpx solid #e8ece5;
  border-radius: 16rpx;
  background: #fbfcf8;
}
.local-save-row.compact {
  margin: 4rpx 0 16rpx;
  padding: 14rpx 18rpx;
}
.local-save-copy { flex: 1; min-width: 0; }
.local-save-label { display: block; color: #425b49; font-size: 24rpx; font-weight: 650; }
.local-save-hint { display: block; margin-top: 6rpx; color: #8a9a88; font-size: 20rpx; line-height: 1.4; }
.local-save-switch {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  justify-content: flex-end;
}
.local-save-switch.compact {
  transform: scale(0.85);
  transform-origin: right center;
}
</style>
