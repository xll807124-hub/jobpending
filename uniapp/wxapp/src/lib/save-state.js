/** Shared draft keys and save-state labels. Local drafts are never cloud-saved. */

export const DRAFT_KEYS = Object.freeze({
  card: 'gap_card_draft',
  progress: 'gap_progress_draft',
  action: 'gap_action_draft',
})

/** Ephemeral CLOUD-06 keys that must not cross accounts. */
export const LIFE_SESSION_KEYS = Object.freeze({
  lifePlanCursor: 'gap_life_plan_cursor',
  storiesCursor: 'gap_stories_cursor',
  interviewsCursor: 'gap_interviews_cursor',
  skillsCursor: 'gap_skills_cursor',
  lifeExportOp: 'gap_life_export_op',
  lifeImportOp: 'gap_life_import_op',
})

export function clearAllDrafts() {
  for (const key of Object.values(DRAFT_KEYS)) {
    try { uni.removeStorageSync(key) } catch { /* keep clearing remaining keys */ }
  }
  for (const key of Object.values(LIFE_SESSION_KEYS)) {
    try { uni.removeStorageSync(key) } catch { /* keep clearing remaining keys */ }
  }
}

export function readDraft(key) {
  try {
    const value = uni.getStorageSync(key)
    return value && typeof value === 'object' ? value : null
  } catch {
    return null
  }
}

export function writeDraft(key, value) {
  if (!value || typeof value !== 'object') return
  uni.setStorageSync(key, value)
}

export function clearDraft(key) {
  try { uni.removeStorageSync(key) } catch { /* ignore */ }
}

/**
 * @param {'idle'|'local_draft'|'submitting'|'processing'|'cloud_saved'|'session_expired'} kind
 * @returns {string}
 */
export function describeSaveState(kind) {
  switch (kind) {
    case 'local_draft':
      return '仅保存在本机（本机草稿，关闭或换设备后不保证可见）'
    case 'submitting':
      return '提交中'
    case 'processing':
      return '提交中：结果确认中，请保留原操作 ID 查询或重试，此时不能当作云端完成'
    case 'cloud_saved':
      return '已保存到云端'
    case 'session_expired':
      return '登录已过期；当前输入仍保留在本页，重新登录后再提交'
    default:
      return '未提交内容不会写成云端已保存'
  }
}

export function resolveFormSaveState({ hasDraft, busy, operationId, sessionExpired }) {
  if (sessionExpired) return 'session_expired'
  if (busy) return 'submitting'
  if (operationId) return 'processing'
  if (hasDraft) return 'local_draft'
  return 'idle'
}
