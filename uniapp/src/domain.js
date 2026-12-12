export const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
export function offsetDate(offset, base = today()) {
  const date = new Date(`${base}T12:00:00+08:00`)
  date.setUTCDate(date.getUTCDate() + offset)
  return date.toISOString().slice(0, 10)
}
export const statuses = ['待投递', '已投递', '沟通中', '面试中', 'Offer', '结束']
export const sources = ['招聘平台', '企业官网', '社群', '熟人推荐', '校园渠道', '其他']
export const activeStatuses = statuses.filter(status => !['Offer', '结束'].includes(status))
export const planCategories = ['求职', '学习', '生活', '运动']
export function validatePlanTask(task) {
  if (!task.title?.trim()) return '请填写事项内容'
  if (task.title.trim().length > 100) return '事项内容不能超过 100 字'
  if (!planCategories.includes(task.category)) return '请选择有效分类'
  if (!/^\d{4}-\d{2}-\d{2}$/.test(task.date || '') || Number.isNaN(Date.parse(`${task.date}T12:00:00`))) return '请选择有效日期'
  return ''
}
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
