import { test } from 'node:test'
import { deepStrictEqual, equal } from 'node:assert/strict'
import { actionCalendarRange } from '../src/lib/action-calendar.js'

test('month calendar range covers leading and trailing days within the 42-day API limit', () => {
  deepStrictEqual(actionCalendarRange('2026-12'), { from: '2026-11-30', to: '2027-01-10' })
  deepStrictEqual(actionCalendarRange('2027-02'), { from: '2027-02-01', to: '2027-03-14' })
  const { from, to } = actionCalendarRange('2026-08')
  equal((Date.parse(to) - Date.parse(from)) / 86400000, 41)
})
