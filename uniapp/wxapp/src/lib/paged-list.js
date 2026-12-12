/** Cursor-based list helper: keep previously loaded items, fetch 5 more each time. */

export function createPagedList({ limit = 5 } = {}) {
  return {
    items: [],
    cursor: null,
    nextCursor: null,
    loading: false,
    exhausted: false,
    error: '',
    limit,
  }
}

export function resetPagedList(state) {
  state.items = []
  state.cursor = null
  state.nextCursor = null
  state.loading = false
  state.exhausted = false
  state.error = ''
}

/**
 * @param {object} state
 * @param {(cursor: string|null, limit: number) => Promise<{items: any[], next_cursor: string|null}>} fetcher
 * @param {{ append?: boolean, mapItem?: (item: any) => any }} options
 */
async function waitForIdle(state, { timeoutMs = 8000 } = {}) {
  if (!state.loading) return
  const started = Date.now()
  while (state.loading && Date.now() - started < timeoutMs) {
    await new Promise(resolve => setTimeout(resolve, 40))
  }
}

export async function loadMorePaged(state, fetcher, { append = true, mapItem } = {}) {
  // Full refresh must not no-op while another page load is in flight; that left
  // lists empty after resetPagedList() and skipped post-delete reloads.
  if (!append && state.loading) await waitForIdle(state)
  else if (state.loading) return state
  if (append && state.exhausted) return state
  state.loading = true
  state.error = ''
  try {
    const cursor = append ? state.nextCursor : null
    if (!append) {
      state.items = []
      state.cursor = null
      state.nextCursor = null
      state.exhausted = false
    }
    const page = await fetcher(cursor, state.limit)
    const raw = Array.isArray(page?.items) ? page.items : []
    const mapped = mapItem ? raw.map(mapItem) : raw
    const existing = new Set(state.items.map(item => item.id).filter(Boolean))
    const merged = append
      ? [...state.items, ...mapped.filter(item => !item.id || !existing.has(item.id))]
      : mapped
    state.items = merged
    state.cursor = cursor
    state.nextCursor = page?.next_cursor || null
    state.exhausted = !state.nextCursor || raw.length === 0
  } catch (problem) {
    state.error = problem?.message || '加载失败，请稍后重试'
    throw problem
  } finally {
    state.loading = false
  }
  return state
}

/**
 * Mini-program scroll-view: fire load-more only after user reaches bottom
 * and then pulls again (second bottom reach).
 */
export function createBottomLoadGate(onLoadMore) {
  let armed = false
  return {
    onScrollToLower() {
      if (!armed) {
        armed = true
        return
      }
      armed = false
      onLoadMore?.()
    },
    onScroll(event) {
      const detail = event?.detail || {}
      const top = detail.scrollTop || 0
      const height = detail.scrollHeight || 0
      const view = detail.scrollHeight && detail.scrollTop !== undefined
        ? height - top
        : 0
      // Leaving the bottom disarms so the next bottom hit can re-arm.
      if (view && detail.scrollHeight - detail.scrollTop - (detail.clientHeight || 0) > 80) {
        armed = false
      }
    },
    reset() {
      armed = false
    },
  }
}
