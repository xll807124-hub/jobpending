import test from 'node:test'
import assert from 'node:assert/strict'
import { moodFromCloud, moodRowExists, moodWriteVersion } from '../src/lib/life-mood-fields.js'

test('无 DB 行的占位心情不应带 If-Match', () => {
  assert.equal(moodRowExists({ value: null, version: 1, created_at: null }), false)
  assert.equal(moodWriteVersion({ value: null, version: 1, created_at: null }), undefined)
})

test('已创建或已清空的心情行需要 If-Match 版本', () => {
  assert.equal(moodRowExists({ value: 'good', version: 2, created_at: '2026-12-04T00:00:00.000Z' }), true)
  assert.equal(moodWriteVersion({ value: null, version: 3, created_at: '2026-12-04T00:00:00.000Z' }), 3)
})

test('moodFromCloud 映射日记字段与本地列表形状', () => {
  const mapped = moodFromCloud({
    day: '2026-12-04',
    value: 'calm',
    note: '日记',
    credit: '小事',
    version: 1,
    created_at: '2026-12-04T00:00:00.000Z',
  })
  assert.equal(mapped.id, 'cloud:2026-12-04')
  assert.equal(mapped.date, '2026-12-04')
  assert.equal(mapped.mood, 'calm')
  assert.equal(mapped.note, '日记')
  assert.equal(mapped.credit, '小事')
  assert.equal(mapped.source, 'cloud')
})
