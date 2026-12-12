import { test } from 'node:test'
import { deepStrictEqual } from 'node:assert'
import { collectPlanMarkedDates } from '../src/lib/calendar-marks.js'

test('marks completed local plans, cloud plans, and available follow-ups once per date', () => {
  deepStrictEqual(collectPlanMarkedDates({
    actions: [{ due_on: '2026-12-10' }],
    historyDates: ['2026-12-09', '2026-12-10', 'invalid'],
    retainedActions: [{ due_on: '2026-12-11', status: 'completed' }],
    localPlans: [{ date: '2026-12-10', done: true }],
    cloudPlans: [{ date: '2026-12-12', done: true }],
    selectedDayPlans: [{ date: '2026-12-12' }, { date: '' }],
  }), ['2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12'])
})
