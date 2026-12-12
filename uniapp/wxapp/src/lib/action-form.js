/** M2-04 action form rules: terminal cards and content/due pairing. */

export const TERMINAL_STATUSES = Object.freeze(['offer', 'closed'])

export function isTerminalStatus(status) {
  return TERMINAL_STATUSES.includes(status)
}

/**
 * Content and due_on must both be set or both empty (clear ends the action).
 * @returns {'' | 'PAIR_REQUIRED' | 'OK_SET' | 'OK_CLEAR'}
 */
export function validateActionPair(content, dueOn) {
  const hasContent = Boolean(String(content || '').trim())
  const hasDue = Boolean(dueOn)
  if (hasContent !== hasDue) return 'PAIR_REQUIRED'
  return hasContent ? 'OK_SET' : 'OK_CLEAR'
}

export function pairErrorMessage(code) {
  if (code === 'PAIR_REQUIRED') return '动作内容和计划日期需一起填写或一起清空；只清空一项会被拒绝'
  return ''
}

export function terminalActionMessage(serverCode) {
  if (serverCode === 'ACTION_NOT_ALLOWED_IN_TERMINAL') {
    return '终态卡片不能新增或改期待处理动作（ACTION_NOT_ALLOWED_IN_TERMINAL）'
  }
  return '终态卡片不展示待处理动作设置；请先将卡片改回非 Offer/结束状态'
}
