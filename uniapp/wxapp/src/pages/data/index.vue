<script setup>
import { ref } from 'vue'
import { onShow, onHide } from '@dcloudio/uni-app'
import { m3, createOperationId, hasSession } from '../../lib/request.js'
import { formatDisplayDateTime } from '../../lib/datetime-display.js'
import { lifeApi, describeLifeError } from '../../lib/life-api.js'
import { buildLifeImportBody, collectConflictDecisions, pollOperation } from '../../lib/life-sync.js'
import { readLifeTools, readWeeklyLearning, readCareerStories, readSkillGoals } from '../../store.js'
import Icon from '../../components/Icon.vue'

const busy = ref(false)
const error = ref('')
const ticket = ref(null)
const deletedCount = ref(0)
const exportOperationId = ref('')
const loggedIn = ref(false)
const lifeTicket = ref(null)
const lifeExportOperationId = ref('')
const importOpen = ref(false)
const importPreview = ref(null)
const importBusy = ref(false)
const importStats = ref(null)
const importError = ref('')
const importBatchId = ref('')
const importSnapshot = ref('')
const importCommitOperationId = ref('')
const importDecisions = ref([])

function message(problem) {
  error.value = problem?.message || '请求失败，请稍后重试'
}

function formatDeadline(value) {
  const label = formatDisplayDateTime(value, { withTime: true })
  return label || '即将到期'
}

async function loadDeletedCount() {
  if (!hasSession()) {
    deletedCount.value = 0
    return
  }
  try {
    const list = await m3.deletedCards()
    deletedCount.value = Array.isArray(list) ? list.length : 0
  } catch {
    deletedCount.value = 0
  }
}

function openTrash() {
  uni.navigateTo({ url: '/pages/trash/index' })
}

async function prepareExport() {
  if (busy.value) return
  if (!hasSession()) {
    error.value = '请先登录'
    return
  }
  busy.value = true
  error.value = ''
  try {
    exportOperationId.value ||= createOperationId()
    ticket.value = await m3.requestExport(exportOperationId.value)
    exportOperationId.value = ''
  } catch (problem) {
    message(problem)
  } finally {
    busy.value = false
  }
}

async function saveBytes(bytes, filename) {
  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }))
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = filename
    document.body.appendChild(anchor)
    anchor.click()
    anchor.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 60000)
    return
  }
  const fs = uni.getFileSystemManager()
  const path = `${uni.env.USER_DATA_PATH}/${filename}`
  fs.writeFileSync(path, bytes)
  uni.openDocument({ filePath: path, showMenu: true, fail: message })
}

async function download() {
  if (!ticket.value || busy.value) return
  busy.value = true
  error.value = ''
  try {
    const bytes = await m3.downloadExport(ticket.value)
    await saveBytes(bytes, `投递记录备份-${Date.now()}.xlsx`)
  } catch (problem) {
    message(problem)
  } finally {
    busy.value = false
  }
}

async function prepareLifeExport() {
  if (busy.value) return
  if (!hasSession()) {
    error.value = '请先登录'
    return
  }
  busy.value = true
  error.value = ''
  try {
    lifeExportOperationId.value ||= createOperationId()
    const result = await lifeApi.requestLifeExport(lifeExportOperationId.value)
    if (result?.httpStatus === 202 || result?.status === 'processing') {
      const op = await pollOperation(result.id || result.operation_id || lifeExportOperationId.value)
      lifeTicket.value = op?.result || result
    } else {
      lifeTicket.value = result
    }
    lifeExportOperationId.value = ''
  } catch (problem) {
    error.value = describeLifeError(problem)
  } finally {
    busy.value = false
  }
}

async function downloadLife() {
  if (!lifeTicket.value || busy.value) return
  busy.value = true
  error.value = ''
  try {
    const bytes = await lifeApi.downloadExport(lifeTicket.value)
    await saveBytes(bytes, `生活记录备份-${Date.now()}.xlsx`)
  } catch (problem) {
    error.value = describeLifeError(problem)
  } finally {
    busy.value = false
  }
}

function openImport() {
  importOpen.value = true
  importPreview.value = null
  importStats.value = null
  importError.value = ''
  importBatchId.value = ''
  importSnapshot.value = ''
  importCommitOperationId.value = ''
  importDecisions.value = []
}
function closeImport() {
  importOpen.value = false
  importPreview.value = null
  importError.value = ''
  importDecisions.value = []
}
function buildImportPayload(batchId = importBatchId.value || createOperationId()) {
  const life = readLifeTools()
  const weekly = readWeeklyLearning()
  const stories = readCareerStories()
  const skills = readSkillGoals()
  return buildLifeImportBody({
    plans: life.plans || [],
    habits: life.habits || [],
    weeklyLearning: weekly.value,
    stories: stories.records || [],
    skills: skills.records || [],
  }, batchId)
}
function askConflict(options) {
  return new Promise(resolve => {
    uni.showModal({
      title: options.title,
      content: options.content,
      confirmText: options.confirmText || '覆盖',
      cancelText: options.cancelText || '跳过',
      success: result => resolve(Boolean(result.confirm)),
      fail: () => resolve(false),
    })
  })
}

async function previewImport() {
  if (importBusy.value) return
  importBusy.value = true
  importError.value = ''
  importDecisions.value = []
  try {
    importBatchId.value = createOperationId()
    importCommitOperationId.value = ''
    const body = buildImportPayload(importBatchId.value)
    importSnapshot.value = JSON.stringify(body)
    importPreview.value = await lifeApi.previewLifeImport(body)
    // 预览后立刻询问：id 不同但标题相同时是否覆盖
    if ((importPreview.value?.conflict || 0) > 0) {
      importDecisions.value = await collectConflictDecisions(importPreview.value.details, askConflict)
    }
  } catch (problem) {
    importError.value = describeLifeError(problem)
  } finally {
    importBusy.value = false
  }
}

async function commitImport() {
  if (importBusy.value || !importPreview.value) return
  importBusy.value = true
  importError.value = ''
  try {
    const body = buildImportPayload(importBatchId.value)
    if (JSON.stringify(body) !== importSnapshot.value) {
      importPreview.value = null
      importDecisions.value = []
      importError.value = '本机记录已变化，请重新预览后再导入'
      return
    }
    const conflictCount = importPreview.value.details?.filter(detail => detail.status === 'conflict').length || 0
    if (conflictCount > 0 && importDecisions.value.length !== conflictCount) {
      importDecisions.value = await collectConflictDecisions(importPreview.value.details, askConflict)
    }
    if (conflictCount > 0 && importDecisions.value.length !== conflictCount) {
      importError.value = '仍有标题冲突未确认是否覆盖，请重新预览'
      return
    }
    const decisions = importDecisions.value
    const commitBody = decisions.length ? { ...body, decisions } : body
    importCommitOperationId.value ||= createOperationId()
    const result = await lifeApi.commitLifeImport(commitBody, importCommitOperationId.value)
    if (result?.httpStatus === 202 || result?.status === 'processing') {
      const op = await pollOperation(result.id || result.operation_id)
      if (op?.status !== 'completed') {
        importError.value = op?.status === 'failed' ? '导入失败，请检查后重新预览' : '导入还在处理，请稍后再试'
        return
      }
      importStats.value = op.result || importPreview.value
    } else {
      importStats.value = result || importPreview.value
    }
    importOpen.value = false
    importCommitOperationId.value = ''
    importDecisions.value = []
    uni.showToast({ title: '导入已完成', icon: 'success' })
  } catch (problem) {
    importError.value = describeLifeError(problem)
  } finally {
    importBusy.value = false
  }
}

function formatPreview(stats) {
  if (!stats) return ''
  const accepted = stats.accepted || 0
  const synced = stats.synced || 0
  const conflict = stats.conflict || 0
  const duplicate = stats.duplicate || 0
  const rejected = stats.rejected || 0
  const skipped = stats.skipped || 0
  return `可新增 ${accepted} 条；可同步更新 ${synced} 条；标题冲突待确认 ${conflict} 条；已有相同记录 ${duplicate} 条；无法导入 ${rejected} 条；跳过 ${skipped} 条`
}

onShow(() => {
  loggedIn.value = hasSession()
  ticket.value = null
  lifeTicket.value = null
  deletedCount.value = 0
  error.value = ''
  importStats.value = null
  if (!loggedIn.value) {
    error.value = '请先登录'
    return
  }
  loadDeletedCount()
})

onHide(() => {
  ticket.value = null
  lifeTicket.value = null
  deletedCount.value = 0
})
</script>

<template>
  <view class="page data-page">
    <view class="data-hero">
      <text class="data-hero-desc">备份留存，需要时再找回来。</text>
      <button
        v-if="loggedIn && error !== '请先登录'"
        class="trash-entry"
        aria-label="打开回收站"
        @tap="openTrash"
      >
        <Icon name="RecycleBin" :size="20" />
        <text v-if="deletedCount" class="trash-badge">{{ deletedCount > 99 ? '99+' : deletedCount }}</text>
      </button>
    </view>

    <view v-if="!loggedIn || error === '请先登录'" class="login-panel">
      <text class="login-title">登录后使用</text>
      <text class="login-desc">登录后可备份记录，并在回收站里找回删错的投递卡。</text>
      <button class="primary-button" @tap="uni.navigateTo({url:'/pages/login/index'})">去登录</button>
    </view>

    <template v-else>
      <view class="card">
        <text class="card-kicker">投递</text>
        <text class="card-title">备份投递记录</text>
        <text class="card-desc">下载当前账号的投递卡，方便自己留存。</text>
        <view class="card-actions">
          <button class="primary-button" :disabled="busy" @tap="prepareExport">{{ busy && !ticket ? '准备中…' : '生成备份' }}</button>
          <button v-if="ticket" class="text-button" :disabled="busy" @tap="download">下载到手机</button>
          <button v-if="exportOperationId" class="text-button" :disabled="busy" @tap="prepareExport">继续上次</button>
        </view>
        <text v-if="ticket" class="hint">请在 {{ formatDeadline(ticket.expires_at) }} 前下载</text>
      </view>

      <view class="card">
        <text class="card-kicker">生活</text>
        <text class="card-title">备份生活记录</text>
        <text class="card-desc">云端计划、习惯、心情、学习与经历；本机内容与面试复盘不包含。</text>
        <view class="card-actions">
          <button class="primary-button" :disabled="busy" @tap="prepareLifeExport">{{ busy && !lifeTicket ? '准备中…' : '生成备份' }}</button>
          <button v-if="lifeTicket" class="text-button" :disabled="busy" @tap="downloadLife">下载到手机</button>
          <button v-if="lifeExportOperationId" class="text-button" :disabled="busy" @tap="prepareLifeExport">继续上次</button>
        </view>
        <text v-if="lifeTicket" class="hint">请在 {{ formatDeadline(lifeTicket.expires_at) }} 前下载</text>
      </view>

      <view class="card">
        <text class="card-kicker">同步</text>
        <text class="card-title">本机记录同步到云端</text>
        <text class="card-desc">先预览生活计划、习惯、学习与经历，再决定是否写入账号。</text>
        <view class="card-actions">
          <button class="primary-button soft" @tap="openImport">预览并导入</button>
        </view>
        <text v-if="importStats" class="hint">{{ formatPreview(importStats) }}</text>
      </view>

      <button class="recycle-card" @tap="openTrash">
        <view class="recycle-icon"><Icon name="RecycleBin" :size="22" /></view>
        <view class="recycle-copy">
          <text class="recycle-title">回收站</text>
          <text class="recycle-desc">{{ deletedCount ? `${deletedCount} 条可恢复记录` : '查看已删除的投递卡' }}</text>
        </view>
        <text class="recycle-caret">›</text>
      </button>

      <view v-if="error && error !== '请先登录'" class="form-error" role="alert">{{ error }}</view>

      <view v-if="importOpen" class="modal-backdrop" @tap="closeImport">
        <view class="import-modal" @tap.stop>
          <text class="import-title">预览本机记录</text>
          <text class="import-desc">确认无误后再写入云端。心情日记和面试复盘不会导入。</text>
          <button class="text-button block" :disabled="importBusy" @tap="previewImport">{{ importBusy && !importPreview ? '预览中…' : '生成预览' }}</button>
          <text v-if="importPreview" class="hint">{{ formatPreview(importPreview) }}</text>
          <text v-if="importError" class="form-error">{{ importError }}</text>
          <view class="import-actions">
            <button class="text-button" @tap="closeImport">取消</button>
            <button class="primary-button compact" :disabled="importBusy || !importPreview" @tap="commitImport">确认导入</button>
          </view>
        </view>
      </view>
    </template>
  </view>
</template>

<style scoped>
.data-page {
  box-sizing: border-box;
  min-height: 100vh;
  padding: 8rpx 32rpx 56rpx;
  background: linear-gradient(180deg, #f3f5ef 0%, #f7f6f2 36%, #f7f6f2 100%);
  color: #2a372f;
}
.data-hero {
  position: relative;
  display: flex;
  align-items: center;
  min-height: 72rpx;
  margin: 4rpx 0 26rpx;
  padding-right: 88rpx;
}
.data-hero-desc {
  display: block;
  color: #7d8b7c;
  font-size: 24rpx;
  line-height: 1.5;
}
.trash-entry {
  position: absolute;
  top: 0;
  right: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 72rpx;
  height: 72rpx;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: rgba(255, 254, 250, 0.92);
  box-shadow: 0 8rpx 24rpx rgba(49, 75, 55, 0.08);
}
.trash-badge {
  position: absolute;
  top: 6rpx;
  right: 4rpx;
  min-width: 28rpx;
  height: 28rpx;
  padding: 0 6rpx;
  border-radius: 999rpx;
  background: #6f8c65;
  color: #fff;
  font-size: 16rpx;
  font-weight: 650;
  line-height: 28rpx;
  text-align: center;
}

.login-panel,
.card,
.recycle-card {
  margin-bottom: 18rpx;
  border-radius: 24rpx;
  background: #fffefa;
  border: 2rpx solid #e8ece3;
}
.login-panel,
.card {
  padding: 34rpx 32rpx 30rpx;
}
.login-title,
.card-title {
  display: block;
  color: #2a372f;
  font-size: 30rpx;
  font-weight: 700;
  line-height: 1.35;
}
.login-desc,
.card-desc {
  display: block;
  margin-top: 10rpx;
  color: #7d8b7c;
  font-size: 22rpx;
  line-height: 1.55;
}
.login-panel .primary-button { margin-top: 28rpx; }
.card-kicker {
  display: block;
  margin-bottom: 10rpx;
  color: #8a9a86;
  font-size: 20rpx;
  letter-spacing: 3rpx;
}
.card-actions {
  display: flex;
  flex-direction: column;
  gap: 8rpx;
  margin-top: 26rpx;
}

.recycle-card {
  display: flex;
  align-items: center;
  gap: 18rpx;
  width: 100%;
  margin: 8rpx 0 0;
  padding: 28rpx 26rpx;
  text-align: left;
}
.recycle-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
  width: 68rpx;
  height: 68rpx;
  border-radius: 20rpx;
  background: #eef3ea;
}
.recycle-copy { flex: 1; min-width: 0; }
.recycle-title {
  display: block;
  color: #2a372f;
  font-size: 28rpx;
  font-weight: 650;
}
.recycle-desc {
  display: block;
  margin-top: 6rpx;
  color: #849182;
  font-size: 21rpx;
}
.recycle-caret {
  flex: 0 0 auto;
  color: #9aa894;
  font-size: 36rpx;
  line-height: 1;
}

.primary-button,
.text-button {
  display: flex;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
  margin: 0;
  border-radius: 16rpx;
  font-size: 24rpx;
  font-weight: 600;
  line-height: 1.25;
}
.primary-button {
  width: 100%;
  min-height: 78rpx;
  border: 0;
  background: #577d61;
  color: #fff;
}
.primary-button.soft {
  background: #edf3e8;
  color: #4f6f54;
}
.primary-button.compact {
  width: auto;
  min-width: 180rpx;
  min-height: 68rpx;
  padding: 0 24rpx;
}
.text-button {
  width: 100%;
  min-height: 64rpx;
  border: 0;
  background: transparent;
  color: #577d61;
}
.text-button.block { justify-content: flex-start; padding: 0; }
.hint {
  display: block;
  margin-top: 14rpx;
  color: #9aa894;
  font-size: 21rpx;
  line-height: 1.5;
}
.form-error {
  margin: 8rpx 0 16rpx;
  color: #a85248;
  font-size: 22rpx;
}
.modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 80;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 30rpx;
  background: rgba(39, 48, 32, 0.42);
}
.import-modal {
  width: 100%;
  max-width: 680rpx;
  padding: 34rpx;
  border-radius: 24rpx;
  background: #fffefa;
}
.import-title {
  display: block;
  color: #2a372f;
  font-size: 30rpx;
  font-weight: 700;
}
.import-desc {
  display: block;
  margin: 12rpx 0 22rpx;
  color: #758671;
  font-size: 22rpx;
  line-height: 1.5;
}
.import-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 12rpx;
  margin-top: 22rpx;
}
.primary-button::after,
.text-button::after,
.trash-entry::after,
.recycle-card::after {
  border: 0;
}
</style>
