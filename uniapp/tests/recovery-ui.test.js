import test from 'node:test'
import assert from 'node:assert/strict'
import {
  canSubmitDispute,
  canSubmitSupportingMaterial,
  disputeBlockedReason,
  disputeErrorMessage,
  disputeStatusBanner,
  isDisputeProcessing,
  normalizeNotices,
  shouldClearDisputeOperationId,
  validateDisputeReason,
  validateSupportingMaterial,
} from '../wxapp/src/lib/recovery-ui.js'

const base = {
  status: 'unrecoverable',
  dispute_deadline_at: '2026-12-31T00:00:00.000Z',
}

test('only unrecoverable cases before deadline can submit one dispute', () => {
  const now = Date.parse('2026-12-01T00:00:00.000Z')
  assert.equal(canSubmitDispute(base, { now }), true)
  assert.equal(canSubmitDispute({ ...base, status: 'disputed' }, { now }), false)
  assert.equal(canSubmitDispute(base, { now, pendingOperationId: 'op' }), false)
  assert.equal(canSubmitDispute({ ...base, dispute_deadline_at: '2026-11-01T00:00:00.000Z' }, { now }), false)
  assert.match(disputeBlockedReason({ ...base, status: 'disputed' }, { now }), /不能重复提交/)
  assert.match(disputeBlockedReason(base, { now, pendingOperationId: 'op' }), /正在确认/)
})

test('supporting materials require a blocked case and one in-flight submission', () => {
  const item = { status: 'disputed', recovery_blocked: true, body_recovered: false }
  assert.equal(canSubmitSupportingMaterial(item), true)
  assert.equal(canSubmitSupportingMaterial(item, 'operation'), false)
  assert.equal(canSubmitSupportingMaterial({ ...item, body_recovered: true }), false)
  assert.equal(canSubmitSupportingMaterial({ ...item, status: 'closed' }), false)
  assert.equal(validateSupportingMaterial(' 说明 ').content, '说明')
  assert.equal(validateSupportingMaterial(' ').ok, false)
  assert.equal(validateSupportingMaterial('字'.repeat(2001)).ok, false)
})

test('202 processing is not treated as approved and keeps clear messaging', () => {
  assert.equal(isDisputeProcessing('processing'), true)
  assert.match(disputeStatusBanner('processing'), /暂不视为最终完成/)
  assert.match(disputeStatusBanner('completed'), /以服务端处理状态为准/)
})

test('terminal dispute errors clear operation id; retryable ones keep it', () => {
  assert.equal(shouldClearDisputeOperationId('DISPUTE_ALREADY_SUBMITTED'), true)
  assert.equal(shouldClearDisputeOperationId('DISPUTE_EXPIRED'), true)
  assert.equal(shouldClearDisputeOperationId('EVENT_STORE_UNAVAILABLE'), false)
  assert.match(disputeErrorMessage({ code: 'DISPUTE_EXPIRED' }), /期限已过/)
})

test('reason validation and notices normalization', () => {
  assert.equal(validateDisputeReason('  ').ok, false)
  assert.equal(validateDisputeReason('请核对').ok, true)
  assert.equal(validateDisputeReason('字'.repeat(2001)).ok, false)
  assert.deepEqual(normalizeNotices([{ id: '1' }]), [{ id: '1' }])
  assert.deepEqual(normalizeNotices({ items: [{ id: '2' }] }), [{ id: '2' }])
  assert.deepEqual(normalizeNotices(null), [])
})
