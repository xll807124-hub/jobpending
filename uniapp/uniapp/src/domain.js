export const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
export function offsetDate(offset, base = today()) {
  const date = new Date(`${base}T12:00:00+08:00`)
  date.setUTCDate(date.getUTCDate() + offset)
  return date.toISOString().slice(0, 10)
}
export const money = n => Number(n || 0).toLocaleString('zh-CN', { maximumFractionDigits: 2 })
export function runway({ savings, fixed, flexible, income }) {
  const monthly = Number(fixed) + Number(flexible) - Number(income)
  return { monthly, months: monthly <= 0 ? null : Number(savings) / monthly }
}
export function monthSummary(entries, date = today()) {
  const current = entries.filter(e => e.date?.slice(0, 7) === date.slice(0, 7))
  return { expense: current.filter(e => e.type === '支出').reduce((s, e) => s + Number(e.amount), 0), income: current.filter(e => e.type === '收入').reduce((s, e) => s + Number(e.amount), 0) }
}
export const statuses = ['待投递', '已投递', '面试中', 'Offer', '结束']
export const tools = [
  { id: 'jobs', name: '求职进度本', desc: '每一次投递，都有迹可循', icon: 'BriefcaseBusiness', group: 0, color: 'green' },
  { id: 'interviews', name: '面试复盘本', desc: '把这次经验，留给下一次', icon: 'MessagesSquare', group: 0, color: 'green' },
  { id: 'stories', name: '职业经历素材库', desc: '整理那些做得不错的事', icon: 'Layers3', group: 0, color: 'green' },
  { id: 'skills', name: '技能提升计划', desc: '想学的东西，慢慢来', icon: 'BookOpen', group: 0, color: 'green' },
  { id: 'runway', name: '存款续航计算器', desc: '心里有数，安排更从容', icon: 'Wallet', group: 1, color: 'apricot' },
  { id: 'ledger', name: '过渡期记账本', desc: '看看钱花在了哪里', icon: 'ReceiptText', group: 1, color: 'apricot' },
  { id: 'side', name: '副业尝试记录本', desc: '小步尝试，记录真实收获', icon: 'Sprout', group: 1, color: 'apricot' },
  { id: 'tasks', name: '每日生活计划', desc: '先做好今天的几件小事', icon: 'ListTodo', group: 2, color: 'lavender' },
  { id: 'habits', name: '健康习惯打卡', desc: '照顾身体，也照顾节奏', icon: 'Heart', group: 2, color: 'lavender' },
  { id: 'moods', name: '心情记录本', desc: '给今天的心情留个位置', icon: 'Smile', group: 2, color: 'lavender' },
]
const field = (key, label, type = 'text', extra = {}) => ({ key, label, type, ...extra })
export const schemas = {
  jobs: [field('company', '公司名称', 'text', { required: true, placeholder: '例如：山野设计' }), field('role', '意向岗位', 'text', { required: true, placeholder: '例如：产品设计师' }), field('date', '投递日期', 'date', { required: true }), field('status', '当前状态', 'select', { options: statuses }), field('followUp', '下次跟进日期', 'date'), field('note', '备注', 'textarea', { placeholder: '岗位亮点、沟通进展……' })],
  interviews: [field('company', '面试公司', 'text', { required: true }), field('role', '面试岗位', 'text', { required: true }), field('date', '面试日期', 'date', { required: true }), field('questions', '面试中遇到的问题', 'textarea', { required: true, placeholder: '对方问了哪些问题？' }), field('answer', '我的回答与表现', 'textarea'), field('improve', '下次想改进的地方', 'textarea', { placeholder: '保存后，可以主动加入技能提升计划' })],
  stories: [field('title', '经历标题', 'text', { required: true }), field('category', '分类', 'select', { options: ['项目经历', '岗位经历', '专业技能'] }), field('situation', 'S · 当时的背景', 'textarea'), field('task', 'T · 我的任务', 'textarea'), field('action', 'A · 我做了什么', 'textarea', { required: true }), field('result', 'R · 最后的成果', 'textarea')],
  skills: [field('title', '学习目标', 'text', { required: true }), field('weekly', '本周学习任务', 'textarea', { required: true }), field('target', '计划学习次数', 'number', { required: true, min: 1, max: 100 }), field('progress', '已完成次数', 'number', { required: true, min: 0, max: 100 }), field('outcome', '学习成果 / 笔记', 'textarea')],
  ledger: [field('title', '这笔收支是什么', 'text', { required: true, placeholder: '例如：午餐、设计项目收入' }), field('type', '收支类型', 'select', { options: ['支出', '收入'] }), field('amount', '金额（元）', 'number', { required: true, min: 0.01, max: 100000000 }), field('category', '分类', 'select', { options: ['餐饮', '交通', '住房', '生活', '学习', '副业', '其他'] }), field('date', '记录日期', 'date', { required: true })],
  side: [field('title', '尝试方向', 'text', { required: true }), field('cost', '累计投入（元）', 'number', { required: true, min: 0, max: 100000000 }), field('hours', '累计用时（小时）', 'number', { required: true, min: 0, max: 100000 }), field('income', '实际收入（元）', 'number', { required: true, min: 0, max: 100000000 }), field('note', '遇到的问题', 'textarea'), field('verdict', '下一步打算', 'select', { options: ['继续尝试', '调整方向', '暂时搁置'] })],
  tasks: [field('title', '想完成的事情', 'text', { required: true }), field('category', '事项分类', 'select', { options: ['求职', '学习', '生活', '运动'] }), field('date', '计划日期', 'date', { required: true }), field('time', '安排时间（可选）', 'time'), field('important', '设为当天重要事项（最多三项）', 'checkbox')],
  habits: [field('title', '习惯名称', 'text', { required: true, placeholder: '例如：出去走走' }), field('goal', '一个轻松的目标', 'text', { required: true, placeholder: '例如：在户外待 20 分钟' })],
  moods: [field('date', '记录日期', 'date', { required: true }), field('mood', '今天的心情', 'select', { options: ['很开心', '还不错', '平平淡淡', '有点低落', '有些疲惫'] }), field('note', '今天发生了什么', 'textarea', { placeholder: '想写就写，不必组织语言。' }), field('credit', '一件值得肯定的小事', 'textarea', { placeholder: '再小的事，也值得记下来。' })],
}
export function makeSeed() {
  const d = today()
  return {
    profile: { name: '小满', start: offsetDate(-18), privacy: false }, budget: 5000,
    finance: { savings: 58000, fixed: 2800, flexible: 2200, income: 1000 }, feedback: [],
    jobs: [
      { id: 'j1', company: '山野设计', role: '产品设计师', date: offsetDate(-3), status: '面试中', followUp: d, note: '下午 14:30 二面，提前准备项目案例。' },
      { id: 'j2', company: '有光科技', role: '用户体验设计师', date: offsetDate(-2), status: '已投递', followUp: offsetDate(2), note: '很喜欢他们的生活方式产品。' },
      { id: 'j3', company: '慢慢生活', role: '产品经理', date: offsetDate(-1), status: '待投递', followUp: offsetDate(1), note: '先根据岗位要求调整一下简历。' },
      { id: 'j4', company: '好好工作室', role: '交互设计师', date: offsetDate(-6), status: '已投递', followUp: offsetDate(3), note: '' },
      { id: 'j5', company: '知间', role: '产品设计师', date: offsetDate(-9), status: '结束', followUp: '', note: '方向不太合适，保留这次经验。' },
    ],
    interviews: [{ id: 'i1', company: '山野设计', role: '产品设计师 · 一面', date: offsetDate(-3), questions: '如何验证一次设计改版是否有效？\n说说你独立负责的一个项目。', answer: '项目过程说得比较清楚，数据指标的表达还可以更具体。', improve: '整理项目的前后数据，练习用 STAR 结构讲述项目。' }],
    stories: [{ id: 's1', title: '让新用户更快完成第一次记录', category: '项目经历', situation: '生活工具 App 的新用户首次使用完成率偏低。', task: '负责新用户引导流程的设计与验证。', action: '访谈 8 位用户，将引导从 5 步缩减到 2 步，并提供示例内容。', result: '小范围测试中，首次记录完成率从 42% 提升到 61%。' }],
    skills: [{ id: 'sk1', title: '把作品集里的故事讲清楚', weekly: '重新整理 2 个项目的 STAR 案例，每次练习 30 分钟。', target: 4, progress: 2, outcome: '已经完成第一个项目的背景与行动梳理。', lastCheck: '' }],
    ledger: [
      { id: 'l1', title: '这个月的房租', type: '支出', amount: 2200, category: '住房', date: d.slice(0, 7) + '-01' },
      { id: 'l2', title: '日常餐饮', type: '支出', amount: 468, category: '餐饮', date: offsetDate(-1, d).slice(0, 7) === d.slice(0, 7) ? offsetDate(-1) : d },
      { id: 'l3', title: '地铁与公交', type: '支出', amount: 86, category: '交通', date: d },
      { id: 'l4', title: '生活用品', type: '支出', amount: 126, category: '生活', date: d },
      { id: 'l5', title: '插画约稿', type: '收入', amount: 800, category: '副业', date: d },
    ],
    side: [{ id: 'si1', title: '周末插画约稿', cost: 120, hours: 8, income: 800, note: '沟通修改花的时间比预想多，下次先说清楚修改次数。', verdict: '继续尝试' }],
    tasks: [
      { id: 't1', title: '准备山野设计的二面', category: '求职', date: d, time: '14:30', important: true, done: false },
      { id: 't2', title: '学 30 分钟 Figma 交互', category: '学习', date: d, time: '10:00', important: true, done: true },
      { id: 't3', title: '去公园散散步', category: '生活', date: d, time: '17:00', important: true, done: false },
    ],
    habits: [
      { id: 'h1', title: '动一动', goal: '轻松运动 20 分钟', icon: 'Footprints', logs: [offsetDate(-4), offsetDate(-2)] },
      { id: 'h2', title: '好好喝水', goal: '记得给自己倒杯水', icon: 'Droplets', logs: [offsetDate(-3), offsetDate(-1), d] },
      { id: 'h3', title: '早点休息', goal: '23:30 前放下手机', icon: 'Moon', logs: [offsetDate(-4), offsetDate(-1)] },
      { id: 'h4', title: '去户外', goal: '晒晒太阳，呼吸新鲜空气', icon: 'Sun', logs: [offsetDate(-2)] },
    ],
    moods: [{ id: 'm1', date: offsetDate(-1), mood: '还不错', note: '和朋友喝了杯咖啡，聊了很多最近的想法。', credit: '主动约了很久没见的朋友。' }],
  }
}
export function validateRecord(kind, record, state) {
  for (const f of schemas[kind] || []) {
    const v = record[f.key]
    if (f.required && (v === '' || v == null || (typeof v === 'string' && !v.trim()))) return `请填写${f.label}`
    if (f.type === 'number' && (!Number.isFinite(Number(v)) || Number(v) < f.min || Number(v) > f.max)) return `${f.label}需在 ${f.min} 到 ${f.max} 之间`
  }
  if (kind === 'skills' && Number(record.progress) > Number(record.target)) return '已完成次数不能超过计划次数'
  if (kind === 'tasks' && record.important && state.tasks.filter(t => t.id !== record.id && t.date === record.date && t.important).length >= 3) return '一天先安排三件重要的事就好，可以取消勾选后保存'
  if (kind === 'moods' && state.moods.some(m => m.id !== record.id && m.date === record.date)) return '这天已经有心情记录了，可以打开原记录修改'
  return ''
}
