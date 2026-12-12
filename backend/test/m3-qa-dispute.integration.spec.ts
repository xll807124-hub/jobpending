import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Pool } from 'pg';
import { AppModule } from '../src/module';
import { Database } from '../src/database';
import { CaseEventKeys, CaseEventPayload, CaseEventReplicator, CaseEventWriter, IndependentCaseEventStore } from '../src/case-events';
import { RecoveryNoticeService } from '../src/recovery-notices';
import { EventKeys, EventReplicator, IndependentEventStore } from '../src/deletion-events';
import { DataControlService } from '../src/data-control';

const suite = process.env.DATABASE_URL && process.env.EVENT_DATABASE_URL && process.env.EVENT_HMAC_KEYS && process.env.TEST_SESSION_SECRET ? describe : describe.skip;
suite('M3 QA D-10 dispute confirmation and scope', () => {
  let app: INestApplication, base: string, db: Database, pool: Pool, caseStore: IndependentCaseEventStore;
  let a: { access_token: string; profile: { id: string } }, b: { access_token: string; profile: { id: string } };
  let disputedCaseId = '';
  const call = (token: string, path: string, method = 'GET', body?: object, op?: string) => fetch(`${base}${path}`, {
    method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...(op ? { 'operation-id': op } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const replicate = async () => new CaseEventReplicator(db, caseStore, new CaseEventKeys()).replicateOne();
  const createCase = async () => {
    const created = await call(a.access_token, '/cards', 'POST', { title: `Dispute QA ${randomUUID()}`, source: 'QA' }, randomUUID());
    expect(created.status).toBe(201);
    const cardId = ((await created.json()) as { card: { id: string } }).card.id;
    const deleted = await fetch(`${base}/cards/${cardId}`, { method: 'DELETE', headers: { authorization: `Bearer ${a.access_token}`, 'operation-id': randomUUID(), 'if-match': '"1"' } });
    expect(deleted.status).toBe(202);
    const deletionStore = new IndependentEventStore();
    try { expect((await new EventReplicator(db, deletionStore, new EventKeys()).replicateOne()).delivered).toBe(true); }
    finally { await deletionStore.close(); }
    const deadline = await db.query<{ restore_expires_at: Date }>('SELECT restore_expires_at FROM deletion_events WHERE card_id=$1 AND event_type=\'deleted\' ORDER BY created_at DESC LIMIT 1', [cardId]);
    const caseId = randomUUID(), eventId = randomUUID(), occurred = new Date().toISOString();
    await db.transaction(async client => {
      await client.query('INSERT INTO recovery_quarantines(user_id,card_id,case_id,reason) VALUES($1,$2,$3,$4)', [a.profile.id, cardId, caseId, 'QA']);
      await client.query("INSERT INTO recovery_cases(id,user_id,card_id,status,version,reason,original_expires_at) VALUES($1,$2,$3,'investigating',1,'QA',$4)", [caseId, a.profile.id, cardId, deadline.rows[0].restore_expires_at]);
      const payload: CaseEventPayload = { id: eventId, schema_version: 1, case_id: caseId, case_version: 1, user_id: a.profile.id, card_id: cardId, event_type: 'quarantined', occurred_at: occurred, hold_started_at: null, hold_ended_at: null, original_expires_at: null, effective_expires_at: null, notice_id: null, integrity_key_version: new CaseEventKeys().activeVersion };
      await new CaseEventWriter(new CaseEventKeys()).record(client, payload);
    });
    expect((await replicate()).delivered).toBe(true);
    await new RecoveryNoticeService(db).markUnrecoverable(caseId, 'qa-reviewer', 'controlled QA decision');
    expect((await replicate()).delivered).toBe(true);
    expect((await replicate()).delivered).toBe(true);
    return caseId;
  };
  beforeAll(async () => {
    process.env.NODE_ENV = 'test'; delete process.env.RECOVERY_MODE;
    db = new Database(); pool = new Pool({ connectionString: process.env.DATABASE_URL });
    caseStore = new IndependentCaseEventStore();
    app = await NestFactory.create(AppModule, { logger: false }); app.setGlobalPrefix('v1'); await app.listen(0, '127.0.0.1');
    base = `http://127.0.0.1:${app.getHttpServer().address().port}/v1`;
    const login = async (test_identity: string) => {
      const response = await fetch(`${base}/auth/test-session`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-test-session-secret': process.env.TEST_SESSION_SECRET || '' }, body: JSON.stringify({ test_identity }) });
      expect(response.status).toBe(200);
      return response.json() as Promise<typeof a>;
    };
    a = await login('test_a'); b = await login('test_b');
  });
  afterAll(async () => { delete process.env.CASE_EVENT_TEST_SKIP_REPLICATION; await app?.close(); await pool?.end(); await db?.onModuleDestroy(); await caseStore?.close(); });

  it('provides an in-app notice and confirms one dispute exactly once', async () => {
    const caseId = await createCase();
    const caseDetail = await call(a.access_token, `/me/recovery-cases/${caseId}`);
    expect(caseDetail.status).toBe(200);
    const cleanup = await db.query<{ cleanup_after: Date }>('SELECT cleanup_after FROM recovery_cases WHERE id=$1', [caseId]);
    expect((await caseDetail.json() as { dispute_deadline_at: string }).dispute_deadline_at).toBe(cleanup.rows[0].cleanup_after.toISOString());
    const notices = await call(a.access_token, '/me/notices'); expect(notices.status).toBe(200);
    const list = await notices.json() as { case_id: string; created_at: string }[];
    const notice = list.find(item => item.case_id === caseId);
    expect(notice?.created_at).toBeTruthy();
    const decision = await db.query<{ decision_at: Date }>('SELECT decision_at FROM recovery_cases WHERE id=$1', [caseId]);
    expect(notice!.created_at).toBe(decision.rows[0].decision_at.toISOString());
    expect((await call(b.access_token, '/me/notices').then(response => response.json()) as { case_id: string }[]).some(item => item.case_id === caseId)).toBe(false);
    expect((await call(b.access_token, `/me/recovery-cases/${caseId}`)).status).toBe(404);
    const op = randomUUID(), path = `/me/recovery-cases/${caseId}/disputes`, body = { reason: '资料不完整，请复核' };
    expect((await call(b.access_token, path, 'POST', body, randomUUID())).status).toBe(404);
    process.env.CASE_EVENT_TEST_SKIP_REPLICATION = 'true';
    const first = await call(a.access_token, path, 'POST', body, op);
    expect(first.status).toBe(202); expect(first.headers.get('location')).toBe(`/v1/operations/${op}`);
    expect((await first.json() as { status: string }).status).toBe('processing');
    expect((await call(a.access_token, path, 'POST', body, op)).status).toBe(202);
    const pending = await call(a.access_token, `/operations/${op}`);
    expect(pending.status).toBe(200); expect((await pending.json() as { status: string }).status).toBe('processing');
    expect((await replicate()).delivered).toBe(true);
    delete process.env.CASE_EVENT_TEST_SKIP_REPLICATION;
    const confirmed = await call(a.access_token, path, 'POST', body, op);
    expect(confirmed.status).toBe(200); expect((await confirmed.json() as { status: string }).status).toBe('disputed');
    const operation = await call(a.access_token, `/operations/${op}`);
    expect(operation.status).toBe(200); expect((await operation.json() as { status: string }).status).toBe('completed');
    const duplicate = await call(a.access_token, path, 'POST', body, randomUUID());
    expect(duplicate.status).toBe(409); expect((await duplicate.json() as { code: string }).code).toBe('DISPUTE_ALREADY_SUBMITTED');
    expect((await pool.query<{ count: number }>('SELECT count(*)::int AS count FROM recovery_disputes WHERE case_id=$1', [caseId])).rows[0].count).toBe(1);
    disputedCaseId = caseId;
  });

  it('rejects an expired dispute and an unavailable independent case event store without writing', async () => {
    const expired = await createCase();
    await db.query('UPDATE recovery_cases SET cleanup_after=now()-interval \'1 second\' WHERE id=$1', [expired]);
    const late = await call(a.access_token, `/me/recovery-cases/${expired}/disputes`, 'POST', { reason: 'too late' }, randomUUID());
    expect(late.status).toBe(410); expect((await late.json() as { code: string }).code).toBe('DISPUTE_EXPIRED');
    expect((await pool.query('SELECT 1 FROM recovery_disputes WHERE case_id=$1', [expired])).rowCount).toBe(0);

    const unavailable = await createCase();
    const oldEventUrl = process.env.EVENT_DATABASE_URL;
    process.env.EVENT_DATABASE_URL = 'postgresql://gapqa@127.0.0.1:59999/missing';
    try {
      const op = randomUUID();
      const response = await call(a.access_token, `/me/recovery-cases/${unavailable}/disputes`, 'POST', { reason: 'store unavailable' }, op);
      expect(response.status).toBe(503); expect((await response.json() as { code: string }).code).toBe('EVENT_STORE_UNAVAILABLE');
      expect((await pool.query('SELECT 1 FROM operations WHERE user_id=$1 AND id=$2', [a.profile.id, op])).rowCount).toBe(0);
    } finally { process.env.EVENT_DATABASE_URL = oldEventUrl; }
  });

  it('escalates at 14 days, permits one bounded evidence extension, then closes with a final notice', async () => {
    expect(disputedCaseId).toBeTruthy();
    const service = new RecoveryNoticeService(db);
    const firstRow = await db.query<{ next_deadline_at: Date; original_expires_at: Date }>('SELECT next_deadline_at,original_expires_at FROM recovery_cases WHERE id=$1', [disputedCaseId]);
    const firstDeadline = firstRow.rows[0].next_deadline_at;
    expect(await service.advanceDue(new Date(firstDeadline.getTime() - 1))).toEqual({ processed: false });
    expect(await service.advanceDue(firstDeadline)).toMatchObject({ processed: true, case_id: disputedCaseId, status: 'escalated' });
    await expect(service.extendEvidence(disputedCaseId, 'qa-reviewer', 'new material', 14, new Date(firstDeadline.getTime() + 1))).rejects.toThrow('RECOVERY_CASE_EVENT_PENDING');
    expect((await replicate()).delivered).toBe(true);
    await expect(service.extendEvidence(disputedCaseId, 'qa-reviewer', 'too long', 15, new Date(firstDeadline.getTime() + 1))).rejects.toThrow('RECOVERY_EXTENSION_INPUT_INVALID');
    await service.extendEvidence(disputedCaseId, 'qa-reviewer', 'new material', 14, new Date(firstDeadline.getTime() + 1));
    const extended = await db.query<{ evidence_extension_used: boolean; next_deadline_at: Date }>('SELECT evidence_extension_used,next_deadline_at FROM recovery_cases WHERE id=$1', [disputedCaseId]);
    expect(extended.rows[0].evidence_extension_used).toBe(true);
    expect(extended.rows[0].next_deadline_at.getTime()).toBe(new Date(firstDeadline.getTime() + 1).getTime() + 14 * 86400000);
    await expect(service.extendEvidence(disputedCaseId, 'qa-reviewer', 'again', 1, new Date(firstDeadline.getTime() + 2))).rejects.toThrow('RECOVERY_EXTENSION_NOT_ALLOWED');
    expect((await replicate()).delivered).toBe(true);
    expect(await service.advanceDue(new Date(extended.rows[0].next_deadline_at.getTime() - 1))).toEqual({ processed: false });
    expect(await service.advanceDue(extended.rows[0].next_deadline_at)).toMatchObject({ processed: true, case_id: disputedCaseId, status: 'closed' });
    const closed = await db.query<{ status: string; final_notice_at: Date; cleanup_after: Date; original_expires_at: Date }>('SELECT status,final_notice_at,cleanup_after,original_expires_at FROM recovery_cases WHERE id=$1', [disputedCaseId]);
    expect(closed.rows[0].status).toBe('closed');
    expect(closed.rows[0].cleanup_after.getTime()).toBeGreaterThanOrEqual(closed.rows[0].final_notice_at.getTime() + 7 * 86400000);
    expect(closed.rows[0].cleanup_after.getTime()).toBeGreaterThanOrEqual(closed.rows[0].original_expires_at.getTime());
    expect((await db.query<{ count: number }>("SELECT count(*)::int AS count FROM account_notices WHERE case_id=$1 AND notice_type='final_decision'", [disputedCaseId])).rows[0].count).toBe(1);
    // A future clock affects every card in the database. Exercise cleanup only
    // in a dedicated database, not during the shared full-suite regression.
    if (process.env.M3_QA_DEDICATED_DB === 'true') {
      process.env.PURGE_TEST_NOW = new Date(closed.rows[0].cleanup_after.getTime() - 1).toISOString();
      expect(await new DataControlService(db).purgeExpiredOne()).toEqual({ processed: false });
      process.env.PURGE_TEST_NOW = closed.rows[0].cleanup_after.toISOString();
      expect(await new DataControlService(db).purgeExpiredOne()).toEqual({ processed: false });
      expect((await replicate()).delivered).toBe(true); expect((await replicate()).delivered).toBe(true);
      const purged = await new DataControlService(db).purgeExpiredOne();
      expect(purged).toMatchObject({ processed: true });
      expect((await db.query('SELECT 1 FROM cards WHERE id=$1', [(await db.query<{ card_id: string }>('SELECT card_id FROM recovery_cases WHERE id=$1', [disputedCaseId])).rows[0].card_id])).rowCount).toBe(0);
      const deletionStore = new IndependentEventStore();
      try { expect((await new EventReplicator(db, deletionStore, new EventKeys()).replicateOne()).delivered).toBe(true); }
      finally { await deletionStore.close(); }
      delete process.env.PURGE_TEST_NOW;
    } else {
      expect((await replicate()).delivered).toBe(true); expect((await replicate()).delivered).toBe(true);
    }
    expect(await service.advanceDue(new Date(closed.rows[0].cleanup_after.getTime() + 1))).toEqual({ processed: false });
  });

  it('accepts one supporting material for a body-missing blocked case without counting a second dispute', async () => {
    const caseId = await createCase();
    const path = `/me/recovery-cases/${caseId}/supporting-materials`;
    expect((await call(a.access_token, path, 'POST', { content: '补充说明' }, randomUUID())).status).toBe(409);
    const disputeOp = randomUUID();
    expect((await call(a.access_token, `/me/recovery-cases/${caseId}/disputes`, 'POST', { reason: '请复核缺正文' }, disputeOp)).status).toBe(200);
    await db.query("UPDATE recovery_disputes SET reason=NULL,body_recovered=false WHERE case_id=$1", [caseId]);
    await db.query('UPDATE recovery_cases SET recovery_blocked=true WHERE id=$1', [caseId]);
    const detail = await call(a.access_token, `/me/recovery-cases/${caseId}`);
    expect(detail.status).toBe(200);
    expect(await detail.json()).toMatchObject({ status: 'disputed', recovery_blocked: true, body_recovered: false });
    expect((await call(b.access_token, path, 'POST', { content: '他人材料' }, randomUUID())).status).toBe(404);
    process.env.CASE_EVENT_TEST_SKIP_REPLICATION = 'true';
    const op = randomUUID();
    const first = await call(a.access_token, path, 'POST', { content: '补交支持材料正文' }, op);
    expect(first.status).toBe(202); expect(first.headers.get('location')).toBe(`/v1/operations/${op}`);
    expect((await replicate()).delivered).toBe(true);
    delete process.env.CASE_EVENT_TEST_SKIP_REPLICATION;
    const confirmed = await call(a.access_token, path, 'POST', { content: '补交支持材料正文' }, op);
    expect(confirmed.status).toBe(200);
    expect(await confirmed.json()).toMatchObject({ status: 'disputed', recovery_blocked: true, body_recovered: false });
    const again = await call(a.access_token, path, 'POST', { content: '第二次材料' }, randomUUID());
    expect(again.status).toBe(409); expect((await again.json() as { code: string }).code).toBe('SUPPORT_MATERIAL_ALREADY_SUBMITTED');
    expect((await pool.query<{ count: number }>('SELECT count(*)::int AS count FROM recovery_supporting_materials WHERE case_id=$1', [caseId])).rows[0].count).toBe(1);
    expect((await pool.query<{ count: number }>('SELECT count(*)::int AS count FROM recovery_disputes WHERE case_id=$1', [caseId])).rows[0].count).toBe(1);
  });
});
