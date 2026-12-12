<script setup>
import { computed, ref, watch } from 'vue'
import { moodOption, today } from '../domain.js'

defineOptions({
  virtualHost: true,
  options: {
    virtualHost: true,
    styleIsolation: 'shared',
  },
})

const props = defineProps({
  markers: { type: Object, default: () => ({}) },
  privacy: { type: Boolean, default: false },
  selected: { type: String, default: '' },
  loading: { type: Boolean, default: false },
  error: { type: String, default: '' },
})
const emit = defineEmits(['select', 'range-change'])

const shanghaiToday = today()

const shownYear = ref(Number(shanghaiToday.slice(0, 4)))
const shownMonth = ref(Number(shanghaiToday.slice(5, 7)))
const shownDay = ref(shanghaiToday)
const dateText = value => value.toISOString().slice(0, 10)
const monthLabel = computed(() => `${shownYear.value} 年 ${shownMonth.value} 月`)

function moodCell(date) {
  const mood = props.markers?.[date] || ''
  return {
    day: Number(date.slice(-2)),
    date,
    mood,
    icon: mood ? moodOption(mood)?.icon || '' : '',
    label: mood ? moodOption(mood)?.shortLabel || '已记录' : '未记录',
    isToday: date === shanghaiToday,
    isSelected: date === props.selected,
    isFuture: date > shanghaiToday,
  }
}

const cells = computed(() => {
  const firstWeekday = new Date(shownYear.value, shownMonth.value - 1, 1).getDay()
  const leading = (firstWeekday + 6) % 7
  const count = new Date(shownYear.value, shownMonth.value, 0).getDate()
  const monthPrefix = `${shownYear.value}-${String(shownMonth.value).padStart(2, '0')}`
  return [
    ...Array.from({ length: leading }, () => null),
    ...Array.from({ length: count }, (_, index) => {
      const day = index + 1
      const date = `${monthPrefix}-${String(day).padStart(2, '0')}`
      return moodCell(date)
    }),
  ]
})

const recordedCount = computed(() => cells.value.filter(cell => cell?.mood).length)

watch(() => props.selected, value => {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return
  shownDay.value = value
  shownYear.value = Number(value.slice(0, 4))
  shownMonth.value = Number(value.slice(5, 7))
}, { immediate: true })

function emitRange() {
  emit('range-change', { period: 'month', anchor: shownDay.value })
}

const canMoveForward = computed(() => {
  const current = `${shownYear.value}-${String(shownMonth.value).padStart(2, '0')}`
  return current < shanghaiToday.slice(0, 7)
})

function moveMonth(amount) {
  if (amount > 0 && !canMoveForward.value) return
  const next = new Date(shownYear.value, shownMonth.value - 1 + amount, 1)
  shownYear.value = next.getFullYear()
  shownMonth.value = next.getMonth() + 1
  shownDay.value = `${shownYear.value}-${String(shownMonth.value).padStart(2, '0')}-01`
  emitRange()
}

function choose(cell) {
  if (!cell || cell.isFuture) return
  emit('select', cell.date)
}

function goToday() {
  shownDay.value = shanghaiToday
  shownYear.value = Number(shanghaiToday.slice(0, 4))
  shownMonth.value = Number(shanghaiToday.slice(5, 7))
  emit('select', shanghaiToday)
  emitRange()
}
</script>

<template>
  <view class="mood-calendar" aria-label="心情月份日期查询" @tap.stop>
    <view class="mood-calendar-head">
      <button class="mood-calendar-nav" aria-label="上个月" @tap="moveMonth(-1)">‹</button>
      <view class="mood-calendar-title-wrap">
        <text class="mood-calendar-title">{{ monthLabel }}</text>
        <text class="mood-calendar-meta" :role="error ? 'alert' : undefined">{{ loading ? '正在查询心情日期…' : error || (recordedCount ? `已记录 ${recordedCount} 天` : '本月还没有记录') }}</text>
      </view>
      <button class="mood-calendar-nav" aria-label="下个月" :disabled="!canMoveForward" :class="{ disabled: !canMoveForward }" @tap="moveMonth(1)">›</button>
    </view>

    <view class="mood-calendar-weekdays">
      <text v-for="weekday in ['一', '二', '三', '四', '五', '六', '日']" :key="weekday" class="mood-calendar-weekday">{{ weekday }}</text>
    </view>

    <view class="mood-calendar-grid">
      <view v-for="(cell, index) in cells" :key="index" class="mood-calendar-cell">
        <button
          v-if="cell"
          class="mood-calendar-day"
          :class="{
            today: cell.isToday,
            selected: cell.isSelected,
            recorded: Boolean(cell.mood),
            future: cell.isFuture,
          }"
          :disabled="cell.isFuture"
          :aria-label="`${cell.date}，${privacy && cell.mood ? '已隐藏' : cell.label}`"
          @tap="choose(cell)"
        >
          <text class="mood-calendar-day-num">{{ cell.day }}</text>
          <image
            v-if="cell.mood && !privacy"
            class="mood-calendar-mood"
            :src="cell.icon"
            mode="aspectFit"
          />
          <view v-else-if="cell.mood && privacy" class="mood-calendar-dot hidden" />
          <view v-else class="mood-calendar-dot" />
        </button>
      </view>
    </view>

    <view class="mood-calendar-legend">
      <button class="mood-calendar-today" @tap="goToday">回到今天</button>
    </view>
  </view>
</template>

<style scoped>
.mood-calendar {
  margin-top: 8rpx;
  padding: 8rpx 4rpx 4rpx;
}
.mood-calendar-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12rpx;
  margin-bottom: 18rpx;
}
.mood-calendar-nav {
  display: flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 56rpx;
  width: 56rpx;
  height: 56rpx;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: 14rpx;
  background: #f3f6ef;
  color: #66805e;
  font-size: 36rpx;
  line-height: 1;
}
.mood-calendar-nav.disabled,
.mood-calendar-nav[disabled] {
  opacity: 0.36;
  color: #9aa69a;
}
.mood-calendar-title-wrap {
  flex: 1;
  min-width: 0;
  text-align: center;
}
.mood-calendar-title {
  display: block;
  color: #344739;
  font-size: 28rpx;
  font-weight: 650;
}
.mood-calendar-meta {
  display: block;
  margin-top: 6rpx;
  color: #9aa894;
  font-size: 20rpx;
}
.mood-calendar-weekdays,
.mood-calendar-grid {
  display: flex;
  flex-wrap: wrap;
}
.mood-calendar-weekday,
.mood-calendar-cell { box-sizing: border-box; flex: 0 0 14.285714%; width: 14.285714%; padding: 0 3rpx; }
.mood-calendar-weekday {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 40rpx;
  color: #9aa69a;
  font-size: 20rpx;
}
.mood-calendar-cell {
  min-width: 0;
  min-height: 96rpx;
}
.mood-calendar-day {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: flex-start;
  gap: 6rpx;
  box-sizing: border-box;
  width: 100%;
  min-height: 96rpx;
  margin: 0;
  padding: 8rpx 0 10rpx;
  border: 2rpx solid transparent;
  border-radius: 18rpx;
  background: transparent;
  color: #4e5e48;
  line-height: 1.1;
}
.mood-calendar-day-num {
  color: inherit;
  font-size: 22rpx;
  font-weight: 500;
}
.mood-calendar-mood {
  width: 36rpx;
  height: 36rpx;
  border-radius: 50%;
}
.mood-calendar-dot {
  width: 10rpx;
  height: 10rpx;
  margin-top: 12rpx;
  border-radius: 50%;
  background: #e4eadf;
}
.mood-calendar-dot.hidden {
  margin-top: 14rpx;
  background: #c5d3be;
}
.mood-calendar-day.recorded {
  background: #f4f8f0;
}
.mood-calendar-day.today {
  border-color: #c5d6bc;
}
.mood-calendar-day.selected {
  border-color: #7ea284;
  background: #edf3e8;
}
.mood-calendar-day.future {
  opacity: 0.38;
}
.mood-calendar-legend {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 12rpx;
  margin-top: 18rpx;
  padding-top: 16rpx;
  border-top: 2rpx solid #eef1e9;
}
.mood-calendar-today {
  flex: 0 0 auto;
  width: auto;
  margin: 0;
  padding: 0 4rpx;
  border: 0;
  background: transparent;
  color: #66805e;
  font-size: 20rpx;
  font-weight: 550;
}
.mood-calendar-nav::after,
.mood-calendar-day::after,
.mood-calendar-today::after {
  border: 0;
}
</style>
