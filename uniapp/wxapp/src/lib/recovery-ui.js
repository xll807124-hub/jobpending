/** M3-12 recovery notice / dispute UI rules: one dispute, 202 is not approval. */

const DISPUTE_MESSAGES = {
  DISPUTE_ALREADY_SUBMITTED: '此事项已提出异议，不能重复提交。请查看处理进展。',
  DISPUTE_EXPIRED: '异议期限已过，无法提交。请查看最新站内信。',
  EVENT_CONFIRMATION_PENDING: '相关安全事件仍在确认，请稍后用原内容重试。',
  EVENT_STORE_UNAVAILABLE: '安全事件服务暂不可用，请稍后用原内容重试。',
  RECOVERY_BLOCKED: '相关记录处于安全隔离中，暂不能提交。',
  RESOURCE_NOT_FOUND: '处理事项不存在或不属于当前账号。',
  UNAUTHENTICATED: '登录已失效，请重新登录。',
  SUPPORT_MATERIAL_ALREADY_SUBMITTED: '支持材料已提交过一次，不能重复提交。',
}

const CLEAR_OPERATION_CODES = new Set([
  'DISPUTE_ALREADY_SUBMITTED',
  'DISPUTE_EXPIRED',
  'RESOURCE_NOT_FOUND',
  'SUPPORT_MATERIAL_ALREADY_SUBMITTED',
])

export function disputeErrorMessage(problem) {
  return DISPUTE_MESSAGES[problem?.code] || problem?.message || '请求失败，请稍后重试'
}

export function shouldClearDisputeOperationId(code) {
  return CLEAR_OPERATION_CODES.has(code)
}

export function validateDisputeReason(reason) {
  const trimmed = typeof reason === 'string' ? reason.trim() : ''
  if (!trimmed) return { ok: false, reason: '', error: '请填写异议理由' }
  if ([...trimmed].length > 2000) return { ok: false, reason: trimmed, error: '异议理由最多 2000 字' }
  return { ok: true, reason: trimmed, error: '' }
}

export function validateSupportingMaterial(content) {
  const value = typeof content === 'string' ? content.trim() : ''
  if (!value) return { ok: false, content: '', error: '请填写补充材料' }
  if ([...value].length > 2000) return { ok: false, content: value, error: '补充材料最多 2000 字' }
  return { ok: true, content: value, error: '' }
}

export function canSubmitSupportingMaterial(item, pendingOperationId = '') {
  return Boolean(item?.recovery_blocked && !item.body_recovered && ['disputed', 'escalated'].includes(item.status) && !pendingOperationId)
}

export function canSubmitDispute(item, { now = Date.now(), pendingOperationId = '' } = {}) {
  if (!item || pendingOperationId) return false
  if (item.status !== 'unrecoverable') return false
  if (!item.dispute_deadline_at) return false
  const deadline = Date.parse(item.dispute_deadline_at)
  if (!Number.isFinite(deadline) || deadline <= now) return false
  return true
}

export function disputeBlockedReason(item, { now = Date.now(), pendingOperationId = '' } = {}) {
  if (!item) return '未选择处理事项'
  if (pendingOperationId) return '异议提交正在确认，请保留原理由并查询原操作状态'
  if (item.status === 'disputed') return '此事项已提出异议，不能重复提交'
  if (item.status !== 'unrecoverable') return '当前处理状态不可提交异议'
  if (!item.dispute_deadline_at) return '暂无异议期限信息'
  const deadline = Date.parse(item.dispute_deadline_at)
  if (!Number.isFinite(deadline) || deadline <= now) return '异议期限已过，无法提交'
  return ''
}

export function isDisputeProcessing(status) {
  return status === 'processing' || status === 'pending'
}

export function disputeStatusBanner(status) {
  if (status === 'completed') return '独立安全事件已确认；是否获准以服务端处理状态为准'
  if (isDisputeProcessing(status)) return '异议已在当前账号生效，独立安全事件仍在确认；暂不视为最终完成'
  if (status === 'recovery_blocked') return '安全恢复期间，异议记录需人工核查'
  return '操作状态待核对'
}

export function normalizeNotices(payload) {
  if (Array.isArray(payload)) return payload
  if (Array.isArray(payload?.items)) return payload.items
  if (Array.isArray(payload?.data)) return payload.data
  return []
}
