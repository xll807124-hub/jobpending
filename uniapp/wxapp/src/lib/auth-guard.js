const LOGIN_PATH = '/pages/login/index'
const HOME_TAB = '/pages/home/index'

function hasSession() {
  try {
    if (typeof uni === 'undefined' || typeof uni.getStorageSync !== 'function') return false
    const saved = uni.getStorageSync('gap_session')
    return Boolean(saved && typeof saved === 'object' && saved.access_token)
  } catch {
    return false
  }
}

/** Tab pages and legal/static pages stay reachable without a session. */
const PUBLIC_PAGES = new Set([
  '/pages/home/index',
  '/pages/toolbox/index',
  '/pages/followups/index',
  '/pages/me/index',
  '/pages/help/index',
  '/pages/login/index',
  '/pages/agreement/index',
  '/pages/privacy/index',
])

let prompting = false

export function normalizeRoutePath(url = '') {
  const raw = String(url || '').trim()
  if (!raw) return ''
  const path = raw.split('?')[0].split('#')[0]
  if (!path) return ''
  return path.startsWith('/') ? path : `/${path}`
}

export function requiresLogin(url) {
  const path = normalizeRoutePath(url)
  if (!path.startsWith('/pages/')) return false
  return !PUBLIC_PAGES.has(path)
}

/**
 * Show login prompt. Resolves true if user chose「去登录」, false on cancel/fail.
 */
export function promptLogin({
  title = '尚未登录',
  content = '该功能需要登录后才能使用。',
} = {}) {
  if (prompting) return Promise.resolve(false)
  prompting = true
  return new Promise((resolve) => {
    uni.showModal({
      title,
      content,
      cancelText: '取消',
      confirmText: '去登录',
      success(result) {
        if (result.confirm) {
          uni.navigateTo({ url: LOGIN_PATH })
          resolve(true)
          return
        }
        resolve(false)
      },
      fail() {
        resolve(false)
      },
      complete() {
        prompting = false
      },
    })
  })
}

/** @returns {Promise<boolean>} true when a session already exists */
export async function ensureLoggedIn(options) {
  if (hasSession()) return true
  await promptLogin(options)
  return false
}

function interceptNavigation(args) {
  const url = args?.url || ''
  if (!requiresLogin(url) || hasSession()) return args
  void promptLogin()
  return false
}

/**
 * Block navigate/redirect/reLaunch into protected pages when logged out.
 * Tab switches stay open so bottom navigation is not interrupted.
 */
export function installAuthGuard() {
  ;['navigateTo', 'redirectTo', 'reLaunch'].forEach((method) => {
    uni.addInterceptor(method, {
      invoke(args) {
        return interceptNavigation(args)
      },
    })
  })
}

/**
 * If a protected page is already on screen without a session (cold start / share),
 * prompt and fall back to home on cancel.
 */
export function guardCurrentPage() {
  if (typeof getCurrentPages !== 'function') return
  const pages = getCurrentPages()
  const current = pages[pages.length - 1]
  if (!current) return
  const route = normalizeRoutePath(current.route || '')
  if (!requiresLogin(route) || hasSession()) return
  void promptLogin().then((goingLogin) => {
    if (!goingLogin) uni.switchTab({ url: HOME_TAB })
  })
}
