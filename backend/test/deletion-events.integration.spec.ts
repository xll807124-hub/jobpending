import { createHash, randomUUID } from 'node:crypto';
import { Database } from '../src/database';
import { DeletionEventWriter, DeletionPayload, EventKeys, EventReplicator, IndependentEventStore } from '../src/deletion-events';

function controlledPayload(userId:string,cardId:string,keys:EventKeys):DeletionPayload{
  const id=randomUUID(),operationId=randomUUID(),occurredAt=new Date().toISOString();
  const restoreExpiresAt=new Date(Date.now()+30*24*60*60*1000).toISOString();
  const zero={progress:0,status_events:0,actions:0,action_events:0};
  return {id,schema_version:1,user_id:userId,card_id:cardId,event_type:'deleted',occurred_at:occurredAt,operation_id:operationId,card_version:1,deleted_at:occurredAt,restore_expires_at:restoreExpiresAt,request_hash:createHash('sha256').update('controlled-test').digest('hex'),affected_action_snapshot:[],history_counts:{before:zero,after:zero},pre_state_fingerprint:keys.fingerprint({test:'before'}),post_state_fingerprint:keys.fingerprint({test:'after'}),integrity_key_version:keys.activeVersion,operation_result:{status:'processing',resource_id:cardId,restore_expires_at:restoreExpiresAt}};
}

const suite=process.env.DATABASE_URL&&process.env.EVENT_DATABASE_URL&&process.env.EVENT_HMAC_KEYS?describe:describe.skip;
suite('M3-03 independent deletion events',()=>{
  let db:Database,store:IndependentEventStore,keys:EventKeys,writer:DeletionEventWriter,replicator:EventReplicator,userId:string;
  beforeAll(async()=>{
    db=new Database();store=new IndependentEventStore();keys=new EventKeys();writer=new DeletionEventWriter(keys);replicator=new EventReplicator(db,store,keys);
    const user=await db.query<{id:string}>("INSERT INTO users(test_identity,display_name) VALUES('test_a','测试账号 A') ON CONFLICT(test_identity) DO UPDATE SET test_identity=EXCLUDED.test_identity RETURNING id");
    userId=user.rows[0].id;
  });
  afterAll(async()=>{await store?.close();await db?.onModuleDestroy();});
  async function record():Promise<DeletionPayload>{
    return db.transaction(async client=>{
      const card=await client.query<{id:string}>("INSERT INTO cards(user_id,title,source,discovered_on) VALUES($1,'M303 受控事件','本地测试','2026-12-01') RETURNING id",[userId]);
      const payload=controlledPayload(userId,card.rows[0].id,keys);
      await writer.record(client,payload);
      return payload;
    });
  }
  it('commits business row, immutable event and exact outbox payload together, then deduplicates copies',async()=>{
    const payload=await record();
    const rows=await db.query<{payload:DeletionPayload;outbox_payload:DeletionPayload;payload_hash:string;event_hmac:string}>(`SELECT e.payload,o.payload AS outbox_payload,e.payload_hash,e.event_hmac FROM deletion_events e JOIN outbox o ON o.event_id=e.id WHERE e.id=$1`,[payload.id]);
    expect(rows.rowCount).toBe(1);
    expect(rows.rows[0].outbox_payload).toEqual(rows.rows[0].payload);
    expect(keys.verify(rows.rows[0].payload,rows.rows[0].payload_hash,rows.rows[0].event_hmac)).toBe(true);
    expect(JSON.stringify(rows.rows[0].payload)).not.toContain('敏感正文');
    expect(await replicator.replicateOne()).toEqual({processed:true,delivered:true});
    expect(await store.count(payload.id)).toBe(1);
    await store.copy(payload,rows.rows[0].payload_hash,rows.rows[0].event_hmac,keys);
    expect(await store.count(payload.id)).toBe(1);
    const confirmed=await db.query<{delivered_at:Date|null}>('SELECT delivered_at FROM outbox WHERE event_id=$1',[payload.id]);
    expect(confirmed.rows[0].delivered_at).not.toBeNull();
    await expect(db.query('UPDATE deletion_events SET event_type=$2 WHERE id=$1',[payload.id,'restored'])).rejects.toBeDefined();
    await expect(db.query("UPDATE outbox SET payload=jsonb_set(payload,'{event_type}','\"restored\"') WHERE event_id=$1",[payload.id])).rejects.toBeDefined();
  });
  it('rolls back card, event and outbox together on controlled failure',async()=>{
    let cardId='';let eventId='';
    await expect(db.transaction(async client=>{
      const card=await client.query<{id:string}>("INSERT INTO cards(user_id,title,source,discovered_on) VALUES($1,'M303 回滚','本地测试','2026-12-01') RETURNING id",[userId]);
      cardId=card.rows[0].id;
      const payload=controlledPayload(userId,cardId,keys);eventId=payload.id;
      await writer.record(client,payload);
      throw new Error('injected rollback');
    })).rejects.toThrow('injected rollback');
    expect((await db.query('SELECT 1 FROM cards WHERE id=$1',[cardId])).rowCount).toBe(0);
    expect((await db.query('SELECT 1 FROM deletion_events WHERE id=$1',[eventId])).rowCount).toBe(0);
    expect((await db.query('SELECT 1 FROM outbox WHERE event_id=$1',[eventId])).rowCount).toBe(0);
  });
  it('records safe failure state when store is unavailable and retries after recovery',async()=>{
    const payload=await record();
    const unavailable=new IndependentEventStore('postgresql://postgres@127.0.0.1:55434/gap_missing');
    try{
      expect(await unavailable.available()).toBe(false);
      const failed=await new EventReplicator(db,unavailable,keys).replicateOne();
      expect(failed).toEqual({processed:true,delivered:false,error_code:'EVENT_STORE_UNAVAILABLE'});
      const pending=await db.query<{attempts:number;last_error_code:string;delivered_at:Date|null}>('SELECT attempts,last_error_code,delivered_at FROM outbox WHERE event_id=$1',[payload.id]);
      expect(pending.rows[0]).toMatchObject({attempts:1,last_error_code:'EVENT_STORE_UNAVAILABLE',delivered_at:null});
      await db.query('UPDATE outbox SET next_attempt_at=now() WHERE event_id=$1',[payload.id]);
      expect(await replicator.replicateOne()).toEqual({processed:true,delivered:true});
      expect(await store.count(payload.id)).toBe(1);
    }finally{await unavailable.close();}
  });
  it('rejects body fields, tampering and missing key versions',async()=>{
    const payload=await record();
    const row=await db.query<{payload_hash:string;event_hmac:string}>('SELECT payload_hash,event_hmac FROM deletion_events WHERE id=$1',[payload.id]);
    const modified={...payload,request_hash:'0'.repeat(64)};
    expect(keys.verify(modified,row.rows[0].payload_hash,row.rows[0].event_hmac)).toBe(false);
    await expect(store.copy(modified,row.rows[0].payload_hash,row.rows[0].event_hmac,keys)).rejects.toThrow('EVENT_INTEGRITY_MISMATCH');
    const withBody={...payload,title:'敏感正文'} as DeletionPayload;
    await expect(db.transaction(client=>writer.record(client,withBody))).rejects.toThrow('EVENT_PAYLOAD_INVALID');
    const old=process.env.EVENT_HMAC_KEYS;
    process.env.EVENT_HMAC_KEYS=JSON.stringify({'local-v2':'a-different-local-key-with-32-bytes-minimum'});
    process.env.EVENT_HMAC_ACTIVE_VERSION='local-v2';
    try{expect(new EventKeys().verify(payload,row.rows[0].payload_hash,row.rows[0].event_hmac)).toBe(false);}finally{
      process.env.EVENT_HMAC_KEYS=old;process.env.EVENT_HMAC_ACTIVE_VERSION='local-v1';
    }
    expect(await replicator.replicateOne()).toEqual({processed:true,delivered:true});
  });
});
