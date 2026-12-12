import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Pool } from 'pg';
import ExcelJS from 'exceljs';
import { AppModule } from '../src/module';

const suite=process.env.DATABASE_URL&&process.env.TEST_SESSION_SECRET&&process.env.EXPORT_DOWNLOAD_SECRET?describe:describe.skip;
suite('M3-08 quarantine read boundary',()=>{
  let app:INestApplication,base:string,db:Pool,token:string,userId:string;
  beforeAll(async()=>{
    process.env.NODE_ENV='test';
    db=new Pool({connectionString:process.env.DATABASE_URL});
    app=await NestFactory.create(AppModule,{logger:false});app.setGlobalPrefix('v1');await app.listen(0,'127.0.0.1');base=`http://127.0.0.1:${app.getHttpServer().address().port}/v1`;
    const login=await fetch(`${base}/auth/test-session`,{method:'POST',headers:{'content-type':'application/json','x-test-session-secret':process.env.TEST_SESSION_SECRET||''},body:JSON.stringify({test_identity:'test_a'})});
    expect(login.status).toBe(200);
    const session=await login.json() as {access_token:string;profile:{id:string}};token=session.access_token;userId=session.profile.id;
  });
  afterAll(async()=>{delete process.env.RECOVERY_MODE;await app?.close();await db?.end();});
  const call=(path:string,method='GET',body?:object,op?:string)=>fetch(`${base}${path}`,{method,headers:{authorization:`Bearer ${token}`,'content-type':'application/json',...(op?{'operation-id':op}:{})},...(body?{body:JSON.stringify(body)}:{})});
  it('fails closed in recovery mode until gate is explicitly opened',async()=>{
    process.env.RECOVERY_MODE='true';
    const closed=await call('/cards');expect(closed.status).toBe(503);expect((await closed.json() as {code:string}).code).toBe('RECOVERY_NOT_VERIFIED');
    delete process.env.RECOVERY_MODE;
  });
  it('excludes quarantined card and linked data from all normal read paths and export',async()=>{
    const created=await call('/cards','POST',{title:`隔离 ${randomUUID()}`,source:'M308 QA',action_command:{content:'隔离动作',due_on:'2026-12-08'}},randomUUID());
    expect(created.status).toBe(201);
    const card=await created.json() as {card:{id:string;version:number}};const id=card.card.id;
    const progress=await fetch(`${base}/cards/${id}/progress`,{method:'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json','operation-id':randomUUID(),'if-match':`"${card.card.version}"`},body:JSON.stringify({occurred_on:'2026-12-01',kind:'contact',stage:'contacting',update_current_status:false,note:'隔离进展'})});
    expect(progress.status).toBe(201);
    await db.query('INSERT INTO recovery_quarantines(user_id,card_id,case_id,reason) VALUES($1,$2,$3,$4)',[userId,id,randomUUID(),'test_mismatch']);
    expect((await call(`/cards/${id}`)).status).toBe(404);
    expect((await call(`/cards/${id}/progress`)).status).toBe(404);
    expect((await call(`/cards/${id}/actions`)).status).toBe(404);
    expect((await call(`/cards/${id}/deletion-preview`)).status).toBe(404);
    const list=await (await call('/cards')).json() as {items:{id:string}[]};expect(list.items.some(item=>item.id===id)).toBe(false);
    const pending=await (await call('/actions')).json() as {id:string;card_id:string}[];expect(pending.some(item=>item.card_id===id)).toBe(false);
    const dashboard=await (await call('/me/dashboard')).json() as {recent_progress:{card_id:string}[]};expect(dashboard.recent_progress.some(item=>item.card_id===id)).toBe(false);
    const weekly=await (await call('/me/weekly-review')).json() as {updated_cards:number;pending_due_this_week:number};
    expect(typeof weekly.updated_cards).toBe('number');
    const listingAfter=await (await call('/cards')).json() as {items:{id:string}[]};
    expect(listingAfter.items.some(item=>item.id===id)).toBe(false);
    const exportResponse=await call('/exports/cards','POST',undefined,randomUUID());expect(exportResponse.status).toBe(200);
    const ticket=await exportResponse.json() as {download_url:string;download_token:string};
    const file=await fetch(`${base}${ticket.download_url}`,{headers:{authorization:`Bearer ${token}`,'download-token':ticket.download_token}});expect(file.status).toBe(200);
    const book=new ExcelJS.Workbook();await book.xlsx.load(Buffer.from(await file.arrayBuffer()) as never);
    for(const sheet of book.worksheets)for(const row of sheet.getRows(2,sheet.rowCount)||[])expect(JSON.stringify(row.values)).not.toContain(id);
  });
});
