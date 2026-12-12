// 微信小程序与 App 的 JS 运行时对 Intl 时区支持不同，统一按上海时间取业务日期。
export const today = () => new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10)
/** 上海时区当前 HH:mm，供计划时间默认值使用。 */
export const nowTime = () => new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(11, 16)
export function offsetDate(offset, base = today()) {
  const date = new Date(`${base}T12:00:00+08:00`)
  date.setUTCDate(date.getUTCDate() + offset)
  return date.toISOString().slice(0, 10)
}
export const statuses = ['待投递', '已投递', '沟通中', '面试中', 'Offer', '结束']
export const moodChoices = ['happy', 'good', 'calm', 'low', 'tired']
export const moodOptionList = [
  { value: 'happy', label: '很开心', shortLabel: '开心', icon: '/static/icons/mood-happy.png' },
  { value: 'good', label: '还不错', shortLabel: '不错', icon: '/static/icons/mood-good.png' },
  { value: 'calm', label: '平平淡淡', shortLabel: '平静', icon: '/static/icons/mood-calm.png' },
  { value: 'low', label: '有点低落', shortLabel: '低落', icon: '/static/icons/mood-low.png' },
  { value: 'tired', label: '有些疲惫', shortLabel: '疲惫', icon: '/static/icons/mood-tired.png' },
]
export function isMoodChoice(value) { return moodChoices.includes(value) }
export function moodOption(value) { return moodOptionList.find(item => item.value === value) || null }
/** Default diary line when the user leaves the note blank. */
export function defaultMoodNote(value) {
  const label = moodOption(value)?.shortLabel || '不错'
  return `今天心情很“${label}”`
}
export function validateMoodJournal(entry, records = []) {
  if (!entry?.date || !/^\d{4}-\d{2}-\d{2}$/.test(entry.date)) return '请选择记录日期'
  if (!isMoodChoice(entry.mood)) return '请选择今天的心情'
  if ((entry.note || '').trim().length > 2000) return '今天发生了什么请控制在 2000 字内'
  if ((entry.credit || '').trim().length > 1000) return '值得肯定的小事请控制在 1000 字内'
  if (records.some(item => item.id !== entry.id && item.date === entry.date)) return '这天已经有心情记录了，可以打开原记录修改'
  return ''
}

export const habitTemplates = [
  { templateId: 'move', title: '动一动', goal: '轻松运动 20 分钟', icon: 'PlanFootprints' },
  { templateId: 'water', title: '好好喝水', goal: '记得给自己倒杯水', icon: 'PlanDroplets' },
  { templateId: 'rest', title: '早点休息', goal: '23:30 前放下手机', icon: 'Moon' },
  { templateId: 'outside', title: '去户外', goal: '晒晒太阳，呼吸新鲜空气', icon: 'PlanSun' },
]

/** Preset icons for custom habit create/edit. scale compensates for padded assets. */
export const habitIconOptions = [
  { value: 'PlanFootprints', label: '运动' },
  { value: 'PlanDroplets', label: '喝水' },
  { value: 'Moon', label: '休息', scale: 1.28 },
  { value: 'PlanSun', label: '户外' },
  { value: 'ToolHeart', label: '关心' },
  { value: 'Sprout', label: '成长', scale: 1.28 },
  { value: 'Coffee', label: '放松', scale: 1.35 },
  { value: 'Sparkles', label: '小确幸', scale: 1.35 },
  { value: 'BookOpen', label: '学习', scale: 1.28 },
  { value: 'Footprints', label: '步行', scale: 1.35 },
]

const habitIconAliases = {
  Sun: 'PlanSun',
  Droplets: 'PlanDroplets',
}

export function normalizeHabitIcon(icon) {
  const raw = typeof icon === 'string' ? icon.trim() : ''
  const value = habitIconAliases[raw] || raw
  return habitIconOptions.some(item => item.value === value) ? value : 'ToolHeart'
}
export function habitLogs(habit) {
  const dates = Array.isArray(habit.logs) ? habit.logs : []
  return [...new Set([...dates, habit.lastChecked].filter(value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)))].sort()
}
/** Consecutive check-in streak ending today (or yesterday if today not yet checked). */
export function habitStreakDays(habit, asOf = today()) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf)) return 0
  const checked = new Set(habitLogs(habit))
  if (!checked.size) return 0
  let cursor = asOf
  if (!checked.has(cursor)) {
    cursor = offsetDate(-1, asOf)
    if (!checked.has(cursor)) return 0
  }
  let streak = 0
  while (checked.has(cursor)) {
    streak += 1
    cursor = offsetDate(-1, cursor)
  }
  return streak
}
export function normalizeHabit(habit) {
  const logs = habitLogs(habit)
  return { ...habit, logs, lastChecked: logs.at(-1) || '' }
}
export function toggleHabitDate(habit, date) {
  const logs = habitLogs(habit)
  return normalizeHabit({ ...habit, logs: logs.includes(date) ? logs.filter(value => value !== date) : [...logs, date], lastChecked: '' })
}
export function validateHabit(title, goal) {
  if (!title?.trim() || title.trim().length > 40) return '请填写不超过40字的习惯名称'
  if (!goal?.trim() || goal.trim().length > 80) return '请填写不超过80字的轻松目标'
  return ''
}

/** Matches POST/PATCH /me/habits 409 HABIT_TITLE_CONFLICT (active rows, btrim title). */
export const HABIT_TITLE_CONFLICT_CODE = 'HABIT_TITLE_CONFLICT'
export const HABIT_TITLE_CONFLICT_MESSAGE = '已有同名习惯，请修改标题或查看已有习惯'

/** Trimmed title used for display uniqueness checks (case-sensitive). */
export function normalizeHabitTitle(title) {
  return typeof title === 'string' ? title.trim() : ''
}

/** Returns the first habit whose trimmed title matches, excluding excludeId. */
export function findDuplicateHabitTitle(title, habits = [], { excludeId = '' } = {}) {
  const needle = normalizeHabitTitle(title)
  if (!needle) return null
  const skip = excludeId == null ? '' : String(excludeId)
  return habits.find((item) => {
    if (!item) return false
    if (skip && String(item.id) === skip) return false
    return normalizeHabitTitle(item.title) === needle
  }) || null
}

export function validateHabitTitleUnique(title, habits = [], options = {}) {
  return findDuplicateHabitTitle(title, habits, options) ? HABIT_TITLE_CONFLICT_MESSAGE : ''
}

export function greetingForShanghaiHour(hour) {
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) throw new RangeError('Invalid Shanghai hour')
  if (hour >= 6 && hour < 11) return { label: '早上好', icon: 'sun' }
  if (hour >= 11 && hour < 13) return { label: '中午好', icon: 'sun' }
  if (hour >= 13 && hour < 17) return { label: '下午好', icon: 'sun' }
  if (hour >= 17 && hour < 19) return { label: '傍晚好', icon: 'sunset' }
  return { label: '晚上好', icon: 'moon' }
}
export const sources = ['招聘平台', '企业官网', '社群', '熟人推荐', '校园渠道', '其他']
export const activeStatuses = statuses.filter(status => !['Offer', '结束'].includes(status))
export function migrateJob(job) {
  const { followUp, ...current } = job
  const title = job.title?.trim() || [job.company, job.role].filter(Boolean).join(' · ') || '未命名投递卡'
  return {
    ...current, title, source: job.source || '其他', date: job.date || today(),
    status: statuses.includes(job.status) ? job.status : '待投递',
    nextAction: job.nextAction === undefined ? (followUp ? '跟进投递进展' : '') : job.nextAction,
    nextDate: job.nextDate === undefined ? (followUp || '') : job.nextDate,
    actionDone: Boolean(job.actionDone),
    updates: Array.isArray(job.updates) ? job.updates : [],
  }
}
export function validateJob(job) {
  if (!job.title?.trim()) return '请填写投递卡标题'
  if (!job.source?.trim()) return '请选择来源渠道'
  if (!statuses.includes(job.status)) return '请选择有效状态'
  if (job.nextDate && !job.nextAction?.trim()) return '设置日期时请填写下一动作'
  if (job.nextAction?.trim() && !job.nextDate) return '请为下一动作设置日期'
  return ''
}
export function pendingJobs(jobs) {
  return jobs.filter(job => activeStatuses.includes(job.status) && job.nextAction?.trim() && job.nextDate && !job.actionDone)
    .sort((a, b) => a.nextDate.localeCompare(b.nextDate) || a.title.localeCompare(b.title))
}
export function weekBounds(date = today()) {
  const weekday = new Date(`${date}T12:00:00+08:00`).getUTCDay()
  const start = offsetDate(-((weekday + 6) % 7), date)
  return { start, end: offsetDate(6, start) }
}
export function weeklyReview(jobs, date = today()) {
  const { start, end } = weekBounds(date)
  const inWeek = value => value && value >= start && value <= end
  return {
    start, end,
    added: jobs.filter(job => inWeek(job.createdAt?.slice(0, 10) || job.date)).length,
    updated: jobs.filter(job => (job.updates || []).some(update => inWeek(update.date))).length,
    due: pendingJobs(jobs).filter(job => inWeek(job.nextDate)).length,
    overdue: pendingJobs(jobs).filter(job => job.nextDate < date).length,
  }
}
export function makeSeed() {
  const d = today()
  return {
    profile: { name: '小满' },
    jobs: [
      { id: 'j1', title: '山野设计 · 产品设计师', company: '山野设计', role: '产品设计师', source: '招聘平台', link: '', date: offsetDate(-3), createdAt: offsetDate(-3), status: '面试中', nextAction: '准备二面项目案例', nextDate: d, actionDone: false, note: '留意项目指标与设计过程。', material: '作品集与岗位 JD', updates: [{ id: 'u1', date: offsetDate(-3), status: '已投递', note: '已提交简历' }, { id: 'u2', date: offsetDate(-1), status: '面试中', note: '收到二面通知' }] },
      { id: 'j2', title: '有光科技 · 用户体验设计师', company: '有光科技', role: '用户体验设计师', source: '企业官网', link: '', date: offsetDate(-2), createdAt: offsetDate(-2), status: '已投递', nextAction: '查看邮件并跟进反馈', nextDate: offsetDate(2), actionDone: false, note: '', material: '', updates: [{ id: 'u3', date: offsetDate(-2), status: '已投递', note: '通过官网投递' }] },
      { id: 'j3', title: '慢慢生活 · 产品经理', company: '慢慢生活', role: '产品经理', source: '社群', link: '', date: offsetDate(-1), createdAt: offsetDate(-1), status: '待投递', nextAction: '按岗位要求修改简历', nextDate: offsetDate(1), actionDone: false, note: '', material: '岗位 JD', updates: [] },
    ],
  }
}
