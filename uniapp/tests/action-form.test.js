import test from 'node:test'
import assert from 'node:assert/strict'
import {
  isTerminalStatus,
  pairErrorMessage,
  terminalActionMessage,
  validateActionPair,
} from '../wxapp/src/lib/action-form.js'

test('terminal statuses block pending action UI', () => {
  assert.equal(isTerminalStatus('offer'), true)
  assert.equal(isTerminalStatus('closed'), true)
  assert.equal(isTerminalStatus('interviewing'), false)
  assert.match(terminalActionMessage('ACTION_NOT_ALLOWED_IN_TERMINAL'), /ACTION_NOT_ALLOWED_IN_TERMINAL/)
})

test('action content and due must be paired; single clear rejected', () => {
  assert.equal(validateActionPair('跟进', '2026-12-02'), 'OK_SET')
  assert.equal(validateActionPair('', ''), 'OK_CLEAR')
  assert.equal(validateActionPair('只写内容', ''), 'PAIR_REQUIRED')
  assert.equal(validateActionPair('', '2026-12-02'), 'PAIR_REQUIRED')
  assert.match(pairErrorMessage('PAIR_REQUIRED'), /一起/)
})
