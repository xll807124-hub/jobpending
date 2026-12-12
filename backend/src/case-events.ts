import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { Pool, PoolClient } from 'pg';
import { Database } from './database';

export type CaseEventPayload={
  id:string;schema_version:1|2|3|4;case_id:string;case_version:number;user_id:string;card_id:string;
  event_type:'quarantined'|'hold_started'|'hold_resolved'|'unquarantined'|'notice_written'|'dispute_opened'|'case_decided'|'case_escalated'|'case_closed'|'evidence_extended'|'supporting_material_submitted';
  occurred_at:string;hold_started_at:string|null;hold_ended_at:string|null;
  original_expires_at:string|null;effective_expires_at:string|null;notice_id:string|null;
  integrity_key_version:string;
  dispute_deadline_at?:string|null;cleanup_after?:string|null;case_status?:string;
  operation_id?:string|null;operation_request_hash?:string|null;dispute_id?:string|null;notice_type?:string|null;
  supporting_material_id?:string|null;content_hmac?:string|null;
};
type StoredCaseEvent={event_id:string;payload:CaseEventPayload;payload_hash:string;event_hmac:string};
type OutboxRow=StoredCaseEvent&{id:string;attempts:number};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function stable(value:unknown):string{
  if(Array.isArray(value))return `[${value.map(stable).join(',')}]`;
  if(value!==null&&typeof value==='object')return `{${Object.keys(value).sort().map(key=>`${JSON.stringify(key)}:${stable((value as Record<string,unknown>)[key])}`).join(',')}}`;
  return JSON.stringify(value);
}
function valid(payload:CaseEventPayload):boolean{
  const keys=['id','schema_version','case_id','case_version','user_id','card_id','event_type','occurred_at','hold_started_at','hold_ended_at','original_expires_at','effective_expires_at','notice_id','integrity_key_version'];
  const version2=['dispute_deadline_at','cleanup_after','case_status'];
  const version3=['operation_id','operation_request_hash','dispute_id','notice_type'];
  const version4=['supporting_material_id','content_hmac'];
  const expected=payload.schema_version===4?[...keys,...version2,...version3,...version4]:payload.schema_version===3?[...keys,...version2,...version3]:payload.schema_version===2?[...keys,...version2]:keys;
  return Object.keys(payload).length===expected.length&&Object.keys(payload).every(key=>expected.includes(key))&&[1,2,3,4].includes(payload.schema_version)
    &&[payload.id,payload.case_id,payload.user_id,payload.card_id].every(value=>uuid.test(value))
    &&Number.isSafeInteger(payload.case_version)&&payload.case_version>0
    &&['quarantined','hold_started','hold_resolved','unquarantined','notice_written','dispute_opened','case_decided','case_escalated','case_closed','evidence_extended','supporting_material_submitted'].includes(payload.event_type)
    &&!Number.isNaN(Date.parse(payload.occurred_at))
    &&[payload.hold_started_at,payload.hold_ended_at,payload.original_expires_at,payload.effective_expires_at].every(value=>value===null||!Number.isNaN(Date.parse(value)))
    &&(payload.notice_id===null||uuid.test(payload.notice_id))&&/^[A-Za-z0-9._-]{1,64}$/.test(payload.integrity_key_version)
    &&(payload.schema_version===1||([payload.dispute_deadline_at,payload.cleanup_after].every(value=>value===null||typeof value==='string'&&!Number.isNaN(Date.parse(value)))&&typeof payload.case_status==='string'))
    &&(payload.schema_version<3||((payload.operation_id===null||typeof payload.operation_id==='string'&&uuid.test(payload.operation_id))
      &&(payload.operation_request_hash===null||typeof payload.operation_request_hash==='string'&&/^[0-9a-f]{64}$/.test(payload.operation_request_hash))
      &&(payload.dispute_id===null||typeof payload.dispute_id==='string'&&uuid.test(payload.dispute_id))
      &&(payload.notice_type===null||typeof payload.notice_type==='string'&&payload.notice_type.length<=64)))
    &&(payload.schema_version!==4||((payload.supporting_material_id===null||typeof payload.supporting_material_id==='string'&&uuid.test(payload.supporting_material_id))
      &&(payload.content_hmac===null||typeof payload.content_hmac==='string'&&/^[0-9a-f]{64}$/.test(payload.content_hmac))))
    &&(payload.event_type!=='supporting_material_submitted'||(payload.schema_version===4&&!!payload.supporting_material_id&&!!payload.operation_id&&!!payload.operation_request_hash&&!!payload.content_hmac));
}
export class CaseEventKeys{
  private readonly versions:Record<string,string>;
  readonly activeVersion:string;
  constructor(){
    try{this.versions=JSON.parse(process.env.EVENT_HMAC_KEYS||'') as Record<string,string>;}catch{throw new Error('EVENT_HMAC_KEYS invalid');}
    this.activeVersion=process.env.EVENT_HMAC_ACTIVE_VERSION||'';
    if(!this.activeVersion||!this.versions[this.activeVersion]||Object.values(this.versions).some(value=>typeof value!=='string'||Buffer.byteLength(value)<32))throw new Error('EVENT_HMAC_KEYS invalid');
  }
  private key(version:string):Buffer{const value=this.versions[version];if(!value)throw new Error('EVENT_KEY_UNAVAILABLE');return Buffer.from(value);}
  contentHmac(content:string):string{return createHmac('sha256',this.key(this.activeVersion)).update(content).digest('hex');}
  sign(payload:CaseEventPayload):{payloadHash:string;eventHmac:string}{
    if(!valid(payload)||payload.integrity_key_version!==this.activeVersion)throw new Error('CASE_EVENT_PAYLOAD_INVALID');
    const canonical=stable(payload);
    return {payloadHash:createHash('sha256').update(canonical).digest('hex'),eventHmac:createHmac('sha256',this.key(payload.integrity_key_version)).update(canonical).digest('hex')};
  }
  verify(payload:CaseEventPayload,hash:string,hmac:string):boolean{
    try{
      if(!valid(payload)||!/^[0-9a-f]{64}$/.test(hash)||!/^[0-9a-f]{64}$/.test(hmac))return false;
      const canonical=stable(payload),expectedHash=createHash('sha256').update(canonical).digest(),expectedHmac=createHmac('sha256',this.key(payload.integrity_key_version)).update(canonical).digest();
      return timingSafeEqual(expectedHash,Buffer.from(hash,'hex'))&&timingSafeEqual(expectedHmac,Buffer.from(hmac,'hex'));
    }catch{return false;}
  }
}
export class CaseEventWriter{
  constructor(private readonly keys:CaseEventKeys){}
  async record(client:PoolClient,payload:CaseEventPayload):Promise<void>{
    const {payloadHash,eventHmac}=this.keys.sign(payload);
    await client.query(`INSERT INTO recovery_case_events(id,case_id,case_version,user_id,card_id,event_type,occurred_at,payload,payload_hash,event_hmac,integrity_key_version)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,[payload.id,payload.case_id,payload.case_version,payload.user_id,payload.card_id,payload.event_type,payload.occurred_at,JSON.stringify(payload),payloadHash,eventHmac,payload.integrity_key_version]);
    await client.query('INSERT INTO recovery_case_outbox(event_id,payload,payload_hash,event_hmac) VALUES($1,$2,$3,$4)',[payload.id,JSON.stringify(payload),payloadHash,eventHmac]);
  }
}
export class IndependentCaseEventStore{
  private readonly pool:Pool;
  constructor(url=process.env.EVENT_DATABASE_URL){
    if(!url||!process.env.DATABASE_URL||url===process.env.DATABASE_URL)throw new Error('EVENT_DATABASE_URL must be separate from DATABASE_URL');
    this.pool=new Pool({connectionString:url,max:2,connectionTimeoutMillis:1500});
  }
  async close():Promise<void>{await this.pool.end();}
  async available():Promise<boolean>{try{await this.pool.query('SELECT 1 FROM independent_recovery_case_events LIMIT 1');return true;}catch{return false;}}
  async copy(row:StoredCaseEvent,keys:CaseEventKeys):Promise<void>{
    if(!keys.verify(row.payload,row.payload_hash,row.event_hmac)||row.event_id!==row.payload.id)throw new Error('EVENT_INTEGRITY_MISMATCH');
    const client=await this.pool.connect();
    try{
      await client.query('BEGIN');
      await client.query(`INSERT INTO independent_recovery_case_events(event_id,case_id,case_version,user_id,card_id,payload,payload_hash,event_hmac)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(event_id) DO NOTHING`,[row.event_id,row.payload.case_id,row.payload.case_version,row.payload.user_id,row.payload.card_id,JSON.stringify(row.payload),row.payload_hash,row.event_hmac]);
      const found=await client.query<StoredCaseEvent>('SELECT event_id,payload,payload_hash,event_hmac FROM independent_recovery_case_events WHERE event_id=$1',[row.event_id]);
      const previous=found.rows[0];
      if(!previous||!keys.verify(previous.payload,previous.payload_hash,previous.event_hmac)||stable(previous.payload)!==stable(row.payload))throw new Error('EVENT_INTEGRITY_MISMATCH');
      await client.query('COMMIT');
    }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
  }
  async listAll():Promise<StoredCaseEvent[]>{const rows=await this.pool.query<StoredCaseEvent>('SELECT event_id,payload,payload_hash,event_hmac FROM independent_recovery_case_events ORDER BY case_id,case_version');return rows.rows;}
}
export class CaseEventReplicator{
  constructor(private readonly db:Database,private readonly store:IndependentCaseEventStore,private readonly keys:CaseEventKeys){}
  async replicateOne():Promise<{processed:boolean;delivered:boolean;error_code?:string}>{
    return this.db.transaction(async client=>{
      const found=await client.query<OutboxRow>(`SELECT id,event_id,payload,payload_hash,event_hmac,attempts FROM recovery_case_outbox
        WHERE delivered_at IS NULL AND next_attempt_at<=now() ORDER BY next_attempt_at,id LIMIT 1 FOR UPDATE SKIP LOCKED`);
      if(!found.rowCount)return {processed:false,delivered:false};
      const row=found.rows[0];
      try{
        await this.store.copy(row,this.keys);
        await client.query('UPDATE recovery_case_outbox SET delivered_at=now(),attempts=attempts+1,last_error_code=NULL WHERE id=$1',[row.id]);
        return {processed:true,delivered:true};
      }catch(error){
        const code=error instanceof Error&&error.message==='EVENT_INTEGRITY_MISMATCH'?'EVENT_INTEGRITY_MISMATCH':'EVENT_STORE_UNAVAILABLE';
        const delay=Math.min(2**Math.min(row.attempts,8),300);
        await client.query("UPDATE recovery_case_outbox SET attempts=attempts+1,last_error_code=$2,next_attempt_at=now()+($3::int*interval '1 second') WHERE id=$1",[row.id,code,delay]);
        return {processed:true,delivered:false,error_code:code};
      }
    });
  }
}
