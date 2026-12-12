import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Pool } from 'pg';
import { AppModule } from '../src/module';
import { Database } from '../src/database';
import { EventKeys, IndependentEventStore, EventReplicator } from '../src/deletion-events';

const suite=process.env.DATABASE_URL&&process.env.EVENT_DATABASE_URL&&process.env.EVENT_HMAC_KEYS&&process.env.TEST_SESSION_SECRET&&process.env.EXPORT_DOWNLOAD_SECRET?describe:describe.skip;
type Session={access_token:string;profile:{id:string}};
suite('M3-04 delete and restore integration',()=>{
  let app:INestApplication,base:string,db:Pool,events:Pool,a:Session,b:Session;
  beforeAll(async()=>{
    process.env.NODE_ENV='test';
    db=new Pool({connectionString:process.env.DATABASE_URL});events=new Pool({connectionString:process.env.EVENT_DATABASE_URL});
    app=await NestFactory.create(AppModule,{logger:false});app.setGlobalPrefix('v1');await app.listen(0,'127.0.0.1');base=`http://127.0.0.1:${app.getHttpServer().address().port}/v1`;
    const login=async(test_identity:string):Promise<Session>=>(await fetch(`${base}/auth/test-session`,{method:'POST',headers:{'content-type':'application/json','x-test-session-secret':process.env.TEST_SESSION_SECRET||''},body:JSON.stringify({test_identity})})).json() as Promise<Session>;
    a=await login('test_a');b=await login('test_b');
  });
  afterAll(async()=>{await app?.close();await db?.end();await events?.end();});
  const call=(token:string,path:string,method='GET',op?:string,version?:number,body?:object)=>fetch(`${base}${path}`,{method,headers:{authorization:`Bearer ${token}`,'content-type':'application/json',...(op?{'operation-id':op}:{}),...(version?{'if-match':`"${version}"`}:{})},...(body?{body:JSON.stringify(body)}:{})});
  async function createCard(title:string,body:object={}){const operation=randomUUID();const result=await call(a.access_token,'/cards','POST',operation,undefined,{title,source:'M304 QA',...body});expect(result.status).toBe(201);return (await result.json()) as {card:{id:string;version:number};operation:{id:string}};}
  async function confirmOperation(op:string):Promise<void>{
    const workerDb=new Database(),store=new IndependentEventStore();
    try{
      const replicator=new EventReplicator(workerDb,store,new EventKeys());
      for(let i=0;i<30;i++){
        const own=await db.query<{delivered_at:Date|null}>('SELECT o.delivered_at FROM outbox o JOIN deletion_events e ON e.id=o.event_id WHERE e.operation_id=$1',[op]);
        if(own.rows[0]?.delivered_at)return;
        const result=await replicator.replicateOne();
        if(!result.processed)break;
      }
      const own=await db.query<{delivered_at:Date|null}>('SELECT o.delivered_at FROM outbox o JOIN deletion_events e ON e.id=o.event_id WHERE e.operation_id=$1',[op]);
      expect(own.rows[0]?.delivered_at).not.toBeNull();
    }finally{await store.close();await workerDb.onModuleDestroy();}
  }
  it('requires owner and preview version, hides deleted card everywhere, and confirms event before restore',async()=>{
    const card=await createCard(`删除 ${randomUUID()}`),id=card.card.id;
    const createdOperation=await call(a.access_token,`/operations/${card.operation.id}`);expect(createdOperation.status).toBe(200);
    expect(await createdOperation.json()).toMatchObject({id:card.operation.id,status:'completed',resource_type:'card',resource_id:id,result:{card:{id}}});
    const preview=await call(a.access_token,`/cards/${id}/deletion-preview`);expect(preview.status).toBe(200);expect(((await preview.json()) as {card_version:number}).card_version).toBe(card.card.version);
    expect((await call(b.access_token,`/cards/${id}/deletion-preview`)).status).toBe(404);
    const stale=await call(a.access_token,`/cards/${id}`,'DELETE',randomUUID(),card.card.version+1);expect(stale.status).toBe(409);
    expect(((await stale.json()) as {code:string}).code).toBe('VERSION_CONFLICT');
    expect((await db.query('SELECT deleted_at FROM cards WHERE id=$1',[id])).rows[0].deleted_at).toBeNull();
    const op=randomUUID();
    const deleted=await call(a.access_token,`/cards/${id}`,'DELETE',op,card.card.version);expect(deleted.status).toBe(202);expect(deleted.headers.get('location')).toBe(`/v1/operations/${op}`);
    const outcome=await deleted.json() as {status:string;restore_expires_at:string};expect(outcome.status).toBe('processing');
    const deletedCards=await (await call(a.access_token,'/me/deleted-cards')).json() as {id:string;title:string;version:number;deleted_at:string;restore_expires_at:string;progress_count:number;action_count:number;operation_status:string}[];
    expect(deletedCards.find(item=>item.id===id)).toMatchObject({id,version:card.card.version+1,restore_expires_at:outcome.restore_expires_at,progress_count:0,action_count:0,operation_status:'processing'});
    const otherDeleted=await (await call(b.access_token,'/me/deleted-cards')).json() as {id:string}[];
    expect(otherDeleted.some(item=>item.id===id)).toBe(false);
    expect((await call(a.access_token,`/cards/${id}`)).status).toBe(404);
    const listing=await (await call(a.access_token,'/cards')).json() as {items:{id:string}[]};expect(listing.items.some(item=>item.id===id)).toBe(false);
    const duplicate=await call(a.access_token,`/cards/${id}`,'DELETE',op,card.card.version);expect(duplicate.status).toBe(202);expect(((await duplicate.json()) as {restore_expires_at:string}).restore_expires_at).toBe(outcome.restore_expires_at);
    const secondDelete=await call(a.access_token,`/cards/${id}`,'DELETE',randomUUID(),card.card.version+1);expect(secondDelete.status).toBe(409);expect(((await secondDelete.json()) as {code:string}).code).toBe('CARD_ALREADY_DELETED');
    expect((await call(b.access_token,`/operations/${op}`)).status).toBe(404);
    const opposite=await call(a.access_token,`/cards/${id}/restore`,'POST',randomUUID(),card.card.version+1);expect(opposite.status).toBe(409);expect(((await opposite.json()) as {code:string}).code).toBe('EVENT_CONFIRMATION_PENDING');
    await confirmOperation(op);
    const state=await call(a.access_token,`/operations/${op}`);expect(state.status).toBe(200);expect(await state.json()).toMatchObject({id:op,status:'completed',resource_type:'card',resource_id:id,business_effective_at:expect.any(String),result:{deleted_at:expect.any(String)}});
    const current=await db.query<{version:number}>('SELECT version FROM cards WHERE id=$1',[id]);
    const restoreOp=randomUUID();
    const restored=await call(a.access_token,`/cards/${id}/restore`,'POST',restoreOp,current.rows[0].version);expect(restored.status).toBe(202);
    expect((await call(a.access_token,`/cards/${id}`)).status).toBe(200);
    await confirmOperation(restoreOp);
    const copy=await events.query('SELECT count(*)::int AS n FROM independent_deletion_events WHERE card_id=$1',[id]);expect(copy.rows[0].n).toBe(2);
  });
  it('ends a pending action and does not revive it on restore',async()=>{
    const created=await createCard(`动作删除 ${randomUUID()}`,{action_command:{content:'待跟进',due_on:'2026-12-08'}});
    const id=created.card.id;
    const pending=await db.query<{id:string}>('SELECT id FROM actions WHERE card_id=$1 AND status=$2',[id,'pending']);expect(pending.rowCount).toBe(1);
    const calendarPath='/actions/calendar?from=2026-12-08&to=2026-12-08';
    const beforeCalendar=await (await call(a.access_token,calendarPath)).json() as {dates:string[];items:{id:string;status:string}[]};
    expect(beforeCalendar.dates).toContain('2026-12-08');
    expect(beforeCalendar.items).toContainEqual(expect.objectContaining({id:pending.rows[0].id,status:'pending'}));
    const otherCalendar=await (await call(b.access_token,calendarPath)).json() as {items:{id:string}[]};
    expect(otherCalendar.items.some(item=>item.id===pending.rows[0].id)).toBe(false);
    const deletionOp=randomUUID();
    const deleted=await call(a.access_token,`/cards/${id}`,'DELETE',deletionOp,created.card.version);expect(deleted.status).toBe(202);
    const hiddenCalendar=await (await call(a.access_token,calendarPath)).json() as {items:{id:string}[]};
    expect(hiddenCalendar.items.some(item=>item.id===pending.rows[0].id)).toBe(false);
    const ended=await db.query<{status:string;end_reason:string}>('SELECT status,end_reason FROM actions WHERE id=$1',[pending.rows[0].id]);expect(ended.rows[0]).toMatchObject({status:'ended',end_reason:'卡片删除'});
    const event=await db.query('SELECT 1 FROM action_events WHERE action_id=$1 AND event_type=$2',[pending.rows[0].id,'ended']);expect(event.rowCount).toBe(1);
    const after=await db.query<{version:number}>('SELECT version FROM cards WHERE id=$1',[id]);
    const pendingRestore=await call(a.access_token,`/cards/${id}/restore`,'POST',randomUUID(),after.rows[0].version);expect(pendingRestore.status).toBe(409);
    await confirmOperation(deletionOp);
    const restoreOp=randomUUID();
    const restored=await call(a.access_token,`/cards/${id}/restore`,'POST',restoreOp,after.rows[0].version);expect(restored.status).toBe(202);
    expect((await call(a.access_token,`/cards/${id}`)).status).toBe(200);
    const restoredCalendar=await (await call(a.access_token,calendarPath)).json() as {dates:string[];items:{id:string;status:string}[]};
    expect(restoredCalendar.dates).toContain('2026-12-08');
    expect(restoredCalendar.items).toContainEqual(expect.objectContaining({id:pending.rows[0].id,status:'ended'}));
    const revived=await db.query<{status:string}>('SELECT status FROM actions WHERE id=$1',[pending.rows[0].id]);
    expect(revived.rows[0].status).toBe('ended');
    const pendingAgain=await db.query('SELECT 1 FROM actions WHERE card_id=$1 AND status=$2',[id,'pending']);expect(pendingAgain.rowCount).toBe(0);
    await confirmOperation(restoreOp);
  });
  it('rejects new deletes when event store is unavailable and keeps production delete disabled',async()=>{
    const card=await createCard(`事件库 ${randomUUID()}`);
    const previous=process.env.EVENT_DATABASE_URL;
    process.env.EVENT_DATABASE_URL='postgresql://gapqa@127.0.0.1:1/does_not_exist';
    try{
      const blocked=await call(a.access_token,`/cards/${card.card.id}`,'DELETE',randomUUID(),card.card.version);
      expect(blocked.status).toBe(503);
      expect(((await blocked.json()) as {code:string}).code).toBe('EVENT_STORE_UNAVAILABLE');
      expect((await db.query('SELECT deleted_at FROM cards WHERE id=$1',[card.card.id])).rows[0].deleted_at).toBeNull();
    }finally{process.env.EVENT_DATABASE_URL=previous;}
    const env=process.env.NODE_ENV;
    process.env.NODE_ENV='production';
    try{
      const disabled=await call(a.access_token,`/cards/${card.card.id}`,'DELETE',randomUUID(),card.card.version);
      expect(disabled.status).toBe(503);
      expect(((await disabled.json()) as {code:string}).code).toBe('DATA_CONTROL_DISABLED');
    }finally{process.env.NODE_ENV=env;}
  });
  it('rejects restore after the fixed 30x24 hour deadline without rewriting deleted_at on retry',async()=>{
    const card=await createCard(`期限 ${randomUUID()}`);
    const op=randomUUID();
    const deleted=await call(a.access_token,`/cards/${card.card.id}`,'DELETE',op,card.card.version);expect(deleted.status).toBe(202);
    const first=await deleted.json() as {restore_expires_at:string};
    const retry=await call(a.access_token,`/cards/${card.card.id}`,'DELETE',op,card.card.version);expect(retry.status).toBe(202);
    expect(((await retry.json()) as {restore_expires_at:string}).restore_expires_at).toBe(first.restore_expires_at);
    await confirmOperation(op);
    const stamped=await db.query<{deleted_at:Date;version:number}>('SELECT deleted_at,version FROM cards WHERE id=$1',[card.card.id]);
    const originalDeletedAt=stamped.rows[0].deleted_at.toISOString();
    await db.query("UPDATE cards SET deleted_at=now()-interval '721 hours' WHERE id=$1",[card.card.id]);
    const restore=await call(a.access_token,`/cards/${card.card.id}/restore`,'POST',randomUUID(),stamped.rows[0].version);
    expect(restore.status).toBe(410);
    expect(((await restore.json()) as {code:string}).code).toBe('RESTORE_EXPIRED');
    await db.query('UPDATE cards SET deleted_at=$2 WHERE id=$1',[card.card.id,originalDeletedAt]);
    const still=await db.query<{deleted_at:Date}>('SELECT deleted_at FROM cards WHERE id=$1',[card.card.id]);
    expect(still.rows[0].deleted_at.toISOString()).toBe(originalDeletedAt);
  });
  it('allows only one concurrent delete for the same card version',async()=>{
    const card=await createCard(`并发 ${randomUUID()}`);
    const firstOp=randomUUID(),secondOp=randomUUID();
    const [left,right]=await Promise.all([
      call(a.access_token,`/cards/${card.card.id}`,'DELETE',firstOp,card.card.version),
      call(a.access_token,`/cards/${card.card.id}`,'DELETE',secondOp,card.card.version)
    ]);
    const statuses=[left.status,right.status].sort((x,y)=>x-y);
    expect(statuses).toEqual([202,409]);
    const winnerOp=left.status===202?firstOp:secondOp;
    const loser=left.status===409?left:right;
    expect(((await loser.json()) as {code:string}).code).toMatch(/VERSION_CONFLICT|CARD_ALREADY_DELETED|EVENT_CONFIRMATION_PENDING/);
    await confirmOperation(winnerOp);
  });
  it('discards a deleted card from recycle bin without purging and blocks restore',async()=>{
    const card=await createCard(`彻底删除 ${randomUUID()}`);
    const deleteOp=randomUUID();
    expect((await call(a.access_token,`/cards/${card.card.id}`,'DELETE',deleteOp,card.card.version)).status).toBe(202);
    const pendingDiscard=await call(a.access_token,`/cards/${card.card.id}/discard`,'DELETE',randomUUID(),card.card.version+1);
    expect(pendingDiscard.status).toBe(409);
    expect(((await pendingDiscard.json()) as {code:string}).code).toBe('EVENT_CONFIRMATION_PENDING');
    await confirmOperation(deleteOp);
    const version=(await db.query<{version:number}>('SELECT version FROM cards WHERE id=$1',[card.card.id])).rows[0].version;
    expect((await call(b.access_token,`/cards/${card.card.id}/discard`,'DELETE',randomUUID(),version)).status).toBe(404);
    const notDeleted=await createCard(`未删 discard ${randomUUID()}`);
    const activeDiscard=await call(a.access_token,`/cards/${notDeleted.card.id}/discard`,'DELETE',randomUUID(),notDeleted.card.version);
    expect(activeDiscard.status).toBe(409);
    expect(((await activeDiscard.json()) as {code:string}).code).toBe('CARD_NOT_DELETED');
    const stale=await call(a.access_token,`/cards/${card.card.id}/discard`,'DELETE',randomUUID(),version+1);
    expect(stale.status).toBe(409);
    expect(((await stale.json()) as {code:string}).code).toBe('VERSION_CONFLICT');
    const discardOp=randomUUID();
    const discarded=await call(a.access_token,`/cards/${card.card.id}/discard`,'DELETE',discardOp,version);
    expect(discarded.status).toBe(202);
    expect(discarded.headers.get('location')).toBe(`/v1/operations/${discardOp}`);
    const body=await discarded.json() as {status:string;result:{discarded:boolean}};
    expect(body).toMatchObject({status:'processing',result:{discarded:true}});
    const list=await (await call(a.access_token,'/me/deleted-cards')).json() as {id:string}[];
    expect(list.some(item=>item.id===card.card.id)).toBe(false);
    expect((await db.query('SELECT 1 FROM cards WHERE id=$1 AND deleted_at IS NOT NULL AND user_discarded_at IS NOT NULL',[card.card.id])).rowCount).toBe(1);
    const replay=await call(a.access_token,`/cards/${card.card.id}/discard`,'DELETE',discardOp,version);
    expect(replay.status).toBe(202);
    const again=await call(a.access_token,`/cards/${card.card.id}/discard`,'DELETE',randomUUID(),version+1);
    expect(again.status).toBe(409);
    expect(((await again.json()) as {code:string}).code).toBe('CARD_ALREADY_DISCARDED');
    const restoreBlocked=await call(a.access_token,`/cards/${card.card.id}/restore`,'POST',randomUUID(),version+1);
    expect(restoreBlocked.status).toBe(409);
    expect(((await restoreBlocked.json()) as {code:string}).code).toBe('CARD_DISCARDED');
    await confirmOperation(discardOp);
    const restoreAfter=await call(a.access_token,`/cards/${card.card.id}/restore`,'POST',randomUUID(),version+1);
    expect(restoreAfter.status).toBe(409);
    expect(((await restoreAfter.json()) as {code:string}).code).toBe('CARD_DISCARDED');
    const opState=await call(a.access_token,`/operations/${discardOp}`);
    expect(opState.status).toBe(200);
    expect(await opState.json()).toMatchObject({id:discardOp,status:'completed',result:{discarded:true}});
    const env=process.env.NODE_ENV;
    process.env.NODE_ENV='production';
    try{
      const other=await createCard(`生产 discard ${randomUUID()}`);
      const del=randomUUID();
      process.env.NODE_ENV='test';
      expect((await call(a.access_token,`/cards/${other.card.id}`,'DELETE',del,other.card.version)).status).toBe(202);
      await confirmOperation(del);
      const ver=(await db.query<{version:number}>('SELECT version FROM cards WHERE id=$1',[other.card.id])).rows[0].version;
      process.env.NODE_ENV='production';
      const disabled=await call(a.access_token,`/cards/${other.card.id}/discard`,'DELETE',randomUUID(),ver);
      expect(disabled.status).toBe(503);
      expect(((await disabled.json()) as {code:string}).code).toBe('DATA_CONTROL_DISABLED');
    }finally{process.env.NODE_ENV=env;}
  });
});
