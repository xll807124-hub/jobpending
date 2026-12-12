<script setup>
import { computed, ref, watch } from 'vue'
import Icon from './Icon.vue'
import { today as shanghaiToday } from '../domain.js'
import { formatDisplayDateTime } from '../lib/datetime-display.js'

defineOptions({
  virtualHost: true,
  options: {
    virtualHost: true,
    styleIsolation: 'shared',
  },
})

const props = defineProps({
  from: { type: String, default: '' },
  to: { type: String, default: '' },
})
const emit = defineEmits(['update:from', 'update:to'])

const today = shanghaiToday()
const open = ref(false)
const active = ref('from')
const shownYear = ref(Number(today.slice(0, 4)))
const shownMonth = ref(Number(today.slice(5, 7)))
const monthLabel = computed(() => `${shownYear.value} 年 ${shownMonth.value} 月`)
const days = computed(() => {
  const firstWeekday = new Date(shownYear.value, shownMonth.value - 1, 1).getDay()
  const leading = (firstWeekday + 6) % 7
  const count = new Date(shownYear.value, shownMonth.value, 0).getDate()
  return [...Array(leading).fill(null), ...Array.from({ length: count }, (_, index) => index + 1)]
})
const panelHint = computed(() => (active.value === 'from' ? '选择起始日期（可只选一边）' : '选择结束日期（可只选一边）'))
const fromDisplay = computed(() => (props.from ? formatDisplayDateTime(props.from, { withTime: false }) : ''))
const toDisplay = computed(() => (props.to ? formatDisplayDateTime(props.to, { withTime: false }) : ''))

watch(() => [props.from, props.to], ([fromValue, toValue]) => {
  const focus = active.value === 'to' ? (toValue || fromValue) : (fromValue || toValue)
  if (!focus) return
  shownYear.value = Number(focus.slice(0, 4))
  shownMonth.value = Number(focus.slice(5, 7))
})

function dayText(day) {
  return `${shownYear.value}-${String(shownMonth.value).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

function openFor(side) {
  active.value = side
  const focus = side === 'to' ? (props.to || props.from || today) : (props.from || props.to || today)
  shownYear.value = Number(focus.slice(0, 4))
  shownMonth.value = Number(focus.slice(5, 7))
  open.value = true
}

function close() {
  open.value = false
}

function moveMonth(amount) {
  const month = new Date(shownYear.value, shownMonth.value - 1 + amount, 1)
  shownYear.value = month.getFullYear()
  shownMonth.value = month.getMonth() + 1
}

function clearSide(side) {
  if (side === 'from') emit('update:from', '')
  else emit('update:to', '')
}

function choose(day) {
  if (!day) return
  const value = dayText(day)
  if (active.value === 'from') {
    emit('update:from', value)
    if (props.to && value > props.to) emit('update:to', '')
  } else {
    emit('update:to', value)
    if (props.from && value < props.from) emit('update:from', '')
  }
  open.value = false
}

function dayClass(day) {
  if (!day) return {}
  const value = dayText(day)
  const selected = value === props.from || value === props.to
  const inRange = props.from && props.to && value > props.from && value < props.to
  return {
    selected,
    range: inRange,
    start: value === props.from,
    end: value === props.to,
    today: value === today,
  }
}
</script>

<template>
  <view class="date-range" :class="{ 'is-open': open }">
    <view v-if="open" class="range-mask" @tap.stop="close" />
    <view class="range-row">
      <text class="range-label">起始日期</text>
      <view
        class="range-trigger"
        :class="{ empty: !from, active: open && active === 'from' }"
        role="button"
        aria-label="起始日期"
        :aria-expanded="open && active === 'from'"
        @tap.stop="openFor('from')"
      >
        <text class="range-value">{{ fromDisplay || '请选择起始日期' }}</text>
        <text v-if="from" class="range-clear" role="button" aria-label="清除起始日期" @tap.stop="clearSide('from')">清除</text>
        <view class="range-icon" aria-hidden="true"><Icon name="CalendarDays" :size="17" /></view>
      </view>
    </view>
    <view class="range-row">
      <text class="range-label">结束日期</text>
      <view
        class="range-trigger"
        :class="{ empty: !to, active: open && active === 'to' }"
        role="button"
        aria-label="结束日期"
        :aria-expanded="open && active === 'to'"
        @tap.stop="openFor('to')"
      >
        <text class="range-value">{{ toDisplay || '请选择结束日期' }}</text>
        <text v-if="to" class="range-clear" role="button" aria-label="清除结束日期" @tap.stop="clearSide('to')">清除</text>
        <view class="range-icon" aria-hidden="true"><Icon name="CalendarDays" :size="17" /></view>
      </view>
    </view>
    <view v-if="open" class="range-panel" role="dialog" aria-modal="true" aria-label="日期范围选择器" @tap.stop>
      <text class="range-hint">{{ panelHint }}</text>
      <view class="calendar-head">
        <button aria-label="上一年" @tap="moveMonth(-12)">«</button>
        <button aria-label="上个月" @tap="moveMonth(-1)">‹</button>
        <text>{{ monthLabel }}</text>
        <button aria-label="下个月" @tap="moveMonth(1)">›</button>
        <button aria-label="下一年" @tap="moveMonth(12)">»</button>
      </view>
      <view class="calendar-grid">
        <text v-for="weekday in ['一','二','三','四','五','六','日']" :key="weekday" class="weekday">{{ weekday }}</text>
        <view v-for="(day, index) in days" :key="index" class="day-cell" :class="dayClass(day)">
          <button
            v-if="day"
            :class="dayClass(day)"
            :aria-label="`${shownYear}年${shownMonth}月${day}日`"
            @tap="choose(day)"
          >{{ day }}</button>
        </view>
      </view>
      <view class="range-summary">
        <text>{{ fromDisplay || '未选起始' }}</text>
        <text class="range-sep">至</text>
        <text>{{ toDisplay || '未选结束' }}</text>
      </view>
    </view>
  </view>
</template>

<style scoped>
.date-range{position:relative;display:flex;flex-direction:column;gap:28rpx;width:100%;max-width:100%;min-width:0;z-index:1}
.date-range.is-open{z-index:70}
.range-mask{position:fixed;top:0;right:0;bottom:0;left:0;z-index:1;background:rgba(37,53,28,0.14)}
.range-row{display:flex;align-items:center;gap:20rpx;width:100%;min-width:0}
.range-label{flex:0 0 auto;width:140rpx;color:#4f6657;font-size:23rpx;font-weight:600;line-height:1.3}
.range-trigger{position:relative;z-index:2;display:flex;align-items:center;gap:12rpx;box-sizing:border-box;flex:1 1 auto;width:0;min-width:0;min-height:75rpx;padding:14rpx 20rpx;border:2rpx solid #dfe6dc;border-radius:16rpx;background:#fffefa}
.range-trigger.active{border-color:#9bcba7}
.range-value{flex:1 1 auto;min-width:0;color:#344b39;text-align:left;font-size:26rpx;font-weight:400;line-height:1.35;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.range-trigger.empty .range-value{color:#9aa69a}
.range-clear{flex:0 0 auto;color:#638773;font-size:22rpx;font-weight:400;line-height:1.2}
.range-icon{display:flex;align-items:center;justify-content:center;flex:0 0 auto;width:32rpx;height:32rpx}
.range-panel{position:relative;z-index:3;box-sizing:border-box;width:100%;margin-top:12rpx;padding:20rpx 18rpx 18rpx;border:2rpx solid #d7e4d4;border-radius:20rpx;background:#fffefa;box-shadow:0 16rpx 48rpx #25351c28}
.range-hint{display:block;margin-bottom:14rpx;color:#6f8466;font-size:22rpx}
.calendar-head{display:flex;align-items:center;justify-content:space-between;gap:4rpx;margin-bottom:12rpx;color:#34463b;font-size:25rpx;font-weight:600}
.calendar-head button{display:flex;align-items:center;justify-content:center;width:52rpx;height:52rpx;margin:0;padding:0;border:0;background:transparent;color:#638773;font-size:35rpx}
.calendar-head button.disabled,.calendar-head button[disabled]{opacity:0.32;color:#9aa69a}
.calendar-grid{display:flex;flex-wrap:wrap}
.calendar-grid>.weekday,.calendar-grid>.day-cell{box-sizing:border-box;flex:0 0 14.285714%;width:14.285714%;padding:0 1rpx}
.weekday,.day-cell{display:flex;align-items:center;justify-content:center;min-width:0;height:62rpx}
.weekday{color:#9aa69a;font-size:21rpx}
.day-cell.range{background:#eef5ea;border-radius:0}
.day-cell.start{border-radius:50% 0 0 50%;background:#eef5ea}
.day-cell.end{border-radius:0 50% 50% 0;background:#eef5ea}
.day-cell button{display:flex;align-items:center;justify-content:center;width:58rpx;height:58rpx;margin:0;padding:0;border:0;border-radius:50%;background:transparent;color:#34463b;font-size:23rpx}
.day-cell button.today{border:2rpx solid #9bc3a1}
.day-cell button.selected,.day-cell button.start,.day-cell button.end{background:#5f8065;color:#fff}
.day-cell button.range{background:transparent;color:#4f8061}
.day-cell button.future,.day-cell button[disabled]{opacity:0.34;color:#9aa69a}
.range-summary{display:flex;align-items:center;justify-content:center;gap:12rpx;margin-top:16rpx;padding-top:14rpx;border-top:2rpx solid #edf1e8;color:#5f755f;font-size:22rpx}
.range-sep{color:#9aaa99}
.calendar-head button::after,.day-cell button::after{border:0}
</style>
