<script setup>
import { computed, ref } from 'vue'
import { onShow } from '@dcloudio/uni-app'
import { establishSession, clearSession, exchangeWechatCode, hasSession } from '../../lib/request.js'
import { describeNetworkError, describeWechatLoginError, resolveWechatLoginUi } from '../../lib/wechat-auth.js'
import { isMiniProgram } from '../../platform.js'

const localToken = ref('')
const error = ref('')
const busy = ref(false)
const showDevTools = ref(false)
const signedIn = ref(hasSession())
const agreementAccepted = ref(false)
const isDev = import.meta.env.DEV
const ui = computed(() => resolveWechatLoginUi({ isDev, isMpWeixin: isMiniProgram }))
onShow(() => { signedIn.value = hasSession() })

async function saveLocalSession() {
  if (!ui.value.showDevToken || busy.value) return
  error.value = ''
  busy.value = true
  try {
    await establishSession(localToken.value)
    signedIn.value = true
    localToken.value = ''
    uni.showToast({ title: '本地会话已保存', icon: 'none' })
    uni.navigateBack({ delta: 1 })
  } catch (problem) {
    error.value = problem?.message || '会话保存失败'
  } finally {
    busy.value = false
  }
}

async function loginWithWechat() {
  if (!ui.value.showWechatButton || busy.value) return
  if (!agreementAccepted.value) { error.value = '请先阅读并同意用户服务协议和用户隐私保护指引'; return }
  error.value = ''
  busy.value = true
  try {
    const loginResult = await new Promise((resolve, reject) => {
      uni.login({
        provider: 'weixin',
        success: resolve,
        fail: reject,
      })
    })
    const code = typeof loginResult?.code === 'string' ? loginResult.code : ''
    if (!code) throw new Error('未取得微信登录码，请稍后重试')
    await exchangeWechatCode(code)
    signedIn.value = true
    uni.showToast({ title: '已登录', icon: 'none' })
    uni.navigateBack({ delta: 1 })
  } catch (problem) {
    const raw = problem?.message || problem?.errMsg || ''
    error.value = /request:fail|ERR_|ECONN|net::|Failed to fetch|timeout/i.test(raw)
      ? describeNetworkError(raw)
      : (raw || describeWechatLoginError({}))
  } finally {
    busy.value = false
  }
}

function skipLogin() {
  if (busy.value) return
  uni.navigateBack({
    delta: 1,
    fail() {
      uni.switchTab({ url: '/pages/home/index' })
    },
  })
}

function logout() {
  if (busy.value) return
  uni.showModal({
    title: '退出登录？',
    content: '退出后会清除本机未提交的草稿。',
    confirmText: '退出',
    success(result) {
      if (!result.confirm) return
      clearSession()
      signedIn.value = false
      localToken.value = ''
      error.value = ''
      uni.showToast({ title: '已退出登录', icon: 'none' })
    },
  })
}
</script>

<template>
  <view class="page login-page">
    <view class="login-content">
      <view class="login-heading">
        <image class="login-brand-logo" src="/static/brand/logo.png" mode="aspectFit" />
        <text class="login-title">候职录</text>
      </view>

      <button v-if="ui.showWechatButton" class="skip-login" :disabled="busy" @tap="skipLogin">暂不登录</button>
      <button v-if="ui.showWechatButton" class="login-primary" :disabled="busy" @tap="loginWithWechat">{{ busy ? '登录中…' : '立即登录' }}</button>
      <view v-if="ui.showWechatButton" class="login-consent">
        <button class="consent-check" :aria-checked="agreementAccepted ? 'true' : 'false'" aria-label="同意用户服务协议和用户隐私保护指引" @tap="agreementAccepted = !agreementAccepted">
          <view class="consent-box" :class="{ checked: agreementAccepted }"><text v-if="agreementAccepted" class="consent-mark">✓</text></view>
        </button>
        <view class="consent-copy">
          <text>我已阅读并同意</text>
          <button class="login-link" @tap="uni.navigateTo({url:'/pages/agreement/index'})">《用户服务协议》</button>
          <text>与</text>
          <button class="login-link" @tap="uni.navigateTo({url:'/pages/privacy/index'})">《用户隐私保护指引》</button>
        </view>
      </view>
      <text v-else-if="!ui.showDevToken" class="login-unavailable">当前平台暂不支持微信登录</text>
      <view v-if="error" class="form-error login-error" role="alert">{{ error }}</view>

      <view v-if="ui.showDevToken" class="dev-section">
        <button class="dev-toggle" @tap="showDevTools = !showDevTools">开发调试 {{ showDevTools ? '收起' : '展开' }}</button>
        <view v-if="showDevTools" class="dev-form">
          <text class="field-label">测试会话令牌</text>
          <input v-model="localToken" class="dev-input" :password="true" placeholder="粘贴令牌" :disabled="busy" />
          <button class="outline-button dev-submit" :disabled="busy || !localToken.trim()" @tap="saveLocalSession">使用测试会话</button>
        </view>
      </view>

      <button v-if="signedIn" class="logout-button" :disabled="busy" @tap="logout">退出登录</button>
    </view>
  </view>
</template>

<style scoped>
.login-page { display: flex; flex-direction: column; justify-content: center; min-height: calc(100vh - 44px); padding-top: 48rpx; padding-bottom: 72rpx; box-sizing: border-box; }
.login-content { width: 100%; max-width: 640rpx; margin: 0 auto; box-sizing: border-box; }
.login-heading { display: flex; flex-direction: column; align-items: center; margin-bottom: 96rpx; }
.login-brand-logo { display: block; width: 144rpx; height: 144rpx; margin-bottom: 24rpx; border-radius: 32rpx; }
.login-title { display: block; color: #28392f; font-size: 52rpx; line-height: 1.3; font-weight: 700; letter-spacing: 2rpx; }
.login-primary { display: flex; align-items: center; justify-content: center; box-sizing: border-box; width: 100%; min-height: 100rpx; border: 2rpx solid #638773; border-radius: 28rpx; background: transparent; color: #4d7860; font-size: 30rpx; font-weight: 650; }
.skip-login { display: block; width: 100%; min-height: 72rpx; margin: 0 0 12rpx; padding: 0; border: 0; box-shadow: none; color: #667c6d; font-size: 28rpx; background: transparent; text-align: center; }
.login-consent { display: flex; align-items: center; gap: 10rpx; width: 100%; margin: 24rpx 0 0; box-sizing: border-box; font-size: 24rpx; line-height: 1.4; color: #536458; }
.consent-check { flex-shrink: 0; display: flex; align-items: center; justify-content: center; width: 28rpx; height: 28rpx; min-height: 0; margin: 0; padding: 0; border: 0; background: transparent; line-height: 1; }
.consent-box { display: flex; align-items: center; justify-content: center; box-sizing: border-box; width: 24rpx; height: 24rpx; border: 2rpx solid #9aa6a0; border-radius: 5rpx; background: #fff; }
.consent-box.checked { border-color: #638773; background: #638773; }
.consent-mark { color: #fff; font-size: 16rpx; line-height: 1; }
.consent-copy { flex: 1; min-width: 0; display: flex; flex-wrap: wrap; align-items: center; line-height: 1.4; }
.login-link { display: inline; margin: 0; padding: 0; border: 0; background: transparent; box-shadow: none; color: #4d7860; font-size: 24rpx; line-height: 1.4; min-height: 0; height: auto; }
.login-error { margin-top: 20rpx; }
.login-unavailable { display: block; color: #7e8b80; font-size: 27rpx; }
.dev-section { margin-top: 56rpx; border-top: 1rpx solid #e3e9e2; padding-top: 22rpx; }
.dev-toggle { display: block; min-height: 72rpx; padding: 0; border: 0; box-shadow: none; color: #7e8b80; font-size: 25rpx; background: transparent; text-align: left; }
.dev-form { padding: 16rpx 0 0; }
.dev-input { box-sizing: border-box; width: 100%; height: 88rpx; margin-top: 12rpx; padding: 0 24rpx; border: 2rpx solid #dce5dc; border-radius: 20rpx; background: #fff; }
.dev-submit { width: 100%; margin-top: 22rpx; }
.logout-button { display: block; min-height: 76rpx; margin: 52rpx auto 0; padding: 0 20rpx; border: 0; box-shadow: none; color: #667c6d; font-size: 26rpx; background: transparent; }
.login-primary::after, .login-link::after, .consent-check::after, .skip-login::after, .dev-toggle::after, .logout-button::after { border: 0; }
</style>
