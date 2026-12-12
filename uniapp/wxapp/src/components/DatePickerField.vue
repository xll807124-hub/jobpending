<script setup>
import { computed, ref, watch } from 'vue'
import Icon from './Icon.vue'
import { today as shanghaiToday, nowTime as shanghaiNowTime } from '../domain.js'
import { formatDisplayDateTime } from '../lib/datetime-display.js'

defineOptions({
  virtualHost: true,
  options: {
    virtualHost: true,
    styleIsolation: 'shared',
  },
})

const props = defineProps({
  label: { type: String, default: '日期' },
  modelValue: { type: String, default: '' },
  timeValue: { type: String, default: '' },
  placeholder: { type: String, default: '请选择日期' },
  inline: { type: Boolean, default: false },
  compact: { type: Boolean, default: false },
  clearable: { type: Boolean, default: true },
  hideLabel: { type: Boolean, default: false },
  /** Hide the value row; useful when a parent card toggles the calendar. */
  hideTrigger: { type: Boolean, default: false },
  /** Float the calendar above page content at the field's full width. */
  floating: { type: Boolean, default: false },
  /** Open the calendar when the field mounts / becomes visible. */
  defaultOpen: { type: Boolean, default: false },
  showTime: { type: Boolean, default: false },
  timeOptional: { type: Boolean, default: false },
  /** 为 true 时禁止选择今天之后的日期（如心情记录）；计划/下一动作等场景保持可预约未来。 */
  disableFuture: { type: Boolean, default: false },
  markedDates: { type: Array, default: () => [] },
})
const emit = defineEmits(['update:modelValue', 'update:timeValue', 'open-change', 'timeopen', 'month-change'])
const today = ref(shanghaiToday())
function refreshToday() { today.value = shanghaiToday() }
function visibleDate(value = props.modelValue) {
  const date = value && (!props.disableFuture || value <= today.value) ? value : today.value
  return date
}
const open = ref(Boolean(props.defaultOpen))
const shownYear = ref(Number(today.value.slice(0, 4)))
const shownMonth = ref(Number(today.value.slice(5, 7)))
const hourIndex = ref(0)
const minuteIndex = ref(0)
const hours = Array.from({ length: 24 }, (_, index) => String(index).padStart(2, '0'))
const minutes = Array.from({ length: 60 }, (_, index) => String(index).padStart(2, '0'))
const monthLabel = computed(() => `${shownYear.value} 年 ${shownMonth.value} 月`)
const displayValue = computed(() => {
  if (!props.modelValue) return ''
  const dateText = formatDisplayDateTime(props.modelValue, { withTime: false })
  if (!props.showTime) return dateText
  return `${dateText} · ${props.timeValue || '--:--'}`
})
const days = computed(() => {
  const firstWeekday = new Date(shownYear.value, shownMonth.value - 1, 1).getDay()
  const leading = (firstWeekday + 6) % 7
  const count = new Date(shownYear.value, shownMonth.value, 0).getDate()
  return [...Array(leading).fill(null), ...Array.from({ length: count }, (_, index) => index + 1)]
})
const draftTime = computed(() => `${hours[hourIndex.value]}:${minutes[minuteIndex.value]}`)
const timeTriggerLabel = computed(() => (props.timeValue && /^\d{2}:\d{2}$/.test(props.timeValue) ? props.timeValue : '选择时间'))

watch(() => props.modelValue, value => {
  if (!value) return
  refreshToday()
  const visible = visibleDate(value)
  shownYear.value = Number(visible.slice(0, 4))
  shownMonth.value = Number(visible.slice(5, 7))
})

watch(() => props.timeValue, () => syncTimeIndices(false))
watch(() => props.defaultOpen, value => {
  if (value) {
    refreshToday()
    const current = visibleDate()
    shownYear.value = Number(current.slice(0, 4))
    shownMonth.value = Number(current.slice(5, 7))
    if (props.showTime) syncTimeIndices(false)
    open.value = true
    return
  }
  open.value = false
})
watch(open, value => {
  if (value && props.showTime) syncTimeIndices(false)
  emit('open-change', value)
})

/** @param {boolean} preferNow 无已选时间时用上海当前时刻 */
function syncTimeIndices(preferNow = true) {
  const fallback = preferNow || !props.timeValue ? shanghaiNowTime() : '12:00'
  const raw = props.timeValue && /^\d{2}:\d{2}$/.test(props.timeValue) ? props.timeValue : fallback
  const [hour, minute] = raw.split(':').map(Number)
  hourIndex.value = Number.isFinite(hour) ? Math.min(23, Math.max(0, hour)) : 0
  minuteIndex.value = Number.isFinite(minute) ? Math.min(59, Math.max(0, minute)) : 0
}

function commitTime() {
  emit('update:timeValue', `${hours[hourIndex.value]}:${minutes[minuteIndex.value]}`)
}

function toggle() {
  if (!open.value) {
    refreshToday()
    const value = visibleDate()
    shownYear.value = Number(value.slice(0, 4))
    shownMonth.value = Number(value.slice(5, 7))
    if (props.showTime) syncTimeIndices()
  }
  open.value = !open.value
}

defineExpose({ toggle, open })

function canMoveForward(amount) {
  if (!props.disableFuture) return true
  const target = new Date(shownYear.value, shownMonth.value - 1 + amount, 1)
  const targetMonth = `${target.getFullYear()}-${String(target.getMonth() + 1).padStart(2, '0')}`
  return targetMonth <= shanghaiToday().slice(0, 7)
}

function dayText(day) {
  return `${shownYear.value}-${String(shownMonth.value).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

function isFutureDay(day) {
  if (!day || !props.disableFuture) return false
  return dayText(day) > today.value
}

function moveMonth(amount) {
  refreshToday()
  if (amount > 0 && !canMoveForward(amount)) return
  const month = new Date(shownYear.value, shownMonth.value - 1 + amount, 1)
  shownYear.value = month.getFullYear()
  shownMonth.value = month.getMonth() + 1
  emit('month-change', `${shownYear.value}-${String(shownMonth.value).padStart(2, '0')}`)
}

function choose(day) {
  refreshToday()
  if (!day || isFutureDay(day)) return
  emit('update:modelValue', dayText(day))
  if (!props.showTime) open.value = false
}

function clearTime() {
  emit('update:timeValue', '')
  syncTimeIndices(true)
}

function clearAll() {
  emit('update:modelValue', '')
  if (props.showTime) emit('update:timeValue', '')
}

function confirm() {
  refreshToday()
  if (!props.modelValue) emit('update:modelValue', today.value)
  if (props.showTime && !props.timeOptional && !props.timeValue) {
    syncTimeIndices(true)
    commitTime()
  }
  open.value = false
}
</script>

<template>
  <view
    class="date-field"
    :class="{
      inline,
      compact,
      floating,
      'is-open': open,
      'hide-trigger': hideTrigger,
      'trigger-only': hideLabel || hideTrigger || $slots.trigger,
      'with-time': showTime,
    }"
  >
    <view v-if="open" class="date-mask" @tap.stop="open = false" />
    <text v-if="!hideLabel && !hideTrigger && !$slots.trigger" class="field-label">{{ label }}</text>
    <slot v-if="!hideTrigger" name="trigger" :value="modelValue" :time="timeValue" :open="open" :toggle="toggle" :display="displayValue">
      <view
        class="date-trigger"
        :class="{ empty: !modelValue, open }"
        role="button"
        :aria-label="label + '，' + (displayValue || placeholder)"
        :aria-expanded="open"
        @tap.stop="toggle"
      >
        <text class="date-value">{{ displayValue || placeholder }}</text>
        <text
          v-if="clearable && (modelValue || timeValue)"
          class="date-clear"
          role="button"
          :aria-label="'清除' + label"
          @tap.stop="clearAll"
        >清除</text>
        <view class="date-icon" aria-hidden="true"><Icon name="CalendarDays" :size="compact ? 16 : 18" /></view>
      </view>
    </slot>
    <view v-if="open" class="calendar" :class="{ 'with-time': showTime, floating }" :aria-label="label + (showTime ? '日期时间选择器' : '日期选择器')" @tap.stop>
      <view class="calendar-head">
        <button hover-class="tap-fast-hover" hover-start-time="0" hover-stay-time="60" aria-label="上一年" @tap="moveMonth(-12)">«</button>
        <button hover-class="tap-fast-hover" hover-start-time="0" hover-stay-time="60" aria-label="上个月" @tap="moveMonth(-1)">‹</button>
        <text>{{ monthLabel }}</text>
        <button hover-class="tap-fast-hover" hover-start-time="0" hover-stay-time="60" aria-label="下个月" :disabled="!canMoveForward(1)" :class="{ disabled: !canMoveForward(1) }" @tap="moveMonth(1)">›</button>
        <button hover-class="tap-fast-hover" hover-start-time="0" hover-stay-time="60" aria-label="下一年" :disabled="!canMoveForward(12)" :class="{ disabled: !canMoveForward(12) }" @tap="moveMonth(12)">»</button>
      </view>
      <view class="calendar-grid">
        <text v-for="weekday in ['一','二','三','四','五','六','日']" :key="weekday" class="weekday">{{ weekday }}</text>
        <view v-for="(day, index) in days" :key="index" class="day-cell">
          <button
            v-if="day"
            hover-class="tap-fast-hover"
            hover-start-time="0"
            hover-stay-time="60"
            :class="{
              selected: modelValue === dayText(day),
              today: today === dayText(day),
              future: isFutureDay(day),
            }"
            :disabled="isFutureDay(day)"
            :aria-label="`${shownYear}年${shownMonth}月${day}日${markedDates.includes(dayText(day)) ? '，有事项' : ''}${isFutureDay(day) ? '，不可选择' : ''}`"
            @tap="choose(day)"
          ><text>{{ day }}</text><view v-if="markedDates.includes(dayText(day))" class="marked-dot" aria-hidden="true" /></button>
        </view>
      </view>
      <view v-if="showTime" class="calendar-time">
        <text class="calendar-time-label">时间</text>
        <view
          class="time-compact"
          role="button"
          :aria-label="`选择时间，当前 ${timeValue || draftTime}`"
          @tap.stop="emit('timeopen')"
        >
          <text class="time-compact-value">{{ timeTriggerLabel }}</text>
        </view>
        <button v-if="timeValue" class="calendar-time-clear" @tap.stop="clearTime">清除</button>
      </view>
      <button v-if="showTime" class="calendar-done" @tap="confirm">完成</button>
    </view>
  </view>
</template>

<style scoped>
.date-field{
  position:relative;
  display:block;
  box-sizing:border-box;
  width:100%;
  max-width:100%;
  min-width:0;
  z-index:auto;
}
.date-field.trigger-only,
.date-field.hide-trigger{display:block;width:100%;max-width:100%;min-width:0}
.date-field.is-open{z-index:80}
.date-field.floating{position:relative}
.date-field.floating.is-open{z-index:120}
/* 微信小程序 transparent fixed 遮罩会画成白底；改用极浅半透明，表单仍可见 */
.date-mask{position:fixed;top:0;right:0;bottom:0;left:0;z-index:1;background:rgba(37,53,28,0.14)}
.date-field .field-label{
  display:block;
  margin:0 0 12rpx;
  color:#4f6657;
  font-size:24rpx;
  font-weight:600;
  line-height:1.3;
}
.date-field.inline{
  display:flex;
  flex-direction:row;
  flex-wrap:wrap;
  align-items:center;
  column-gap:20rpx;
  row-gap:0;
  width:100%;
  max-width:100%;
}
.date-field.inline .field-label{
  flex:0 0 auto;
  width:140rpx;
  margin:0;
  color:#4f6657;
  font-size:23rpx;
  font-weight:600;
  line-height:1.3;
}
.date-field.inline .date-trigger{flex:1 1 auto;width:0;min-width:0}
.date-field.inline.floating .field-label{align-self:center;padding-top:0;line-height:56rpx}
.date-trigger{
  position:relative;
  z-index:2;
  display:flex;
  align-items:center;
  gap:12rpx;
  box-sizing:border-box;
  width:100%;
  max-width:100%;
  min-width:0;
  min-height:75rpx;
  padding:14rpx 20rpx;
  border:2rpx solid #dfe6dc;
  border-radius:16rpx;
  background:#fffefa;
}
.date-field.compact .date-trigger{
  height:56rpx;
  min-height:56rpx;
  max-height:56rpx;
  padding:0 16rpx;
  border-radius:12rpx;
}
.date-field.compact .date-value{
  font-size:24rpx;
  line-height:1.2;
}
.date-trigger.open{border-color:#9bcba7}
.date-value{
  flex:1 1 auto;
  min-width:0;
  color:#344b39;
  text-align:left;
  font-size:26rpx;
  font-weight:400;
  line-height:1.35;
  overflow:hidden;
  text-overflow:ellipsis;
  white-space:nowrap;
}
.date-trigger.empty .date-value{color:#9aa69a}
.date-clear{
  flex:0 0 auto;
  color:#638773;
  font-size:22rpx;
  font-weight:400;
  line-height:1.2;
}
.date-icon{
  display:flex;
  align-items:center;
  justify-content:center;
  flex:0 0 auto;
  width:32rpx;
  height:32rpx;
}
.calendar{position:relative;z-index:3;box-sizing:border-box;width:100%;min-width:0;margin-top:8rpx;padding:20rpx 18rpx 18rpx;border:2rpx solid #d7e4d4;border-radius:20rpx;background:#fffefa;box-shadow:0 16rpx 48rpx #25351c28}
.calendar.floating{position:absolute;left:0;right:0;top:100%;width:100%;margin-top:8rpx;z-index:5}
.date-field.hide-trigger .calendar.floating{top:0;margin-top:0}
.date-field.inline.floating .calendar.floating{
  /* 盖住整行（含左侧标签），不挤占下方字段 */
  left:0;
  right:0;
  width:100%;
  margin-top:8rpx;
}
.calendar.with-time{padding-bottom:16rpx}
.date-field.trigger-only .calendar,.date-field.hide-trigger .calendar{padding:24rpx 20rpx 20rpx}
.date-field.inline:not(.floating) .calendar{flex:0 0 100%;width:100%}
.calendar-head{display:flex;align-items:center;justify-content:space-between;gap:8rpx;margin-bottom:16rpx;color:#34463b;font-size:26rpx;font-weight:600;white-space:nowrap}
.calendar-head text{flex:1;min-width:0;text-align:center}
.calendar-head button{display:flex;align-items:center;justify-content:center;flex:0 0 52rpx;width:52rpx;height:52rpx;margin:0;padding:0;border:0;background:transparent;background-color:transparent;color:#638773;font-size:35rpx}
.calendar-head button.disabled,.calendar-head button[disabled]{opacity:0.32;color:#9aa69a}
.calendar-grid{display:flex;flex-wrap:wrap}
.calendar-grid>.weekday,.calendar-grid>.day-cell{box-sizing:border-box;flex:0 0 14.285714%;width:14.285714%;padding:0 2rpx}
.weekday,.day-cell{display:flex;align-items:center;justify-content:center;min-width:0;height:68rpx}
.weekday{color:#9aa69a;font-size:22rpx}
.day-cell button{position:relative;display:flex;align-items:center;justify-content:center;width:64rpx;height:64rpx;margin:0;padding:0;border:0;border-radius:50%;background:transparent;background-color:transparent;color:#34463b;font-size:24rpx}
.day-cell .marked-dot{position:absolute;bottom:5rpx;left:50%;width:7rpx;height:7rpx;transform:translateX(-50%);border-radius:50%;background:#7b9e82}
.day-cell button.selected .marked-dot{background:#fff}
.day-cell button.today{border:2rpx solid #9bc3a1}
.day-cell button.selected{background:#5f8065;background-color:#5f8065;color:#fff}
.day-cell button.future,.day-cell button[disabled]{opacity:0.34;color:#9aa69a}
.calendar-time{display:flex;align-items:center;gap:16rpx;margin-top:16rpx;padding:0;border:0;background:transparent}
.calendar-time-label{flex:0 0 auto;color:#6f7d69;font-size:23rpx;font-weight:400;line-height:1.3}
.calendar-time-clear{flex:0 0 auto;width:auto;height:auto;min-height:0;margin:0;padding:0 4rpx;border:0;background:transparent;color:#638773;font-size:22rpx;line-height:1.2}
.time-compact{
  display:flex;
  align-items:center;
  justify-content:space-between;
  gap:12rpx;
  box-sizing:border-box;
  flex:1 1 auto;
  width:0;
  min-width:0;
  min-height:75rpx;
  margin:0;
  padding:0 20rpx;
  border:2rpx solid #dfe6dc;
  border-radius:16rpx;
  background:#fffefa;
}
.date-field.compact .time-compact{
  height:56rpx;
  min-height:56rpx;
  max-height:56rpx;
  padding:0 16rpx;
  border-radius:12rpx;
}
.time-compact-value{
  flex:1 1 auto;
  min-width:0;
  color:#344b39;
  font-size:26rpx;
  font-weight:400;
  letter-spacing:0;
  line-height:1.2;
  font-variant-numeric:tabular-nums;
}
.date-field.compact .time-compact-value{font-size:24rpx}
.date-field.compact .calendar-time-clear{font-size:20rpx}
.calendar-done{display:flex;align-items:center;justify-content:center;width:100%;min-height:64rpx;margin-top:16rpx;border:0;border-radius:14rpx;background:#587d65;color:#fff;font-size:24rpx;font-weight:600}
.calendar button::after,.calendar-time-clear::after,.calendar-done::after{border:0}
</style>
