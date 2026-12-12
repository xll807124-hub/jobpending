import test from 'node:test'
import assert from 'node:assert/strict'
import { createM3Client, M3ApiError } from '../wxapp/src/lib/m3-api.js'

const card = '11111111-1111-4111-8111-111111111111'
const operation = '22222222-2222-4222-8222-222222222222'
const exportId = '33333333-3333-4333-8333-333333333333'

test('export sends operation ID and keeps download token out of URL', async () => {
  const calls = []
  const client = createM3Client(async request => {
    calls.push(request)
    return { status: 200, data: request.responseType ? new ArrayBuffer(2) : { export_id: exportId, download_token: 'secret' } }
  })
  const ticket = await client.requestExport(operation)
  assert.equal(ticket.export_id, exportId)
  await client.downloadExport(ticket)
  assert.deepEqual(calls.map(call => call.path), ['/exports/cards', `/exports/${exportId}/download`])
  assert.equal(calls[0].headers['Operation-Id'], operation)
  assert.equal(calls[1].headers['Download-Token'], 'secret')
  assert.equal(calls[1].responseType, 'arraybuffer')
})

test('delete preserves version and reports processing without converting it to success', async () => {
  const calls = []
  const client = createM3Client(async request => {
    calls.push(request)
    return { status: 202, data: { id: operation, status: 'processing' } }
  })
  const result = await client.deleteCard(card, 4, operation)
  assert.equal(result.httpStatus, 202)
  assert.equal(result.status, 'processing')
  assert.equal(calls[0].headers['If-Match'], '"4"')
  assert.equal(calls[0].headers['Operation-Id'], operation)
})

test('restore and dispute use explicit operation IDs and surface server errors', async () => {
  const calls = []
  const client = createM3Client(async request => {
    calls.push(request)
    if (request.path.endsWith('/disputes')) return { status: 409, data: { code: 'DISPUTE_ALREADY_SUBMITTED', message: '已提交异议' } }
    return { status: 200, data: { status: 'completed' } }
  })
  await client.restoreCard(card, 5, operation)
  assert.equal(calls[0].headers['If-Match'], '"5"')
  await assert.rejects(client.submitDispute(card, '请核对', operation), error => error instanceof M3ApiError && error.status === 409 && error.code === 'DISPUTE_ALREADY_SUBMITTED')
  assert.deepEqual(calls[1].body, { reason: '请核对' })
})

test('discard uses DELETE /cards/{id}/discard with If-Match and keeps 202 as processing', async () => {
  const calls = []
  const client = createM3Client(async request => {
    calls.push(request)
    return {
      status: 202,
      data: { id: operation, status: 'processing', result: { discarded: true } },
    }
  })
  const result = await client.discardCard(card, 7, operation)
  assert.equal(result.httpStatus, 202)
  assert.equal(result.status, 'processing')
  assert.equal(result.result.discarded, true)
  assert.equal(calls[0].method, 'DELETE')
  assert.equal(calls[0].path, `/cards/${card}/discard`)
  assert.equal(calls[0].headers['If-Match'], '"7"')
  assert.equal(calls[0].headers['Operation-Id'], operation)
})

test('dispute preserves 202 processing instead of treating it as a completed case', async () => {
  const client = createM3Client(async () => ({ status: 202, data: { id: operation, status: 'processing', result: null } }))
  const result = await client.submitDispute(card, '请核对', operation)
  assert.equal(result.httpStatus, 202)
  assert.equal(result.status, 'processing')
  assert.equal(result.result, null)
})

test('supporting material uses the case endpoint and preserves processing status', async () => {
  const calls = []
  const client = createM3Client(async request => {
    calls.push(request)
    return { status: 202, data: { id: operation, status: 'processing' } }
  })
  const result = await client.submitSupportingMaterial(card, '  补交说明  ', operation)
  assert.equal(result.httpStatus, 202)
  assert.equal(result.status, 'processing')
  assert.equal(calls[0].path, `/me/recovery-cases/${card}/supporting-materials`)
  assert.equal(calls[0].headers['Operation-Id'], operation)
  assert.deepEqual(calls[0].body, { content: '补交说明' })
  await assert.rejects(client.submitSupportingMaterial(card, ' ', operation), TypeError)
  await assert.rejects(client.submitSupportingMaterial(card, '字'.repeat(2001), operation), TypeError)
  assert.equal(calls.length, 1)
})

test('invalid version and identifiers are rejected before any request', async () => {
  let count = 0
  const client = createM3Client(async () => { count++; return { status: 200, data: {} } })
  assert.rejects(client.deleteCard(card, 0, operation), TypeError)
  assert.rejects(client.previewDeletion('../other'), TypeError)
  assert.rejects(client.submitDispute(card, '  ', operation), TypeError)
  assert.equal(count, 0)
})

