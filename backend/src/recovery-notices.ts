import { createHash, randomUUID } from 'node:crypto';
import { Body, ConflictException, Controller, Get, Headers, Injectable, NotFoundException, Param, Post, UnprocessableEntityException, GoneException, Res, ServiceUnavailableException } from '@nestjs/common';
import { PoolClient } from 'pg';
import { AuthService } from './auth';
import { CaseEventKeys, CaseEventPayload, CaseEventWriter, CaseEventReplicator, IndependentCaseEventStore } from './case-events';
import { Database } from './database';

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type CaseRow={id:string;user_id:string;card_id:string;status:string;version:number;reason:string;original_expires_at:Date|null;cleanup_after:Date|null;next_deadline_at:Date|null;evidence_extension_used:boolean;recovery_blocked:boolean};
function fail(code:string,message:string){return {code,message};}
function notFound():never{throw new NotFoundException(fail('RESOURCE_NOT_FOUND','Resource not found'));}
function validId(value:string):void{if(!uuid.test(value))notFound();}

@Injectable()
export class RecoveryNoticeService{
  constructor(private readonly db:Database){}
  async notices(userId:string):Promise<Record<string,unknown>[]>{
    const rows=await this.db.query<{id:string;case_id:string;notice_type:string;created_at:Date;read_at:Date|null;summary:string}>(`SELECT n.id,n.case_id,n.notice_type,n.created_at,n.read_at,n.summary FROM account_notices n
      WHERE n.user_id=$1 AND EXISTS (SELECT 1 FROM recovery_case_events e JOIN recovery_case_outbox o ON o.event_id=e.id
        WHERE e.case_id=n.case_id AND e.event_type='notice_written' AND e.payload->>'notice_id'=n.id::text AND o.delivered_at IS NOT NULL)
      ORDER BY n.created_at DESC,n.id DESC LIMIT 100`,[userId]);
    return rows.rows.map(row=>({id:row.id,case_id:row.case_id,notice_type:row.notice_type,created_at:row.created_at.toISOString(),read_at:row.read_at?.toISOString()||null,message:row.summary}));
  }
  async case(userId:string,id:string):Promise<Record<string,unknown>>{
    validId(id);
    const found=await this.db.query<CaseRow&{dispute_deadline_at:Date|null;effective_expires_at:Date|null}>(`SELECT c.*,h.dispute_deadline_at,h.effective_expires_at FROM recovery_cases c LEFT JOIN recovery_holds h ON h.case_id=c.id WHERE c.id=$1 AND c.user_id=$2`,[id,userId]);
    if(!found.rowCount)notFound();
    const pending=await this.db.query('SELECT 1 FROM recovery_case_events e JOIN recovery_case_outbox o ON o.event_id=e.id WHERE e.case_id=$1 AND o.delivered_at IS NULL LIMIT 1',[id]);
    if(pending.rowCount)return {id,status:'investigating',summary:'案件安全事件确认中',recovery_blocked:false,body_recovered:true,dispute_deadline_at:null,effective_restore_expires_at:null};
    const body=await this.db.query<{body_recovered:boolean}>('SELECT body_recovered FROM recovery_disputes WHERE case_id=$1 ORDER BY submitted_at DESC LIMIT 1',[id]);
    return this.present(found.rows[0],body.rows[0]?.body_recovered??true);
  }
  private present(row:CaseRow&{dispute_deadline_at?:Date|null;effective_expires_at?:Date|null},bodyRecovered=true):Record<string,unknown>{
    const summary=row.recovery_blocked?'异议已记录，原补充说明在本次恢复中不可用，可补交支持材料并由人工核查':row.status==='recovered'?'恢复核验完成':row.status==='unrecoverable'?'部分记录暂无法完整恢复，可在期限内提出一次异议':row.status==='disputed'?'异议已提交，正在复核':row.status==='escalated'?'异议已升级复核':row.status==='closed'?'案件已结案':'数据正在隔离核查';
    const disputeDeadline=row.status==='unrecoverable'?row.cleanup_after:row.dispute_deadline_at??row.next_deadline_at;
    return {id:row.id,status:row.status,summary,recovery_blocked:row.recovery_blocked,body_recovered:bodyRecovered,dispute_deadline_at:disputeDeadline?.toISOString()||null,effective_restore_expires_at:row.effective_expires_at?.toISOString()||null};
  }
  private payload(row:CaseRow,eventType:CaseEventPayload['event_type'],now:Date,noticeId:string|null,deadline:Date|null,cleanup:Date|null,caseStatus:string,metadata:{operationId?:string;requestHash?:string;disputeId?:string;noticeType?:string}={}):CaseEventPayload{
    return {id:randomUUID(),schema_version:3,case_id:row.id,case_version:row.version,user_id:row.user_id,card_id:row.card_id,event_type:eventType,occurred_at:now.toISOString(),hold_started_at:null,hold_ended_at:null,original_expires_at:row.original_expires_at?.toISOString()||null,effective_expires_at:null,notice_id:noticeId,integrity_key_version:new CaseEventKeys().activeVersion,dispute_deadline_at:deadline?.toISOString()||null,cleanup_after:cleanup?.toISOString()||null,case_status:caseStatus,operation_id:metadata.operationId||null,operation_request_hash:metadata.requestHash||null,dispute_id:metadata.disputeId||null,notice_type:metadata.noticeType||null};
  }
  private async record(client:PoolClient,row:CaseRow,eventType:CaseEventPayload['event_type'],now:Date,noticeId:string|null,deadline:Date|null,cleanup:Date|null,caseStatus:string,metadata:{operationId?:string;requestHash?:string;disputeId?:string;noticeType?:string}={}):Promise<void>{
    await new CaseEventWriter(new CaseEventKeys()).record(client,this.payload(row,eventType,now,noticeId,deadline,cleanup,caseStatus,metadata));
  }
  async markUnrecoverable(caseId:string,actor:string,reason:string):Promise<Record<string,unknown>>{
    validId(caseId);if(!actor||!reason)throw new Error('RECOVERY_DECISION_INPUT_INVALID');
    return this.db.transaction(async client=>{
      const found=await client.query<CaseRow>('SELECT * FROM recovery_cases WHERE id=$1 FOR UPDATE',[caseId]);if(!found.rowCount)notFound();
      const row=found.rows[0];if(row.status!=='investigating')throw new Error('RECOVERY_CASE_NOT_INVESTIGATING');
      const q=await client.query('SELECT 1 FROM recovery_quarantines WHERE case_id=$1 AND resolved_at IS NULL',[caseId]);if(!q.rowCount)throw new Error('RECOVERY_QUARANTINE_REQUIRED');
      const pending=await client.query('SELECT 1 FROM recovery_case_outbox o JOIN recovery_case_events e ON e.id=o.event_id WHERE e.case_id=$1 AND o.delivered_at IS NULL LIMIT 1',[caseId]);if(pending.rowCount)throw new Error('RECOVERY_CASE_EVENT_PENDING');
      const now=new Date(),noticeId=randomUUID(),cleanup=new Date(Math.max(row.original_expires_at?.getTime()||0,now.getTime()+7*86400000));
      await client.query('INSERT INTO account_notices(id,user_id,case_id,notice_type,created_at,summary) VALUES($1,$2,$3,$4,$5,$6)',[noticeId,row.user_id,caseId,'unrecoverable',now.toISOString(),'部分记录暂时无法完整恢复，可在期限内提出一次异议。']);
      await client.query("UPDATE recovery_cases SET status='unrecoverable',version=version+2,decision_at=$2,cleanup_after=$3,updated_at=$2 WHERE id=$1",[caseId,now.toISOString(),cleanup.toISOString()]);
      await client.query("UPDATE recovery_holds SET hold_ended_at=$2,resolution='unrecoverable',notice_at=$2,cleanup_after=$3 WHERE case_id=$1 AND hold_ended_at IS NULL",[caseId,now.toISOString(),cleanup.toISOString()]);
      await client.query('INSERT INTO recovery_decision_audit(case_id,decision,actor,reason,decided_at) VALUES($1,$2,$3,$4,$5)',[caseId,'unrecoverable',actor,reason,now.toISOString()]);
      await this.record(client,{...row,version:row.version+1},'case_decided',now,null,null,cleanup,'unrecoverable');
      await this.record(client,{...row,version:row.version+2},'notice_written',now,noticeId,null,cleanup,'unrecoverable',{noticeType:'unrecoverable'});
      return this.present({...row,status:'unrecoverable',version:row.version+2,cleanup_after:cleanup});
    });
  }
  async dispute(userId:string,caseId:string,body:unknown,operationId:string|undefined):Promise<{httpStatus:200|202;body:Record<string,unknown>}>{
    validId(caseId);
    if(!operationId||!uuid.test(operationId))throw new UnprocessableEntityException(fail('VALIDATION_FAILED','Operation-Id must be UUID'));
    if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).length!==1||typeof (body as {reason?:unknown}).reason!=='string')throw new UnprocessableEntityException(fail('VALIDATION_FAILED','Invalid dispute'));
    const reason=(body as {reason:string}).reason.trim();if(!reason||[...reason].length>2000)throw new UnprocessableEntityException(fail('VALIDATION_FAILED','Invalid dispute'));
    const path=`/me/recovery-cases/${caseId}/disputes`,hash=createHash('sha256').update(JSON.stringify({reason})).digest('hex');
    const owned=await this.db.query('SELECT 1 FROM recovery_cases WHERE id=$1 AND user_id=$2',[caseId,userId]);if(!owned.rowCount)notFound();
    const prior=await this.db.query('SELECT 1 FROM operations WHERE user_id=$1 AND id=$2',[userId,operationId]);
    if(!prior.rowCount){
      const store=new IndependentCaseEventStore();
      try{if(!await store.available())throw new ServiceUnavailableException(fail('EVENT_STORE_UNAVAILABLE','Recovery event store unavailable'));}
      finally{await store.close();}
    }
    await this.db.transaction(async client=>{
      await client.query("INSERT INTO operations(user_id,id,method,path,request_hash,status) VALUES($1,$2,'POST',$3,$4,'processing') ON CONFLICT(user_id,id) DO NOTHING",[userId,operationId,path,hash]);
      const existing=await client.query<{method:string;path:string;request_hash:string;result:{case:Record<string,unknown>}|null}>('SELECT method,path,request_hash,result FROM operations WHERE user_id=$1 AND id=$2 FOR UPDATE',[userId,operationId]);
      const op=existing.rows[0];if(op.method!=='POST'||op.path!==path||op.request_hash!==hash)throw new ConflictException(fail('OPERATION_ID_CONFLICT','Operation-Id already used'));
      if(op.result)return op.result.case;
      const found=await client.query<CaseRow>('SELECT * FROM recovery_cases WHERE id=$1 AND user_id=$2 FOR UPDATE',[caseId,userId]);if(!found.rowCount)notFound();
      const row=found.rows[0],now=new Date();
      const pendingCaseEvent=await client.query('SELECT 1 FROM recovery_case_events e JOIN recovery_case_outbox o ON o.event_id=e.id WHERE e.case_id=$1 AND o.delivered_at IS NULL LIMIT 1',[caseId]);
      if(pendingCaseEvent.rowCount)throw new ConflictException(fail('EVENT_CONFIRMATION_PENDING','Previous case event is not confirmed'));
      if(row.status==='disputed'||row.status==='escalated'||row.status==='closed')throw new ConflictException(fail('DISPUTE_ALREADY_SUBMITTED','Dispute already submitted'));
      if(row.status!=='unrecoverable')throw new ConflictException(fail('RECOVERY_BLOCKED','Case is not open for dispute'));
      if(!row.cleanup_after||row.cleanup_after.getTime()<=now.getTime())throw new GoneException(fail('DISPUTE_EXPIRED','Dispute period expired'));
      const deadline=new Date(now.getTime()+14*86400000);
      const disputeId=randomUUID();
      await client.query('INSERT INTO recovery_disputes(id,case_id,user_id,operation_id,reason,submitted_at) VALUES($1,$2,$3,$4,$5,$6)',[disputeId,caseId,userId,operationId,reason,now.toISOString()]);
      await client.query("UPDATE recovery_cases SET status='disputed',version=version+1,next_deadline_at=$2,updated_at=$3 WHERE id=$1",[caseId,deadline.toISOString(),now.toISOString()]);
      await client.query('UPDATE recovery_holds SET dispute_opened_at=$2,dispute_deadline_at=$3 WHERE case_id=$1',[caseId,now.toISOString(),deadline.toISOString()]);
      await this.record(client,{...row,version:row.version+1},'dispute_opened',now,null,deadline,row.cleanup_after,'disputed',{operationId,requestHash:hash,disputeId});
      const result=this.present({...row,status:'disputed',version:row.version+1,dispute_deadline_at:deadline});
      await client.query("UPDATE operations SET status='processing',result=$3,updated_at=$4 WHERE user_id=$1 AND id=$2",[userId,operationId,JSON.stringify({case:result,operation:{id:operationId,status:'processing',business_effective_at:now.toISOString(),resource_type:'recovery_case',resource_id:caseId,message:'异议安全事件确认中'}}),now.toISOString()]);
      return result;
    });
    if(!(process.env.NODE_ENV==='test'&&process.env.CASE_EVENT_TEST_SKIP_REPLICATION==='true')){
      const store=new IndependentCaseEventStore();
      try{
        const replicator=new CaseEventReplicator(this.db,store,new CaseEventKeys());
        await replicator.replicateOne();
      }finally{await store.close();}
    }
    const current=await this.db.query<{result:{case:Record<string,unknown>;operation:Record<string,unknown>};created_at:Date;delivered_at:Date|null}>(`SELECT o.result,o.created_at,x.delivered_at FROM operations o
      JOIN recovery_disputes d ON d.user_id=o.user_id AND d.operation_id=o.id
      JOIN recovery_case_events e ON e.case_id=d.case_id AND e.event_type='dispute_opened'
      JOIN recovery_case_outbox x ON x.event_id=e.id
      WHERE o.user_id=$1 AND o.id=$2`,[userId,operationId]);
    if(!current.rowCount)throw new Error('RECOVERY_DISPUTE_EVENT_MISSING');
    const row=current.rows[0];
    if(row.delivered_at){
      await this.db.query("UPDATE operations SET status='completed' WHERE user_id=$1 AND id=$2 AND status<>'completed'",[userId,operationId]);
      return {httpStatus:200,body:row.result.case};
    }
    const status=Date.now()-row.created_at.getTime()>300000?'attention_required':'processing';
    return {httpStatus:202,body:{...row.result.operation,status,message:'异议已在当前账户生效，安全事件仍在确认中',result:null}};
  }
  async advanceDue(now:Date):Promise<{processed:boolean;case_id?:string;status?:string}>{
    if(Number.isNaN(now.getTime()))throw new Error('RECOVERY_CLOCK_INVALID');
    return this.db.transaction(async client=>{
      const found=await client.query<CaseRow>(`SELECT * FROM recovery_cases WHERE (status='disputed' OR (status='escalated' AND recovery_blocked=false)) AND next_deadline_at<=$1
        ORDER BY next_deadline_at,id LIMIT 1 FOR UPDATE SKIP LOCKED`,[now.toISOString()]);
      if(!found.rowCount)return {processed:false};
      const row=found.rows[0];
      const pending=await client.query('SELECT 1 FROM recovery_case_events e JOIN recovery_case_outbox o ON o.event_id=e.id WHERE e.case_id=$1 AND o.delivered_at IS NULL LIMIT 1',[row.id]);
      if(pending.rowCount)return {processed:false};
      if(row.status==='disputed'){
        const deadline=new Date(now.getTime()+14*86400000);
        await client.query("UPDATE recovery_cases SET status='escalated',version=version+1,next_deadline_at=$2,updated_at=$3 WHERE id=$1",[row.id,deadline.toISOString(),now.toISOString()]);
        await client.query('UPDATE recovery_holds SET dispute_deadline_at=$2 WHERE case_id=$1',[row.id,deadline.toISOString()]);
        await this.record(client,{...row,version:row.version+1},'case_escalated',now,null,deadline,row.cleanup_after,'escalated');
        await client.query('INSERT INTO recovery_decision_audit(case_id,decision,actor,reason,decided_at) VALUES($1,$2,$3,$4,$5)',[row.id,'escalated','system','First review deadline elapsed',now.toISOString()]);
        return {processed:true,case_id:row.id,status:'escalated'};
      }
      const noticeId=randomUUID(),cleanup=new Date(Math.max(row.original_expires_at?.getTime()||0,now.getTime()+7*86400000));
      await client.query('INSERT INTO account_notices(id,user_id,case_id,notice_type,created_at,summary) VALUES($1,$2,$3,$4,$5,$6)',[noticeId,row.user_id,row.id,'final_decision',now.toISOString(),'异议复核已结案。相关记录仍隔离，后续按通知期限处理。']);
      await client.query("UPDATE recovery_cases SET status='closed',version=version+2,next_deadline_at=NULL,cleanup_after=$2,final_notice_at=$3,closed_at=$3,updated_at=$3 WHERE id=$1",[row.id,cleanup.toISOString(),now.toISOString()]);
      await client.query('UPDATE recovery_holds SET cleanup_after=$2,dispute_deadline_at=NULL WHERE case_id=$1',[row.id,cleanup.toISOString()]);
      await this.record(client,{...row,version:row.version+1},'case_closed',now,null,null,cleanup,'closed');
      await this.record(client,{...row,version:row.version+2},'notice_written',now,noticeId,null,cleanup,'closed',{noticeType:'final_decision'});
      await client.query('INSERT INTO recovery_decision_audit(case_id,decision,actor,reason,decided_at) VALUES($1,$2,$3,$4,$5)',[row.id,'closed','system','Second review deadline elapsed without new evidence',now.toISOString()]);
      return {processed:true,case_id:row.id,status:'closed'};
    });
  }
  async submitSupportingMaterial(userId:string,caseId:string,body:unknown,operationId:string|undefined):Promise<{httpStatus:200|202;body:Record<string,unknown>}>{
    validId(caseId);
    if(!operationId||!uuid.test(operationId))throw new UnprocessableEntityException(fail('VALIDATION_FAILED','Operation-Id must be UUID'));
    if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).length!==1||typeof (body as {content?:unknown}).content!=='string')throw new UnprocessableEntityException(fail('VALIDATION_FAILED','Invalid supporting material'));
    const content=(body as {content:string}).content;if(!/\S/.test(content)||[...content].length>2000)throw new UnprocessableEntityException(fail('VALIDATION_FAILED','Invalid supporting material'));
    const path=`/me/recovery-cases/${caseId}/supporting-materials`,hash=createHash('sha256').update(JSON.stringify({content})).digest('hex');
    const owned=await this.db.query('SELECT 1 FROM recovery_cases WHERE id=$1 AND user_id=$2',[caseId,userId]);if(!owned.rowCount)notFound();
    const prior=await this.db.query('SELECT 1 FROM operations WHERE user_id=$1 AND id=$2',[userId,operationId]);
    if(!prior.rowCount){
      const store=new IndependentCaseEventStore();
      try{if(!await store.available())throw new ServiceUnavailableException(fail('EVENT_STORE_UNAVAILABLE','Recovery event store unavailable'));}
      finally{await store.close();}
    }
    await this.db.transaction(async client=>{
      await client.query("INSERT INTO operations(user_id,id,method,path,request_hash,status) VALUES($1,$2,'POST',$3,$4,'processing') ON CONFLICT(user_id,id) DO NOTHING",[userId,operationId,path,hash]);
      const existing=await client.query<{method:string;path:string;request_hash:string;result:{case:Record<string,unknown>}|null}>('SELECT method,path,request_hash,result FROM operations WHERE user_id=$1 AND id=$2 FOR UPDATE',[userId,operationId]);
      const op=existing.rows[0];if(op.method!=='POST'||op.path!==path||op.request_hash!==hash)throw new ConflictException(fail('OPERATION_ID_CONFLICT','Operation-Id already used'));
      if(op.result)return op.result.case;
      const found=await client.query<CaseRow>('SELECT * FROM recovery_cases WHERE id=$1 AND user_id=$2 FOR UPDATE',[caseId,userId]);if(!found.rowCount)notFound();
      const row=found.rows[0],now=new Date(),keys=new CaseEventKeys();
      const pendingCaseEvent=await client.query('SELECT 1 FROM recovery_case_events e JOIN recovery_case_outbox o ON o.event_id=e.id WHERE e.case_id=$1 AND o.delivered_at IS NULL LIMIT 1',[caseId]);
      if(pendingCaseEvent.rowCount)throw new ConflictException(fail('EVENT_CONFIRMATION_PENDING','Previous case event is not confirmed'));
      if(!row.recovery_blocked||row.status==='closed')throw new ConflictException(fail('RECOVERY_BLOCKED','Supporting material is not accepted'));
      const dispute=await client.query<{body_recovered:boolean}>('SELECT body_recovered FROM recovery_disputes WHERE case_id=$1 ORDER BY submitted_at DESC LIMIT 1',[caseId]);
      if(!dispute.rowCount||dispute.rows[0].body_recovered)throw new ConflictException(fail('RECOVERY_BLOCKED','Supporting material is not accepted'));
      const existingMaterial=await client.query('SELECT 1 FROM recovery_supporting_materials WHERE case_id=$1',[caseId]);
      if(existingMaterial.rowCount)throw new ConflictException(fail('SUPPORT_MATERIAL_ALREADY_SUBMITTED','Supporting material already submitted'));
      const deadline=row.next_deadline_at;if(!deadline||deadline.getTime()<=now.getTime())throw new GoneException(fail('DISPUTE_EXPIRED','Supporting material period expired'));
      const materialId=randomUUID(),contentHmac=keys.contentHmac(content);
      await client.query('INSERT INTO recovery_supporting_materials(id,case_id,user_id,operation_id,content,body_recovered,submitted_at) VALUES($1,$2,$3,$4,$5,true,$6)',[materialId,caseId,userId,operationId,content,now.toISOString()]);
      await client.query('UPDATE recovery_cases SET version=version+1,updated_at=$2 WHERE id=$1',[caseId,now.toISOString()]);
      const payload:CaseEventPayload={id:randomUUID(),schema_version:4,case_id:caseId,case_version:row.version+1,user_id:userId,card_id:row.card_id,event_type:'supporting_material_submitted',occurred_at:now.toISOString(),hold_started_at:null,hold_ended_at:null,original_expires_at:row.original_expires_at?.toISOString()||null,effective_expires_at:null,notice_id:null,integrity_key_version:keys.activeVersion,dispute_deadline_at:deadline.toISOString(),cleanup_after:row.cleanup_after?.toISOString()||null,case_status:row.status,operation_id:operationId,operation_request_hash:hash,dispute_id:null,notice_type:null,supporting_material_id:materialId,content_hmac:contentHmac};
      await new CaseEventWriter(keys).record(client,payload);
      const result=this.present({...row,version:row.version+1,dispute_deadline_at:deadline},false);
      await client.query("UPDATE operations SET status='processing',result=$3,updated_at=$4 WHERE user_id=$1 AND id=$2",[userId,operationId,JSON.stringify({case:result,operation:{id:operationId,status:'processing',business_effective_at:now.toISOString(),resource_type:'recovery_case',resource_id:caseId,message:'支持材料安全事件确认中'}}),now.toISOString()]);
      return result;
    });
    if(!(process.env.NODE_ENV==='test'&&process.env.CASE_EVENT_TEST_SKIP_REPLICATION==='true')){
      const store=new IndependentCaseEventStore();
      try{await new CaseEventReplicator(this.db,store,new CaseEventKeys()).replicateOne();}
      finally{await store.close();}
    }
    const current=await this.db.query<{result:{case:Record<string,unknown>;operation:Record<string,unknown>};created_at:Date;delivered_at:Date|null}>(`SELECT o.result,o.created_at,x.delivered_at FROM operations o
      JOIN recovery_supporting_materials m ON m.user_id=o.user_id AND m.operation_id=o.id
      JOIN recovery_case_events e ON e.case_id=m.case_id AND e.event_type='supporting_material_submitted'
      JOIN recovery_case_outbox x ON x.event_id=e.id
      WHERE o.user_id=$1 AND o.id=$2`,[userId,operationId]);
    if(!current.rowCount)throw new Error('RECOVERY_SUPPORT_MATERIAL_EVENT_MISSING');
    const row=current.rows[0];
    if(row.delivered_at){
      await this.db.query("UPDATE operations SET status='completed' WHERE user_id=$1 AND id=$2 AND status<>'completed'",[userId,operationId]);
      return {httpStatus:200,body:row.result.case};
    }
    const status=Date.now()-row.created_at.getTime()>300000?'attention_required':'processing';
    return {httpStatus:202,body:{...row.result.operation,status,message:'支持材料已在当前账户生效，安全事件仍在确认中',result:null}};
  }
  async extendEvidence(caseId:string,actor:string,reason:string,days:number,now=new Date()):Promise<Record<string,unknown>>{
    validId(caseId);if(!actor||!reason||!Number.isInteger(days)||days<1||days>14)throw new Error('RECOVERY_EXTENSION_INPUT_INVALID');
    return this.db.transaction(async client=>{
      const found=await client.query<CaseRow>('SELECT * FROM recovery_cases WHERE id=$1 FOR UPDATE',[caseId]);if(!found.rowCount)notFound();
      const row=found.rows[0];
      if(row.status!=='escalated'||row.evidence_extension_used||!row.next_deadline_at||row.next_deadline_at.getTime()<=now.getTime())throw new Error('RECOVERY_EXTENSION_NOT_ALLOWED');
      const pending=await client.query('SELECT 1 FROM recovery_case_events e JOIN recovery_case_outbox o ON o.event_id=e.id WHERE e.case_id=$1 AND o.delivered_at IS NULL LIMIT 1',[caseId]);if(pending.rowCount)throw new Error('RECOVERY_CASE_EVENT_PENDING');
      const deadline=new Date(now.getTime()+days*86400000);
      await client.query('UPDATE recovery_cases SET evidence_extension_used=true,version=version+1,next_deadline_at=$2,updated_at=$3 WHERE id=$1',[caseId,deadline.toISOString(),now.toISOString()]);
      await client.query('UPDATE recovery_holds SET dispute_deadline_at=$2 WHERE case_id=$1',[caseId,deadline.toISOString()]);
      await this.record(client,{...row,version:row.version+1},'evidence_extended',now,null,deadline,row.cleanup_after,'escalated');
      await client.query('INSERT INTO recovery_decision_audit(case_id,decision,actor,reason,decided_at) VALUES($1,$2,$3,$4,$5)',[caseId,'evidence_extended',actor,reason,now.toISOString()]);
      return this.present({...row,version:row.version+1,dispute_deadline_at:deadline});
    });
  }
}

@Controller('me')
export class RecoveryNoticeController{
  constructor(private readonly notices:RecoveryNoticeService,private readonly auth:AuthService){}
  @Get('notices') async list(@Headers('authorization') auth:string|undefined){const user=await this.auth.requireUser(auth);return this.notices.notices(user.id);}
  @Get('recovery-cases/:case_id') async detail(@Headers('authorization') auth:string|undefined,@Param('case_id') id:string){const user=await this.auth.requireUser(auth);return this.notices.case(user.id,id);}
  @Post('recovery-cases/:case_id/disputes') async dispute(@Headers('authorization') auth:string|undefined,@Param('case_id') id:string,@Headers('operation-id') op:string|undefined,@Body() body:unknown,@Res({passthrough:true}) response:{status(code:number):void;setHeader(name:string,value:string):void}){const user=await this.auth.requireUser(auth);const result=await this.notices.dispute(user.id,id,body,op);response.status(result.httpStatus);if(result.httpStatus===202)response.setHeader('Location',`/v1/operations/${op}`);return result.body;}
  @Post('recovery-cases/:case_id/supporting-materials') async supporting(@Headers('authorization') auth:string|undefined,@Param('case_id') id:string,@Headers('operation-id') op:string|undefined,@Body() body:unknown,@Res({passthrough:true}) response:{status(code:number):void;setHeader(name:string,value:string):void}){const user=await this.auth.requireUser(auth);const result=await this.notices.submitSupportingMaterial(user.id,id,body,op);response.status(result.httpStatus);if(result.httpStatus===202)response.setHeader('Location',`/v1/operations/${op}`);return result.body;}
}
