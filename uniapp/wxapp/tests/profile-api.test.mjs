import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const coreApi = readFileSync(new URL('../src/lib/core-api.js', import.meta.url), 'utf8')
const request = readFileSync(new URL('../src/lib/request.js', import.meta.url), 'utf8')
const mePage = readFileSync(new URL('../src/pages/me/index.vue', import.meta.url), 'utf8')

test('core-api 暴露头像上传/清除、昵称重置与注销账号', () => {
  assert.match(coreApi, /uploadAvatar\(/)
  assert.match(coreApi, /clearAvatar:\s*\(/)
  assert.match(coreApi, /resetDisplayName:\s*\(/)
  assert.match(coreApi, /cancelAccount:\s*\(/)
  assert.match(coreApi, /path:\s*'\/me\/avatar'/)
  assert.match(coreApi, /avatarReviewCapabilityHeader|X-Avatar-Review/)
  assert.match(coreApi, /'DELETE',\s*'\/me\/display-name'/)
  assert.match(coreApi, /'DELETE',\s*'\/me\/account'/)
  assert.match(coreApi, /'DELETE',\s*'\/me\/avatar'/)
})

test('request 支持鉴权上传与头像下载', () => {
  assert.match(request, /export async function uploadFile/)
  assert.match(request, /export async function downloadAuthedFile/)
  assert.match(request, /uni\.uploadFile/)
  assert.match(request, /uni\.downloadFile/)
  assert.match(request, /name:\s*['"]file['"]|name = 'file'/)
  assert.match(request, /Authorization:\s*`Bearer/)
})

test('我的页以弹窗编辑资料，接入微信头像与昵称组件', () => {
  assert.match(mePage, /openProfileModal/)
  assert.match(mePage, /profile-modal/)
  assert.match(mePage, /profile-name-row/)
  assert.match(mePage, /open-type="useChooseAvatar \? 'chooseAvatar' : ''"/)
  assert.match(mePage, /onChooseAvatar/)
  assert.match(mePage, /pickAvatarFromAlbum/)
  assert.match(mePage, /type="nickname"/)
  assert.doesNotMatch(mePage, /使用微信头像作为系统头像/)
  assert.doesNotMatch(mePage, /从相册选择/)
  assert.doesNotMatch(mePage, /点按昵称栏，在键盘上方选用微信昵称/)
  assert.doesNotMatch(mePage, /登录后可将头像同步到云端/)
  assert.match(mePage, /@nicknamereview/)
  assert.match(mePage, /@change="onNicknameChange"/)
  assert.match(mePage, /submitProfile/)
  assert.match(mePage, /markClearAvatar/)
  assert.match(mePage, /cancelAccount/)
  assert.match(mePage, /resumeAvatarReviewPoll/)
  assert.match(mePage, /readPendingAvatarReviewRecord/)
  assert.match(mePage, /startedAt: pending\.startedAt/)
  assert.match(mePage, /generation === avatarPollGeneration && loggedIn\.value/)
  assert.match(mePage, /\/me\/avatar\?t=/)
  assert.doesNotMatch(mePage, /shouldContinue: \(\) => pageVisible &&/)
  assert.match(mePage, /CONTENT_SAFETY_MESSAGES/)
  assert.doesNotMatch(mePage, /useWechatNickname/)
  assert.doesNotMatch(mePage, /使用微信昵称/)
  assert.doesNotMatch(mePage, /重置为默认昵称/)
  assert.doesNotMatch(mePage, /账号管理/)
  assert.doesNotMatch(mePage, /可直接选用微信昵称/)
  assert.match(mePage, /describeProfileError/)
})

test('登录会话解析保留 avatar_url', async () => {
  const { parseWechatSession } = await import('../src/lib/wechat-auth.js')
  const withAvatar = parseWechatSession({
    access_token: 'token-a',
    expires_at: '2099-01-01T00:00:00.000Z',
    profile: { id: 'u1', display_name: '测试', avatar_url: '/v1/me/avatar' },
  })
  assert.equal(withAvatar.profile.avatar_url, '/v1/me/avatar')
  const without = parseWechatSession({
    access_token: 'token-b',
    profile: { id: 'u2', display_name: '访客' },
  })
  assert.equal(without.profile.avatar_url, null)
})
