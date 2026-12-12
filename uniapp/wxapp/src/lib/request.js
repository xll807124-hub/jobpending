import { createM3Client } from './m3-api.js'
import { clearAllDrafts } from './save-state.js'
import { resolveApiBaseUrl } from './api-base.js'
import { buildWechatAuthBody, describeNetworkError, describeWechatLoginError, parseWechatSession } from './wechat-auth.js'

const baseUrl = resolveApiBaseUrl()

export function getApiBaseUrl() {
  return baseUrl
}

export function getSession() {
  const saved = uni.getStorageSync('gap_session')
  return saved && typeof saved === 'object' ? saved : null
}

export function hasSession() {
  return Boolean(getSession()?.access_token)
}

function token() {
  const value = getSession()?.access_token || ''
  if (!value) throw new Error('请先登录')
  return value
}

function requireBaseUrl() {
  if (!baseUrl) {
    throw new Error('API 地址尚未配置。请设置 VITE_API_BASE_URL 指向后端 /v1（本机联调默认 http://127.0.0.1:3000/v1）')
  }
  return baseUrl
}

function uniRequest(options) {
  return new Promise((resolve, reject) => {
    uni.request({
      ...options,
      success: resolve,
      fail: reject,
    })
  })
}

export function setSession(accessToken) {
  if (typeof accessToken !== 'string' || !accessToken.trim()) throw new TypeError('会话令牌不能为空')
  // Switching accounts drops the previous token. Page data is reloaded from
  // the server by each route rather than carried across identities.
  uni.removeStorageSync('gap_session')
  uni.setStorageSync('gap_session', { access_token: accessToken.trim() })
}

export function clearSession() {
  uni.removeStorageSync('gap_session')
  clearAllDrafts()
}

export async function establishSession(accessToken) {
  if (typeof accessToken !== 'string' || !accessToken.trim()) throw new TypeError('会话令牌不能为空')
  const api = requireBaseUrl()
  const result = await uniRequest({
    url: `${api}/me`,
    method: 'GET',
    header: { Authorization: `Bearer ${accessToken.trim()}` },
  })
  if (result.statusCode !== 200 || !result.data?.id) throw new Error(result.data?.message || '会话无效，请重新登录')
  const old = getSession()
  if (old?.user_id && old.user_id !== result.data.id) clearAllDrafts()
  uni.removeStorageSync('gap_session')
  uni.setStorageSync('gap_session', { access_token: accessToken.trim(), user_id: result.data.id })
  return result.data
}

/**
 * M4-00: exchange WeChat `code` via POST /auth/wechat (no Bearer, no client secret).
 * Does not invent a session on failure. Callers must surface the thrown message.
 */
export async function exchangeWechatCode(code) {
  const api = requireBaseUrl()
  const body = buildWechatAuthBody(code)
  let response
  try {
    response = await uniRequest({
      url: `${api}/auth/wechat`,
      method: 'POST',
      header: { 'Content-Type': 'application/json' },
      data: body,
    })
  } catch (problem) {
    throw new Error(describeWechatLoginError({
      networkMessage: problem?.errMsg || problem?.message || '',
    }))
  }
  if (response.statusCode !== 200) {
    throw new Error(describeWechatLoginError({ status: response.statusCode, data: response.data }))
  }
  const session = parseWechatSession(response.data)
  return establishSession(session.access_token)
}

export function createOperationId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID()
  // Operation IDs are for idempotency, never credentials. This fallback lets
  // older mini-program runtimes generate UUID-shaped identifiers locally.
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, char => {
    const random = Math.floor(Math.random() * 16)
    return (char === 'x' ? random : (random & 3) | 8).toString(16)
  })
}

export async function request({ method, path, headers = {}, body, responseType }) {
  const api = requireBaseUrl()
  const accessToken = token()
  const header = {
    Authorization: `Bearer ${accessToken}`,
    ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    ...headers,
  }
  return new Promise((resolve, reject) => {
    uni.request({
      url: `${api}${path}`,
      method,
      header,
      ...(body === undefined ? {} : { data: body }),
      ...(responseType ? { responseType } : {}),
      success(response) {
        resolve({ status: response.statusCode, data: response.data, headers: response.header })
      },
      fail(error) { reject(new Error(describeNetworkError(error?.errMsg || error?.message || '', '网络请求失败，请保留当前输入后重试'))) },
    })
  })
}

/**
 * CLOUD-17: multipart avatar upload. Do not set Content-Type; runtime adds the boundary.
 * Field name must stay `file` to match POST /me/avatar.
 */
export async function uploadFile({ path, filePath, name = 'file', headers = {}, formData, timeoutMs = 45000 } = {}) {
  if (typeof filePath !== 'string' || !filePath.trim()) throw new TypeError('上传文件路径无效')
  if (typeof path !== 'string' || !path.trim()) throw new TypeError('上传路径无效')
  const api = requireBaseUrl()
  const accessToken = token()
  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (fn, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      fn(value)
    }
    const timer = setTimeout(() => {
      finish(reject, new Error('上传超时，请检查网络或稍后重试'))
    }, Math.max(5000, Number(timeoutMs) || 45000))
    uni.uploadFile({
      url: `${api}${path}`,
      filePath,
      name,
      timeout: Math.max(5000, Number(timeoutMs) || 45000),
      header: {
        Authorization: `Bearer ${accessToken}`,
        ...headers,
      },
      ...(formData ? { formData } : {}),
      success(response) {
        let data = response.data
        if (typeof data === 'string') {
          try { data = data ? JSON.parse(data) : null }
          catch { /* keep raw string for callers */ }
        }
        finish(resolve, { status: response.statusCode, data, headers: response.header })
      },
      fail(error) {
        finish(reject, new Error(describeNetworkError(error?.errMsg || error?.message || '', '上传失败，请稍后重试')))
      },
    })
  })
}

/**
 * CLOUD-17: download authenticated binary (avatar) to a local temp path for <image>.
 * Prefer downloadFile; fall back to arraybuffer + writeFile when header/auth fails on some runtimes.
 */
export async function downloadAuthedFile(path) {
  if (typeof path !== 'string' || !path.trim()) throw new TypeError('下载路径无效')
  const api = requireBaseUrl()
  const accessToken = token()
  const url = `${api}${path}`

  try {
    const downloaded = await new Promise((resolve, reject) => {
      uni.downloadFile({
        url,
        header: { Authorization: `Bearer ${accessToken}` },
        success: resolve,
        fail: reject,
      })
    })
    if (downloaded.statusCode === 200 && downloaded.tempFilePath) return downloaded.tempFilePath
    if (downloaded.statusCode === 404) throw new Error('暂无头像')
    throw new Error(`头像下载失败（${downloaded.statusCode || '未知'}）`)
  } catch (firstError) {
    if (firstError?.message === '暂无头像') throw firstError
    const response = await request({ method: 'GET', path, responseType: 'arraybuffer' })
    if (response.status === 404) throw new Error('暂无头像')
    if (response.status >= 400) {
      const message = typeof response.data === 'object' && response.data?.message
        ? response.data.message
        : `头像下载失败（${response.status}）`
      throw new Error(message)
    }
    const fs = typeof uni.getFileSystemManager === 'function' ? uni.getFileSystemManager() : null
    const userPath = typeof uni.env?.USER_DATA_PATH === 'string' ? uni.env.USER_DATA_PATH : ''
    if (!fs || !userPath) {
      throw firstError instanceof Error ? firstError : new Error('头像下载失败，请稍后重试')
    }
    const target = `${userPath}/gap-avatar-${Date.now()}.bin`
    await new Promise((resolve, reject) => {
      fs.writeFile({
        filePath: target,
        data: response.data,
        success: resolve,
        fail: reject,
      })
    })
    return target
  }
}

export const m3 = createM3Client(request)
