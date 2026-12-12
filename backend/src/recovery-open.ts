import { CaseEventKeys, IndependentCaseEventStore } from './case-events';
import { Database } from './database';
import { EventKeys, IndependentEventStore } from './deletion-events';
import { RecoveryAuditor } from './recovery-audit';
import { RecoveryCaseReplayer } from './recovery-case-replay';
import { IndependentMoodEventStore, MoodEventKeys, replayMoodClears } from './mood-events';

async function main():Promise<void>{
  if(process.env.RECOVERY_MODE!=='true')throw new Error('RECOVERY_MODE=true required');
  const db=new Database(),deletions=new IndependentEventStore(),cases=new IndependentCaseEventStore(),moods=new IndependentMoodEventStore();
  try{
    const deletionKeys=new EventKeys(),caseKeys=new CaseEventKeys();
    const auditor=new RecoveryAuditor(db,deletions,deletionKeys);
    const quarantine=await auditor.quarantineIndependentEvents();
    const deletionReplay=await auditor.replayQuarantined();
    const caseReplay=await new RecoveryCaseReplayer(db,cases,caseKeys).replay();
    const moodReplay=await replayMoodClears(db,moods,new MoodEventKeys());
    if(quarantine.missing_cards||deletionReplay.blocked_cards||caseReplay.blocked_cases)throw new Error('RECOVERY_REPLAY_INCOMPLETE');
    const independentDeletions=await deletions.listAll(),independentCases=await cases.listAll();
    for(const row of independentDeletions){
      if(!deletionKeys.verify(row.payload,row.payload_hash,row.event_hmac))throw new Error('RECOVERY_EVENT_INTEGRITY_MISMATCH');
      const primary=await db.query<{payload_hash:string;event_hmac:string}>('SELECT payload_hash,event_hmac FROM deletion_events WHERE id=$1',[row.event_id]);
      if(!primary.rowCount||primary.rows[0].payload_hash!==row.payload_hash||primary.rows[0].event_hmac!==row.event_hmac)throw new Error('RECOVERY_DELETION_EVENT_MISSING');
    }
    for(const row of independentCases){
      if(!caseKeys.verify(row.payload,row.payload_hash,row.event_hmac))throw new Error('RECOVERY_CASE_EVENT_INTEGRITY_MISMATCH');
      const primary=await db.query<{payload_hash:string;event_hmac:string}>('SELECT payload_hash,event_hmac FROM recovery_case_events WHERE id=$1',[row.event_id]);
      if(!primary.rowCount||primary.rows[0].payload_hash!==row.payload_hash||primary.rows[0].event_hmac!==row.event_hmac)throw new Error('RECOVERY_CASE_EVENT_MISSING');
    }
    const status=await db.transaction(async client=>{
      const gate=await client.query<{state:string}>("SELECT state FROM recovery_read_gate WHERE singleton=true FOR UPDATE");
      if(gate.rows[0]?.state!=='closed')throw new Error('RECOVERY_GATE_MUST_BE_CLOSED');
      const pending=await client.query<{deletions:number;cases:number;moods:number}>(`SELECT
        (SELECT count(*)::int FROM outbox WHERE delivered_at IS NULL) AS deletions,
        (SELECT count(*)::int FROM recovery_case_outbox WHERE delivered_at IS NULL) AS cases,
        (SELECT count(*)::int FROM mood_clear_outbox WHERE delivered_at IS NULL) AS moods`);
      if(pending.rows[0].deletions||pending.rows[0].cases||pending.rows[0].moods)throw new Error('RECOVERY_EVENT_CONFIRMATION_PENDING');
      const unsafe=await client.query(`SELECT 1 FROM recovery_quarantines q WHERE q.resolved_at IS NULL AND recovery_card_visible(q.user_id,q.card_id) LIMIT 1`);
      if(unsafe.rowCount)throw new Error('RECOVERY_QUARANTINE_LEAK');
      const missingBody=await client.query('SELECT 1 FROM recovery_disputes WHERE body_recovered=false LIMIT 1');
      if(missingBody.rowCount)throw new Error('RECOVERY_DISPUTE_BODY_MISSING');
      const q=await client.query<{count:number}>('SELECT count(*)::int AS count FROM recovery_quarantines WHERE resolved_at IS NULL');
      const opened=await client.query<{verified_at:Date}>("UPDATE recovery_read_gate SET state='open',verified_at=now() WHERE singleton=true RETURNING verified_at");
      return {active_quarantines:q.rows[0].count,verified_at:opened.rows[0].verified_at.toISOString()};
    });
    process.stdout.write(`${JSON.stringify({status:'open',...status,deletion_events:independentDeletions.length,case_events:independentCases.length,mood_events_replayed:moodReplay})}\n`);
  }finally{await cases.close();await deletions.close();await moods.close();await db.onModuleDestroy();}
}
void main().catch(error=>{process.stderr.write(`${(error as Error).message}\n`);process.exitCode=2;});
