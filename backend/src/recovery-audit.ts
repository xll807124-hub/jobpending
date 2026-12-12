import { randomUUID } from 'node:crypto';
import { Database } from './database';
import { DataControlService } from './data-control';
import { DeletionPayload, EventKeys, IndependentDeletionEvent, IndependentEventStore } from './deletion-events';

type AuditResult={events:number;quarantined_cards:number;missing_cards:number};

/** Conservative first pass. It never opens the recovery read gate. */
export class RecoveryAuditor {
  constructor(private readonly db:Database,private readonly store:IndependentEventStore,private readonly keys:EventKeys){}

  async quarantineIndependentEvents():Promise<AuditResult>{
    if(!await this.store.available())throw new Error('RECOVERY_EVENT_STORE_UNAVAILABLE');
    const events=await this.store.listAll();
    const lastVersion=new Map<string,number>();
    const cards=new Map<string,{userId:string;cardId:string;lastEventId:string;lastType:DeletionPayload['event_type'];lastOccurredAt:string}>();
    for(const row of events){
      const payload=row.payload;
      if(row.event_id!==payload.id||!this.keys.verify(payload,row.payload_hash,row.event_hmac))throw new Error('RECOVERY_EVENT_INTEGRITY_MISMATCH');
      const key=`${payload.user_id}:${payload.card_id}`;
      const previous=lastVersion.get(key);
      if(previous!==undefined&&payload.card_version<=previous)throw new Error('RECOVERY_EVENT_VERSION_ORDER');
      lastVersion.set(key,payload.card_version);
      cards.set(key,{userId:payload.user_id,cardId:payload.card_id,lastEventId:payload.id,lastType:payload.event_type,lastOccurredAt:payload.occurred_at});
    }
    let quarantined=0,missing=0;
    await this.db.transaction(async client=>{
      const gate=await client.query<{state:string}>("SELECT state FROM recovery_read_gate WHERE singleton=true FOR UPDATE");
      if(gate.rows[0]?.state!=='closed')throw new Error('RECOVERY_GATE_MUST_BE_CLOSED');
      for(const {userId,cardId,lastEventId,lastType,lastOccurredAt} of cards.values()){
        const existing=await client.query('SELECT 1 FROM cards WHERE id=$1 AND user_id=$2',[cardId,userId]);
        if(!existing.rowCount){
          const confirmed=lastType==='purged'?await client.query('SELECT 1 FROM deletion_events WHERE id=$1 AND event_type=$2',[lastEventId,'purged']):null;
          if(!confirmed?.rowCount)missing++;
          continue;
        }
        const released=await client.query(`SELECT 1 FROM recovery_quarantines q JOIN recovery_case_outbox o ON o.event_id=q.release_event_id
          WHERE q.user_id=$1 AND q.card_id=$2 AND q.resolved_at>=$3::timestamptz AND o.delivered_at IS NOT NULL LIMIT 1`,[userId,cardId,lastOccurredAt]);
        if(released.rowCount)continue;
        const inserted=await client.query(`INSERT INTO recovery_quarantines(user_id,card_id,case_id,reason)
          SELECT $1,$2,$3,'independent_event_audit'
          WHERE NOT EXISTS (SELECT 1 FROM recovery_quarantines WHERE user_id=$1 AND card_id=$2 AND resolved_at IS NULL)`,[userId,cardId,randomUUID()]);
        quarantined+=inserted.rowCount||0;
      }
    });
    return {events:events.length,quarantined_cards:quarantined,missing_cards:missing};
  }

  async replayQuarantined():Promise<{replayed:number;blocked_cards:number}>{
    if(!await this.store.available())throw new Error('RECOVERY_EVENT_STORE_UNAVAILABLE');
    const events=await this.store.listAll();
    const byCard=new Map<string,IndependentDeletionEvent[]>();
    for(const event of events){
      const payload=event.payload;
      if(event.event_id!==payload.id||!this.keys.verify(payload,event.payload_hash,event.event_hmac))throw new Error('RECOVERY_EVENT_INTEGRITY_MISMATCH');
      const key=`${payload.user_id}:${payload.card_id}`;
      byCard.set(key,[...(byCard.get(key)||[]),event]);
    }
    const data=new DataControlService(this.db);
    let replayed=0,blocked=0;
    for(const cardEvents of byCard.values()){
      try{
        const cardReplayed=await this.db.transaction(async client=>{
          let count=0;
          const gate=await client.query<{state:string}>("SELECT state FROM recovery_read_gate WHERE singleton=true FOR UPDATE");
          if(gate.rows[0]?.state!=='closed')throw new Error('RECOVERY_GATE_MUST_BE_CLOSED');
          const first=cardEvents[0].payload;
          const quarantine=await client.query('SELECT 1 FROM recovery_quarantines WHERE user_id=$1 AND card_id=$2 AND resolved_at IS NULL',[first.user_id,first.card_id]);
          if(!quarantine.rowCount){
            const last=cardEvents.at(-1);
            const safelyPurged=last?.payload.event_type==='purged'&&!(await client.query('SELECT 1 FROM cards WHERE id=$1 AND user_id=$2',[first.card_id,first.user_id])).rowCount
              &&(await client.query('SELECT 1 FROM deletion_events WHERE id=$1 AND payload_hash=$2 AND event_hmac=$3',[last.payload.id,last.payload_hash,last.event_hmac])).rowCount;
            const safelyReleased=last&&(await client.query(`SELECT 1 FROM recovery_quarantines q JOIN recovery_case_outbox o ON o.event_id=q.release_event_id
              WHERE q.user_id=$1 AND q.card_id=$2 AND q.resolved_at>=$3::timestamptz AND o.delivered_at IS NOT NULL LIMIT 1`,[first.user_id,first.card_id,last.payload.occurred_at])).rowCount;
            if(safelyPurged||safelyReleased)return count;
            throw new Error('RECOVERY_QUARANTINE_REQUIRED');
          }
          let previous=0;
          for(const event of cardEvents){
            const payload=event.payload;
            if(payload.card_version<=previous)throw new Error('RECOVERY_EVENT_VERSION_ORDER');
            previous=payload.card_version;
            const existing=await client.query<{payload_hash:string;event_hmac:string}>('SELECT payload_hash,event_hmac FROM deletion_events WHERE id=$1',[payload.id]);
            if(existing.rowCount){
              if(existing.rows[0].payload_hash!==event.payload_hash||existing.rows[0].event_hmac!==event.event_hmac)throw new Error('RECOVERY_PRIMARY_EVENT_MISMATCH');
              continue;
            }
            const before=await data.recoveryState(client,payload.user_id,payload.card_id);
            if(!before.card)throw new Error('RECOVERY_CARD_MISSING');
            if(this.keys.fingerprint(before,payload.integrity_key_version)!==payload.pre_state_fingerprint||!sameCounts(before,payload.history_counts.before))throw new Error('RECOVERY_PRE_STATE_MISMATCH');
            await applyEvent(client,payload);
            if(payload.event_type==='purged'){
              if(this.keys.fingerprint({purged:true},payload.integrity_key_version)!==payload.post_state_fingerprint)throw new Error('RECOVERY_POST_STATE_MISMATCH');
            }else if(payload.event_type==='user_discarded'){
              const after=await data.recoveryState(client,payload.user_id,payload.card_id);
              if(!sameCounts(after,payload.history_counts.after)||this.keys.fingerprint({user_discarded:true,history:payload.history_counts.after},payload.integrity_key_version)!==payload.post_state_fingerprint)throw new Error('RECOVERY_POST_STATE_MISMATCH');
            }else{
              const after=await data.recoveryState(client,payload.user_id,payload.card_id);
              if(this.keys.fingerprint(after,payload.integrity_key_version)!==payload.post_state_fingerprint||!sameCounts(after,payload.history_counts.after))throw new Error('RECOVERY_POST_STATE_MISMATCH');
            }
            await recordRecoveredEvent(client,payload,event);
            count++;
          }
          const latest=cardEvents.at(-1)?.payload;
          if(latest){
            const card=await client.query<{version:number;deleted_at:Date|null}>('SELECT version,deleted_at FROM cards WHERE id=$1 AND user_id=$2',[latest.card_id,latest.user_id]);
            if(latest.event_type==='purged'){
              if(card.rowCount)throw new Error('RECOVERY_PURGED_CARD_PRESENT');
            }else{
              if(!card.rowCount||card.rows[0].version<latest.card_version)throw new Error('RECOVERY_FINAL_STATE_MISSING');
              if((latest.event_type==='deleted'||latest.event_type==='user_discarded')&&!card.rows[0].deleted_at)throw new Error('RECOVERY_DELETED_CARD_VISIBLE');
              if(card.rows[0].version===latest.card_version){
                const final=await data.recoveryState(client,latest.user_id,latest.card_id);
                if(latest.event_type==='user_discarded'){
                  if(!sameCounts(final,latest.history_counts.after)||this.keys.fingerprint({user_discarded:true,history:latest.history_counts.after},latest.integrity_key_version)!==latest.post_state_fingerprint)throw new Error('RECOVERY_FINAL_STATE_MISMATCH');
                }else if(this.keys.fingerprint(final,latest.integrity_key_version)!==latest.post_state_fingerprint||!sameCounts(final,latest.history_counts.after))throw new Error('RECOVERY_FINAL_STATE_MISMATCH');
              }
            }
          }
          return count;
        });
        replayed+=cardReplayed;
      }catch{blocked++;}
    }
    return {replayed,blocked_cards:blocked};
  }
}

function sameCounts(state:{progress:unknown[];status_events:unknown[];actions:unknown[];action_events:unknown[]},expected:DeletionPayload['history_counts']['before']):boolean{
  return state.progress.length===expected.progress&&state.status_events.length===expected.status_events&&state.actions.length===expected.actions&&state.action_events.length===expected.action_events;
}

async function applyEvent(client:import('pg').PoolClient,payload:DeletionPayload):Promise<void>{
  const id=payload.card_id,user=payload.user_id;
  if(payload.event_type==='deleted'){
    for(const item of payload.affected_action_snapshot){
      const updated=await client.query("UPDATE actions SET status='ended',version=version+1,ended_at=$3,end_reason=$4,updated_at=now() WHERE id=$1 AND user_id=$2 AND status='pending'",[item.action_id,user,item.ended_at,item.reason]);
      if(updated.rowCount!==1)throw new Error('RECOVERY_ACTION_MISSING');
      await client.query('INSERT INTO action_events(id,user_id,action_id,event_type,old_due_on,new_due_on,occurred_at) VALUES($1,$2,$3,$4,$5,$6,$7)',[item.event.id,user,item.action_id,item.event.event_type,item.event.old_due_on,item.event.new_due_on,item.event.occurred_at]);
    }
    const updated=await client.query('UPDATE cards SET deleted_at=$3,version=$4,updated_at=now() WHERE id=$1 AND user_id=$2 AND version=$5',[id,user,payload.deleted_at,payload.card_version,payload.card_version-1]);
    if(updated.rowCount!==1)throw new Error('RECOVERY_CARD_VERSION_MISMATCH');
  }else if(payload.event_type==='restored'){
    const updated=await client.query('UPDATE cards SET deleted_at=NULL,user_discarded_at=NULL,user_discard_operation_id=NULL,version=$3,updated_at=now() WHERE id=$1 AND user_id=$2 AND version=$4',[id,user,payload.card_version,payload.card_version-1]);
    if(updated.rowCount!==1)throw new Error('RECOVERY_CARD_VERSION_MISMATCH');
  }else if(payload.event_type==='user_discarded'){
    const updated=await client.query('UPDATE cards SET user_discarded_at=COALESCE(user_discarded_at,now()),user_discard_operation_id=$3,version=$4,updated_at=now() WHERE id=$1 AND user_id=$2 AND version=$5 AND deleted_at IS NOT NULL',[id,user,payload.operation_id,payload.card_version,payload.card_version-1]);
    if(updated.rowCount!==1)throw new Error('RECOVERY_CARD_VERSION_MISMATCH');
  }else{
    await client.query('DELETE FROM action_events WHERE action_id IN (SELECT id FROM actions WHERE card_id=$1)',[id]);
    await client.query('DELETE FROM actions WHERE card_id=$1',[id]);
    await client.query('DELETE FROM progress WHERE card_id=$1',[id]);
    await client.query('DELETE FROM card_status_events WHERE card_id=$1',[id]);
    const deleted=await client.query('DELETE FROM cards WHERE id=$1 AND user_id=$2 AND version=$3',[id,user,payload.card_version-1]);
    if(deleted.rowCount!==1)throw new Error('RECOVERY_CARD_VERSION_MISMATCH');
  }
}

async function recordRecoveredEvent(client:import('pg').PoolClient,payload:DeletionPayload,event:IndependentDeletionEvent):Promise<void>{
  await client.query(`INSERT INTO deletion_events(id,schema_version,user_id,card_id,event_type,occurred_at,operation_id,card_version,deleted_at,restore_expires_at,request_hash,affected_action_snapshot,history_counts,pre_state_fingerprint,post_state_fingerprint,integrity_key_version,operation_result,payload,payload_hash,event_hmac)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)`,[
    payload.id,payload.schema_version,payload.user_id,payload.card_id,payload.event_type,payload.occurred_at,payload.operation_id,payload.card_version,payload.deleted_at,payload.restore_expires_at,payload.request_hash,JSON.stringify(payload.affected_action_snapshot),JSON.stringify(payload.history_counts),payload.pre_state_fingerprint,payload.post_state_fingerprint,payload.integrity_key_version,JSON.stringify(payload.operation_result),JSON.stringify(payload),event.payload_hash,event.event_hmac]);
  await client.query('INSERT INTO outbox(event_id,schema_version,payload,payload_hash,event_hmac,delivered_at) VALUES($1,$2,$3,$4,$5,now())',[payload.id,payload.schema_version,JSON.stringify(payload),event.payload_hash,event.event_hmac]);
  const method=payload.event_type==='restored'?'POST':payload.event_type==='purged'?'SYSTEM_PURGE':'DELETE';
  const path=payload.event_type==='deleted'?`/cards/${payload.card_id}`:payload.event_type==='restored'?`/cards/${payload.card_id}/restore`:payload.event_type==='user_discarded'?`/cards/${payload.card_id}/discard`:`/cards/${payload.card_id}/purge`;
  const old=await client.query<{method:string;path:string;request_hash:string}>('SELECT method,path,request_hash FROM operations WHERE user_id=$1 AND id=$2',[payload.user_id,payload.operation_id]);
  if(old.rowCount&&(old.rows[0].method!==method||old.rows[0].path!==path||old.rows[0].request_hash!==payload.request_hash))throw new Error('RECOVERY_OPERATION_MISMATCH');
  await client.query(`INSERT INTO operations(user_id,id,method,path,request_hash,condition_version,status,result)
    VALUES($1,$2,$3,$4,$5,$6,'completed',$7)
    ON CONFLICT(user_id,id) DO UPDATE SET status='completed',result=EXCLUDED.result,updated_at=now()`,[payload.user_id,payload.operation_id,method,path,payload.request_hash,payload.card_version-1,JSON.stringify({resource_id:payload.card_id,event_id:payload.id})]);
}

async function main():Promise<void>{
  if(process.env.RECOVERY_MODE!=='true')throw new Error('RECOVERY_MODE=true required');
  const db=new Database(),store=new IndependentEventStore();
  try{
    if(!await store.available())throw new Error('RECOVERY_EVENT_STORE_UNAVAILABLE');
    const auditor=new RecoveryAuditor(db,store,new EventKeys());
    const result=await auditor.quarantineIndependentEvents();
    const replay=await auditor.replayQuarantined();
    process.stdout.write(`${JSON.stringify({...result,...replay})}\n`);
    if(result.missing_cards>0||replay.blocked_cards>0)process.exitCode=2;
  }finally{await store.close();await db.onModuleDestroy();}
}
if(require.main===module)void main().catch(error=>{process.stderr.write(`${(error as Error).message}\n`);process.exitCode=1;});
