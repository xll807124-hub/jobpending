/**
 * M3-13 local privacy draft copy. Marked pending verification; not a public privacy notice.
 * Freeze real terms at M4-02 from the real replica inventory.
 */

export const PRIVACY_DRAFT_BANNER =
  '仅供本地开发审查。服务主体、部署位置、备份/WAL、独立事件与案件保留期限、联系渠道尚未核验，不作为对外隐私承诺。'

export const PRIVACY_DRAFT_SECTIONS = Object.freeze([
  {
    id: 'purpose',
    title: '用途与采集',
    body:
      '“候职录”帮助你记录岗位机会、跟进进展、安排下一动作和回顾本周。主动登录后，服务端保存你的账号标识、称呼以及你填写的投递卡、进展、下一动作及其历史记录，用于跨设备查看和数据管理。我们不会从招聘平台自动抓取内容；你填写的投递正文不进入分析事件或客户端日志。',
  },
  {
    id: 'export-delete',
    title: '导出与单卡删除',
    body:
      '你可以导出本人未删除投递数据的 .xlsx 副本。文件包含投递卡、进展、状态事件、动作、动作事件和备份说明；目前不支持你用该文件自行导入恢复。你可以删除单张卡：删除后它及关联记录从正常列表、统计、待办和默认导出中隐藏；从服务端删除时间起 30×24 小时内可在“最近删除”中申请恢复，恢复原卡与历史，旧待处理动作和提醒不会自动恢复。恢复期限以服务端显示的时间为准。期限届满不等于所有备份副本立即清除。清空全部投递数据尚未列入首发。',
  },
  {
    id: 'save-state',
    title: '保存状态（本机草稿）',
    body:
      '仅保存在本机的表单内容关闭或换设备后不保证可见，不得称为“待同步”或“已保存到云端”。提交中表示请求已发出但尚未确认结果；普通写入成功后才显示已保存到云端。删除/恢复在独立安全事件确认前显示“安全记录确认中”，不得当作完成，也不得执行相反操作。需人工核查时只展示安全摘要与后续入口。',
  },
])

/** Fields that must stay marked 待核验 until M4-02. */
export const PRIVACY_PENDING_FIELDS = Object.freeze([
  { key: 'subject', label: '服务提供主体', value: '〔待项目负责人核验〕' },
  { key: 'primary_db_location', label: '主库部署位置', value: '〔待运维核验〕' },
  { key: 'primary_db_retention', label: '主库到期清理规则与最长期限', value: '〔待运维核验〕' },
  { key: 'backup_retention', label: '基础备份最长保留', value: '〔待运维提供副本清单〕' },
  { key: 'wal_retention', label: 'WAL / 连续归档最长保留', value: '〔待运维提供副本清单〕' },
  { key: 'replica_retention', label: '异地 / 演练副本最长保留', value: '〔待运维提供副本清单〕' },
  { key: 'deletion_event_retention', label: '独立删除事件与最小审计元数据保留', value: '〔待运维与隐私责任人核验〕' },
  { key: 'case_event_retention', label: '案件事件与相关审计保留', value: '〔待运维与隐私责任人核验〕' },
  { key: 'contact', label: '数据咨询与异议联系渠道', value: '〔待项目负责人提供〕' },
])

export const LOGIN_PRIVACY_SUMMARY =
  '登录前请了解：本地开发服务端会保存账号标识、称呼和你主动填写的投递记录。可导出本人副本，单卡删除后可在服务端期限内恢复。服务主体、部署位置、备份与事件保留期限、联系渠道仍为待核验，详见本地隐私说明草稿。'

export function assertPrivacyDraftMarkers(text) {
  const source = String(text || '')
  const missing = []
  if (!source.includes('隐私') && !source.includes('本机草稿')) missing.push('draft-title')
  if (!source.includes('待核验') && !source.includes('尚未核验') && !source.includes('待项目负责人')) {
    missing.push('pending-marker')
  }
  if (!source.includes('仅保存在本机') && !source.includes('本机草稿')) missing.push('local-draft')
  if (source.includes('正式隐私承诺') && !source.includes('不作为')) missing.push('must-not-claim-public')
  return missing
}
