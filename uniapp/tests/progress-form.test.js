import test from 'node:test'
import assert from 'node:assert/strict'
import { chinaToday, defaultUpdateCurrentStatus } from '../wxapp/src/lib/progress-form.js'

test('today defaults update_current_status on; history defaults off', () => {
  const today = chinaToday()
  assert.equal(defaultUpdateCurrentStatus(today, today), true)
  assert.equal(defaultUpdateCurrentStatus('2020-01-01', today), false)
  assert.equal(defaultUpdateCurrentStatus('', today), false)
})
