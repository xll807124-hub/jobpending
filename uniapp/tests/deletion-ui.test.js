import test from 'node:test'
import assert from 'node:assert/strict'
import {
  canDiscardDeletedCard,
  canRestoreDeletedCard,
  discardErrorMessage,
  isDiscardCompleted,
  isOperationProcessing,
  processingBanner,
  restoreBlockedReason,
} from '../wxapp/src/lib/deletion-ui.js'

test('processing is not treated as completed and blocks restore', () => {
  assert.equal(isOperationProcessing('processing'), true)
  assert.equal(isOperationProcessing('completed'), false)
  assert.match(processingBanner('processing'), /确认中/)
  const card = { id: 'c1', version: 2, operation_status: 'completed', restore_expires_at: '2026-12-31T00:00:00Z' }
  assert.equal(canRestoreDeletedCard(card, { status: 'processing' }), false)
  assert.match(restoreBlockedReason(card, { status: 'processing' }), /稍后再恢复|确认中/)
  assert.equal(canDiscardDeletedCard(card, { status: 'processing' }), false)
})

test('only completed deletion confirmation enables restore', () => {
  assert.equal(canRestoreDeletedCard({ operation_status: 'processing' }), false)
  assert.equal(canRestoreDeletedCard({ operation_status: 'completed' }), true)
  assert.match(restoreBlockedReason({ operation_status: 'processing' }), /暂不可恢复|确认中/)
})

test('discard completes only when status completed and result.discarded', () => {
  assert.equal(isDiscardCompleted({ status: 'processing', result: { discarded: true } }), false)
  assert.equal(isDiscardCompleted({ status: 'completed', result: { discarded: false } }), false)
  assert.equal(isDiscardCompleted({ status: 'completed', result: { discarded: true } }), true)
  assert.equal(canDiscardDeletedCard({ id: 'c1', version: 3, operation_status: 'completed' }), true)
  assert.equal(canDiscardDeletedCard({ id: 'c1', operation_status: 'completed' }), false)
  assert.match(discardErrorMessage({ code: 'CARD_ALREADY_DISCARDED' }), /已经彻底删除/)
  assert.match(discardErrorMessage({ code: 'CARD_DISCARDED' }), /无法恢复/)
})
