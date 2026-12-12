import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { Database } from '../src/database';
import { DataControlService } from '../src/data-control';
import { DeletionPayload, EventKeys, IndependentEventStore } from '../src/deletion-events';
import { RecoveryAuditor } from '../src/recovery-audit';

const suite=process.env.DATABASE_URL&&process.env.EVENT_DATABASE_URL&&process.env.EVENT_HMAC_KEYS&&process.env.TEST_SESSION_SECRET?describe:describe.skip;

suite('M3-08 recovery audit replay',()=>{
  let db:Database,pool:Pool,store:IndependentEventStore,keys:EventKeys,userId:string;
  beforeAll(async()=>{
    process.env.NODE_ENV='test';
    process.env.RECOVERY_MODE='true';
    db=new Database();pool=new Pool({connectionString:process.env.DATABASE_URL});store=new IndependentEventStore();keys=new EventKeys();
    const user=await pool.query<{id:string}>("INSERT INTO users(test_identity,display_name) VALUES('test_a','测试账号 A') ON CONFLICT(test_identity) DO UPDATE SET test_identity=EXCLUDED.test_identity RETURNING id");
    userId=user.rows[0].id;
  });
  afterAll(async()=>{delete process.env.RECOVERY_MODE;await store?.close();await pool?.end();await db?.onModuleDestroy();});

  async function seedCard():Promise<{cardId:string;payload:DeletionPayload;payloadHash:string;eventHmac:string}>{
    const card=await pool.query<{id:string}>("INSERT INTO cards(user_id,title,source,discovered_on) VALUES($1,$2,'M308 QA','2026-12-01') RETURNING id",[userId,`重放 ${randomUUID()}`]);
    const cardId=card.rows[0].id;
    const action=await pool.query<{id:string}>("INSERT INTO actions(user_id,card_id,content,due_on,status) VALUES($1,$2,'待跟进','2026-12-08','pending') RETURNING id",[userId,cardId]);
    const data=new DataControlService(db);
    const before=await db.transaction(client=>data.recoveryState(client,userId,cardId));
    const endedAt=new Date().toISOString();
    const eventId=randomUUID(),opId=randomUUID(),actionEventId=randomUUID(),occurredAt=new Date().toISOString();
    await pool.query("UPDATE actions SET status='ended',version=2,ended_at=$2,end_reason='卡片删除',updated_at=now() WHERE id=$1",[action.rows[0].id,endedAt]);
    await pool.query("INSERT INTO action_events(id,user_id,action_id,event_type,old_due_on,occurred_at) VALUES($1,$2,$3,'ended','2026-12-08',$4)",[actionEventId,userId,action.rows[0].id,occurredAt]);
    await pool.query('UPDATE cards SET deleted_at=$2,version=2,updated_at=now() WHERE id=$1',[cardId,occurredAt]);
    const after=await db.transaction(client=>data.recoveryState(client,userId,cardId));
    const payload:DeletionPayload={
      id:eventId,schema_version:1,user_id:userId,card_id:cardId,event_type:'deleted',occurred_at:occurredAt,operation_id:opId,card_version:2,
      deleted_at:occurredAt,restore_expires_at:new Date(Date.parse(occurredAt)+30*86400000).toISOString(),request_hash:'0'.repeat(64),
      affected_action_snapshot:[{action_id:action.rows[0].id,ended_at:endedAt,reason:'卡片删除',event:{id:actionEventId,action_id:action.rows[0].id,event_type:'ended',old_due_on:'2026-12-08',new_due_on:null,occurred_at:occurredAt}}],
      history_counts:{before:{progress:before.progress.length,status_events:before.status_events.length,actions:before.actions.length,action_events:before.action_events.length},after:{progress:after.progress.length,status_events:after.status_events.length,actions:after.actions.length,action_events:after.action_events.length}},
      pre_state_fingerprint:keys.fingerprint(before),post_state_fingerprint:keys.fingerprint(after),integrity_key_version:keys.activeVersion,
      operation_result:{status:'processing',resource_id:cardId,restore_expires_at:new Date(Date.parse(occurredAt)+30*86400000).toISOString()}
    };
    const signed=keys.sign(payload);
    await store.copy(payload,signed.payloadHash,signed.eventHmac,keys);
    await pool.query('UPDATE cards SET deleted_at=NULL,version=1,updated_at=now() WHERE id=$1',[cardId]);
    await pool.query("UPDATE actions SET status='pending',version=1,ended_at=NULL,end_reason=NULL,updated_at=now() WHERE id=$1",[action.rows[0].id]);
    await pool.query('DELETE FROM action_events WHERE id=$1',[actionEventId]);
    return {cardId,payload,payloadHash:signed.payloadHash,eventHmac:signed.eventHmac};
  }

  it('fails closed when the independent event store is unavailable',async()=>{
    const previous=process.env.EVENT_DATABASE_URL;
    process.env.EVENT_DATABASE_URL='postgresql://gapqa@127.0.0.1:1/does_not_exist';
    const bad=new IndependentEventStore();
    try{
      const auditor=new RecoveryAuditor(db,bad,keys);
      await expect(auditor.quarantineIndependentEvents()).rejects.toThrow('RECOVERY_EVENT_STORE_UNAVAILABLE');
      await expect(auditor.replayQuarantined()).rejects.toThrow('RECOVERY_EVENT_STORE_UNAVAILABLE');
      const gate=await pool.query<{state:string}>('SELECT state FROM recovery_read_gate WHERE singleton=true');
      expect(gate.rows[0].state).toBe('closed');
    }finally{await bad.close();process.env.EVENT_DATABASE_URL=previous;}
  });

  it('replays deleted card metadata once and keeps the recovery gate closed',async()=>{
    const {cardId,payload}=await seedCard();
    const auditor=new RecoveryAuditor(db,store,keys);
    expect(await auditor.quarantineIndependentEvents()).toMatchObject({events:expect.any(Number),quarantined_cards:1,missing_cards:0});
    expect(await auditor.replayQuarantined()).toMatchObject({replayed:1,blocked_cards:0});
    const card=await pool.query<{version:number;deleted_at:Date}>('SELECT version,deleted_at FROM cards WHERE id=$1',[cardId]);
    expect(card.rows[0].version).toBe(2);
    expect(card.rows[0].deleted_at.toISOString()).toBe(payload.deleted_at);
    expect((await pool.query('SELECT 1 FROM actions WHERE card_id=$1 AND status=$2',[cardId,'ended'])).rowCount).toBe(1);
    expect((await pool.query('SELECT 1 FROM action_events WHERE id=$1',[payload.affected_action_snapshot[0].event.id])).rowCount).toBe(1);
    expect((await pool.query('SELECT 1 FROM operations WHERE user_id=$1 AND id=$2',[userId,payload.operation_id])).rowCount).toBe(1);
    expect((await pool.query<{state:string}>('SELECT state FROM recovery_read_gate WHERE singleton=true')).rows[0].state).toBe('closed');
    expect(await auditor.replayQuarantined()).toMatchObject({replayed:0,blocked_cards:0});
  });

  it('blocks same-count body changes without writing incomplete primary events',async()=>{
    const {cardId,payload}=await seedCard();
    await pool.query('UPDATE cards SET title=$2 WHERE id=$1',[cardId,`篡改 ${randomUUID()}`]);
    const auditor=new RecoveryAuditor(db,store,keys);
    expect(await auditor.quarantineIndependentEvents()).toMatchObject({quarantined_cards:1});
    expect(await auditor.replayQuarantined()).toMatchObject({replayed:0,blocked_cards:1});
    expect((await pool.query('SELECT 1 FROM deletion_events WHERE id=$1',[payload.id])).rowCount).toBe(0);
    expect((await pool.query('SELECT 1 FROM recovery_quarantines WHERE card_id=$1 AND resolved_at IS NULL',[cardId])).rowCount).toBe(1);
  });
});
