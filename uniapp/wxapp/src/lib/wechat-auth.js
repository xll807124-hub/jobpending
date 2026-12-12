/**
 * M4-00 WeChat login client helpers (OpenAPI 0.2.0-local.6 POST /auth/wechat).
 * Pure rules only — no secrets, no fake success, no test identities.
 * Client only sends `code`; AppSecret stays on the Nest server.
 */

const CODE_MAX = 1024

/** @typedef {'dev_token' | 'wechat_button' | 'blocked_hint'} WechatLoginUiMode */

export function normalizeWechatCode(code) {
  if (typeof code !== 'string') return ''
  return code.trim()
}

export function buildWechatAuthBody(code) {
  const value = normalizeWechatCode(code)
  if (!value) throw new TypeError('微信登录码不能为空')
  if (value.length > CODE_MAX) throw new TypeError('微信登录码过长')
  return { code: value }
}

export function parseWechatSession(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('登录响应无效，请稍后重试')
  }
  const accessToken = typeof payload.access_token === 'string' ? payload.access_token.trim() : ''
  if (!accessToken) throw new Error('登录响应缺少会话令牌')
  const profile = payload.profile
  if (!profile || typeof profile !== 'object' || typeof profile.id !== 'string' || !profile.id.trim()) {
    throw new Error('登录响应缺少本人档案')
  }
  return {
    access_token: accessToken,
    expires_at: typeof payload.expires_at === 'string' ? payload.expires_at : '',
    profile: {
      id: profile.id.trim(),
      display_name: typeof profile.display_name === 'string' ? profile.display_name : '',
      avatar_url: typeof profile.avatar_url === 'string' && profile.avatar_url.trim()
        ? profile.avatar_url.trim()
        : null,
    },
  }
}

function looksTechnicalNetworkMessage(text) {
  if (typeof text !== 'string' || !text.trim()) return true
  const value = text.trim()
  if (/[\u4e00-\u9fff]/.test(value) && !/request:fail|ERR_|ECONN|ENOTFOUND|ETIMEDOUT|net::/i.test(value)) {
    return false
  }
  return /request:fail|fail\s*abort|ERR_CONNECTION|CONNECTION_REFUSED|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|timeout|network|net::|Failed to fetch|Load failed|socket/i.test(value)
    || /^[A-Za-z0-9_.:\-\/\s]+$/.test(value)
}

export function describeNetworkError(rawMessage, fallback = '网络不太稳定，请稍后再试') {
  const text = typeof rawMessage === 'string' ? rawMessage.trim() : ''
  if (!text) return fallback
  if (!looksTechnicalNetworkMessage(text)) return text
  if (/timeout|TIMEDOUT|超时/i.test(text)) return '连接超时了，请检查网络后重试'
  if (/CONNECTION_REFUSED|ECONNREFUSED|ERR_CONNECTION|request:fail/i.test(text)) {
    return '暂时无法连接，请稍后再试'
  }
  if (/ENOTFOUND|DNS|ERR_NAME/i.test(text)) return '暂时无法连接，请稍后再试'
  return fallback
}

export function describeWechatLoginError({ status, data, networkMessage } = {}) {
  if (networkMessage) return describeNetworkError(networkMessage)
  const code = data && typeof data === 'object' ? data.code : ''
  const message = data && typeof data === 'object' && typeof data.message === 'string' ? data.message.trim() : ''
  if (status === 401 || code === 'UNAUTHENTICATED') {
    return message || '微信登录未通过，请重试或检查小程序配置'
  }
  if (status === 404 || code === 'RESOURCE_NOT_FOUND') {
    return '微信登录接口尚未启用或当前环境不可用'
  }
  if (status === 422 || code === 'VALIDATION_FAILED') {
    return message || '微信登录参数无效'
  }
  if (status >= 500) return message || '服务暂时不可用，请稍后重试'
  if (status) return message || `登录失败（${status}）`
  return '微信登录失败，请保留当前页面后重试'
}

/**
 * Decide which login controls the page may show.
 * Formal builds never expose test-token entry; WeChat button never implies success.
 */
export function resolveWechatLoginUi({ isDev = false, isMpWeixin = false } = {}) {
  /** @type {{ showDevToken: boolean, showWechatButton: boolean, blockedHint: string }} */
  const next = {
    showDevToken: Boolean(isDev),
    showWechatButton: Boolean(isMpWeixin),
    blockedHint: '',
  }
  if (!isMpWeixin && !isDev) {
    next.blockedHint = '真实微信登录仅在微信小程序中可用；请使用获授权的小程序构建。'
  } else if (isMpWeixin) {
    next.blockedHint = '点击后由小程序取登录码，再请求服务端 POST /auth/wechat 换会话；密钥只在服务端使用，失败不会假装成功。'
  }
  return next
}
