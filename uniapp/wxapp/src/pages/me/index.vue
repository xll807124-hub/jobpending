<script setup>
import { computed, nextTick, ref } from 'vue'
import { state, storageStatus } from '../../store.js'
import { isApp, isMiniProgram, showMessage } from '../../platform.js'
import { onShow } from '@dcloudio/uni-app'
import { coreApi } from '../../lib/core-api.js'
import {
  CONTENT_SAFETY_MESSAGES,
  describeContentSafetyError,
  pollAvatarReview,
  readPendingAvatarReviewRecord,
  writePendingAvatarReviewOp,
} from '../../lib/content-safety.js'
import { clearSession, createOperationId, downloadAuthedFile, hasSession } from '../../lib/request.js'
import { pendingJobs } from '../../domain.js'
import Icon from '../../components/Icon.vue'
import ReminderDialog from '../../components/ReminderDialog.vue'

const name = ref(state.profile.name)
const loggedIn = ref(false)
const cloudProfile = ref(null)
const cloudError = ref('')
const avatarLocal = ref('')
const profileOpen = ref(false)
const draftName = ref('')
const draftAvatarPath = ref('')
const clearAvatarOnSave = ref(false)
const profileError = ref('')
const profileBusy = ref(false)
const avatarReviewing = ref(false)
const avatarReviewHint = ref('')
const loggingOut = ref(false)
const cancelling = ref(false)
const isWeixinDevTools = ref(false)
const openProfileAfterLogin = ref(false)
const reminderOpen = ref(false)
function closeReminderDialog() {
  reminderOpen.value = false
  if (typeof document !== 'undefined') nextTick(() => document.querySelector('.me-reminder-entry')?.focus())
}
let avatarPollGeneration = 0

const displayName = computed(() => loggedIn.value ? (cloudProfile.value?.display_name || name.value || '访客') : '未登录')
const avatarLetter = computed(() => displayName.value.trim().slice(0, 1) || '访')
const hasCloudAvatar = computed(() => Boolean(cloudProfile.value?.avatar_url && avatarLocal.value))
// Windows 开发者工具对 chooseAvatar 常报 timeout / ENOENT；真机仍走微信头像组件。
const useChooseAvatar = computed(() => isMiniProgram && !isWeixinDevTools.value)
const modalAvatarSrc = computed(() => {
  if (clearAvatarOnSave.value) return ''
  // CS-04: while pending review, never show the unapproved new avatar.
  if (avatarReviewing.value) return avatarLocal.value || ''
  return draftAvatarPath.value || avatarLocal.value || ''
})
const appliedCount = computed(() => state.jobs.filter(job =>
  Boolean(job.applied_on)
  || ['已投递', '沟通中', '面试中', 'Offer'].includes(job.status)
  || job.updates?.some(update => update.status === '已投递')
).length)
const pendingCount = computed(() => pendingJobs(state.jobs).length)

async function loadAvatarPreview(profile) {
  avatarLocal.value = ''
  if (!profile?.avatar_url) return
  try {
    // Same path `/me/avatar` is reused after review; bust cache so <image> refreshes.
    avatarLocal.value = await downloadAuthedFile(`/me/avatar?t=${Date.now()}`)
  } catch {
    avatarLocal.value = ''
  }
}

function detectWeixinDevTools() {
  try {
    const info = typeof uni.getSystemInfoSync === 'function' ? uni.getSystemInfoSync() : null
    isWeixinDevTools.value = String(info?.platform || '').toLowerCase() === 'devtools'
  } catch {
    isWeixinDevTools.value = false
  }
}

onShow(async () => {
  detectWeixinDevTools()
  // 选相册/微信头像会触发 onHide→onShow；编辑弹窗打开时不能清空草稿或关掉弹窗。
  const editingProfile = profileOpen.value
  if (!editingProfile) {
    cloudProfile.value = null
    cloudError.value = ''
    avatarLocal.value = ''
  }
  loggedIn.value = hasSession()
  name.value = state.profile.name
  if (!loggedIn.value) {
    openProfileAfterLogin.value = false
    writePendingAvatarReviewOp('')
    avatarReviewing.value = false
    avatarReviewHint.value = ''
    return
  }
  try {
    const profile = await coreApi.me()
    cloudProfile.value = profile
    // 已选待上传头像时，保留本地预览，不要被旧云端头像覆盖。
    if (!editingProfile || !draftAvatarPath.value) await loadAvatarPreview(profile)
  } catch (problem) {
    if (!editingProfile) cloudError.value = problem.message
    return
  }
  const pendingOp = readPendingAvatarReviewRecord()
  if (pendingOp.operationId) resumeAvatarReviewPoll(pendingOp.operationId, pendingOp.startedAt)
  if (openProfileAfterLogin.value) {
    openProfileAfterLogin.value = false
    openProfileModal()
  }
})

function describeProfileError(problem) {
  const safety = describeContentSafetyError(problem)
  if (safety) return safety
  const code = problem?.code || ''
  const message = typeof problem?.message === 'string' ? problem.message.trim() : ''
  if (code === 'VALIDATION_FAILED') {
    if (/jpeg|png|webp|Avatar must be/i.test(message)) return '头像仅支持 JPG / PNG / WebP，且不超过 2MB'
    if (/display_name|称呼|1/i.test(message)) return '昵称需为 1～80 个字符'
    return message || '资料内容无效，请检查后重试'
  }
  if (code === 'OPERATION_ID_CONFLICT') return '操作冲突，请稍后再试'
  if (code === 'OPERATION_PROCESSING') return message || '提交仍在确认中，请稍后再试'
  if (code === 'UNAUTHENTICATED' || problem?.status === 401) return '登录已失效，请重新登录'
  return message || '操作失败，请稍后重试'
}

async function settleAvatarReviewResult(result) {
  if (!result || result.state === 'stopped') return
  writePendingAvatarReviewOp('')
  avatarReviewing.value = false
  if (result.state === 'applied') {
    avatarReviewHint.value = ''
    try {
      cloudProfile.value = result.profile || await coreApi.me()
      if (!cloudProfile.value?.avatar_url) {
        cloudProfile.value = await coreApi.me()
      }
      avatarLocal.value = ''
      await loadAvatarPreview(cloudProfile.value)
    } catch (problem) {
      cloudError.value = describeProfileError(problem)
    }
    showMessage('头像已更新')
    return
  }
  // not_applied / failed / timeout: keep previous avatar visible and editable inputs intact.
  const message = result.message || CONTENT_SAFETY_MESSAGES.UNAVAILABLE
  avatarReviewHint.value = ''
  profileError.value = message
  cloudError.value = message
  showMessage(message)
}

async function resumeAvatarReviewPoll(operationId, startedAt = 0) {
  if (!operationId || !loggedIn.value) return
  const generation = ++avatarPollGeneration
  avatarReviewing.value = true
  avatarReviewHint.value = CONTENT_SAFETY_MESSAGES.AVATAR_REVIEWING
  writePendingAvatarReviewOp(operationId, startedAt > 0 ? { startedAt } : {})
  const pending = readPendingAvatarReviewRecord()
  try {
    const result = await pollAvatarReview({
      operationId,
      startedAt: pending.startedAt || startedAt,
      fetchOperation: (id) => coreApi.operation(id),
      // Keep polling even if the page briefly hides; only stop on newer poll or logout.
      shouldContinue: () => generation === avatarPollGeneration && loggedIn.value,
    })
    if (generation !== avatarPollGeneration) return
    await settleAvatarReviewResult(result)
  } catch (problem) {
    if (generation !== avatarPollGeneration) return
    writePendingAvatarReviewOp('')
    avatarReviewing.value = false
    avatarReviewHint.value = ''
    const message = describeProfileError(problem)
    profileError.value = message
    cloudError.value = message
  }
}

function openProfileModal() {
  profileError.value = ''
  draftAvatarPath.value = ''
  clearAvatarOnSave.value = false
  if (loggedIn.value) {
    draftName.value = cloudProfile.value?.display_name || ''
  } else {
    draftName.value = name.value || ''
  }
  profileOpen.value = true
}

function onProfileTap() {
  if (hasSession()) {
    openProfileModal()
    return
  }
  uni.showModal({
    title: '尚未登录',
    content: '请先登录，再编辑头像和资料。',
    confirmText: '前往登录',
    cancelText: '暂不登录',
    success(result) {
      if (!result.confirm) return
      openProfileAfterLogin.value = true
      uni.navigateTo({
        url: '/pages/login/index',
        fail() { openProfileAfterLogin.value = false },
      })
    },
  })
}

function closeProfileModal() {
  if (profileBusy.value) return
  profileOpen.value = false
  profileError.value = ''
  draftAvatarPath.value = ''
  clearAvatarOnSave.value = false
}

function onNicknameInput(event) {
  draftName.value = typeof event?.detail?.value === 'string' ? event.detail.value : ''
}

function onNicknameBlur(event) {
  if (typeof event?.detail?.value === 'string') draftName.value = event.detail.value
}

function onNicknameChange(event) {
  // WeChat nickname keyboard fills via change/blur; keep draft in sync.
  if (typeof event?.detail?.value === 'string') draftName.value = event.detail.value
}

function onNicknameReview(event) {
  if (event?.detail?.pass === false) {
    profileError.value = CONTENT_SAFETY_MESSAGES.REVIEW_REQUIRED
  }
}

function applyAvatarFile(filePath) {
  if (typeof filePath !== 'string' || !filePath.trim()) return
  draftAvatarPath.value = filePath.trim()
  clearAvatarOnSave.value = false
  profileError.value = ''
  showMessage('已选择头像，请点保存资料')
}

function onChooseAvatar(event) {
  applyAvatarFile(event?.detail?.avatarUrl)
}

function onAvatarPickTap() {
  // chooseAvatar 由微信原生处理；开发者工具或非小程序环境改走相册。
  if (useChooseAvatar.value || profileBusy.value) return
  pickAvatarFromAlbum()
}

function pickAvatarFromAlbum() {
  if (profileBusy.value) return
  uni.chooseImage({
    count: 1,
    sizeType: ['compressed'],
    sourceType: ['album', 'camera'],
    success(result) {
      applyAvatarFile(result.tempFilePaths?.[0])
    },
    fail(error) {
      const message = typeof error?.errMsg === 'string' ? error.errMsg : ''
      if (/cancel|取消/i.test(message)) return
      profileError.value = '未能选择图片，请重试或换一张较小的照片'
    },
  })
}

function markClearAvatar() {
  draftAvatarPath.value = ''
  clearAvatarOnSave.value = true
  profileError.value = ''
}

async function submitProfile() {
  if (profileBusy.value) return
  const nextName = draftName.value.trim()
  if (!nextName) {
    profileError.value = '请填写昵称'
    return
  }

  if (!loggedIn.value || !cloudProfile.value) {
    name.value = nextName
    state.profile.name = nextName
    profileOpen.value = false
    showMessage('本机称呼已保存（非云端）')
    return
  }

  profileBusy.value = true
  profileError.value = ''
  cloudError.value = ''
  let avatarPending = false
  try {
    let profile = cloudProfile.value
    if (draftAvatarPath.value) {
      showMessage('正在上传头像…')
      const uploaded = await coreApi.uploadAvatar(draftAvatarPath.value, createOperationId())
      if (uploaded?.httpStatus === 202) {
        // Keep showing the previous avatar until review applies.
        draftAvatarPath.value = ''
        avatarPending = true
        resumeAvatarReviewPoll(uploaded.operationId)
      } else {
        profile = uploaded?.data || profile
        cloudProfile.value = profile
        await loadAvatarPreview(profile)
      }
    } else if (clearAvatarOnSave.value && profile.avatar_url) {
      profile = await coreApi.clearAvatar()
      cloudProfile.value = profile
      avatarLocal.value = ''
      writePendingAvatarReviewOp('')
      avatarReviewing.value = false
      avatarReviewHint.value = ''
    }

    if (nextName !== (profile.display_name || '')) {
      profile = await coreApi.updateMe(nextName, createOperationId())
      cloudProfile.value = profile
    }

    clearAvatarOnSave.value = false
    if (avatarPending || avatarReviewing.value) {
      profileOpen.value = false
      showMessage(CONTENT_SAFETY_MESSAGES.AVATAR_REVIEWING)
    } else {
      draftAvatarPath.value = ''
      profileOpen.value = false
      showMessage('资料已保存')
    }
  } catch (problem) {
    // Nickname / avatar rejection keeps the draft so the user can edit and retry.
    profileError.value = describeProfileError(problem)
  } finally {
    profileBusy.value = false
  }
}

function cancelAccount() {
  if (cancelling.value || !loggedIn.value) return
  cancelling.value = true
  uni.showModal({
    title: '注销账号？',
    content: '注销后当前会话立即失效，同微信号再次登录将视为新账号。业务数据不会在本机立即物理删除。',
    confirmText: '注销',
    confirmColor: '#b94b46',
    success: async (result) => {
      if (!result.confirm) return
      try {
        await coreApi.cancelAccount()
        clearSession()
        writePendingAvatarReviewOp('')
        avatarPollGeneration += 1
        avatarReviewing.value = false
        avatarReviewHint.value = ''
        loggedIn.value = false
        cloudProfile.value = null
        avatarLocal.value = ''
        cloudError.value = ''
        closeProfileModal()
        showMessage('账号已注销')
      } catch (problem) {
        cloudError.value = describeProfileError(problem)
      }
    },
    complete() { cancelling.value = false },
  })
}

function go(path) {
  uni.navigateTo({ url: `/pages/${path}/index` })
}

function openFeedback() {
  if (!isMiniProgram && !isApp) showMessage('请在微信小程序或 App 中提交意见反馈')
}

function logout() {
  if (loggingOut.value || !loggedIn.value) return
  loggingOut.value = true
  uni.showModal({
    title: '退出登录？',
    content: '退出后会清除本机未提交的草稿。',
    confirmText: '退出',
    success(result) {
      if (!result.confirm) return
      try {
        clearSession()
        writePendingAvatarReviewOp('')
        avatarPollGeneration += 1
        avatarReviewing.value = false
        avatarReviewHint.value = ''
        loggedIn.value = false
        cloudProfile.value = null
        cloudError.value = ''
        avatarLocal.value = ''
        closeProfileModal()
        showMessage('已退出登录')
      } catch (problem) {
        cloudError.value = problem?.message || '退出登录失败，请重试'
      }
    },
    complete() { loggingOut.value = false },
  })
}
</script>

<template>
  <view class="page me-page">
    <view class="me-profile-card">
      <view class="me-grass" aria-hidden="true">
        <view class="me-grass-stem"></view>
        <view class="me-grass-leaf me-grass-left"></view>
        <view class="me-grass-leaf me-grass-right"></view>
        <view class="me-grass-leaf me-grass-top"></view>
      </view>
      <button class="me-avatar" aria-label="编辑头像和资料" @tap="onProfileTap">
        <image v-if="hasCloudAvatar" class="me-avatar-image" :src="avatarLocal" mode="aspectFill" />
        <text v-else>{{ avatarLetter }}</text>
      </button>
      <button class="me-profile-main" aria-label="编辑昵称和资料" @tap="onProfileTap">
        <text class="me-profile-name">{{ displayName }}</text>
        <text v-if="avatarReviewing" class="me-profile-status me-review-status">{{ avatarReviewHint || CONTENT_SAFETY_MESSAGES.AVATAR_REVIEWING }}</text>
        <text v-else-if="loggedIn" class="me-profile-status">已登录</text>
        <text v-else class="me-profile-status">未登录</text>
      </button>
      <button class="me-edit-button" @tap="onProfileTap"><Icon name="Pencil" :size="15" /> 编辑资料</button>
    </view>

    <view v-if="cloudError" class="form-error">{{ cloudError }}</view>
    <view v-if="storageStatus.warning" class="storage-warning">{{ storageStatus.warning }}</view>

    <view class="me-stats" aria-label="本地存储的投递卡统计">
      <view class="me-stat"><text class="me-stat-value">{{ storageStatus.readable ? state.jobs.length : '—' }}</text><text class="me-stat-label">本地存储</text></view>
      <view class="me-stat"><text class="me-stat-value">{{ storageStatus.readable ? appliedCount : '—' }}</text><text class="me-stat-label">已投递简历</text></view>
      <view class="me-stat"><text class="me-stat-value">{{ storageStatus.readable ? pendingCount : '—' }}</text><text class="me-stat-label">待跟进</text></view>
    </view>

    <view class="me-settings">
      <button class="me-setting-row" @tap="go('help')"><view class="me-setting-icon"><Icon name="BookOpen" :size="19" /></view><text class="me-setting-title">使用说明</text></button>
      <button class="me-setting-row me-reminder-entry" tabindex="0" @tap="reminderOpen = true"><view class="me-setting-icon"><Icon name="Bell" :size="19" /></view><text class="me-setting-title">订阅消息推送</text></button>
      <button class="me-setting-row" @tap="go('data')"><view class="me-setting-icon"><Icon name="Data" :size="19" /></view><text class="me-setting-title">数据管理</text></button>
      <button class="me-setting-row" @tap="go('recovery')"><view class="me-setting-icon"><Icon name="Bell" :size="19" /></view><text class="me-setting-title">站内信</text></button>
      <button class="me-setting-row" :open-type="isMiniProgram || isApp ? 'feedback' : ''" @tap="openFeedback"><view class="me-setting-icon"><Icon name="Pencil" :size="19" /></view><text class="me-setting-title">意见反馈</text></button>
    </view>

    <text v-if="!loggedIn && state.jobs.length" class="me-local-note">本地存储的投递卡只保存在当前设备。</text>
    <button v-if="loggedIn" class="me-logout-button" :disabled="loggingOut" @tap="logout">退出登录</button>
    <button v-if="loggedIn" class="me-cancel-button" :disabled="cancelling" @tap="cancelAccount">注销账号</button>

    <ReminderDialog v-if="reminderOpen" :logged-in="loggedIn" @close="closeReminderDialog" />

    <view v-if="profileOpen" class="profile-modal-backdrop" @tap="closeProfileModal">
      <view class="profile-modal" role="dialog" aria-modal="true" aria-label="编辑资料" @tap.stop>
        <view class="profile-modal-head">
          <text>编辑资料</text>
          <button aria-label="关闭" :disabled="profileBusy" @tap="closeProfileModal"><Icon name="X" :size="18" /></button>
        </view>

        <view class="profile-modal-body">
          <view class="profile-avatar-block">
            <button
              class="profile-avatar-pick"
              :open-type="useChooseAvatar ? 'chooseAvatar' : ''"
              :disabled="profileBusy"
              @chooseavatar="onChooseAvatar"
              @tap="onAvatarPickTap"
            >
              <image v-if="modalAvatarSrc" class="profile-avatar-image" :src="modalAvatarSrc" mode="aspectFill" />
              <view v-else class="profile-avatar-placeholder">
                <text class="profile-avatar-letter">{{ (draftName || displayName).trim().slice(0, 1) || '访' }}</text>
              </view>
              <view class="profile-avatar-badge">换头像</view>
            </button>
            <text v-if="avatarReviewing" class="profile-review-hint">{{ avatarReviewHint || CONTENT_SAFETY_MESSAGES.AVATAR_REVIEWING }}</text>
            <button
              v-if="loggedIn && !avatarReviewing && (modalAvatarSrc || cloudProfile?.avatar_url)"
              class="profile-text-link"
              :disabled="profileBusy"
              @tap="markClearAvatar"
            >清除头像</button>
          </view>

          <view class="profile-field">
            <view class="profile-name-row">
              <text class="profile-label">昵称</text>
              <!-- #ifdef MP-WEIXIN -->
              <input
                class="profile-input"
                type="nickname"
                maxlength="80"
                :value="draftName"
                :disabled="profileBusy"
                placeholder="点选后可选用微信昵称"
                @input="onNicknameInput"
                @change="onNicknameChange"
                @blur="onNicknameBlur"
                @nicknamereview="onNicknameReview"
              />
              <!-- #endif -->
              <!-- #ifndef MP-WEIXIN -->
              <input
                class="profile-input"
                type="text"
                maxlength="80"
                :value="draftName"
                :disabled="profileBusy"
                placeholder="怎么称呼你"
                @input="onNicknameInput"
                @blur="onNicknameBlur"
              />
              <!-- #endif -->
            </view>
          </view>

          <text v-if="profileError" class="form-error profile-error">{{ profileError }}</text>
        </view>

        <view class="profile-modal-foot">
          <button class="profile-cancel" :disabled="profileBusy" @tap="closeProfileModal">取消</button>
          <button class="profile-save" :disabled="profileBusy" @tap="submitProfile">{{ profileBusy ? '保存中…' : '保存资料' }}</button>
        </view>
      </view>
    </view>
  </view>
</template>

<style scoped>
.me-page { background: #f8f7f3; }
.me-profile-card { position: relative; display: flex; align-items: center; gap: 22rpx; min-height: 180rpx; padding: 26rpx 30rpx; overflow: hidden; border: 2rpx solid #e3e9d9; border-radius: 32rpx; background: #eaf0e1; box-sizing: border-box; }
.me-grass { position: absolute; right: 34rpx; bottom: -8rpx; width: 120rpx; height: 122rpx; opacity: .32; pointer-events: none; }
.me-grass-stem { position: absolute; left: 58rpx; bottom: 0; width: 10rpx; height: 112rpx; border-radius: 10rpx; background: #c0d0b6; transform: rotate(-8deg); }
.me-grass-leaf { position: absolute; width: 52rpx; height: 26rpx; border-radius: 52rpx 2rpx 52rpx 2rpx; background: #c0d0b6; }
.me-grass-left { left: 14rpx; bottom: 48rpx; transform: rotate(32deg); }
.me-grass-right { left: 62rpx; bottom: 72rpx; transform: rotate(-38deg); }
.me-grass-top { left: 51rpx; bottom: 99rpx; width: 32rpx; height: 20rpx; transform: rotate(-58deg); }
.me-avatar { position: relative; z-index: 1; display: flex; align-items: center; justify-content: center; width: 104rpx; height: 104rpx; flex: 0 0 104rpx; margin: 0; padding: 0; border: 4rpx solid #fff; border-radius: 50%; background: #f8f3e6; color: #ab946f; font-size: 40rpx; box-sizing: border-box; overflow: hidden; }
.me-avatar::after { border: 0; }
.me-avatar-image { width: 100%; height: 100%; }
.me-profile-main { position: relative; z-index: 1; flex: 1; min-width: 0; margin: 0; padding: 0; border: 0; background: transparent; text-align: left; }
.me-profile-main::after { border: 0; }
.me-profile-name { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #27392e; font-size: 36rpx; font-weight: 700; }
.me-profile-status { display: block; margin-top: 10rpx; color: #71816e; font-size: 22rpx; }
.me-review-status { color: #8a7a4f; }
.me-edit-button { position: relative; z-index: 1; display: inline-flex; align-items: center; gap: 6rpx; flex: 0 0 auto; min-height: 58rpx; padding: 0 14rpx; border: 2rpx solid #dce5d6; border-radius: 16rpx; background: #f7faf4; color: #50694f; font-size: 22rpx; }
.me-stats { display: flex; margin: 30rpx 0 38rpx; }
.me-stat { display: flex; flex: 1; flex-direction: column; align-items: center; min-width: 0; padding: 4rpx 0; border-right: 2rpx solid #e4e9de; }
.me-stat:last-child { border-right: 0; }
.me-stat-value { color: #618261; font-size: 40rpx; line-height: 1.2; }
.me-stat-label { margin-top: 8rpx; color: #879184; font-size: 21rpx; text-align: center; }
.me-settings { overflow: hidden; padding: 0 28rpx; border: 2rpx solid #e9ede5; border-radius: 28rpx; background: #fff; }
.me-setting-row { display: flex; align-items: center; width: 100%; min-height: 116rpx; gap: 16rpx; border-bottom: 2rpx solid #edf0e9; text-align: left; box-sizing: border-box; }
.me-setting-row:last-child { border-bottom: 0; }
.me-setting-icon { display: flex; align-items: center; justify-content: center; width: 54rpx; height: 54rpx; flex: 0 0 54rpx; border-radius: 15rpx; background: #edf2e8; }
.me-setting-title { flex: 1; min-width: 0; color: #293b30; font-size: 26rpx; font-weight: 600; }
.me-local-note { display: block; margin: 22rpx 10rpx 0; color: #909c8e; font-size: 20rpx; line-height: 1.5; text-align: center; }
.me-logout-button { display: flex; align-items: center; justify-content: center; width: 100%; min-height: 88rpx; margin: 32rpx 0 0; border: 2rpx solid #c75b56; border-radius: 18rpx; background: transparent; color: #b94b46; font-size: 27rpx; font-weight: 600; box-sizing: border-box; }
.me-logout-button::after { border: 0; }
.me-logout-button[disabled] { opacity: .55; }
.me-cancel-button { display: flex; align-items: center; justify-content: center; width: 100%; min-height: 80rpx; margin: 16rpx 0 0; border: 0; border-radius: 18rpx; background: transparent; color: #8a7368; font-size: 24rpx; box-sizing: border-box; }
.me-cancel-button::after { border: 0; }
.me-cancel-button[disabled] { opacity: .55; }

.profile-modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 100;
  display: flex;
  align-items: flex-end;
  justify-content: center;
  padding: 24rpx;
  background: #29332966;
  box-sizing: border-box;
}
.profile-modal {
  display: flex;
  flex-direction: column;
  width: 100%;
  max-width: 690rpx;
  max-height: 86vh;
  border-radius: 28rpx 28rpx 24rpx 24rpx;
  background: #fffefa;
  overflow: hidden;
}
.profile-modal-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex: 0 0 auto;
  padding: 28rpx 34rpx;
  border-bottom: 2rpx solid #eef0e8;
  color: #303a32;
  font-size: 28rpx;
  font-weight: 700;
}
.profile-modal-head button {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 48rpx;
  height: 48rpx;
  margin: 0;
  padding: 0;
  border: 0;
  background: transparent;
  color: #829083;
}
.profile-modal-body {
  flex: 1 1 auto;
  min-height: 0;
  padding: 36rpx 34rpx 20rpx;
  overflow-y: auto;
  box-sizing: border-box;
}
.profile-avatar-block {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 14rpx;
  margin-bottom: 36rpx;
}
.profile-avatar-pick {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 168rpx;
  height: 168rpx;
  margin: 0;
  padding: 0;
  border: 4rpx solid #e5ecd9;
  border-radius: 50%;
  background: #f4f7ef;
  overflow: hidden;
}
.profile-avatar-pick::after { border: 0; }
.profile-avatar-image { width: 100%; height: 100%; }
.profile-avatar-placeholder {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  background: #f8f3e6;
}
.profile-avatar-letter { color: #ab946f; font-size: 56rpx; font-weight: 650; }
.profile-avatar-badge {
  position: absolute;
  right: 0;
  bottom: 0;
  left: 0;
  padding: 10rpx 0 14rpx;
  background: #314437cc;
  color: #fff;
  font-size: 20rpx;
  line-height: 1.2;
  text-align: center;
}
.profile-review-hint {
  color: #8a7a4f;
  font-size: 22rpx;
  line-height: 1.45;
  text-align: center;
}
.profile-field { margin-bottom: 18rpx; }
.profile-name-row {
  display: flex;
  align-items: center;
  gap: 16rpx;
}
.profile-label {
  flex: 0 0 auto;
  color: #435a49;
  font-size: 24rpx;
  font-weight: 600;
  line-height: 1.2;
}
.profile-input {
  flex: 1 1 auto;
  width: 0;
  min-width: 0;
  height: 75rpx;
  padding: 0 20rpx;
  border: 2rpx solid #e2e8dd;
  border-radius: 14rpx;
  background: #fcfcfa;
  color: #344a39;
  font-size: 26rpx;
  box-sizing: border-box;
}
.profile-error { margin: 8rpx 0 4rpx; }
.profile-text-link {
  display: block;
  width: auto;
  min-height: 56rpx;
  margin: 8rpx auto 0;
  padding: 0;
  border: 0;
  background: transparent;
  color: #5f7a5f;
  font-size: 22rpx;
  text-align: center;
}
.profile-text-link::after { border: 0; }
.profile-modal-foot {
  display: flex;
  align-items: center;
  gap: 16rpx;
  flex: 0 0 auto;
  padding: 18rpx 34rpx 28rpx;
  border-top: 2rpx solid #eef0e8;
}
.profile-cancel,
.profile-save {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 84rpx;
  margin: 0;
  border-radius: 18rpx;
  font-size: 27rpx;
  font-weight: 600;
}
.profile-cancel {
  border: 2rpx solid #dce5d6;
  background: #f7faf4;
  color: #50694f;
}
.profile-save {
  border: 0;
  background: #587d65;
  color: #fff;
}
.profile-cancel::after,
.profile-save::after { border: 0; }
.profile-cancel[disabled],
.profile-save[disabled] { opacity: .55; }
</style>
