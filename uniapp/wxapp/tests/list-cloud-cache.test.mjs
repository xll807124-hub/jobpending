import test from 'node:test'
import assert from 'node:assert/strict'
import {
  LIST_PAGE_SIZE,
  buildListFilterKey,
  readListCloudCache,
  writeListCloudCache,
  clearListCloudCache,
  restorePagedListFromCache,
  persistPagedListCache,
} from '../src/lib/list-cloud-cache.js'
import { createPagedList } from '../src/lib/paged-list.js'

const memory = new Map()

test('list cloud cache keeps previous pages under the same filter key', async t => {
  const originalGet = globalThis.uni?.getStorageSync
  const originalSet = globalThis.uni?.setStorageSync
  const originalRemove = globalThis.uni?.removeStorageSync
  globalThis.uni = {
    ...(globalThis.uni || {}),
    getStorageSync: key => (memory.has(key) ? memory.get(key) : ''),
    setStorageSync: (key, value) => { memory.set(key, value) },
    removeStorageSync: key => { memory.delete(key) },
  }
  t.after(() => {
    memory.clear()
    if (originalGet) globalThis.uni.getStorageSync = originalGet
    else delete globalThis.uni.getStorageSync
    if (originalSet) globalThis.uni.setStorageSync = originalSet
    else delete globalThis.uni.setStorageSync
    if (originalRemove) globalThis.uni.removeStorageSync = originalRemove
    else delete globalThis.uni.removeStorageSync
  })

  assert.equal(LIST_PAGE_SIZE, 5)
  const filterKey = buildListFilterKey({ status: 'applied', q: '' })
  writeListCloudCache('cards', {
    items: [{ id: 'a' }, { id: 'b' }],
    nextCursor: 'next-1',
    exhausted: false,
    filterKey,
  })
  const cached = readListCloudCache('cards')
  assert.equal(cached.filterKey, filterKey)
  assert.deepEqual(cached.items.map(item => item.id), ['a', 'b'])
  assert.equal(cached.nextCursor, 'next-1')

  const state = createPagedList({ limit: 5 })
  assert.equal(restorePagedListFromCache(state, 'cards', filterKey), true)
  assert.equal(state.items.length, 2)
  assert.equal(state.nextCursor, 'next-1')
  assert.equal(restorePagedListFromCache(state, 'cards', buildListFilterKey({ status: 'offer' })), false)

  state.items = [...state.items, { id: 'c' }]
  state.nextCursor = null
  state.exhausted = true
  persistPagedListCache(state, 'cards', filterKey)
  assert.equal(readListCloudCache('cards').items.length, 3)

  clearListCloudCache('cards')
  assert.equal(readListCloudCache('cards').items.length, 0)
})
