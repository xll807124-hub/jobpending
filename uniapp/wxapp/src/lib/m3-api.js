// M3 contract adapter for the future uni-app request layer. This module does
// not enable any data-control UI in the browser prototype.

export class M3ApiError extends Error {
  constructor(status, code, message, details) {
    super(message || code || `HTTP ${status}`)
    this.name = 'M3ApiError'
    this.status = status
    this.code = code || 'UNKNOWN_ERROR'
    this.details = details
  }
}

function uuid(value, label) {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
    throw new TypeError(`${label} must be a UUID`)
  }
  return value
}

function version(value) {
  if (!Number.isInteger(value) || value < 1) throw new TypeError('card version must be a positive integer')
  return `"${value}"`
}

function nonempty(value, label) {
  if (typeof value !== 'string' || !value.trim()) throw new TypeError(`${label} is required`)
  return value.trim()
}

/**
 * `request` must be the future uni-app API client's authenticated request
 * function. It receives {method,path,headers,body,responseType} and returns
 * {status,data,headers}; credentials remain with that API client.
 */
export function createM3Client(request) {
  if (typeof request !== 'function') throw new TypeError('request must be a function')

  async function call(method, path, { headers = {}, body, responseType } = {}) {
    const result = await request({ method, path, headers, body, responseType })
    if (!result || !Number.isInteger(result.status)) throw new TypeError('request returned no HTTP status')
    if (result.status >= 400) {
      const detail = result.data || {}
      throw new M3ApiError(result.status, detail.code, detail.message, detail)
    }
    return result
  }

  return {
    async requestExport(operationId) {
      const result = await call('POST', '/exports/cards', { headers: { 'Operation-Id': uuid(operationId, 'operationId') } })
      return result.data
    },
    async downloadExport(ticket) {
      if (!ticket || !ticket.export_id || !ticket.download_token) throw new TypeError('valid export ticket required')
      const path = `/exports/${uuid(ticket.export_id, 'exportId')}/download`
      // Token is a header, never a URL parameter.
      return (await call('GET', path, {
        headers: { 'Download-Token': nonempty(ticket.download_token, 'downloadToken') },
        responseType: 'arraybuffer',
      })).data
    },
    async previewDeletion(cardId) {
      return (await call('GET', `/cards/${uuid(cardId, 'cardId')}/deletion-preview`)).data
    },
    async deleteCard(cardId, cardVersion, operationId) {
      const result = await call('DELETE', `/cards/${uuid(cardId, 'cardId')}`, {
        headers: { 'If-Match': version(cardVersion), 'Operation-Id': uuid(operationId, 'operationId') },
      })
      // 202 is not completion. The caller must poll the operation.
      return { ...result.data, httpStatus: result.status }
    },
    async operation(operationId) {
      return (await call('GET', `/operations/${uuid(operationId, 'operationId')}`)).data
    },
    async deletedCards() {
      return (await call('GET', '/me/deleted-cards')).data
    },
    async restoreCard(cardId, cardVersion, operationId) {
      const result = await call('POST', `/cards/${uuid(cardId, 'cardId')}/restore`, {
        headers: { 'If-Match': version(cardVersion), 'Operation-Id': uuid(operationId, 'operationId') },
      })
      return { ...result.data, httpStatus: result.status }
    },
    /** 回收站彻底删除（语义 A）：用户侧立刻不可见、不可恢复。202 需轮询至 result.discarded。 */
    async discardCard(cardId, cardVersion, operationId) {
      const result = await call('DELETE', `/cards/${uuid(cardId, 'cardId')}/discard`, {
        headers: { 'If-Match': version(cardVersion), 'Operation-Id': uuid(operationId, 'operationId') },
      })
      return { ...result.data, httpStatus: result.status }
    },
    async notices() {
      return (await call('GET', '/me/notices')).data
    },
    async recoveryCase(caseId) {
      return (await call('GET', `/me/recovery-cases/${uuid(caseId, 'caseId')}`)).data
    },
    async submitDispute(caseId, reason, operationId) {
      const result = await call('POST', `/me/recovery-cases/${uuid(caseId, 'caseId')}/disputes`, {
        headers: { 'Operation-Id': uuid(operationId, 'operationId') },
        body: { reason: nonempty(reason, 'reason') },
      })
      return { ...result.data, httpStatus: result.status }
    },
    async submitSupportingMaterial(caseId, content, operationId) {
      const value = nonempty(content, 'content')
      if ([...value].length > 2000) throw new TypeError('content must be at most 2000 characters')
      const result = await call('POST', `/me/recovery-cases/${uuid(caseId, 'caseId')}/supporting-materials`, {
        headers: { 'Operation-Id': uuid(operationId, 'operationId') },
        body: { content: value },
      })
      return { ...result.data, httpStatus: result.status }
    },
  }
}
