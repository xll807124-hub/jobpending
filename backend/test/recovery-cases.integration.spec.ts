import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { Database } from '../src/database';
import { DataControlService } from '../src/data-control';
import { DeletionPayload, EventKeys, IndependentEventStore } from '../src/deletion-events';
import { CaseEventKeys, CaseEventReplicator, IndependentCaseEventStore } from '../src/case-events';
import { RecoveryAuditor } from '../src/recovery-audit';
import { RecoveryCaseService } from '../src/recovery-cases';

const suite=process.env.DATABASE_URL&&process.env.EVENT_DATABASE_URL&&process.env.EVENT_HMAC_KEYS?describe:describe.skip;

suite('M3-09 recovery case hold and release',()=>{
  let db:Database,pool:Pool,deletionStore:IndependentEventStore,caseStore:IndependentCaseEventStore,deletionKeys:EventKeys,caseKeys:CaseEventKeys,userId:string;
  beforeAll(async()=>{
    process.env.NODE_ENV='test';
    process.env.RECOVERY_MODE='true';
    db=new Database();pool=new Pool({connectionString:process.env.DATABASE_URL});
    deletionStore=new IndependentEventStore();caseStore=new IndependentCaseEventStore();
    deletionKeys=new EventKeys();caseKeys=new CaseEventKeys();
    const user=await pool.query<{id:string}>("INSERT INTO users(test_identity,display_name) VALUES('test_a','测试账号 A') ON CONFLICT(test_identity) DO UPDATE SET test_identity=EXCLUDED.test_identity RETURNING id");
    userId=user.rows[0].id;
  });
  afterAll(async()=>{
    delete process.env.RECOVERY_MODE;delete process.env.PURGE_TEST_NOW;
    await caseStore?.close();await deletionStore?.close();await pool?.end();await db?.onModuleDestroy();
  });

  async function seedDeletedCard(deletedAt:string):Promise<{cardId:string;payload:DeletionPayload}>{
    const card=await pool.query<{id:string}>("INSERT INTO cards(user_id,title,source,discovered_on,version) VALUES($1,$2,'M309 QA','2026-12-01',1) RETURNING id",[userId,`冻结 ${randomUUID()}`]);
    const cardId=card.rows[0].id;
    const data=new DataControlService(db);
    const before=await db.transaction(client=>data.recoveryState(client,userId,cardId));
    await pool.query('UPDATE cards SET deleted_at=$2,version=2,updated_at=now() WHERE id=$1',[cardId,deletedAt]);
    const after=await db.transaction(client=>data.recoveryState(client,userId,cardId));
    const expires=new Date(Date.parse(deletedAt)+30*86400000).toISOString();
    const payload:DeletionPayload={
      id:randomUUID(),schema_version:1,user_id:userId,card_id:cardId,event_type:'deleted',occurred_at:deletedAt,operation_id:randomUUID(),card_version:2,
      deleted_at:deletedAt,restore_expires_at:expires,request_hash:'0'.repeat(64),affected_action_snapshot:[],
      history_counts:{before:{progress:before.progress.length,status_events:before.status_events.length,actions:before.actions.length,action_events:before.action_events.length},after:{progress:after.progress.length,status_events:after.status_events.length,actions:after.actions.length,action_events:after.action_events.length}},
      pre_state_fingerprint:deletionKeys.fingerprint(before),post_state_fingerprint:deletionKeys.fingerprint(after),integrity_key_version:deletionKeys.activeVersion,
      operation_result:{status:'processing',resource_id:cardId,restore_expires_at:expires}
    };
    const signed=deletionKeys.sign(payload);
    await deletionStore.copy(payload,signed.payloadHash,signed.eventHmac,deletionKeys);
    await pool.query('UPDATE cards SET deleted_at=NULL,version=1,updated_at=now() WHERE id=$1',[cardId]);
    const auditor=new RecoveryAuditor(db,deletionStore,deletionKeys);
    expect(await auditor.quarantineIndependentEvents()).toMatchObject({quarantined_cards:1});
    expect(await auditor.replayQuarantined()).toMatchObject({replayed:1,blocked_cards:0});
    return {cardId,payload};
  }

  it('rejects case open when the independent deletion event store is unavailable',async()=>{
    const previous=process.env.EVENT_DATABASE_URL;
    process.env.EVENT_DATABASE_URL='postgresql://gapqa@127.0.0.1:1/does_not_exist';
    const bad=new IndependentEventStore();
    try{
      const service=new RecoveryCaseService(db,caseKeys,bad,deletionKeys);
      await expect(service.open(userId,randomUUID(),new Date())).rejects.toThrow('RECOVERY_EVENT_STORE_UNAVAILABLE');
    }finally{await bad.close();process.env.EVENT_DATABASE_URL=previous;}
  });

  it('freezes cleanup, keeps original deadline, and reveals the card only after unquarantine is confirmed',async()=>{
    const deletedAt='2026-11-01T00:00:00.000Z';
    const {cardId,payload}=await seedDeletedCard(deletedAt);
    const service=new RecoveryCaseService(db,caseKeys,deletionStore,deletionKeys);
    const opened=await service.open(userId,cardId,new Date(deletedAt));
    expect(opened).toMatchObject({status:'investigating',hold_started:true});
    expect(opened.event_ids).toHaveLength(2);
    const hold=await pool.query<{original_expires_at:Date;effective_expires_at:Date;hold_ended_at:Date|null}>('SELECT original_expires_at,effective_expires_at,hold_ended_at FROM recovery_holds WHERE card_id=$1',[cardId]);
    expect(hold.rows[0].original_expires_at.toISOString()).toBe(payload.restore_expires_at);
    expect(hold.rows[0].effective_expires_at.toISOString()).toBe(payload.restore_expires_at);
    expect(hold.rows[0].hold_ended_at).toBeNull();
    process.env.PURGE_TEST_NOW='2099-01-01T00:00:00.000Z';
    expect(await new DataControlService(db).purgeExpiredOne()).toEqual({processed:false});
    delete process.env.PURGE_TEST_NOW;
    await expect(service.resolveRecovered(userId,cardId)).rejects.toThrow('RECOVERY_CASE_EVENT_PENDING');
    const replicator=new CaseEventReplicator(db,caseStore,caseKeys);
    expect((await replicator.replicateOne()).delivered).toBe(true);
    expect((await replicator.replicateOne()).delivered).toBe(true);
    const resolved=await service.resolveRecovered(userId,cardId);
    expect(resolved.status).toBe('recovered');
    expect(new Date(resolved.effective_expires_at||'').getTime()).toBeGreaterThan(new Date(payload.restore_expires_at||'').getTime());
    const visible=()=>pool.query<{visible:boolean}>('SELECT recovery_card_visible($1::uuid,$2::uuid) AS visible',[userId,cardId]);
    expect((await visible()).rows[0].visible).toBe(false);
    expect((await replicator.replicateOne()).delivered).toBe(true);
    expect((await visible()).rows[0].visible).toBe(true);
    expect((await pool.query<{state:string}>('SELECT state FROM recovery_read_gate WHERE singleton=true')).rows[0].state).toBe('closed');
  });

  it('does not start a hold when the original restore deadline already passed at failure time',async()=>{
    const deletedAt='2020-01-01T00:00:00.000Z';
    const {cardId,payload}=await seedDeletedCard(deletedAt);
    const afterDeadline=new Date(Date.parse(payload.restore_expires_at||deletedAt)+1);
    const service=new RecoveryCaseService(db,caseKeys,deletionStore,deletionKeys);
    const opened=await service.open(userId,cardId,afterDeadline);
    expect(opened.hold_started).toBe(false);
    expect(opened.event_ids).toHaveLength(1);
    expect((await pool.query('SELECT 1 FROM recovery_holds WHERE card_id=$1',[cardId])).rowCount).toBe(0);
    const caseRow=await pool.query<{original_expires_at:Date|null}>('SELECT original_expires_at FROM recovery_cases WHERE id=$1',[opened.case_id]);
    expect(caseRow.rows[0].original_expires_at?.toISOString()).toBe(payload.restore_expires_at);
    expect((await new CaseEventReplicator(db,caseStore,caseKeys).replicateOne()).delivered).toBe(true);
    expect((await pool.query<{state:string}>('SELECT state FROM recovery_read_gate WHERE singleton=true')).rows[0].state).toBe('closed');
  });
});
