const DEFAULT_STATE = () => ({ profile: { name: '求职者' }, jobs: [] })

/** Read legacy card data without ever overwriting unreadable or unbacked data. */
export function loadCardStorage({ getStorageSync, setStorageSync, key, backupKey, migrateJob }) {
  let saved
  try {
    saved = getStorageSync(key)
  } catch {
    return { state: DEFAULT_STATE(), warning: '本机投递卡读取失败，已暂停写入以保护原记录。请检查设备存储后重新打开小程序。', readable: false, writable: false }
  }
  if (saved === undefined || saved === null || saved === '') {
    return { state: DEFAULT_STATE(), warning: '', readable: true, writable: true }
  }
  let parsed
  try {
    parsed = typeof saved === 'string' ? JSON.parse(saved) : saved
  } catch {
    return { state: DEFAULT_STATE(), warning: '本机投递卡格式无法读取，已暂停写入以保护原记录。请勿清除小程序数据。', readable: false, writable: false }
  }
  if (parsed?.version !== 1 || !Array.isArray(parsed.data?.jobs)) {
    return { state: DEFAULT_STATE(), warning: '本机投递卡格式不受支持，已暂停写入以保护原记录。请勿清除小程序数据。', readable: false, writable: false }
  }
  let jobs
  try {
    jobs = parsed.data.jobs.map(migrateJob)
  } catch {
    return { state: DEFAULT_STATE(), warning: '本机投递卡包含无法读取的记录，已暂停写入以保护原记录。请勿清除小程序数据。', readable: false, writable: false }
  }
  const state = { profile: { name: parsed.data.profile?.name || '小满' }, jobs }
  try {
    if (!getStorageSync(backupKey)) setStorageSync(backupKey, parsed)
  } catch {
    return { state, warning: '旧投递卡备份失败，已暂停写入以保护原记录。请检查设备存储后重新打开小程序。', readable: true, writable: false }
  }
  return { state, warning: '', readable: true, writable: true }
}
