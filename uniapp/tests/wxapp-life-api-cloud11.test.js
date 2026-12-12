import test from 'node:test'
import assert from 'node:assert/strict'
import {
  planToCloudBody,
  planFromCloud,
  planScheduleEchoed,
  isProcessingResult,
  isUnknownPlanFieldError,
  isUnknownFilterError,
} from '../wxapp/src/lib/life-plan-fields.js'

test('planToCloudBody includes time and important by default', () => {
  assert.deepEqual(
    planToCloudBody({ date: '2026-12-04', title: '散步', category: '运动', time: '18:30', important: true, done: false }),
    {
      day: '2026-12-04',
      title: '散步',
      category: '运动',
      done: false,
      time: '18:30',
      important: true,
    },
  )
})

test('planToCloudBody can omit schedule for legacy fallback', () => {
  assert.deepEqual(
    planToCloudBody({ day: '2026-12-04', title: '散步', time: '18:30', important: true }, { includeSchedule: false }),
    {
      day: '2026-12-04',
      title: '散步',
      category: '生活',
      done: false,
    },
  )
})

test('planFromCloud maps schedule fields for list echo', () => {
  assert.deepEqual(
    planFromCloud({
      id: 'p1',
      day: '2026-12-04',
      title: '复盘',
      category: '学习',
      done: false,
      time: '09:15',
      important: true,
      version: 2,
      interview_review_id: 'r1',
      created_at: 't0',
      updated_at: 't1',
    }),
    {
      id: 'p1',
      title: '复盘',
      category: '学习',
      date: '2026-12-04',
      day: '2026-12-04',
      done: false,
      time: '09:15',
      important: true,
      version: 2,
      interview_review_id: 'r1',
      source: 'cloud',
      created_at: 't0',
      updated_at: 't1',
    },
  )
})

test('planScheduleEchoed requires matching time and important', () => {
  assert.equal(planScheduleEchoed({ time: '10:00', important: true }, { time: '10:00', important: true }), true)
  assert.equal(planScheduleEchoed({ time: null, important: false }, { time: '', important: false }), true)
  assert.equal(planScheduleEchoed({ time: '10:00', important: false }, { time: '10:00', important: true }), false)
  assert.equal(planScheduleEchoed({ important: true }, { time: '10:00', important: true }), false)
})

test('processing and unknown-field helpers stay precise', () => {
  assert.equal(isProcessingResult({ httpStatus: 202 }), true)
  assert.equal(isProcessingResult({ status: 'processing' }), true)
  assert.equal(isProcessingResult({ id: 'ok', version: 1 }), false)
  assert.equal(isUnknownPlanFieldError({ code: 'VALIDATION_FAILED', message: 'Unknown life plan field: time' }), true)
  assert.equal(isUnknownFilterError({ code: 'VALIDATION_FAILED', message: 'Unknown filter: q' }), true)
  assert.equal(isUnknownFilterError({ code: 'VALIDATION_FAILED', message: 'bad day' }), false)
})
