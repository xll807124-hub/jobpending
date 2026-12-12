import test from 'node:test'
import assert from 'node:assert/strict'
import {
  formatActionEventLine,
  formatDisplayDateTime,
  progressKindLabel,
} from '../wxapp/src/lib/datetime-display.js'

test('date-only values become Chinese calendar labels', () => {
  assert.equal(formatDisplayDateTime('2026-12-05'), '2026年12月05日')
  assert.equal(formatDisplayDateTime(''), '')
  assert.equal(formatDisplayDateTime(null), '')
})

test('ISO datetimes use Shanghai wall time with HH:mm', () => {
  assert.equal(formatDisplayDateTime('2026-12-04T02:00:32.246Z'), '2026年12月04日 10:00')
  assert.equal(formatDisplayDateTime('2026-12-04T02:00:39.862Z', { withTime: true }), '2026年12月04日 10:00')
  assert.equal(formatDisplayDateTime('2026-12-04T02:00:39.862Z', { withTime: false }), '2026年12月04日')
})

test('action event lines translate created and keep plan date', () => {
  assert.equal(
    formatActionEventLine({
      occurred_at: '2026-12-04T02:00:39.862Z',
      event_type: 'created',
      new_due_on: '2026-12-05',
    }),
    '设定动作 · 2026年12月04日 10:00 · 计划 2026年12月05日',
  )
  assert.equal(progressKindLabel('other'), '其他')
})
