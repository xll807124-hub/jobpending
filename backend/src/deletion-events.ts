import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { Pool, PoolClient } from 'pg';
import { Database } from './database';

export type HistoryCounts={progress:number;status_events:number;actions:number;action_events:number};
export type ActionSnapshot={action_id:string;ended_at:string;reason:'卡片删除'|'卡片状态变化';event:{id:string;action_id:string;event_type:'card_terminal'|'ended';old_due_on:string|null;new_due_on:string|null;occurred_at:string}};
export type DeletionPayload={
  id:string;schema_version:1;user_id:string;card_id:string;event_type:'deleted'|'restored'|'purged'|'user_discarded';occurred_at:string;operation_id:string;card_version:number;
  deleted_at:string|null;restore_expires_at:string|null;request_hash:string;affected_action_snapshot:ActionSnapshot[];
  history_counts:{before:HistoryCounts;after:HistoryCounts};pre_state_fingerprint:string;post_state_fingerprint:string;
  integrity_key_version:string;operation_result:{status:'processing'|'completed';resource_id:string;restore_expires_at:string|null};
};
type PrimaryRow={id:string;event_id:string;payload:DeletionPayload;payload_hash:string;event_hmac:string;attempts:number};
type CopyRow={payload:DeletionPayload;payload_hash:string;event_hmac:string};
export type IndependentDeletionEvent=CopyRow&{event_id:string};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const hex=/^[0-9a-f]{64}$/;
const keys=['id','schema_version','user_id','card_id','event_type','occurred_at','operation_id','card_version','deleted_at','restore_expires_at','request_hash','affected_action_snapshot','history_counts','pre_state_fingerprint','post_state_fingerprint','integrity_key_version','operation_result'];
function stable(value:unknown):string{
  if(value instanceof Date)return JSON.stringify(value.toISOString());
  if(Array.isArray(value))return `[${value.map(stable).join(',')}]`;
  if(value!==null&&typeof value==='object')return `{${Object.keys(value).sort().map(key=>`${JSON.stringify(key)}:${stable((value as Record<string,unknown>)[key])}`).join(',')}}`;
  return JSON.stringify(value);
}
function validTime(value:unknown):value is string{return typeof value==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)&&!Number.isNaN(Date.parse(value));}
function exactKeys(value:unknown,allowed:string[]):value is Record<string,unknown>{return !!value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===allowed.length&&Object.keys(value).every(key=>allowed.includes(key));}
function counts(value:unknown):value is HistoryCounts{return exactKeys(value,['progress','status_events','actions','action_events'])&&Object.values(value).every(n=>Number.isSafeInteger(n)&&Number(n)>=0);}
function validate(payload:DeletionPayload):void{
  if(!exactKeys(payload,keys))throw new Error('EVENT_PAYLOAD_INVALID');
  if(!exactKeys(payload.operation_result,['status','resource_id','restore_expires_at']))throw new Error('EVENT_PAYLOAD_INVALID');
  if(payload.schema_version!==1||!uuid.test(payload.id)||!uuid.test(payload.user_id)||!uuid.test(payload.card_id)||!uuid.test(payload.operation_id)||!uuid.test(payload.operation_result.resource_id))throw new Error('EVENT_PAYLOAD_INVALID');
  if(!['deleted','restored','purged','user_discarded'].includes(payload.event_type)||!validTime(payload.occurred_at)||!Number.isSafeInteger(payload.card_version)||payload.card_version<1)throw new Error('EVENT_PAYLOAD_INVALID');
  if(payload.deleted_at!==null&&!validTime(payload.deleted_at)||payload.restore_expires_at!==null&&!validTime(payload.restore_expires_at))throw new Error('EVENT_PAYLOAD_INVALID');
  if(!hex.test(payload.request_hash)||!hex.test(payload.pre_state_fingerprint)||!hex.test(payload.post_state_fingerprint))throw new Error('EVENT_PAYLOAD_INVALID');
  if(!Array.isArray(payload.affected_action_snapshot)||!exactKeys(payload.history_counts,['before','after'])||!counts(payload.history_counts.before)||!counts(payload.history_counts.after))throw new Error('EVENT_PAYLOAD_INVALID');
  for(const item of payload.affected_action_snapshot){
    if(!exactKeys(item,['action_id','ended_at','reason','event'])||!uuid.test(item.action_id)||!validTime(item.ended_at)||!['卡片删除','卡片状态变化'].includes(item.reason))throw new Error('EVENT_PAYLOAD_INVALID');
    const event=item.event;
    if(!exactKeys(event,['id','action_id','event_type','old_due_on','new_due_on','occurred_at'])||!uuid.test(event.id)||event.action_id!==item.action_id||!['card_terminal','ended'].includes(event.event_type)||!validTime(event.occurred_at))throw new Error('EVENT_PAYLOAD_INVALID');
    if(event.old_due_on!==null&&!/^\d{4}-\d{2}-\d{2}$/.test(event.old_due_on)||event.new_due_on!==null&&!/^\d{4}-\d{2}-\d{2}$/.test(event.new_due_on))throw new Error('EVENT_PAYLOAD_INVALID');
  }
  if(!exactKeys(payload.operation_result,['status','resource_id','restore_expires_at'])||!['processing','completed'].includes(payload.operation_result.status)||payload.operation_result.resource_id!==payload.card_id||payload.operation_result.restore_expires_at!==payload.restore_expires_at)throw new Error('EVENT_PAYLOAD_INVALID');
  if(!/^[A-Za-z0-9._-]{1,64}$/.test(payload.integrity_key_version))throw new Error('EVENT_PAYLOAD_INVALID');
}

export class EventKeys{
  private readonly versions:Record<string,string>;
  readonly activeVersion:string;
  constructor(){
    const raw=process.env.EVENT_HMAC_KEYS||'';
    try{this.versions=JSON.parse(raw) as Record<string,string>;}catch{throw new Error('EVENT_HMAC_KEYS invalid');}
    this.activeVersion=process.env.EVENT_HMAC_ACTIVE_VERSION||'';
    if(!this.activeVersion||!this.versions[this.activeVersion]||Object.values(this.versions).some(value=>typeof value!=='string'||Buffer.byteLength(value)<32))throw new Error('EVENT_HMAC_KEYS invalid');
  }
  private key(version:string):Buffer{const value=this.versions[version];if(!value)throw new Error('EVENT_KEY_UNAVAILABLE');return Buffer.from(value);}
  fingerprint(state:unknown,version=this.activeVersion):string{return createHmac('sha256',this.key(version)).update(stable(state)).digest('hex');}
  sign(payload:DeletionPayload):{payloadHash:string;eventHmac:string}{
    validate(payload);
    if(payload.integrity_key_version!==this.activeVersion)throw new Error('EVENT_KEY_VERSION_NOT_ACTIVE');
    const canonical=stable(payload);
    return {payloadHash:createHash('sha256').update(canonical).digest('hex'),eventHmac:createHmac('sha256',this.key(payload.integrity_key_version)).update(canonical).digest('hex')};
  }
  verify(payload:DeletionPayload,payloadHash:string,eventHmac:string):boolean{
    try{
      validate(payload);
      const canonical=stable(payload);
      const expectedHash=createHash('sha256').update(canonical).digest();
      const expectedHmac=createHmac('sha256',this.key(payload.integrity_key_version)).update(canonical).digest();
      const actualHash=Buffer.from(payloadHash,'hex'),actualHmac=Buffer.from(eventHmac,'hex');
      return actualHash.length===expectedHash.length&&actualHmac.length===expectedHmac.length&&timingSafeEqual(actualHash,expectedHash)&&timingSafeEqual(actualHmac,expectedHmac);
    }catch{return false;}
  }
}

export class DeletionEventWriter{
  constructor(private readonly keys:EventKeys){}
  async record(client:PoolClient,payload:DeletionPayload):Promise<void>{
    const {payloadHash,eventHmac}=this.keys.sign(payload);
    await client.query(`INSERT INTO deletion_events(id,schema_version,user_id,card_id,event_type,occurred_at,operation_id,card_version,deleted_at,restore_expires_at,request_hash,affected_action_snapshot,history_counts,pre_state_fingerprint,post_state_fingerprint,integrity_key_version,operation_result,payload,payload_hash,event_hmac)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)`,[
      payload.id,payload.schema_version,payload.user_id,payload.card_id,payload.event_type,payload.occurred_at,payload.operation_id,payload.card_version,payload.deleted_at,payload.restore_expires_at,payload.request_hash,JSON.stringify(payload.affected_action_snapshot),JSON.stringify(payload.history_counts),payload.pre_state_fingerprint,payload.post_state_fingerprint,payload.integrity_key_version,JSON.stringify(payload.operation_result),JSON.stringify(payload),payloadHash,eventHmac]);
    await client.query('INSERT INTO outbox(event_id,schema_version,payload,payload_hash,event_hmac) VALUES($1,$2,$3,$4,$5)',[payload.id,payload.schema_version,JSON.stringify(payload),payloadHash,eventHmac]);
  }
}

export class IndependentEventStore{
  private readonly pool:Pool;
  constructor(url=process.env.EVENT_DATABASE_URL){
    if(!url||!process.env.DATABASE_URL||url===process.env.DATABASE_URL)throw new Error('EVENT_DATABASE_URL must be separate from DATABASE_URL');
    this.pool=new Pool({connectionString:url,max:2,connectionTimeoutMillis:5000});
  }
  async close():Promise<void>{await this.pool.end();}
  async available():Promise<boolean>{try{await this.pool.query('SELECT 1 FROM independent_deletion_events LIMIT 1');return true;}catch{return false;}}
  async copy(payload:DeletionPayload,payloadHash:string,eventHmac:string,keys:EventKeys):Promise<void>{
    if(!keys.verify(payload,payloadHash,eventHmac))throw new Error('EVENT_INTEGRITY_MISMATCH');
    const client=await this.pool.connect();
    try{
      await client.query('BEGIN');
      await client.query(`INSERT INTO independent_deletion_events(event_id,schema_version,user_id,card_id,card_version,payload,payload_hash,event_hmac)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(event_id) DO NOTHING`,[payload.id,payload.schema_version,payload.user_id,payload.card_id,payload.card_version,JSON.stringify(payload),payloadHash,eventHmac]);
      const found=await client.query<CopyRow>('SELECT payload,payload_hash,event_hmac FROM independent_deletion_events WHERE event_id=$1',[payload.id]);
      const existing=found.rows[0];
      if(!existing||!keys.verify(existing.payload,existing.payload_hash,existing.event_hmac)||stable(existing.payload)!==stable(payload))throw new Error('EVENT_INTEGRITY_MISMATCH');
      await client.query('COMMIT');
    }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
  }
  async count(eventId:string):Promise<number>{const found=await this.pool.query<{count:number}>('SELECT count(*)::int AS count FROM independent_deletion_events WHERE event_id=$1',[eventId]);return found.rows[0].count;}
  async listAll():Promise<IndependentDeletionEvent[]>{
    const found=await this.pool.query<IndependentDeletionEvent>('SELECT event_id,payload,payload_hash,event_hmac FROM independent_deletion_events ORDER BY user_id,card_id,card_version,event_id');
    return found.rows;
  }
}

export type ReplicationResult={processed:boolean;delivered:boolean;error_code?:'EVENT_STORE_UNAVAILABLE'|'EVENT_INTEGRITY_MISMATCH'};
export class EventReplicator{
  constructor(private readonly db:Database,private readonly store:IndependentEventStore,private readonly keys:EventKeys){}
  async replicateOne():Promise<ReplicationResult>{
    return this.db.transaction(async client=>{
      const found=await client.query<PrimaryRow>(`SELECT id,event_id,payload,payload_hash,event_hmac,attempts FROM outbox
        WHERE delivered_at IS NULL AND next_attempt_at<=now() ORDER BY next_attempt_at,id LIMIT 1 FOR UPDATE SKIP LOCKED`);
      if(!found.rowCount)return {processed:false,delivered:false};
      const row=found.rows[0];
      let code:ReplicationResult['error_code'];
      try{
        if(!this.keys.verify(row.payload,row.payload_hash,row.event_hmac))throw new Error('EVENT_INTEGRITY_MISMATCH');
        await this.store.copy(row.payload,row.payload_hash,row.event_hmac,this.keys);
        await client.query('UPDATE outbox SET delivered_at=now(),attempts=attempts+1,last_error_code=NULL WHERE id=$1',[row.id]);
        return {processed:true,delivered:true};
      }catch(error){
        code=error instanceof Error&&error.message==='EVENT_INTEGRITY_MISMATCH'?'EVENT_INTEGRITY_MISMATCH':'EVENT_STORE_UNAVAILABLE';
      }
      const delay=Math.min(2**Math.min(row.attempts,8),300);
      await client.query("UPDATE outbox SET attempts=attempts+1,last_error_code=$2,next_attempt_at=now()+($3::int*interval '1 second') WHERE id=$1",[row.id,code,delay]);
      return {processed:true,delivered:false,error_code:code};
    });
  }
}

