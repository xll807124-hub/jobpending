import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeRoutePath, requiresLogin } from '../src/lib/auth-guard.js'

test('normalizeRoutePath strips query and hash', () => {
  assert.equal(normalizeRoutePath('pages/cards/index?create=1'), '/pages/cards/index')
  assert.equal(normalizeRoutePath('/pages/life/index?tool=habit#x'), '/pages/life/index')
})

test('tab and legal pages do not require login', () => {
  assert.equal(requiresLogin('/pages/home/index'), false)
  assert.equal(requiresLogin('/pages/toolbox/index'), false)
  assert.equal(requiresLogin('/pages/followups/index'), false)
  assert.equal(requiresLogin('/pages/me/index'), false)
  assert.equal(requiresLogin('/pages/login/index'), false)
  assert.equal(requiresLogin('/pages/agreement/index'), false)
  assert.equal(requiresLogin('/pages/privacy/index'), false)
})

test('cloud feature pages require login', () => {
  assert.equal(requiresLogin('/pages/cards/index'), true)
  assert.equal(requiresLogin('/pages/cards/index?create=1'), true)
  assert.equal(requiresLogin('/pages/interviews/index'), true)
  assert.equal(requiresLogin('/pages/stories/index'), true)
  assert.equal(requiresLogin('/pages/skills/index'), true)
  assert.equal(requiresLogin('/pages/data/index'), true)
  assert.equal(requiresLogin('/pages/life/index?tool=mood'), true)
  assert.equal(requiresLogin('/pages/recovery/index'), true)
  assert.equal(requiresLogin('/pages/card-detail/index'), true)
  assert.equal(requiresLogin('/pages/progress/index'), true)
  assert.equal(requiresLogin('/pages/action/index'), true)
})
