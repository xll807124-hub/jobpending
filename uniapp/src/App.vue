<script setup>
import { computed, ref, onMounted, onUnmounted } from 'vue'
import Icon from './components/Icon.vue'
import QuietScene from './components/QuietScene.vue'
import { buildExcelBackup } from './excel-export'
import { state, storageStatus } from './store'
import { today, statuses, sources, activeStatuses, planCategories, validatePlanTask, migrateJob, validateJob, pendingJobs, weeklyReview } from './domain'

const navs = [
  { id: 'home', label: '首页', icon: 'Home' },
  { id: 'jobs', label: '投递卡', icon: 'BriefcaseBusiness' },
  { id: 'plan', label: '计划', icon: 'CalendarDays' },
  { id: 'profile', label: '我的', icon: 'UserRound' },
]
const page = ref('home')
const now = ref(today())
const search = ref('')
const statusFilter = ref('全部')
const selectedDay = ref(today())
const planFilter = ref('全部')
const taskDraft = ref({})
const learningDraft = ref({})
const deleteTaskId = ref('')
const habitOptions = [
  { id: 'move', title: '动一动', hint: '轻松运动 20 分钟', icon: 'Footprints' },
  { id: 'water', title: '好好喝水', hint: '记得给自己倒杯水', icon: 'Droplets' },
  { id: 'rest', title: '早点休息', hint: '睡前放下手机', icon: 'Moon' },
  { id: 'outside', title: '去户外', hint: '晒晒太阳，呼吸新鲜空气', icon: 'Sun' },
]
const modal = ref('')
const draft = ref({})
const updateDraft = ref({})
const selectedId = ref('')
const error = ref('')
const toast = ref('')
let toastTimer, dateTimer

const selected = computed(() => state.jobs.find(job => job.id === selectedId.value))
const pending = computed(() => pendingJobs(state.jobs))
const todayPending = computed(() => pending.value.filter(job => job.nextDate <= now.value))
const review = computed(() => weeklyReview(state.jobs, now.value))
const activeCount = computed(() => state.jobs.filter(job => activeStatuses.includes(job.status)).length)
const week = computed(() => { const date = new Date(`${selectedDay.value}T12:00:00`); const monday = new Date(date); monday.setDate(date.getDate() - (date.getDay() + 6) % 7); return Array.from({ length: 7 }, (_, index) => { const day = new Date(monday); day.setDate(monday.getDate() + index); return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}` }) })
const dayActions = computed(() => [
  ...state.jobs.filter(job => (activeStatuses.includes(job.status) || job.actionDone) && job.nextAction?.trim() && job.nextDate && (selectedDay.value === now.value ? job.nextDate <= now.value : job.nextDate === selectedDay.value)).map(job => ({ id: job.id, title: job.nextAction, category: '求职', date: job.nextDate, source: job.title, done: Boolean(job.actionDone), job })),
  ...state.plan.tasks.filter(task => selectedDay.value === now.value ? task.date <= now.value : task.date === selectedDay.value).map(task => ({ ...task, source: task.category })),
].sort((a, b) => Number(a.done) - Number(b.done) || a.date.localeCompare(b.date) || a.title.localeCompare(b.title)))
const selectedActions = computed(() => dayActions.value.filter(action => planFilter.value === '全部' || action.category === planFilter.value))
const completedDayCount = computed(() => dayActions.value.filter(action => action.done).length)
const upcomingActions = computed(() => pending.value.filter(job => job.nextDate > now.value).slice(0, 4))
const learning = computed(() => state.plan.learning?.weekStart === review.value.start ? state.plan.learning : null)
const learningPercent = computed(() => learning.value ? Math.min(100, Math.round((learning.value.completed || 0) / Math.max(1, learning.value.target || 1) * 100)) : 0)
const todayHabits = computed(() => state.plan.habits[now.value] || {})
const filteredJobs = computed(() => state.jobs.filter(job => {
  const matchesStatus = statusFilter.value === '全部' || job.status === statusFilter.value
  const matchesText = [job.title, job.company, job.role, job.source, job.note].join(' ').toLowerCase().includes(search.value.trim().toLowerCase())
  return matchesStatus && matchesText
}).sort((a, b) => (b.createdAt || b.date || '').localeCompare(a.createdAt || a.date || '')))

function notify(message) { toast.value = message; clearTimeout(toastTimer); toastTimer = setTimeout(() => toast.value = '', 3000) }
function moveWeek(days) { const date = new Date(`${selectedDay.value}T12:00:00`); date.setDate(date.getDate() + days); selectedDay.value = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}` }
function routeFromHash() {
  const requested = location.hash.slice(1)
  page.value = navs.some(nav => nav.id === requested) ? requested : 'home'
}
function navigate(id) { page.value = id; location.hash = id; window.scrollTo(0, 0) }
function closeModal() { modal.value = ''; error.value = '' }
function openTask(task = null) { taskDraft.value = task ? { ...task } : { title: '', category: '求职', date: selectedDay.value, done: false }; error.value = ''; modal.value = 'task' }
function saveTask() {
  error.value = validatePlanTask(taskDraft.value)
  if (error.value) return
  const task = { ...taskDraft.value, title: taskDraft.value.title.trim() }
  const index = state.plan.tasks.findIndex(item => item.id === task.id)
  if (index >= 0) state.plan.tasks[index] = task
  else state.plan.tasks.push({ ...task, id: crypto.randomUUID() })
  closeModal(); notify('事项已保存')
}
function finishTask(task) { if (!task) return; task.done = !task.done; notify(task.done ? '事项已完成' : '事项已恢复为待办') }
function deleteTask() { state.plan.tasks = state.plan.tasks.filter(task => task.id !== deleteTaskId.value); closeModal(); notify('事项已删除') }
function openLearning() { learningDraft.value = learning.value ? { ...learning.value } : { title: '', detail: '', target: 4, completed: 0 }; error.value = ''; modal.value = 'learning' }
function saveLearning() {
  if (!learningDraft.value.title?.trim()) { error.value = '请填写本周学习内容'; return }
  const target = Number(learningDraft.value.target)
  if (!Number.isInteger(target) || target < 1 || target > 30) { error.value = '计划次数需为 1 至 30'; return }
  state.plan.learning = { weekStart: review.value.start, title: learningDraft.value.title.trim().slice(0, 100), detail: (learningDraft.value.detail || '').trim().slice(0, 200), target, completed: Math.min(target, Number(learningDraft.value.completed) || 0) }
  closeModal(); notify('学习计划已保存')
}
function toggleHabit(id) { state.plan.habits[now.value] = { ...todayHabits.value, [id]: !todayHabits.value[id] } }
function createCard() {
  draft.value = { title: '', company: '', role: '', source: '', link: '', date: now.value, status: '待投递', nextAction: '', nextDate: '', actionDone: false, material: '', note: '', updates: [] }
  selectedId.value = ''
  error.value = ''
  modal.value = 'edit'
}
function editCard(job) { selectedId.value = job.id; draft.value = JSON.parse(JSON.stringify(job)); error.value = ''; modal.value = 'edit' }
function openCard(job) { selectedId.value = job.id; error.value = ''; modal.value = 'detail' }
function saveCard() {
  error.value = validateJob(draft.value)
  if (error.value) return
  const data = migrateJob(draft.value)
  for (const key of ['title', 'company', 'role', 'source', 'link', 'nextAction', 'material', 'note']) data[key] = (data[key] || '').trim()
  if (!data.nextAction) { data.nextDate = ''; data.actionDone = false }
  const index = state.jobs.findIndex(job => job.id === data.id)
  if (index >= 0) {
    const old = state.jobs[index]
    if (old.status !== data.status) data.updates = [...old.updates, { id: crypto.randomUUID(), date: now.value, status: data.status, note: `状态改为${data.status}` }]
    if (old.nextAction !== data.nextAction || old.nextDate !== data.nextDate) data.actionDone = false
    state.jobs[index] = data
  } else {
    data.id = crypto.randomUUID()
    data.createdAt = now.value
    state.jobs.unshift(data)
  }
  selectedId.value = data.id
  modal.value = 'detail'
  notify('投递卡已保存')
}
function beginUpdate(job) { selectedId.value = job.id; updateDraft.value = { date: now.value, status: job.status, note: '', nextAction: job.nextAction || '', nextDate: job.nextDate || '' }; error.value = ''; modal.value = 'update' }
function saveUpdate() {
  const note = updateDraft.value.note?.trim()
  if (!note) { error.value = '请简短记录这次进展或结果'; return }
  if (!updateDraft.value.date) { error.value = '请选择进展日期'; return }
  const nextAction = updateDraft.value.nextAction?.trim() || ''
  const nextDate = updateDraft.value.nextDate || ''
  if (Boolean(nextAction) !== Boolean(nextDate)) { error.value = '下一动作和日期需要一起填写'; return }
  const job = selected.value
  if (!job) return
  job.status = updateDraft.value.status
  job.nextAction = nextAction
  job.nextDate = nextDate
  job.actionDone = false
  job.updates.push({ id: crypto.randomUUID(), date: updateDraft.value.date, status: job.status, note })
  modal.value = 'detail'
  notify('进展已记录')
}
function completeAction(job) {
  if (job.actionDone) return
  job.actionDone = true
  job.updates.push({ id: crypto.randomUUID(), date: now.value, status: job.status, note: `已完成下一动作：${job.nextAction}` })
  notify('已完成，可继续补记结果')
}
function deleteCard() { if (!selected.value) return; state.jobs = state.jobs.filter(job => job.id !== selectedId.value); closeModal(); notify('投递卡已删除') }
function exportCards() {
  const workbook = buildExcelBackup(state.jobs, state.profile)
  const url = URL.createObjectURL(new Blob([workbook], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }))
  const link = document.createElement('a')
  link.href = url
  link.download = `投递卡备份-${now.value}.xlsx`
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
  notify('Excel 备份已导出')
}
function keyboard(event) { if (event.key === 'Escape' && modal.value) closeModal() }
onMounted(() => { routeFromHash(); window.addEventListener('hashchange', routeFromHash); document.addEventListener('keydown', keyboard); dateTimer = setInterval(() => now.value = today(), 30000) })
onUnmounted(() => { window.removeEventListener('hashchange', routeFromHash); document.removeEventListener('keydown', keyboard); clearInterval(dateTimer); clearTimeout(toastTimer) })
</script>

<template>
  <div class="app-shell">
    <aside class="sidebar">
      <a class="brand" href="#home" @click.prevent="navigate('home')"><span class="brand-mark"><Icon name="Sprout" :size="25" /></span><span>空档期<small>求职进展，集中看</small></span></a>
      <nav class="desktop-nav" aria-label="主导航"><button v-for="nav in navs" :key="nav.id" :class="{ active: page === nav.id }" @click="navigate(nav.id)"><Icon :name="nav.icon" :size="20" />{{ nav.label }}</button></nav>
      <div class="sidebar-note"><Icon name="Coffee" :size="26" /><p>一张投递卡，<br>记住每次进展。</p><span>按自己的节奏来就好。</span><div class="note-line"></div></div>
      <button class="sidebar-profile" @click="navigate('profile')"><span class="avatar">{{ state.profile.name.slice(0, 1) }}</span><span>{{ state.profile.name }}<small>今天也慢慢来</small></span><Icon name="Settings2" :size="18" /></button>
    </aside>
    <div class="main-wrap">
      <header class="topbar"><span class="mobile-brand"><Icon name="Sprout" :size="21" /> 空档期</span><span class="desktop-brand">我的空档期　/　{{ navs.find(nav => nav.id === page)?.label }}</span><div class="topbar-right"><span class="local-label"><i></i> 本地演示版</span><button class="icon-button plan-notice-button" aria-label="查看计划通知" @click="modal = 'notices'"><Icon name="Bell" :size="18" /><span v-if="todayPending.length" class="bell-dot"></span></button><button class="avatar small" aria-label="打开我的资料" @click="navigate('profile')">{{ state.profile.name.slice(0, 1) }}</button></div></header>
      <main>
        <p v-if="storageStatus.warning" role="alert" class="storage-warning">{{ storageStatus.warning }}</p>
        <template v-if="page === 'home'">
          <div class="page-heading"><div><p class="eyebrow">{{ now }}</p><h1>{{ state.profile.name }}，本周的投递进展</h1><p class="subtitle">把岗位、进展和下一步放在同一张投递卡里。</p></div><button class="primary-button" @click="createCard"><Icon name="Plus" :size="17" /> 新建投递卡</button></div>
          <section class="hero-card"><div class="hero-copy"><span class="hero-tag"><span></span> 本周回顾 · {{ review.start }} — {{ review.end }}</span><h2>先看需要跟进的事，<br>再继续向前。</h2><p>每一次更新都留在原投递卡中，方便下次找回。</p><button @click="navigate('plan')">查看待跟进 <Icon name="ChevronRight" :size="16" /></button></div><QuietScene /><span class="hero-caption">A LITTLE PAUSE, A LITTLE POSSIBILITY.</span></section>
          <section class="metrics" aria-label="本周概览"><button @click="navigate('jobs')"><span class="icon-tile green"><Icon name="BriefcaseBusiness" :size="18" /></span><span>推进中的投递卡</span><strong>{{ activeCount }}</strong></button><button @click="navigate('plan')"><span class="icon-tile apricot"><Icon name="ListTodo" :size="18" /></span><span>今天及逾期待办</span><strong>{{ todayPending.length }}</strong></button><button @click="navigate('jobs')"><span class="icon-tile lavender"><Icon name="Plus" :size="18" /></span><span>本周新增</span><strong>{{ review.added }}</strong></button><button @click="navigate('jobs')"><span class="icon-tile peach"><Icon name="CalendarDays" :size="18" /></span><span>本周有进展</span><strong>{{ review.updated }}</strong></button></section>
          <section class="panel section"><div class="section-heading"><h2>下一步要处理</h2><button class="text-button" @click="navigate('plan')">查看全部</button></div><div v-if="pending.length"><button v-for="job in pending.slice(0, 4)" :key="job.id" class="list-row" @click="openCard(job)"><span><strong>{{ job.title }}</strong><small>{{ job.nextAction }}</small></span><span :class="{ overdue: job.nextDate < now }">{{ job.nextDate }}</span></button></div><p v-else class="empty-inline">暂无待跟进动作。可以从投递卡里设定下一步。</p></section>
          <section class="panel section"><div class="section-heading"><h2>本周回顾</h2><span>{{ review.start }} — {{ review.end }}</span></div><p class="review-copy">新增 {{ review.added }} 张投递卡，{{ review.updated }} 张有进展；本周待处理 {{ review.due }} 项，已逾期 {{ review.overdue }} 项。</p><button class="text-button" @click="navigate('plan')">按日期查看下一步 <Icon name="ChevronRight" :size="15" /></button></section>
        </template>

        <template v-else-if="page === 'jobs'">
          <div class="page-heading"><div><p class="eyebrow">求职与职业准备</p><h1>投递卡</h1><p class="subtitle">每一次投递，都有迹可循。</p></div><button class="primary-button" @click="createCard"><Icon name="Plus" :size="17" /> 新建投递卡</button></div>
          <div class="status-overview"><button v-for="status in statuses" :key="status" :class="{ selected: statusFilter === status }" @click="statusFilter = statusFilter === status ? '全部' : status"><strong>{{ state.jobs.filter(job => job.status === status).length }}</strong><span>{{ status }}</span></button></div>
          <div class="list-toolbar"><div class="filter-tabs"><button v-for="value in ['全部', ...statuses]" :key="value" :class="{ active: statusFilter === value }" @click="statusFilter = value">{{ value }}</button></div><div class="search-box"><Icon name="Search" :size="17" /><input v-model="search" aria-label="搜索投递卡" placeholder="搜索记录" /></div></div>
          <div class="records-grid"><article v-for="job in filteredJobs" :key="job.id" class="panel record-card application-card"><div class="record-top"><span class="company-mark">{{ (job.company || job.title).slice(0, 1) }}</span><span class="status-tag" :class="'status-' + statuses.indexOf(job.status)">{{ job.status }}</span></div><button class="record-title" @click="openCard(job)"><h2>{{ job.company || job.title }}</h2><p>{{ job.role || job.title }}</p></button><p class="record-meta">{{ job.date ? '记录于 ' + job.date : '发现的岗位' }} · {{ job.source }}</p><p v-if="job.nextAction && !job.actionDone" class="followup-note"><Icon name="CalendarDays" :size="15" /> {{ job.nextDate }} · {{ job.nextAction }}</p><p v-else class="followup-note muted-followup">暂无待跟进动作</p><div class="record-actions"><button class="text-button" @click="editCard(job)"><Icon name="Pencil" :size="15" /> 编辑投递卡</button><button class="text-button" @click="openCard(job)">查看投递卡 <Icon name="ChevronRight" :size="15" /></button></div></article></div>
          <div v-if="!filteredJobs.length" class="empty-state">没有找到投递卡。<button class="text-button" @click="createCard">新建一张</button></div>
        </template>

        <template v-else-if="page === 'plan'">
          <div class="page-heading plan-heading"><div><p class="eyebrow">ONE THING AT A TIME</p><h1>今天，按自己的节奏来</h1><p class="subtitle">三件重要的事就够了，也给休息留个位置。</p></div><button class="primary-button" @click="openTask()"><Icon name="Plus" :size="17" /> 添加事项</button></div>
          <section class="panel week-panel"><div class="week-heading"><button class="icon-button" aria-label="上一周" @click="moveWeek(-7)"><Icon name="ChevronLeft" /></button><h2>{{ new Date(selectedDay + 'T12:00:00').toLocaleDateString('zh-CN', { year: 'numeric', month: 'long' }) }}</h2><button class="text-button" @click="selectedDay = now">回到今天</button><button class="icon-button" aria-label="下一周" @click="moveWeek(7)"><Icon name="ChevronRight" /></button></div><div class="week-strip"><button v-for="(day, index) in week" :key="day" :class="{ selected: selectedDay === day, today: day === now }" @click="selectedDay = day"><small>{{ ['一', '二', '三', '四', '五', '六', '日'][index] }}</small><strong>{{ Number(day.slice(-2)) }}</strong><i :class="{ filled: pending.some(job => job.nextDate === day) }"></i></button></div></section>
          <div class="plan-stack">
            <section class="panel plan-list"><div class="section-heading"><h2>{{ selectedDay === now ? '今日事项' : selectedDay.slice(5).replace('-', '月') + '日事项' }} <span class="count-label">{{ completedDayCount }} / {{ dayActions.length }}</span></h2></div>
              <div class="filter-tabs plan-filters"><button v-for="filter in ['全部', ...planCategories]" :key="filter" :class="{ active: planFilter === filter }" @click="planFilter = filter">{{ filter }}</button></div>
              <div v-if="selectedActions.length"><div v-for="action in selectedActions" :key="action.id" class="action-row" :class="{ completed: action.done }"><button class="checkbox" :class="{ checked: action.done }" :aria-label="(action.done ? '已完成：' : '标记已完成：') + action.title" :disabled="action.job && action.done" @click="action.job ? completeAction(action.job) : finishTask(state.plan.tasks.find(task => task.id === action.id))"><Icon v-if="action.done" name="Check" :size="14" /></button><div><strong>{{ action.title }}</strong><small>{{ action.source }}{{ action.date < now && !action.done ? ' · 已逾期' : '' }}</small></div><button class="icon-button" :aria-label="'编辑：' + action.title" @click="action.job ? openCard(action.job) : openTask(action)"><Icon name="Pencil" :size="16" /></button></div></div>
              <div v-else class="empty-state"><Icon name="Coffee" :size="32" /><p>这一天，还可以自由安排。</p><button class="text-button" @click="openTask()">添加事项</button></div>
            </section>
            <section class="panel plan-learning"><div class="section-heading"><h2>本周学一点</h2><button class="text-button" @click="openLearning">{{ learning ? '查看' : '添加计划' }} <Icon name="ChevronRight" :size="15" /></button></div><template v-if="learning"><strong>{{ learning.title }}</strong><p>{{ learning.detail || '按自己的节奏，慢慢积累。' }}</p><div class="progress"><span :style="{ width: learningPercent + '%' }"></span></div><div class="learning-foot"><small>已完成 {{ learning.completed }} / {{ learning.target }} 次</small><button v-if="learning.completed < learning.target" class="text-button" @click="state.plan.learning.completed++">完成一次</button></div></template><p v-else class="empty-inline">想学的内容，可以先记在这里。</p></section>
            <section class="panel plan-review"><div class="section-heading"><h2>本周进展</h2><span>{{ review.start }} — {{ review.end }}</span></div><p class="review-copy">新增 {{ review.added }} 张投递卡，{{ review.updated }} 张有进展。</p><div class="progress"><span :style="{ width: (review.due ? Math.max(0, 100 - review.overdue / review.due * 100) : 100) + '%' }"></span></div><small class="side-caption">本周待处理 {{ review.due }} 项</small></section>
            <section class="panel"><div class="section-heading"><h2>记得跟进</h2><Icon name="BriefcaseBusiness" :size="18" /></div><button v-for="job in upcomingActions" :key="job.id" class="followup-item" @click="openCard(job)"><span><strong>{{ job.company || job.title }}</strong><small>{{ job.nextAction }}</small></span><em>{{ job.nextDate.slice(5) }}</em></button><p v-if="!upcomingActions.length" class="empty-inline">暂时没有之后要做的事。</p></section>
            <section class="panel plan-care"><div class="section-heading"><h2>照顾自己，不用等到有空</h2><span>今日习惯</span></div><div class="habit-grid"><button v-for="habit in habitOptions" :key="habit.id" :class="{ checked: todayHabits[habit.id] }" :aria-pressed="Boolean(todayHabits[habit.id])" @click="toggleHabit(habit.id)"><Icon :name="habit.icon" :size="20" /><span><strong>{{ habit.title }}</strong><small>{{ habit.hint }}</small></span><Icon :name="todayHabits[habit.id] ? 'Check' : 'Plus'" :size="17" /></button></div></section>
          </div>
        </template>

        <template v-else-if="page === 'profile'">
          <div class="page-heading"><div><p class="eyebrow">A SPACE OF YOUR OWN</p><h1>这一页，留给自己</h1><p class="subtitle">照顾好生活里的每一个小细节。</p></div></div>
          <section class="profile-card"><span class="profile-avatar">{{ state.profile.name.slice(0, 1) }}</span><div><h2>{{ state.profile.name }}</h2><p>每一步进展，都在这里留有记录</p></div><button class="outline-button" @click="draft = { name: state.profile.name }; modal = 'profile'"><Icon name="Pencil" :size="16" /> 编辑资料</button><Icon name="Sprout" :size="70" class="profile-sprout" /></section>
          <div class="profile-stats"><div><strong>{{ state.jobs.length }}</strong><span>张投递卡</span></div><div><strong>{{ activeCount }}</strong><span>张推进中</span></div><div><strong>{{ pending.length }}</strong><span>项待跟进</span></div></div>
          <section class="panel settings-list"><button @click="exportCards"><span class="icon-tile green"><Icon name="Download" /></span><strong>导出 Excel 备份</strong><span>保存投递卡与进展记录</span><Icon name="ChevronRight" :size="18" /></button><div class="settings-info"><span class="icon-tile green"><Icon name="ShieldCheck" /></span><strong>隐私说明</strong><span>数据只保存在当前浏览器</span><Icon name="ChevronRight" :size="18" /></div></section><p class="profile-footnote">空档期 · 无需登录，轻轻开始<br>这是本地演示环境，请使用模拟信息体验。</p>
        </template>
      </main>
    </div>
    <nav class="mobile-nav" aria-label="底部导航"><button v-for="nav in navs" :key="nav.id" :class="{ active: page === nav.id }" @click="navigate(nav.id)"><Icon :name="nav.icon" :size="20" />{{ nav.label }}</button></nav>
    <div v-if="toast" class="toast-message" role="status">{{ toast }}</div>

    <div v-if="modal" class="modal-backdrop" @click.self="closeModal"><section class="modal" role="dialog" aria-modal="true" aria-labelledby="dialog-title"><header class="modal-header"><h2 id="dialog-title">{{ { edit: selectedId ? '编辑投递卡' : '新建投递卡', detail: '投递卡详情', update: '记录进展', delete: '删除投递卡', profile: '修改称呼', task: taskDraft.id ? '编辑事项' : '添加事项', taskDelete: '删除事项', learning: '本周学一点', notices: '计划通知' }[modal] }}</h2><button class="icon-button" aria-label="关闭弹窗" @click="closeModal"><Icon name="X" :size="18" /></button></header>
      <div v-if="modal === 'notices'" class="modal-body"><p v-if="todayPending.length">今天有 {{ todayPending.length }} 项投递卡动作需要留意。</p><p v-else>目前没有需要提醒的投递卡动作。</p><button class="primary-button" @click="closeModal(); navigate('plan')">查看计划</button></div>
      <form v-if="modal === 'task'" @submit.prevent="saveTask"><div class="modal-body form-grid"><label class="wide"><span>事项内容 *</span><input v-model="taskDraft.title" required maxlength="100" autofocus placeholder="例如：整理作品集" /></label><label><span>分类 *</span><select v-model="taskDraft.category"><option v-for="category in planCategories" :key="category">{{ category }}</option></select></label><label><span>计划日期 *</span><input v-model="taskDraft.date" type="date" required /></label><p v-if="error" class="form-error" role="alert">{{ error }}</p></div><footer class="modal-footer"><button v-if="taskDraft.id" type="button" class="danger-link" @click="deleteTaskId = taskDraft.id; modal = 'taskDelete'">删除</button><button type="button" class="outline-button" @click="closeModal">取消</button><button type="submit" class="primary-button">保存事项</button></footer></form>
      <template v-else-if="modal === 'taskDelete'"><div class="modal-body">确定删除这条事项吗？</div><footer class="modal-footer"><button class="outline-button" @click="modal = 'task'">取消</button><button class="danger-button" @click="deleteTask">确认删除</button></footer></template>
      <form v-else-if="modal === 'learning'" @submit.prevent="saveLearning"><div class="modal-body form-grid"><label class="wide"><span>本周学习内容 *</span><input v-model="learningDraft.title" required maxlength="100" autofocus placeholder="例如：整理两个项目案例" /></label><label class="wide"><span>补充说明</span><textarea v-model="learningDraft.detail" rows="2" maxlength="200" /></label><label><span>本周计划次数 *</span><input v-model.number="learningDraft.target" type="number" min="1" max="30" required /></label><p v-if="error" class="form-error" role="alert">{{ error }}</p></div><footer class="modal-footer"><button v-if="learning" type="button" class="danger-link" @click="state.plan.learning = null; closeModal()">清除计划</button><button type="button" class="outline-button" @click="closeModal">取消</button><button type="submit" class="primary-button">保存计划</button></footer></form>
      <form v-if="modal === 'edit'" @submit.prevent="saveCard"><div class="modal-body form-grid"><label><span>投递卡标题 *</span><input v-model="draft.title" required maxlength="100" placeholder="例如：有光科技 · 产品设计师" /></label><label><span>来源渠道 *</span><select v-model="draft.source" required><option value="" disabled>请选择来源</option><option v-for="source in sources" :key="source">{{ source }}</option></select></label><label><span>公司</span><input v-model="draft.company" maxlength="100" /></label><label><span>岗位</span><input v-model="draft.role" maxlength="100" /></label><label><span>发现或投递日期</span><input v-model="draft.date" type="date" /></label><label><span>当前状态</span><select v-model="draft.status"><option v-for="status in statuses" :key="status">{{ status }}</option></select></label><label class="wide"><span>岗位链接</span><input v-model="draft.link" type="url" placeholder="https://" /></label><label class="wide"><span>下一动作</span><input v-model="draft.nextAction" maxlength="150" placeholder="例如：回复招聘方、准备面试材料" /></label><label><span>下一动作日期</span><input v-model="draft.nextDate" type="date" /></label><label class="wide"><span>面试材料提示</span><input v-model="draft.material" maxlength="200" placeholder="例如：岗位 JD、简历版本、作品集" /></label><label class="wide"><span>备注</span><textarea v-model="draft.note" rows="3" maxlength="2000" /></label><p v-if="error" class="form-error" role="alert">{{ error }}</p></div><footer class="modal-footer"><button type="button" class="outline-button" @click="closeModal">取消</button><button type="submit" class="primary-button">保存投递卡</button></footer></form>
      <template v-else-if="modal === 'detail' && selected"><div class="modal-body"><div class="detail-heading"><h2>{{ selected.title }}</h2><span class="status-tag">{{ selected.status }}</span></div><p class="muted-copy">{{ selected.source }} · {{ selected.company || '公司待补充' }} · {{ selected.role || '岗位待补充' }}</p><p v-if="selected.link" class="detail-line"><strong>岗位链接：</strong><a :href="selected.link" target="_blank" rel="noopener noreferrer">打开原始岗位</a></p><p v-if="selected.material" class="detail-line"><strong>准备材料：</strong>{{ selected.material }}</p><p v-if="selected.note" class="detail-line"><strong>备注：</strong>{{ selected.note }}</p><section class="detail-section"><h3>下一动作</h3><div v-if="selected.nextAction" class="next-action"><div><strong>{{ selected.nextAction }}</strong><small>{{ selected.nextDate }} · {{ selected.actionDone ? '已完成' : '待处理' }}</small></div><button v-if="!selected.actionDone" class="outline-button" @click="completeAction(selected)">标记完成</button></div><p v-else class="empty-inline">还没有设定下一动作。</p></section><section class="detail-section"><h3>进展时间线</h3><div v-for="update in [...selected.updates].sort((a, b) => b.date.localeCompare(a.date))" :key="update.id" class="timeline-row"><span>{{ update.date }}</span><div><strong>{{ update.status }}</strong><p>{{ update.note }}</p></div></div><p v-if="!selected.updates.length" class="empty-inline">还没有进展记录。</p></section></div><footer class="modal-footer"><button class="danger-link" @click="modal = 'delete'">删除</button><button class="outline-button" @click="editCard(selected)">编辑或改期</button><button class="primary-button" @click="beginUpdate(selected)">记录进展</button></footer></template>
      <form v-else-if="modal === 'update' && selected" @submit.prevent="saveUpdate"><div class="modal-body form-grid"><label><span>进展日期</span><input v-model="updateDraft.date" type="date" required /></label><label><span>更新状态</span><select v-model="updateDraft.status"><option v-for="status in statuses" :key="status">{{ status }}</option></select></label><label class="wide"><span>进展或结果 *</span><textarea v-model="updateDraft.note" rows="3" required placeholder="例如：收到面试通知，约定下周二沟通" /></label><label class="wide"><span>新的下一动作</span><input v-model="updateDraft.nextAction" maxlength="150" /></label><label><span>下一动作日期</span><input v-model="updateDraft.nextDate" type="date" /></label><p v-if="error" class="form-error" role="alert">{{ error }}</p></div><footer class="modal-footer"><button type="button" class="outline-button" @click="closeModal">取消</button><button type="submit" class="primary-button">保存进展</button></footer></form>
      <template v-else-if="modal === 'delete'"><div class="modal-body"><p>确定删除这张投递卡及其进展记录吗？删除后无法在当前页面恢复。</p></div><footer class="modal-footer"><button class="outline-button" @click="closeModal">取消</button><button class="danger-button" @click="deleteCard">确认删除</button></footer></template>
      <form v-else-if="modal === 'profile'" @submit.prevent="state.profile.name = draft.name.trim() || state.profile.name; closeModal()"><div class="modal-body form-grid"><label><span>怎么称呼你</span><input v-model="draft.name" required maxlength="12" /></label></div><footer class="modal-footer"><button type="button" class="outline-button" @click="closeModal">取消</button><button type="submit" class="primary-button">保存</button></footer></form>
    </section></div>
  </div>
</template>

