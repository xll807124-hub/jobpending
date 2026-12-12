import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import ExcelJS from 'exceljs';
import { Pool } from 'pg';
import { AppModule } from '../src/module';

const suite=process.env.DATABASE_URL&&process.env.TEST_SESSION_SECRET&&process.env.EXPORT_DOWNLOAD_SECRET?describe:describe.skip;
type Session={access_token:string;profile:{id:string}};
type Ticket={export_id:string;download_url:string;download_token:string;expires_at:string};
type CardResult={card:{id:string;version:number}};
async function json<T>(response:Response):Promise<T>{return response.json() as Promise<T>;}

suite('M3-01 exports integration',()=>{
  let app:INestApplication,base:string,pool:Pool,a:Session,b:Session,folder:string;
  beforeAll(async()=>{
    process.env.NODE_ENV='test';folder=await mkdtemp(join(tmpdir(),'gap-m301-'));process.env.EXPORT_DIR=folder;
    pool=new Pool({connectionString:process.env.DATABASE_URL});
    app=await NestFactory.create(AppModule,{logger:false});app.setGlobalPrefix('v1');await app.listen(0,'127.0.0.1');base=`http://127.0.0.1:${app.getHttpServer().address().port}/v1`;
    const login=async(test_identity:string)=>json<Session>(await fetch(`${base}/auth/test-session`,{method:'POST',headers:{'content-type':'application/json','x-test-session-secret':process.env.TEST_SESSION_SECRET||''},body:JSON.stringify({test_identity})}));
    a=await login('test_a');b=await login('test_b');
  });
  afterAll(async()=>{
    await app?.close();await pool?.end();
    if(resolve(folder).startsWith(resolve(tmpdir())+'\\')&&folder.includes('gap-m301-'))await rm(folder,{recursive:true,force:true});
  });
  function call(token:string,path:string,method='GET',body?:object,op=randomUUID(),version?:number,downloadToken?:string):Promise<Response>{
    return fetch(`${base}${path}`,{method,headers:{authorization:`Bearer ${token}`,'content-type':'application/json','operation-id':op,...(version?{'if-match':`"${version}"`}:{}),...(downloadToken?{'download-token':downloadToken}:{})},...(body?{body:JSON.stringify(body)}:{})});
  }
  it('generates six sheets of only visible owner data with text-safe cells',async()=>{
    const dangerous='=HYPERLINK("https://example.invalid","open")';
    const aCard=await json<CardResult>(await call(a.access_token,'/cards','POST',{title:dangerous,source:'M301 测试平台',note:'@敏感备注',action_command:{content:'+提醒',due_on:'2026-12-01'}}));
    const bCard=await json<CardResult>(await call(b.access_token,'/cards','POST',{title:'B 私有卡',source:'M301 测试平台'}));
    const hidden=await json<CardResult>(await call(a.access_token,'/cards','POST',{title:'应排除的删除卡',source:'M301 测试平台'}));
    await pool.query('UPDATE cards SET deleted_at=now() WHERE id=$1',[hidden.card.id]);
    await pool.query('INSERT INTO progress(user_id,card_id,occurred_on,kind,stage,note) SELECT $1,$2,DATE \'2026-01-01\',\'other\',\'pending_application\',\'+批量文本\' FROM generate_series(1,1200)',[a.profile.id,aCard.card.id]);
    const patched=await call(a.access_token,`/cards/${aCard.card.id}`,'PATCH',{status:'contacting'},randomUUID(),1);
    expect(patched.status).toBe(200);
    const op=randomUUID();
    const create=()=>call(a.access_token,'/exports/cards','POST',undefined,op);
    expect((await call('','/exports/cards','POST')).status).toBe(401);
    const [created,concurrent]=await Promise.all([create(),create()]);
    expect(created.status).toBe(200);expect(concurrent.status).toBe(200);
    expect(created.headers.get('cache-control')).toBe('no-store');
    const ticket=await json<Ticket>(created);
    expect(ticket.download_url).toBe(`/exports/${ticket.export_id}/download`);
    const retried=await json<Ticket>(await create());expect(retried).toEqual(ticket);
    expect((await pool.query('SELECT count(*)::int AS n FROM exports WHERE id=$1',[ticket.export_id])).rows[0].n).toBe(1);
    expect((await call(b.access_token,ticket.download_url,'GET',undefined,randomUUID(),undefined,ticket.download_token)).status).toBe(404);
    expect((await call(a.access_token,ticket.download_url,'GET',undefined,randomUUID(),undefined,'wrong')).status).toBe(404);
    const downloaded=await call(a.access_token,ticket.download_url,'GET',undefined,randomUUID(),undefined,ticket.download_token);
    expect(downloaded.status).toBe(200);expect(downloaded.headers.get('cache-control')).toBe('no-store');
    expect(downloaded.headers.get('content-type')).toContain('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    const workbook=new ExcelJS.Workbook();await workbook.xlsx.load(Buffer.from(await downloaded.arrayBuffer()) as unknown as Parameters<typeof workbook.xlsx.load>[0]);
    expect(workbook.worksheets.map(sheet=>sheet.name)).toEqual(['投递卡','进展记录','状态事件','动作记录','动作事件','备份说明']);
    const cards=workbook.getWorksheet('投递卡');expect(cards).toBeDefined();
    const cardSheet=cards!;const headers=(cardSheet.getRow(1).values as string[]).slice(1);
    const cardRows=cardSheet.getRows(2,cardSheet.rowCount-1)||[];
    const titleIndex=headers.indexOf('标题')+1;
    expect(headers).toEqual(expect.arrayContaining(['标题','投递方式','当前状态','创建时间']));
    expect(headers.some(item=>item==='id'||item==='title'||item==='status')).toBe(false);
    expect(cardRows.some(row=>row.getCell(titleIndex).value===`'${dangerous}`)).toBe(true);
    expect(cardRows.some(row=>String(row.getCell(titleIndex).value).includes('B 私有卡'))).toBe(false);
    expect(cardRows.some(row=>String(row.getCell(titleIndex).value).includes('应排除的删除卡'))).toBe(false);
    const formulaRow=cardRows.find(row=>row.getCell(titleIndex).value===`'${dangerous}`)!;
    expect(formulaRow.getCell(titleIndex).value).toBe(`'${dangerous}`);
    expect(typeof formulaRow.getCell(titleIndex).value).toBe('string');
    expect(formulaRow.getCell(headers.indexOf('当前状态')+1).value).toBe('沟通中');
    const progress=workbook.getWorksheet('进展记录')!;
    expect(progress.rowCount).toBeGreaterThan(1200);
    const expected=await pool.query<{cards:number;progress:number;status_events:number;actions:number;action_events:number}>(`
      SELECT
      (SELECT count(*)::int FROM cards c WHERE c.user_id=$1 AND c.deleted_at IS NULL) cards,
      (SELECT count(*)::int FROM progress p JOIN cards c ON c.id=p.card_id WHERE p.user_id=$1 AND c.deleted_at IS NULL) progress,
      (SELECT count(*)::int FROM card_status_events e JOIN cards c ON c.id=e.card_id WHERE e.user_id=$1 AND c.deleted_at IS NULL) status_events,
      (SELECT count(*)::int FROM actions a JOIN cards c ON c.id=a.card_id WHERE a.user_id=$1 AND c.deleted_at IS NULL) actions,
      (SELECT count(*)::int FROM action_events e JOIN actions a ON a.id=e.action_id JOIN cards c ON c.id=a.card_id WHERE e.user_id=$1 AND c.deleted_at IS NULL) action_events`,[a.profile.id]);
    const count=expected.rows[0];
    expect(cardSheet.rowCount-1).toBe(count.cards);
    expect(progress.rowCount-1).toBe(count.progress);
    expect(workbook.getWorksheet('状态事件')!.rowCount-1).toBe(count.status_events);
    expect(workbook.getWorksheet('动作记录')!.rowCount-1).toBe(count.actions);
    expect(workbook.getWorksheet('动作事件')!.rowCount-1).toBe(count.action_events);
    const notes=workbook.getWorksheet('备份说明')!;
    expect(notes.getCell('B2').value).toBe('2');
    expect(notes.getCell('B9').value).toContain('不支持用户通过此文件自行导入恢复');
    const anotherSession=await json<Session>(await fetch(`${base}/auth/test-session`,{method:'POST',headers:{'content-type':'application/json','x-test-session-secret':process.env.TEST_SESSION_SECRET||''},body:JSON.stringify({test_identity:'test_a'})}));
    expect((await call(anotherSession.access_token,ticket.download_url,'GET',undefined,randomUUID(),undefined,ticket.download_token)).status).toBe(404);
    await pool.query("UPDATE exports SET expires_at=now()-interval '1 second' WHERE id=$1",[ticket.export_id]);
    const expired=await call(a.access_token,ticket.download_url,'GET',undefined,randomUUID(),undefined,ticket.download_token);
    expect(expired.status).toBe(410);expect((await json<{code:string}>(expired)).code).toBe('DOWNLOAD_EXPIRED');
  });
  it('rolls back operation and removes file if export metadata cannot commit',async()=>{
    const filesBefore=(await readdir(folder)).filter(name=>name.endsWith('.xlsx')).length;
    await pool.query(`CREATE OR REPLACE FUNCTION m301_fail_export() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected export metadata failure'; END $$`);
    await pool.query('CREATE TRIGGER m301_fail_export BEFORE INSERT ON exports FOR EACH ROW EXECUTE FUNCTION m301_fail_export()');
    try{
      const op=randomUUID();
      expect((await call(a.access_token,'/exports/cards','POST',undefined,op)).status).toBe(500);
      expect((await pool.query('SELECT 1 FROM operations WHERE user_id=$1 AND id=$2',[a.profile.id,op])).rowCount).toBe(0);
      const files=await readdir(folder);
      expect(files.filter(name=>name.endsWith('.xlsx')).length).toBeLessThanOrEqual(filesBefore);
      expect(files.some(name=>name.endsWith('.part'))).toBe(false);
    }finally{
      await pool.query('DROP TRIGGER m301_fail_export ON exports');
      await pool.query('DROP FUNCTION m301_fail_export()');
    }
  });
});
