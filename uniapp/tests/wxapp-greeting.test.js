import test from 'node:test'
import assert from 'node:assert/strict'
import { greetingForShanghaiHour } from '../wxapp/src/domain.js'

test('Shanghai greeting changes at every requested hour boundary', () => {
  const cases = [
    [0, '晚上好', 'moon'], [5, '晚上好', 'moon'],
    [6, '早上好', 'sun'], [10, '早上好', 'sun'],
    [11, '中午好', 'sun'], [12, '中午好', 'sun'],
    [13, '下午好', 'sun'], [16, '下午好', 'sun'],
    [17, '傍晚好', 'sunset'], [18, '傍晚好', 'sunset'],
    [19, '晚上好', 'moon'], [23, '晚上好', 'moon'],
  ]
  for (const [hour, label, icon] of cases) {
    assert.deepEqual(greetingForShanghaiHour(hour), { label, icon }, `hour ${hour}`)
  }
})

test('Shanghai greeting rejects invalid hours', () => {
  for (const hour of [-1, 24, 6.5, NaN]) assert.throws(() => greetingForShanghaiHour(hour), RangeError)
})
