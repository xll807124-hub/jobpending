export const STATUS_OPTIONS = [
  ['pending_application', '待投递'],
  ['applied', '已投递'],
  ['contacting', '沟通中'],
  ['interviewing', '面试中'],
  ['offer', 'Offer'],
  ['closed', '结束'],
]

export function statusLabel(code) {
  return STATUS_OPTIONS.find(item => item[0] === code)?.[1] || code || '未知'
}

export function statusClassIndex(code) {
  const index = STATUS_OPTIONS.findIndex(item => item[0] === code)
  return index >= 0 ? index : 5
}

export function companyMark(card) {
  const source = (card?.company || card?.title || '?').trim()
  return source.slice(0, 1) || '?'
}
