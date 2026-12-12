<script setup>
import { computed, ref } from 'vue'
import Icon from '../../components/Icon.vue'

const query = ref('')
const tools = [
  { id: 'cards', title: '求职进度本', desc: '每一次投递，都有迹可循', icon: 'ToolBriefcase', url: '/pages/cards/index', mode: 'navigate' },
  { id: 'interviews', title: '面试复盘本', desc: '把这次经验，留给下一次', icon: 'MessagesSquare', url: '/pages/interviews/index', mode: 'navigate' },
  { id: 'stories', title: '职业经历素材库', desc: '整理那些做得不错的事', icon: 'Layers3', url: '/pages/stories/index', mode: 'navigate' },
  { id: 'skills', title: '技能提升计划', desc: '想学的东西，慢慢来', icon: 'BookOpen', url: '/pages/skills/index', mode: 'navigate' },
  { id: 'followups', title: '待跟进计划', desc: '把下一步安排得更从容', icon: 'CalendarDays', url: '/pages/followups/index', mode: 'tab' },
  { id: 'data', title: '数据管理', desc: '备份记录，打开回收站', icon: 'Data', url: '/pages/data/index', mode: 'navigate' },
]
const lifeTools = [
  { id: 'plan', title: '每日生活计划', desc: '先做好今天的几件小事', icon: 'ToolTodo', url: '/pages/life/index?tool=plan', mode: 'navigate' },
  { id: 'habit', title: '健康习惯打卡', desc: '照顾身体，也照顾节奏', icon: 'ToolHeart', url: '/pages/life/index?tool=habit', mode: 'navigate' },
  { id: 'mood', title: '心情记录本', desc: '给今天的心情留个位置', icon: 'ToolMood', url: '/pages/life/index?tool=mood', mode: 'navigate' },
]
const visibleTools = computed(() => tools.filter(tool => `${tool.title}${tool.desc}`.includes(query.value.trim())))
const visibleLifeTools = computed(() => lifeTools.filter(tool => `${tool.title}${tool.desc}`.includes(query.value.trim())))

function openTool(tool) {
  if (tool.mode === 'tab') uni.switchTab({ url: tool.url })
  else uni.navigateTo({ url: tool.url })
}
</script>

<template>
  <view class="page toolbox-page">
    <view class="toolbox-intro">
      <text class="toolbox-eyebrow">为每一步准备的小工具</text>
      <text class="toolbox-title">把求职的事，一点点理顺</text>
    </view>
    <view class="toolbox-search">
      <Icon name="Search" :size="20" />
      <input v-model="query" aria-label="搜索工具" placeholder="找一个需要的小工具" confirm-type="search" />
    </view>
    <view v-if="visibleTools.length" class="toolbox-group-head"><view class="toolbox-group-icon"><Icon name="ToolBriefcase" :size="20" /></view><view><text class="toolbox-group-title">求职与记录</text><text class="toolbox-group-desc">从投递到下一步，都有地方安放</text></view></view>
    <view v-if="visibleTools.length" class="toolbox-grid">
      <button v-for="tool in visibleTools" :key="tool.id" class="toolbox-tile" @tap="openTool(tool)">
        <view class="toolbox-tile-icon"><Icon :name="tool.icon" :size="22" /></view>
        <text class="toolbox-tile-title">{{ tool.title }}</text>
        <text class="toolbox-tile-desc">{{ tool.desc }}</text>
        <text class="toolbox-tile-action">打开工具 ›</text>
      </button>
    </view>
    <view v-if="visibleLifeTools.length" class="toolbox-group-head"><view class="toolbox-group-icon life"><Icon name="ToolHeart" :size="20" /></view><view><text class="toolbox-group-title">健康与生活管理</text><text class="toolbox-group-desc">日子是自己的，按自己的节奏来</text></view></view>
    <view v-if="visibleLifeTools.length" class="toolbox-grid">
      <button v-for="tool in visibleLifeTools" :key="tool.id" class="toolbox-tile" @tap="openTool(tool)">
        <view class="toolbox-tile-icon life"><Icon :name="tool.icon" :size="22" /></view>
        <text class="toolbox-tile-title">{{ tool.title }}</text>
        <text class="toolbox-tile-desc">{{ tool.desc }}</text>
        <text class="toolbox-tile-action">打开工具 ›</text>
      </button>
    </view>
    <view v-if="!visibleTools.length && !visibleLifeTools.length" class="toolbox-empty"><text>没有找到相关工具</text><button @tap="query = ''">清空搜索</button></view>
  </view>
</template>

<style scoped>
.toolbox-page { padding-top: 16rpx; background: #f8f7f3; }
.toolbox-intro { padding: 12rpx 0 24rpx; }
.toolbox-eyebrow { display: block; color: #8b9b85; font-size: 21rpx; letter-spacing: 2rpx; }
.toolbox-title { display: block; margin-top: 16rpx; color: #293a30; font-size: 38rpx; font-weight: 700; line-height: 1.35; }
.toolbox-search { display: flex; align-items: center; gap: 16rpx; min-height: 88rpx; padding: 0 24rpx; border: 2rpx solid #e2e8dc; border-radius: 20rpx; background: #fff; color: #839880; }
.toolbox-search input { flex: 1; min-width: 0; font-size: 24rpx; color: #293a30; }
.toolbox-group-head { display: flex; align-items: center; gap: 16rpx; margin: 42rpx 0 22rpx; }
.toolbox-group-icon, .toolbox-tile-icon { display: flex; align-items: center; justify-content: center; flex: 0 0 auto; background: #eaf0e7; color: #648268; }
.toolbox-group-icon { width: 64rpx; height: 64rpx; border-radius: 17rpx; }
.toolbox-group-icon.life, .toolbox-tile-icon.life { background: #f1eef6; color: #9b86b4; }
.toolbox-group-icon.life text, .toolbox-tile-icon.life text { font-size: 48rpx; line-height: 1; }
.toolbox-group-title { display: block; color: #293a30; font-size: 27rpx; font-weight: 700; }
.toolbox-group-desc { display: block; margin-top: 5rpx; color: #899b88; font-size: 20rpx; }
.toolbox-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 18rpx; }
.toolbox-tile { display: flex; flex-direction: column; align-items: flex-start; box-sizing: border-box; min-width: 0; min-height: 280rpx; margin: 0; padding: 25rpx; border: 2rpx solid #e8ece5; border-radius: 26rpx; background: #fff; text-align: left; }
.toolbox-tile-icon { width: 72rpx; height: 72rpx; border-radius: 20rpx; }
.toolbox-tile-title { display: block; margin-top: 20rpx; color: #293a30; font-size: 25rpx; font-weight: 700; }
.toolbox-tile-desc { display: block; margin-top: 9rpx; color: #839181; font-size: 21rpx; line-height: 1.45; overflow-wrap: anywhere; }
.toolbox-tile-action { display: block; margin-top: auto; padding-top: 22rpx; color: #648268; font-size: 21rpx; }
.toolbox-empty { padding: 48rpx 0; text-align: center; color: #879787; font-size: 24rpx; }
.toolbox-empty button { width: auto; margin: 18rpx auto 0; border: 0; background: transparent; color: #4f8061; font-size: 24rpx; }
.toolbox-tile::after, .toolbox-empty button::after { border: 0; }
</style>
