import test from 'node:test'
import assert from 'node:assert/strict'
import { migrateJob, validateJob, pendingJobs, weeklyReview, weekBounds, offsetDate } from '../src/domain.js'

test('旧岗位记录迁移为投递卡并保留跟进日期', () => {
  const job = migrateJob({ id: '1', company: '山野', role: '设计师', status: '已投递', date: '2026-11-25', followUp: '2026-12-02' })
  assert.equal(job.title, '山野 · 设计师')
  assert.equal(job.source, '其他')
  assert.equal(job.nextAction, '跟进投递进展')
  assert.equal(job.nextDate, '2026-12-02')
  assert.deepEqual(job.updates, [])
  assert.equal(migrateJob({ ...job, nextAction: '', nextDate: '' }).nextAction, '')
})

test('投递卡最少填写标题和来源，下一动作与日期成对', () => {
  const base = { title: '设计师岗位', source: '社群', status: '待投递' }
  assert.equal(validateJob(base), '')
  assert.match(validateJob({ ...base, title: ' ' }), /标题/)
  assert.match(validateJob({ ...base, source: '' }), /来源/)
  assert.match(validateJob({ ...base, nextAction: '联系招聘方' }), /日期/)
  assert.match(validateJob({ ...base, nextDate: '2026-12-01' }), /下一动作/)
})

test('待跟进只包含未完成且仍推进中的动作，按日期排序', () => {
  const jobs = [
    { title: 'B', status: '已投递', nextAction: '查看邮件', nextDate: '2026-12-02', actionDone: false },
    { title: 'A', status: '面试中', nextAction: '准备材料', nextDate: '2026-12-01', actionDone: false },
    { title: 'C', status: '结束', nextAction: '跟进', nextDate: '2026-11-30', actionDone: false },
    { title: 'D', status: '已投递', nextAction: '跟进', nextDate: '2026-11-30', actionDone: true },
  ]
  assert.deepEqual(pendingJobs(jobs).map(job => job.title), ['A', 'B'])
})

test('周回顾统计新增、更新、待办和逾期', () => {
  assert.deepEqual(weekBounds('2026-11-30'), { start: '2026-11-30', end: '2026-12-06' })
  const jobs = [
    { title: 'A', createdAt: '2026-11-30', date: '2026-11-30', status: '已投递', nextAction: '跟进', nextDate: '2026-12-01', updates: [{ date: '2026-12-02' }] },
    { title: 'B', createdAt: '2026-11-20', date: '2026-11-20', status: '面试中', nextAction: '准备', nextDate: '2026-11-28', updates: [{ date: '2026-11-30' }] },
  ]
  assert.deepEqual(weeklyReview(jobs, '2026-11-30'), { start: '2026-11-30', end: '2026-12-06', added: 1, updated: 2, due: 1, overdue: 1 })
  assert.equal(offsetDate(1, '2026-12-31'), '2027-01-01')
})
