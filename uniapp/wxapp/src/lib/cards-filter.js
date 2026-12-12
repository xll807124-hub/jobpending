/** Card list filter helpers for M2-06 home →明细 jumps and stable pagination. */

export const FILTER_HANDOFF_KEY = 'gap_cards_filter_handoff'
export const CARDS_PAGE_SIZE = 5

export const DATE_TYPE_REQUIRED_MESSAGE = '按日期筛选时，请先选择日期类型（发现日期、投递日期或最近进展）。'
export const DATE_RANGE_ORDER_MESSAGE = '结束日期不能早于开始日期，请调整后再试。'

export function emptyFilters() {
  return { search: '', status: '', dateType: '', from: '', to: '', label: '' }
}

/** Client-side check before calling GET /cards with a date range. */
export function validateCardsDateFilter(filters = {}) {
  const dateType = filters.dateType || ''
  const from = filters.from || ''
  const to = filters.to || ''
  if ((from || to) && !dateType) return DATE_TYPE_REQUIRED_MESSAGE
  if (from && to && from > to) return DATE_RANGE_ORDER_MESSAGE
  return ''
}

export function buildCardsQuery(filters, cursor = '', limit = CARDS_PAGE_SIZE) {
  const dateType = filters.dateType || ''
  // Backend requires date_type whenever from/to is present; never send a partial range.
  const from = dateType ? (filters.from || '') : ''
  const to = dateType ? (filters.to || '') : ''
  const pageSize = Number.isInteger(limit) && limit > 0 ? limit : CARDS_PAGE_SIZE
  return [
    ['status', filters.status || ''],
    ['q', (filters.search || '').trim()],
    ['date_type', dateType],
    ['from', from],
    ['to', to],
    ['cursor', cursor || ''],
    ['limit', String(pageSize)],
  ].filter(([, value]) => value).map(([key, value]) => `${key}=${encodeURIComponent(value)}`).join('&')
}

/** Map list-filter API English validation copy to readable Chinese. */
export function describeCardsListError(problem) {
  const raw = String(problem?.message || problem?.data?.message || problem || '').trim()
  if (!raw) return '加载失败，请稍后重试'
  if (/date_type required for date range/i.test(raw)) return DATE_TYPE_REQUIRED_MESSAGE
  if (/Invalid date type/i.test(raw)) return '日期类型无效，请重新选择发现日期、投递日期或最近进展。'
  if (/Invalid date range/i.test(raw)) return DATE_RANGE_ORDER_MESSAGE
  if (/Invalid date/i.test(raw)) return '日期无效，请重新选择。'
  if (/Unknown filter/i.test(raw)) return '筛选条件不被当前服务支持，请清空筛选后重试。'
  if (/Keyword too long/i.test(raw)) return '搜索关键词过长，请缩短后再试。'
  if (/Invalid status/i.test(raw)) return '状态筛选无效，请重新选择。'
  if (/请先登录/.test(raw)) return '请先登录'
  return raw === '加载失败' ? '加载失败，请稍后重试' : raw
}

export function dedupeCardsById(items) {
  const seen = new Set()
  const result = []
  for (const item of items || []) {
    if (!item?.id || seen.has(item.id)) continue
    seen.add(item.id)
    result.push(item)
  }
  return result
}

/** Prefer server weekly bounds; fall back to empty range (caller should still jump). */
export function filtersForHomeMetric(metric, weekly = null) {
  const weekStart = weekly?.week_start || ''
  const weekEnd = weekly?.week_end || ''
  if (metric === 'new_this_week' || metric === 'weekly_new') {
    return {
      ...emptyFilters(),
      dateType: weekStart ? 'discovered_on' : '',
      from: weekStart,
      to: weekEnd,
      label: '本周新增（按发现日期）',
    }
  }
  if (metric === 'updated_this_week' || metric === 'weekly_updated') {
    return {
      ...emptyFilters(),
      dateType: weekStart ? 'latest_progress_on' : '',
      from: weekStart,
      to: weekEnd,
      label: '本周更新（按最近进展）',
    }
  }
  if (metric === 'active') {
    return {
      ...emptyFilters(),
      label: '推进中计数来自首页；列表可再按状态筛选（Offer/结束通常不计入推进中）',
    }
  }
  return emptyFilters()
}

export function overlapHint() {
  return '本周待处理与逾期可能重叠，界面数字不相加为总数。'
}
