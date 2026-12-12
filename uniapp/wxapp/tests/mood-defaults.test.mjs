import test from 'node:test'
import assert from 'node:assert/strict'
import { defaultMoodNote, moodOption } from '../src/domain.js'

test('defaultMoodNote 用 shortLabel 生成默认日记', () => {
  assert.equal(defaultMoodNote('happy'), '今天心情很“开心”')
  assert.equal(defaultMoodNote('calm'), '今天心情很“平静”')
  assert.equal(defaultMoodNote('tired'), '今天心情很“疲惫”')
})

test('未知心情回退到不错', () => {
  assert.equal(defaultMoodNote('unknown'), '今天心情很“不错”')
  assert.equal(defaultMoodNote(''), '今天心情很“不错”')
  assert.equal(moodOption('good')?.shortLabel, '不错')
})
