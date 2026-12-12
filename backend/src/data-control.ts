import { createHash, randomUUID } from 'node:crypto';
import { ConflictException, Controller, Delete, Get, GoneException, Headers, HttpCode, Injectable, NotFoundException, Param, Post, Res, ServiceUnavailableException, UnprocessableEntityException } from '@nestjs/common';
import { PoolClient } from 'pg';
import { AuthService } from './auth';
import { avatarReviewView, AvatarReviewService } from './avatar-review';
import { Database } from './database';
import { ActionSnapshot, DeletionEventWriter, DeletionPayload, EventKeys, IndependentEventStore } from './deletion-events';

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const EMPTY_HASH=createHash('sha256').update('').digest('hex');
type CardRow={id:string;user_id:string;version:number;deleted_at:Date|null;user_discarded_at:Date|null};
type OpRow={method:string;path:string;request_hash:string;condition_version:number|null;status:string;result:Record<string,unknown>|null;created_at:Date;updated_at:Date};
type EventRow={id:string;event_type:string;operation_id:string;deleted_at:Date|null;restore_expires_at:Date|null;delivered_at:Date|null;occurred_at:Date};
function fail(code:string,message:string){return {code,message};}
function notFound():never{throw new NotFoundException(fail('RESOURCE_NOT_FOUND','Resource not found'));}
function invalid(message:string):never{throw new UnprocessableEntityException(fail('VALIDATION_FAILED',message));}
function version(header:string|undefined):number{const match=/^"([1-9][0-9]*)"$/.exec(header||'');if(!match||!Number.isSafeInteger(Number(match[1])))invalid('If-Match must be a quoted card version');return Number(match[1]);}
function operationId(header:string|undefined):string{if(!header||!uuid.test(header))invalid('Operation-Id must be UUID');return header;}
function enabled():void{if(process.env.NODE_ENV==='production'&&process.env.DELETE_PRODUCTION_ENABLED!=='true')throw new ServiceUnavailableException(fail('DATA_CONTROL_DISABLED','Deletion is disabled'));}
function iso(value:Date|null):string|null{return value?value.toISOString():null;}

@Injectable()
export class DataControlService {
  constructor(private readonly db:Database){}
  private async eventStore():Promise<IndependentEventStore>{
    try{const store=new IndependentEventStore();if(await store.available())return store;await store.close();}catch{/* safe failure */}
    throw new ServiceUnavailableException(fail('EVENT_STORE_UNAVAILABLE','Deletion event store unavailable'));
  }
  async recoveryState(client:PoolClient,userId:string,cardId:string):Promise<{card:unknown;progress:unknown[];status_events:unknown[];actions:unknown[];action_events:unknown[]}> {
    const card=await client.query(`SELECT id,user_id,title,source,company,role,url,discovered_on::text AS discovered_on,applied_on::text AS applied_on,location,salary,resume_version,material,note,status,version,deleted_at FROM cards WHERE id=$1 AND user_id=$2`,[cardId,userId]);
    const progress=await client.query('SELECT id,card_id,occurred_on::text,kind,stage,note,contact,communication,interview_round,feedback,result FROM progress WHERE card_id=$1 AND user_id=$2 ORDER BY id',[cardId,userId]);
    const status=await client.query('SELECT id,card_id,from_status,to_status,source FROM card_status_events WHERE card_id=$1 AND user_id=$2 ORDER BY id',[cardId,userId]);
    const actions=await client.query('SELECT id,card_id,content,due_on::text,status,version,completed_at,ended_at,end_reason FROM actions WHERE card_id=$1 AND user_id=$2 ORDER BY id',[cardId,userId]);
    const events=await client.query('SELECT e.id,e.action_id,e.event_type,e.old_due_on::text,e.new_due_on::text,e.occurred_at FROM action_events e JOIN actions a ON a.id=e.action_id WHERE a.card_id=$1 AND e.user_id=$2 ORDER BY e.id',[cardId,userId]);
    return {card:card.rows[0],progress:progress.rows,status_events:status.rows,actions:actions.rows,action_events:events.rows};
  }
  private counts(state:Awaited<ReturnType<DataControlService['recoveryState']>>){return {progress:state.progress.length,status_events:state.status_events.length,actions:state.actions.length,action_events:state.action_events.length};}
  private async reserve(client:PoolClient,userId:string,id:string,method:string,path:string,cardVersion:number):Promise<OpRow>{
    await client.query("INSERT INTO operations(user_id,id,method,path,request_hash,condition_version,status) VALUES($1,$2,$3,$4,$5,$6,'processing') ON CONFLICT(user_id,id) DO NOTHING",[userId,id,method,path,EMPTY_HASH,cardVersion]);
    const found=await client.query<OpRow>('SELECT method,path,request_hash,condition_version,status,result,created_at,updated_at FROM operations WHERE user_id=$1 AND id=$2 FOR UPDATE',[userId,id]);
    const row=found.rows[0];
    if(row.method!==method||row.path!==path||row.request_hash!==EMPTY_HASH||row.condition_version!==cardVersion)throw new ConflictException(fail('OPERATION_ID_CONFLICT','Operation-Id already used'));
    return row;
  }
  private async eventFor(client:PoolClient,userId:string,opId:string):Promise<EventRow|null>{
    const found=await client.query<EventRow>('SELECT e.id,e.event_type,e.operation_id,e.deleted_at,e.restore_expires_at,e.occurred_at,o.delivered_at FROM deletion_events e JOIN outbox o ON o.event_id=e.id WHERE e.user_id=$1 AND e.operation_id=$2 ORDER BY e.created_at DESC LIMIT 1',[userId,opId]);
    return found.rows[0]||null;
  }
  private async result(client:PoolClient,userId:string,id:string):Promise<Record<string,unknown>>{
    const op=await client.query<OpRow & { avatar_review:boolean }>(`SELECT o.method,o.path,o.request_hash,o.condition_version,o.status,o.result,o.created_at,o.updated_at,
      EXISTS(SELECT 1 FROM avatar_reviews r WHERE r.user_id=o.user_id AND r.operation_id=o.id) AS avatar_review
      FROM operations o WHERE o.user_id=$1 AND o.id=$2`,[userId,id]);
    if(!op.rowCount)notFound();
    if(op.rows[0].avatar_review)return avatarReviewView(userId,id,op.rows[0]);
    const event=await this.eventFor(client,userId,id);
    if(!event){
      const row=op.rows[0],result=row.result||{};
      if(row.path.endsWith('/disputes')||row.path.endsWith('/supporting-materials')){
        const caseId=(result.case as {id?:string}|undefined)?.id;
        if(!caseId||!uuid.test(caseId))notFound();
        const eventType=row.path.endsWith('/supporting-materials')?'supporting_material_submitted':'dispute_opened';
        const blocked=await client.query<{recovery_blocked:boolean}>('SELECT recovery_blocked FROM recovery_cases WHERE id=$1 AND user_id=$2',[caseId,userId]);
        if(!blocked.rowCount)notFound();
        if(blocked.rows[0].recovery_blocked&&eventType==='dispute_opened')return {id,status:'recovery_blocked',business_effective_at:(result.operation as {business_effective_at?:string}|undefined)?.business_effective_at||row.updated_at.toISOString(),resource_type:'recovery_case',resource_id:caseId,message:'异议原说明待人工核查',result:{id:caseId,status:'disputed',summary:'异议已记录，原补充说明在本次恢复中不可用，可补交支持材料',recovery_blocked:true,body_recovered:false}};
        const copy=await client.query<{delivered_at:Date|null}>(`SELECT o.delivered_at FROM recovery_case_events e JOIN recovery_case_outbox o ON o.event_id=e.id
          WHERE e.case_id=$1 AND e.event_type=$2 ORDER BY e.case_version DESC LIMIT 1`,[caseId,eventType]);
        if(!copy.rowCount)notFound();
        const status=copy.rows[0].delivered_at?'completed':Date.now()-row.created_at.getTime()>300000?'attention_required':'processing';
        const done=eventType==='supporting_material_submitted'?'支持材料已确认':'异议已确认';
        const pending=eventType==='supporting_material_submitted'?'支持材料安全事件确认中':'异议安全事件确认中';
        return {id,status,business_effective_at:(result.operation as {business_effective_at?:string}|undefined)?.business_effective_at||row.updated_at.toISOString(),resource_type:'recovery_case',resource_id:caseId,message:status==='completed'?done:pending,result:status==='completed'?result.case:null};
      }
      const nested=result.operation;
      if(nested&&typeof nested==='object'&&!Array.isArray(nested)){
        const operation=nested as Record<string,unknown>;
        const affected=(result.card as {id?:unknown}|undefined)?.id||(result.progress as {card_id?:unknown}|undefined)?.card_id||(result.action as {card_id?:unknown}|undefined)?.card_id;
        if(typeof affected==='string'&&uuid.test(affected)){
          const visible=await client.query<{visible:boolean}>('SELECT recovery_card_visible($1::uuid,$2::uuid) AS visible',[userId,affected]);
          if(!visible.rows[0].visible)return {...operation,status:'recovery_blocked',message:'数据正在隔离核查',result:null};
        }
        const businessResult={...result};delete businessResult.operation;
        return {...operation,result:businessResult};
      }
      if(row.path==='/me'||row.path==='/me/display-name'||row.path==='/me/avatar'){
        return {id,status:row.status,business_effective_at:row.updated_at.toISOString(),resource_type:'profile',resource_id:userId,message:'已保存',result:{id:userId,display_name:result.display_name,avatar_url:result.avatar_url ?? null}};
      }
      if(row.path==='/me/account'){
        return {id,status:row.status,business_effective_at:row.updated_at.toISOString(),resource_type:'account',resource_id:userId,message:'账号已注销',result:{id:userId,cancelled:true}};
      }
      if(row.path==='/me/life-imports'||row.path==='/me/life-imports/preview'){
        const batchId=result.batch_id;
        if(typeof batchId!=='string'||!uuid.test(batchId))notFound();
        return {id,status:row.status,business_effective_at:row.updated_at.toISOString(),resource_type:'life_import',resource_id:batchId,message:'导入批次已处理',result};
      }
      if(row.path==='/exports/cards'||row.path==='/exports/life-records'){
        const exportId=result.export_id;
        if(typeof exportId!=='string'||!uuid.test(exportId))notFound();
        const exportRow=await client.query<{id:string;created_at:Date;expires_at:Date;file_deleted_at:Date|null}>('SELECT id,created_at,expires_at,file_deleted_at FROM exports WHERE id=$1 AND user_id=$2',[exportId,userId]);
        if(!exportRow.rowCount)notFound();
        const item=exportRow.rows[0];
        const invalidated=await client.query('SELECT 1 FROM recovery_quarantines WHERE user_id=$1 AND created_at>=$2 LIMIT 1',[userId,item.created_at]);
        const available=item.file_deleted_at===null&&!invalidated.rowCount&&item.expires_at.getTime()>Date.now();
        return {id,status:row.status,business_effective_at:row.updated_at.toISOString(),resource_type:row.path==='/exports/life-records'?'life_export':'export',resource_id:item.id,message:available?'已生成导出任务':'导出任务已失效',result:{export_id:item.id,...(available?{download_url:`/exports/${item.id}/download`}:{}),created_at:item.created_at.toISOString(),expires_at:item.expires_at.toISOString(),file_available:available}};
      }
      const life=await client.query<{resource_type:string;resource_id:string;occurred_at:Date;delivered_at:Date|null}>(
        `SELECT e.resource_type,e.resource_id,e.occurred_at,o.delivered_at FROM life_deletion_events e JOIN life_outbox o ON o.event_id=e.id
         WHERE e.user_id=$1 AND e.operation_id=$2 ORDER BY e.created_at DESC LIMIT 1`,[userId,id]);
      if(life.rowCount){
        const item=life.rows[0];
        const status=item.delivered_at?'completed':Date.now()-row.created_at.getTime()>300000?'attention_required':'processing';
        if(status!==row.status)await client.query('UPDATE operations SET status=$3,updated_at=now() WHERE user_id=$1 AND id=$2',[userId,id,status]);
        return {id,status,business_effective_at:item.occurred_at.toISOString(),resource_type:item.resource_type,resource_id:item.resource_id,restore_expires_at:null,message:status==='completed'?'安全事件已确认':'安全记录确认中（无自助恢复）',result:status==='completed'?{deleted:true}:null};
      }
      notFound();
    }
    const cardId=(op.rows[0].result as {resource_id?:string}|null)?.resource_id;
    const quarantined=cardId?!(await client.query<{visible:boolean}>('SELECT recovery_card_visible($1::uuid,$2::uuid) AS visible',[userId,cardId])).rows[0].visible:false;
    const status=quarantined?'recovery_blocked':event.delivered_at?'completed':Date.now()-op.rows[0].created_at.getTime()>300000?'attention_required':'processing';
    if(status!==op.rows[0].status)await client.query('UPDATE operations SET status=$3,updated_at=now() WHERE user_id=$1 AND id=$2',[userId,id,status]);
    const hold=cardId?await client.query<{effective_expires_at:Date}>('SELECT effective_expires_at FROM recovery_holds WHERE card_id=$1 AND hold_ended_at IS NOT NULL',[cardId]):null;
    const expires=hold?.rows[0]?.effective_expires_at||event.restore_expires_at;
    const discarded=event.event_type==='user_discarded';
    const doneMessage=discarded?'已不可自助恢复':status==='completed'?'安全事件已确认':'安全记录确认中';
    return {id,status,business_effective_at:event.occurred_at.toISOString(),resource_type:'card',resource_id:cardId,deleted_at:iso(event.deleted_at),restore_expires_at:iso(expires),message:status==='recovery_blocked'?'数据正在隔离核查':status==='completed'?doneMessage:'安全记录确认中',result:discarded?{discarded:true,deleted_at:iso(event.deleted_at),restore_expires_at:iso(expires)}:{deleted_at:iso(event.deleted_at),restore_expires_at:iso(expires)}};
  }
  async operation(userId:string,id:string):Promise<Record<string,unknown>>{if(!uuid.test(id))notFound();return this.db.transaction(client=>this.result(client,userId,id));}
  async preview(userId:string,id:string):Promise<Record<string,unknown>>{
    if(!uuid.test(id))notFound();
    return this.db.transaction(async client=>{
      const card=await client.query<CardRow>('SELECT id,user_id,version,deleted_at,user_discarded_at FROM cards WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL AND recovery_card_visible(cards.user_id,cards.id)',[id,userId]);
      if(!card.rowCount)notFound();
      const state=await this.recoveryState(client,userId,id);
      return {card_id:id,card_version:card.rows[0].version,progress_count:state.progress.length,action_count:state.actions.length};
    });
  }
  async deleted(userId:string):Promise<Record<string,unknown>[]> {
    const found=await this.db.query<{id:string;title:string;version:number;deleted_at:Date;effective_expires_at:Date|null;quarantined:boolean;progress_count:number;action_count:number;delivered_at:Date|null;event_created_at:Date|null}>(`
      SELECT c.id,c.title,c.version,c.deleted_at,h.effective_expires_at,NOT recovery_card_visible(c.user_id,c.id) AS quarantined,
        (SELECT count(*)::int FROM progress p WHERE p.card_id=c.id AND p.user_id=$1) AS progress_count,
        (SELECT count(*)::int FROM actions a WHERE a.card_id=c.id AND a.user_id=$1) AS action_count,
        latest.delivered_at,latest.event_created_at
      FROM cards c LEFT JOIN recovery_holds h ON h.card_id=c.id LEFT JOIN LATERAL (
        SELECT o.delivered_at,e.created_at AS event_created_at FROM deletion_events e JOIN outbox o ON o.event_id=e.id
        WHERE e.card_id=c.id AND e.user_id=$1 ORDER BY e.created_at DESC LIMIT 1
      ) latest ON true
      WHERE c.user_id=$1 AND c.deleted_at IS NOT NULL AND c.user_discarded_at IS NULL ORDER BY c.deleted_at DESC,c.id DESC LIMIT 100`,[userId]);
    return found.rows.map(row=>({id:row.id,title:row.quarantined?'隔离核查中':row.title,version:row.version,deleted_at:row.deleted_at.toISOString(),restore_expires_at:(row.effective_expires_at||new Date(row.deleted_at.getTime()+30*86400000)).toISOString(),progress_count:row.quarantined?0:row.progress_count,action_count:row.quarantined?0:row.action_count,operation_status:row.quarantined?'recovery_blocked':row.event_created_at?(row.delivered_at?'completed':Date.now()-row.event_created_at.getTime()>300000?'attention_required':'processing'):'recovery_blocked'}));
  }
  async purgeExpiredOne():Promise<{processed:boolean;card_id?:string;operation_id?:string}> {
    if(process.env.NODE_ENV==='production'&&process.env.CLEANUP_PRODUCTION_ENABLED!=='true')throw new ServiceUnavailableException(fail('DATA_CONTROL_DISABLED','Physical cleanup is disabled'));
    const store=await this.eventStore();
    const testClock=process.env.NODE_ENV==='test'&&process.env.PURGE_TEST_NOW?process.env.PURGE_TEST_NOW:null;
    try{return await this.db.transaction(async client=>{
      const found=await client.query<CardRow>(`SELECT c.id,c.user_id,c.version,c.deleted_at FROM cards c
        WHERE c.deleted_at IS NOT NULL AND COALESCE((SELECT h.effective_expires_at FROM recovery_holds h WHERE h.card_id=c.id),c.deleted_at+interval '720 hours')<=COALESCE($1::timestamptz,now())
          AND EXISTS (SELECT 1 FROM deletion_events e JOIN outbox o ON o.event_id=e.id WHERE e.card_id=c.id AND e.event_type='deleted' AND o.delivered_at IS NOT NULL)
          AND NOT EXISTS (SELECT 1 FROM deletion_events e JOIN outbox o ON o.event_id=e.id WHERE e.card_id=c.id AND o.delivered_at IS NULL)
          AND (recovery_card_visible(c.user_id,c.id) OR EXISTS (
            SELECT 1 FROM recovery_cases rc WHERE rc.user_id=c.user_id AND rc.card_id=c.id AND rc.status='closed' AND rc.recovery_blocked=false
              AND rc.cleanup_after<=COALESCE($1::timestamptz,now())
              AND NOT EXISTS (SELECT 1 FROM recovery_case_events ce JOIN recovery_case_outbox co ON co.event_id=ce.id
                WHERE ce.case_id=rc.id AND co.delivered_at IS NULL)))
          AND NOT EXISTS (SELECT 1 FROM recovery_holds h WHERE h.card_id=c.id AND h.hold_ended_at IS NULL)
        ORDER BY c.deleted_at,c.id LIMIT 1 FOR UPDATE OF c SKIP LOCKED`,[testClock]);
      if(!found.rowCount)return {processed:false};
      const card=found.rows[0],keys=new EventKeys(),writer=new DeletionEventWriter(keys);
      const before=await this.recoveryState(client,card.user_id,card.id);
      const opId=randomUUID(),eventId=randomUUID(),occurredAt=new Date().toISOString();
      await client.query('DELETE FROM action_events WHERE action_id IN (SELECT id FROM actions WHERE card_id=$1)',[card.id]);
      await client.query('DELETE FROM actions WHERE card_id=$1',[card.id]);
      await client.query('DELETE FROM progress WHERE card_id=$1',[card.id]);
      await client.query('DELETE FROM card_status_events WHERE card_id=$1',[card.id]);
      await client.query('DELETE FROM cards WHERE id=$1 AND user_id=$2',[card.id,card.user_id]);
      if(process.env.NODE_ENV==='test'&&process.env.PURGE_TEST_FAIL_AFTER_DELETE==='true')throw new Error('PURGE_TEST_INJECTED_FAILURE');
      const payload:DeletionPayload={id:eventId,schema_version:1,user_id:card.user_id,card_id:card.id,event_type:'purged',occurred_at:occurredAt,operation_id:opId,card_version:card.version+1,deleted_at:iso(card.deleted_at),restore_expires_at:card.deleted_at?new Date(card.deleted_at.getTime()+30*86400000).toISOString():null,request_hash:EMPTY_HASH,affected_action_snapshot:[],history_counts:{before:this.counts(before),after:{progress:0,status_events:0,actions:0,action_events:0}},pre_state_fingerprint:keys.fingerprint(before),post_state_fingerprint:keys.fingerprint({purged:true}),integrity_key_version:keys.activeVersion,operation_result:{status:'processing',resource_id:card.id,restore_expires_at:card.deleted_at?new Date(card.deleted_at.getTime()+30*86400000).toISOString():null}};
      await writer.record(client,payload);
      await client.query("INSERT INTO operations(user_id,id,method,path,request_hash,condition_version,status,result) VALUES($1,$2,'SYSTEM_PURGE',$3,$4,$5,'processing',$6)",[card.user_id,opId,`/cards/${card.id}/purge`,EMPTY_HASH,card.version,JSON.stringify({resource_id:card.id,event_id:eventId})]);
      return {processed:true,card_id:card.id,operation_id:opId};
    });}finally{await store.close();}
  }
  async change(userId:string,id:string,kind:'delete'|'restore',opHeader:string|undefined,matchHeader:string|undefined):Promise<Record<string,unknown>>{
    enabled();if(!uuid.test(id))notFound();
    const opId=operationId(opHeader),seen=version(matchHeader),method=kind==='delete'?'DELETE':'POST',path=kind==='delete'?`/cards/${id}`:`/cards/${id}/restore`;
    const existing=await this.db.query<OpRow>('SELECT method,path,request_hash,condition_version,status,result,created_at,updated_at FROM operations WHERE user_id=$1 AND id=$2',[userId,opId]);
    if(existing.rowCount){const old=existing.rows[0];if(old.method!==method||old.path!==path||old.request_hash!==EMPTY_HASH||old.condition_version!==seen)throw new ConflictException(fail('OPERATION_ID_CONFLICT','Operation-Id already used'));return this.operation(userId,opId);}
    const store=await this.eventStore();
    try{return await this.db.transaction(async client=>{
      const op=await this.reserve(client,userId,opId,method,path,seen);
      if(op.result)return this.result(client,userId,opId);
      const visibility=await client.query<{visible:boolean}>('SELECT recovery_card_visible($1::uuid,$2::uuid) AS visible',[userId,id]);
      if(!visibility.rows[0].visible)throw new ConflictException(fail('RECOVERY_BLOCKED','Card is under recovery review'));
      const found=await client.query<CardRow>('SELECT id,user_id,version,deleted_at,user_discarded_at FROM cards WHERE id=$1 AND user_id=$2 AND recovery_card_visible(cards.user_id,cards.id) FOR UPDATE',[id,userId]);
      if(!found.rowCount)notFound();
      const card=found.rows[0];
      const previous=await client.query<EventRow>(`SELECT e.id,e.event_type,e.operation_id,e.deleted_at,e.restore_expires_at,e.occurred_at,o.delivered_at FROM deletion_events e JOIN outbox o ON o.event_id=e.id WHERE e.user_id=$1 AND e.card_id=$2 ORDER BY e.created_at DESC LIMIT 1`,[userId,id]);
      if(kind==='delete'&&card.deleted_at)throw new ConflictException(fail('CARD_ALREADY_DELETED','Card already deleted'));
      if(kind==='restore'&&!card.deleted_at)throw new ConflictException(fail('CARD_NOT_DELETED','Card is not deleted'));
      // Discarded cards must never restore, even while the discard safety event is still confirming.
      if(kind==='restore'&&card.user_discarded_at)throw new ConflictException(fail('CARD_DISCARDED','Card was permanently discarded and cannot be restored'));
      if(previous.rowCount&&!previous.rows[0].delivered_at)throw new ConflictException(fail('EVENT_CONFIRMATION_PENDING','Previous safety event is not confirmed'));
      let effectiveDeadline:Date|null=null;
      if(kind==='restore'){
        const hold=await client.query<{effective_expires_at:Date;hold_ended_at:Date|null}>('SELECT effective_expires_at,hold_ended_at FROM recovery_holds WHERE card_id=$1',[id]);
        if(hold.rows[0]&&!hold.rows[0].hold_ended_at)throw new ConflictException(fail('RECOVERY_BLOCKED','Recovery verification is pending'));
        effectiveDeadline=hold.rows[0]?.effective_expires_at||null;
        const deadline=effectiveDeadline?.getTime()??card.deleted_at!.getTime()+30*86400000;
        if(deadline<=Date.now())throw new GoneException(fail('RESTORE_EXPIRED','Restore period expired'));
      }
      if(card.version!==seen)throw new ConflictException({...fail('VERSION_CONFLICT','Card version changed'),current_card_version:card.version});
      const keys=new EventKeys(),writer=new DeletionEventWriter(keys);
      const before=await this.recoveryState(client,userId,id),snapshot:ActionSnapshot[]=[];
      if(kind==='delete'){
        const pending=await client.query<{id:string;due_on:string}>("SELECT id,due_on::text FROM actions WHERE card_id=$1 AND user_id=$2 AND status='pending' FOR UPDATE",[id,userId]);
        for(const action of pending.rows){
          const changed=await client.query<{ended_at:Date}>("UPDATE actions SET status='ended',version=version+1,ended_at=now(),end_reason='卡片删除',updated_at=now() WHERE id=$1 RETURNING ended_at",[action.id]);
          const event=await client.query<{id:string;occurred_at:Date}>("INSERT INTO action_events(user_id,action_id,event_type,old_due_on) VALUES($1,$2,'ended',$3) RETURNING id,occurred_at",[userId,action.id,action.due_on]);
          snapshot.push({action_id:action.id,ended_at:changed.rows[0].ended_at.toISOString(),reason:'卡片删除',event:{id:event.rows[0].id,action_id:action.id,event_type:'ended',old_due_on:action.due_on,new_due_on:null,occurred_at:event.rows[0].occurred_at.toISOString()}});
        }
      }
      const updated=await client.query<{version:number;deleted_at:Date|null}>(kind==='delete'
        ?'UPDATE cards SET deleted_at=now(),version=version+1,updated_at=now() WHERE id=$1 RETURNING version,deleted_at'
        :'UPDATE cards SET deleted_at=NULL,user_discarded_at=NULL,user_discard_operation_id=NULL,version=version+1,updated_at=now() WHERE id=$1 RETURNING version,deleted_at',[id]);
      const deletedAt=kind==='delete'?updated.rows[0].deleted_at:card.deleted_at;
      const expires=deletedAt?(kind==='restore'&&effectiveDeadline?effectiveDeadline:new Date(deletedAt.getTime()+30*86400000)):null;
      const after=await this.recoveryState(client,userId,id),eventId=randomUUID(),occurredAt=new Date().toISOString();
      const payload:DeletionPayload={id:eventId,schema_version:1,user_id:userId,card_id:id,event_type:kind==='delete'?'deleted':'restored',occurred_at:occurredAt,operation_id:opId,card_version:updated.rows[0].version,deleted_at:iso(deletedAt),restore_expires_at:iso(expires),request_hash:EMPTY_HASH,affected_action_snapshot:snapshot,history_counts:{before:this.counts(before),after:this.counts(after)},pre_state_fingerprint:keys.fingerprint(before),post_state_fingerprint:keys.fingerprint(after),integrity_key_version:keys.activeVersion,operation_result:{status:'processing',resource_id:id,restore_expires_at:iso(expires)}};
      await writer.record(client,payload);
      await client.query('UPDATE operations SET result=$3,updated_at=now(),retain_until=greatest(retain_until,now()+interval \'45 days\') WHERE user_id=$1 AND id=$2',[userId,opId,JSON.stringify({resource_id:id,event_id:eventId})]);
      return {id:opId,status:'processing',resource_type:'card',resource_id:id,deleted_at:iso(deletedAt),restore_expires_at:iso(expires),message:'安全记录确认中'};
    });}finally{await store.close();}
  }
  async discard(userId:string,id:string,opHeader:string|undefined,matchHeader:string|undefined):Promise<Record<string,unknown>>{
    enabled();if(!uuid.test(id))notFound();
    const opId=operationId(opHeader),seen=version(matchHeader),method='DELETE',path=`/cards/${id}/discard`;
    const existing=await this.db.query<OpRow>('SELECT method,path,request_hash,condition_version,status,result,created_at,updated_at FROM operations WHERE user_id=$1 AND id=$2',[userId,opId]);
    if(existing.rowCount){const old=existing.rows[0];if(old.method!==method||old.path!==path||old.request_hash!==EMPTY_HASH||old.condition_version!==seen)throw new ConflictException(fail('OPERATION_ID_CONFLICT','Operation-Id already used'));return this.operation(userId,opId);}
    const store=await this.eventStore();
    try{return await this.db.transaction(async client=>{
      const op=await this.reserve(client,userId,opId,method,path,seen);
      if(op.result)return this.result(client,userId,opId);
      const visibility=await client.query<{visible:boolean}>('SELECT recovery_card_visible($1::uuid,$2::uuid) AS visible',[userId,id]);
      if(!visibility.rows[0].visible)throw new ConflictException(fail('RECOVERY_BLOCKED','Card is under recovery review'));
      const found=await client.query<CardRow>('SELECT id,user_id,version,deleted_at,user_discarded_at FROM cards WHERE id=$1 AND user_id=$2 AND recovery_card_visible(cards.user_id,cards.id) FOR UPDATE',[id,userId]);
      if(!found.rowCount)notFound();
      const card=found.rows[0];
      if(!card.deleted_at)throw new ConflictException(fail('CARD_NOT_DELETED','Card is not deleted'));
      if(card.user_discarded_at)throw new ConflictException(fail('CARD_ALREADY_DISCARDED','Card already discarded'));
      const previous=await client.query<EventRow>(`SELECT e.id,e.event_type,e.operation_id,e.deleted_at,e.restore_expires_at,e.occurred_at,o.delivered_at FROM deletion_events e JOIN outbox o ON o.event_id=e.id WHERE e.user_id=$1 AND e.card_id=$2 ORDER BY e.created_at DESC LIMIT 1`,[userId,id]);
      if(previous.rowCount&&!previous.rows[0].delivered_at)throw new ConflictException(fail('EVENT_CONFIRMATION_PENDING','Previous safety event is not confirmed'));
      if(card.version!==seen)throw new ConflictException({...fail('VERSION_CONFLICT','Card version changed'),current_card_version:card.version});
      const keys=new EventKeys(),writer=new DeletionEventWriter(keys);
      const before=await this.recoveryState(client,userId,id);
      const updated=await client.query<{version:number;deleted_at:Date;user_discarded_at:Date}>(
        'UPDATE cards SET user_discarded_at=now(),user_discard_operation_id=$2,version=version+1,updated_at=now() WHERE id=$1 RETURNING version,deleted_at,user_discarded_at',
        [id,opId]);
      const deletedAt=updated.rows[0].deleted_at;
      const hold=await client.query<{effective_expires_at:Date}>('SELECT effective_expires_at FROM recovery_holds WHERE card_id=$1 AND hold_ended_at IS NOT NULL',[id]);
      const expires=hold.rows[0]?.effective_expires_at||new Date(deletedAt.getTime()+30*86400000);
      const after=await this.recoveryState(client,userId,id),eventId=randomUUID(),occurredAt=new Date().toISOString();
      const payload:DeletionPayload={id:eventId,schema_version:1,user_id:userId,card_id:id,event_type:'user_discarded',occurred_at:occurredAt,operation_id:opId,card_version:updated.rows[0].version,deleted_at:iso(deletedAt),restore_expires_at:iso(expires),request_hash:EMPTY_HASH,affected_action_snapshot:[],history_counts:{before:this.counts(before),after:this.counts(after)},pre_state_fingerprint:keys.fingerprint(before),post_state_fingerprint:keys.fingerprint({user_discarded:true,history:this.counts(after)}),integrity_key_version:keys.activeVersion,operation_result:{status:'processing',resource_id:id,restore_expires_at:iso(expires)}};
      await writer.record(client,payload);
      await client.query('UPDATE operations SET result=$3,updated_at=now(),retain_until=greatest(retain_until,now()+interval \'45 days\') WHERE user_id=$1 AND id=$2',[userId,opId,JSON.stringify({resource_id:id,event_id:eventId})]);
      return {id:opId,status:'processing',resource_type:'card',resource_id:id,deleted_at:iso(deletedAt),restore_expires_at:iso(expires),message:'安全记录确认中',result:{discarded:true,deleted_at:iso(deletedAt),restore_expires_at:iso(expires)}};
    });}finally{await store.close();}
  }
}

@Controller()
export class DataControlController {
  constructor(private readonly data:DataControlService,private readonly auth:AuthService,private readonly avatarReviews:AvatarReviewService){}
  @Get('cards/:card_id/deletion-preview') async preview(@Headers('authorization') auth:string|undefined,@Param('card_id') id:string){const user=await this.auth.requireUser(auth);return this.data.preview(user.id,id);}
  @Get('me/deleted-cards') async deleted(@Headers('authorization') auth:string|undefined){const user=await this.auth.requireUser(auth);return this.data.deleted(user.id);}
  @Delete('cards/:card_id/discard') @HttpCode(202) async discard(@Headers('authorization') auth:string|undefined,@Param('card_id') id:string,@Headers('operation-id') op:string|undefined,@Headers('if-match') match:string|undefined,@Res({passthrough:true}) response:{setHeader(name:string,value:string):void}){const user=await this.auth.requireUser(auth);const result=await this.data.discard(user.id,id,op,match);response.setHeader('Location',`/v1/operations/${op}`);return result;}
  @Delete('cards/:card_id') @HttpCode(202) async remove(@Headers('authorization') auth:string|undefined,@Param('card_id') id:string,@Headers('operation-id') op:string|undefined,@Headers('if-match') match:string|undefined,@Res({passthrough:true}) response:{setHeader(name:string,value:string):void}){const user=await this.auth.requireUser(auth);const result=await this.data.change(user.id,id,'delete',op,match);response.setHeader('Location',`/v1/operations/${op}`);return result;}
  @Post('cards/:card_id/restore') @HttpCode(202) async restore(@Headers('authorization') auth:string|undefined,@Param('card_id') id:string,@Headers('operation-id') op:string|undefined,@Headers('if-match') match:string|undefined,@Res({passthrough:true}) response:{setHeader(name:string,value:string):void}){const user=await this.auth.requireUser(auth);const result=await this.data.change(user.id,id,'restore',op,match);response.setHeader('Location',`/v1/operations/${op}`);return result;}
  @Get('operations/:operation_id')
  async operation(@Headers('authorization') auth: string | undefined, @Param('operation_id') id: string) {
    const user = await this.auth.requireUser(auth);
    const result = await this.data.operation(user.id, id);
    if (result.operation_kind === 'avatar_review' && result.status === 'processing') {
      return (await this.avatarReviews.operation(user.id, id)) ?? result;
    }
    return result;
  }
}
