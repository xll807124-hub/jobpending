import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { Controller, Get, Headers, Injectable, Query, UnprocessableEntityException } from '@nestjs/common';
import { AuthService } from './auth';
import { ActionService } from './actions';
import { Database } from './database';

const statuses=new Set(['pending_application','applied','contacting','interviewing','offer','closed']);
const dateTypes=new Set(['discovered_on','applied_on','latest_progress_on']);
type Filters={status?:string;q?:string;date_type?:string;from?:string;to?:string};
type Page={items:Record<string,unknown>[];next_cursor:string|null};
type Cursor={user_id:string;filter_hash:string;created_at:string;id:string};
type CardRow=Record<string,unknown>&{id:string;user_id:string;created_at:Date;cursor_created_at:string};
const columns=`c.id,c.user_id,c.title,c.source,c.company,c.role,c.url,c.discovered_on::text AS discovered_on,c.applied_on::text AS applied_on,c.location,c.salary,c.resume_version,c.material,c.note,c.status,c.version,c.created_at,c.updated_at,to_char(c.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_created_at`;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function invalid(message:string):never{throw new UnprocessableEntityException({code:'VALIDATION_FAILED',message});}
function date(value:unknown):value is string{
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
  const parsed=new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime())&&parsed.toISOString().slice(0,10)===value;
}
function shanghaiToday():string{return new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());}
function weekBounds(on:string):{start:string;end:string}{
  const start=new Date(`${on}T00:00:00Z`);
  const offset=(start.getUTCDay()+6)%7;
  start.setUTCDate(start.getUTCDate()-offset);
  const end=new Date(start);end.setUTCDate(end.getUTCDate()+6);
  return {start:start.toISOString().slice(0,10),end:end.toISOString().slice(0,10)};
}
function publicCard(row:CardRow):Record<string,unknown>{const {user_id:_user,cursor_created_at:_cursor,...visible}=row;void _user;void _cursor;return visible;}

@Injectable()
export class ReadModelService{
  constructor(private readonly db:Database,private readonly actions:ActionService){}
  private key():Buffer{
    const value=process.env.CURSOR_SIGNING_SECRET;
    if(!value||Buffer.byteLength(value)<32)throw new Error('CURSOR_SIGNING_SECRET must be at least 32 bytes');
    return Buffer.from(value);
  }
  private encode(cursor:Cursor):string{
    const payload=Buffer.from(JSON.stringify(cursor)).toString('base64url');
    const signature=createHmac('sha256',this.key()).update(payload).digest('base64url');
    return `${payload}.${signature}`;
  }
  private decode(value:string,userId:string,filterHash:string):Cursor{
    const parts=value.split('.');
    if(parts.length!==2||parts[0].length>2000||parts[1].length!==43)invalid('Invalid cursor');
    if(!parts.every(part=>/^[A-Za-z0-9_-]+$/.test(part)&&Buffer.from(part,'base64url').toString('base64url')===part))invalid('Invalid cursor');
    const actual=createHmac('sha256',this.key()).update(parts[0]).digest();
    let supplied:Buffer;
    try{supplied=Buffer.from(parts[1],'base64url');}catch{invalid('Invalid cursor');}
    if(supplied.length!==actual.length||!timingSafeEqual(supplied,actual))invalid('Invalid cursor');
    let cursor:Cursor;
    try{cursor=JSON.parse(Buffer.from(parts[0],'base64url').toString('utf8')) as Cursor;}catch{invalid('Invalid cursor');}
    if(cursor.user_id!==userId||cursor.filter_hash!==filterHash||!uuid.test(cursor.id)||Number.isNaN(Date.parse(cursor.created_at)))invalid('Cursor does not match filters');
    return cursor;
  }
  async cards(userId:string,query:Record<string,unknown>):Promise<Page>{
    if(Object.keys(query).some(k=>!['status','q','date_type','from','to','cursor','limit'].includes(k)))invalid('Unknown filter');
    const raw=(key:string):string|undefined=>{
      const value=query[key];
      if(value===undefined)return undefined;
      if(typeof value!=='string')invalid(`Invalid ${key}`);
      return value;
    };
    const status=raw('status'),q=raw('q'),dateType=raw('date_type'),from=raw('from'),to=raw('to'),cursorText=raw('cursor'),limitText=raw('limit');
    if(status&&!statuses.has(status))invalid('Invalid status');
    if(q!==undefined&&[...q].length>120)invalid('Keyword too long');
    if(dateType&&!dateTypes.has(dateType))invalid('Invalid date type');
    if((from||to)&&!dateType)invalid('date_type required for date range');
    if(from&&!date(from)||to&&!date(to))invalid('Invalid date');
    if(from&&to&&from>to)invalid('Invalid date range');
    const limit=limitText===undefined?20:Number(limitText);
    if(!Number.isInteger(limit)||limit<1||limit>100||String(limit)!==limitText&&limitText!==undefined)invalid('Invalid limit');
    const filters:Filters={...(status?{status}:{}),...(q?{q}:{}),...(dateType?{date_type:dateType}:{}),...(from?{from}:{}),...(to?{to}:{})};
    const filterHash=createHash('sha256').update(JSON.stringify(filters)).digest('hex');
    const cursor=cursorText?this.decode(cursorText,userId,filterHash):null;
    return this.db.transaction(async client=>{
      const values:unknown[]=[userId];
      const where:string[]=['c.user_id=$1','c.deleted_at IS NULL','recovery_card_visible(c.user_id,c.id)'];
      if(status){values.push(status);where.push(`c.status=$${values.length}`);}
      if(q){values.push(q.toLowerCase());where.push(`position($${values.length} IN lower(concat_ws(' ',c.title,c.company,c.role,c.source)))>0`);}
      const dateColumn=dateType==='latest_progress_on'?'lp.latest_progress_on':dateType==='applied_on'?'c.applied_on':'c.discovered_on';
      if(from){values.push(from);where.push(`${dateColumn}>=$${values.length}::date`);}
      if(to){values.push(to);where.push(`${dateColumn}<=$${values.length}::date`);}
      if(cursor){values.push(cursor.created_at,cursor.id);where.push(`(c.created_at,c.id)<($${values.length-1}::timestamptz,$${values.length}::uuid)`);}
      values.push(limit+1);
      const rows=await client.query<CardRow>(`SELECT ${columns} FROM cards c LEFT JOIN LATERAL (SELECT max(p.occurred_on) AS latest_progress_on FROM progress p WHERE p.user_id=c.user_id AND p.card_id=c.id) lp ON true WHERE ${where.join(' AND ')} ORDER BY c.created_at DESC,c.id DESC LIMIT $${values.length}`,values);
      const page=rows.rows.slice(0,limit);
      const items:Record<string,unknown>[]=[];
      for(const row of page)items.push({...publicCard(row),current_action:await this.actions.current(client,userId,row.id)});
      const last=page.at(-1);
      return {items,next_cursor:rows.rows.length>limit&&last?this.encode({user_id:userId,filter_hash:filterHash,created_at:last.cursor_created_at,id:last.id}):null};
    });
  }
  async weekly(userId:string,weekOn?:string):Promise<Record<string,unknown>>{
    if(weekOn!==undefined&&!date(weekOn))invalid('Invalid week_on');
    const today=shanghaiToday();
    const {start,end}=weekBounds(weekOn||today);
    const result=await this.db.query<{new_cards:number;updated_cards:number;pending_due_this_week:number;overdue_pending:number}>(`
      SELECT
      (SELECT count(*)::int FROM cards c WHERE c.user_id=$1 AND c.deleted_at IS NULL AND recovery_card_visible(c.user_id,c.id) AND (c.created_at AT TIME ZONE 'Asia/Shanghai')::date BETWEEN $2::date AND $3::date) AS new_cards,
      (SELECT count(DISTINCT p.card_id)::int FROM progress p JOIN cards c ON c.id=p.card_id WHERE p.user_id=$1 AND c.deleted_at IS NULL AND recovery_card_visible(c.user_id,c.id) AND p.occurred_on BETWEEN $2::date AND $3::date) AS updated_cards,
      (SELECT count(*)::int FROM actions a JOIN cards c ON c.id=a.card_id WHERE a.user_id=$1 AND c.deleted_at IS NULL AND recovery_card_visible(c.user_id,c.id) AND a.status='pending' AND a.due_on BETWEEN $2::date AND $3::date) AS pending_due_this_week,
      (SELECT count(*)::int FROM actions a JOIN cards c ON c.id=a.card_id WHERE a.user_id=$1 AND c.deleted_at IS NULL AND recovery_card_visible(c.user_id,c.id) AND a.status='pending' AND a.due_on<$4::date) AS overdue_pending`,[userId,start,end,today]);
    return {week_start:start,week_end:end,...result.rows[0]};
  }
  async dashboard(userId:string):Promise<Record<string,unknown>>{
    const today=shanghaiToday();
    const {start,end}=weekBounds(today);
    const counts=await this.db.query<{active_cards:number;due_today_or_overdue:number;new_this_week:number;updated_this_week:number}>(`
      SELECT
      (SELECT count(*)::int FROM cards c WHERE c.user_id=$1 AND c.deleted_at IS NULL AND recovery_card_visible(c.user_id,c.id) AND c.status NOT IN ('offer','closed')) AS active_cards,
      (SELECT count(*)::int FROM actions a JOIN cards c ON c.id=a.card_id WHERE a.user_id=$1 AND c.deleted_at IS NULL AND recovery_card_visible(c.user_id,c.id) AND a.status='pending' AND a.due_on<=$2::date) AS due_today_or_overdue,
      (SELECT count(*)::int FROM cards c WHERE c.user_id=$1 AND c.deleted_at IS NULL AND recovery_card_visible(c.user_id,c.id) AND (c.created_at AT TIME ZONE 'Asia/Shanghai')::date BETWEEN $3::date AND $4::date) AS new_this_week,
      (SELECT count(DISTINCT p.card_id)::int FROM progress p JOIN cards c ON c.id=p.card_id WHERE p.user_id=$1 AND c.deleted_at IS NULL AND recovery_card_visible(c.user_id,c.id) AND p.occurred_on BETWEEN $3::date AND $4::date) AS updated_this_week`,[userId,today,start,end]);
    const recent=await this.db.query(`SELECT p.id,p.card_id,p.occurred_on::text AS occurred_on,p.kind,p.stage,p.note,p.contact,p.communication,p.interview_round,p.feedback,p.result,p.created_at FROM progress p JOIN cards c ON c.id=p.card_id WHERE p.user_id=$1 AND c.deleted_at IS NULL AND recovery_card_visible(c.user_id,c.id) ORDER BY p.occurred_on DESC,p.created_at DESC,p.id DESC LIMIT 5`,[userId]);
    return {as_of_date:today,...counts.rows[0],recent_progress:recent.rows};
  }
}

@Controller()
export class ReadModelController{
  constructor(private readonly reads:ReadModelService,private readonly auth:AuthService){}
  @Get('cards') async cards(@Headers('authorization') authorization:string|undefined,@Query() query:Record<string,unknown>):Promise<Page>{const user=await this.auth.requireUser(authorization);return this.reads.cards(user.id,query);}
  @Get('me/dashboard') async dashboard(@Headers('authorization') authorization:string|undefined):Promise<Record<string,unknown>>{const user=await this.auth.requireUser(authorization);return this.reads.dashboard(user.id);}
  @Get('me/weekly-review') async weekly(@Headers('authorization') authorization:string|undefined,@Query('week_on') weekOn:string|undefined):Promise<Record<string,unknown>>{const user=await this.auth.requireUser(authorization);return this.reads.weekly(user.id,weekOn);}
}
