import { hasSession, createOperationId } from './request.js'
import { describeLifeError, isFeatureDisabled, lifeApi, habitFromCloud, habitToCloudBody, planFromCloud } from './life-api.js'
import { weeklyLearningFromCloud } from './life-weekly.js'
import {
  settleCloudOperation as settleCloudOperationCore,
  promptHabitSaveDestination as promptHabitSaveDestinationCore,
} from './life-operation.js'

export { describeLifeError, isFeatureDisabled, habitFromCloud, habitToCloudBody, planFromCloud, weeklyLearningFromCloud }

export function requireCloudOrLocal({ saveLocal }) {
  if (saveLocal) return { ok: true, mode: 'local' }
  if (!hasSession()) {
    return {
      ok: false,
      message: '未登录。请先登录以保存到云端，或打开「保存在本机」。',
    }
  }
  return { ok: true, mode: 'cloud' }
}

export async function pollOperation(operationId, { attempts = 8, delayMs = 250 } = {}) {
  if (!operationId) return null
  for (let i = 0; i < attempts; i += 1) {
    const op = await lifeApi.operation(operationId)
    if (op?.status === 'completed' || op?.status === 'failed') return op
    await new Promise(resolve => setTimeout(resolve, delayMs))
  }
  return { status: 'processing', id: operationId }
}

/** GAP-16 wrapper: default poll uses GET /operations/{id}. */
export function settleCloudOperation(result, options = {}) {
  return settleCloudOperationCore(result, { poll: options.poll || pollOperation, ...options })
}

/** GAP-12 wrapper: default modal uses uni.showModal. */
export function promptHabitSaveDestination(options = {}) {
  return promptHabitSaveDestinationCore(options)
}

/** Follow plan-day cursors so the plan page is not capped at the first 50 rows. */
export async function listLifePlansForDay(day, { pageLimit = 50, maxPages = 40 } = {}) {
  const items = []
  let cursor
  for (let page = 0; page < maxPages; page += 1) {
    const result = await lifeApi.listLifePlans({ day, limit: pageLimit, cursor })
    const batch = Array.isArray(result?.items) ? result.items : []
    items.push(...batch)
    cursor = result?.next_cursor || ''
    if (!cursor || batch.length === 0) break
  }
  return items
}

export function mergeById(cloudItems, localItems) {
  const seen = new Set()
  const out = []
  for (const item of cloudItems || []) {
    if (!item?.id || seen.has(item.id)) continue
    seen.add(item.id)
    out.push(item)
  }
  for (const item of localItems || []) {
    if (!item?.id || seen.has(item.id)) continue
    seen.add(item.id)
    out.push({ ...item, source: item.source || 'local' })
  }
  return out
}

function fingerprint(type, item, fallback) {
  const sourceId = item?.id || fallback
  if (sourceId) return `local-${type}-${String(sourceId)}`.slice(0, 128)
  const text = JSON.stringify(item)
  let left = 2166136261; let right = 2246822519
  for (const char of text) { left = Math.imul(left ^ char.charCodeAt(0), 16777619); right = Math.imul(right ^ char.charCodeAt(0), 3266489917) }
  return `local-${type}-${(left >>> 0).toString(16)}${(right >>> 0).toString(16)}`
}

function withClientId(entry, item) {
  const clientId = item?.id == null ? '' : String(item.id).trim()
  if (clientId && clientId.length <= 128) entry.client_id = clientId
  return entry
}

export function buildLifeImportBody({ plans = [], habits = [], weeklyLearning = null, stories = [], skills = [] }, batchId = createOperationId()) {
  const items = []
  for (const plan of plans) {
    const payload = { day: plan.date || plan.day, title: (plan.title || '').trim(), category: plan.category || '生活', done: Boolean(plan.done), time: plan.time || null, important: Boolean(plan.important) }
    if (payload.day && payload.title) {
      items.push(withClientId({ type: 'life_plan', source_fingerprint: fingerprint('plan', plan, `${payload.day}-${payload.title}`), payload }, plan))
    }
  }
  for (const habit of habits) {
    const checked_days = [...new Set([...(habit.logs || []), habit.lastChecked, habit.last_checked_day].filter(day => /^\d{4}-\d{2}-\d{2}$/.test(day)))].sort()
    const payload = { title: (habit.title || '').trim(), goal: habit.goal || null, template_id: habit.templateId || habit.template_id || null, icon: habit.icon || 'ToolHeart', checked_days }
    if (payload.title) {
      items.push(withClientId({ type: 'habit', source_fingerprint: fingerprint('habit', habit, payload.title), payload }, habit))
    }
  }
  if (weeklyLearning?.weekStart && weeklyLearning?.title) {
    items.push(withClientId({
      type: 'weekly_learning',
      source_fingerprint: fingerprint('weekly', weeklyLearning, weeklyLearning.weekStart),
      payload: { week_start: weeklyLearning.weekStart, title: weeklyLearning.title, detail: weeklyLearning.detail || null, target: Number(weeklyLearning.target) || 1, completed: Number(weeklyLearning.completed) || 0 },
    }, { id: weeklyLearning.weekStart }))
  }
  for (const story of stories) {
    const payload = { title: (story.title || '').trim(), category: story.category, situation: story.situation || null, task: story.task || null, action: (story.action || '').trim(), result: story.result || null }
    if (payload.title && payload.action && payload.category) {
      items.push(withClientId({ type: 'career_story', source_fingerprint: fingerprint('story', story, payload.title), payload }, story))
    }
  }
  for (const skill of skills) {
    const payload = { title: (skill.title || '').trim(), weekly: (skill.weekly || '').trim(), target: Number(skill.target) || 1, progress: Number(skill.progress) || 0, outcome: skill.outcome || null }
    if (payload.title && payload.weekly) {
      items.push(withClientId({ type: 'skill_goal', source_fingerprint: fingerprint('skill', skill, payload.title), payload }, skill))
    }
  }
  return { batch_id: batchId, items }
}

export async function collectConflictDecisions(details, ask) {
  const conflicts = (details || []).filter(detail => detail?.status === 'conflict')
  const decisions = []
  for (const detail of conflicts) {
    const title = detail.conflict_title || detail.type || '同名记录'
    const confirmed = await ask({
      title: '是否覆盖？',
      content: `本机与云端记录「${title}」标题相同，但 ID 不同。\n覆盖：用本机内容替换云端该条。\n跳过：本条不导入。`,
      confirmText: '覆盖',
      cancelText: '跳过',
    })
    decisions.push({ index: detail.index, action: confirmed ? 'overwrite' : 'skip' })
  }
  return decisions
}
