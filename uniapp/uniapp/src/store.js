import { reactive, watch } from 'vue'
import { makeSeed } from './domain'
const KEY = 'kongdangqi-v1'
let initial = makeSeed()
let warning = ''
try {
  const saved = JSON.parse(localStorage.getItem(KEY) || 'null')
  if (saved && saved.version === 1 && saved.data && Object.keys(initial).every(k => Array.isArray(initial[k]) ? Array.isArray(saved.data[k]) : typeof saved.data[k] === typeof initial[k])) initial = saved.data
} catch { warning = '本地数据读取失败，已载入演示数据。' }
export const state = reactive(initial)
export const storageStatus = reactive({ warning })
watch(state, () => {
  try { localStorage.setItem(KEY, JSON.stringify({ version: 1, data: state })); storageStatus.warning = '' }
  catch { storageStatus.warning = '浏览器未能保存，请导出数据备份；关闭页面后可能丢失本次修改。' }
}, { deep: true, flush: 'sync' })
export function resetData() { Object.assign(state, makeSeed()) }
