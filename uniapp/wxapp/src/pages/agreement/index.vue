<script setup>
import { SERVICE_AGREEMENT_SECTIONS, SERVICE_AGREEMENT_META, SERVICE_AGREEMENT_INTRO } from '../../lib/service-agreement.js'
</script>

<template>
  <view class="page agreement-page">
    <view class="panel agreement-card">
      <text class="agreement-title">候职录微信小程序用户服务协议</text>
      <text v-for="line in SERVICE_AGREEMENT_META" :key="line" class="meta-line">{{ line }}</text>
      <text v-for="line in SERVICE_AGREEMENT_INTRO" :key="line" class="agreement-paragraph">{{ line }}</text>
      <view v-for="section in SERVICE_AGREEMENT_SECTIONS" :key="section.title" class="agreement-section">
        <text class="panel-title">{{ section.title }}</text>
        <text v-for="paragraph in section.paragraphs" :key="paragraph" class="agreement-paragraph">{{ paragraph }}</text>
      </view>
    </view>
  </view>
</template>

<style scoped>
.agreement-page { padding-bottom: 60rpx; }
.agreement-card { margin-top: 8rpx; }
.agreement-title { display: block; margin-bottom: 28rpx; text-align: center; font-size: 36rpx; line-height: 1.4; font-weight: 700; color: #28392f; }
.meta-line { display: block; margin-bottom: 8rpx; font-size: 25rpx; line-height: 1.7; color: #536458; }
.agreement-section { margin-top: 28rpx; }
.panel-title { display: block; margin-bottom: 12rpx; font-size: 29rpx; font-weight: 600; color: #28392f; }
.agreement-paragraph { display: block; margin-top: 16rpx; font-size: 26rpx; line-height: 1.8; color: #536458; text-indent: 2em; white-space: pre-wrap; overflow-wrap: anywhere; }
</style>
