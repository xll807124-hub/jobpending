import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Pool } from 'pg';
import { AppModule } from '../src/module';

const suite = process.env.DATABASE_URL && process.env.TEST_SESSION_SECRET ? describe : describe.skip;
type Session = { access_token: string; profile: { id: string } };
type CardResult = { card: { id: string; version: number; status: string; applied_on: string | null } };
type ProgressResult = { progress: { id: string; occurred_on: string; kind: string }; card_version: number };
async function json<T>(response: Response): Promise<T> { return response.json() as Promise<T>; }

suite('M2-01 progress integration', () => {
  let app: INestApplication;
  let pool: Pool;
  let base: string;
  let a: Session;
  let b: Session;
  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    pool = new Pool({ connectionString: process.env.DATABASE_URL });
    app = await NestFactory.create(AppModule, { logger: false });
    app.setGlobalPrefix('v1');
    await app.listen(0,'127.0.0.1');
    base = `http://127.0.0.1:${app.getHttpServer().address().port}/v1`;
    async function login(test_identity: string): Promise<Session> {
      return json<Session>(await fetch(`${base}/auth/test-session`,{method:'POST',headers:{'content-type':'application/json','x-test-session-secret':process.env.TEST_SESSION_SECRET || ''},body:JSON.stringify({test_identity})}));
    }
    a=await login('test_a'); b=await login('test_b');
  });
  afterAll(async () => { await app?.close(); await pool?.end(); });

  function call(token: string,path: string,method = 'GET',body?: object,operationId = randomUUID(),version?: number): Promise<Response> {
    return fetch(`${base}${path}`,{method,headers:{authorization:`Bearer ${token}`,'content-type':'application/json','operation-id':operationId,...(version ? {'if-match':`"${version}"`} : {})},...(body ? {body:JSON.stringify(body)} : {})});
  }

  it('keeps historical status, fills applied date once, and records explicit status change',async () => {
    const created = await json<CardResult>(await call(a.access_token,'/cards','POST',{title:'M2 进展测试',source:'平台'}));
    const cardId = created.card.id;
    const path = `/cards/${cardId}/progress`;
    const old = {occurred_on:'2024-02-29',kind:'applied',stage:'applied',note:'历史投递',update_current_status:false};
    const op = randomUUID();
    const first = await call(a.access_token,path,'POST',old,op,1);
    expect(first.status).toBe(201);
    const firstResult = await json<ProgressResult>(first);
    expect(firstResult.card_version).toBe(2);
    const retry = await json<ProgressResult>(await call(a.access_token,path,'POST',old,op,1));
    expect(retry.progress.id).toBe(firstResult.progress.id);
    let card = await json<{status:string;applied_on:string;version:number}>(await call(a.access_token,`/cards/${cardId}`));
    expect(card).toMatchObject({status:'pending_application',applied_on:'2024-02-29',version:2});
    expect((await json<object[]>(await call(a.access_token,`/cards/${cardId}/status-events`))).length).toBe(0);
    const today = new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
    const second = await call(a.access_token,path,'POST',{occurred_on:today,kind:'applied',stage:'interviewing',note:'今日更新',update_current_status:true},randomUUID(),2);
    expect(second.status).toBe(201);
    expect((await json<ProgressResult>(second)).card_version).toBe(3);
    card = await json<{status:string;applied_on:string;version:number}>(await call(a.access_token,`/cards/${cardId}`));
    expect(card).toMatchObject({status:'interviewing',applied_on:'2024-02-29',version:3});
    const events = await json<{from_status:string;to_status:string;source:string}[]>(await call(a.access_token,`/cards/${cardId}/status-events`));
    expect(events).toMatchObject([{from_status:'pending_application',to_status:'interviewing',source:'progress'}]);
    const timeline = await json<{occurred_on:string}[]>(await call(a.access_token,path));
    expect(timeline.map(x=>x.occurred_on)).toEqual([today,'2024-02-29']);
    expect((await call(b.access_token,path)).status).toBe(404);
    expect((await call(b.access_token,path,'POST',old,randomUUID(),3)).status).toBe(404);
    expect((await call(b.access_token,`/cards/${cardId}/status-events`)).status).toBe(404);

    const future = '9999-12-31';
    const rejectedId = randomUUID();
    expect((await call(a.access_token,path,'POST',{...old,occurred_on:future},rejectedId,3)).status).toBe(422);
    expect((await pool.query('SELECT 1 FROM operations WHERE user_id=$1 AND id=$2',[a.profile.id,rejectedId])).rowCount).toBe(0);
    expect((await call(a.access_token,path,'POST',{...old,update_current_status:'false'},randomUUID(),3)).status).toBe(422);
    expect((await call(a.access_token,path,'POST',{...old,action_command:{content:'X',due_on:null}},randomUUID(),3)).status).toBe(422);
    expect((await call(a.access_token,path,'POST',old,randomUUID(),1)).status).toBe(409);
    expect((await call(a.access_token,`/cards/${cardId}`,'PATCH',{title:'旧版本覆盖'},randomUUID(),2)).status).toBe(409);
  });

  it('orders same-day concurrent records and rolls back when status event fails',async () => {
    const created = await json<CardResult>(await call(a.access_token,'/cards','POST',{title:'M2 并发测试',source:'平台'}));
    const id = created.card.id;
    const path = `/cards/${id}/progress`;
    const today = new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
    const make = (note:string) => ({occurred_on:today,kind:'contact',stage:'contacting',note,update_current_status:false});
    const outcomes = await Promise.all(['甲','乙'].map(note=>call(a.access_token,path,'POST',make(note),randomUUID(),1)));
    expect(outcomes.map(x=>x.status).sort()).toEqual([201,409]);
    const timeline = await json<{id:string;created_at:string}[]>(await call(a.access_token,path));
    expect(timeline).toHaveLength(1);
    const third = await call(a.access_token,path,'POST',make('丙'),randomUUID(),2);
    expect(third.status).toBe(201);
    const sorted = await json<{id:string;created_at:string}[]>(await call(a.access_token,path));
    expect(sorted).toHaveLength(2);
    expect(sorted.map(x=>[x.created_at,x.id])).toEqual([...sorted.map(x=>[x.created_at,x.id])].sort((x,y)=>y.join(':').localeCompare(x.join(':'))));
    await pool.query(`CREATE OR REPLACE FUNCTION m201_fail_event() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.source='progress' AND NEW.to_status='offer' THEN RAISE EXCEPTION 'injected failure'; END IF; RETURN NEW; END $$`);
    await pool.query('CREATE TRIGGER m201_fail_event BEFORE INSERT ON card_status_events FOR EACH ROW EXECUTE FUNCTION m201_fail_event()');
    try {
      const op = randomUUID();
      expect((await call(a.access_token,path,'POST',{...make('回滚正文'),stage:'offer',update_current_status:true},op,3)).status).toBe(500);
      expect((await pool.query('SELECT version,status FROM cards WHERE id=$1',[id])).rows[0]).toEqual({version:3,status:'pending_application'});
      expect((await pool.query('SELECT 1 FROM operations WHERE user_id=$1 AND id=$2',[a.profile.id,op])).rowCount).toBe(0);
      expect((await pool.query("SELECT 1 FROM progress WHERE card_id=$1 AND note='回滚正文'",[id])).rowCount).toBe(0);
    } finally {
      await pool.query('DROP TRIGGER m201_fail_event ON card_status_events');
      await pool.query('DROP FUNCTION m201_fail_event()');
    }
  });
});
