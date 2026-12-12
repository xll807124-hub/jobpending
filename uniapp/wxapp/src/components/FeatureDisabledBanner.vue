<script setup>
defineProps({
  text: {
    type: String,
    default: '该云端能力暂未开放。可打开「保存在本机」继续记录，或稍后再试。',
  },
})
</script>

<template>
  <view class="feature-disabled-banner" role="status">
    <text>{{ text }}</text>
  </view>
</template>

<style scoped>
.feature-disabled-banner {
  margin: 0 0 18rpx;
  padding: 18rpx 22rpx;
  border-radius: 14rpx;
  background: #eceee9;
  color: #6f7a6e;
  font-size: 22rpx;
  line-height: 1.55;
}
</style>
