import { reactive, watch } from 'vue'
import { makeSeed, migrateJob } from './domain'
const KEY = 'kongdangqi-v1'
const LEGACY_KEY = 'kongdangqi-v1-before-card-migration'
let initial = { ...makeSeed(), plan: { tasks: [], learning: null, habits: {} } }
let warning = ''
try {
  const saved = JSON.parse(localStorage.getItem(KEY) || 'null')
  if (saved?.version === 1 && Array.isArray(saved.data?.jobs)) {
    try {
      if (!localStorage.getItem(LEGACY_KEY)) localStorage.setItem(LEGACY_KEY, JSON.stringify(saved))
    } catch { warning = '旧版记录备份失败，请检查浏览器存储空间。' }
    initial = { profile: { name: saved.data.profile?.name || '小满' }, jobs: saved.data.jobs.map(migrateJob), plan: {
      tasks: Array.isArray(saved.data.plan?.tasks) ? saved.data.plan.tasks : [],
      learning: saved.data.plan?.learning || null,
      habits: saved.data.plan?.habits && typeof saved.data.plan.habits === 'object' ? saved.data.plan.habits : {},
    } }
  }
} catch { warning = '本地数据读取失败，已载入演示数据。' }
export const state = reactive(initial)
export const storageStatus = reactive({ warning })
watch(state, () => {
  try { localStorage.setItem(KEY, JSON.stringify({ version: 1, data: state })); storageStatus.warning = '' }
  catch { storageStatus.warning = '浏览器未能保存；关闭页面后可能丢失本次修改。' }
}, { deep: true, flush: 'sync' })
