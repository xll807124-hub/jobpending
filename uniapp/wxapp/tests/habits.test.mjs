import test from 'node:test'
import assert from 'node:assert/strict'
import {
  habitLogs,
  habitStreakDays,
  normalizeHabit,
  toggleHabitDate,
  validateHabit,
  validateHabitTitleUnique,
  findDuplicateHabitTitle,
  HABIT_TITLE_CONFLICT_MESSAGE,
} from '../src/domain.js'

test('旧习惯的最近打卡迁移为七日历史，取消当天不丢失之前记录', () => {
  const old = { id: 'h1', title: '动一动', lastChecked: '2026-12-02' }
  assert.deepEqual(habitLogs(old), ['2026-12-02'])
  const checked = toggleHabitDate(normalizeHabit(old), '2026-12-03')
  assert.deepEqual(checked.logs, ['2026-12-02', '2026-12-03'])
  assert.deepEqual(toggleHabitDate(checked, '2026-12-03').logs, ['2026-12-02'])
})

test('连续打卡天数按最近不间断日期累计，今天未打卡时可从昨天续算', () => {
  assert.equal(habitStreakDays({ logs: [] }, '2026-12-04'), 0)
  assert.equal(habitStreakDays({ logs: ['2026-12-02', '2026-12-03', '2026-12-04'] }, '2026-12-04'), 3)
  assert.equal(habitStreakDays({ logs: ['2026-12-02', '2026-12-03'] }, '2026-12-04'), 2)
  assert.equal(habitStreakDays({ logs: ['2026-12-01', '2026-12-03'] }, '2026-12-04'), 1)
  assert.equal(habitStreakDays({ logs: ['2026-12-01'] }, '2026-12-04'), 0)
})

test('习惯编辑要求名称和目标，保留合理长度', () => {
  assert.match(validateHabit('动一动', ''), /目标/)
  assert.match(validateHabit('', '轻松运动'), /名称/)
  assert.equal(validateHabit('动一动', '轻松运动 20 分钟'), '')
})

test('习惯名称前端唯一：新建撞名拦截，编辑可保留自身名称', () => {
  const habits = [
    { id: 'h1', title: '动一动' },
    { id: 'h2', title: ' 早起 ' },
  ]
  assert.equal(validateHabitTitleUnique('动一动', habits), HABIT_TITLE_CONFLICT_MESSAGE)
  assert.match(validateHabitTitleUnique(' 早起', habits), /同名/)
  assert.equal(validateHabitTitleUnique('喝水', habits), '')
  assert.equal(validateHabitTitleUnique('动一动', habits, { excludeId: 'h1' }), '')
  assert.equal(findDuplicateHabitTitle('早起', habits)?.id, 'h2')
})
