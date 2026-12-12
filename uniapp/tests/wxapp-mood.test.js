import test from 'node:test'
import assert from 'node:assert/strict'

const saved = new Map()
let failWrite = false
globalThis.uni = {
  getStorageSync: key => saved.get(key),
  setStorageSync: (key, value) => {
    if (failWrite) throw new Error('storage full')
    saved.set(key, value)
  },
  removeStorageSync: key => saved.delete(key),
}

const { readTodayMood, writeTodayMood, readMoodJournal, writeMoodJournal, readMoodPrivacy, writeMoodPrivacy, readLifeTools, writeLifeTools, readInterviewReviews, writeInterviewReviews, readCareerStories, writeCareerStories } = await import('../wxapp/src/store.js')
const { validateMoodJournal } = await import('../wxapp/src/domain.js')

test('today mood saves, reloads, and does not appear as a new day selection', () => {
  assert.equal(writeTodayMood('2026-12-02', 'calm'), '')
  assert.deepEqual(readTodayMood('2026-12-02'), { value: 'calm', error: '' })
  assert.deepEqual(readTodayMood('2026-12-03'), { value: '', error: '' })
  assert.equal(writeTodayMood('2026-12-03', 'good'), '')
  assert.deepEqual(readTodayMood('2026-12-03'), { value: 'good', error: '' })
  assert.equal(writeTodayMood('2026-12-03', ''), '')
  assert.deepEqual(readTodayMood('2026-12-03'), { value: '', error: '' })
})

test('invalid mood and storage failure do not overwrite the last saved choice', () => {
  assert.equal(writeTodayMood('2026-12-02', 'happy'), '')
  assert.equal(writeTodayMood('2026-12-02', 'other'), '心情记录无效')
  failWrite = true
  assert.match(writeTodayMood('2026-12-02', 'tired'), /保存失败/)
  failWrite = false
  assert.deepEqual(readTodayMood('2026-12-02'), { value: 'happy', error: '' })
})

test('local life tools preserve records across reads and report storage failure', () => {
  const data = { plans: [{ id: 'p1', date: '2026-12-03', title: '出门走走', done: false }], habits: [{ id: 'h1', title: '散步', goal: '十分钟', lastChecked: '' }] }
  assert.equal(writeLifeTools(data), '')
  const saved = readLifeTools()
  assert.equal(saved.error, '')
  assert.equal(saved.habitsInitialized, false)
  assert.deepEqual(saved.plans, data.plans)
  assert.deepEqual(saved.habits, [{ ...data.habits[0], logs: [] }])
  failWrite = true
  assert.match(writeLifeTools({ plans: [], habits: [] }), /保存失败/)
  failWrite = false
  assert.deepEqual(readLifeTools().plans, data.plans)
})

test('interview reviews survive reload and failed writes preserve existing records', () => {
  const records = [{ id: 'i1', company: '山野设计', role: '设计师', date: '2026-12-03', improve: '练习项目说明' }]
  assert.equal(writeInterviewReviews(records), '')
  assert.deepEqual(readInterviewReviews(), { records, error: '' })
  failWrite = true
  assert.match(writeInterviewReviews([]), /保存失败/)
  failWrite = false
  assert.deepEqual(readInterviewReviews(), { records, error: '' })
})

test('career stories survive reload and failed writes preserve existing records', () => {
  const records = [{ id: 's1', title: '优化首次记录', category: '项目经历', action: '简化引导', result: '完成率提升' }]
  assert.equal(writeCareerStories(records), '')
  assert.deepEqual(readCareerStories(), { records, error: '' })
  failWrite = true
  assert.match(writeCareerStories([]), /保存失败/)
  failWrite = false
  assert.deepEqual(readCareerStories(), { records, error: '' })
})

test('mood journal saves notes, blocks duplicate dates, and keeps privacy toggle', () => {
  const records = [{ id: 'm1', date: '2026-12-01', mood: 'good', note: '和朋友喝了杯咖啡', credit: '主动约了朋友' }]
  assert.equal(writeMoodJournal(records), '')
  assert.deepEqual(readMoodJournal(), { records, error: '' })
  assert.equal(validateMoodJournal({ id: 'm2', date: '2026-12-01', mood: 'happy', note: '', credit: '' }, records), '这天已经有心情记录了，可以打开原记录修改')
  assert.equal(writeMoodPrivacy(true), '')
  assert.deepEqual(readMoodPrivacy(), { value: true, error: '' })
  failWrite = true
  assert.match(writeMoodJournal([]), /保存失败/)
  failWrite = false
  assert.deepEqual(readMoodJournal(), { records, error: '' })
})
