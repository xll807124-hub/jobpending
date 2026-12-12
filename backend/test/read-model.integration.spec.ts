import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/module';
import { Pool } from 'pg';

const suite=process.env.DATABASE_URL&&process.env.TEST_SESSION_SECRET&&process.env.CURSOR_SIGNING_SECRET?describe:describe.skip;
type Session={access_token:string;profile:{id:string}};
type CardResult={card:{id:string;version:number}};
type Page={items:{id:string;title:string}[];next_cursor:string|null};
type Weekly={week_start:string;week_end:string;new_cards:number;updated_cards:number;pending_due_this_week:number;overdue_pending:number};
type Dashboard={as_of_date:string;active_cards:number;due_today_or_overdue:number;new_this_week:number;updated_this_week:number;recent_progress:{card_id:string}[]};
async function json<T>(r:Response):Promise<T>{return r.json() as Promise<T>;}

suite('M2-05 read models integration',()=>{
  let app:INestApplication,base:string,a:Session,b:Session,pool:Pool;
  beforeAll(async()=>{
    process.env.NODE_ENV='test';pool=new Pool({connectionString:process.env.DATABASE_URL});app=await NestFactory.create(AppModule,{logger:false});app.setGlobalPrefix('v1');await app.listen(0,'127.0.0.1');base=`http://127.0.0.1:${app.getHttpServer().address().port}/v1`;
    const login=async(test_identity:string)=>json<Session>(await fetch(`${base}/auth/test-session`,{method:'POST',headers:{'content-type':'application/json','x-test-session-secret':process.env.TEST_SESSION_SECRET||''},body:JSON.stringify({test_identity})}));
    a=await login('test_a');b=await login('test_b');
  });
  afterAll(async()=>{await app?.close();await pool?.end();});
  function call(token:string,path:string,method='GET',body?:object,version?:number):Promise<Response>{return fetch(`${base}${path}`,{method,headers:{authorization:`Bearer ${token}`,'content-type':'application/json','operation-id':randomUUID(),...(version?{'if-match':`"${version}"`}:{})},...(body?{body:JSON.stringify(body)}:{})});}
  function today():string{return new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());}

  it('combines filters and paginates with a signed filter-bound cursor',async()=>{
    const mark=`M205-${randomUUID().slice(0,8)}`;
    const ids:string[]=[];
    for(let i=0;i<5;i++){
      const body={title:`${mark} 岗位 ${i}`,source:'测试平台',status:i===0?'applied':'contacting',discovered_on:'2024-02-29',...(i===0?{applied_on:'2024-03-01'}:{})};
      ids.push((await json<CardResult>(await call(a.access_token,'/cards','POST',body))).card.id);
    }
    await pool.query("UPDATE cards SET created_at='2026-12-01T00:00:00.123456Z'::timestamptz WHERE id=ANY($1::uuid[])",[ids]);
    const filters=`status=contacting&q=${encodeURIComponent(mark)}&date_type=discovered_on&from=2024-02-29&to=2024-02-29&limit=2`;
    const seen:string[]=[];let cursor:string|null=null;
    do{
      const page:Page=await json<Page>(await call(a.access_token,`/cards?${filters}${cursor?`&cursor=${encodeURIComponent(cursor)}`:''}`));
      seen.push(...page.items.map(x=>x.id));cursor=page.next_cursor;
    }while(cursor);
    expect(seen).toHaveLength(4);expect(new Set(seen).size).toBe(4);expect(seen).not.toContain(ids[0]);
    const first=await json<Page>(await call(a.access_token,`/cards?${filters}`));
    expect(first.next_cursor).not.toBeNull();
    expect((await call(a.access_token,`/cards?${filters.replace('status=contacting','status=applied')}&cursor=${encodeURIComponent(first.next_cursor||'')}`)).status).toBe(422);
    const tampered=`${first.next_cursor?.slice(0,-1)}x`;
    expect((await call(a.access_token,`/cards?${filters}&cursor=${encodeURIComponent(tampered)}`)).status).toBe(422);
    expect((await call(b.access_token,`/cards?${filters}&cursor=${encodeURIComponent(first.next_cursor||'')}`)).status).toBe(422);
    expect((await json<Page>(await call(b.access_token,`/cards?q=${encodeURIComponent(mark)}`))).items).toHaveLength(0);
    expect((await json<Page>(await call(a.access_token,`/cards?q=${encodeURIComponent(mark)}&date_type=applied_on&from=2024-03-01&to=2024-03-01`))).items.map(x=>x.id)).toEqual([ids[0]]);
    expect((await call(a.access_token,'/cards?from=2024-02-29')).status).toBe(422);
    expect((await call(a.access_token,'/cards?date_type=discovered_on&from=2024-02-30')).status).toBe(422);
  });

  it('uses latest progress date and counts distinct cards across a year boundary',async()=>{
    const before=await json<Weekly>(await call(a.access_token,'/me/weekly-review?week_on=2025-12-31'));
    expect([before.week_start,before.week_end]).toEqual(['2025-12-29','2026-01-04']);
    const card=await json<CardResult>(await call(a.access_token,'/cards','POST',{title:`M205-week-${randomUUID()}`,source:'平台'}));
    const progress=(occurred_on:string,note:string,version:number)=>call(a.access_token,`/cards/${card.card.id}/progress`,'POST',{occurred_on,kind:'contact',stage:'contacting',note,update_current_status:false},version);
    expect((await progress('2025-12-31','一',1)).status).toBe(201);
    expect((await progress('2026-01-01','二',2)).status).toBe(201);
    const after=await json<Weekly>(await call(a.access_token,'/me/weekly-review?week_on=2025-12-31'));
    expect(after.updated_cards-before.updated_cards).toBe(1);
    const current=await json<Page>(await call(a.access_token,`/cards?date_type=latest_progress_on&from=2026-01-01&to=2026-01-01&q=M205-week`));
    expect(current.items.some(x=>x.id===card.card.id)).toBe(true);
    const old=await json<Page>(await call(a.access_token,`/cards?date_type=latest_progress_on&from=2025-12-31&to=2025-12-31&q=M205-week`));
    expect(old.items.some(x=>x.id===card.card.id)).toBe(false);
    expect((await call(a.access_token,'/me/weekly-review?week_on=2025-02-30')).status).toBe(422);
  });

  it('removes completed actions from dashboard and weekly pending counts',async()=>{
    const before=await json<Dashboard>(await call(a.access_token,'/me/dashboard'));
    const weekBefore=await json<Weekly>(await call(a.access_token,`/me/weekly-review?week_on=${today()}`));
    const card=await json<CardResult>(await call(a.access_token,'/cards','POST',{title:`M205-dashboard-${randomUUID()}`,source:'平台',status:'contacting'}));
    const created=await json<{action:{id:string};card_version:number}>(await call(a.access_token,`/cards/${card.card.id}/actions`,'POST',{content:'今日跟进',due_on:today()},1));
    const during=await json<Dashboard>(await call(a.access_token,'/me/dashboard'));
    const weekDuring=await json<Weekly>(await call(a.access_token,`/me/weekly-review?week_on=${today()}`));
    expect(during.active_cards-before.active_cards).toBe(1);
    expect(during.due_today_or_overdue-before.due_today_or_overdue).toBe(1);
    expect(weekDuring.pending_due_this_week-weekBefore.pending_due_this_week).toBe(1);
    expect((await call(a.access_token,`/actions/${created.action.id}/complete`,'POST',undefined,2)).status).toBe(200);
    const done=await json<Dashboard>(await call(a.access_token,'/me/dashboard'));
    const weekDone=await json<Weekly>(await call(a.access_token,`/me/weekly-review?week_on=${today()}`));
    expect(done.due_today_or_overdue).toBe(before.due_today_or_overdue);
    expect(weekDone.pending_due_this_week).toBe(weekBefore.pending_due_this_week);
    expect((await call(b.access_token,'/me/dashboard')).status).toBe(200);
    expect((await call('','/me/dashboard')).status).toBe(401);
  });
  it('counts overdue pending actions independently of the selected week',async()=>{
    const current=today();
    const yesterday=new Date(`${current}T00:00:00Z`);yesterday.setUTCDate(yesterday.getUTCDate()-1);
    const due=yesterday.toISOString().slice(0,10);
    const before=await json<Dashboard>(await call(a.access_token,'/me/dashboard'));
    const weekBefore=await json<Weekly>(await call(a.access_token,'/me/weekly-review?week_on=2025-12-31'));
    const card=await json<CardResult>(await call(a.access_token,'/cards','POST',{title:`M205-overdue-${randomUUID()}`,source:'平台'}));
    const action=await json<{action:{id:string}}>(await call(a.access_token,`/cards/${card.card.id}/actions`,'POST',{content:'逾期跟进',due_on:due},1));
    const during=await json<Dashboard>(await call(a.access_token,'/me/dashboard'));
    const weekDuring=await json<Weekly>(await call(a.access_token,'/me/weekly-review?week_on=2025-12-31'));
    expect(during.due_today_or_overdue-before.due_today_or_overdue).toBe(1);
    expect(weekDuring.overdue_pending-weekBefore.overdue_pending).toBe(1);
    expect((await call(a.access_token,`/actions/${action.action.id}/complete`,'POST',undefined,2)).status).toBe(200);
    const done=await json<Weekly>(await call(a.access_token,'/me/weekly-review?week_on=2025-12-31'));
    expect(done.overdue_pending).toBe(weekBefore.overdue_pending);
  });
});
