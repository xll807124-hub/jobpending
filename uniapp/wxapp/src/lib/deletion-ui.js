/** M3-06 delete / restore / discard UI rules: processing is not completion. */

export function isOperationProcessing(status) {
  return status === 'processing' || status === 'pending'
}

export function isOperationCompleted(status) {
  return status === 'completed'
}

/** Discard is done only when operation completed and result.discarded is true. */
export function isDiscardCompleted(operation) {
  return isOperationCompleted(operation?.status) && operation?.result?.discarded === true
}

export function canRestoreDeletedCard(card, activeOperation = null) {
  if (!card) return false
  if (activeOperation && isOperationProcessing(activeOperation.status)) return false
  return card.operation_status === 'completed'
}

export function canDiscardDeletedCard(card, activeOperation = null) {
  if (!card?.id || !Number.isInteger(card.version) || card.version < 1) return false
  if (activeOperation && isOperationProcessing(activeOperation.status)) return false
  return card.operation_status === 'completed'
}

export function restoreBlockedReason(card, activeOperation = null) {
  if (activeOperation && isOperationProcessing(activeOperation.status)) {
    return '上一项操作还在确认中，稍后再恢复，避免互相冲突。'
  }
  if (!card) return '没有可恢复的记录'
  if (card.operation_status !== 'completed') {
    return '这条删除还在确认中，确认完成前暂不可恢复。'
  }
  return ''
}

export function discardBlockedReason(card, activeOperation = null) {
  if (activeOperation && isOperationProcessing(activeOperation.status)) {
    return '上一项操作还在确认中，稍后再彻底删除。'
  }
  if (!card) return '没有可删除的记录'
  if (!Number.isInteger(card.version) || card.version < 1) return '缺少卡片版本，请刷新后再试'
  if (card.operation_status !== 'completed') {
    return '这条删除还在确认中，确认完成前暂不可彻底删除。'
  }
  return ''
}

export function discardErrorMessage(problem) {
  const code = problem?.code
  if (code === 'CARD_ALREADY_DISCARDED') return '这条记录已经彻底删除'
  if (code === 'CARD_NOT_DELETED') return '只能彻底删除回收站里的记录'
  if (code === 'CARD_DISCARDED') return '这条记录已彻底删除，无法恢复'
  if (code === 'VERSION_CONFLICT') return '记录已变更，请刷新后再试'
  if (code === 'DATA_CONTROL_DISABLED') return '当前环境暂未开放彻底删除'
  if (code === 'EVENT_CONFIRMATION_PENDING' || code === 'EVENT_STORE_UNAVAILABLE') {
    return '安全记录确认中，请稍后再试'
  }
  if (code === 'RECOVERY_BLOCKED') return '记录正在隔离核查，暂不可彻底删除'
  return problem?.message || '彻底删除失败，请稍后重试'
}

export function processingBanner(status) {
  if (isOperationCompleted(status)) return '已完成'
  if (isOperationProcessing(status)) return '还在确认中，请稍后再看结果'
  return '状态待确认'
}
