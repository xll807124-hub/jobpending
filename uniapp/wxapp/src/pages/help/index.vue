<script setup>
import { nextTick, ref } from 'vue'

const activeSection = ref(null)
let lastTriggerId = ''

const sections = [
  {
    key: 'start', title: '如何开始记录', hint: '登录、投递卡与保存位置',
    items: [
      { name: '先登录，再建投递卡', detail: '求职进度本和云端概览需要登录。到「工具箱 → 求职进度本」添加岗位，记录投递信息；之后可以补进展、调整状态，并设定下一动作。' },
      { name: '每天到计划页查看', detail: '计划页集中显示求职动作和生活事项。完成一次跟进后，仍可在原计划日期的「历史跟进」里只读回看。' },
      { name: '分清本机和云端', detail: '生活记录、面试复盘、职业经历和技能提升可选「保存在本机」。本机内容不会自动同步到账号；卸载应用或清除本机数据后可能丢失。' },
    ],
  },
  {
    key: 'home', title: '首页看什么', hint: '求职进展、今日计划与心情',
    items: [
      { name: '求职概览', detail: '登录后查看当前账号的投递进展和本周回顾。需要处理岗位时，进入求职进度本查看投递卡。' },
      { name: '今日计划', detail: '显示今天及逾期的未完成求职动作，以及今天未完成的生活事项。点进计划页，可逐项完成或调整。' },
      { name: '今日心情', detail: '记录当天心情；想补充日记或查看以前的记录，可到工具箱的「心情记录本」。' },
    ],
  },
  {
    key: 'tools', title: '工具箱有哪些记录', hint: '投递、复盘、经历与生活记录',
    items: [
      { name: '求职进度本', detail: '添加投递卡，记录进展和状态，并安排下一动作。可在列表里查找或筛选岗位。' },
      { name: '面试复盘本', detail: '面试后记下问题、回答和收获；需要继续练习时，可把复盘加入学习计划。' },
      { name: '职业经历素材库', detail: '整理可用于简历和面试的经历，使用时可复制内容。' },
      { name: '技能提升计划', detail: '写下技能目标和每周安排，完成后记录进度。' },
      { name: '生活小工具与待跟进计划', detail: '每日生活计划记事项，健康习惯按日打卡，心情记录本回看日记；待跟进计划按日期查看动作和事项。' },
    ],
  },
  {
    key: 'plan', title: '怎样安排计划', hint: '日期圆点、待办与历史跟进',
    items: [
      { name: '选日期', detail: '点周历中的一天查看事项，点月份可展开月历。日期下方有圆点，表示那天有已读取到的生活事项或求职跟进；同一天多条也只显示一个点。' },
      { name: '处理今天的事', detail: '可添加或完成生活事项，也可完成、改期或结束求职动作。今天列表还会带出已逾期的未完成动作。' },
      { name: '回看历史跟进', detail: '已完成或结束的求职动作按最终计划日期保留，可在该日的「历史跟进」查看；历史行不提供再次完成或改期。' },
      { name: '学习与习惯', detail: '「本周学一点」记录目标和完成次数；习惯卡片可直接打卡。' },
    ],
  },
  {
    key: 'me', title: '资料与数据如何管理', hint: '个人资料、备份、回收站与提醒',
    items: [
      { name: '个人资料', detail: '登录后点头像或「编辑资料」修改称呼和头像。「我的」里旧投递统计只计算当前设备上的旧记录，不是账号云端总量。' },
      { name: '数据管理', detail: '登录后可申请云端投递或生活记录备份，也可先预览本机生活记录再导入。导出与导入有各自范围，不覆盖全部本机日记和面试复盘。' },
      { name: '回收站', detail: '已删除投递卡可在回收站查看，并在允许期限内申请恢复。' },
      { name: '提醒与反馈', detail: '微信提醒需要主动授权，每次授权只对应有限提醒次数；送达还取决于微信与服务端条件。意见反馈可从「我的」提交。' },
    ],
  },
]

function focusElement(id) {
  if (typeof document !== 'undefined') document.getElementById(id)?.focus()
}

function openHelp(section) {
  lastTriggerId = `help-open-${section.key}`
  activeSection.value = section
  nextTick(() => focusElement('help-close'))
}

function closeHelp() {
  if (!activeSection.value) return
  activeSection.value = null
  nextTick(() => focusElement(lastTriggerId))
}
</script>

<template>
  <view class="page help-page">
    <text class="help-heading">选择想了解的内容</text>
    <view class="help-list">
      <button
        v-for="section in sections"
        :id="`help-open-${section.key}`"
        :key="section.key"
        class="help-row"
        hover-class="help-row-hover"
        role="button"
        tabindex="0"
        aria-haspopup="dialog"
        :aria-label="`查看${section.title}说明`"
        @tap="openHelp(section)"
        @keydown.enter.prevent="openHelp(section)"
        @keydown.space.prevent="openHelp(section)"
      >
        <view class="help-row-copy">
          <text class="help-title">{{ section.title }}</text>
          <text class="help-hint">{{ section.hint }}</text>
        </view>
        <view class="help-chevron" aria-hidden="true" />
      </button>
    </view>

    <view v-if="activeSection" class="help-backdrop" @tap="closeHelp" @keydown.esc.stop.prevent="closeHelp" @keydown.tab.prevent="focusElement('help-close')">
      <view class="help-dialog" role="dialog" aria-modal="true" :aria-label="`${activeSection.title}说明`" @tap.stop>
        <view class="help-dialog-head">
          <view class="help-dialog-heading">
            <text class="help-dialog-title">{{ activeSection.title }}</text>
            <text class="help-dialog-hint">{{ activeSection.hint }}</text>
          </view>
          <button id="help-close" class="help-close" aria-label="关闭说明" tabindex="0" @tap="closeHelp">关闭</button>
        </view>
        <scroll-view class="help-dialog-scroll" scroll-y>
          <view class="help-dialog-content">
            <view v-for="item in activeSection.items" :key="item.name" class="help-item">
              <text class="item-name">{{ item.name }}</text>
              <text class="item-detail">{{ item.detail }}</text>
            </view>
          </view>
        </scroll-view>
      </view>
    </view>
  </view>
</template>

<style scoped>
.help-page{min-height:100vh;box-sizing:border-box;padding-top:24rpx;padding-bottom:64rpx;background:#f6f7f2}
.help-heading{display:block;margin:0 0 22rpx 4rpx;color:#344b3a;font-size:30rpx;font-weight:700;line-height:1.4}
.help-list{display:flex;flex-direction:column;gap:16rpx}
.help-row{display:flex;align-items:center;justify-content:space-between;gap:20rpx;box-sizing:border-box;width:100%;min-height:126rpx;margin:0;padding:22rpx 28rpx;border:2rpx solid #e2e9df;border-radius:24rpx;background:#fffefa;text-align:left}
.help-row::after,.help-close::after{border:0}
.help-row-hover{background:#f5f8f2}
.help-row:focus-visible,.help-close:focus-visible{outline:4rpx solid #638773;outline-offset:2rpx}
.help-row-copy{display:flex;flex:1;flex-direction:column;gap:4rpx;min-width:0}
.help-title{color:#2d4636;font-size:29rpx;font-weight:700;line-height:1.35}
.help-hint{color:#728273;font-size:22rpx;line-height:1.4}
.help-chevron{flex:0 0 auto;width:14rpx;height:14rpx;margin-right:8rpx;border-top:3rpx solid #709078;border-right:3rpx solid #709078;transform:rotate(45deg)}
.help-backdrop{position:fixed;inset:0;z-index:1000;display:flex;align-items:flex-end;justify-content:center;background:rgba(28,43,32,.42)}
.help-dialog{display:flex;flex-direction:column;box-sizing:border-box;width:100%;max-width:750rpx;max-height:84vh;border-radius:32rpx 32rpx 0 0;background:#fffefa;box-shadow:0 -12rpx 48rpx rgba(28,43,32,.14)}
.help-dialog-head{display:flex;align-items:flex-start;justify-content:space-between;gap:16rpx;flex:0 0 auto;padding:32rpx 30rpx 24rpx;border-bottom:2rpx solid #edf0e9}
.help-dialog-heading{display:flex;flex-direction:column;gap:5rpx;min-width:0}
.help-dialog-title{color:#2d4636;font-size:34rpx;font-weight:700;line-height:1.35}
.help-dialog-hint{color:#728273;font-size:22rpx;line-height:1.4}
.help-close{display:flex;align-items:center;justify-content:center;flex:0 0 auto;box-sizing:border-box;min-width:88rpx;height:56rpx;margin:0;padding:0 12rpx;border:0;border-radius:12rpx;background:#edf3eb;color:#496c52;font-size:23rpx;line-height:1;text-align:center}
.help-dialog-scroll{flex:1;min-height:0;max-height:calc(84vh - 128rpx);box-sizing:border-box}
.help-dialog-content{padding:0 30rpx calc(30rpx + env(safe-area-inset-bottom))}
.help-item{padding:26rpx 0;border-bottom:2rpx solid #edf0e9}
.help-item:last-child{border-bottom:0}
.item-name{display:block;color:#3d614a;font-size:27rpx;font-weight:650;line-height:1.4}
.item-detail{display:block;margin-top:10rpx;color:#596c5c;font-size:24rpx;line-height:1.65;overflow-wrap:anywhere}
</style>
