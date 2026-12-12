import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { chmod, mkdir, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Body, ConflictException, Controller, Get, GoneException, Header, Headers, HttpCode, Injectable, NotFoundException, OnModuleDestroy, OnModuleInit, Param, Post, StreamableFile, UnprocessableEntityException } from '@nestjs/common';
import ExcelJS from 'exceljs';
import Cursor from 'pg-cursor';
import { PoolClient, QueryResultRow } from 'pg';
import { AuthService, SessionPrincipal } from './auth';
import { Database } from './database';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
type Ticket = { export_id: string; download_url: string; download_token: string; expires_at: string; message: string };
type ExportRow = { id: string; user_id: string; session_id: string; file_name: string; created_at: Date; expires_at: Date };
type OperationRow = { method: string; path: string; request_hash: string; result: { export_id: string } | null };
type ExportFormat = 'text' | 'date' | 'datetime' | 'bool' | 'card_status' | 'progress_kind' | 'action_status' | 'event_type' | 'status_source' | 'mood' | 'habit_icon';
type ExportColumn = { key: string; header: string; format?: ExportFormat };
type SheetDef = { name: string; columns: ExportColumn[]; sql: string };

const CARD_STATUS: Record<string, string> = {
  pending_application: '待投递',
  applied: '已投递',
  contacting: '沟通中',
  interviewing: '面试中',
  offer: 'Offer',
  closed: '结束',
};
const PROGRESS_KIND: Record<string, string> = {
  applied: '投递',
  contact: '沟通',
  interview: '面试',
  feedback: '反馈',
  closed: '结束',
  other: '其他',
};
const ACTION_STATUS: Record<string, string> = {
  pending: '待处理',
  completed: '已完成',
  ended: '已结束',
};
const EVENT_TYPE: Record<string, string> = {
  created: '设定动作',
  completed: '标记完成',
  ended: '结束动作',
  cancelled: '结束动作',
  rescheduled: '改期',
  reschedule: '改期',
  due_changed: '改期',
};
const STATUS_SOURCE: Record<string, string> = {
  card_edit: '编辑投递卡',
  progress: '记录进展',
};
const MOOD_VALUE: Record<string, string> = {
  happy: '开心',
  good: '不错',
  calm: '平静',
  low: '低落',
  tired: '疲惫',
};
const HABIT_ICON: Record<string, string> = {
  PlanFootprints: '运动',
  Footprints: '步行',
  PlanDroplets: '喝水',
  Droplets: '喝水',
  Moon: '休息',
  PlanSun: '户外',
  Sun: '户外',
  ToolHeart: '关心',
  Sprout: '成长',
  Coffee: '放松',
  Sparkles: '小确幸',
  BookOpen: '学习',
};

const sheets: SheetDef[] = [
  {
    name: '投递卡',
    columns: [
      { key: 'title', header: '标题' },
      { key: 'source', header: '投递方式' },
      { key: 'company', header: '公司' },
      { key: 'role', header: '岗位' },
      { key: 'url', header: '岗位链接' },
      { key: 'discovered_on', header: '发现日期', format: 'date' },
      { key: 'applied_on', header: '投递日期', format: 'date' },
      { key: 'location', header: '地点' },
      { key: 'salary', header: '薪资范围' },
      { key: 'resume_version', header: '简历版本' },
      { key: 'material', header: '面试材料' },
      { key: 'note', header: '备注' },
      { key: 'status', header: '当前状态', format: 'card_status' },
      { key: 'created_at', header: '创建时间', format: 'datetime' },
      { key: 'updated_at', header: '更新时间', format: 'datetime' },
    ],
    sql: `SELECT c.title,c.source,c.company,c.role,c.url,c.discovered_on::text AS discovered_on,c.applied_on::text AS applied_on,c.location,c.salary,c.resume_version,c.material,c.note,c.status,c.created_at,c.updated_at FROM cards c WHERE c.user_id=$1 AND c.deleted_at IS NULL AND recovery_card_visible(c.user_id,c.id) ORDER BY c.created_at,c.id`,
  },
  {
    name: '进展记录',
    columns: [
      { key: 'card_title', header: '投递卡标题' },
      { key: 'occurred_on', header: '发生日期', format: 'date' },
      { key: 'kind', header: '进展类型', format: 'progress_kind' },
      { key: 'stage', header: '当时阶段', format: 'card_status' },
      { key: 'note', header: '进展说明' },
      { key: 'contact', header: '联系人' },
      { key: 'communication', header: '沟通情况' },
      { key: 'interview_round', header: '面试轮次' },
      { key: 'feedback', header: '反馈' },
      { key: 'result', header: '结果' },
      { key: 'created_at', header: '记录时间', format: 'datetime' },
    ],
    sql: `SELECT c.title AS card_title,p.occurred_on::text AS occurred_on,p.kind,p.stage,p.note,p.contact,p.communication,p.interview_round,p.feedback,p.result,p.created_at FROM progress p JOIN cards c ON c.id=p.card_id WHERE p.user_id=$1 AND c.user_id=$1 AND c.deleted_at IS NULL AND recovery_card_visible(c.user_id,c.id) ORDER BY p.created_at,p.id`,
  },
  {
    name: '状态事件',
    columns: [
      { key: 'card_title', header: '投递卡标题' },
      { key: 'from_status', header: '原状态', format: 'card_status' },
      { key: 'to_status', header: '新状态', format: 'card_status' },
      { key: 'source', header: '变更来源', format: 'status_source' },
      { key: 'occurred_at', header: '发生时间', format: 'datetime' },
      { key: 'created_at', header: '记录时间', format: 'datetime' },
    ],
    sql: `SELECT c.title AS card_title,e.from_status,e.to_status,e.source,e.occurred_at,e.created_at FROM card_status_events e JOIN cards c ON c.id=e.card_id WHERE e.user_id=$1 AND c.user_id=$1 AND c.deleted_at IS NULL AND recovery_card_visible(c.user_id,c.id) ORDER BY e.created_at,e.id`,
  },
  {
    name: '动作记录',
    columns: [
      { key: 'card_title', header: '投递卡标题' },
      { key: 'content', header: '动作内容' },
      { key: 'due_on', header: '计划日期', format: 'date' },
      { key: 'status', header: '状态', format: 'action_status' },
      { key: 'completed_at', header: '完成时间', format: 'datetime' },
      { key: 'ended_at', header: '结束时间', format: 'datetime' },
      { key: 'end_reason', header: '结束原因' },
      { key: 'created_at', header: '创建时间', format: 'datetime' },
      { key: 'updated_at', header: '更新时间', format: 'datetime' },
    ],
    sql: `SELECT c.title AS card_title,a.content,a.due_on::text AS due_on,a.status,a.completed_at,a.ended_at,a.end_reason,a.created_at,a.updated_at FROM actions a JOIN cards c ON c.id=a.card_id WHERE a.user_id=$1 AND c.user_id=$1 AND c.deleted_at IS NULL AND recovery_card_visible(c.user_id,c.id) ORDER BY a.created_at,a.id`,
  },
  {
    name: '动作事件',
    columns: [
      { key: 'card_title', header: '投递卡标题' },
      { key: 'action_content', header: '动作内容' },
      { key: 'event_type', header: '事件类型', format: 'event_type' },
      { key: 'old_due_on', header: '原计划日期', format: 'date' },
      { key: 'new_due_on', header: '新计划日期', format: 'date' },
      { key: 'occurred_at', header: '发生时间', format: 'datetime' },
    ],
    sql: `SELECT c.title AS card_title,a.content AS action_content,e.event_type,e.old_due_on::text AS old_due_on,e.new_due_on::text AS new_due_on,e.occurred_at FROM action_events e JOIN actions a ON a.id=e.action_id JOIN cards c ON c.id=a.card_id WHERE e.user_id=$1 AND a.user_id=$1 AND c.user_id=$1 AND c.deleted_at IS NULL AND recovery_card_visible(c.user_id,c.id) ORDER BY e.occurred_at,e.id`,
  },
];

const lifeSheets: SheetDef[] = [
  {
    name: '生活计划',
    columns: [
      { key: 'day', header: '日期', format: 'date' },
      { key: 'title', header: '标题' },
      { key: 'category', header: '分类' },
      { key: 'done', header: '是否完成', format: 'bool' },
      { key: 'time', header: '安排时间' },
      { key: 'important', header: '是否重要', format: 'bool' },
      { key: 'created_at', header: '创建时间', format: 'datetime' },
      { key: 'updated_at', header: '更新时间', format: 'datetime' },
    ],
    sql: `SELECT day::text AS day,title,category,done,to_char(time,'HH24:MI') AS time,important,created_at,updated_at FROM life_plans WHERE user_id=$1 AND deleted_at IS NULL ORDER BY created_at,id`,
  },
  {
    name: '习惯',
    columns: [
      { key: 'title', header: '标题' },
      { key: 'goal', header: '目标' },
      { key: 'icon', header: '图标', format: 'habit_icon' },
      { key: 'last_checked_day', header: '最近打卡日', format: 'date' },
      { key: 'created_at', header: '创建时间', format: 'datetime' },
      { key: 'updated_at', header: '更新时间', format: 'datetime' },
    ],
    sql: `SELECT title,goal,icon,last_checked_day::text AS last_checked_day,created_at,updated_at FROM habits WHERE user_id=$1 AND deleted_at IS NULL ORDER BY created_at,id`,
  },
  {
    name: '习惯打卡',
    columns: [
      { key: 'habit_title', header: '习惯名称' },
      { key: 'day', header: '打卡日期', format: 'date' },
      { key: 'created_at', header: '记录时间', format: 'datetime' },
    ],
    sql: `SELECT h.title AS habit_title,c.day::text AS day,c.created_at FROM habit_checks c JOIN habits h ON h.id=c.habit_id WHERE c.user_id=$1 AND h.user_id=$1 AND h.deleted_at IS NULL ORDER BY c.day,c.habit_id`,
  },
  {
    name: '本周学习',
    columns: [
      { key: 'week_start', header: '周起始日', format: 'date' },
      { key: 'title', header: '标题' },
      { key: 'detail', header: '详情' },
      { key: 'target', header: '目标次数' },
      { key: 'completed', header: '已完成次数' },
      { key: 'created_at', header: '创建时间', format: 'datetime' },
      { key: 'updated_at', header: '更新时间', format: 'datetime' },
    ],
    sql: `SELECT week_start::text AS week_start,title,detail,target,completed,created_at,updated_at FROM weekly_learning WHERE user_id=$1 ORDER BY week_start,user_id`,
  },
  {
    name: '面试复盘',
    columns: [
      { key: 'day', header: '面试日期', format: 'date' },
      { key: 'company', header: '公司' },
      { key: 'role', header: '岗位' },
      { key: 'questions', header: '面试问题' },
      { key: 'answer', header: '表现' },
      { key: 'improve', header: '下次改进' },
      { key: 'created_at', header: '创建时间', format: 'datetime' },
      { key: 'updated_at', header: '更新时间', format: 'datetime' },
    ],
    sql: `SELECT day::text AS day,company,role,questions,answer,improve,created_at,updated_at FROM interview_reviews WHERE user_id=$1 AND deleted_at IS NULL ORDER BY created_at,id`,
  },
  {
    name: '职业经历',
    columns: [
      { key: 'title', header: '标题' },
      { key: 'category', header: '分类' },
      { key: 'situation', header: '情境' },
      { key: 'task', header: '任务' },
      { key: 'action', header: '行动' },
      { key: 'result', header: '结果' },
      { key: 'created_at', header: '创建时间', format: 'datetime' },
      { key: 'updated_at', header: '更新时间', format: 'datetime' },
    ],
    sql: `SELECT title,category,situation,task,action,result,created_at,updated_at FROM career_stories WHERE user_id=$1 AND deleted_at IS NULL ORDER BY created_at,id`,
  },
  {
    name: '技能目标',
    columns: [
      { key: 'title', header: '标题' },
      { key: 'weekly', header: '本周安排' },
      { key: 'target', header: '目标' },
      { key: 'progress', header: '进度' },
      { key: 'outcome', header: '成果' },
      { key: 'created_at', header: '创建时间', format: 'datetime' },
      { key: 'updated_at', header: '更新时间', format: 'datetime' },
    ],
    sql: `SELECT title,weekly,target,progress,outcome,created_at,updated_at FROM skill_goals WHERE user_id=$1 AND deleted_at IS NULL ORDER BY created_at,id`,
  },
];

const moodColumns: ExportColumn[] = [
  { key: 'day', header: '日期', format: 'date' },
  { key: 'value', header: '心情', format: 'mood' },
  { key: 'note', header: '日记' },
  { key: 'credit', header: '值得肯定的小事' },
  { key: 'created_at', header: '创建时间', format: 'datetime' },
  { key: 'updated_at', header: '更新时间', format: 'datetime' },
];

function error(code: string, message: string): { code: string; message: string } { return { code, message }; }
function invalid(message: string): never { throw new UnprocessableEntityException(error('VALIDATION_FAILED', message)); }

function pad2(value: number | string): string {
  return String(value).padStart(2, '0');
}

function shanghaiParts(input: Date | string): { year: number; month: string; day: string; hour: string; minute: string } | null {
  const date = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(date.getTime())) return null;
  const shanghai = new Date(date.getTime() + 8 * 3600000);
  return {
    year: shanghai.getUTCFullYear(),
    month: pad2(shanghai.getUTCMonth() + 1),
    day: pad2(shanghai.getUTCDate()),
    hour: pad2(shanghai.getUTCHours()),
    minute: pad2(shanghai.getUTCMinutes()),
  };
}

function formatExportDate(value: unknown, withTime: boolean): string {
  if (value === null || value === undefined || value === '') return '';
  if (value instanceof Date) {
    const parts = shanghaiParts(value);
    if (!parts) return '';
    const dateLabel = `${parts.year}年${parts.month}月${parts.day}日`;
    return withTime ? `${dateLabel} ${parts.hour}:${parts.minute}` : dateLabel;
  }
  const text = String(value).trim();
  if (!text) return '';
  const dateOnly = text.match(DATE_ONLY);
  if (dateOnly) {
    const dateLabel = `${dateOnly[1]}年${dateOnly[2]}月${dateOnly[3]}日`;
    return withTime ? `${dateLabel} 00:00` : dateLabel;
  }
  const parts = shanghaiParts(text);
  if (!parts) return text;
  const dateLabel = `${parts.year}年${parts.month}月${parts.day}日`;
  return withTime ? `${dateLabel} ${parts.hour}:${parts.minute}` : dateLabel;
}

function mapLabel(table: Record<string, string>, value: unknown): string {
  if (value === null || value === undefined || value === '') return '';
  const key = String(value);
  return table[key] || key;
}

function formatCell(value: unknown, format: ExportFormat = 'text'): string {
  if (value === null || value === undefined) return '';
  switch (format) {
    case 'date':
      return formatExportDate(value, false);
    case 'datetime':
      return formatExportDate(value, true);
    case 'bool':
      if (value === true || value === 'true' || value === 't' || value === 1 || value === '1') return '是';
      if (value === false || value === 'false' || value === 'f' || value === 0 || value === '0') return '否';
      return String(value);
    case 'card_status':
      return mapLabel(CARD_STATUS, value);
    case 'progress_kind':
      return mapLabel(PROGRESS_KIND, value);
    case 'action_status':
      return mapLabel(ACTION_STATUS, value);
    case 'event_type':
      return mapLabel(EVENT_TYPE, value);
    case 'status_source':
      return mapLabel(STATUS_SOURCE, value);
    case 'mood':
      return mapLabel(MOOD_VALUE, value);
    case 'habit_icon':
      return mapLabel(HABIT_ICON, value);
    default: {
      const text = value instanceof Date ? formatExportDate(value, true) : String(value);
      return /^[\s]*[=+\-@]/.test(text) || /^[\t\r]/.test(text) ? `'${text}` : text;
    }
  }
}

function textCell(value: unknown): string {
  return formatCell(value, 'text');
}

function sheetHeaders(columns: ExportColumn[]): string[] {
  return columns.map(column => column.header);
}

function sheetValues(columns: ExportColumn[], row: QueryResultRow): string[] {
  return columns.map(column => formatCell(row[column.key], column.format || 'text'));
}

async function rows(client: PoolClient, sql: string, userId: string, consume: (row: QueryResultRow) => void): Promise<number> {
  const cursor = client.query(new Cursor(sql, [userId]));
  let count = 0;
  try {
    for (;;) {
      const batch = await cursor.read(500);
      if (!batch.length) break;
      for (const row of batch) { consume(row); count++; }
    }
  } finally { await cursor.close(); }
  return count;
}

@Injectable()
export class ExportService implements OnModuleInit, OnModuleDestroy {
  private timer: NodeJS.Timeout | undefined;
  constructor(private readonly db: Database) {}
  private folder(): string { return resolve(process.env.EXPORT_DIR || join(tmpdir(), 'gap-exports')); }
  private key(): Buffer {
    const value = process.env.EXPORT_DOWNLOAD_SECRET;
    if (!value || Buffer.byteLength(value) < 32) throw new Error('EXPORT_DOWNLOAD_SECRET must be at least 32 bytes');
    return Buffer.from(value);
  }
  private token(row: ExportRow): string { return createHmac('sha256', this.key()).update(`${row.id}:${row.session_id}`).digest('base64url'); }
  private ticket(row: ExportRow): Ticket { return { export_id: row.id, download_url: `/exports/${row.id}/download`, download_token: this.token(row), expires_at: row.expires_at.toISOString(), message: '当前不支持用户通过此文件自行导入恢复' }; }
  async onModuleInit(): Promise<void> {
    await mkdir(this.folder(), { recursive: true, mode: 0o700 });
    this.timer = setInterval(() => { void this.cleanup().catch(() => undefined); }, 60_000);
    this.timer.unref();
  }
  onModuleDestroy(): void { if (this.timer) clearInterval(this.timer); }
  private async cleanup(): Promise<void> {
    const expired = await this.db.query<{ id: string; file_name: string }>(`SELECT id,file_name FROM exports WHERE expires_at<=now() AND file_deleted_at IS NULL ORDER BY expires_at LIMIT 1000`);
    for (const row of expired.rows) {
      if (/^[0-9a-f-]{36}\.xlsx$/.test(row.file_name)) await rm(join(this.folder(), row.file_name), { force: true });
      await this.db.query('UPDATE exports SET file_deleted_at=now() WHERE id=$1 AND file_deleted_at IS NULL', [row.id]);
    }
  }
  private async build(client: PoolClient, userId: string, path: string, exportedAt: string, kind: 'cards' | 'life'): Promise<void> {
    const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({ filename: path, useStyles: false, useSharedStrings: false });
    const counts: Record<string, number> = {};
    const definitions = kind === 'cards' ? sheets : lifeSheets;
    for (const definition of definitions) {
      const sheet = workbook.addWorksheet(definition.name);
      sheet.addRow(sheetHeaders(definition.columns)).commit();
      let written = 0;
      counts[definition.name] = await rows(client, definition.sql, userId, row => {
        if (++written > 1_048_575) throw new Error('Export sheet row limit exceeded');
        sheet.addRow(sheetValues(definition.columns, row)).commit();
      });
      sheet.commit();
    }
    if (kind === 'life') {
      const moodSheet = workbook.addWorksheet('心情');
      moodSheet.addRow(sheetHeaders(moodColumns)).commit();
      const mood = await client.query<QueryResultRow>(
        `SELECT day::text AS day,value,note,credit,created_at,updated_at FROM moods WHERE user_id=$1 AND value IS NOT NULL ORDER BY day`, [userId]);
      counts['心情'] = mood.rowCount || 0;
      for (const row of mood.rows) moodSheet.addRow(sheetValues(moodColumns, row)).commit();
      moodSheet.commit();
    }
    const readme = workbook.addWorksheet('备份说明');
    for (const [key, value] of [
      ['导出时间', formatExportDate(exportedAt, true)],
      ['格式版本', kind === 'cards' ? '2' : 'life-4'],
      ['导出范围', kind === 'cards' ? '本人未删除且未隔离的卡片及关联记录' : '本人未删除的生活/学习云端记录；习惯含全部保留的打卡历史；心情含全部保留的枚举与日记文字；不含手动本机记录与面试复盘'],
      ...Object.entries(counts).map(([name, count]) => [`${name}数量`, String(count)]),
      ['说明', '当前不支持用户通过此文件自行导入恢复'],
      ...(kind === 'life' ? [['手动本机记录', '不包含']] as const : []),
    ]) readme.addRow([textCell(key), textCell(value)]).commit();
    readme.commit();
    await workbook.commit();
  }

  async create(principal:SessionPrincipal,opHeader:string|undefined,kind:'cards'|'life'='cards'):Promise<Ticket>{
    if(!opHeader||!uuid.test(opHeader))invalid('Operation-Id must be UUID');
    const path=kind==='cards'?'/exports/cards':'/exports/life-records';
    const root=this.folder();await mkdir(root,{recursive:true,mode:0o700});
    for(let attempt=0;attempt<3;attempt++){
      let partial:string|undefined,final:string|undefined;
      try{
        return await this.db.transaction(async client=>{
        await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
        await client.query(`INSERT INTO operations(user_id,id,method,path,request_hash,status) VALUES($1,$2,'POST',$3,$4,'processing') ON CONFLICT(user_id,id) DO NOTHING`,[principal.id,opHeader,path,'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855']);
        const existing=await client.query<OperationRow>('SELECT method,path,request_hash,result FROM operations WHERE user_id=$1 AND id=$2 FOR UPDATE',[principal.id,opHeader]);
        const operation=existing.rows[0];
        if(operation.method!=='POST'||operation.path!==path||operation.request_hash!=='e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')throw new ConflictException(error('OPERATION_ID_CONFLICT','Operation-Id already used'));
        if(operation.result){
          const found=await client.query<ExportRow>('SELECT * FROM exports WHERE id=$1 AND user_id=$2',[operation.result.export_id,principal.id]);
          if(!found.rowCount)throw new NotFoundException(error('RESOURCE_NOT_FOUND','Resource not found'));
          const invalidated=await client.query('SELECT 1 FROM recovery_quarantines WHERE user_id=$1 AND created_at>=$2 LIMIT 1',[principal.id,found.rows[0].created_at]);
          if(invalidated.rowCount)throw new GoneException(error('EXPORT_INVALIDATED','Export invalidated by recovery review'));
          return this.ticket(found.rows[0]);
        }
        const id=randomUUID(),fileName=`${id}.xlsx`;
        partial=join(root,`${id}.part`);final=join(root,fileName);
        await this.build(client,principal.id,partial,new Date().toISOString(),kind);
        await chmod(partial,0o600);
        await rename(partial,final);partial=undefined;
        const inserted=await client.query<ExportRow>('INSERT INTO exports(id,user_id,session_id,file_name) VALUES($1,$2,$3,$4) RETURNING *',[id,principal.id,principal.session_id,fileName]);
        await client.query("UPDATE operations SET status='completed',result=$3,updated_at=now() WHERE user_id=$1 AND id=$2",[principal.id,opHeader,JSON.stringify({export_id:id})]);
        return this.ticket(inserted.rows[0]);
        });
      }catch(cause){
        if(partial)await rm(partial,{force:true});
        if(final)await rm(final,{force:true});
        if((cause as {code?:string}).code==='40001'&&attempt<2)continue;
        throw cause;
      }
    }
    throw new Error('Export serialization retries exhausted');
  }
  async download(principal:SessionPrincipal,id:string,token:string|undefined):Promise<StreamableFile>{
    if(!uuid.test(id))throw new NotFoundException(error('RESOURCE_NOT_FOUND','Resource not found'));
    const found=await this.db.query<ExportRow>(`SELECT * FROM exports x WHERE x.id=$1 AND x.user_id=$2 AND x.session_id=$3 AND x.file_deleted_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM recovery_quarantines q WHERE q.user_id=x.user_id AND q.created_at>=x.created_at)`,[id,principal.id,principal.session_id]);
    if(!found.rowCount)throw new NotFoundException(error('RESOURCE_NOT_FOUND','Resource not found'));
    const row=found.rows[0];
    const expected=Buffer.from(this.token(row));const given=Buffer.from(token||'');
    if(given.length!==expected.length||!timingSafeEqual(given,expected))throw new NotFoundException(error('RESOURCE_NOT_FOUND','Resource not found'));
    if(row.expires_at.getTime()<=Date.now())throw new GoneException(error('DOWNLOAD_EXPIRED','Download expired'));
    if(!/^[0-9a-f-]{36}\.xlsx$/.test(row.file_name)||!existsSync(join(this.folder(),row.file_name)))throw new NotFoundException(error('RESOURCE_NOT_FOUND','Resource not found'));
    const prefix=row.file_name? 'export':'export';
    void prefix;
    return new StreamableFile(createReadStream(join(this.folder(),row.file_name)),{type:mime,disposition:`attachment; filename="life-or-cards-${id}.xlsx"`});
  }
}

@Controller('exports')
export class ExportController{
  constructor(private readonly exports:ExportService,private readonly auth:AuthService){}
  @Post('cards') @HttpCode(200) @Header('Cache-Control','no-store')
  async create(@Headers('authorization') authorization:string|undefined,@Headers('operation-id') op:string|undefined,@Body() body:unknown):Promise<Ticket>{
    const principal=await this.auth.requireSession(authorization);
    if(body!==undefined&&body!==null&&(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).length))invalid('Export request has no body');
    return this.exports.create(principal,op,'cards');
  }
  @Post('life-records') @HttpCode(201) @Header('Cache-Control','no-store')
  async createLife(@Headers('authorization') authorization:string|undefined,@Headers('operation-id') op:string|undefined,@Body() body:unknown):Promise<Ticket>{
    const principal=await this.auth.requireSession(authorization);
    if(body!==undefined&&body!==null&&(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).length))invalid('Export request has no body');
    return this.exports.create(principal,op,'life');
  }
  @Get(':export_id/download') @Header('Cache-Control','no-store')
  async download(@Headers('authorization') authorization:string|undefined,@Param('export_id') id:string,@Headers('download-token') token:string|undefined):Promise<StreamableFile>{
    const principal=await this.auth.requireSession(authorization);
    return this.exports.download(principal,id,token);
  }
}
