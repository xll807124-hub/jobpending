import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Pool } from 'pg';
import { AppModule } from '../src/module';

const suite=process.env.DATABASE_URL&&process.env.TEST_SESSION_SECRET?describe:describe.skip;
type Session={access_token:string;profile:{id:string}};
type CardResult={card:{id:string;version:number;current_action:{id:string;version:number}|null}};
type ActionResult={action:{id:string;version:number;status:string;due_on:string;events:{event_type:string}[]};card_version:number};
async function json<T>(r:Response):Promise<T>{return r.json() as Promise<T>;}

suite('M2-03 actions integration',()=>{
  let app:INestApplication,base:string,pool:Pool,a:Session,b:Session;
  beforeAll(async()=>{
    process.env.NODE_ENV='test';pool=new Pool({connectionString:process.env.DATABASE_URL});
    app=await NestFactory.create(AppModule,{logger:false});app.setGlobalPrefix('v1');await app.listen(0,'127.0.0.1');
    base=`http://127.0.0.1:${app.getHttpServer().address().port}/v1`;
    const login=async(test_identity:string)=>json<Session>(await fetch(`${base}/auth/test-session`,{method:'POST',headers:{'content-type':'application/json','x-test-session-secret':process.env.TEST_SESSION_SECRET||''},body:JSON.stringify({test_identity})}));
    a=await login('test_a');b=await login('test_b');
  });
  afterAll(async()=>{await app?.close();await pool?.end();});
  function call(token:string,path:string,method='GET',body?:object,op=randomUUID(),cardVersion?:number,actionVersion?:number):Promise<Response>{
    return fetch(`${base}${path}`,{method,headers:{authorization:`Bearer ${token}`,'content-type':'application/json','operation-id':op,...(cardVersion?{'if-match':`"${cardVersion}"`}:{}),...(actionVersion?{'if-match-action':`"${actionVersion}"`}:{})},...(body?{body:JSON.stringify(body)}:{})});
  }
  const day='2026-12-01';
  it('returns complete calendar dates and paged safe history for one account',async()=>{
    const card=await json<CardResult>(await call(a.access_token,'/cards','POST',{title:'日历历史',source:'平台'}));
    const id=card.card.id;
    const first=await json<ActionResult>(await call(a.access_token,`/cards/${id}/actions`,'POST',{content:'旧日期',due_on:'2026-12-01'},randomUUID(),1));
    await call(a.access_token,`/actions/${first.action.id}`,'PATCH',{due_on:'2026-12-02'},randomUUID(),2,1);
    await call(a.access_token,`/actions/${first.action.id}/complete`,'POST',undefined,randomUUID(),3);
    const second=await json<ActionResult>(await call(a.access_token,`/cards/${id}/actions`,'POST',{content:'另一项',due_on:'2026-12-03'},randomUUID(),4));
    await call(a.access_token,`/actions/${second.action.id}/end`,'POST',undefined,randomUUID(),5);
    const path='/actions/calendar?from=2026-12-01&to=2026-12-31&limit=1';
    expect((await call('',path)).status).toBe(401);
    const own=await json<{dates:string[];items:{content:string;status:string;card_title:string}[];total:number;has_more:boolean}>(await call(a.access_token,path));
    expect(own.dates).toEqual(['2026-12-02','2026-12-03']);expect(own.total).toBe(2);expect(own.has_more).toBe(true);
    expect(own.items[0]).toMatchObject({content:'旧日期',status:'completed',card_title:'日历历史'});
    expect((await json<{items:unknown[]}>(await call(b.access_token,path))).items).toEqual([]);
    expect((await json<{items:{status:string}[]}>(await call(a.access_token,`${path}&offset=1`))).items[0].status).toBe('ended');
    await pool.query('UPDATE cards SET deleted_at=now() WHERE id=$1',[id]);
    try{
      const hidden=await json<{dates:string[];items:unknown[]}>(await call(a.access_token,path));
      expect(hidden.dates).toEqual([]);expect(hidden.items).toEqual([]);
    }finally{await pool.query('UPDATE cards SET deleted_at=NULL WHERE id=$1',[id]);}
    expect((await json<{dates:string[]}>(await call(a.access_token,path))).dates).toEqual(['2026-12-02','2026-12-03']);
    const quarantineId=randomUUID();
    await pool.query("INSERT INTO recovery_quarantines(user_id,card_id,case_id,reason) VALUES($1,$2,$3,'HC-03 calendar test')",[a.profile.id,id,quarantineId]);
    try{expect((await json<{dates:string[]}>(await call(a.access_token,path))).dates).toEqual([]);}
    finally{await pool.query('DELETE FROM recovery_quarantines WHERE user_id=$1 AND card_id=$2 AND case_id=$3',[a.profile.id,id,quarantineId]);}
    expect((await json<{dates:string[]}>(await call(a.access_token,path))).dates).toEqual(['2026-12-02','2026-12-03']);
    await pool.query("INSERT INTO actions(user_id,card_id,content,due_on,status,completed_at) VALUES($1,$2,'错误归属','2026-12-04','completed',now())",[b.profile.id,id]);
    expect((await json<{dates:string[]}>(await call(b.access_token,path))).dates).toEqual([]);
    expect((await json<{dates:string[]}>(await call(a.access_token,path))).dates).toEqual(['2026-12-02','2026-12-03']);
    expect((await json<{dates:string[];items:unknown[]}>(await call(a.access_token,'/actions/calendar?from=2027-01-01&to=2027-01-31')))).toMatchObject({dates:[],items:[]});
    expect((await call(a.access_token,'/actions/calendar?from=2026-12-31&to=2026-12-01')).status).toBe(422);
    expect((await call(a.access_token,'/actions/calendar?from=2026-12-01&to=2027-02-01')).status).toBe(422);
    expect((await call(a.access_token,'/actions/calendar?from=0000-01-01&to=0000-01-01')).status).toBe(422);
    expect((await call(a.access_token,`${path}&offset=1e2`)).status).toBe(422);
  });
  it('keeps every marked date when history spans 101 rows',async()=>{
    const card=await json<CardResult>(await call(a.access_token,'/cards','POST',{title:'日历分页',source:'平台'}));
    await pool.query(`INSERT INTO actions(user_id,card_id,content,due_on,status,completed_at)
      SELECT $1,$2,'历史动作 '||n,CASE WHEN n=101 THEN '2027-01-01'::date ELSE '2026-12-31'::date END,'completed',now()
      FROM generate_series(1,101) AS n`,[a.profile.id,card.card.id]);
    const path='/actions/calendar?from=2026-12-31&to=2027-01-01';
    const first=await json<{dates:string[];items:{id:string}[];total:number;has_more:boolean}>(await call(a.access_token,path));
    expect(first.dates).toEqual(['2026-12-31','2027-01-01']);
    expect(first.items).toHaveLength(50);expect(first.total).toBe(101);expect(first.has_more).toBe(true);
    const second=await json<typeof first>(await call(a.access_token,`${path}&offset=50`));
    const last=await json<typeof first>(await call(a.access_token,`${path}&offset=100`));
    expect(second.items).toHaveLength(50);expect(last.items).toHaveLength(1);expect(last.has_more).toBe(false);
    expect(new Set([...first.items,...second.items,...last.items].map(row=>row.id)).size).toBe(101);
    expect((await json<{dates:string[]}>(await call(b.access_token,path))).dates).toEqual([]);
  });
  it('creates, reschedules, replaces, clears, completes and ends actions with history',async()=>{
    const created=await json<CardResult>(await call(a.access_token,'/cards','POST',{title:'M203 独立动作',source:'平台'}));
    const id=created.card.id;
    const first=await json<ActionResult>(await call(a.access_token,`/cards/${id}/actions`,'POST',{content:'联系 HR',due_on:day},randomUUID(),1));
    expect(first.card_version).toBe(2);expect(first.action.events.map(x=>x.event_type)).toEqual(['created']);
    const pending=await json<{id:string}[]>(await call(a.access_token,'/actions'));
    expect(pending.some(x=>x.id===first.action.id)).toBe(true);
    expect((await call(b.access_token,`/cards/${id}/actions`)).status).toBe(404);
    expect((await call(b.access_token,`/actions/${first.action.id}/complete`,'POST',undefined,randomUUID(),2)).status).toBe(404);
    const rescheduled=await json<ActionResult>(await call(a.access_token,`/actions/${first.action.id}`,'PATCH',{due_on:'2026-12-02'},randomUUID(),2,1));
    expect(rescheduled.action.id).toBe(first.action.id);expect(rescheduled.action.version).toBe(2);expect(rescheduled.card_version).toBe(3);
    expect(rescheduled.action.events.map(x=>x.event_type)).toEqual(['created','rescheduled']);
    const replace=await json<ActionResult>(await call(a.access_token,`/cards/${id}/actions`,'POST',{content:'准备面试',due_on:'2026-12-03'},randomUUID(),3));
    expect(replace.action.id).not.toBe(first.action.id);expect(replace.card_version).toBe(4);
    const history=await json<{id:string;status:string;events:{event_type:string}[]}[]>(await call(a.access_token,`/cards/${id}/actions`));
    expect(history.find(x=>x.id===first.action.id)).toMatchObject({status:'ended',events:[{event_type:'created'},{event_type:'rescheduled'},{event_type:'replaced'}]});
    const cleared=await json<ActionResult>(await call(a.access_token,`/cards/${id}/actions`,'POST',{content:null,due_on:null},randomUUID(),4));
    expect(cleared.action.status).toBe('ended');expect(cleared.action.events.at(-1)?.event_type).toBe('cleared');
    const next=await json<ActionResult>(await call(a.access_token,`/cards/${id}/actions`,'POST',{content:'完成下一步',due_on:day},randomUUID(),5));
    const completed=await json<ActionResult>(await call(a.access_token,`/actions/${next.action.id}/complete`,'POST',undefined,randomUUID(),6));
    expect(completed.action.status).toBe('completed');expect(completed.action.events.at(-1)?.event_type).toBe('completed');
    expect((await call(a.access_token,`/actions/${next.action.id}/complete`,'POST',undefined,randomUUID(),7)).status).toBe(409);
    const after=await json<ActionResult>(await call(a.access_token,`/cards/${id}/actions`,'POST',{content:'新跟进',due_on:day},randomUUID(),7));
    expect(after.action.id).not.toBe(next.action.id);
    const ended=await json<ActionResult>(await call(a.access_token,`/actions/${after.action.id}/end`,'POST',{reason:'无需继续'},randomUUID(),8));
    expect(ended.action.status).toBe('ended');expect(ended.action.events.at(-1)?.event_type).toBe('ended');
    expect((await json<{id:string}[]>(await call(a.access_token,'/actions?due=all'))).some(x=>x.id===after.action.id)).toBe(false);
  });
  it('binds combination and independent requests to one operation, and rejects terminal conflicts atomically',async()=>{
    const op=randomUUID();
    const command={content:'准备材料',due_on:day};
    const create=()=>call(a.access_token,'/cards','POST',{title:'M203 组合卡',source:'平台',action_command:command},op);
    const created=await json<CardResult>(await create());
    expect(created.card.version).toBe(1);expect(created.card.current_action).not.toBeNull();
    expect((await json<CardResult>(await create())).card.id).toBe(created.card.id);
    const conflict=await call(a.access_token,`/cards/${created.card.id}/actions`,'POST',command,op,1);
    expect(conflict.status).toBe(409);expect((await json<{code:string}>(conflict)).code).toBe('OPERATION_ID_CONFLICT');
    expect((await pool.query("SELECT count(*)::int AS n FROM actions WHERE card_id=$1 AND status='pending'",[created.card.id])).rows[0].n).toBe(1);
    const badOp=randomUUID();
    const terminal=await call(a.access_token,`/cards/${created.card.id}`,'PATCH',{status:'offer',action_command:{content:'不允许',due_on:day}},badOp,1);
    expect(terminal.status).toBe(409);expect((await json<{code:string}>(terminal)).code).toBe('ACTION_NOT_ALLOWED_IN_TERMINAL');
    expect((await pool.query('SELECT status,version FROM cards WHERE id=$1',[created.card.id])).rows[0]).toEqual({status:'pending_application',version:1});
    expect((await pool.query('SELECT 1 FROM operations WHERE user_id=$1 AND id=$2',[a.profile.id,badOp])).rowCount).toBe(0);
    const closed=await json<CardResult>(await call(a.access_token,`/cards/${created.card.id}`,'PATCH',{status:'offer'},randomUUID(),1));
    expect(closed.card.current_action).toBeNull();
    const action=await pool.query('SELECT status,end_reason FROM actions WHERE card_id=$1',[created.card.id]);
    expect(action.rows[0]).toMatchObject({status:'ended',end_reason:'卡片状态变化'});
    const reopened=await json<CardResult>(await call(a.access_token,`/cards/${created.card.id}`,'PATCH',{status:'contacting'},randomUUID(),2));
    expect(reopened.card.current_action).toBeNull();
    expect((await call(a.access_token,`/cards/${created.card.id}/actions`,'POST',{content:'新动作',due_on:day},randomUUID(),3)).status).toBe(200);
  });
  it('handles progress combinations, pair validation and concurrent versions',async()=>{
    const created=await json<CardResult>(await call(a.access_token,'/cards','POST',{title:'M203 进展组合',source:'平台'}));
    const id=created.card.id;
    const progress={occurred_on:day,kind:'contact',stage:'contacting',note:'沟通',update_current_status:true,action_command:{content:'补发资料',due_on:day}};
    const result=await call(a.access_token,`/cards/${id}/progress`,'POST',progress,randomUUID(),1);
    expect(result.status).toBe(201);
    const card=await json<CardResult['card']>(await call(a.access_token,`/cards/${id}`));
    expect(card.version).toBe(2);expect(card.current_action).not.toBeNull();
    const attempts=await Promise.all(['改期一','改期二'].map(content=>call(a.access_token,`/cards/${id}/actions`,'POST',{content,due_on:day},randomUUID(),2)));
    expect(attempts.map(x=>x.status).sort()).toEqual([200,409]);
    const count=await pool.query("SELECT count(*)::int AS n FROM actions WHERE card_id=$1 AND status='pending'",[id]);expect(count.rows[0].n).toBe(1);
    const invalid=await call(a.access_token,`/cards/${id}/actions`,'POST',{content:'半空',due_on:null},randomUUID(),3);
    expect(invalid.status).toBe(422);expect((await json<{code:string}>(invalid)).code).toBe('ACTION_PAIR_REQUIRED');
    const conflictOp=randomUUID();
    const conflict=await call(a.access_token,`/cards/${id}/progress`,'POST',{occurred_on:day,kind:'closed',stage:'closed',note:'不应部分提交',update_current_status:true,action_command:{content:'终态动作',due_on:day}},conflictOp,3);
    expect(conflict.status).toBe(409);expect((await json<{code:string}>(conflict)).code).toBe('ACTION_NOT_ALLOWED_IN_TERMINAL');
    expect((await pool.query("SELECT 1 FROM progress WHERE card_id=$1 AND note='不应部分提交'",[id])).rowCount).toBe(0);
    expect((await pool.query('SELECT status,version FROM cards WHERE id=$1',[id])).rows[0]).toEqual({status:'contacting',version:3});
    expect((await pool.query('SELECT 1 FROM operations WHERE user_id=$1 AND id=$2',[a.profile.id,conflictOp])).rowCount).toBe(0);
    const final=await call(a.access_token,`/cards/${id}/progress`,'POST',{occurred_on:day,kind:'closed',stage:'closed',note:'结束',update_current_status:true},randomUUID(),3);
    expect(final.status).toBe(201);
    expect((await pool.query("SELECT count(*)::int AS n FROM actions WHERE card_id=$1 AND status='pending'",[id])).rows[0].n).toBe(0);
    expect((await pool.query("SELECT count(*)::int AS n FROM action_events e JOIN actions a ON a.id=e.action_id WHERE a.card_id=$1 AND e.event_type='card_terminal'",[id])).rows[0].n).toBe(1);
  });
  it('enforces the pending index and rolls back failed action events',async()=>{
    const card=await json<CardResult>(await call(a.access_token,'/cards','POST',{title:'M203 约束与回滚',source:'平台'}));
    const id=card.card.id;
    const first=await json<ActionResult>(await call(a.access_token,`/cards/${id}/actions`,'POST',{content:'已有动作',due_on:day},randomUUID(),1));
    await expect(pool.query("INSERT INTO actions(user_id,card_id,content,due_on,status) VALUES($1,$2,'绕过接口','2026-12-02','pending')",[a.profile.id,id])).rejects.toMatchObject({code:'23505'});
    const same=await json<ActionResult>(await call(a.access_token,`/cards/${id}/actions`,'POST',{content:'已有动作',due_on:day},randomUUID(),2));
    expect(same.card_version).toBe(2);
    expect(same.action.events).toHaveLength(1);
    await pool.query(`CREATE OR REPLACE FUNCTION m203_fail_action_event() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.event_type='rescheduled' THEN RAISE EXCEPTION 'injected action event failure'; END IF; RETURN NEW; END $$`);
    await pool.query('CREATE TRIGGER m203_fail_action_event BEFORE INSERT ON action_events FOR EACH ROW EXECUTE FUNCTION m203_fail_action_event()');
    try{
      const op=randomUUID();
      expect((await call(a.access_token,`/actions/${first.action.id}`,'PATCH',{due_on:'2026-12-04'},op,2,1)).status).toBe(500);
      expect((await pool.query('SELECT version,due_on::text AS due_on FROM actions WHERE id=$1',[first.action.id])).rows[0]).toEqual({version:1,due_on:day});
      expect((await pool.query('SELECT version FROM cards WHERE id=$1',[id])).rows[0].version).toBe(2);
      expect((await pool.query('SELECT 1 FROM operations WHERE user_id=$1 AND id=$2',[a.profile.id,op])).rowCount).toBe(0);
    }finally{
      await pool.query('DROP TRIGGER m203_fail_action_event ON action_events');
      await pool.query('DROP FUNCTION m203_fail_action_event()');
    }
    const stale=await call(a.access_token,`/actions/${first.action.id}`,'PATCH',{due_on:'2026-12-04'},randomUUID(),2,99);
    expect(stale.status).toBe(409);
  });
});
