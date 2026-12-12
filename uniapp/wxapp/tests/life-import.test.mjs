import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
const source = readFileSync(new URL('../src/lib/life-sync.js', import.meta.url), 'utf8')
const start = source.indexOf('function fingerprint(')
const body = source.slice(start)
const { buildLifeImportBody, collectConflictDecisions } = await import(`data:text/javascript,${encodeURIComponent(`const createOperationId=()=>''; ${body}`)}`)

test('导入五类记录沿用批次和稳定源指纹，保留计划字段、client_id 与习惯完整打卡历史', () => {
  const data = {
    plans: [{ id: 'plan-1', date: '2026-12-04', title: '整理资料', category: '生活', time: '09:30', important: true, done: false }],
    habits: [{ id: 'habit-1', title: '散步', icon: 'Moon', logs: Array.from({ length: 9 }, (_, i) => `2026-11-${String(i + 21).padStart(2, '0')}`) }],
    weeklyLearning: { weekStart: '2026-11-30', title: '练习', target: 3, completed: 1 },
    stories: [{ id: 'story-1', title: '项目', category: '项目经历', action: '完成方案' }],
    skills: [{ id: 'skill-1', title: '表达', weekly: '练习一次', target: 3 }],
  }
  const batch = '11111111-1111-4111-8111-111111111111'
  const first = buildLifeImportBody(data, batch)
  const second = buildLifeImportBody(data, batch)
  assert.deepEqual(first, second)
  assert.equal(first.batch_id, batch)
  assert.deepEqual(first.items.map(item => item.type), ['life_plan', 'habit', 'weekly_learning', 'career_story', 'skill_goal'])
  assert.equal(first.items[0].payload.time, '09:30')
  assert.equal(first.items[0].payload.important, true)
  assert.equal(first.items[0].client_id, 'plan-1')
  assert.equal(first.items[1].client_id, 'habit-1')
  assert.equal(first.items[2].client_id, '2026-11-30')
  assert.deepEqual(first.items[1].payload.checked_days, Array.from({ length: 9 }, (_, i) => `2026-11-${String(i + 21).padStart(2, '0')}`))
  assert.equal(first.items[1].payload.icon, 'Moon')
  assert.ok(first.items.every(item => item.source_fingerprint.length >= 8))
})

test('id 不同标题相同时询问是否覆盖：确认覆盖，取消跳过', async () => {
  const details = [
    { index: 0, status: 'accepted' },
    { index: 1, status: 'conflict', conflict_title: '同名习惯' },
    { index: 2, status: 'conflict', conflict_title: '同名经历' },
  ]
  const prompts = []
  const answers = [true, false]
  const decisions = await collectConflictDecisions(details, async (options) => {
    prompts.push(options)
    return answers.shift()
  })
  assert.equal(prompts.length, 2)
  assert.match(prompts[0].content, /标题相同/)
  assert.match(prompts[0].content, /ID 不同/)
  assert.equal(prompts[0].confirmText, '覆盖')
  assert.equal(prompts[0].cancelText, '跳过')
  assert.deepEqual(decisions, [
    { index: 1, action: 'overwrite' },
    { index: 2, action: 'skip' },
  ])
})
