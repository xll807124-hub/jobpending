import { CaseEventKeys, CaseEventReplicator, IndependentCaseEventStore } from './case-events';
import { Database } from './database';
import { RecoveryNoticeService } from './recovery-notices';

async function main():Promise<void>{
  const db=new Database(),store=new IndependentCaseEventStore();
  try{
    const testNow=process.env.NODE_ENV==='test'&&process.env.RECOVERY_TEST_NOW?new Date(process.env.RECOVERY_TEST_NOW):new Date();
    const result=await new RecoveryNoticeService(db).advanceDue(testNow);
    if(result.processed&&result.case_id){
      const worker=new CaseEventReplicator(db,store,new CaseEventKeys());
      for(let i=0;i<20;i++){
        const pending=await db.query<{count:number}>('SELECT count(*)::int AS count FROM recovery_case_outbox o JOIN recovery_case_events e ON e.id=o.event_id WHERE e.case_id=$1 AND o.delivered_at IS NULL',[result.case_id]);
        if(pending.rows[0].count===0)break;
        const attempt=await worker.replicateOne();if(!attempt.processed)break;
      }
      const pending=await db.query<{count:number}>('SELECT count(*)::int AS count FROM recovery_case_outbox o JOIN recovery_case_events e ON e.id=o.event_id WHERE e.case_id=$1 AND o.delivered_at IS NULL',[result.case_id]);
      if(pending.rows[0].count>0)process.exitCode=2;
    }
    process.stdout.write(`${JSON.stringify(result)}\n`);
  }finally{await store.close();await db.onModuleDestroy();}
}
void main().catch(error=>{process.stderr.write(`${(error as Error).message}\n`);process.exitCode=1;});
