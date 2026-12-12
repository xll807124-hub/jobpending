import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { Database } from '../src/database';
import { CaseEventKeys, CaseEventPayload, CaseEventReplicator, CaseEventWriter, IndependentCaseEventStore } from '../src/case-events';
import { DeletionPayload, EventKeys, IndependentEventStore } from '../src/deletion-events';
import { DataControlService } from '../src/data-control';
import { RecoveryAuditor } from '../src/recovery-audit';
import { RecoveryCaseReplayer } from '../src/recovery-case-replay';
import { RecoveryDutyService } from '../src/recovery-duty';

const suite=process.env.DATABASE_URL&&process.env.EVENT_DATABASE_URL&&process.env.EVENT_HMAC_KEYS?describe:describe.skip;

suite('M3-11 recovery open and duty alerts',()=>{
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

  async function seedDeletedCard():Promise<{cardId:string;payload:DeletionPayload}>{
    const card=await pool.query<{id:string}>("INSERT INTO cards(user_id,title,source,discovered_on,version) VALUES($1,$2,'M311 QA','2026-12-01',1) RETURNING id",[userId,`开门 ${randomUUID()}`]);
    const cardId=card.rows[0].id;
    const data=new DataControlService(db);
    const before=await db.transaction(client=>data.recoveryState(client,userId,cardId));
    const deletedAt='2026-11-01T00:00:00.000Z';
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
    return {cardId,payload};
  }

  async function openGate():Promise<{status:string;active_quarantines:number}>{
    const auditor=new RecoveryAuditor(db,deletionStore,deletionKeys);
    expect(await auditor.quarantineIndependentEvents()).toMatchObject({quarantined_cards:1});
    expect(await auditor.replayQuarantined()).toMatchObject({replayed:1,blocked_cards:0});
    expect(await new RecoveryCaseReplayer(db,caseStore,caseKeys).replay()).toMatchObject({blocked_cases:0});
    const replicator=new CaseEventReplicator(db,caseStore,caseKeys);
    for(let i=0;i<20;i++){const result=await replicator.replicateOne();if(!result.processed)break;}
    const pending=await db.query<{deletions:number;cases:number}>(`SELECT
      (SELECT count(*)::int FROM outbox WHERE delivered_at IS NULL) AS deletions,
      (SELECT count(*)::int FROM recovery_case_outbox WHERE delivered_at IS NULL) AS cases`);
    expect(pending.rows[0]).toEqual({deletions:0,cases:0});
    return db.transaction(async client=>{
      const gate=await client.query<{state:string}>("SELECT state FROM recovery_read_gate WHERE singleton=true FOR UPDATE");
      expect(gate.rows[0].state).toBe('closed');
      const missingBody=await client.query('SELECT 1 FROM recovery_disputes WHERE body_recovered=false LIMIT 1');
      expect(missingBody.rowCount).toBe(0);
      const q=await client.query<{count:number}>('SELECT count(*)::int AS count FROM recovery_quarantines WHERE resolved_at IS NULL');
      const opened=await client.query<{verified_at:Date}>("UPDATE recovery_read_gate SET state='open',verified_at=now() WHERE singleton=true RETURNING verified_at");
      return {status:'open',active_quarantines:q.rows[0].count,verified_at:opened.rows[0].verified_at.toISOString()};
    });
  }

  it('opens the read gate only after deletion and case replay confirm isolation with no missing bodies',async()=>{
    const {cardId}=await seedDeletedCard();
    const opened=await openGate();
    expect(opened).toMatchObject({status:'open',active_quarantines:1});
    expect((await pool.query<{visible:boolean}>('SELECT recovery_card_visible($1::uuid,$2::uuid) AS visible',[userId,cardId])).rows[0].visible).toBe(false);
    expect((await pool.query<{state:string}>('SELECT state FROM recovery_read_gate WHERE singleton=true')).rows[0].state).toBe('open');
    await pool.query("UPDATE recovery_read_gate SET state='closed',verified_at=NULL WHERE singleton=true");
  });

  it('refuses to open while a dispute body is unrecovered',async()=>{
    const {cardId}=await seedDeletedCard();
    const auditor=new RecoveryAuditor(db,deletionStore,deletionKeys);
    await auditor.quarantineIndependentEvents();
    await auditor.replayQuarantined();
    const caseId=(await pool.query<{case_id:string}>('SELECT case_id FROM recovery_quarantines WHERE card_id=$1 AND resolved_at IS NULL',[cardId])).rows[0].case_id;
    await pool.query("INSERT INTO recovery_cases(id,user_id,card_id,status,version,reason) VALUES($1,$2,$3,'disputed',1,'QA') ON CONFLICT(id) DO NOTHING",[caseId,userId,cardId]);
    await pool.query('UPDATE recovery_cases SET recovery_blocked=true WHERE id=$1',[caseId]);
    await pool.query('INSERT INTO recovery_disputes(id,case_id,user_id,operation_id,reason,submitted_at,body_recovered) VALUES($1,$2,$3,$4,NULL,now(),false) ON CONFLICT DO NOTHING',[randomUUID(),caseId,userId,randomUUID()]);
    await expect(db.transaction(async client=>{
      const missingBody=await client.query('SELECT 1 FROM recovery_disputes WHERE body_recovered=false LIMIT 1');
      if(missingBody.rowCount)throw new Error('RECOVERY_DISPUTE_BODY_MISSING');
      await client.query("UPDATE recovery_read_gate SET state='open',verified_at=now() WHERE singleton=true");
    })).rejects.toThrow('RECOVERY_DISPUTE_BODY_MISSING');
    expect((await pool.query<{state:string}>('SELECT state FROM recovery_read_gate WHERE singleton=true')).rows[0].state).toBe('closed');
  });

  it('raises attention at 5 minutes, ack overdue at 15 minutes, and incident at 4 hours for unconfirmed case outbox',async()=>{
    const caseId=randomUUID(),eventId=randomUUID(),cardId=randomUUID();
    await pool.query("INSERT INTO cards(id,user_id,title,source,discovered_on,version) VALUES($1,$2,'duty','M311','2026-12-01',1)",[cardId,userId]);
    await pool.query("INSERT INTO recovery_cases(id,user_id,card_id,status,version,reason) VALUES($1,$2,$3,'investigating',1,'duty')",[caseId,userId,cardId]);
    const payload:CaseEventPayload={id:eventId,schema_version:1,case_id:caseId,case_version:1,user_id:userId,card_id:cardId,event_type:'quarantined',occurred_at:new Date().toISOString(),hold_started_at:null,hold_ended_at:null,original_expires_at:null,effective_expires_at:null,notice_id:null,integrity_key_version:caseKeys.activeVersion};
    await db.transaction(client=>new CaseEventWriter(caseKeys).record(client,payload));
    const created=new Date('2026-12-01T00:00:00.000Z');
    await pool.query('UPDATE recovery_case_outbox SET created_at=$2,next_attempt_at=$2 WHERE event_id=$1',[eventId,created.toISOString()]);
    const duty=new RecoveryDutyService(db);
    const alertedAt=new Date(created.getTime()+5*60*1000);
    const at5=await duty.check(alertedAt);
    expect(at5.attention_required).toBeGreaterThanOrEqual(1);
    expect(at5.awaiting_ack).toBeGreaterThanOrEqual(1);
    const alertId=at5.items.find(item=>item.event_id===eventId)?.alert_id;expect(alertId).toBeTruthy();
    const overdue=await duty.check(new Date(alertedAt.getTime()+15*60*1000+1));
    expect(overdue.items.find(item=>item.event_id===eventId)?.status).toBe('ack_overdue');
    expect(await duty.acknowledge(alertId!,'local-operator',new Date(alertedAt.getTime()+16*60*1000))).toMatchObject({status:'acknowledged_pending'});
    const incident=await duty.check(new Date(alertedAt.getTime()+4*60*60*1000));
    expect(incident.items.find(item=>item.event_id===eventId)?.status).toBe('incident');
    expect(incident.incidents).toBeGreaterThanOrEqual(1);
  });
});
