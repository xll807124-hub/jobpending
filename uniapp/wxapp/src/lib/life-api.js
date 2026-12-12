import { request, createOperationId } from './request.js'
import { ApiError } from './core-api.js'
import {
  isProcessingResult,
  isUnknownFilterError,
  isUnknownPlanFieldError,
  planFromCloud,
  planToCloudBody,
  planScheduleEchoed,
} from './life-plan-fields.js'
import { habitFromCloud, habitToCloudBody } from './life-habit-fields.js'
import { HABIT_TITLE_CONFLICT_CODE, HABIT_TITLE_CONFLICT_MESSAGE } from '../domain.js'
import { moodFromCloud, moodRowExists, moodWriteVersion } from './life-mood-fields.js'

export { ApiError, createOperationId }
export {
  isProcessingResult,
  isUnknownFilterError,
  isUnknownPlanFieldError,
  planFromCloud,
  planToCloudBody,
  planScheduleEchoed,
  habitFromCloud,
  habitToCloudBody,
  moodFromCloud,
  moodRowExists,
  moodWriteVersion,
}

const PAGE_LIMIT = 5

function versionHeader(version) {
  if (!Number.isInteger(version) || version < 1) throw new TypeError('version must be a positive integer')
  return `"${version}"`
}

function query(params = {}) {
  const parts = Object.entries(params)
    .filter(([, value]) => value !== undefined && value !== null && value !== '')
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`)
  return parts.length ? `?${parts.join('&')}` : ''
}

async function call(method, path, { body, operationId, version, versionRequired = false, responseType } = {}) {
  const headers = {}
  if (operationId) headers['Operation-Id'] = operationId
  if (version !== undefined && version !== null) headers['If-Match'] = versionHeader(version)
  else if (versionRequired) throw new TypeError('If-Match version required')

  let result
  try {
    result = await request({ method, path, headers, body, responseType })
  } catch (transportError) {
    if (operationId) {
      try {
        const lookup = await request({ method: 'GET', path: `/operations/${operationId}` })
        if (lookup.status === 200 && lookup.data?.status === 'completed') return lookup.data.result || lookup.data
        if (lookup.status === 200) {
          throw new ApiError(202, { code: 'OPERATION_PROCESSING', message: '提交结果确认中，请使用原操作 ID 查询或重试' })
        }
      } catch (lookupError) {
        if (lookupError instanceof ApiError) throw lookupError
      }
    }
    throw transportError
  }

  if (result.status >= 400) throw new ApiError(result.status, result.data || {})
  if (result.status === 202) return { ...result.data, httpStatus: 202, headers: result.headers }
  return result.data
}

export function isFeatureDisabled(error) {
  return error?.code === 'FEATURE_DISABLED' || error?.status === 422 && error?.code === 'FEATURE_DISABLED'
}

export function isHabitTitleConflict(error) {
  return error?.code === HABIT_TITLE_CONFLICT_CODE
}

/**
 * Runtime capability probes for CLOUD-10 fields.
 * Null = not probed yet; true = confirmed; false = unknown-field/legacy fallback for this session.
 * Against current CLOUD-09/10 backends these should probe true on first success.
 */
export const lifeCapabilities = {
  planSchedule: null,
  interviewSearch: null,
  storySearch: null,
  interviewUnlink: null,
}

export function describeLifeError(error) {
  if (!error) return '请求失败，请稍后重试'
  if (isFeatureDisabled(error)) return '该云端能力暂未开放，可改用「保存在本机」，或稍后再试。'
  if (error.code === 'OPERATION_PROCESSING') return error.message || '提交结果确认中，请保留原操作 ID 查询或重试'
  if (error.code === 'VERSION_CONFLICT') return '记录已被更新，请刷新后重试'
  if (error.code === 'LIFE_PLAN_ALREADY_LINKED') return '这条复盘已经关联过生活计划'
  if (error.code === 'IMPORTANT_LIMIT_EXCEEDED') return '这一天已有三件重要事项，请先取消一件再保存。'
  if (isHabitTitleConflict(error)) return HABIT_TITLE_CONFLICT_MESSAGE
  if (error.code === 'GOAL_PROGRESS_COMPLETE') return '本周目标次数已完成'
  if (error.code === 'VALIDATION_FAILED') {
    const detail = typeof error.message === 'string' ? error.message.trim() : ''
    if (/Unknown habit field/i.test(detail)) return '习惯接口版本不匹配（可能仍是旧后端）。请重启后端后再试，或先改用「保存在本机」。'
    if (/Invalid icon/i.test(detail)) return '所选图标暂不被云端接受，请换一个图标后再保存。'
    if (/Invalid template_id/i.test(detail)) return '习惯模板无效，请关闭后重新添加。'
    if (/Invalid title/i.test(detail)) return '请填写不超过 40 字的习惯名称'
    if (/Invalid goal/i.test(detail)) return '请填写不超过 80 字的轻松目标'
    if (/Habit limit/i.test(detail)) return '云端习惯已达上限（100 个）'
    if (/Mood day is outside the seven-day window/i.test(detail)) return '云端仅支持近 7 日心情可写。请改日期，或打开「保存在本机」。'
    if (/Invalid mood value/i.test(detail)) return '请选择有效的心情'
    return detail || '提交内容未通过校验，请检查后重试'
  }
  if (error.message === '请先登录') return '请先登录后再保存到云端，或打开「保存在本机」。'
  return error.message || '请求失败，请稍后重试'
}

export const lifeApi = {
  pageLimit: PAGE_LIMIT,

  listLifePlans({ day, cursor, limit = PAGE_LIMIT } = {}) {
    return call('GET', `/me/life-plans${query({ day, cursor, limit })}`)
  },
  createLifePlan(body, operationId = createOperationId()) {
    return call('POST', '/me/life-plans', { body, operationId })
  },
  updateLifePlan(id, version, body, operationId = createOperationId()) {
    return call('PATCH', `/me/life-plans/${id}`, { body, version, versionRequired: true, operationId })
  },
  deleteLifePlan(id, version, operationId = createOperationId()) {
    return call('DELETE', `/me/life-plans/${id}`, { version, versionRequired: true, operationId })
  },

  listHabits() {
    return call('GET', '/me/habits')
  },
  listHabitChecks(id, period, anchor) {
    return call('GET', `/me/habits/${id}/checks${query({ period, anchor })}`)
  },
  createHabit(body, operationId = createOperationId()) {
    return call('POST', '/me/habits', { body, operationId })
  },
  updateHabit(id, version, body, operationId = createOperationId()) {
    return call('PATCH', `/me/habits/${id}`, { body, version, versionRequired: true, operationId })
  },
  deleteHabit(id, version, operationId = createOperationId()) {
    return call('DELETE', `/me/habits/${id}`, { version, versionRequired: true, operationId })
  },
  checkHabit(id, day, version, operationId = createOperationId()) {
    return call('PUT', `/me/habits/${id}/checks/${day}`, { version, versionRequired: true, operationId })
  },
  uncheckHabit(id, day, version, operationId = createOperationId()) {
    return call('DELETE', `/me/habits/${id}/checks/${day}`, { version, versionRequired: true, operationId })
  },

  listMoods({ from, to } = {}) {
    return call('GET', `/me/moods${query({ from, to })}`)
  },
  listMoodCalendar(period, anchor) {
    return call('GET', `/me/moods/calendar${query({ period, anchor })}`)
  },
  getMood(day) {
    return call('GET', `/me/moods/${day}`)
  },
  setMood(day, body, version, operationId = createOperationId()) {
    return call('PUT', `/me/moods/${day}`, { body, version, operationId })
  },
  clearMood(day, version, operationId = createOperationId()) {
    return call('DELETE', `/me/moods/${day}`, { version, versionRequired: true, operationId })
  },
  /** CLOUD-10：解除面试复盘与生活计划关联（删关联不删计划正文）。 */
  removeInterviewLifePlan(id, version, operationId = createOperationId()) {
    return call('DELETE', `/me/interview-reviews/${id}/life-plan`, { version, versionRequired: true, operationId })
  },

  getWeeklyLearning(weekStart) {
    return call('GET', `/me/weekly-learning/${weekStart}`)
  },
  saveWeeklyLearning(weekStart, body, version, operationId = createOperationId()) {
    return call('PUT', `/me/weekly-learning/${weekStart}`, { body, version, operationId })
  },
  completeWeeklyLearning(weekStart, version, operationId = createOperationId()) {
    return call('POST', `/me/weekly-learning/${weekStart}/completions`, { version, versionRequired: true, operationId })
  },

  listInterviewReviews({ cursor, limit = PAGE_LIMIT, q } = {}) {
    return call('GET', `/me/interview-reviews${query({ cursor, limit, q })}`)
  },
  getInterviewReview(id) {
    return call('GET', `/me/interview-reviews/${id}`)
  },
  createInterviewReview(body, operationId = createOperationId()) {
    return call('POST', '/me/interview-reviews', { body, operationId })
  },
  updateInterviewReview(id, version, body, operationId = createOperationId()) {
    return call('PATCH', `/me/interview-reviews/${id}`, { body, version, versionRequired: true, operationId })
  },
  deleteInterviewReview(id, version, body = {}, operationId = createOperationId()) {
    return call('DELETE', `/me/interview-reviews/${id}`, { body, version, versionRequired: true, operationId })
  },
  addInterviewToLifePlan(id, version, body, operationId = createOperationId()) {
    return call('POST', `/me/interview-reviews/${id}/life-plan`, { body, version, versionRequired: true, operationId })
  },

  listCareerStories({ cursor, limit = PAGE_LIMIT, q, category } = {}) {
    return call('GET', `/me/career-stories${query({ cursor, limit, q, category })}`)
  },
  getCareerStory(id) {
    return call('GET', `/me/career-stories/${id}`)
  },
  createCareerStory(body, operationId = createOperationId()) {
    return call('POST', '/me/career-stories', { body, operationId })
  },
  updateCareerStory(id, version, body, operationId = createOperationId()) {
    return call('PATCH', `/me/career-stories/${id}`, { body, version, versionRequired: true, operationId })
  },
  deleteCareerStory(id, version, operationId = createOperationId()) {
    return call('DELETE', `/me/career-stories/${id}`, { version, versionRequired: true, operationId })
  },

  listSkillGoals({ cursor, limit = PAGE_LIMIT } = {}) {
    return call('GET', `/me/skill-goals${query({ cursor, limit })}`)
  },
  getSkillGoal(id) {
    return call('GET', `/me/skill-goals/${id}`)
  },
  createSkillGoal(body, operationId = createOperationId()) {
    return call('POST', '/me/skill-goals', { body, operationId })
  },
  updateSkillGoal(id, version, body, operationId = createOperationId()) {
    return call('PATCH', `/me/skill-goals/${id}`, { body, version, versionRequired: true, operationId })
  },
  deleteSkillGoal(id, version, operationId = createOperationId()) {
    return call('DELETE', `/me/skill-goals/${id}`, { version, versionRequired: true, operationId })
  },
  completeSkillGoal(id, version, operationId = createOperationId()) {
    return call('POST', `/me/skill-goals/${id}/completions`, { version, versionRequired: true, operationId })
  },

  requestLifeExport(operationId = createOperationId()) {
    return call('POST', '/exports/life-records', { operationId })
  },
  async downloadExport(ticket) {
    if (!ticket?.export_id || !ticket?.download_token) throw new TypeError('valid export ticket required')
    const result = await request({
      method: 'GET',
      path: `/exports/${ticket.export_id}/download`,
      headers: { 'Download-Token': ticket.download_token },
      responseType: 'arraybuffer',
    })
    if (result.status >= 400) throw new ApiError(result.status, result.data || {})
    return result.data
  },
  previewLifeImport(body, operationId = createOperationId()) {
    return call('POST', '/me/life-imports/preview', { body, operationId })
  },
  commitLifeImport(body, operationId = createOperationId()) {
    return call('POST', '/me/life-imports', { body, operationId })
  },
  operation(id) {
    return call('GET', `/operations/${id}`)
  },
}


