import { request, uploadFile, createOperationId } from './request.js'
import { avatarReviewCapabilityHeader, extractOperationIdFromUpload } from './content-safety.js'

export class ApiError extends Error {
  constructor(status, data) {
    super(data?.message || `HTTP ${status}`)
    this.name = 'ApiError'
    this.status = status
    this.code = data?.code || 'UNKNOWN_ERROR'
    this.currentCardVersion = data?.current_card_version
    this.existingId = typeof data?.existing_id === 'string' ? data.existing_id : ''
  }
}

async function call(method, path, { body, operationId, cardVersion, actionVersion } = {}) {
  const headers = {}
  if (operationId) headers['Operation-Id'] = operationId
  if (cardVersion) headers['If-Match'] = `"${cardVersion}"`
  if (actionVersion) headers['If-Match-Action'] = `"${actionVersion}"`
  let result
  try {
    result = await request({ method, path, headers, body })
  } catch (transportError) {
    if (operationId) {
      try {
        const lookup = await request({ method: 'GET', path: `/operations/${operationId}` })
        if (lookup.status === 200 && lookup.data?.status === 'completed') return lookup.data.result || lookup.data
        if (lookup.status === 200) throw new ApiError(202, { code: 'OPERATION_PROCESSING', message: '提交结果确认中，请使用原操作 ID 查询或重试' })
      } catch (lookupError) {
        if (lookupError instanceof ApiError) throw lookupError
      }
    }
    throw transportError
  }
  if (result.status >= 400) throw new ApiError(result.status, result.data)
  return result.data
}

export const coreApi = {
  cards: (query = '') => call('GET', `/cards${query}`),
  card: id => call('GET', `/cards/${id}`),
  createCard: (body, operationId = createOperationId()) => call('POST', '/cards', { body, operationId }),
  editCard: (id, cardVersion, body, operationId = createOperationId()) => call('PATCH', `/cards/${id}`, { body, cardVersion, operationId }),
  progress: id => call('GET', `/cards/${id}/progress`),
  statusEvents: id => call('GET', `/cards/${id}/status-events`),
  actionHistory: id => call('GET', `/cards/${id}/actions`),
  addProgress: (id, cardVersion, body, operationId = createOperationId()) => call('POST', `/cards/${id}/progress`, { body, cardVersion, operationId }),
  actions: (due = 'all') => call('GET', `/actions?due=${encodeURIComponent(due)}`),
  actionCalendar: ({ from, to, limit = 50, offset = 0 }) => call('GET', `/actions/calendar?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&limit=${limit}&offset=${offset}`),
  createAction: (id, cardVersion, body, operationId = createOperationId()) => call('POST', `/cards/${id}/actions`, { body, cardVersion, operationId }),
  reschedule: (id, cardVersion, actionVersion, dueOn, operationId = createOperationId()) => call('PATCH', `/actions/${id}`, { body: { due_on: dueOn }, cardVersion, actionVersion, operationId }),
  completeAction: (id, cardVersion, operationId = createOperationId()) => call('POST', `/actions/${id}/complete`, { cardVersion, operationId }),
  endAction: (id, cardVersion, reason, operationId = createOperationId()) => call('POST', `/actions/${id}/end`, { body: { reason }, cardVersion, operationId }),
  dashboard: () => call('GET', '/me/dashboard'),
  weeklyReview: () => call('GET', '/me/weekly-review'),
  me: () => call('GET', '/me'),
  updateMe: (displayName, operationId = createOperationId()) => call('PATCH', '/me', { body: { display_name: displayName }, operationId }),
  resetDisplayName: (operationId = createOperationId()) => call('DELETE', '/me/display-name', { operationId }),
  async uploadAvatar(filePath, operationId = createOperationId()) {
    let result
    try {
      result = await uploadFile({
        path: '/me/avatar',
        filePath,
        name: 'file',
        headers: {
          'Operation-Id': operationId,
          ...avatarReviewCapabilityHeader(),
        },
      })
    } catch (transportError) {
      try {
        const lookup = await request({ method: 'GET', path: `/operations/${operationId}` })
        if (lookup.status === 200 && lookup.data?.status === 'completed') {
          return { httpStatus: 200, operationId, data: lookup.data.result || lookup.data }
        }
        if (lookup.status === 200) {
          return {
            httpStatus: 202,
            operationId: extractOperationIdFromUpload({ data: lookup.data, fallback: operationId }),
            data: lookup.data,
          }
        }
      } catch (lookupError) {
        if (lookupError instanceof ApiError) throw lookupError
      }
      throw transportError
    }
    if (result.status >= 400) throw new ApiError(result.status, result.data)
    if (result.status === 202) {
      return {
        httpStatus: 202,
        operationId: extractOperationIdFromUpload({ data: result.data, headers: result.headers, fallback: operationId }),
        data: result.data,
        headers: result.headers,
      }
    }
    return { httpStatus: result.status || 200, operationId, data: result.data }
  },
  clearAvatar: (operationId = createOperationId()) => call('DELETE', '/me/avatar', { operationId }),
  cancelAccount: (operationId = createOperationId()) => call('DELETE', '/me/account', { operationId }),
  operation: id => call('GET', `/operations/${id}`),
}
