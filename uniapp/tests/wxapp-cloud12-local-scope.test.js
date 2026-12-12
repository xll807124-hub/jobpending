import test from 'node:test'
import assert from 'node:assert/strict'
import {
  resolveLocalOwnerId,
  scopedLocalKey,
  readScopedStorage,
  writeScopedStorage,
  LOCAL_LIFE_BASE_KEYS,
} from '../wxapp/src/lib/local-scope.js'
import { weeklyLearningFromCloud } from '../wxapp/src/lib/life-weekly.js'
import { settleCloudOperation, promptHabitSaveDestination } from '../wxapp/src/lib/life-operation.js'

test('local owner id uses session user and falls back to guest', () => {
  assert.equal(resolveLocalOwnerId({ user_id: 'user-a' }), 'user-a')
  assert.equal(resolveLocalOwnerId({ access_token: 't' }), 'guest')
  assert.equal(resolveLocalOwnerId(null), 'guest')
})

test('scoped keys isolate accounts and keep legacy guest readable', () => {
  const bag = new Map([
    [LOCAL_LIFE_BASE_KEYS.lifeTools, { plans: [{ id: 'legacy' }], habits: [] }],
    [`${LOCAL_LIFE_BASE_KEYS.lifeTools}::user-a`, { plans: [{ id: 'a' }], habits: [] }],
    [`${LOCAL_LIFE_BASE_KEYS.lifeTools}::user-b`, { plans: [{ id: 'b' }], habits: [] }],
  ])
  const getStorageSync = key => bag.get(key)
  assert.equal(scopedLocalKey(LOCAL_LIFE_BASE_KEYS.lifeTools, 'user-a'), 'gap-life-tools-v1::user-a')
  assert.deepEqual(
    readScopedStorage(LOCAL_LIFE_BASE_KEYS.lifeTools, { ownerId: 'user-a', getStorageSync }).value.plans.map(item => item.id),
    ['a'],
  )
  assert.deepEqual(
    readScopedStorage(LOCAL_LIFE_BASE_KEYS.lifeTools, { ownerId: 'user-b', getStorageSync }).value.plans.map(item => item.id),
    ['b'],
  )
  assert.equal(
    readScopedStorage(LOCAL_LIFE_BASE_KEYS.lifeTools, { ownerId: 'guest', getStorageSync }).legacy,
    true,
  )
  assert.deepEqual(
    readScopedStorage(LOCAL_LIFE_BASE_KEYS.lifeTools, { ownerId: 'guest', getStorageSync }).value.plans.map(item => item.id),
    ['legacy'],
  )
  // Logged-in account must not inherit unscoped legacy automatically.
  bag.delete(`${LOCAL_LIFE_BASE_KEYS.lifeTools}::user-a`)
  assert.equal(
    readScopedStorage(LOCAL_LIFE_BASE_KEYS.lifeTools, { ownerId: 'user-a', getStorageSync }).value,
    null,
  )
})

test('writes go to scoped keys and never clear legacy', () => {
  const bag = new Map([[LOCAL_LIFE_BASE_KEYS.interviews, [{ id: 'legacy' }]]])
  writeScopedStorage(LOCAL_LIFE_BASE_KEYS.interviews, [{ id: 'guest-new' }], {
    ownerId: 'guest',
    setStorageSync: (key, value) => bag.set(key, value),
    removeStorageSync: key => bag.delete(key),
  })
  assert.deepEqual(bag.get('gap-interview-reviews-v1::guest'), [{ id: 'guest-new' }])
  assert.deepEqual(bag.get(LOCAL_LIFE_BASE_KEYS.interviews), [{ id: 'legacy' }])
})

test('weeklyLearningFromCloud reads nested value payloads', () => {
  assert.deepEqual(
    weeklyLearningFromCloud({
      week_start: '2026-12-01',
      value: { title: '英语', detail: '听力', target: 4, completed: 1, version: 3 },
    }),
    {
      weekStart: '2026-12-01',
      title: '英语',
      detail: '听力',
      target: 4,
      completed: 1,
      version: 3,
      source: 'cloud',
    },
  )
  assert.equal(weeklyLearningFromCloud({ week_start: '2026-12-01', value: {} }), null)
})

test('settleCloudOperation keeps processing instead of success', async () => {
  const completed = await settleCloudOperation({ id: 'ok', version: 1 })
  assert.equal(completed.status, 'completed')
  const processing = await settleCloudOperation(
    { httpStatus: 202, id: 'op-1' },
    { poll: async () => ({ status: 'processing', id: 'op-1' }) },
  )
  assert.equal(processing.status, 'processing')
  assert.equal(processing.operationId, 'op-1')
  const failed = await settleCloudOperation(
    { status: 'processing', operation_id: 'op-2' },
    { poll: async () => ({ status: 'failed', message: '事件库不可用' }) },
  )
  assert.equal(failed.status, 'failed')
  assert.match(failed.message, /事件库不可用/)
})

test('promptHabitSaveDestination maps modal choices without writing', async () => {
  assert.equal(await promptHabitSaveDestination({ showModal: ({ success }) => success({ confirm: true }) }), 'local')
  assert.equal(await promptHabitSaveDestination({ showModal: ({ success }) => success({ confirm: false }) }), 'login')
  assert.equal(await promptHabitSaveDestination({ showModal: null }), 'dismiss')
})
