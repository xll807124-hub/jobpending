import { createHash, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { Database } from '../src/database';
import { DataControlService } from '../src/data-control';
import { DeletionEventWriter, DeletionPayload, EventKeys, IndependentEventStore } from '../src/deletion-events';

const suite=process.env.DATABASE_URL&&process.env.EVENT_DATABASE_URL&&process.env.EVENT_HMAC_KEYS?describe:describe.skip;
suite('M3-05 local physical cleanup',()=>{
  let db:Database,pool:Pool,store:IndependentEventStore,keys:EventKeys,service:DataControlService,userId:string;
  beforeAll(async()=>{
    process.env.NODE_ENV='test';db=new Database();pool=new Pool({connectionString:process.env.DATABASE_URL});store=new IndependentEventStore();keys=new EventKeys();service=new DataControlService(db);
    const user=await pool.query<{id:string}>("INSERT INTO users(test_identity,display_name) VALUES('test_a','测试账号 A') ON CONFLICT(test_identity) DO UPDATE SET test_identity=EXCLUDED.test_identity RETURNING id");userId=user.rows[0].id;
  });
  afterAll(async()=>{await store?.close();await pool?.end();await db?.onModuleDestroy();});
  async function fixture(deletedAt:string,confirmed:boolean):Promise<string>{
    const card=await pool.query<{id:string}>("INSERT INTO cards(user_id,title,source,discovered_on,deleted_at) VALUES($1,$2,'M305 QA','2000-01-01',$3) RETURNING id",[userId,`清理测试 ${randomUUID()}`,deletedAt]);
    const cardId=card.rows[0].id,opId=randomUUID(),eventId=randomUUID(),expires=new Date(Date.parse(deletedAt)+30*86400000).toISOString();
    const zero={progress:0,status_events:0,actions:0,action_events:0};
    const payload:DeletionPayload={id:eventId,schema_version:1,user_id:userId,card_id:cardId,event_type:'deleted',occurred_at:deletedAt,operation_id:opId,card_version:1,deleted_at:deletedAt,restore_expires_at:expires,request_hash:createHash('sha256').update('').digest('hex'),affected_action_snapshot:[],history_counts:{before:zero,after:zero},pre_state_fingerprint:keys.fingerprint({fixture:'before'}),post_state_fingerprint:keys.fingerprint({fixture:'after'}),integrity_key_version:keys.activeVersion,operation_result:{status:'processing',resource_id:cardId,restore_expires_at:expires}};
    await db.transaction(client=>new DeletionEventWriter(keys).record(client,payload));
    if(confirmed){const signed=keys.sign(payload);await store.copy(payload,signed.payloadHash,signed.eventHmac,keys);await pool.query('UPDATE outbox SET delivered_at=now() WHERE event_id=$1',[eventId]);}
    return cardId;
  }
  async function confirmEvent(cardId:string,eventType:'deleted'|'purged'):Promise<void>{
    const found=await pool.query<{id:string;payload:DeletionPayload;payload_hash:string;event_hmac:string}>(`SELECT e.id,e.payload,e.payload_hash,e.event_hmac FROM deletion_events e WHERE e.card_id=$1 AND e.event_type=$2 ORDER BY e.created_at DESC LIMIT 1`,[cardId,eventType]);
    expect(found.rowCount).toBe(1);
    const row=found.rows[0];
    await store.copy(row.payload,row.payload_hash,row.event_hmac,keys);
    await pool.query('UPDATE outbox SET delivered_at=now() WHERE event_id=$1',[row.id]);
  }
  it('purges only expired cards with copied safety event and keeps audit metadata',async()=>{
    const unconfirmed=await fixture('1999-01-01T00:00:00Z',false);
    const eligible=await fixture('2000-01-01T00:00:00Z',true);
    const notExpired=await fixture(new Date().toISOString(),true);
    const result=await service.purgeExpiredOne();expect(result).toMatchObject({processed:true,card_id:eligible});
    expect((await pool.query('SELECT 1 FROM cards WHERE id=$1',[eligible])).rowCount).toBe(0);
    expect((await pool.query('SELECT 1 FROM cards WHERE id=$1',[unconfirmed])).rowCount).toBe(1);
    expect((await pool.query('SELECT 1 FROM cards WHERE id=$1',[notExpired])).rowCount).toBe(1);
    const purge=await pool.query('SELECT 1 FROM deletion_events WHERE card_id=$1 AND event_type=$2',[eligible,'purged']);expect(purge.rowCount).toBe(1);
    await confirmEvent(eligible,'purged');
    await confirmEvent(unconfirmed,'deleted');
  });
  it('keeps production cleanup disabled by default',async()=>{
    const previous=process.env.NODE_ENV;
    process.env.NODE_ENV='production';
    try{await expect(service.purgeExpiredOne()).rejects.toMatchObject({response:{code:'DATA_CONTROL_DISABLED'}});}
    finally{process.env.NODE_ENV=previous;}
  });
  it('does not start cleanup when the independent event store is unavailable',async()=>{
    const cardId=await fixture('1994-01-01T00:00:00Z',true);
    const previous=process.env.EVENT_DATABASE_URL;
    process.env.EVENT_DATABASE_URL='postgresql://gapqa@127.0.0.1:1/does_not_exist';
    try{await expect(service.purgeExpiredOne()).rejects.toMatchObject({response:{code:'EVENT_STORE_UNAVAILABLE'}});}
    finally{process.env.EVENT_DATABASE_URL=previous;}
    expect((await pool.query('SELECT 1 FROM cards WHERE id=$1',[cardId])).rowCount).toBe(1);
    expect(await service.purgeExpiredOne()).toMatchObject({processed:true,card_id:cardId});
    await confirmEvent(cardId,'purged');
  });
  it('uses an inclusive 30×24 hour cutoff and never restores a purged card',async()=>{
    const cardId=await fixture('1997-01-01T00:00:00Z',true);
    process.env.PURGE_TEST_NOW='1997-01-30T23:59:59.999Z';
    try{
      expect(await service.purgeExpiredOne()).toEqual({processed:false});
      expect((await pool.query('SELECT 1 FROM cards WHERE id=$1',[cardId])).rowCount).toBe(1);
      process.env.PURGE_TEST_NOW='1997-01-31T00:00:00.000Z';
      expect(await service.purgeExpiredOne()).toMatchObject({processed:true,card_id:cardId});
      expect((await pool.query('SELECT 1 FROM cards WHERE id=$1',[cardId])).rowCount).toBe(0);
      await confirmEvent(cardId,'purged');
    }finally{delete process.env.PURGE_TEST_NOW;}
  });
  it('rolls back business deletion and purge event on injected failure',async()=>{
    const cardId=await fixture('1996-01-01T00:00:00Z',true);
    process.env.PURGE_TEST_FAIL_AFTER_DELETE='true';
    try{await expect(service.purgeExpiredOne()).rejects.toThrow('PURGE_TEST_INJECTED_FAILURE');}
    finally{delete process.env.PURGE_TEST_FAIL_AFTER_DELETE;}
    expect((await pool.query('SELECT 1 FROM cards WHERE id=$1',[cardId])).rowCount).toBe(1);
    expect((await pool.query('SELECT 1 FROM deletion_events WHERE card_id=$1 AND event_type=$2',[cardId,'purged'])).rowCount).toBe(0);
    expect(await service.purgeExpiredOne()).toMatchObject({processed:true,card_id:cardId});
    await confirmEvent(cardId,'purged');
  });
  it('allows only cleanup to succeed at the restore cutoff under concurrent requests',async()=>{
    const cardId=await fixture('1995-01-01T00:00:00Z',true);
    process.env.PURGE_TEST_NOW='1995-01-31T00:00:00.000Z';
    const clock=jest.spyOn(Date,'now').mockReturnValue(Date.parse(process.env.PURGE_TEST_NOW));
    try{
      const [purge,restore]=await Promise.allSettled([service.purgeExpiredOne(),service.change(userId,cardId,'restore',randomUUID(),'"1"')]);
      expect(purge.status).toBe('fulfilled');
      if(purge.status==='fulfilled')expect(purge.value).toMatchObject({processed:true,card_id:cardId});
      expect(restore.status).toBe('rejected');
      expect((await pool.query('SELECT 1 FROM cards WHERE id=$1',[cardId])).rowCount).toBe(0);
      await confirmEvent(cardId,'purged');
    }finally{clock.mockRestore();delete process.env.PURGE_TEST_NOW;}
  });
  it('does not purge a user-discarded card before the original restore deadline',async()=>{
    for(;;){
      const leftover=await service.purgeExpiredOne();
      if(!leftover.processed||!leftover.card_id)break;
      await confirmEvent(leftover.card_id,'purged');
    }
    const deletedAt=new Date().toISOString();
    const cardId=await fixture(deletedAt,true);
    await pool.query('UPDATE cards SET user_discarded_at=now(),user_discard_operation_id=$2,version=version+1 WHERE id=$1',[cardId,randomUUID()]);
    expect(await service.purgeExpiredOne()).toEqual({processed:false});
    expect((await pool.query('SELECT 1 FROM cards WHERE id=$1 AND user_discarded_at IS NOT NULL',[cardId])).rowCount).toBe(1);
    await pool.query("UPDATE cards SET deleted_at=now()-interval '721 hours',user_discarded_at=now()-interval '721 hours' WHERE id=$1",[cardId]);
    expect(await service.purgeExpiredOne()).toMatchObject({processed:true,card_id:cardId});
    expect((await pool.query('SELECT 1 FROM cards WHERE id=$1',[cardId])).rowCount).toBe(0);
    await confirmEvent(cardId,'purged');
  });
});
