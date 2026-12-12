import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveApiBaseUrl, isApiConfigured } from '../wxapp/src/lib/api-base.js'

test('explicit VITE_API_BASE_URL wins and strips trailing slash', () => {
  assert.equal(
    resolveApiBaseUrl({ configured: ' http://127.0.0.1:3000/v1/ ', isDev: false, platform: 'mp-weixin' }),
    'http://127.0.0.1:3000/v1',
  )
})

test('H5 development uses Vite proxy path', () => {
  assert.equal(resolveApiBaseUrl({ configured: '', isDev: true, platform: 'h5' }), '/v1')
})

test('mini-program development uses absolute local backend', () => {
  assert.equal(
    resolveApiBaseUrl({ configured: '', isDev: true, platform: 'mp-weixin' }),
    'http://127.0.0.1:3000/v1',
  )
})

test('production without config leaves base empty', () => {
  assert.equal(resolveApiBaseUrl({ configured: '', isDev: false, platform: 'mp-weixin' }), '')
  assert.equal(isApiConfigured({ configured: '', isDev: false, platform: 'mp-weixin' }), false)
})

test('production with config is considered configured', () => {
  assert.equal(
    isApiConfigured({ configured: 'http://127.0.0.1:3000/v1', isDev: false, platform: 'mp-weixin' }),
    true,
  )
})
