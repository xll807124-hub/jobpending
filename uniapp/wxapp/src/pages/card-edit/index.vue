<script setup>
import { onLoad } from '@dcloudio/uni-app'

onLoad(options => {
  const id = options?.id ? encodeURIComponent(options.id) : ''
  const url = id ? `/pages/cards/index?id=${id}` : '/pages/cards/index?create=1'
  uni.redirectTo({ url })
})
</script>

<template>
  <view class="page"><text class="hint-text">正在打开投递卡…</text></view>
</template>
