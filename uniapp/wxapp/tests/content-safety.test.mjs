import test from 'node:test'
import assert from 'node:assert/strict'
import {
  AVATAR_PENDING_BUDGET_MS,
  CONTENT_SAFETY_MESSAGES,
  describeContentSafetyError,
  extractOperationIdFromUpload,
  interpretAvatarReviewOperation,
  nextAvatarReviewPollDelayMs,
  pollAvatarReview,
  readPendingAvatarReviewOp,
  readPendingAvatarReviewRecord,
  writePendingAvatarReviewOp,
} from '../src/lib/content-safety.js'

test('统一违规文案不暴露策略明细', () => {
  assert.equal(describeContentSafetyError({ code: 'CONTENT_VIOLATION', message: 'risky detail' }), CONTENT_SAFETY_MESSAGES.VIOLATION)
  assert.equal(describeContentSafetyError({ code: 'CONTENT_REVIEW_REQUIRED' }), CONTENT_SAFETY_MESSAGES.REVIEW_REQUIRED)
  assert.equal(describeContentSafetyError({ code: 'CONTENT_CHECK_UNAVAILABLE' }), CONTENT_SAFETY_MESSAGES.UNAVAILABLE)
  assert.equal(describeContentSafetyError({ code: 'CLIENT_UPGRADE_REQUIRED' }), CONTENT_SAFETY_MESSAGES.UPGRADE_REQUIRED)
})

test('头像轮询间隔从 2 秒退避到 30 秒', () => {
  assert.equal(nextAvatarReviewPollDelayMs(0), 2000)
  assert.equal(nextAvatarReviewPollDelayMs(1), 3000)
  assert.equal(nextAvatarReviewPollDelayMs(2), 4500)
  assert.equal(nextAvatarReviewPollDelayMs(20), 30000)
})

test('从 202 响应提取 operation id', () => {
  assert.equal(extractOperationIdFromUpload({ data: { id: '11111111-1111-4111-8111-111111111111' } }), '11111111-1111-4111-8111-111111111111')
  assert.equal(
    extractOperationIdFromUpload({ headers: { Location: '/v1/operations/22222222-2222-4222-8222-222222222222' } }),
    '22222222-2222-4222-8222-222222222222',
  )
})

test('头像审核操作终态解释', () => {
  assert.equal(interpretAvatarReviewOperation({ status: 'processing', id: 'op1' }).state, 'processing')
  assert.equal(interpretAvatarReviewOperation({
    status: 'completed',
    result: { outcome: 'applied', profile: { id: 'u1', display_name: 'A', avatar_url: '/v1/me/avatar' } },
  }).state, 'applied')
  const blocked = interpretAvatarReviewOperation({
    status: 'completed',
    result: { outcome: 'not_applied', error: { code: 'CONTENT_VIOLATION', message: '您发布的内容含违规信息' } },
  })
  assert.equal(blocked.state, 'not_applied')
  assert.equal(blocked.message, CONTENT_SAFETY_MESSAGES.VIOLATION)
  const unavailable = interpretAvatarReviewOperation({
    status: 'completed',
    result: { outcome: 'not_applied', error: { code: 'CONTENT_CHECK_UNAVAILABLE', message: 'bucket detail' } },
  })
  assert.equal(unavailable.message, CONTENT_SAFETY_MESSAGES.UNAVAILABLE)
})

test('轮询在 applied 时停止，离开页面可中断', async () => {
  let calls = 0
  const applied = await pollAvatarReview({
    operationId: 'op-a',
    maxAttempts: 5,
    sleep: async () => {},
    fetchOperation: async () => {
      calls += 1
      return {
        id: 'op-a',
        status: 'completed',
        result: { outcome: 'applied', profile: { id: 'u1' } },
      }
    },
  })
  assert.equal(applied.state, 'applied')
  assert.equal(calls, 1)

  let alive = true
  const stopped = await pollAvatarReview({
    operationId: 'op-b',
    maxAttempts: 5,
    shouldContinue: () => alive,
    sleep: async () => { alive = false },
    fetchOperation: async () => ({ id: 'op-b', status: 'processing' }),
  })
  assert.equal(stopped.state, 'stopped')
})

test('待审 operation id 可读写清理，重复写入保留首次提交时间', () => {
  const bag = new Map()
  const storage = {
    getStorageSync: (key) => bag.get(key),
    setStorageSync: (key, value) => bag.set(key, value),
    removeStorageSync: (key) => bag.delete(key),
  }
  writePendingAvatarReviewOp('op-store', { ...storage, now: () => 1_000 })
  assert.equal(readPendingAvatarReviewOp(storage), 'op-store')
  assert.equal(readPendingAvatarReviewRecord(storage).startedAt, 1_000)
  writePendingAvatarReviewOp('op-store', { ...storage, now: () => 9_000 })
  assert.equal(readPendingAvatarReviewRecord(storage).startedAt, 1_000)
  assert.equal(readPendingAvatarReviewRecord({ getStorageSync: () => 'legacy-op' }).operationId, 'legacy-op')
  writePendingAvatarReviewOp('', storage)
  assert.equal(readPendingAvatarReviewOp(storage), '')
})

test('轮询覆盖审核与转存合计 40 分钟，未到截止不因次数结束', async () => {
  assert.equal(AVATAR_PENDING_BUDGET_MS, 40 * 60 * 1000)
  let clock = 0
  let calls = 0
  const timedOut = await pollAvatarReview({
    operationId: 'op-oss',
    startedAt: 0,
    budgetMs: AVATAR_PENDING_BUDGET_MS,
    now: () => clock,
    sleep: async (ms) => { clock += ms },
    fetchOperation: async () => {
      calls += 1
      return { id: 'op-oss', status: 'processing' }
    },
  })
  assert.equal(timedOut.state, 'timeout')
  assert.equal(timedOut.message, CONTENT_SAFETY_MESSAGES.AVATAR_TIMEOUT)
  assert.ok(calls > 40)
  assert.ok(clock >= AVATAR_PENDING_BUDGET_MS)
})
