import test from 'node:test'
import assert from 'node:assert/strict'
import {
  LOGIN_PRIVACY_SUMMARY,
  PRIVACY_DRAFT_BANNER,
  PRIVACY_DRAFT_SECTIONS,
  PRIVACY_PENDING_FIELDS,
  assertPrivacyDraftMarkers,
} from '../wxapp/src/lib/privacy-copy.js'
import { describeSaveState } from '../wxapp/src/lib/save-state.js'

test('privacy draft keeps pending markers and never claims public commitment', () => {
  assert.match(PRIVACY_DRAFT_BANNER, /不作为对外隐私承诺/)
  assert.ok(PRIVACY_PENDING_FIELDS.length >= 9)
  for (const field of PRIVACY_PENDING_FIELDS) {
    assert.match(field.value, /待/)
  }
  const joined = [
    PRIVACY_DRAFT_BANNER,
    ...PRIVACY_DRAFT_SECTIONS.map((section) => `${section.title}${section.body}`),
    ...PRIVACY_PENDING_FIELDS.map((field) => `${field.label}${field.value}`),
  ].join('\n')
  assert.deepEqual(assertPrivacyDraftMarkers(joined), [])
  assert.match(joined, /本机草稿|仅保存在本机/)
  assert.doesNotMatch(joined, /已测得|已签定正式隐私/)
})

test('login summary points to draft and pending retention', () => {
  assert.match(LOGIN_PRIVACY_SUMMARY, /待核验|隐私说明草稿/)
  assert.doesNotMatch(LOGIN_PRIVACY_SUMMARY, /正式隐私承诺已生效/)
})

test('save-state labels follow M3-13 draft vocabulary', () => {
  assert.match(describeSaveState('local_draft'), /仅保存在本机/)
  assert.match(describeSaveState('local_draft'), /本机草稿/)
  assert.doesNotMatch(describeSaveState('local_draft'), /待同步/)
  assert.equal(describeSaveState('submitting'), '提交中')
  assert.match(describeSaveState('processing'), /提交中/)
  assert.match(describeSaveState('cloud_saved'), /^已保存到云端$/)
})
