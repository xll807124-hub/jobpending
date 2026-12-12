/**
 * Resolve the OpenAPI `/v1` base URL for the current build target.
 *
 * - Explicit `VITE_API_BASE_URL` always wins (no trailing slash).
 * - H5 development uses the Vite proxy path `/v1`.
 * - Mini-program / App development need an absolute URL (no Vite proxy).
 * - Production builds require `VITE_API_BASE_URL` (see `.env.production.local.example`).
 */
export function resolveApiBaseUrl({
  configured = import.meta.env.VITE_API_BASE_URL,
  isDev = import.meta.env.DEV,
  platform = process.env.UNI_PLATFORM || '',
} = {}) {
  const trimmed = typeof configured === 'string' ? configured.trim().replace(/\/+$/, '') : ''
  if (trimmed) return trimmed
  if (!isDev) return ''
  if (platform === 'h5') return '/v1'
  // mp-weixin / app-plus / unknown non-H5 local runtimes
  return 'http://127.0.0.1:3000/v1'
}

export function isApiConfigured(options) {
  return Boolean(resolveApiBaseUrl(options))
}
