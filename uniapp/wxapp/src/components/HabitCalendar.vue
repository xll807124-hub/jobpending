<script setup>
import { computed, ref, watch } from 'vue'
import { today } from '../domain.js'

defineOptions({
  virtualHost: true,
  options: {
    virtualHost: true,
    styleIsolation: 'shared',
  },
})

const props = defineProps({
  checkedDays: { type: Array, default: () => [] },
  selected: { type: String, default: '' },
  loading: { type: Boolean, default: false },
  error: { type: String, default: '' },
})
const emit = defineEmits(['range-change'])

const shanghaiToday = today()

const shownYear = ref(Number(shanghaiToday.slice(0, 4)))
const shownMonth = ref(Number(shanghaiToday.slice(5, 7)))
const shownDay = ref(shanghaiToday)
const period = ref('week')
const dateText = value => value.toISOString().slice(0, 10)
const weekStart = value => {
  const day = new Date(`${value}T12:00:00Z`)
  day.setUTCDate(day.getUTCDate() - (day.getUTCDay() + 6) % 7)
  return day
}
const monthLabel = computed(() => period.value === 'month'
  ? `${shownYear.value} 年 ${shownMonth.value} 月`
  : `${dateText(weekStart(shownDay.value))} 起一周`)
const checkedSet = computed(() => new Set(
  (Array.isArray(props.checkedDays) ? props.checkedDays : []).filter(value => /^\d{4}-\d{2}-\d{2}$/.test(value)),
))

const cells = computed(() => {
  if (period.value === 'week') {
    const monday = weekStart(shownDay.value)
    return Array.from({ length: 7 }, (_, index) => {
      const date = new Date(monday)
      date.setUTCDate(monday.getUTCDate() + index)
      const text = dateText(date)
      return { day: Number(text.slice(-2)), date: text, checked: checkedSet.value.has(text), isToday: text === shanghaiToday, isSelected: text === props.selected, isFuture: text > shanghaiToday }
    })
  }
  const firstWeekday = new Date(shownYear.value, shownMonth.value - 1, 1).getDay()
  const leading = (firstWeekday + 6) % 7
  const count = new Date(shownYear.value, shownMonth.value, 0).getDate()
  const monthPrefix = `${shownYear.value}-${String(shownMonth.value).padStart(2, '0')}`
  return [
    ...Array.from({ length: leading }, () => null),
    ...Array.from({ length: count }, (_, index) => {
      const day = index + 1
      const date = `${monthPrefix}-${String(day).padStart(2, '0')}`
      const checked = checkedSet.value.has(date)
      return {
        day,
        date,
        checked,
        isToday: date === shanghaiToday,
        isSelected: date === props.selected,
        isFuture: date > shanghaiToday,
      }
    }),
  ]
})

const checkedCount = computed(() => cells.value.filter(cell => cell?.checked).length)

watch(() => props.selected, value => {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return
  shownDay.value = value
  shownYear.value = Number(value.slice(0, 4))
  shownMonth.value = Number(value.slice(5, 7))
}, { immediate: true })

const canMoveForward = computed(() => {
  if (period.value === 'week') return shownDay.value < shanghaiToday
  const current = `${shownYear.value}-${String(shownMonth.value).padStart(2, '0')}`
  return current < shanghaiToday.slice(0, 7)
})

function moveMonth(amount) {
  if (amount > 0 && !canMoveForward.value) return
  if (period.value === 'week') {
    const next = new Date(`${shownDay.value}T12:00:00Z`)
    next.setUTCDate(next.getUTCDate() + 7 * amount)
    const nextText = dateText(next)
    if (amount > 0 && nextText > shanghaiToday) {
      shownDay.value = shanghaiToday
    } else {
      shownDay.value = nextText
    }
    shownYear.value = Number(shownDay.value.slice(0, 4))
    shownMonth.value = Number(shownDay.value.slice(5, 7))
    emit('range-change', { period: period.value, anchor: shownDay.value })
    return
  }
  const next = new Date(shownYear.value, shownMonth.value - 1 + amount, 1)
  shownYear.value = next.getFullYear()
  shownMonth.value = next.getMonth() + 1
  shownDay.value = `${shownYear.value}-${String(shownMonth.value).padStart(2, '0')}-01`
  emit('range-change', { period: period.value, anchor: shownDay.value })
}

function setPeriod(value) {
  period.value = value
  emit('range-change', { period: period.value, anchor: shownDay.value })
}

function goToday() {
  shownDay.value = shanghaiToday
  shownYear.value = Number(shanghaiToday.slice(0, 4))
  shownMonth.value = Number(shanghaiToday.slice(5, 7))
  emit('range-change', { period: period.value, anchor: shownDay.value })
}
</script>

<template>
  <view class="habit-calendar" aria-label="习惯打卡日期查询" @tap.stop>
    <view class="habit-calendar-period">
      <button :class="{ selected: period === 'week' }" @tap="setPeriod('week')">按周</button>
      <button :class="{ selected: period === 'month' }" @tap="setPeriod('month')">按月</button>
    </view>
    <view class="habit-calendar-head">
      <button class="habit-calendar-nav" :aria-label="period === 'week' ? '上一周' : '上个月'" @tap="moveMonth(-1)">‹</button>
      <view class="habit-calendar-title-wrap">
        <text class="habit-calendar-title">{{ monthLabel }}</text>
        <text class="habit-calendar-meta" :role="error ? 'alert' : undefined">{{ loading ? '正在查询打卡日期…' : error || (checkedCount ? `${period === 'week' ? '本周' : '本月'}已打卡 ${checkedCount} 天` : `${period === 'week' ? '本周' : '本月'}还没有打卡`) }}</text>
      </view>
      <button class="habit-calendar-nav" :aria-label="period === 'week' ? '下一周' : '下个月'" :disabled="!canMoveForward" :class="{ disabled: !canMoveForward }" @tap="moveMonth(1)">›</button>
    </view>

    <view class="habit-calendar-weekdays">
      <text v-for="weekday in ['一', '二', '三', '四', '五', '六', '日']" :key="weekday" class="habit-calendar-weekday">{{ weekday }}</text>
    </view>

    <view class="habit-calendar-grid">
      <view v-for="(cell, index) in cells" :key="index" class="habit-calendar-cell">
        <view
          v-if="cell"
          class="habit-calendar-day"
          :class="{
            today: cell.isToday,
            selected: cell.isSelected,
            checked: cell.checked,
            future: cell.isFuture,
          }"
          :aria-label="`${cell.date}，${cell.checked ? '已打卡' : '未打卡'}`"
        >
          <text class="habit-calendar-day-num">{{ cell.day }}</text>
          <text v-if="cell.checked" class="habit-calendar-mark">✓</text>
          <view v-else class="habit-calendar-dot" />
        </view>
      </view>
    </view>

    <view class="habit-calendar-legend">
      <button class="habit-calendar-today" @tap="goToday">回到本月</button>
    </view>
  </view>
</template>

<style scoped>
.habit-calendar-period { display: flex; gap: 12rpx; margin: 0 0 18rpx; }
.habit-calendar-period button { flex: 1; margin: 0; padding: 8rpx 12rpx; border: 0; border-radius: 14rpx; background: #f3f6ef; color: #66805e; font-size: 23rpx; }
.habit-calendar-period button.selected { background: #dcebd5; color: #344739; font-weight: 650; }
.habit-calendar {
  margin-top: 8rpx;
  padding: 4rpx 0 0;
}
.habit-calendar-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12rpx;
  margin-bottom: 18rpx;
}
.habit-calendar-nav {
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
.habit-calendar-nav.disabled,
.habit-calendar-nav[disabled] {
  opacity: 0.36;
  color: #9aa69a;
}
.habit-calendar-title-wrap {
  flex: 1;
  min-width: 0;
  text-align: center;
}
.habit-calendar-title {
  display: block;
  color: #344739;
  font-size: 28rpx;
  font-weight: 650;
}
.habit-calendar-meta {
  display: block;
  margin-top: 6rpx;
  color: #9aa894;
  font-size: 20rpx;
}
.habit-calendar-weekdays,
.habit-calendar-grid {
  display: flex;
  flex-wrap: wrap;
}
.habit-calendar-weekday,
.habit-calendar-cell { box-sizing: border-box; flex: 0 0 14.285714%; width: 14.285714%; padding: 0 3rpx; }
.habit-calendar-weekday {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 40rpx;
  color: #9aa69a;
  font-size: 20rpx;
}
.habit-calendar-cell {
  min-width: 0;
  min-height: 88rpx;
}
.habit-calendar-day {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: flex-start;
  gap: 6rpx;
  box-sizing: border-box;
  width: 100%;
  min-height: 88rpx;
  padding: 8rpx 0 10rpx;
  border: 2rpx solid transparent;
  border-radius: 18rpx;
  color: #4e5e48;
  line-height: 1.1;
}
.habit-calendar-day-num {
  color: inherit;
  font-size: 22rpx;
  font-weight: 500;
}
.habit-calendar-mark {
  color: #6f8f5f;
  font-size: 22rpx;
  font-weight: 700;
  line-height: 1;
}
.habit-calendar-dot {
  width: 10rpx;
  height: 10rpx;
  margin-top: 12rpx;
  border-radius: 50%;
  background: #e4eadf;
}
.habit-calendar-day.checked {
  background: #f4f8f0;
}
.habit-calendar-day.today {
  border-color: #c5d6bc;
}
.habit-calendar-day.selected {
  border-color: #7ea284;
  background: #edf3e8;
}
.habit-calendar-day.future {
  opacity: 0.38;
}
.habit-calendar-legend {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 12rpx;
  margin-top: 18rpx;
  padding-top: 16rpx;
  border-top: 2rpx solid #eef1e9;
  color: #8a9a88;
  font-size: 20rpx;
}
.habit-calendar-today {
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
.habit-calendar-nav::after,
.habit-calendar-today::after {
  border: 0;
}
</style>
