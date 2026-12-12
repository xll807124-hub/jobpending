import test from 'node:test'
import assert from 'node:assert/strict'
import {
  absorbLocalHabitLogsIntoDrafts,
  applyHabitCheckDraft,
  clearSyncedHabitCheck,
  countPendingHabitChecks,
  effectiveHabitLogs,
  isLikelyOfflineHabitError,
  listHabitCheckSyncActions,
  normalizeHabitCheckDrafts,
  toggleHabitCheckDraft,
} from '../src/lib/life-habit-sync.js'

test('normalizeHabitCheckDrafts drops empty entries and invalid dates', () => {
  const drafts = normalizeHabitCheckDrafts({
    a: { add: ['2026-12-07', 'bad', '2026-12-07'], remove: [] },
    b: { add: [], remove: [] },
    c: null,
  })
  assert.deepEqual(drafts, { a: { add: ['2026-12-07'], remove: [] } })
})

test('toggleHabitCheckDraft queues then undoes without opposite pending', () => {
  let drafts = {}
  drafts = toggleHabitCheckDraft(drafts, 'h1', '2026-12-07', false).drafts
  assert.deepEqual(drafts.h1.add, ['2026-12-07'])
  drafts = toggleHabitCheckDraft(drafts, 'h1', '2026-12-07', true).drafts
  assert.equal(drafts.h1, undefined)
  drafts = toggleHabitCheckDraft(drafts, 'h1', '2026-12-07', true).drafts
  assert.deepEqual(drafts.h1.remove, ['2026-12-07'])
  drafts = toggleHabitCheckDraft(drafts, 'h1', '2026-12-07', false).drafts
  assert.equal(drafts.h1, undefined)
})

test('effectiveHabitLogs applies pending drafts only for cloud habits', () => {
  const cloud = { id: 'c1', source: 'cloud', logs: ['2026-12-05'] }
  const local = { id: 'l1', source: 'local', logs: ['2026-12-05'] }
  const drafts = { c1: { add: ['2026-12-07'], remove: ['2026-12-05'] } }
  assert.deepEqual(effectiveHabitLogs(cloud, drafts), ['2026-12-07'])
  assert.deepEqual(effectiveHabitLogs(local, drafts), ['2026-12-05'])
  assert.deepEqual(applyHabitCheckDraft(['2026-12-05'], drafts.c1), ['2026-12-07'])
})

test('absorbLocalHabitLogsIntoDrafts moves shadow days onto cloud drafts', () => {
  const result = absorbLocalHabitLogsIntoDrafts(
    [{ id: 'cloud-water', title: '好好喝水', templateId: 'water', source: 'cloud', logs: ['2026-12-05'] }],
    [
      { id: 'local-water', title: '好好喝水', templateId: 'water', source: 'local', logs: ['2026-12-05', '2026-12-07'] },
      { id: 'local-custom', title: '拉伸', source: 'local', logs: ['2026-12-06'] },
    ],
    {},
  )
  assert.equal(result.absorbed, 1)
  assert.deepEqual(result.drafts['cloud-water'].add, ['2026-12-07'])
  assert.equal(result.localHabits.length, 1)
  assert.equal(result.localHabits[0].id, 'local-custom')
})

test('listHabitCheckSyncActions and clearSyncedHabitCheck round-trip', () => {
  const drafts = {
    h1: { add: ['2026-12-07'], remove: ['2026-12-06'] },
    missing: { add: ['2026-12-01'], remove: [] },
  }
  const actions = listHabitCheckSyncActions(drafts, [{ id: 'h1', version: 3 }])
  assert.deepEqual(actions, [
    { habitId: 'h1', day: '2026-12-07', type: 'check', version: 3 },
    { habitId: 'h1', day: '2026-12-06', type: 'uncheck', version: 3 },
  ])
  assert.equal(countPendingHabitChecks(drafts), 3)
  const afterCheck = clearSyncedHabitCheck(drafts, 'h1', '2026-12-07', 'check')
  assert.deepEqual(afterCheck.h1, { add: [], remove: ['2026-12-06'] })
  const afterBoth = clearSyncedHabitCheck(afterCheck, 'h1', '2026-12-06', 'uncheck')
  assert.equal(afterBoth.h1, undefined)
})

test('isLikelyOfflineHabitError recognizes network copy', () => {
  assert.equal(isLikelyOfflineHabitError({ message: '暂时无法连接服务器' }), true)
  assert.equal(isLikelyOfflineHabitError({ errMsg: 'request:fail' }), true)
  assert.equal(isLikelyOfflineHabitError({ message: '版本冲突' }), false)
})
