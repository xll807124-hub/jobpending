import { randomUUID } from 'node:crypto';
import { Database } from './database';

type AlertRow={id:string;channel:'deletion_outbox'|'case_outbox';event_id:string;alerted_at:Date;acknowledged_at:Date|null;acknowledged_by:string|null;incident_at:Date|null;last_status:string};
type Pending={channel:'deletion_outbox'|'case_outbox';event_id:string;created_at:Date};
export type DutySnapshot={checked_at:string;attention_required:number;awaiting_ack:number;ack_overdue:number;incidents:number;items:Array<{channel:string;event_id:string;age_ms:number;status:string;alert_id:string}>};

const FIVE=5*60*1000,FIFTEEN=15*60*1000,FOUR_HOURS=4*60*60*1000;

export class RecoveryDutyService{
  constructor(private readonly db:Database){}
  private async pending(now:Date):Promise<Pending[]>{
    const deletions=await this.db.query<{event_id:string;created_at:Date}>(`SELECT event_id,created_at FROM outbox WHERE delivered_at IS NULL AND created_at<=$1`,[new Date(now.getTime()-FIVE).toISOString()]);
    const cases=await this.db.query<{event_id:string;created_at:Date}>(`SELECT event_id,created_at FROM recovery_case_outbox WHERE delivered_at IS NULL AND created_at<=$1`,[new Date(now.getTime()-FIVE).toISOString()]);
    return [
      ...deletions.rows.map(row=>({channel:'deletion_outbox' as const,event_id:row.event_id,created_at:row.created_at})),
      ...cases.rows.map(row=>({channel:'case_outbox' as const,event_id:row.event_id,created_at:row.created_at})),
    ];
  }
  private status(row:AlertRow,now:Date,stillPending:boolean):string{
    if(!stillPending)return 'resolved';
    if(row.incident_at||now.getTime()-row.alerted_at.getTime()>=FOUR_HOURS)return 'incident';
    if(!row.acknowledged_at&&now.getTime()-row.alerted_at.getTime()>=FIFTEEN)return 'ack_overdue';
    if(row.acknowledged_at)return 'acknowledged_pending';
    return 'awaiting_ack';
  }
  async check(now=new Date()):Promise<DutySnapshot>{
    if(Number.isNaN(now.getTime()))throw new Error('RECOVERY_CLOCK_INVALID');
    const pending=await this.pending(now);
    const items:DutySnapshot['items']=[];
    let attention=0,awaiting=0,overdue=0,incidents=0;
    for(const item of pending){
      attention+=1;
      const existing=await this.db.query<AlertRow>('SELECT * FROM recovery_duty_alerts WHERE channel=$1 AND event_id=$2',[item.channel,item.event_id]);
      let row=existing.rows[0];
      if(!row){
        const id=randomUUID();
        await this.db.query(`INSERT INTO recovery_duty_alerts(id,channel,event_id,alerted_at,last_status,updated_at)
          VALUES($1,$2,$3,$4,'awaiting_ack',$4)`,[id,item.channel,item.event_id,now.toISOString()]);
        row={id,channel:item.channel,event_id:item.event_id,alerted_at:now,acknowledged_at:null,acknowledged_by:null,incident_at:null,last_status:'awaiting_ack'};
      }
      const status=this.status(row,now,true);
      if(status==='incident'&&!row.incident_at){
        await this.db.query('UPDATE recovery_duty_alerts SET incident_at=$2,last_status=$3,updated_at=$2 WHERE id=$1',[row.id,now.toISOString(),status]);
        row={...row,incident_at:now,last_status:status};
      }else if(row.last_status!==status){
        await this.db.query('UPDATE recovery_duty_alerts SET last_status=$2,updated_at=$3 WHERE id=$1',[row.id,status,now.toISOString()]);
      }
      if(status==='awaiting_ack')awaiting+=1;
      if(status==='ack_overdue')overdue+=1;
      if(status==='incident')incidents+=1;
      items.push({channel:item.channel,event_id:item.event_id,age_ms:now.getTime()-item.created_at.getTime(),status,alert_id:row.id});
    }
    const open=await this.db.query<AlertRow>('SELECT * FROM recovery_duty_alerts WHERE incident_at IS NULL OR acknowledged_at IS NULL');
    for(const row of open.rows){
      const still=pending.some(item=>item.channel===row.channel&&item.event_id===row.event_id);
      if(still)continue;
      await this.db.query("UPDATE recovery_duty_alerts SET last_status='resolved',updated_at=$2 WHERE id=$1",[row.id,now.toISOString()]);
    }
    return {checked_at:now.toISOString(),attention_required:attention,awaiting_ack:awaiting,ack_overdue:overdue,incidents,items};
  }
  async acknowledge(alertId:string,actor:string,now=new Date()):Promise<{id:string;status:string}>{
    if(!actor)throw new Error('RECOVERY_DUTY_ACTOR_REQUIRED');
    return this.db.transaction(async client=>{
      const found=await client.query<AlertRow>('SELECT * FROM recovery_duty_alerts WHERE id=$1 FOR UPDATE',[alertId]);
      if(!found.rowCount)throw new Error('RECOVERY_DUTY_ALERT_NOT_FOUND');
      const row=found.rows[0];
      if(row.acknowledged_at)return {id:row.id,status:this.status(row,now,true)};
      await client.query('UPDATE recovery_duty_alerts SET acknowledged_at=$2,acknowledged_by=$3,last_status=$4,updated_at=$2 WHERE id=$1',[alertId,now.toISOString(),actor,'acknowledged_pending']);
      return {id:alertId,status:'acknowledged_pending'};
    });
  }
}

async function main():Promise<void>{
  const db=new Database();
  try{
    const service=new RecoveryDutyService(db);
    const now=process.env.NODE_ENV==='test'&&process.env.RECOVERY_TEST_NOW?new Date(process.env.RECOVERY_TEST_NOW):new Date();
    if(process.argv[2]==='ack'){
      const id=process.env.RECOVERY_DUTY_ALERT_ID||'',actor=process.env.RECOVERY_DUTY_ACTOR||'local-operator';
      process.stdout.write(`${JSON.stringify(await service.acknowledge(id,actor,now))}\n`);
      return;
    }
    const snapshot=await service.check(now);
    process.stdout.write(`${JSON.stringify(snapshot)}\n`);
    if(snapshot.incidents>0)process.exitCode=2;
    else if(snapshot.ack_overdue>0||snapshot.awaiting_ack>0)process.exitCode=1;
  }finally{await db.onModuleDestroy();}
}
if(require.main===module)void main().catch(error=>{process.stderr.write(`${(error as Error).message}\n`);process.exitCode=1;});
