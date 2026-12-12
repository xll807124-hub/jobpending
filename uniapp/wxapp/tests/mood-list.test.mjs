import test from 'node:test'
import assert from 'node:assert/strict'
import {
  MOOD_PAGE_SIZE,
  shiftDay,
  previousMonthAnchor,
  filterMoodPool,
  sliceMoodPage,
  pickOlderMoodDays,
  mergeMoodCloudCache,
} from '../src/lib/mood-list.js'

test('mood list helpers page relative to selected day', () => {
  assert.equal(MOOD_PAGE_SIZE, 7)
  assert.equal(shiftDay('2026-03-01', -1), '2026-02-28')
  assert.equal(previousMonthAnchor('2026-03-15'), '2026-02-01')

  const records = [
    { id: '1', date: '2026-03-10', mood: 'good', note: '十号', credit: '' },
    { id: '2', date: '2026-03-08', mood: 'calm', note: '八号', credit: '' },
    { id: '3', date: '2026-03-01', mood: 'low', note: '一号', credit: '' },
    { id: '4', date: '2026-02-20', mood: 'tired', note: '二月', credit: '' },
  ]
  const pool = filterMoodPool(records, { anchor: '2026-03-08', query: '' })
  assert.deepEqual(pool.map(item => item.date), ['2026-03-08', '2026-03-01', '2026-02-20'])
  assert.deepEqual(sliceMoodPage(pool, 2).map(item => item.id), ['2', '3'])

  const searched = filterMoodPool(records, {
    anchor: '2026-03-10',
    query: '八',
    matchText: item => `${item.date} ${item.note}`,
  })
  assert.deepEqual(searched.map(item => item.id), ['2'])
})

test('older mood day picker skips already loaded days', () => {
  const picked = pickOlderMoodDays(
    ['2026-03-10', '2026-03-08', '2026-03-01', '2026-02-20', '2026-02-18'],
    { beforeDay: '2026-03-08', already: new Set(['2026-03-01']), limit: 2 },
  )
  assert.deepEqual(picked, ['2026-02-20', '2026-02-18'])
})

test('cloud mood cache merges and caps oldest entries', () => {
  const merged = mergeMoodCloudCache(
    { '2026-01-01': { day: '2026-01-01', value: 'good', mood: 'good' } },
    [{ day: '2026-03-01', value: 'calm', note: 'hi', credit: 'ok' }],
    { maxDays: 2 },
  )
  assert.equal(merged['2026-03-01'].note, 'hi')
  assert.equal(merged['2026-01-01'].value, 'good')
  const capped = mergeMoodCloudCache(merged, [
    { day: '2026-04-01', mood: 'happy' },
  ], { maxDays: 2 })
  assert.equal(Object.keys(capped).sort().join(','), '2026-03-01,2026-04-01')
})
