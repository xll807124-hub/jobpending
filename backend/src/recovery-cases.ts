import { randomUUID } from 'node:crypto';
import { PoolClient } from 'pg';
import { CaseEventKeys, CaseEventPayload, CaseEventWriter, CaseEventReplicator, IndependentCaseEventStore } from './case-events';
import { Database } from './database';
import { EventKeys, IndependentEventStore } from './deletion-events';
import { DataControlService } from './data-control';

type OpenResult={case_id:string;status:'investigating';hold_started:boolean;event_ids:string[]};
type ResolveResult={case_id:string;status:'recovered';effective_expires_at:string|null;release_event_id:string};
export class RecoveryCaseService{
  constructor(private readonly db:Database,private readonly keys:CaseEventKeys,private readonly deletionStore:IndependentEventStore,private readonly deletionKeys:EventKeys){}

  async open(userId:string,cardId:string,failureAt:Date):Promise<OpenResult>{
    if(Number.isNaN(failureAt.getTime()))throw new Error('RECOVERY_FAILURE_AT_INVALID');
    if(!await this.deletionStore.available())throw new Error('RECOVERY_EVENT_STORE_UNAVAILABLE');
    const related=(await this.deletionStore.listAll()).filter(row=>row.payload.user_id===userId&&row.payload.card_id===cardId);
    for(const row of related)if(row.event_id!==row.payload.id||!this.deletionKeys.verify(row.payload,row.payload_hash,row.event_hmac))throw new Error('RECOVERY_EVENT_INTEGRITY_MISMATCH');
    const latest=related.at(-1)?.payload;
    const independentDeadline=(latest?.event_type==='deleted'||latest?.event_type==='user_discarded')&&latest.restore_expires_at?new Date(latest.restore_expires_at):null;
    return this.db.transaction(async client=>{
      const gate=await client.query<{state:string}>("SELECT state FROM recovery_read_gate WHERE singleton=true FOR UPDATE");
      if(gate.rows[0]?.state!=='closed')throw new Error('RECOVERY_GATE_MUST_BE_CLOSED');
      const q=await client.query<{case_id:string}>('SELECT case_id FROM recovery_quarantines WHERE user_id=$1 AND card_id=$2 AND resolved_at IS NULL FOR UPDATE',[userId,cardId]);
      if(!q.rowCount)throw new Error('RECOVERY_QUARANTINE_REQUIRED');
      const caseId=q.rows[0].case_id;
      const previous=await client.query<{status:'investigating'}>('SELECT status FROM recovery_cases WHERE id=$1',[caseId]);
      if(previous.rowCount){
        if(previous.rows[0].status!=='investigating')throw new Error('RECOVERY_CASE_ALREADY_DECIDED');
        return {case_id:caseId,status:'investigating',hold_started:(await client.query('SELECT 1 FROM recovery_holds WHERE case_id=$1',[caseId])).rowCount===1,event_ids:[]};
      }
      const card=await client.query<{deleted_at:Date|null}>('SELECT deleted_at FROM cards WHERE id=$1 AND user_id=$2',[cardId,userId]);
      const original=independentDeadline??(card.rows[0]?.deleted_at?new Date(card.rows[0].deleted_at.getTime()+30*86400000):null);
      const hold=original!==null&&original.getTime()>failureAt.getTime();
      await client.query("INSERT INTO recovery_cases(id,user_id,card_id,status,version,reason,original_expires_at) VALUES($1,$2,$3,'investigating',$4,'recovery_integrity_review',$5)",[caseId,userId,cardId,hold?2:1,original?.toISOString()||null]);
      const writer=new CaseEventWriter(this.keys),occurred=new Date().toISOString(),eventIds:string[]=[];
      eventIds.push(await this.record(client,writer,{id:randomUUID(),schema_version:1,case_id:caseId,case_version:1,user_id:userId,card_id:cardId,event_type:'quarantined',occurred_at:occurred,hold_started_at:null,hold_ended_at:null,original_expires_at:null,effective_expires_at:null,notice_id:null,integrity_key_version:this.keys.activeVersion}));
      if(hold&&original){
        await client.query('INSERT INTO recovery_holds(card_id,user_id,case_id,hold_started_at,original_expires_at,effective_expires_at) VALUES($1,$2,$3,$4,$5,$5)',[cardId,userId,caseId,failureAt.toISOString(),original.toISOString()]);
        eventIds.push(await this.record(client,writer,{id:randomUUID(),schema_version:1,case_id:caseId,case_version:2,user_id:userId,card_id:cardId,event_type:'hold_started',occurred_at:occurred,hold_started_at:failureAt.toISOString(),hold_ended_at:null,original_expires_at:original.toISOString(),effective_expires_at:original.toISOString(),notice_id:null,integrity_key_version:this.keys.activeVersion}));
      }
      return {case_id:caseId,status:'investigating',hold_started:hold,event_ids:eventIds};
    });
  }
  async resolveRecovered(userId:string,cardId:string):Promise<ResolveResult>{
    if(!await this.deletionStore.available())throw new Error('RECOVERY_EVENT_STORE_UNAVAILABLE');
    const related=(await this.deletionStore.listAll()).filter(row=>row.payload.user_id===userId&&row.payload.card_id===cardId);
    for(const row of related)if(row.event_id!==row.payload.id||!this.deletionKeys.verify(row.payload,row.payload_hash,row.event_hmac))throw new Error('RECOVERY_EVENT_INTEGRITY_MISMATCH');
    const latest=related.at(-1)?.payload;
    if(!latest||latest.event_type==='purged'||latest.event_type==='user_discarded')throw new Error('RECOVERY_CARD_NOT_RELEASABLE');
    return this.db.transaction(async client=>{
      const gate=await client.query<{state:string}>("SELECT state FROM recovery_read_gate WHERE singleton=true FOR UPDATE");
      if(gate.rows[0]?.state!=='closed')throw new Error('RECOVERY_GATE_MUST_BE_CLOSED');
      const q=await client.query<{case_id:string;release_event_id:string|null;resolved_at:Date|null}>('SELECT case_id,release_event_id,resolved_at FROM recovery_quarantines WHERE user_id=$1 AND card_id=$2 ORDER BY created_at DESC LIMIT 1 FOR UPDATE',[userId,cardId]);
      if(!q.rowCount)throw new Error('RECOVERY_QUARANTINE_REQUIRED');
      const caseId=q.rows[0].case_id;
      const found=await client.query<{status:string;version:number;recovery_blocked:boolean}>('SELECT status,version,recovery_blocked FROM recovery_cases WHERE id=$1 AND user_id=$2 FOR UPDATE',[caseId,userId]);
      if(!found.rowCount)throw new Error('RECOVERY_CASE_MISSING');
      const hold=await client.query<{hold_started_at:Date;hold_ended_at:Date|null;original_expires_at:Date;effective_expires_at:Date}>('SELECT hold_started_at,hold_ended_at,original_expires_at,effective_expires_at FROM recovery_holds WHERE case_id=$1 FOR UPDATE',[caseId]);
      if(q.rows[0].release_event_id&&found.rows[0].status==='recovered')return {case_id:caseId,status:'recovered',effective_expires_at:hold.rows[0]?.effective_expires_at.toISOString()||null,release_event_id:q.rows[0].release_event_id};
      if(found.rows[0].status!=='investigating'||found.rows[0].recovery_blocked||q.rows[0].resolved_at)throw new Error('RECOVERY_CASE_NOT_INVESTIGATING');
      const pending=await client.query('SELECT 1 FROM recovery_case_outbox o JOIN recovery_case_events e ON e.id=o.event_id WHERE e.case_id=$1 AND o.delivered_at IS NULL LIMIT 1',[caseId]);
      if(pending.rowCount)throw new Error('RECOVERY_CASE_EVENT_PENDING');
      const state=await new DataControlService(this.db).recoveryState(client,userId,cardId);
      const card=state.card as {version:number;deleted_at:Date|null}|undefined;
      if(!card||card.version!==latest.card_version||this.deletionKeys.fingerprint(state,latest.integrity_key_version)!==latest.post_state_fingerprint)throw new Error('RECOVERY_FINAL_STATE_MISMATCH');
      if(latest.event_type==='deleted'&&!card.deleted_at||latest.event_type==='restored'&&card.deleted_at)throw new Error('RECOVERY_VISIBILITY_MISMATCH');
      const now=new Date(),releaseId=randomUUID();
      let effective:string|null=null;
      if(hold.rows[0]){
        const item=hold.rows[0];
        if(item.hold_ended_at)throw new Error('RECOVERY_HOLD_ALREADY_ENDED');
        const duration=now.getTime()-item.hold_started_at.getTime();
        effective=new Date(Math.max(item.original_expires_at.getTime()+duration,now.getTime()+86400000)).toISOString();
        await client.query("UPDATE recovery_holds SET hold_ended_at=$2,effective_expires_at=$3,resolution='recovered' WHERE case_id=$1",[caseId,now.toISOString(),effective]);
      }
      await client.query("UPDATE recovery_cases SET status='recovered',version=version+1,updated_at=$2 WHERE id=$1",[caseId,now.toISOString()]);
      const payload:CaseEventPayload={id:releaseId,schema_version:1,case_id:caseId,case_version:found.rows[0].version+1,user_id:userId,card_id:cardId,event_type:'unquarantined',occurred_at:now.toISOString(),hold_started_at:hold.rows[0]?.hold_started_at.toISOString()||null,hold_ended_at:hold.rows[0]?now.toISOString():null,original_expires_at:hold.rows[0]?.original_expires_at.toISOString()||null,effective_expires_at:effective,notice_id:null,integrity_key_version:this.keys.activeVersion};
      await new CaseEventWriter(this.keys).record(client,payload);
      await client.query('UPDATE recovery_quarantines SET resolved_at=$3,release_event_id=$4 WHERE user_id=$1 AND card_id=$2 AND case_id=$5',[userId,cardId,now.toISOString(),releaseId,caseId]);
      return {case_id:caseId,status:'recovered',effective_expires_at:effective,release_event_id:releaseId};
    });
  }
  private async record(client:PoolClient,writer:CaseEventWriter,payload:CaseEventPayload):Promise<string>{await writer.record(client,payload);return payload.id;}
}

async function main():Promise<void>{
  if(process.env.RECOVERY_MODE!=='true')throw new Error('RECOVERY_MODE=true required');
  const userId=process.env.RECOVERY_USER_ID||'',cardId=process.env.RECOVERY_CARD_ID||'',failureAt=new Date(process.env.RECOVERY_FAILURE_AT||'');
  const db=new Database(),store=new IndependentCaseEventStore(),deletionStore=new IndependentEventStore();
  try{
    const keys=new CaseEventKeys();
    const service=new RecoveryCaseService(db,keys,deletionStore,new EventKeys());
    const opened=process.argv[2]==='resolve'?await service.resolveRecovered(userId,cardId):await service.open(userId,cardId,failureAt);
    const replicator=new CaseEventReplicator(db,store,keys);
    for(let i=0;i<20;i++){
      const pending=await db.query<{count:number}>('SELECT count(*)::int AS count FROM recovery_case_outbox o JOIN recovery_case_events e ON e.id=o.event_id WHERE e.case_id=$1 AND o.delivered_at IS NULL',[opened.case_id]);
      if(pending.rows[0].count===0)break;
      const result=await replicator.replicateOne();
      if(!result.processed)break;
    }
    const unconfirmed=await db.query<{count:number}>('SELECT count(*)::int AS count FROM recovery_case_outbox o JOIN recovery_case_events e ON e.id=o.event_id WHERE e.case_id=$1 AND o.delivered_at IS NULL',[opened.case_id]);
    if(unconfirmed.rows[0].count>0)process.exitCode=2;
    process.stdout.write(`${JSON.stringify(opened)}\n`);
  }finally{await store.close();await deletionStore.close();await db.onModuleDestroy();}
}
if(require.main===module)void main().catch(error=>{process.stderr.write(`${(error as Error).message}\n`);process.exitCode=1;});
