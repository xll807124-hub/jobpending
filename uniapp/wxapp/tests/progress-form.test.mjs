import test from 'node:test'
import assert from 'node:assert/strict'
import { chinaToday, isFutureProgressDate } from '../src/lib/progress-form.js'

test('progress occurrence date stops at the current Shanghai day', () => {
  const beforeMidnight = chinaToday(Date.parse('2026-12-12T15:59:59Z'))
  assert.equal(beforeMidnight, '2026-12-12')
  assert.equal(isFutureProgressDate('2026-12-11', beforeMidnight), false)
  assert.equal(isFutureProgressDate('2026-12-12', beforeMidnight), false)
  assert.equal(isFutureProgressDate('2026-12-13', beforeMidnight), true)

  const afterMidnight = chinaToday(Date.parse('2026-12-12T16:00:00Z'))
  assert.equal(afterMidnight, '2026-12-13')
  assert.equal(isFutureProgressDate('2026-12-13', afterMidnight), false)
  assert.equal(isFutureProgressDate('2026-12-14', afterMidnight), true)
})
