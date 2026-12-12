import { createHash } from 'node:crypto';
import { Body, ConflictException, Controller, Get, Headers, HttpCode, Injectable, NotFoundException, Param, Patch, Post, Query, UnprocessableEntityException } from '@nestjs/common';
import { PoolClient } from 'pg';
import { AuthService } from './auth';
import { Database } from './database';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const terminal = new Set(['offer','closed']);
type ActionRow = { id:string; user_id:string; card_id:string; content:string; due_on:string; status:string; version:number; completed_at:Date|null; ended_at:Date|null; end_reason:string|null; created_at:Date; updated_at:Date };
type Command = { content:string|null; due_on:string|null };
type Effect = { action:ActionRow|null; changed:boolean };
type ActionResult = { action:Record<string,unknown>; card_version:number; operation:{id:string;status:'completed';business_effective_at:string;resource_type:'action';resource_id:string;message:string} };
type OperationRow = { method:string;path:string;request_hash:string;condition_version:number|null;status:string;result:ActionResult|null };
const columns = `id,user_id,card_id,content,due_on::text AS due_on,status,version,completed_at,ended_at,end_reason,created_at,updated_at`;

function error(code:string,message:string):{code:string;message:string}{return {code,message};}
function invalid(message='Invalid action fields'):never{throw new UnprocessableEntityException(error('VALIDATION_FAILED',message));}
function validDate(value:unknown):value is string{
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
  const date=new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime())&&date.toISOString().slice(0,10)===value;
}
function version(header:string|undefined):number{
  const match=/^"([1-9][0-9]*)"$/.exec(header||'');
  if(!match||!Number.isSafeInteger(Number(match[1])))invalid('Quoted version required');
  return Number(match[1]);
}
function operationId(value:string|undefined):string{if(!value||!uuid.test(value))invalid('Operation-Id must be UUID');return value;}
function normalize(body:unknown):Command{
  if(!body||typeof body!=='object'||Array.isArray(body))invalid();
  const data=body as Record<string,unknown>;
  if(Object.keys(data).some(k=>!['content','due_on'].includes(k))||!Object.hasOwn(data,'content')||!Object.hasOwn(data,'due_on'))invalid();
  if((data.content===null)!==(data.due_on===null))throw new UnprocessableEntityException(error('ACTION_PAIR_REQUIRED','Content and due date must be paired'));
  if(data.content===null)return {content:null,due_on:null};
  if(typeof data.content!=='string'||!validDate(data.due_on))invalid();
  const content=data.content.trim();
  if(!content||[...content].length>500)invalid();
  return {content,due_on:data.due_on};
}
function hash(value:unknown):string{return createHash('sha256').update(JSON.stringify(value)).digest('hex');}

@Injectable()
export class ActionService{
  constructor(private readonly db:Database){}
  validateCommand(body:unknown):Command{return normalize(body);}
  isTerminal(status:string):boolean{return terminal.has(status);}
  async pending(client:PoolClient,userId:string,cardId:string):Promise<ActionRow|null>{
    const found=await client.query<ActionRow>(`SELECT ${columns} FROM actions WHERE user_id=$1 AND card_id=$2 AND status='pending' FOR UPDATE`,[userId,cardId]);
    return found.rows[0]||null;
  }
  private async event(client:PoolClient,userId:string,actionId:string,type:string,oldDue:string|null,newDue:string|null):Promise<void>{
    await client.query('INSERT INTO action_events(user_id,action_id,event_type,old_due_on,new_due_on) VALUES($1,$2,$3,$4,$5)',[userId,actionId,type,oldDue,newDue]);
  }
  private async endPending(client:PoolClient,userId:string,action:ActionRow,type:string,reason:string):Promise<ActionRow>{
    const ended=await client.query<ActionRow>(`UPDATE actions SET status='ended',version=version+1,ended_at=now(),end_reason=$2,updated_at=now() WHERE id=$1 RETURNING ${columns}`,[action.id,reason]);
    await this.event(client,userId,action.id,type,action.due_on,null);
    return ended.rows[0];
  }
  async terminalClose(client:PoolClient,userId:string,cardId:string):Promise<boolean>{
    const pending=await this.pending(client,userId,cardId);
    if(!pending)return false;
    await this.endPending(client,userId,pending,'card_terminal','卡片状态变化');
    return true;
  }
  async apply(client:PoolClient,userId:string,cardId:string,status:string,command:Command):Promise<Effect>{
    const pending=await this.pending(client,userId,cardId);
    if(command.content===null){
      if(!pending)return {action:null,changed:false};
      return {action:await this.endPending(client,userId,pending,'cleared','用户清除'),changed:true};
    }
    if(this.isTerminal(status))throw new ConflictException(error('ACTION_NOT_ALLOWED_IN_TERMINAL','Change card status before setting an action'));
    if(pending&&pending.content===command.content){
      if(pending.due_on===command.due_on)return {action:pending,changed:false};
      const changed=await client.query<ActionRow>(`UPDATE actions SET due_on=$2,version=version+1,updated_at=now() WHERE id=$1 RETURNING ${columns}`,[pending.id,command.due_on]);
      await this.event(client,userId,pending.id,'rescheduled',pending.due_on,command.due_on);
      return {action:changed.rows[0],changed:true};
    }
    if(pending)await this.endPending(client,userId,pending,'replaced','被新动作替换');
    const created=await client.query<ActionRow>(`INSERT INTO actions(user_id,card_id,content,due_on,status) VALUES($1,$2,$3,$4,'pending') RETURNING ${columns}`,[userId,cardId,command.content,command.due_on]);
    await this.event(client,userId,created.rows[0].id,'created',null,command.due_on);
    return {action:created.rows[0],changed:true};
  }
  private async visible(client:PoolClient,userId:string,cardId:string):Promise<{status:string;version:number}>{
    const found=await client.query<{status:string;version:number}>('SELECT status,version FROM cards WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL AND recovery_card_visible(cards.user_id,cards.id) FOR UPDATE',[cardId,userId]);
    if(!found.rowCount)throw new NotFoundException(error('RESOURCE_NOT_FOUND','Resource not found'));
    return found.rows[0];
  }
  private async reserve(client:PoolClient,userId:string,id:string,method:string,path:string,requestHash:string,cardVersion:number):Promise<ActionResult|null>{
    await client.query(`INSERT INTO operations(user_id,id,method,path,request_hash,condition_version,status) VALUES($1,$2,$3,$4,$5,$6,'processing') ON CONFLICT(user_id,id) DO NOTHING`,[userId,id,method,path,requestHash,cardVersion]);
    const found=await client.query<OperationRow>('SELECT method,path,request_hash,condition_version,status,result FROM operations WHERE user_id=$1 AND id=$2 FOR UPDATE',[userId,id]);
    const op=found.rows[0];
    if(op.method!==method||op.path!==path||op.request_hash!==requestHash||op.condition_version!==cardVersion)throw new ConflictException(error('OPERATION_ID_CONFLICT','Operation-Id already used'));
    return op.status==='completed'?op.result:null;
  }
  private async complete(client:PoolClient,userId:string,id:string,result:ActionResult):Promise<void>{
    await client.query("UPDATE operations SET status='completed',result=$3,updated_at=now() WHERE user_id=$1 AND id=$2",[userId,id,JSON.stringify(result)]);
  }
  private result(action:Record<string,unknown>,cardVersion:number,id:string):ActionResult{
    return {action,card_version:cardVersion,operation:{id,status:'completed',business_effective_at:new Date().toISOString(),resource_type:'action',resource_id:String(action.id),message:'已保存'}};
  }
  async present(client:PoolClient,userId:string,action:ActionRow):Promise<Record<string,unknown>>{
    const events=await client.query('SELECT id,action_id,event_type,old_due_on::text AS old_due_on,new_due_on::text AS new_due_on,occurred_at FROM action_events WHERE user_id=$1 AND action_id=$2 ORDER BY occurred_at,id',[userId,action.id]);
    const {user_id:_user,...visible}=action;void _user;
    return {...visible,events:events.rows};
  }
  async current(client:PoolClient,userId:string,cardId:string):Promise<Record<string,unknown>|null>{
    const pending=await this.pending(client,userId,cardId);
    return pending?this.present(client,userId,pending):null;
  }
  async command(userId:string,cardId:string,body:unknown,opHeader:string|undefined,matchHeader:string|undefined):Promise<ActionResult>{
    if(!uuid.test(cardId))throw new NotFoundException(error('RESOURCE_NOT_FOUND','Resource not found'));
    const id=operationId(opHeader),cardVersion=version(matchHeader),command=normalize(body),requestHash=hash(command);
    return this.db.transaction(async client=>{
      const replay=await this.reserve(client,userId,id,'POST',`/cards/${cardId}/actions`,requestHash,cardVersion);
      if(replay)return replay;
      const card=await this.visible(client,userId,cardId);
      if(card.version!==cardVersion)throw new ConflictException({...error('VERSION_CONFLICT','Card version changed'),current_card_version:card.version});
      const effect=await this.apply(client,userId,cardId,card.status,command);
      if(!effect.action)invalid('No pending action to clear');
      if(effect.changed)await client.query('UPDATE cards SET version=version+1,updated_at=now() WHERE id=$1',[cardId]);
      const result=this.result(await this.present(client,userId,effect.action),card.version+(effect.changed?1:0),id);
      await this.complete(client,userId,id,result);
      return result;
    });
  }
  async mutate(userId:string,actionId:string,kind:'reschedule'|'complete'|'end',body:unknown,opHeader:string|undefined,matchHeader:string|undefined,actionMatchHeader?:string):Promise<ActionResult>{
    if(!uuid.test(actionId))throw new NotFoundException(error('RESOURCE_NOT_FOUND','Resource not found'));
    const id=operationId(opHeader),cardVersion=version(matchHeader);
    let request:Record<string,unknown>={};
    if(kind==='reschedule'){
      if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).length!==1||!validDate((body as Record<string,unknown>).due_on))invalid();
      request={due_on:(body as Record<string,unknown>).due_on};
    }else if(kind==='end'){
      if(body!==undefined&&body!==null&&(typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>k!=='reason')))invalid();
      const reason=(body as {reason?:unknown}|undefined)?.reason;
      if(reason!==undefined&&(typeof reason!=='string'||[...reason].length>500))invalid();
      request=reason===undefined?{}:{reason};
    }
    const actionVersion=kind==='reschedule'?version(actionMatchHeader):null;
    const path=`/actions/${actionId}${kind==='complete'?'/complete':kind==='end'?'/end':''}`;
    const method=kind==='reschedule'?'PATCH':'POST';
    const requestHash=hash({request,action_version:actionVersion});
    return this.db.transaction(async client=>{
      const replay=await this.reserve(client,userId,id,method,path,requestHash,cardVersion);
      if(replay)return replay;
      const found=await client.query<ActionRow>(`SELECT ${columns} FROM actions WHERE id=$1 AND user_id=$2`,[actionId,userId]);
      if(!found.rowCount)throw new NotFoundException(error('RESOURCE_NOT_FOUND','Resource not found'));
      const old=found.rows[0];
      const card=await this.visible(client,userId,old.card_id);
      if(card.version!==cardVersion)throw new ConflictException({...error('VERSION_CONFLICT','Card version changed'),current_card_version:card.version});
      const current=await client.query<ActionRow>(`SELECT ${columns} FROM actions WHERE id=$1 FOR UPDATE`,[actionId]);
      const action=current.rows[0];
      if(action.status!=='pending')throw new ConflictException(error('VERSION_CONFLICT','Action is no longer pending'));
      if(kind==='reschedule'&&action.version!==actionVersion)throw new ConflictException(error('VERSION_CONFLICT','Action version changed'));
      if(kind==='reschedule'&&this.isTerminal(card.status))throw new ConflictException(error('ACTION_NOT_ALLOWED_IN_TERMINAL','Terminal card cannot reschedule'));
      let changed:ActionRow=action;
      let didChange=true;
      if(kind==='reschedule'){
        if(action.due_on===request.due_on)didChange=false;
        else{
          const row=await client.query<ActionRow>(`UPDATE actions SET due_on=$2,version=version+1,updated_at=now() WHERE id=$1 RETURNING ${columns}`,[actionId,request.due_on]);
          changed=row.rows[0];
          await this.event(client,userId,actionId,'rescheduled',action.due_on,String(request.due_on));
        }
      }else if(kind==='complete'){
        const row=await client.query<ActionRow>(`UPDATE actions SET status='completed',version=version+1,completed_at=now(),updated_at=now() WHERE id=$1 RETURNING ${columns}`,[actionId]);
        changed=row.rows[0];await this.event(client,userId,actionId,'completed',action.due_on,null);
      }else{
        const row=await client.query<ActionRow>(`UPDATE actions SET status='ended',version=version+1,ended_at=now(),end_reason=$2,updated_at=now() WHERE id=$1 RETURNING ${columns}`,[actionId,request.reason||'用户结束']);
        changed=row.rows[0];await this.event(client,userId,actionId,'ended',action.due_on,null);
      }
      if(didChange)await client.query('UPDATE cards SET version=version+1,updated_at=now() WHERE id=$1',[action.card_id]);
      const result=this.result(await this.present(client,userId,changed),card.version+(didChange?1:0),id);
      await this.complete(client,userId,id,result);
      return result;
    });
  }
  async history(userId:string,cardId:string):Promise<Record<string,unknown>[]>{
    if(!uuid.test(cardId))throw new NotFoundException(error('RESOURCE_NOT_FOUND','Resource not found'));
    return this.db.transaction(async client=>{
      const card=await client.query('SELECT 1 FROM cards WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL AND recovery_card_visible(cards.user_id,cards.id)',[cardId,userId]);
      if(!card.rowCount)throw new NotFoundException(error('RESOURCE_NOT_FOUND','Resource not found'));
      const actions=await client.query<ActionRow>(`SELECT ${columns} FROM actions WHERE user_id=$1 AND card_id=$2 ORDER BY created_at DESC,id DESC`,[userId,cardId]);
      const history:Record<string,unknown>[]=[];
      for(const action of actions.rows)history.push(await this.present(client,userId,action));
      return history;
    });
  }
  async pendingList(userId:string,due:string|undefined):Promise<Record<string,unknown>[]>{
    const filter=due||'all';
    if(!['all','today','overdue','future'].includes(filter))invalid('Invalid due filter');
    return this.db.transaction(async client=>{
      const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
      const condition=filter==='today'?'AND a.due_on=$2::date':filter==='overdue'?'AND a.due_on<$2::date':filter==='future'?'AND a.due_on>$2::date':'';
      const found=await client.query<ActionRow>(`SELECT a.id,a.user_id,a.card_id,a.content,a.due_on::text AS due_on,a.status,a.version,a.completed_at,a.ended_at,a.end_reason,a.created_at,a.updated_at FROM actions a JOIN cards c ON c.id=a.card_id WHERE a.user_id=$1 AND a.status='pending' AND c.deleted_at IS NULL AND recovery_card_visible(c.user_id,c.id) ${condition} ORDER BY a.due_on,a.id`,filter==='all'?[userId]:[userId,today]);
      const result:Record<string,unknown>[]=[];
      for(const action of found.rows)result.push(await this.present(client,userId,action));
      return result;
    });
  }
  async calendar(userId:string,from:string|undefined,to:string|undefined,limitValue:string|undefined,offsetValue:string|undefined):Promise<Record<string,unknown>>{
    if(!validDate(from)||!validDate(to)||from.startsWith('0000')||to.startsWith('0000'))invalid('Valid from and to dates required');
    const days=Math.round((Date.parse(`${to}T00:00:00Z`)-Date.parse(`${from}T00:00:00Z`))/86400000);
    if(days<0||days>41)invalid('Date range must contain at most 42 days');
    if((limitValue!==undefined&&!/^[0-9]+$/.test(limitValue))||(offsetValue!==undefined&&!/^[0-9]+$/.test(offsetValue)))invalid('Invalid pagination');
    const limit=limitValue===undefined?50:Number(limitValue),offset=offsetValue===undefined?0:Number(offsetValue);
    if(!Number.isSafeInteger(limit)||limit<1||limit>100||!Number.isSafeInteger(offset)||offset<0)invalid('Invalid pagination');
    return this.db.transaction(async client=>{
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const where=`FROM actions a JOIN cards c ON c.id=a.card_id WHERE a.user_id=$1 AND c.user_id=$1 AND a.due_on BETWEEN $2::date AND $3::date AND c.deleted_at IS NULL AND recovery_card_visible(c.user_id,c.id)`;
      const params=[userId,from,to];
      const dates=await client.query<{due_on:string}>(`SELECT DISTINCT a.due_on::text AS due_on ${where} ORDER BY due_on`,params);
      const count=await client.query<{total:number}>(`SELECT count(*)::int AS total ${where}`,params);
      const rows=await client.query<{id:string;card_id:string;card_title:string;content:string;due_on:string;status:string;completed_at:Date|null;ended_at:Date|null}>(`SELECT a.id,a.card_id,c.title AS card_title,a.content,a.due_on::text AS due_on,a.status,a.completed_at,a.ended_at ${where} ORDER BY a.due_on,a.id LIMIT $4 OFFSET $5`,[...params,limit,offset]);
      return {from,to,dates:dates.rows.map(row=>row.due_on),items:rows.rows,total:count.rows[0].total,limit,offset,has_more:offset+rows.rows.length<count.rows[0].total};
    });
  }
}

@Controller()
export class ActionController{
  constructor(private readonly actions:ActionService,private readonly auth:AuthService){}
  @Get('actions/calendar') async calendar(@Headers('authorization') auth:string|undefined,@Query('from') from:string|undefined,@Query('to') to:string|undefined,@Query('limit') limit:string|undefined,@Query('offset') offset:string|undefined):Promise<Record<string,unknown>>{const user=await this.auth.requireUser(auth);return this.actions.calendar(user.id,from,to,limit,offset);}
  @Get('cards/:card_id/actions') async history(@Headers('authorization') auth:string|undefined,@Param('card_id') cardId:string):Promise<Record<string,unknown>[]>{const user=await this.auth.requireUser(auth);return this.actions.history(user.id,cardId);}
  @Post('cards/:card_id/actions') @HttpCode(200) async command(@Headers('authorization') auth:string|undefined,@Param('card_id') cardId:string,@Headers('operation-id') op:string|undefined,@Headers('if-match') match:string|undefined,@Body() body:unknown):Promise<ActionResult>{const user=await this.auth.requireUser(auth);return this.actions.command(user.id,cardId,body,op,match);}
  @Get('actions') async pending(@Headers('authorization') auth:string|undefined,@Query('due') due:string|undefined):Promise<Record<string,unknown>[]>{const user=await this.auth.requireUser(auth);return this.actions.pendingList(user.id,due);}
  @Patch('actions/:action_id') async reschedule(@Headers('authorization') auth:string|undefined,@Param('action_id') actionId:string,@Headers('operation-id') op:string|undefined,@Headers('if-match') match:string|undefined,@Headers('if-match-action') actionMatch:string|undefined,@Body() body:unknown):Promise<ActionResult>{const user=await this.auth.requireUser(auth);return this.actions.mutate(user.id,actionId,'reschedule',body,op,match,actionMatch);}
  @Post('actions/:action_id/complete') @HttpCode(200) async complete(@Headers('authorization') auth:string|undefined,@Param('action_id') actionId:string,@Headers('operation-id') op:string|undefined,@Headers('if-match') match:string|undefined):Promise<ActionResult>{const user=await this.auth.requireUser(auth);return this.actions.mutate(user.id,actionId,'complete',undefined,op,match);}
  @Post('actions/:action_id/end') @HttpCode(200) async end(@Headers('authorization') auth:string|undefined,@Param('action_id') actionId:string,@Headers('operation-id') op:string|undefined,@Headers('if-match') match:string|undefined,@Body() body:unknown):Promise<ActionResult>{const user=await this.auth.requireUser(auth);return this.actions.mutate(user.id,actionId,'end',body,op,match);}
}
