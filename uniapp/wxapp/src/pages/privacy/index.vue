<script setup>
import { PRIVACY_GUIDE_META, PRIVACY_GUIDE_INTRO, PRIVACY_GUIDE_SECTIONS } from '../../lib/privacy-guide.js'
</script>

<template>
  <view class="page privacy-page">
    <view class="panel privacy-card">
      <text class="privacy-title">候职录用户隐私保护指引</text>
      <text v-for="line in PRIVACY_GUIDE_META" :key="line" class="meta-line">{{ line }}</text>
      <text v-for="line in PRIVACY_GUIDE_INTRO" :key="line" class="privacy-paragraph">{{ line }}</text>
      <view v-for="section in PRIVACY_GUIDE_SECTIONS" :key="section.title" class="privacy-section">
        <text class="panel-title">{{ section.title }}</text>
        <text v-for="paragraph in section.paragraphs" :key="paragraph" class="privacy-paragraph">{{ paragraph }}</text>
      </view>
    </view>
  </view>
</template>

<style scoped>
.privacy-page { padding-bottom: 60rpx; }
.privacy-card { margin-top: 8rpx; }
.privacy-title { display: block; margin-bottom: 28rpx; text-align: center; font-size: 36rpx; line-height: 1.4; font-weight: 700; color: #28392f; }
.meta-line { display: block; margin-bottom: 8rpx; font-size: 25rpx; line-height: 1.7; color: #536458; }
.privacy-section { margin-top: 28rpx; }
.panel-title { display: block; margin-bottom: 12rpx; font-size: 29rpx; font-weight: 600; color: #28392f; }
.privacy-paragraph { display: block; margin-top: 16rpx; font-size: 26rpx; line-height: 1.8; color: #536458; text-indent: 2em; white-space: pre-wrap; overflow-wrap: anywhere; }
</style>
