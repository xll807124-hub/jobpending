/**
 * CS-04 / CS-08B: content-safety copy, avatar async review interpretation, and poll timing.
 * Messages follow the frozen contract — do not surface policy detail from WeChat.
 * Review stays processing for up to 35 minutes; a passed review may stay processing
 * for up to 5 more minutes while the private object is stored. The client must not
 * time out during that transfer window.
 */

export const CONTENT_SAFETY_MESSAGES = Object.freeze({
  VIOLATION: '您发布的内容含违规信息',
  REVIEW_REQUIRED: '内容暂未通过审核，请修改后重试',
  UNAVAILABLE: '内容检测暂不可用，请稍后重试',
  UPGRADE_REQUIRED: '请更新候职录后再上传头像',
  AVATAR_REVIEWING: '头像审核中，通过后自动更新',
  AVATAR_TIMEOUT: '头像审核超时，请稍后重试',
})

const AVATAR_REVIEW_HEADER = 'async-v1'
const AVATAR_REVIEW_STORAGE_KEY = 'gap-avatar-review-op-v1'

/** WeChat review window, then private-object transfer. Client budget is the sum. */
export const AVATAR_REVIEW_WAIT_MS = 35 * 60 * 1000
export const AVATAR_OSS_TRANSFER_WAIT_MS = 5 * 60 * 1000
export const AVATAR_PENDING_BUDGET_MS = AVATAR_REVIEW_WAIT_MS + AVATAR_OSS_TRANSFER_WAIT_MS

export function avatarReviewCapabilityHeader() {
  return { 'X-Avatar-Review': AVATAR_REVIEW_HEADER }
}

export function describeContentSafetyError(error) {
  const nested = error?.result?.error && typeof error.result.error === 'object' ? error.result.error : null
  const code = error?.code || nested?.code || ''
  if (code === 'CONTENT_VIOLATION') return CONTENT_SAFETY_MESSAGES.VIOLATION
  if (code === 'CONTENT_REVIEW_REQUIRED') return CONTENT_SAFETY_MESSAGES.REVIEW_REQUIRED
  if (code === 'CONTENT_CHECK_UNAVAILABLE') return CONTENT_SAFETY_MESSAGES.UNAVAILABLE
  if (code === 'CLIENT_UPGRADE_REQUIRED') return CONTENT_SAFETY_MESSAGES.UPGRADE_REQUIRED
  if (code === 'AVATAR_REVIEW_SUPERSEDED') return '已有更新的头像提交，请以最新资料为准'
  const message = typeof error?.message === 'string' ? error.message.trim() : ''
  if (message === CONTENT_SAFETY_MESSAGES.VIOLATION) return message
  if (message === CONTENT_SAFETY_MESSAGES.REVIEW_REQUIRED) return message
  if (message === CONTENT_SAFETY_MESSAGES.UNAVAILABLE) return message
  return ''
}

/** attemptIndex starts at 0: 2s, then backoff toward 30s. */
export function nextAvatarReviewPollDelayMs(attemptIndex = 0) {
  const index = Number.isInteger(attemptIndex) && attemptIndex >= 0 ? attemptIndex : 0
  return Math.min(30000, Math.round(2000 * (1.5 ** index)))
}

export function extractOperationIdFromUpload({ data, headers, fallback = '' } = {}) {
  if (data && typeof data === 'object') {
    if (typeof data.id === 'string' && data.id.trim()) return data.id.trim()
    if (typeof data.operation_id === 'string' && data.operation_id.trim()) return data.operation_id.trim()
  }
  const location = headers?.Location || headers?.location || ''
  const match = String(location).match(/\/operations\/([0-9a-fA-F-]{8}-[0-9a-fA-F-]{4}-[0-9a-fA-F-]{4}-[0-9a-fA-F-]{4}-[0-9a-fA-F-]{12})/)
  if (match) return match[1]
  return typeof fallback === 'string' ? fallback : ''
}

export function interpretAvatarReviewOperation(operation) {
  if (!operation || typeof operation !== 'object') return { state: 'unknown' }
  const operationId = typeof operation.id === 'string' ? operation.id : ''
  if (operation.status === 'processing') {
    return { state: 'processing', operationId, message: CONTENT_SAFETY_MESSAGES.AVATAR_REVIEWING }
  }
  if (operation.status === 'completed') {
    const outcome = operation.result?.outcome
    if (outcome === 'applied') {
      return {
        state: 'applied',
        operationId,
        profile: operation.result?.profile || null,
        message: typeof operation.message === 'string' ? operation.message : '审核通过',
      }
    }
    if (outcome === 'not_applied') {
      const err = operation.result?.error && typeof operation.result.error === 'object'
        ? operation.result.error
        : { code: 'CONTENT_VIOLATION', message: CONTENT_SAFETY_MESSAGES.VIOLATION }
      return {
        state: 'not_applied',
        operationId,
        error: err,
        message: describeContentSafetyError(err) || CONTENT_SAFETY_MESSAGES.VIOLATION,
      }
    }
  }
  if (operation.status === 'failed') {
    return {
      state: 'failed',
      operationId,
      message: describeContentSafetyError(operation) || operation.message || CONTENT_SAFETY_MESSAGES.UNAVAILABLE,
    }
  }
  return { state: 'unknown', operationId }
}

export async function pollAvatarReview({
  operationId,
  fetchOperation,
  shouldContinue = () => true,
  sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms)),
  now = () => Date.now(),
  startedAt,
  budgetMs = AVATAR_PENDING_BUDGET_MS,
  maxAttempts = 1500,
} = {}) {
  if (!operationId || typeof fetchOperation !== 'function') {
    return { state: 'unknown', message: CONTENT_SAFETY_MESSAGES.UNAVAILABLE }
  }
  const origin = Number.isFinite(startedAt) && startedAt > 0 ? startedAt : now()
  const budget = Number.isFinite(budgetMs) && budgetMs > 0 ? budgetMs : AVATAR_PENDING_BUDGET_MS
  const deadline = origin + budget
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    if (!shouldContinue()) return { state: 'stopped', operationId }
    if (now() >= deadline) break
    const operation = await fetchOperation(operationId)
    const interpreted = interpretAvatarReviewOperation(operation)
    if (interpreted.state !== 'processing' && interpreted.state !== 'unknown') return interpreted
    if (!shouldContinue()) return { state: 'stopped', operationId }
    const remaining = deadline - now()
    if (remaining <= 0) break
    await sleep(Math.min(nextAvatarReviewPollDelayMs(attempt), remaining))
  }
  return { state: 'timeout', operationId, message: CONTENT_SAFETY_MESSAGES.AVATAR_TIMEOUT }
}

function storageReader(getStorageSync) {
  if (typeof getStorageSync === 'function') return getStorageSync
  if (typeof uni !== 'undefined' && typeof uni.getStorageSync === 'function') return (key) => uni.getStorageSync(key)
  return () => ''
}

export function readPendingAvatarReviewRecord({ getStorageSync } = {}) {
  const read = storageReader(getStorageSync)
  try {
    const value = read(AVATAR_REVIEW_STORAGE_KEY)
    if (typeof value === 'string' && value.trim()) return { operationId: value.trim(), startedAt: 0 }
    if (value && typeof value === 'object' && typeof value.operationId === 'string' && value.operationId.trim()) {
      const startedAt = Number(value.startedAt)
      return { operationId: value.operationId.trim(), startedAt: Number.isFinite(startedAt) && startedAt > 0 ? startedAt : 0 }
    }
  } catch { /* ignore */ }
  return { operationId: '', startedAt: 0 }
}

export function readPendingAvatarReviewOp(options) {
  return readPendingAvatarReviewRecord(options).operationId
}

export function writePendingAvatarReviewOp(operationId, { setStorageSync, removeStorageSync, getStorageSync, startedAt, now = () => Date.now() } = {}) {
  const write = typeof setStorageSync === 'function' ? setStorageSync : (key, value) => uni.setStorageSync(key, value)
  const remove = typeof removeStorageSync === 'function' ? removeStorageSync : (key) => uni.removeStorageSync(key)
  if (!operationId) {
    try { remove(AVATAR_REVIEW_STORAGE_KEY) } catch { /* ignore */ }
    return
  }
  const existing = readPendingAvatarReviewRecord({ getStorageSync })
  const preserved = existing.operationId === operationId ? existing.startedAt : 0
  const explicit = Number(startedAt)
  const stamp = Number.isFinite(explicit) && explicit > 0 ? explicit : (preserved || now())
  try { write(AVATAR_REVIEW_STORAGE_KEY, { operationId, startedAt: stamp }) } catch { /* ignore */ }
}

export { AVATAR_REVIEW_STORAGE_KEY }
