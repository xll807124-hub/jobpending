import test from 'node:test'
import assert from 'node:assert/strict'
import { runway, monthSummary, validateRecord, makeSeed, today, offsetDate } from '../src/domain.js'

test('续航估算覆盖常规、无消耗和零存款', () => {
  assert.deepEqual(runway({ savings: 58000, fixed: 2800, flexible: 2200, income: 1000 }), { monthly: 4000, months: 14.5 })
  assert.equal(runway({ savings: 100, fixed: 100, flexible: 0, income: 100 }).months, null)
  assert.equal(runway({ savings: 100, fixed: 100, flexible: 0, income: 200 }).months, null)
  assert.equal(runway({ savings: 0, fixed: 100, flexible: 0, income: 0 }).months, 0)
})
test('月度收支排除其他月份并区分收入支出', () => {
  assert.deepEqual(monthSummary([{ date: '2026-11-01', type: '支出', amount: 12.5 }, { date: '2026-11-02', type: '收入', amount: 100 }, { date: '2026-10-30', type: '支出', amount: 200 }], '2026-11-23'), { expense: 12.5, income: 100 })
})
test('重要任务一天最多三件，编辑自身不占额外名额', () => {
  const seed = makeSeed()
  assert.match(validateRecord('tasks', { title: '新的任务', category: '生活', date: today(), important: true }, seed), /三件/)
  assert.equal(validateRecord('tasks', seed.tasks[0], seed), '')
  assert.equal(validateRecord('tasks', { title: '普通任务', date: today(), important: false }, seed), '')
})
test('一日一条心情，允许修改已有记录', () => {
  const seed = makeSeed()
  assert.match(validateRecord('moods', { date: offsetDate(-1), mood: '平平淡淡' }, seed), /已经有/)
  assert.equal(validateRecord('moods', seed.moods[0], seed), '')
})
test('学习进度与账目金额必须有效', () => {
  const seed = makeSeed()
  assert.match(validateRecord('skills', { title: '学习', weekly: '任务', target: 2, progress: 3 }, seed), /不能超过/)
  assert.match(validateRecord('ledger', { title: '午餐', amount: -1, date: today() }, seed), /金额/)
  assert.match(validateRecord('ledger', { title: '午餐', amount: Infinity, date: today() }, seed), /金额/)
  assert.match(validateRecord('jobs', { company: ' ', role: '设计师', date: today() }, seed), /公司/)
})
test('日期计算正确跨越月末与年末', () => {
  assert.equal(offsetDate(1, '2026-12-31'), '2027-01-01')
  assert.equal(offsetDate(-1, '2026-03-01'), '2026-02-28')
})
