import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Pool } from 'pg';
import { AppModule } from '../src/module';
import { Database } from '../src/database';
import { CaseEventKeys, CaseEventPayload, IndependentCaseEventStore } from '../src/case-events';
import { RecoveryCaseReplayer } from '../src/recovery-case-replay';

const suite = process.env.DATABASE_URL && process.env.EVENT_DATABASE_URL && process.env.EVENT_HMAC_KEYS && process.env.TEST_SESSION_SECRET ? describe : describe.skip;
suite('M3 QA second recovery case-event safety', () => {
  let app: INestApplication, base: string, db: Database, events: Pool, store: IndependentCaseEventStore;
  let userId: string, token: string, cardId: string;
  const createdEventIds: string[] = [];
  const keys = () => new CaseEventKeys();
  const copy = async (payload: CaseEventPayload) => {
    const signed = keys().sign(payload);
    await store.copy({ event_id: payload.id, payload, payload_hash: signed.payloadHash, event_hmac: signed.eventHmac }, keys());
    createdEventIds.push(payload.id);
  };
  const payload = (caseId: string, caseVersion: number, eventType: CaseEventPayload['event_type'], card = cardId): CaseEventPayload => ({
    id: randomUUID(), schema_version: 1, case_id: caseId, case_version: caseVersion, user_id: userId, card_id: card,
    event_type: eventType, occurred_at: new Date().toISOString(), hold_started_at: null, hold_ended_at: null,
    original_expires_at: null, effective_expires_at: null, notice_id: null, integrity_key_version: keys().activeVersion,
  });
  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    db = new Database(); events = new Pool({ connectionString: process.env.EVENT_DATABASE_URL });
    store = new IndependentCaseEventStore();
    app = await NestFactory.create(AppModule, { logger: false }); app.setGlobalPrefix('v1'); await app.listen(0, '127.0.0.1');
    base = `http://127.0.0.1:${app.getHttpServer().address().port}/v1`;
    const login = await fetch(`${base}/auth/test-session`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-test-session-secret': process.env.TEST_SESSION_SECRET || '' }, body: JSON.stringify({ test_identity: 'test_a' }) });
    expect(login.status).toBe(200);
    const session = await login.json() as { access_token: string; profile: { id: string } };
    token = session.access_token; userId = session.profile.id;
    const created = await fetch(`${base}/cards`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'operation-id': randomUUID() }, body: JSON.stringify({ title: `M311 replay ${randomUUID()}`, source: 'QA' }) });
    expect(created.status).toBe(201);
    cardId = ((await created.json()) as { card: { id: string } }).card.id;
  });
  afterAll(async () => {
    await app?.close(); await db?.onModuleDestroy(); await store?.close();
    if (events && createdEventIds.length) {
      await events.query('ALTER TABLE independent_recovery_case_events DISABLE TRIGGER independent_case_event_immutable');
      try { await events.query('DELETE FROM independent_recovery_case_events WHERE event_id=ANY($1::uuid[])', [createdEventIds]); }
      finally { await events.query('ALTER TABLE independent_recovery_case_events ENABLE TRIGGER independent_case_event_immutable'); }
    }
    await events?.end();
  });

  it('keeps a released case released on repeated replay', async () => {
    const caseId = randomUUID();
    await copy(payload(caseId, 1, 'quarantined'));
    await copy(payload(caseId, 2, 'unquarantined'));
    const replayer = new RecoveryCaseReplayer(db, store, keys());
    expect(await replayer.replay()).toMatchObject({ cases: 1, events: 2, replayed: 2, blocked_cases: 0 });
    const visible = () => db.query<{ visible: boolean }>('SELECT recovery_card_visible($1::uuid,$2::uuid) AS visible', [userId, cardId]);
    expect((await visible()).rows[0].visible).toBe(true);
    expect(await replayer.replay()).toMatchObject({ cases: 1, events: 2, replayed: 0, blocked_cases: 0 });
    expect((await visible()).rows[0].visible).toBe(true);
    expect((await db.query<{ count: number }>('SELECT count(*)::int AS count FROM recovery_quarantines WHERE case_id=$1 AND resolved_at IS NULL', [caseId])).rows[0].count).toBe(0);
    expect((await db.query<{ state: string }>('SELECT state FROM recovery_read_gate WHERE singleton=true')).rows[0].state).toBe('closed');
  });

  it('fails closed on an old v2 dispute event missing original identifiers', async () => {
    const legacyCase = randomUUID();
    await copy(payload(legacyCase, 1, 'quarantined'));
    const old: CaseEventPayload = { ...payload(legacyCase, 2, 'dispute_opened'), schema_version: 2, dispute_deadline_at: new Date(Date.now() + 14 * 86400000).toISOString(), cleanup_after: new Date(Date.now() + 30 * 86400000).toISOString(), case_status: 'disputed' };
    await copy(old);
    const result = await new RecoveryCaseReplayer(db, store, keys()).replay();
    expect(result.blocked_cases).toBe(1);
    expect((await db.query('SELECT 1 FROM recovery_cases WHERE id=$1', [legacyCase])).rowCount).toBe(0);
    expect((await db.query<{ state: string }>('SELECT state FROM recovery_read_gate WHERE singleton=true')).rows[0].state).toBe('closed');
  });

  it('does not open after event store failure or an invalid HMAC', async () => {
    const unavailable = new IndependentCaseEventStore('postgresql://gapqa@127.0.0.1:59999/missing');
    try { await expect(new RecoveryCaseReplayer(db, unavailable, keys()).replay()).rejects.toThrow(); }
    finally { await unavailable.close(); }
    const bad = payload(randomUUID(), 1, 'quarantined');
    await events.query(`INSERT INTO independent_recovery_case_events(event_id,case_id,case_version,user_id,card_id,payload,payload_hash,event_hmac)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, [bad.id, bad.case_id, bad.case_version, bad.user_id, bad.card_id, JSON.stringify(bad), '0'.repeat(64), '0'.repeat(64)]);
    createdEventIds.push(bad.id);
    await expect(new RecoveryCaseReplayer(db, store, keys()).replay()).rejects.toThrow('RECOVERY_CASE_EVENT_INTEGRITY_MISMATCH');
    expect((await db.query<{ state: string }>('SELECT state FROM recovery_read_gate WHERE singleton=true')).rows[0].state).toBe('closed');
  });
});
