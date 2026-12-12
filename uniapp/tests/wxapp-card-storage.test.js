import test from 'node:test'
import assert from 'node:assert/strict'
import { loadCardStorage } from '../wxapp/src/lib/card-storage.js'

const key = 'kongdangqi-v1'
const backupKey = 'kongdangqi-v1-before-card-migration'
const migrateJob = job => {
  if (!job || typeof job !== 'object') throw new TypeError('Invalid card')
  return { ...job, migrated: true }
}

function load(saved, { failRead = false, failBackup = false } = {}) {
  const values = new Map([[key, saved]])
  const result = loadCardStorage({
    key, backupKey, migrateJob,
    getStorageSync: name => {
      if (failRead && name === key) throw new Error('read failed')
      return values.get(name)
    },
    setStorageSync: (name, value) => {
      if (failBackup) throw new Error('storage full')
      values.set(name, value)
    },
  })
  return { result, values }
}

test('new install starts empty and can save', () => {
  const { result } = load(undefined)
  assert.equal(result.writable, true)
  assert.equal(result.readable, true)
  assert.equal(result.warning, '')
  assert.deepEqual(result.state.jobs, [])
})

test('valid legacy cards are migrated only after a backup succeeds', () => {
  const saved = { version: 1, data: { profile: { name: '小明' }, jobs: [{ id: 'a' }] } }
  const { result, values } = load(saved)
  assert.equal(result.writable, true)
  assert.deepEqual(result.state.jobs, [{ id: 'a', migrated: true }])
  assert.deepEqual(values.get(backupKey), saved)
})

test('unreadable and unsupported records block overwriting the original', () => {
  for (const saved of ['{broken', { version: 2, data: { jobs: [] } }, { version: 1, data: { jobs: [null] } }]) {
    const { result, values } = load(saved)
    assert.equal(result.writable, false)
    assert.equal(result.readable, false)
    assert.match(result.warning, /暂停写入/)
    assert.equal(values.get(key), saved)
  }
  assert.equal(load('anything', { failRead: true }).result.writable, false)
})

test('backup failure keeps readable cards visible but blocks overwrite', () => {
  const saved = { version: 1, data: { jobs: [{ id: 'a' }] } }
  const { result, values } = load(saved, { failBackup: true })
  assert.equal(result.writable, false)
  assert.equal(result.readable, true)
  assert.deepEqual(result.state.jobs, [{ id: 'a', migrated: true }])
  assert.equal(values.get(key), saved)
})

test('a later state change cannot overwrite a corrupt stored record', async () => {
  const values = new Map([[key, '{broken']])
  globalThis.uni = {
    getStorageSync: name => values.get(name),
    setStorageSync: (name, value) => values.set(name, value),
    removeStorageSync: name => values.delete(name),
  }
  const { state, storageStatus } = await import('../wxapp/src/store.js?card-storage-regression')
  state.profile.name = '试用者'
  assert.equal(values.get(key), '{broken')
  assert.match(storageStatus.warning, /暂停写入/)
})
