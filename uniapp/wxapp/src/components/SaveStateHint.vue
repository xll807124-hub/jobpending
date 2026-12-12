<script setup>
import { computed } from 'vue'
import { describeSaveState } from '../lib/save-state.js'

const props = defineProps({
  kind: { type: String, default: 'idle' },
  operationId: { type: String, default: '' },
})

const text = computed(() => describeSaveState(props.kind))
</script>

<template>
  <view v-if="kind !== 'idle'" class="save-state" :class="kind">
    <text class="save-state__text">{{ text }}</text>
    <text v-if="operationId && (kind === 'processing' || kind === 'session_expired')" class="save-state__id">原操作 ID：{{ operationId }}</text>
  </view>
</template>

<style scoped>
.save-state {
  padding: 20rpx 24rpx;
  border-radius: 16rpx;
  margin-bottom: 20rpx;
  background: #f2f6eb;
  border: 2rpx solid #e4eadc;
}
.save-state__text {
  color: #6d835d;
  font-size: 24rpx;
  line-height: 1.7;
}
.save-state__id {
  display: block;
  color: #5f7454;
  font-size: 22rpx;
  word-break: break-all;
  margin-top: 8rpx;
}
.save-state.local_draft,
.save-state.submitting,
.save-state.processing,
.save-state.session_expired {
  background: #f7f4ea;
  border-color: #ebe4d2;
}
.save-state.local_draft .save-state__text,
.save-state.submitting .save-state__text,
.save-state.processing .save-state__text,
.save-state.session_expired .save-state__text {
  color: #8a7350;
}
.save-state.cloud_saved {
  background: #edf2e8;
  border-color: #d9e4cb;
}
.save-state.cloud_saved .save-state__text {
  color: #5f7a52;
}
</style>
