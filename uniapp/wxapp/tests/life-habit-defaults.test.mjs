import test from 'node:test'
import assert from 'node:assert/strict'
import { habitTemplates } from '../src/domain.js'
import {
  buildLocalHabitDefaults,
  habitDedupeKey,
  mergeHabitsPreferCloud,
  missingHabitTemplates,
  purgeLocalHabitShadows,
  shouldSeedLocalHabitDefaults,
} from '../src/lib/life-habit-defaults.js'

test('logged-in users never auto-seed local habit defaults', () => {
  assert.equal(shouldSeedLocalHabitDefaults({ hasSession: true, habitsInitialized: false }), false)
  assert.equal(shouldSeedLocalHabitDefaults({ hasSession: false, habitsInitialized: false }), true)
  assert.equal(shouldSeedLocalHabitDefaults({ hasSession: false, habitsInitialized: true }), false)
  assert.equal(shouldSeedLocalHabitDefaults({ hasSession: false, habitsInitialized: false, storageError: true }), false)
})

test('missingHabitTemplates skips titles already present locally or in cloud', () => {
  const missing = missingHabitTemplates(habitTemplates, [
    { id: 'c1', title: '好好喝水', templateId: 'water', source: 'cloud' },
    { id: 'l1', title: '动一动', source: 'local' },
  ])
  assert.deepEqual(missing.map(item => item.templateId).sort(), ['outside', 'rest'])
})

test('mergeHabitsPreferCloud hides local shadow copies of cloud habits', () => {
  const merged = mergeHabitsPreferCloud(
    [{ id: 'cloud-water', title: '好好喝水', templateId: 'water', source: 'cloud', streak_days: 3 }],
    [
      { id: 'local-water', title: '好好喝水', templateId: 'water', source: 'local', logs: ['2026-12-07'] },
      { id: 'local-custom', title: '拉伸', source: 'local' },
    ],
  )
  assert.equal(merged.length, 2)
  assert.equal(merged[0].id, 'cloud-water')
  assert.equal(merged[0].source, 'cloud')
  assert.equal(merged[1].id, 'local-custom')
  assert.equal(habitDedupeKey({ templateId: 'move', title: '动一动' }), 'template:move')
})

test('buildLocalHabitDefaults only creates uncovered templates', () => {
  let n = 0
  const defaults = buildLocalHabitDefaults(
    habitTemplates,
    [{ id: 'x', title: '去户外', templateId: 'outside' }],
    () => `id-${++n}`,
  )
  assert.equal(defaults.length, 3)
  assert.ok(defaults.every(item => item.source === 'local' && item.logs.length === 0))
  assert.deepEqual(defaults.map(item => item.templateId).sort(), ['move', 'rest', 'water'])
})

test('purgeLocalHabitShadows removes cloud shadows and local duplicates', () => {
  const { kept, removed } = purgeLocalHabitShadows(
    [{ id: 'cloud-water', title: '好好喝水', templateId: 'water' }],
    [
      { id: 'local-water', title: '好好喝水', templateId: 'water' },
      { id: 'local-a', title: '拉伸' },
      { id: 'local-b', title: '拉伸' },
      { id: 'local-unique', title: '早读' },
    ],
  )
  assert.deepEqual(kept.map(item => item.id), ['local-a', 'local-unique'])
  assert.deepEqual(removed.map(item => item.id).sort(), ['local-b', 'local-water'])
})
