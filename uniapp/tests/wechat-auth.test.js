import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildWechatAuthBody,
  describeWechatLoginError,
  parseWechatSession,
  resolveWechatLoginUi,
} from '../wxapp/src/lib/wechat-auth.js'

/** Contract fixture: OpenAPI Session shape for POST /auth/wechat 200. Marked local fixture only. */
const SESSION_FIXTURE = {
  access_token: 'fixture_token_not_for_production_use_____________',
  expires_at: '2099-01-01T00:00:00.000Z',
  profile: { id: '11111111-1111-4111-8111-111111111111', display_name: 'Fixture User' },
}

test('buildWechatAuthBody accepts trimmed code and rejects empty/overlong', () => {
  assert.deepEqual(buildWechatAuthBody('  abc  '), { code: 'abc' })
  assert.throws(() => buildWechatAuthBody(''), /不能为空/)
  assert.throws(() => buildWechatAuthBody('x'.repeat(1025)), /过长/)
})

test('parseWechatSession requires token and profile id; never invents success', () => {
  const parsed = parseWechatSession(SESSION_FIXTURE)
  assert.equal(parsed.access_token, SESSION_FIXTURE.access_token)
  assert.equal(parsed.profile.id, SESSION_FIXTURE.profile.id)
  assert.throws(() => parseWechatSession({}), /缺少会话令牌/)
  assert.throws(() => parseWechatSession({ access_token: 'x' }), /缺少本人档案/)
  assert.throws(() => parseWechatSession(null), /无效/)
})

test('describeWechatLoginError maps network / 401 / 404 without fake success wording', () => {
  assert.match(describeWechatLoginError({ networkMessage: '网络请求失败，请保留当前页面后重试' }), /网络请求失败/)
  assert.match(describeWechatLoginError({ networkMessage: 'request:fail' }), /暂时无法连接/)
  assert.match(describeWechatLoginError({ networkMessage: 'net::ERR_CONNECTION_REFUSED' }), /暂时无法连接/)
  assert.doesNotMatch(describeWechatLoginError({ networkMessage: 'request:fail' }), /request:fail|ERR_|后端|服务器已启动|接口配置/)
  assert.match(describeWechatLoginError({ status: 401, data: { code: 'UNAUTHENTICATED' } }), /微信登录未通过/)
  assert.match(describeWechatLoginError({ status: 404 }), /尚未启用/)
  assert.doesNotMatch(describeWechatLoginError({ status: 500 }), /已登录|成功/)
})

test('resolveWechatLoginUi keeps test token out of formal builds and exposes wechat only on mp', () => {
  const prodMp = resolveWechatLoginUi({ isDev: false, isMpWeixin: true })
  assert.equal(prodMp.showDevToken, false)
  assert.equal(prodMp.showWechatButton, true)
  assert.match(prodMp.blockedHint, /auth\/wechat/)
  assert.match(prodMp.blockedHint, /不会假装成功/)

  const prodH5 = resolveWechatLoginUi({ isDev: false, isMpWeixin: false })
  assert.equal(prodH5.showDevToken, false)
  assert.equal(prodH5.showWechatButton, false)
  assert.match(prodH5.blockedHint, /微信小程序/)

  const dev = resolveWechatLoginUi({ isDev: true, isMpWeixin: false })
  assert.equal(dev.showDevToken, true)
  assert.equal(dev.showWechatButton, false)
})
