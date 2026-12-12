import test from 'node:test'
import assert from 'node:assert/strict'
import {
  LOCAL_LIFE_BASE_KEYS,
  resolveLocalOwnerId,
  scopedLocalKey,
  readScopedStorage,
  writeScopedStorage,
  listLegacyUnscopedKeys,
} from '../src/lib/local-scope.js'
import { weeklyLearningFromCloud } from '../src/lib/life-weekly.js'
import { settleCloudOperation, promptHabitSaveDestination } from '../src/lib/life-operation.js'

function memoryStorage(seed = {}) {
  const map = new Map(Object.entries(seed))
  return {
    getStorageSync(key) { return map.has(key) ? map.get(key) : '' },
    setStorageSync(key, value) { map.set(key, value) },
    removeStorageSync(key) { map.delete(key) },
    map,
  }
}

test('GAP-11: same device A and B keep separate scoped life records; guest may read legacy only', () => {
  const storage = memoryStorage({
    [LOCAL_LIFE_BASE_KEYS.lifeTools]: { plans: [{ id: 'legacy' }], habits: [] },
  })
  writeScopedStorage(LOCAL_LIFE_BASE_KEYS.lifeTools, { plans: [{ id: 'a-plan' }], habits: [] }, {
    ownerId: 'user-a',
    setStorageSync: storage.setStorageSync,
    removeStorageSync: storage.removeStorageSync,
  })
  writeScopedStorage(LOCAL_LIFE_BASE_KEYS.lifeTools, { plans: [{ id: 'b-plan' }], habits: [] }, {
    ownerId: 'user-b',
    setStorageSync: storage.setStorageSync,
    removeStorageSync: storage.removeStorageSync,
  })

  const forA = readScopedStorage(LOCAL_LIFE_BASE_KEYS.lifeTools, {
    ownerId: 'user-a',
    getStorageSync: storage.getStorageSync,
  })
  const forB = readScopedStorage(LOCAL_LIFE_BASE_KEYS.lifeTools, {
    ownerId: 'user-b',
    getStorageSync: storage.getStorageSync,
  })
  const forGuest = readScopedStorage(LOCAL_LIFE_BASE_KEYS.lifeTools, {
    ownerId: 'guest',
    getStorageSync: storage.getStorageSync,
  })

  assert.equal(forA.value.plans[0].id, 'a-plan')
  assert.equal(forB.value.plans[0].id, 'b-plan')
  assert.equal(forGuest.legacy, true)
  assert.equal(forGuest.value.plans[0].id, 'legacy')
  assert.equal(readScopedStorage(LOCAL_LIFE_BASE_KEYS.lifeTools, {
    ownerId: 'user-a',
    getStorageSync: storage.getStorageSync,
  }).legacy, false)
  assert.deepEqual(listLegacyUnscopedKeys({ getStorageSync: storage.getStorageSync }), [LOCAL_LIFE_BASE_KEYS.lifeTools])
  assert.equal(scopedLocalKey(LOCAL_LIFE_BASE_KEYS.mood, 'user-a'), `${LOCAL_LIFE_BASE_KEYS.mood}::user-a`)
  assert.equal(resolveLocalOwnerId({ user_id: 'user-a' }), 'user-a')
  assert.equal(resolveLocalOwnerId(null), 'guest')
})

test('GAP-10: weekly learning nested value unpacks for immediate UI', () => {
  const nested = weeklyLearningFromCloud({
    week_start: '2026-12-01',
    value: { title: '英语', detail: '听力', target: 3, completed: 1, version: 2 },
  })
  assert.deepEqual(nested, {
    weekStart: '2026-12-01',
    title: '英语',
    detail: '听力',
    target: 3,
    completed: 1,
    version: 2,
    source: 'cloud',
  })
  assert.equal(weeklyLearningFromCloud({ title: '扁平' }, '2026-12-01')?.title, '扁平')
  assert.equal(weeklyLearningFromCloud(null), null)
})

test('GAP-16: settleCloudOperation keeps processing and never pretends success', async () => {
  const done = await settleCloudOperation({ id: 'op-1', status: 'completed', title: 'ok' })
  assert.equal(done.status, 'completed')

  const pending = await settleCloudOperation(
    { httpStatus: 202, id: 'op-2', status: 'processing' },
    { poll: async () => ({ status: 'processing', id: 'op-2' }) },
  )
  assert.equal(pending.status, 'processing')
  assert.equal(pending.operationId, 'op-2')
  assert.match(pending.message, /不能当作云端完成/)

  const failed = await settleCloudOperation(
    { status: 'processing', operation_id: 'op-3' },
    { poll: async () => ({ status: 'failed', message: '独立事件失败' }) },
  )
  assert.equal(failed.status, 'failed')
  assert.equal(failed.operationId, 'op-3')
})

test('GAP-12: habit destination prompt never auto-writes; confirm/cancel/dismiss only', async () => {
  const local = await promptHabitSaveDestination({
    showModal: ({ success }) => success({ confirm: true }),
  })
  const login = await promptHabitSaveDestination({
    showModal: ({ success }) => success({ confirm: false }),
  })
  const dismiss = await promptHabitSaveDestination({
    showModal: ({ fail }) => fail(),
  })
  assert.equal(local, 'local')
  assert.equal(login, 'login')
  assert.equal(dismiss, 'dismiss')
})
