import { createHash } from 'node:crypto';
import { Body, ConflictException, Controller, Headers, HttpCode, Injectable, Post, UnprocessableEntityException } from '@nestjs/common';
import { PoolClient } from 'pg';
import { AuthService } from './auth';
import { Database } from './database';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const kinds = ['life_plan','habit','weekly_learning','career_story','skill_goal'] as const;
type Kind = typeof kinds[number];
type DecisionAction = 'overwrite'|'create_new'|'skip';
type Decision = { index: number; action: DecisionAction };
type Item = { type: Kind; source_fingerprint: string; payload: Record<string, unknown>; client_id?: string; icon_defaulted?: boolean };
type Batch = { batch_id: string; items: Item[]; decisions: Decision[]; itemsHash: string; commitHash: string };
type DetailStatus = 'accepted'|'synced'|'conflict'|'duplicate'|'rejected';
type Detail = {
  index: number;
  type: Kind;
  status: DetailStatus;
  reason?: string;
  resource_id?: string;
  conflict_title?: string;
  skipped_days?: string[];
  icon_defaulted?: boolean;
};
type Preview = {
  batch_id: string;
  accepted: number;
  synced: number;
  conflict: number;
  duplicate: number;
  rejected: number;
  skipped: number;
  details: Detail[];
};
type Result = Preview & { status: 'completed' };
const planCats = new Set(['求职','学习','生活','运动']);
const storyCats = new Set(['项目经历','岗位经历','专业技能']);
const templates = new Set(['move','water','rest','outside']);
const habitIcons = new Set(['PlanFootprints','PlanDroplets','Moon','PlanSun','ToolHeart','Sprout','Coffee','Sparkles','BookOpen','Footprints']);
const decisionActions = new Set<DecisionAction>(['overwrite','create_new','skip']);

function fail(code:string,message:string){return {code,message};}
function invalid(message:string):never{throw new UnprocessableEntityException(fail('VALIDATION_FAILED',message));}
function mismatch():never{throw new ConflictException(fail('IMPORT_BATCH_MISMATCH','Import batch differs from its preview'));}
function opId(value:string|undefined):string{if(!value||!uuid.test(value))invalid('Operation-Id must be UUID');return value;}
function validDate(value:unknown):value is string{if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;const d=new Date(`${value}T00:00:00Z`);return !Number.isNaN(d.getTime())&&d.toISOString().slice(0,10)===value;}
function today():string{return new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());}
function monday(day:string):boolean{return new Intl.DateTimeFormat('en-US',{timeZone:'Asia/Shanghai',weekday:'short'}).format(new Date(`${day}T12:00:00+08:00`))==='Mon';}
function str(value:unknown,max:number,required:boolean,field:string):string|null{if(value==null){if(required)invalid(`Invalid ${field}`);return null;}if(typeof value!=='string'||[...value].length>max||(required&&!value.trim()))invalid(`Invalid ${field}`);return required?value.trim():value;}
function only(value:Record<string,unknown>,allowed:string[]):void{if(Object.keys(value).some(key=>!allowed.includes(key)))invalid('Unknown import field');}
function stable(value:unknown):string{if(Array.isArray(value))return `[${value.map(stable).join(',')}]`;if(value&&typeof value==='object')return `{${Object.keys(value).sort().map(key=>`${JSON.stringify(key)}:${stable((value as Record<string,unknown>)[key])}`).join(',')}}`;return JSON.stringify(value);}
function titleKey(kind:Kind,payload:Record<string,unknown>):string{
  if(kind==='life_plan')return `day:${payload.day}|title:${payload.title}`;
  if(kind==='weekly_learning')return `week:${payload.week_start}`;
  return `title:${payload.title}`;
}
function conflictLabel(kind:Kind,payload:Record<string,unknown>):string{
  if(kind==='life_plan')return `${payload.day} ${payload.title}`;
  if(kind==='weekly_learning')return String(payload.week_start);
  return String(payload.title);
}
function normalize(kind:Kind,p:Record<string,unknown>):Record<string,unknown>{
  if(kind==='life_plan'){
    only(p,['day','title','category','done','time','important']);
    if(!validDate(p.day)||!planCats.has(p.category as string)||typeof p.done!=='boolean')invalid('Invalid life plan');
    if(p.time!=null&&(typeof p.time!=='string'||!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(p.time)))invalid('Invalid time');
    if(p.important!==undefined&&typeof p.important!=='boolean')invalid('Invalid important');
    return {day:p.day,title:str(p.title,80,true,'title'),category:p.category,done:p.done,time:p.time??null,important:p.important===true};
  }
  if(kind==='habit'){
    only(p,['title','goal','template_id','checked_days','icon']);
    if(p.template_id!=null&&!templates.has(p.template_id as string))invalid('Invalid template_id');
    const days=p.checked_days??[];
    if(!Array.isArray(days)||days.length>10000||days.some(day=>!validDate(day)||day>today())||new Set(days).size!==days.length)invalid('Invalid checked_days');
    return {title:str(p.title,40,true,'title'),goal:str(p.goal,80,false,'goal'),template_id:p.template_id??null,checked_days:[...days].sort(),icon:typeof p.icon==='string'&&habitIcons.has(p.icon)?p.icon:'ToolHeart'};
  }
  if(kind==='weekly_learning'){
    only(p,['week_start','title','detail','target','completed']);
    if(!validDate(p.week_start)||!monday(p.week_start)||!Number.isInteger(p.target)||(p.target as number)<1||(p.target as number)>30)invalid('Invalid weekly learning');
    const completed=p.completed??0;if(!Number.isInteger(completed)||(completed as number)<0||(completed as number)>(p.target as number))invalid('Invalid completed');
    return {week_start:p.week_start,title:str(p.title,100,true,'title'),detail:str(p.detail,200,false,'detail'),target:p.target,completed};
  }
  if(kind==='career_story'){
    only(p,['title','category','situation','task','action','result']);if(!storyCats.has(p.category as string))invalid('Invalid category');
    return {title:str(p.title,150,true,'title'),category:p.category,situation:str(p.situation,5000,false,'situation'),task:str(p.task,5000,false,'task'),action:str(p.action,5000,true,'action'),result:str(p.result,5000,false,'result')};
  }
  only(p,['title','weekly','target','progress','outcome']);
  if(!Number.isInteger(p.target)||(p.target as number)<1||(p.target as number)>100)invalid('Invalid target');
  const progress=p.progress??0;if(!Number.isInteger(progress)||(progress as number)<0||(progress as number)>(p.target as number))invalid('Invalid progress');
  return {title:str(p.title,150,true,'title'),weekly:str(p.weekly,5000,true,'weekly'),target:p.target,progress,outcome:str(p.outcome,5000,false,'outcome')};
}
function parseDecisions(raw:unknown,itemCount:number):Decision[]{
  if(raw===undefined)return [];
  if(!Array.isArray(raw)||raw.length>itemCount)invalid('Invalid decisions');
  const seen=new Set<number>(),out:Decision[]=[];
  for(const entry of raw){
    if(!entry||typeof entry!=='object'||Array.isArray(entry))invalid('Invalid decision');
    const value=entry as Record<string,unknown>;only(value,['index','action']);
    if(!Number.isInteger(value.index)||(value.index as number)<0||(value.index as number)>=itemCount)invalid('Invalid decision index');
    if(typeof value.action!=='string'||!decisionActions.has(value.action as DecisionAction))invalid('Invalid decision action');
    if(seen.has(value.index as number))invalid('Duplicate decision index');
    seen.add(value.index as number);
    out.push({index:value.index as number,action:value.action as DecisionAction});
  }
  return out.sort((left,right)=>left.index-right.index);
}
function parse(body:unknown,allowDecisions:boolean):Batch{
  if(!body||typeof body!=='object'||Array.isArray(body))invalid('Invalid import body');
  const value=body as Record<string,unknown>;
  only(value,allowDecisions?['batch_id','items','decisions']:['batch_id','items']);
  if(typeof value.batch_id!=='string'||!uuid.test(value.batch_id)||!Array.isArray(value.items)||value.items.length>500)invalid('Invalid import batch');
  if(!allowDecisions&&'decisions' in value)invalid('Unknown import field');
  const items:Item[]=value.items.map((raw,index)=>{
    if(!raw||typeof raw!=='object'||Array.isArray(raw))invalid(`Invalid item ${index}`);
    const item=raw as Record<string,unknown>;only(item,['type','source_fingerprint','payload','client_id']);
    if(!kinds.includes(item.type as Kind)||typeof item.source_fingerprint!=='string'||item.source_fingerprint.length<8||item.source_fingerprint.length>128||!item.payload||typeof item.payload!=='object'||Array.isArray(item.payload))invalid(`Invalid item ${index}`);
    let client_id:string|undefined;
    if(item.client_id!==undefined){
      if(typeof item.client_id!=='string'||!item.client_id||item.client_id.length>128)invalid(`Invalid client_id ${index}`);
      client_id=item.client_id;
    }
    const iconDefaulted=item.type==='habit'&&!habitIcons.has((item.payload as Record<string,unknown>).icon as string);
    return {
      type:item.type as Kind,
      source_fingerprint:item.source_fingerprint,
      payload:normalize(item.type as Kind,item.payload as Record<string,unknown>),
      ...(client_id?{client_id}:{}),
      ...(item.type==='habit'?{icon_defaulted:iconDefaulted}:{}),
    };
  });
  const decisions=allowDecisions?parseDecisions(value.decisions,items.length):[];
  const batch_id=value.batch_id as string;
  const itemsHash=createHash('sha256').update(stable({batch_id,items:value.items})).digest('hex');
  const commitHash=createHash('sha256').update(stable({batch_id,items:value.items,decisions})).digest('hex');
  return {batch_id,items,decisions,itemsHash,commitHash};
}
function empty(batch_id:string):Preview{return {batch_id,accepted:0,synced:0,conflict:0,duplicate:0,rejected:0,skipped:0,details:[]};}
function add(summary:Preview,detail:Detail):void{
  summary.details.push(detail);
  if(detail.status==='accepted')summary.accepted++;
  else if(detail.status==='synced')summary.synced++;
  else if(detail.status==='conflict')summary.conflict++;
  else if(detail.status==='duplicate')summary.duplicate++;
  else summary.rejected++;
  summary.skipped+=detail.skipped_days?.length??0;
}

@Injectable()
export class LifeImportService{
  constructor(private readonly db:Database){}
  private async reserve(client:PoolClient,userId:string,id:string,path:string,hash:string):Promise<unknown|null>{
    await client.query("INSERT INTO operations(user_id,id,method,path,request_hash,status) VALUES($1,$2,'POST',$3,$4,'processing') ON CONFLICT(user_id,id) DO NOTHING",[userId,id,path,hash]);
    const found=await client.query<{method:string;path:string;request_hash:string;result:unknown}>('SELECT method,path,request_hash,result FROM operations WHERE user_id=$1 AND id=$2 FOR UPDATE',[userId,id]);
    const row=found.rows[0];if(row.method!=='POST'||row.path!==path||row.request_hash!==hash)throw new ConflictException(fail('OPERATION_ID_CONFLICT','Operation-Id already used'));
    return row.result;
  }
  private async complete(client:PoolClient,userId:string,id:string,result:unknown):Promise<void>{await client.query("UPDATE operations SET status='completed',result=$3,updated_at=now() WHERE user_id=$1 AND id=$2",[userId,id,JSON.stringify(result)]);}
  private async findByClientId(client:PoolClient,userId:string,item:Item):Promise<string|null>{
    if(!item.client_id)return null;
    if(item.type==='weekly_learning'){
      if(!validDate(item.client_id))return null;
      const found=await client.query<{week_start:string}>('SELECT week_start::text AS week_start FROM weekly_learning WHERE user_id=$1 AND week_start=$2::date',[userId,item.client_id]);
      return found.rowCount?found.rows[0].week_start:null;
    }
    if(!uuid.test(item.client_id))return null;
    const table=item.type==='life_plan'?'life_plans':item.type==='habit'?'habits':item.type==='career_story'?'career_stories':'skill_goals';
    const found=await client.query<{id:string}>(`SELECT id::text AS id FROM ${table} WHERE user_id=$1 AND id=$2::uuid AND deleted_at IS NULL`,[userId,item.client_id]);
    return found.rowCount?found.rows[0].id:null;
  }
  private async findByTitle(client:PoolClient,userId:string,item:Item):Promise<{id:string;title:string}|null>{
    const p=item.payload;
    if(item.type==='life_plan'){
      const found=await client.query<{id:string;title:string}>('SELECT id::text AS id,title FROM life_plans WHERE user_id=$1 AND deleted_at IS NULL AND day=$2::date AND title=$3 LIMIT 1',[userId,p.day,p.title]);
      return found.rowCount?found.rows[0]:null;
    }
    if(item.type==='habit'){
      const found=await client.query<{id:string;title:string}>('SELECT id::text AS id,title FROM habits WHERE user_id=$1 AND deleted_at IS NULL AND btrim(title)=$2 LIMIT 1',[userId,p.title]);
      return found.rowCount?found.rows[0]:null;
    }
    if(item.type==='weekly_learning'){
      const found=await client.query<{week_start:string;title:string}>('SELECT week_start::text AS week_start,title FROM weekly_learning WHERE user_id=$1 AND week_start=$2::date',[userId,p.week_start]);
      return found.rowCount?{id:found.rows[0].week_start,title:found.rows[0].title}:null;
    }
    if(item.type==='career_story'){
      const found=await client.query<{id:string;title:string}>('SELECT id::text AS id,title FROM career_stories WHERE user_id=$1 AND deleted_at IS NULL AND title=$2 LIMIT 1',[userId,p.title]);
      return found.rowCount?found.rows[0]:null;
    }
    const found=await client.query<{id:string;title:string}>('SELECT id::text AS id,title FROM skill_goals WHERE user_id=$1 AND deleted_at IS NULL AND title=$2 LIMIT 1',[userId,p.title]);
    return found.rowCount?found.rows[0]:null;
  }
  private async resourceAlive(client:PoolClient,userId:string,kind:Kind,resourceId:string):Promise<boolean>{
    if(kind==='weekly_learning'){
      return Boolean((await client.query('SELECT 1 FROM weekly_learning WHERE user_id=$1 AND week_start=$2::date',[userId,resourceId])).rowCount);
    }
    const table=kind==='life_plan'?'life_plans':kind==='habit'?'habits':kind==='career_story'?'career_stories':'skill_goals';
    return Boolean((await client.query(`SELECT 1 FROM ${table} WHERE user_id=$1 AND id=$2::uuid AND deleted_at IS NULL`,[userId,resourceId])).rowCount);
  }
  private async decide(
    client:PoolClient,
    userId:string,
    item:Item,
    seen:Set<string>,
    titleSeen:Set<string>,
    counts:Map<string,number>,
    habits:Set<string>,
    weeks:Set<string>,
    write:boolean,
  ):Promise<Detail>{
    const skipped_days:string[]=[];
    const basic={index:-1,type:item.type,skipped_days,...(item.icon_defaulted?{icon_defaulted:true}:{})};
    const source=`${item.type}:${item.source_fingerprint}`;
    if(seen.has(source))return {...basic,status:'duplicate',reason:'SOURCE_REPEATED_IN_BATCH'};
    seen.add(source);

    const key=`${item.type}:${titleKey(item.type,item.payload)}`;
    const byId=await this.findByClientId(client,userId,item);
    if(byId){
      titleSeen.add(key);
      if(item.type==='habit')habits.add(item.payload.title as string);
      if(item.type==='weekly_learning')weeks.add(item.payload.week_start as string);
      return {...basic,status:'synced',reason:'CLIENT_ID_MATCH',resource_id:byId};
    }

    const known=await client.query<{resource_id:string}>('SELECT resource_id FROM life_import_sources WHERE user_id=$1 AND record_type=$2 AND source_fingerprint=$3',[userId,item.type,item.source_fingerprint]);
    if(known.rowCount){
      const resourceId=known.rows[0].resource_id;
      if(await this.resourceAlive(client,userId,item.type,resourceId)){
        titleSeen.add(key);
        if(item.type==='habit')habits.add(item.payload.title as string);
        if(item.type==='weekly_learning')weeks.add(item.payload.week_start as string);
        return {...basic,status:'synced',reason:'SOURCE_ALREADY_IMPORTED',resource_id:resourceId};
      }
    }

    const titled=await this.findByTitle(client,userId,item);
    if(titled||titleSeen.has(key)){
      if(titleSeen.has(key)&&!titled)return {...basic,status:'duplicate',reason:'TITLE_REPEATED_IN_BATCH'};
      titleSeen.add(key);
      if(item.type==='habit')habits.add(item.payload.title as string);
      if(item.type==='weekly_learning')weeks.add(item.payload.week_start as string);
      return {
        ...basic,
        status:'conflict',
        reason:'TITLE_MATCH_ID_MISMATCH',
        resource_id:titled?.id,
        conflict_title:conflictLabel(item.type,item.payload),
      };
    }

    if(item.type==='habit'){
      const count=await client.query<{n:number}>('SELECT count(*)::int AS n FROM habits WHERE user_id=$1 AND deleted_at IS NULL',[userId]);
      if(count.rows[0].n+(write?0:habits.size)>=100)return {...basic,status:'rejected',reason:'HABIT_LIMIT_EXCEEDED'};
      habits.add(item.payload.title as string);
    }
    if(item.type==='weekly_learning')weeks.add(item.payload.week_start as string);
    if(item.type==='life_plan'&&item.payload.important===true){
      const day=item.payload.day as string;
      let count=counts.get(day);
      if(count===undefined){const found=await client.query<{n:number}>('SELECT count(*)::int AS n FROM life_plans WHERE user_id=$1 AND day=$2::date AND important AND deleted_at IS NULL',[userId,day]);count=found.rows[0].n;}
      if(count>=3)return {...basic,status:'rejected',reason:'IMPORTANT_LIMIT_EXCEEDED'};
      counts.set(day,count+1);
    }
    titleSeen.add(key);
    return {...basic,status:'accepted'};
  }
  private async insert(client:PoolClient,userId:string,item:Item):Promise<string>{
    const p=item.payload;
    if(item.type==='life_plan'){const row=await client.query<{id:string}>('INSERT INTO life_plans(user_id,day,title,category,done,time,important) VALUES($1,$2::date,$3,$4,$5,$6::time,$7) RETURNING id',[userId,p.day,p.title,p.category,p.done,p.time,p.important]);return row.rows[0].id;}
    if(item.type==='habit'){
      const days=p.checked_days as string[];
      const row=await client.query<{id:string}>('INSERT INTO habits(user_id,title,goal,template_id,icon,last_checked_day) VALUES($1,$2,$3,$4,$5,$6::date) RETURNING id',[userId,p.title,p.goal,p.template_id,p.icon,days.at(-1)??null]);
      for(const day of days)await client.query('INSERT INTO habit_checks(habit_id,user_id,day) VALUES($1,$2,$3::date) ON CONFLICT DO NOTHING',[row.rows[0].id,userId,day]);
      return row.rows[0].id;
    }
    if(item.type==='weekly_learning'){await client.query('INSERT INTO weekly_learning(user_id,week_start,title,detail,target,completed) VALUES($1,$2::date,$3,$4,$5,$6)',[userId,p.week_start,p.title,p.detail,p.target,p.completed]);return p.week_start as string;}
    if(item.type==='career_story'){const row=await client.query<{id:string}>('INSERT INTO career_stories(user_id,title,category,situation,task,action,result) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id',[userId,p.title,p.category,p.situation,p.task,p.action,p.result]);return row.rows[0].id;}
    const row=await client.query<{id:string}>('INSERT INTO skill_goals(user_id,title,weekly,target,progress,outcome) VALUES($1,$2,$3,$4,$5,$6) RETURNING id',[userId,p.title,p.weekly,p.target,p.progress,p.outcome]);return row.rows[0].id;
  }
  private async update(client:PoolClient,userId:string,item:Item,resourceId:string):Promise<string>{
    const p=item.payload;
    if(item.type==='life_plan'){
      const row=await client.query<{id:string}>('UPDATE life_plans SET day=$3::date,title=$4,category=$5,done=$6,time=$7::time,important=$8,version=version+1,updated_at=now() WHERE id=$1::uuid AND user_id=$2 AND deleted_at IS NULL RETURNING id',[resourceId,userId,p.day,p.title,p.category,p.done,p.time,p.important]);
      if(!row.rowCount)invalid('Conflict target missing');
      return row.rows[0].id;
    }
    if(item.type==='habit'){
      const days=p.checked_days as string[];
      const row=await client.query<{id:string}>('UPDATE habits SET title=$3,goal=$4,template_id=$5,icon=$6,version=version+1,updated_at=now() WHERE id=$1::uuid AND user_id=$2 AND deleted_at IS NULL RETURNING id',[resourceId,userId,p.title,p.goal,p.template_id,p.icon]);
      if(!row.rowCount)invalid('Conflict target missing');
      for(const day of days)await client.query('INSERT INTO habit_checks(habit_id,user_id,day) VALUES($1::uuid,$2,$3::date) ON CONFLICT (habit_id,day) DO NOTHING',[resourceId,userId,day]);
      await client.query('UPDATE habits SET last_checked_day=(SELECT max(day) FROM habit_checks WHERE habit_id=$1::uuid AND user_id=$2) WHERE id=$1::uuid AND user_id=$2',[resourceId,userId]);
      return row.rows[0].id;
    }
    if(item.type==='weekly_learning'){
      const row=await client.query<{week_start:string}>('UPDATE weekly_learning SET title=$3,detail=$4,target=$5,completed=$6,version=version+1,updated_at=now() WHERE user_id=$1 AND week_start=$2::date RETURNING week_start::text AS week_start',[userId,resourceId,p.title,p.detail,p.target,p.completed]);
      if(!row.rowCount)invalid('Conflict target missing');
      return row.rows[0].week_start;
    }
    if(item.type==='career_story'){
      const row=await client.query<{id:string}>('UPDATE career_stories SET title=$3,category=$4,situation=$5,task=$6,action=$7,result=$8,version=version+1,updated_at=now() WHERE id=$1::uuid AND user_id=$2 AND deleted_at IS NULL RETURNING id',[resourceId,userId,p.title,p.category,p.situation,p.task,p.action,p.result]);
      if(!row.rowCount)invalid('Conflict target missing');
      return row.rows[0].id;
    }
    const row=await client.query<{id:string}>('UPDATE skill_goals SET title=$3,weekly=$4,target=$5,progress=$6,outcome=$7,version=version+1,updated_at=now() WHERE id=$1::uuid AND user_id=$2 AND deleted_at IS NULL RETURNING id',[resourceId,userId,p.title,p.weekly,p.target,p.progress,p.outcome]);
    if(!row.rowCount)invalid('Conflict target missing');
    return row.rows[0].id;
  }
  private async rememberSource(client:PoolClient,userId:string,item:Item,resourceId:string,batchId:string):Promise<void>{
    await client.query(
      `INSERT INTO life_import_sources(user_id,record_type,source_fingerprint,resource_id,batch_id)
       VALUES($1,$2,$3,$4,$5)
       ON CONFLICT(user_id,record_type,source_fingerprint) DO UPDATE SET resource_id=EXCLUDED.resource_id,batch_id=EXCLUDED.batch_id`,
      [userId,item.type,item.source_fingerprint,resourceId,batchId],
    );
  }
  private async summarize(client:PoolClient,userId:string,batch:Batch,write:boolean):Promise<Preview>{
    const result=empty(batch.batch_id);
    const seen=new Set<string>(),titleSeen=new Set<string>(),counts=new Map<string,number>(),habits=new Set<string>(),weeks=new Set<string>();
    const decisionMap=new Map(batch.decisions.map(entry=>[entry.index,entry.action]));
    for(const [index,item] of batch.items.entries()){
      let detail=await this.decide(client,userId,item,seen,titleSeen,counts,habits,weeks,write);
      detail.index=index;
      if(detail.status==='conflict'){
        const action=decisionMap.get(index);
        if(write){
          if(!action)invalid('Conflict decisions required');
          if(action==='skip')detail={...detail,status:'duplicate',reason:'CONFLICT_SKIPPED'};
          else if(action==='overwrite'){
            if(!detail.resource_id)invalid('Conflict target missing');
            detail.resource_id=await this.update(client,userId,item,detail.resource_id);
            await this.rememberSource(client,userId,item,detail.resource_id,batch.batch_id);
            detail={...detail,status:'synced',reason:'TITLE_OVERWRITE'};
          }else{
            if(item.type==='habit')throw new ConflictException(fail('HABIT_TITLE_CONFLICT','已有同名习惯，请修改标题或合并打卡记录'));
            if(item.type==='weekly_learning')detail={...detail,status:'rejected',reason:'WEEK_ALREADY_EXISTS'};
            else{
              detail.resource_id=await this.insert(client,userId,item);
              await this.rememberSource(client,userId,item,detail.resource_id,batch.batch_id);
              detail={...detail,status:'accepted',reason:'TITLE_CREATE_NEW'};
            }
          }
        }
      }else if(write&&detail.status==='accepted'){
        detail.resource_id=await this.insert(client,userId,item);
        await this.rememberSource(client,userId,item,detail.resource_id,batch.batch_id);
      }else if(write&&detail.status==='synced'&&detail.resource_id){
        detail.resource_id=await this.update(client,userId,item,detail.resource_id);
        await this.rememberSource(client,userId,item,detail.resource_id,batch.batch_id);
      }
      add(result,detail);
    }
    if(write){
      const unresolved=result.details.some(detail=>detail.status==='conflict');
      if(unresolved)invalid('Conflict decisions required');
    }else{
      for(const decision of batch.decisions){
        if(result.details[decision.index]?.status!=='conflict')invalid('Decision target is not a conflict');
      }
    }
    return result;
  }
  async preview(userId:string,body:unknown,operationId:string|undefined):Promise<Preview>{
    const id=opId(operationId),batch=parse(body,false);
    return this.db.transaction(async client=>{
      const replay=await this.reserve(client,userId,id,'/me/life-imports/preview',batch.itemsHash);if(replay)return replay as Preview;
      const inserted=await client.query('INSERT INTO life_import_batches(user_id,batch_id,request_hash,preview) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING batch_id',[userId,batch.batch_id,batch.itemsHash,JSON.stringify(empty(batch.batch_id))]);
      const found=await client.query<{request_hash:string;preview:Preview}>('SELECT request_hash,preview FROM life_import_batches WHERE user_id=$1 AND batch_id=$2 FOR UPDATE',[userId,batch.batch_id]);
      if(found.rows[0].request_hash!==batch.itemsHash)mismatch();
      const result=inserted.rowCount?await this.summarize(client,userId,batch,false):found.rows[0].preview;
      if(inserted.rowCount)await client.query('UPDATE life_import_batches SET preview=$3 WHERE user_id=$1 AND batch_id=$2',[userId,batch.batch_id,JSON.stringify(result)]);
      await this.complete(client,userId,id,result);return result;
    });
  }
  async commit(userId:string,body:unknown,operationId:string|undefined):Promise<Result>{
    const id=opId(operationId),batch=parse(body,true);
    try{return await this.db.transaction(async client=>{
      const replay=await this.reserve(client,userId,id,'/me/life-imports',batch.commitHash);if(replay)return replay as Result;
      await client.query('SELECT id FROM users WHERE id=$1 FOR UPDATE',[userId]);
      const found=await client.query<{request_hash:string;preview:Preview;result:Result|null}>('SELECT request_hash,preview,result FROM life_import_batches WHERE user_id=$1 AND batch_id=$2 FOR UPDATE',[userId,batch.batch_id]);
      if(!found.rowCount||found.rows[0].request_hash!==batch.itemsHash)mismatch();
      const preview=found.rows[0].preview;
      const conflictIndexes=new Set((preview?.details||[]).filter(detail=>detail.status==='conflict').map(detail=>detail.index));
      const decisionIndexes=new Set(batch.decisions.map(entry=>entry.index));
      if(conflictIndexes.size!==decisionIndexes.size||[...conflictIndexes].some(index=>!decisionIndexes.has(index)))invalid('Conflict decisions required');
      const result:Result=found.rows[0].result??{...(await this.summarize(client,userId,batch,true)),status:'completed'};
      if(!found.rows[0].result)await client.query('UPDATE life_import_batches SET result=$3,committed_at=now() WHERE user_id=$1 AND batch_id=$2',[userId,batch.batch_id,JSON.stringify(result)]);
      await this.complete(client,userId,id,result);return result;
    });}catch(error){
      if(error&&typeof error==='object'&&'code' in error&&error.code==='23505'&&'constraint' in error&&error.constraint==='habits_user_active_title_unique')throw new ConflictException(fail('HABIT_TITLE_CONFLICT','已有同名习惯，请重新预览后合并打卡记录'));
      throw error;
    }
  }
}

@Controller()
export class LifeImportController{
  constructor(private readonly imports:LifeImportService,private readonly auth:AuthService){}
  @Post('me/life-imports/preview') @HttpCode(200)
  async preview(@Headers('authorization') auth:string|undefined,@Headers('operation-id') op:string|undefined,@Body() body:unknown){return this.imports.preview((await this.auth.requireUser(auth)).id,body,op);}
  @Post('me/life-imports') @HttpCode(200)
  async commit(@Headers('authorization') auth:string|undefined,@Headers('operation-id') op:string|undefined,@Body() body:unknown){return this.imports.commit((await this.auth.requireUser(auth)).id,body,op);}
}
