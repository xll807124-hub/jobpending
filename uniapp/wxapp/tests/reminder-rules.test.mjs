import test from 'node:test'
import assert from 'node:assert/strict'
import { canInspectPlanReminder, canSubscribeExistingPlan, hasFutureReminderStart, reminderKindOnPlanSave, shouldRequestPlanReminderOnSave } from '../src/lib/reminder-rules.js'

const now = Date.parse('2026-12-10T13:00:00+08:00')
const plan = { id: 'plan', source: 'cloud', date: '2026-12-10', time: '14:00', done: false }

test('only a future cloud plan with a Shanghai start time exposes reminder status', () => {
  assert.equal(canInspectPlanReminder(plan, now), true)
  assert.equal(canInspectPlanReminder({ ...plan, source: 'local' }, now), false)
  assert.equal(canInspectPlanReminder({ ...plan, done: true }, now), false)
  assert.equal(canInspectPlanReminder({ ...plan, time: '' }, now), false)
  assert.equal(canInspectPlanReminder(plan, Date.parse('2026-12-10T14:00:00+08:00')), false)
  assert.equal(canInspectPlanReminder(plan, now, false), false)
  assert.equal(hasFutureReminderStart('2026-12-11', '00:30', Date.parse('2026-12-10T23:30:00+08:00')), true)
  assert.equal(hasFutureReminderStart('2026-12-10', '13:00', now), false)
})

test('renewal appears only when no valid reservation exists and preference allows it', () => {
  assert.equal(canSubscribeExistingPlan(plan, { template_id: 'test-template', plan_status: 'needs_subscription', preferences: { before_start: true } }, now), true)
  assert.equal(canSubscribeExistingPlan(plan, { template_id: 'test-template', plan_status: 'not_subscribed', preferences: { before_start: true } }, now), true)
  for (const status of ['scheduled', 'sent', 'delivery_unknown', 'disabled']) {
    assert.equal(canSubscribeExistingPlan(plan, { plan_status: status }, now), false)
  }
  assert.equal(canSubscribeExistingPlan(plan, { template_id: 'test-template', plan_status: 'needs_subscription', preferences: { before_start: false } }, now), false)
  assert.equal(canSubscribeExistingPlan(plan, { plan_status: 'needs_subscription' }, now), false)
})

test('save requests one plan reminder only for eligible future cloud plans', () => {
  const draft = { date: plan.date, time: plan.time, title: '面试准备' }
  const options = { nowMs: now }
  assert.equal(shouldRequestPlanReminderOnSave(draft, options), true)
  assert.equal(shouldRequestPlanReminderOnSave({ ...draft, id: 'plan', source: 'cloud' }, { ...options, state: { plan_status: 'not_subscribed' } }), true)
  assert.equal(shouldRequestPlanReminderOnSave({ ...draft, id: 'plan', source: 'cloud' }, { ...options, state: { plan_status: 'needs_subscription' } }), true)
  assert.equal(shouldRequestPlanReminderOnSave({ ...draft, id: 'plan', source: 'cloud' }, { ...options, state: { plan_status: 'scheduled' } }), false)
  assert.equal(shouldRequestPlanReminderOnSave({ ...draft, id: 'plan', source: 'cloud' }, options), false)
  assert.equal(shouldRequestPlanReminderOnSave(draft, { ...options, saveLocal: true }), false)
  assert.equal(shouldRequestPlanReminderOnSave({ ...draft, source: 'local' }, options), false)
  assert.equal(shouldRequestPlanReminderOnSave({ ...draft, done: true }, options), false)
  assert.equal(shouldRequestPlanReminderOnSave({ ...draft, time: '' }, options), false)
  assert.equal(shouldRequestPlanReminderOnSave(draft, { ...options, miniProgram: false }), false)
})

test('new date-only cloud items ask for a daily credit on save', () => {
  const draft = { date: '2026-12-12', time: '', title: '整理材料' }
  assert.equal(reminderKindOnPlanSave(draft, { nowMs: now, miniProgram: true }), 'daily')
  assert.equal(reminderKindOnPlanSave({ ...draft, time: '14:00' }, { nowMs: now, miniProgram: true }), 'before_start')
  assert.equal(reminderKindOnPlanSave({ ...draft, id: 'existing', source: 'cloud' }, { nowMs: now, miniProgram: true }), null)
  assert.equal(reminderKindOnPlanSave({ ...draft, source: 'local' }, { nowMs: now, miniProgram: true }), null)
  assert.equal(reminderKindOnPlanSave(draft, { nowMs: now, miniProgram: true, saveLocal: true }), null)
  assert.equal(reminderKindOnPlanSave(draft, { nowMs: now, miniProgram: false }), null)
})
