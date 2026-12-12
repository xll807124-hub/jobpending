/** Normalize weekly-learning GET/PUT/complete payloads (`{week_start,value}` or flat). */
export function weeklyLearningFromCloud(result, fallbackWeekStart = '') {
  if (!result || typeof result !== 'object') return null
  const value = result.value && typeof result.value === 'object' ? result.value : result
  const title = typeof value.title === 'string' ? value.title : ''
  if (!title && value.version == null && value.completed == null && value.target == null) return null
  return {
    weekStart: result.week_start || value.weekStart || fallbackWeekStart,
    title,
    detail: value.detail || '',
    target: Number(value.target) || 1,
    completed: Number(value.completed) || 0,
    version: value.version,
    source: 'cloud',
  }
}
