<script setup>
import { computed } from 'vue'

const props = defineProps({
  name: { type: String, default: 'Sprout' },
  size: { type: [Number, String], default: 20 },
})

// 以 iconfont 本地图标为主；未选入的装饰符号保留文字回退。
const assets = {
  Home: '/static/icons/tab/home-active.png',
  BriefcaseBusiness: '/static/icons/tab/briefcase-active.png',
  ToolBriefcase: '/static/icons/toolbox/briefcase.png',
  ToolGrid: '/static/icons/tab/toolbox-active.png',
  HomeBriefcaseBusiness: '/static/icons/home-briefcase-business.png',
  HomeNewThisWeek: '/static/icons/home-new-this-week.png',
  HomeUpdatedThisWeek: '/static/icons/home-updated-this-week.png',
  HabitHeartHandshake: '/static/icons/habit-heart-handshake.png',
  HabitPencil: '/static/icons/habit-pencil.png',
  CalendarDays: '/static/icons/tab/calendar-active.png',
  UserRound: '/static/icons/tab/user-active.png',
  Plus: '/static/icons/iconfont/plus-active.png',
  Search: '/static/icons/iconfont/search-active.png',
  Pencil: '/static/icons/iconfont/pencil-active.png',
  PlanPencil: '/static/icons/plan/pencil.png',
  PlanFootprints: '/static/icons/plan/footprints.png',
  PlanDroplets: '/static/icons/plan/droplets.png',
  PlanSun: '/static/icons/plan/sun.png',
  PlanCheck: '/static/icons/plan/check.png',
  PlanCheckWhite: '/static/icons/plan/check-white.png',
  EditCard: '/static/icons/iconfont/editCard-active.png',
  CardEdit: '/static/icons/iconfont/card-edit.png',
  Trash: '/static/icons/iconfont/trash.png',
  InterviewTrash: '/static/icons/iconfont/trash.png',
  InterviewEdit: '/static/icons/interview/edit.png',
  StoryCopy: '/static/icons/stories/copy.png',
  StoryEdit: '/static/icons/stories/edit.png',
  ListTodo: '/static/icons/iconfont/plan-active.png',
  HomeListTodo: '/static/icons/home-list-todo.png',
  Download: '/static/icons/iconfont/download-active.png',
  Data: '/static/icons/iconfont/data-active.png',
  ShieldCheck: '/static/icons/iconfont/shield-active.png',
  Privacy: '/static/icons/iconfont/shield-active.png',
  Check: '/static/icons/iconfont/check-active.png',
  Bell: '/static/icons/iconfont/bell-active.png',
  Refresh: '/static/icons/iconfont/refresh-active.png',
  RecycleBin: '/static/icons/iconfont/recycle-bin-active.png',
  MessagesSquare: '/static/icons/toolbox/messages.png',
  Layers3: '/static/icons/toolbox/layers.png',
  BookOpen: '/static/icons/toolbox/book.png',
  ToolTodo: '/static/icons/toolbox/todo.png',
  ToolHeart: '/static/icons/toolbox/heart.png',
  ToolMood: '/static/icons/toolbox/mood.png',
  Wallet: '/static/icons/iconfont/wallet-active.png',
  Plan: '/static/icons/iconfont/plan-active.png',
  Info: '/static/icons/iconfont/info-active.png',
  Sparkles: '/static/icons/iconfont/star-active.png',
  Footprints: '/static/icons/iconfont/move-active.png',
  Droplets: '/static/icons/iconfont/water-active.png',
  Moon: '/static/icons/iconfont/moon-active.png',
  Sun: '/static/icons/iconfont/sun-active.png',
  Coffee: '/static/icons/iconfont/water-active.png',
  Sprout: '/static/icons/iconfont/leaves-active.png',
  Leaf: '/static/icons/iconfont/leaves-active.png',
  Smile: '/static/icons/mood-good.png',
  ChevronLeft: '/static/icons/iconfont/chevronLeft-active.png',
  ChevronRight: '/static/icons/iconfont/chevronRight-active.png',
  X: '/static/icons/iconfont/close-active.png',
}
const glyphs = {
  // 文字回退避免 iOS 把 Unicode 符号渲染成立体彩色 Emoji
  Home: '⌂',
  BriefcaseBusiness: '▣',
  CalendarDays: '▦',
  UserRound: '◯',
  Sprout: '❀',
  Leaf: '❀',
  Sun: '☼',
  Plus: '＋',
  Search: '⌕',
  ChevronRight: '›',
  ChevronLeft: '‹',
  Pencil: '✎',
  ListTodo: '☑',
  Coffee: '♨',
  Download: '⇩',
  Data: '▤',
  ShieldCheck: '⛨',
  Privacy: '⛨',
  Check: '✓',
  X: '×',
  Bell: '⚑',
  Refresh: '↻',
  RecycleBin: '⌫',
  RotateCcw: '↻',
  Wallet: '◇',
  Heart: '♡',
  Smile: '☺︎',
  MessagesSquare: '✎',
  Copy: '▢',
  BookOpen: '▤',
  Target: '◎',
  Sparkles: '✧',
  Grid: '▦',
  Plan: '▣',
}

const glyph = computed(() => glyphs[props.name] || glyphs.Sprout)
const source = computed(() => assets[props.name] || '')
const box = computed(() => `${Number(props.size) * 2}rpx`)
</script>

<template>
  <image v-if="source" class="icon-image" :src="source" mode="aspectFit" :style="{ width: box, height: box }" />
  <text v-else class="glyph" :style="{ fontSize: box, lineHeight: box, width: box, height: box }">{{ glyph }}</text>
</template>

<style scoped>
.icon-image { display: inline-block; flex-shrink: 0; vertical-align: middle; }
.glyph {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  vertical-align: middle;
  text-align: center;
}
</style>
