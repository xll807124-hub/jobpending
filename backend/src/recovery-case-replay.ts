import { randomUUID } from 'node:crypto';
import { PoolClient } from 'pg';
import { CaseEventKeys, CaseEventPayload, CaseEventWriter, IndependentCaseEventStore } from './case-events';
import { Database } from './database';

type Stored={event_id:string;payload:CaseEventPayload;payload_hash:string;event_hmac:string};
type Result={cases:number;events:number;replayed:number;blocked_cases:number};
export class RecoveryCaseReplayer{
  constructor(private readonly db:Database,private readonly store:IndependentCaseEventStore,private readonly keys:CaseEventKeys){}
  async replay():Promise<Result>{
    const events=await this.store.listAll();
    const groups=new Map<string,Stored[]>();
    for(const event of events){
      if(event.event_id!==event.payload.id||!this.keys.verify(event.payload,event.payload_hash,event.event_hmac))throw new Error('RECOVERY_CASE_EVENT_INTEGRITY_MISMATCH');
      groups.set(event.payload.case_id,[...(groups.get(event.payload.case_id)||[]),event]);
    }
    let replayed=0,blocked=0;
    for(const group of groups.values()){
      try{
        const count=await this.db.transaction(async client=>{
          const gate=await client.query<{state:string}>("SELECT state FROM recovery_read_gate WHERE singleton=true FOR UPDATE");
          if(gate.rows[0]?.state!=='closed')throw new Error('RECOVERY_GATE_MUST_BE_CLOSED');
          const first=group[0].payload;
          const owner=await client.query('SELECT 1 FROM users WHERE id=$1',[first.user_id]);
          if(!owner.rowCount)throw new Error('RECOVERY_CASE_USER_MISSING');
          const same=await client.query('SELECT 1 FROM recovery_quarantines WHERE user_id=$1 AND card_id=$2 AND case_id=$3 FOR UPDATE',[first.user_id,first.card_id,first.case_id]);
          if(!same.rowCount){
            const active=await client.query('SELECT 1 FROM recovery_quarantines WHERE user_id=$1 AND card_id=$2 AND resolved_at IS NULL FOR UPDATE',[first.user_id,first.card_id]);
            if(active.rowCount)await client.query('UPDATE recovery_quarantines SET case_id=$3 WHERE user_id=$1 AND card_id=$2 AND resolved_at IS NULL',[first.user_id,first.card_id,first.case_id]);
            else await client.query("INSERT INTO recovery_quarantines(user_id,card_id,case_id,reason) VALUES($1,$2,$3,'replayed_case')",[first.user_id,first.card_id,first.case_id]);
          }
          await client.query(`INSERT INTO recovery_cases(id,user_id,card_id,status,version,reason)
            VALUES($1,$2,$3,'investigating',1,'replayed_case') ON CONFLICT(id) DO NOTHING`,[first.case_id,first.user_id,first.card_id]);
          let expected=1,count=0;
          for(const event of group){
            const payload=event.payload;
            if(payload.case_version!==expected++||payload.user_id!==first.user_id||payload.card_id!==first.card_id)throw new Error('RECOVERY_CASE_VERSION_ORDER');
            const prior=await client.query<{payload_hash:string;event_hmac:string}>('SELECT payload_hash,event_hmac FROM recovery_case_events WHERE id=$1',[payload.id]);
            if(prior.rowCount){
              if(prior.rows[0].payload_hash!==event.payload_hash||prior.rows[0].event_hmac!==event.event_hmac)throw new Error('RECOVERY_CASE_PRIMARY_MISMATCH');
              continue;
            }
            await client.query(`INSERT INTO recovery_case_events(id,case_id,case_version,user_id,card_id,event_type,occurred_at,payload,payload_hash,event_hmac,integrity_key_version)
              VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,[payload.id,payload.case_id,payload.case_version,payload.user_id,payload.card_id,payload.event_type,payload.occurred_at,JSON.stringify(payload),event.payload_hash,event.event_hmac,payload.integrity_key_version]);
            await client.query('INSERT INTO recovery_case_outbox(event_id,payload,payload_hash,event_hmac,delivered_at) VALUES($1,$2,$3,$4,now())',[payload.id,JSON.stringify(payload),event.payload_hash,event.event_hmac]);
            await this.apply(client,payload);
            count++;
          }
          const missingBody=await client.query('SELECT 1 FROM recovery_disputes WHERE case_id=$1 AND body_recovered=false LIMIT 1',[first.case_id]);
          if(missingBody.rowCount){
            await client.query('UPDATE recovery_cases SET recovery_blocked=true WHERE id=$1',[first.case_id]);
            await client.query('UPDATE recovery_quarantines SET resolved_at=NULL,release_event_id=NULL WHERE case_id=$1',[first.case_id]);
            const notice=await client.query('SELECT 1 FROM account_notices WHERE case_id=$1 AND notice_type=$2 LIMIT 1',[first.case_id,'recovery_body_missing']);
            if(!notice.rowCount){
              const current=await client.query<{version:number;original_expires_at:Date|null;cleanup_after:Date|null;next_deadline_at:Date|null}>('SELECT version,original_expires_at,cleanup_after,next_deadline_at FROM recovery_cases WHERE id=$1 FOR UPDATE',[first.case_id]);
              const now=new Date().toISOString(),noticeId=randomUUID(),eventId=randomUUID(),version=current.rows[0].version+1;
              await client.query('INSERT INTO account_notices(id,user_id,case_id,notice_type,created_at,summary) VALUES($1,$2,$3,$4,$5,$6)',[noticeId,first.user_id,first.case_id,'recovery_body_missing',now,'异议已记录，原补充说明在本次恢复中不可用，可补交支持材料并由人工核查。']);
              await client.query('UPDATE recovery_cases SET version=$2,updated_at=$3 WHERE id=$1',[first.case_id,version,now]);
              const payload:CaseEventPayload={id:eventId,schema_version:3,case_id:first.case_id,case_version:version,user_id:first.user_id,card_id:first.card_id,event_type:'notice_written',occurred_at:now,hold_started_at:null,hold_ended_at:null,original_expires_at:current.rows[0].original_expires_at?.toISOString()||null,effective_expires_at:null,notice_id:noticeId,integrity_key_version:this.keys.activeVersion,dispute_deadline_at:current.rows[0].next_deadline_at?.toISOString()||null,cleanup_after:current.rows[0].cleanup_after?.toISOString()||null,case_status:'recovery_blocked',operation_id:null,operation_request_hash:null,dispute_id:null,notice_type:'recovery_body_missing'};
              await new CaseEventWriter(this.keys).record(client,payload);
            }
          }
          return count;
        });
        replayed+=count;
      }catch{blocked++;}
    }
    return {cases:groups.size,events:events.length,replayed,blocked_cases:blocked};
  }
  private async apply(client:PoolClient,payload:CaseEventPayload):Promise<void>{
    const p=payload,now=p.occurred_at;
    if(p.event_type==='hold_started'&&p.hold_started_at&&p.original_expires_at&&p.effective_expires_at){
      await client.query(`INSERT INTO recovery_holds(card_id,user_id,case_id,hold_started_at,original_expires_at,effective_expires_at)
        VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(card_id) DO UPDATE SET case_id=EXCLUDED.case_id,hold_started_at=EXCLUDED.hold_started_at,original_expires_at=EXCLUDED.original_expires_at,effective_expires_at=EXCLUDED.effective_expires_at`,[p.card_id,p.user_id,p.case_id,p.hold_started_at,p.original_expires_at,p.effective_expires_at]);
    }
    if(p.event_type==='unquarantined'){
      await client.query('UPDATE recovery_quarantines SET resolved_at=$2,release_event_id=$3 WHERE case_id=$1',[p.case_id,now,p.id]);
      if(p.hold_ended_at)await client.query("UPDATE recovery_holds SET hold_ended_at=$2,effective_expires_at=$3,resolution='recovered' WHERE case_id=$1",[p.case_id,p.hold_ended_at,p.effective_expires_at]);
    }
    if(p.event_type==='notice_written'){
      if(p.schema_version<3||!p.notice_id||!p.notice_type)throw new Error('RECOVERY_CASE_EVENT_LEGACY_INCOMPLETE');
      const summary=p.notice_type==='recovery_body_missing'?'异议已记录，原补充说明在本次恢复中不可用，可补交支持材料并由人工核查。':p.notice_type==='final_decision'?'异议复核已结案。相关记录仍隔离，后续按通知期限处理。':'部分记录暂时无法完整恢复，可在期限内提出一次异议。';
      await client.query(`INSERT INTO account_notices(id,user_id,case_id,notice_type,created_at,summary)
        VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(id) DO NOTHING`,[p.notice_id,p.user_id,p.case_id,p.notice_type,now,summary]);
    }
    if(p.event_type==='dispute_opened'){
      if(p.schema_version<3||!p.operation_id||!p.operation_request_hash||!p.dispute_id)throw new Error('RECOVERY_CASE_EVENT_LEGACY_INCOMPLETE');
      await client.query(`INSERT INTO recovery_disputes(id,case_id,user_id,operation_id,reason,submitted_at,body_recovered)
        VALUES($1,$2,$3,$4,NULL,$5,false) ON CONFLICT(id) DO NOTHING`,[p.dispute_id,p.case_id,p.user_id,p.operation_id,now]);
      await client.query('UPDATE recovery_holds SET dispute_opened_at=$2,dispute_deadline_at=$3 WHERE case_id=$1',[p.case_id,now,p.dispute_deadline_at]);
      const result={case:{id:p.case_id,status:'disputed',summary:'异议已提交，正在复核',dispute_deadline_at:p.dispute_deadline_at,effective_restore_expires_at:null},operation:{id:p.operation_id,status:'completed',business_effective_at:now,resource_type:'recovery_case',resource_id:p.case_id,message:'异议已确认'}};
      await client.query(`INSERT INTO operations(user_id,id,method,path,request_hash,status,result)
        VALUES($1,$2,'POST',$3,$4,'completed',$5) ON CONFLICT(user_id,id) DO NOTHING`,[p.user_id,p.operation_id,`/me/recovery-cases/${p.case_id}/disputes`,p.operation_request_hash,JSON.stringify(result)]);
    }
    if(p.event_type==='supporting_material_submitted'){
      if(p.schema_version<4||!p.operation_id||!p.operation_request_hash||!p.supporting_material_id||!p.content_hmac)throw new Error('RECOVERY_CASE_EVENT_LEGACY_INCOMPLETE');
      await client.query(`INSERT INTO recovery_supporting_materials(id,case_id,user_id,operation_id,content,body_recovered,submitted_at)
        VALUES($1,$2,$3,$4,NULL,false,$5) ON CONFLICT(id) DO NOTHING`,[p.supporting_material_id,p.case_id,p.user_id,p.operation_id,now]);
      const result={case:{id:p.case_id,status:p.case_status||'disputed',summary:'异议已记录，原补充说明在本次恢复中不可用，可补交支持材料并由人工核查',recovery_blocked:true,body_recovered:false,dispute_deadline_at:p.dispute_deadline_at,effective_restore_expires_at:null},operation:{id:p.operation_id,status:'completed',business_effective_at:now,resource_type:'recovery_case',resource_id:p.case_id,message:'支持材料已确认'}};
      await client.query(`INSERT INTO operations(user_id,id,method,path,request_hash,status,result)
        VALUES($1,$2,'POST',$3,$4,'completed',$5) ON CONFLICT(user_id,id) DO NOTHING`,[p.user_id,p.operation_id,`/me/recovery-cases/${p.case_id}/supporting-materials`,p.operation_request_hash,JSON.stringify(result)]);
    }
    if(p.event_type==='case_escalated'||p.event_type==='evidence_extended')await client.query('UPDATE recovery_holds SET dispute_deadline_at=$2 WHERE case_id=$1',[p.case_id,p.dispute_deadline_at]);
    if(p.event_type==='case_decided')await client.query("UPDATE recovery_holds SET hold_ended_at=COALESCE(hold_ended_at,$2),resolution='unrecoverable',notice_at=$2,cleanup_after=$3 WHERE case_id=$1",[p.case_id,now,p.cleanup_after]);
    if(p.event_type==='case_closed')await client.query('UPDATE recovery_holds SET cleanup_after=$2,dispute_deadline_at=NULL WHERE case_id=$1',[p.case_id,p.cleanup_after]);
    if(p.case_status==='recovery_blocked'){
      await client.query('UPDATE recovery_cases SET recovery_blocked=true,version=$2,updated_at=$3 WHERE id=$1',[p.case_id,p.case_version,now]);
      await client.query('UPDATE recovery_quarantines SET resolved_at=NULL,release_event_id=NULL WHERE case_id=$1',[p.case_id]);
      return;
    }
    const status=p.event_type==='quarantined'||p.event_type==='hold_started'?'investigating':p.event_type==='unquarantined'?'recovered':p.schema_version>=2?p.case_status||'investigating':'investigating';
    await client.query(`UPDATE recovery_cases SET status=$2,version=$3,original_expires_at=COALESCE($4::timestamptz,original_expires_at),cleanup_after=COALESCE($5::timestamptz,cleanup_after),next_deadline_at=$6,
      evidence_extension_used=CASE WHEN $7 THEN true ELSE evidence_extension_used END,
      decision_at=CASE WHEN $8 THEN $9::timestamptz ELSE decision_at END,
      final_notice_at=CASE WHEN $10 THEN $9::timestamptz ELSE final_notice_at END,
      closed_at=CASE WHEN $11 THEN $9::timestamptz ELSE closed_at END,updated_at=$9 WHERE id=$1`,[
      p.case_id,status,p.case_version,p.original_expires_at,p.cleanup_after,p.dispute_deadline_at,p.event_type==='evidence_extended',p.event_type==='case_decided',now,p.event_type==='notice_written'&&status==='closed',p.event_type==='case_closed']);
  }
}

async function main():Promise<void>{
  if(process.env.RECOVERY_MODE!=='true')throw new Error('RECOVERY_MODE=true required');
  const db=new Database(),store=new IndependentCaseEventStore();
  try{
    const result=await new RecoveryCaseReplayer(db,store,new CaseEventKeys()).replay();
    process.stdout.write(`${JSON.stringify(result)}\n`);
    if(result.blocked_cases>0)process.exitCode=2;
  }finally{await store.close();await db.onModuleDestroy();}
}
if(require.main===module)void main().catch(error=>{process.stderr.write(`${(error as Error).message}\n`);process.exitCode=1;});
