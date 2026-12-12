import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { today } from '../src/domain.js'

test('calendar dates stay ISO even when Intl locale formatting differs', () => {
  const originalNow = Date.now
  const originalDateTimeFormat = Intl.DateTimeFormat
  Date.now = () => Date.parse('2026-12-07T16:30:00Z')
  Intl.DateTimeFormat = () => ({ format: () => '12/08/2026' })
  try {
    assert.equal(today(), '2026-12-08')
    for (const name of ['DatePickerField', 'DateRangePicker', 'MoodCalendar', 'HabitCalendar']) {
      const source = readFileSync(new URL(`../src/components/${name}.vue`, import.meta.url), 'utf8')
      assert.match(source, /today(?: as shanghaiToday)?[^'\n]*from ['"]\.\.\/domain\.js['"]/, name)
      assert.doesNotMatch(source, /Intl\.DateTimeFormat/, name)
    }
  } finally {
    Date.now = originalNow
    Intl.DateTimeFormat = originalDateTimeFormat
  }
})

test('all mini program date entry points use the custom calendars', () => {
  const paths = [
    '../src/components/DatePickerField.vue',
    '../src/components/DateRangePicker.vue',
    '../src/pages/followups/index.vue',
    '../src/pages/life/index.vue',
  ]
  for (const path of paths) {
    const source = readFileSync(new URL(path, import.meta.url), 'utf8')
    // 允许时间滚轮 picker-view；禁止日期/地区等原生 <picker> 抢占自定义日历
    const withoutTimeWheels = source
      .replace(/<picker-view\b[\s\S]*?<\/picker-view>/g, '')
      .replace(/<picker\b[^>]*\bmode=["']time["'][^>]*>[\s\S]*?<\/picker>/g, '')
    assert.doesNotMatch(withoutTimeWheels, /<picker\b|nativePicker/, path)
  }
  {
    const field = readFileSync(new URL('../src/components/DatePickerField.vue', import.meta.url), 'utf8')
    assert.match(field, /class="time-compact"/)
    assert.match(field, /@tap\.stop="emit\('timeopen'\)"/)
    assert.match(field, /nowTime|shanghaiNowTime/)
  }
  const field = readFileSync(new URL(paths[0], import.meta.url), 'utf8')
  assert.match(field, /class="date-trigger"/)
  assert.match(field, /v-if="open" class="calendar"/)
  assert.match(field, /floating/)
  const range = readFileSync(new URL(paths[1], import.meta.url), 'utf8')
  assert.match(range, /v-if="open" class="range-panel"/)
})

test('plan date pickers allow future; mood keeps disableFuture', () => {
  const field = readFileSync(new URL('../src/components/DatePickerField.vue', import.meta.url), 'utf8')
  assert.match(field, /disableFuture/)
  assert.match(field, /props\.disableFuture/)
  const range = readFileSync(new URL('../src/components/DateRangePicker.vue', import.meta.url), 'utf8')
  assert.doesNotMatch(range, /isFutureDay/)
  const mood = readFileSync(new URL('../src/components/MoodCalendar.vue', import.meta.url), 'utf8')
  assert.match(mood, /isFuture/)
  assert.match(mood, /:disabled=/)
  const life = readFileSync(new URL('../src/pages/life/index.vue', import.meta.url), 'utf8')
  assert.match(life, /disable-future/)
  const progress = readFileSync(new URL('../src/pages/progress/index.vue', import.meta.url), 'utf8')
  assert.match(progress, /<DatePickerField[\s\S]*?disable-future/)
  assert.match(progress, /isFutureProgressDate\(draft\.value\.occurred_on\)/)
  assert.match(field, /:disabled="isFutureDay\(day\)"/)
  assert.match(field, /canMoveForward\(12\)/)
})

test('plan date pickers keep time empty until the user selects it', () => {
  const field = readFileSync(new URL('../src/components/DatePickerField.vue', import.meta.url), 'utf8')
  assert.match(field, /props\.showTime && !props\.timeOptional && !props\.timeValue/)
  for (const path of ['../src/pages/followups/index.vue', '../src/pages/life/index.vue']) {
    const page = readFileSync(new URL(path, import.meta.url), 'utf8')
    assert.match(page, /<DatePickerField[\s\S]*?show-time\s+time-optional/)
    assert.match(page, /time: item\.time \|\| ''/)
  }
})

