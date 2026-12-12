import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DATE_TYPE_REQUIRED_MESSAGE,
  buildCardsQuery,
  dedupeCardsById,
  describeCardsListError,
  filtersForHomeMetric,
  overlapHint,
  validateCardsDateFilter,
} from '../wxapp/src/lib/cards-filter.js'

test('buildCardsQuery supports one-sided date range, page limit, and omits empties', () => {
  // Without date_type, from/to must not be sent (backend requires date_type for ranges).
  assert.equal(buildCardsQuery({ status: 'applied', search: '', dateType: '', from: '2026-12-01', to: '' }), 'status=applied&limit=5')
  assert.equal(
    buildCardsQuery({ status: '', search: '设计', dateType: 'discovered_on', from: '', to: '2026-12-07' }, 'cur'),
    'q=%E8%AE%BE%E8%AE%A1&date_type=discovered_on&to=2026-12-07&cursor=cur&limit=5',
  )
  assert.equal(buildCardsQuery({ status: '', search: '', dateType: '', from: '', to: '' }, '', 5), 'limit=5')
})

test('validateCardsDateFilter explains missing date type and inverted range', () => {
  assert.equal(validateCardsDateFilter({ dateType: '', from: '2026-12-01', to: '' }), DATE_TYPE_REQUIRED_MESSAGE)
  assert.equal(validateCardsDateFilter({ dateType: 'applied_on', from: '2026-12-07', to: '2026-12-01' }), '结束日期不能早于开始日期，请调整后再试。')
  assert.equal(validateCardsDateFilter({ dateType: 'discovered_on', from: '2026-12-01', to: '2026-12-07' }), '')
})

test('describeCardsListError maps backend date_type validation to Chinese', () => {
  assert.equal(
    describeCardsListError({ message: 'date_type required for date range' }),
    DATE_TYPE_REQUIRED_MESSAGE,
  )
  assert.match(describeCardsListError({ message: 'Invalid date range' }), /结束日期/)
})

test('dedupeCardsById keeps first occurrence and drops missing ids', () => {
  assert.deepEqual(
    dedupeCardsById([{ id: 'a' }, { id: 'b' }, { id: 'a' }, { title: 'x' }]).map(item => item.id),
    ['a', 'b'],
  )
})

test('home metric filters map to week date types and overlap hint is explicit', () => {
  const weekly = { week_start: '2026-12-01', week_end: '2026-12-07' }
  assert.equal(filtersForHomeMetric('new_this_week', weekly).dateType, 'discovered_on')
  assert.equal(filtersForHomeMetric('updated_this_week', weekly).from, '2026-12-01')
  assert.match(filtersForHomeMetric('active', weekly).label, /推进中/)
  assert.match(overlapHint(), /不相加/)
})
