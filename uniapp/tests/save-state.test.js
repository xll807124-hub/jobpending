import test from 'node:test'
import assert from 'node:assert/strict'
import { describeSaveState, resolveFormSaveState } from '../wxapp/src/lib/save-state.js'

test('local draft is never described as cloud saved', () => {
  assert.match(describeSaveState('local_draft'), /仅保存在本机/)
  assert.match(describeSaveState('local_draft'), /本机草稿/)
  assert.doesNotMatch(describeSaveState('local_draft'), /已保存到云端/)
  assert.doesNotMatch(describeSaveState('local_draft'), /待同步/)
  assert.doesNotMatch(describeSaveState('processing'), /已保存到云端/)
  assert.match(describeSaveState('processing'), /不能当作云端完成/)
  assert.match(describeSaveState('submitting'), /^提交中$/)
  assert.match(describeSaveState('cloud_saved'), /已保存到云端/)
})

test('resolveFormSaveState prefers session expiry and processing over draft', () => {
  assert.equal(resolveFormSaveState({ hasDraft: true, busy: false, operationId: '', sessionExpired: true }), 'session_expired')
  assert.equal(resolveFormSaveState({ hasDraft: true, busy: true, operationId: 'op', sessionExpired: false }), 'submitting')
  assert.equal(resolveFormSaveState({ hasDraft: true, busy: false, operationId: 'op', sessionExpired: false }), 'processing')
  assert.equal(resolveFormSaveState({ hasDraft: true, busy: false, operationId: '', sessionExpired: false }), 'local_draft')
  assert.equal(resolveFormSaveState({ hasDraft: false, busy: false, operationId: '', sessionExpired: false }), 'idle')
})
