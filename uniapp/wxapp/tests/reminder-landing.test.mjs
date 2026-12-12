import test from 'node:test'
import assert from 'node:assert/strict'
import { recordReminderEntry, recordReminderPageQuery, pendingReminderPlanId, clearReminderPlanId } from '../src/lib/reminder-landing.js'

const planId = '123e4567-e89b-42d3-a456-426614174000'

test('warm launch into existing plan tab keeps the notification target until login', () => {
  clearReminderPlanId()
  assert.equal(recordReminderEntry({ path: 'pages/followups/index', query: { plan_id: planId } }), planId)
  assert.equal(pendingReminderPlanId(), planId)
  clearReminderPlanId()
  assert.equal(pendingReminderPlanId(), '')
})

test('cold page load accepts only a valid plan id and unrelated app entry clears old target', () => {
  assert.equal(recordReminderPageQuery({ plan_id: planId }), planId)
  assert.equal(recordReminderEntry({ path: 'pages/home/index', query: { plan_id: planId } }), '')
  assert.equal(recordReminderPageQuery({ plan_id: 'not-an-id' }), '')
})
