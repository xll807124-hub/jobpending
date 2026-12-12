import test from 'node:test'
import assert from 'node:assert/strict'
import { requestReminderPermission } from '../src/platform.js'

test('微信一次订阅仅对指定模板读取授权结果', async () => {
  let requests = 0
  globalThis.wx = {
    requestSubscribeMessage({ tmplIds, success }) {
      requests += 1
      assert.deepEqual(tmplIds, ['template_test_123'])
      success({ template_test_123: 'accept', unrelated: 'reject' })
    },
  }
  try {
    assert.equal(await requestReminderPermission('template_test_123'), 'accept')
    assert.equal(requests, 1)
  } finally { delete globalThis.wx }
})

test('微信拒绝与取消不会被当成接受', async () => {
  globalThis.wx = { requestSubscribeMessage({ success }) { success({ template_test_123: 'reject' }) } }
  try { assert.equal(await requestReminderPermission('template_test_123'), 'reject') }
  finally { delete globalThis.wx }
  globalThis.wx = { requestSubscribeMessage({ success }) { success({}) } }
  try { assert.equal(await requestReminderPermission('template_test_123'), 'cancel') }
  finally { delete globalThis.wx }
})
