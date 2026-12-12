import { createHmac, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Pool } from 'pg';
import { AppModule } from '../src/module';
import { Database } from '../src/database';
import { DeletionPayload, EventKeys, EventReplicator, IndependentEventStore } from '../src/deletion-events';
import { RecoveryAuditor } from '../src/recovery-audit';
import { DataControlService } from '../src/data-control';
import { CaseEventKeys, CaseEventReplicator, IndependentCaseEventStore } from '../src/case-events';
import { RecoveryCaseService } from '../src/recovery-cases';
import { RecoveryCaseReplayer } from '../src/recovery-case-replay';
import { RecoveryNoticeService } from '../src/recovery-notices';

const qaCluster =
  process.env.DATABASE_URL &&
  process.env.EVENT_DATABASE_URL &&
  process.env.EVENT_HMAC_KEYS &&
  process.env.TEST_SESSION_SECRET &&
  new URL(process.env.DATABASE_URL).port === '55442';
const suite = qaCluster ? describe : describe.skip;
suite('M3 independent old-backup replay QA', () => {
  const pg = 'D:\\Software\\PostgreSQL\\16\\bin';
  const sourceUrl = process.env.DATABASE_URL || '';
  const sourceName = new URL(sourceUrl).pathname.slice(1);
  const suffix = randomUUID().replaceAll('-', '').slice(0, 10);
  const backup = join('D:\\project\\gap\\.qa', `m308-${suffix}.dump`);
  const eventBackup = join('D:\\project\\gap\\.qa', `m308-event-${suffix}.dump`);
  const restoredName = `gap_r_ok_${suffix}`;
  const mismatchName = `gap_r_bad_${suffix}`;
  const missingName = `gap_r_missing_${suffix}`;
  const oldName = `gap_r_old_${suffix}`;
  const oldEventName = `gap_r_old_events_${suffix}`;
  const expiredName = `gap_r_expired_${suffix}`;
  const caseSourceName = `gap_r_case_source_${suffix}`;
  const caseSecondName = `gap_r_case_second_${suffix}`;
  const caseEventName = `gap_r_case_events_${suffix}`;
  const caseBackup = join('D:\\project\\gap\\.qa', `m311-case-${suffix}.dump`);
  let app: INestApplication, base: string, source: Pool, sourceDb: Database, store: IndependentEventStore;
  let token: string, userId: string, cardId: string, deleteOp: string;
  let deletion: DeletionPayload;

  const runPg = (name: string, args: string[]) => execFileSync(join(pg, `${name}.exe`), args, { stdio: 'pipe' });
  const url = (name: string) => `postgresql://gapqa@127.0.0.1:55442/${name}`;
  const call = (path: string, method = 'GET', body?: object, version?: number, operationId?: string) => fetch(`${base}${path}`, {
    method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'operation-id': operationId || randomUUID(), ...(version ? { 'if-match': `"${version}"` } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const restore = (name: string) => {
    runPg('createdb', ['-h', '127.0.0.1', '-p', '55442', '-U', 'gapqa', name]);
    runPg('pg_restore', ['-h', '127.0.0.1', '-p', '55442', '-U', 'gapqa', '-d', name, backup]);
  };
  const audit = async (name: string) => {
    process.env.DATABASE_URL = url(name);
    const db = new Database();
    const auditor = new RecoveryAuditor(db, store, new EventKeys());
    try {
      const first = await auditor.quarantineIndependentEvents();
      const replay = await auditor.replayQuarantined();
      return { db, first, replay };
    } catch (error) { await db.onModuleDestroy(); throw error; }
    finally { process.env.DATABASE_URL = sourceUrl; }
  };

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    source = new Pool({ connectionString: sourceUrl });
    sourceDb = new Database();
    store = new IndependentEventStore();
    app = await NestFactory.create(AppModule, { logger: false });
    app.setGlobalPrefix('v1'); await app.listen(0, '127.0.0.1');
    base = `http://127.0.0.1:${app.getHttpServer().address().port}/v1`;
    const login = await fetch(`${base}/auth/test-session`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-test-session-secret': process.env.TEST_SESSION_SECRET || '' }, body: JSON.stringify({ test_identity: 'test_a' }) });
    expect(login.status).toBe(200);
    const session = await login.json() as { access_token: string; profile: { id: string } };
    token = session.access_token; userId = session.profile.id;
    const created = await call('/cards', 'POST', { title: `M308 backup ${suffix}`, source: 'QA', action_command: { content: 'Follow up', due_on: '2026-12-08' } });
    expect(created.status).toBe(201);
    cardId = ((await created.json()) as { card: { id: string } }).card.id;
    runPg('pg_dump', ['-h', '127.0.0.1', '-p', '55442', '-U', 'gapqa', '-Fc', '-f', backup, sourceName]);
    deleteOp = randomUUID();
    const deleted = await call(`/cards/${cardId}`, 'DELETE', undefined, 1, deleteOp);
    expect(deleted.status).toBe(202);
    const copied = await new EventReplicator(sourceDb, store, new EventKeys()).replicateOne();
    expect(copied).toEqual({ processed: true, delivered: true });
    const row = await source.query<{ payload: DeletionPayload }>('SELECT payload FROM deletion_events WHERE operation_id=$1', [deleteOp]);
    deletion = row.rows[0].payload;
    expect(deletion.affected_action_snapshot).toHaveLength(1);
    restore(restoredName); restore(mismatchName); restore(missingName); restore(oldName); restore(expiredName); restore(caseSourceName);
    const sourceEventName = new URL(process.env.EVENT_DATABASE_URL || '').pathname.slice(1);
    runPg('pg_dump', ['-h', '127.0.0.1', '-p', '55443', '-U', 'gapqa', '-Fc', '-f', eventBackup, sourceEventName]);
    runPg('createdb', ['-h', '127.0.0.1', '-p', '55443', '-U', 'gapqa', oldEventName]);
    runPg('pg_restore', ['-h', '127.0.0.1', '-p', '55443', '-U', 'gapqa', '-d', oldEventName, eventBackup]);
    runPg('createdb', ['-h', '127.0.0.1', '-p', '55443', '-U', 'gapqa', caseEventName]);
    runPg('pg_restore', ['-h', '127.0.0.1', '-p', '55443', '-U', 'gapqa', '-d', caseEventName, eventBackup]);
  });
  afterAll(async () => { process.env.DATABASE_URL = sourceUrl; await app?.close(); await source?.end(); await sourceDb?.onModuleDestroy(); await store?.close(); });

  it('replays original deletion and action IDs once while keeping the read gate closed', async () => {
    const { db, first, replay } = await audit(restoredName);
    try {
      expect(first).toMatchObject({ events: 1, quarantined_cards: 1, missing_cards: 0 });
      expect(replay).toEqual({ replayed: 1, blocked_cards: 0 });
      const card = await db.query<{ version: number; deleted_at: Date }>('SELECT version,deleted_at FROM cards WHERE id=$1', [cardId]);
      expect(card.rows[0].version).toBe(deletion.card_version);
      expect(card.rows[0].deleted_at.toISOString()).toBe(deletion.deleted_at);
      const action = await db.query<{ status: string }>('SELECT status FROM actions WHERE id=$1', [deletion.affected_action_snapshot[0].action_id]);
      expect(action.rows[0].status).toBe('ended');
      const event = await db.query('SELECT id FROM action_events WHERE id=$1', [deletion.affected_action_snapshot[0].event.id]);
      expect(event.rowCount).toBe(1);
      expect((await db.query('SELECT id FROM deletion_events WHERE id=$1', [deletion.id])).rowCount).toBe(1);
      expect((await db.query('SELECT id FROM operations WHERE user_id=$1 AND id=$2', [userId, deleteOp])).rowCount).toBe(1);
      const gate = await db.query<{ state: string; verified_at: Date | null }>('SELECT state,verified_at FROM recovery_read_gate WHERE singleton=true');
      expect(gate.rows[0]).toEqual({ state: 'closed', verified_at: null });
      process.env.DATABASE_URL = url(restoredName);
      expect(await new RecoveryAuditor(db, store, new EventKeys()).replayQuarantined()).toEqual({ replayed: 0, blocked_cards: 0 });
    } finally { process.env.DATABASE_URL = sourceUrl; await db.onModuleDestroy(); }
  });

  it('blocks same-count body tampering and preserves quarantine', async () => {
    process.env.DATABASE_URL = url(mismatchName);
    const recovered = new Database();
    try {
      await recovered.query('UPDATE cards SET title=$2 WHERE id=$1', [cardId, `M308 changed ${suffix}`]);
      const auditor = new RecoveryAuditor(recovered, store, new EventKeys());
      expect(await auditor.quarantineIndependentEvents()).toMatchObject({ events: 1, quarantined_cards: 1, missing_cards: 0 });
      expect(await auditor.replayQuarantined()).toEqual({ replayed: 0, blocked_cards: 1 });
      expect((await recovered.query('SELECT 1 FROM deletion_events WHERE id=$1', [deletion.id])).rowCount).toBe(0);
      expect((await recovered.query('SELECT 1 FROM recovery_quarantines WHERE card_id=$1 AND resolved_at IS NULL', [cardId])).rowCount).toBe(1);
      expect((await recovered.query<{ state: string }>('SELECT state FROM recovery_read_gate WHERE singleton=true')).rows[0].state).toBe('closed');
    } finally { process.env.DATABASE_URL = sourceUrl; await recovered.onModuleDestroy(); }
  });

  it('blocks a snapshot with missing linked action history', async () => {
    process.env.DATABASE_URL = url(missingName);
    const recovered = new Database();
    try {
      await recovered.query('DELETE FROM action_events WHERE action_id=$1', [deletion.affected_action_snapshot[0].action_id]);
      const auditor = new RecoveryAuditor(recovered, store, new EventKeys());
      expect(await auditor.quarantineIndependentEvents()).toMatchObject({ events: 1, quarantined_cards: 1, missing_cards: 0 });
      expect(await auditor.replayQuarantined()).toEqual({ replayed: 0, blocked_cards: 1 });
      expect((await recovered.query('SELECT 1 FROM deletion_events WHERE id=$1', [deletion.id])).rowCount).toBe(0);
      expect((await recovered.query('SELECT 1 FROM recovery_quarantines WHERE card_id=$1 AND resolved_at IS NULL', [cardId])).rowCount).toBe(1);
      expect((await recovered.query<{ state: string }>('SELECT state FROM recovery_read_gate WHERE singleton=true')).rows[0].state).toBe('closed');
    } finally { process.env.DATABASE_URL = sourceUrl; await recovered.onModuleDestroy(); }
  });

  it('isolates an old v1 Date fingerprint sample instead of silently accepting it', async () => {
    const oldStable = (value: unknown): string => {
      if (Array.isArray(value)) return `[${value.map(oldStable).join(',')}]`;
      if (value !== null && typeof value === 'object') return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${oldStable((value as Record<string, unknown>)[key])}`).join(',')}}`;
      return JSON.stringify(value);
    };
    process.env.DATABASE_URL = url(oldName);
    const recovered = new Database();
    const oldEventsUrl = `postgresql://gapqa@127.0.0.1:55443/${oldEventName}`;
    const events = new Pool({ connectionString: oldEventsUrl });
    const oldStore = new IndependentEventStore(oldEventsUrl);
    try {
      const state = await recovered.transaction(client => new DataControlService(recovered).recoveryState(client, userId, cardId));
      const key = JSON.parse(process.env.EVENT_HMAC_KEYS || '{}')['local-v1'] as string;
      const oldFingerprint = createHmac('sha256', Buffer.from(key)).update(oldStable(state)).digest('hex');
      expect(oldFingerprint).not.toBe(deletion.pre_state_fingerprint);
      const payload: DeletionPayload = { ...deletion, pre_state_fingerprint: oldFingerprint };
      const signed = new EventKeys().sign(payload);
      await events.query('ALTER TABLE independent_deletion_events DISABLE TRIGGER independent_event_immutable');
      await events.query('UPDATE independent_deletion_events SET payload=$2,payload_hash=$3,event_hmac=$4 WHERE event_id=$1', [deletion.id, JSON.stringify(payload), signed.payloadHash, signed.eventHmac]);
      await events.query('ALTER TABLE independent_deletion_events ENABLE TRIGGER independent_event_immutable');
      const auditor = new RecoveryAuditor(recovered, oldStore, new EventKeys());
      expect(await auditor.quarantineIndependentEvents()).toMatchObject({ events: 1, quarantined_cards: 1, missing_cards: 0 });
      expect(await auditor.replayQuarantined()).toEqual({ replayed: 0, blocked_cards: 1 });
      expect((await recovered.query('SELECT 1 FROM deletion_events WHERE id=$1', [deletion.id])).rowCount).toBe(0);
      expect((await recovered.query('SELECT 1 FROM recovery_quarantines WHERE card_id=$1 AND resolved_at IS NULL', [cardId])).rowCount).toBe(1);
      expect((await recovered.query<{ state: string }>('SELECT state FROM recovery_read_gate WHERE singleton=true')).rows[0].state).toBe('closed');
    } finally { process.env.DATABASE_URL = sourceUrl; await oldStore.close(); await events.end(); await recovered.onModuleDestroy(); }
  });

  it('holds cleanup, preserves the original deadline, and releases visibility only after the case event is copied', async () => {
    process.env.DATABASE_URL = url(restoredName);
    process.env.RECOVERY_MODE = 'true';
    const recovered = new Database();
    const cases = new IndependentCaseEventStore();
    try {
      const caseKeys = new CaseEventKeys();
      const service = new RecoveryCaseService(recovered, caseKeys, store, new EventKeys());
      const opened = await service.open(userId, cardId, new Date(deletion.deleted_at || ''));
      expect(opened).toMatchObject({ status: 'investigating', hold_started: true });
      expect(opened.event_ids).toHaveLength(2);
      const hold = await recovered.query<{ original_expires_at: Date; effective_expires_at: Date; hold_ended_at: Date | null }>('SELECT original_expires_at,effective_expires_at,hold_ended_at FROM recovery_holds WHERE card_id=$1', [cardId]);
      expect(hold.rows[0].original_expires_at.toISOString()).toBe(deletion.restore_expires_at);
      expect(hold.rows[0].effective_expires_at.toISOString()).toBe(deletion.restore_expires_at);
      expect(hold.rows[0].hold_ended_at).toBeNull();
      await expect(service.resolveRecovered(userId, cardId)).rejects.toThrow('RECOVERY_CASE_EVENT_PENDING');
      const replicator = new CaseEventReplicator(recovered, cases, caseKeys);
      expect((await replicator.replicateOne()).delivered).toBe(true);
      expect((await replicator.replicateOne()).delivered).toBe(true);
      process.env.PURGE_TEST_NOW = '2099-12-01T00:00:00Z';
      expect(await new DataControlService(recovered).purgeExpiredOne()).toEqual({ processed: false });
      delete process.env.PURGE_TEST_NOW;
      const resolved = await service.resolveRecovered(userId, cardId);
      expect(resolved.status).toBe('recovered');
      expect(new Date(resolved.effective_expires_at || '').getTime()).toBeGreaterThan(new Date(deletion.restore_expires_at || '').getTime());
      const visible = () => recovered.query<{ visible: boolean }>('SELECT recovery_card_visible($1::uuid,$2::uuid) AS visible', [userId, cardId]);
      expect((await visible()).rows[0].visible).toBe(false);
      expect((await replicator.replicateOne()).delivered).toBe(true);
      expect((await visible()).rows[0].visible).toBe(true);
      expect((await recovered.query<{ state: string }>('SELECT state FROM recovery_read_gate WHERE singleton=true')).rows[0].state).toBe('closed');
    } finally { delete process.env.PURGE_TEST_NOW; delete process.env.RECOVERY_MODE; process.env.DATABASE_URL = sourceUrl; await cases.close(); await recovered.onModuleDestroy(); }
  });

  it('does not create or extend a hold when the original deadline had passed at failure time', async () => {
    process.env.DATABASE_URL = url(expiredName);
    process.env.RECOVERY_MODE = 'true';
    const recovered = new Database();
    const cases = new IndependentCaseEventStore();
    try {
      const auditor = new RecoveryAuditor(recovered, store, new EventKeys());
      expect(await auditor.quarantineIndependentEvents()).toMatchObject({ events: 1, quarantined_cards: 1, missing_cards: 0 });
      expect(await auditor.replayQuarantined()).toEqual({ replayed: 1, blocked_cards: 0 });
      const afterDeadline = new Date(new Date(deletion.restore_expires_at || '').getTime() + 1);
      const opened = await new RecoveryCaseService(recovered, new CaseEventKeys(), store, new EventKeys()).open(userId, cardId, afterDeadline);
      expect(opened.hold_started).toBe(false);
      expect(opened.event_ids).toHaveLength(1);
      expect((await recovered.query('SELECT 1 FROM recovery_holds WHERE card_id=$1', [cardId])).rowCount).toBe(0);
      const caseRow = await recovered.query<{ original_expires_at: Date | null }>('SELECT original_expires_at FROM recovery_cases WHERE id=$1', [opened.case_id]);
      expect(caseRow.rows[0].original_expires_at?.toISOString()).toBe(deletion.restore_expires_at);
      const replicated = await new CaseEventReplicator(recovered, cases, new CaseEventKeys()).replicateOne();
      expect(replicated.delivered).toBe(true);
      expect((await recovered.query<{ state: string }>('SELECT state FROM recovery_read_gate WHERE singleton=true')).rows[0].state).toBe('closed');
    } finally { delete process.env.RECOVERY_MODE; process.env.DATABASE_URL = sourceUrl; await cases.close(); await recovered.onModuleDestroy(); }
  });

  it('rebuilds dispute metadata from a second old backup, keeps missing body blocked, and publishes a confirmed safety notice once', async () => {
    const caseEventUrl = `postgresql://gapqa@127.0.0.1:55443/${caseEventName}`;
    const originalEventUrl = process.env.EVENT_DATABASE_URL || '';
    process.env.DATABASE_URL = url(caseSourceName);
    process.env.EVENT_DATABASE_URL = caseEventUrl;
    process.env.RECOVERY_MODE = 'true';
    const firstDb = new Database(), caseStore = new IndependentCaseEventStore(), deletionStore = new IndependentEventStore();
    let secondDb: Database | undefined;
    try {
      const initial = new RecoveryAuditor(firstDb, deletionStore, new EventKeys());
      expect(await initial.quarantineIndependentEvents()).toMatchObject({ events: 1, quarantined_cards: 1, missing_cards: 0 });
      expect(await initial.replayQuarantined()).toEqual({ replayed: 1, blocked_cards: 0 });
      runPg('pg_dump', ['-h', '127.0.0.1', '-p', '55442', '-U', 'gapqa', '-Fc', '-f', caseBackup, caseSourceName]);
      const caseId = (await firstDb.query<{ case_id: string }>('SELECT case_id FROM recovery_quarantines WHERE card_id=$1 AND resolved_at IS NULL', [cardId])).rows[0].case_id;
      const caseKeys = new CaseEventKeys();
      const service = new RecoveryCaseService(firstDb, caseKeys, deletionStore, new EventKeys());
      expect((await service.open(userId, cardId, new Date(deletion.deleted_at || ''))).case_id).toBe(caseId);
      const replicateCase = async (target: Database) => new CaseEventReplicator(target, caseStore, caseKeys).replicateOne();
      expect((await replicateCase(firstDb)).delivered).toBe(true);
      expect((await replicateCase(firstDb)).delivered).toBe(true);
      await new RecoveryNoticeService(firstDb).markUnrecoverable(caseId, 'qa-reviewer', 'history gap');
      expect((await replicateCase(firstDb)).delivered).toBe(true);
      expect((await replicateCase(firstDb)).delivered).toBe(true);
      const reason = `Original dispute body ${suffix}`;
      const disputeOp = randomUUID();
      expect((await new RecoveryNoticeService(firstDb).dispute(userId, caseId, { reason }, disputeOp)).httpStatus).toBe(200);
      const original = (await firstDb.query<{ id: string; operation_id: string; reason: string; submitted_at: Date }>('SELECT id,operation_id,reason,submitted_at FROM recovery_disputes WHERE case_id=$1', [caseId])).rows[0];
      expect(original.reason).toBe(reason);
      const originalCase = (await firstDb.query<{ next_deadline_at: Date; cleanup_after: Date }>('SELECT next_deadline_at,cleanup_after FROM recovery_cases WHERE id=$1', [caseId])).rows[0];
      const originalNoticeCount = (await firstDb.query<{ count: number }>('SELECT count(*)::int AS count FROM account_notices WHERE case_id=$1', [caseId])).rows[0].count;
      expect(originalNoticeCount).toBe(1);

      runPg('createdb', ['-h', '127.0.0.1', '-p', '55442', '-U', 'gapqa', caseSecondName]);
      runPg('pg_restore', ['-h', '127.0.0.1', '-p', '55442', '-U', 'gapqa', '-d', caseSecondName, caseBackup]);
      process.env.DATABASE_URL = url(caseSecondName);
      secondDb = new Database();
      const secondAudit = new RecoveryAuditor(secondDb, deletionStore, new EventKeys());
      expect(await secondAudit.quarantineIndependentEvents()).toMatchObject({ events: 1, missing_cards: 0 });
      expect(await secondAudit.replayQuarantined()).toEqual({ replayed: 0, blocked_cards: 0 });
      const replayer = new RecoveryCaseReplayer(secondDb, caseStore, caseKeys);
      expect(await replayer.replay()).toMatchObject({ cases: 1, events: 5, replayed: 5, blocked_cases: 0 });
      const rebuilt = (await secondDb.query<{ id: string; operation_id: string; reason: string | null; body_recovered: boolean; submitted_at: Date }>('SELECT id,operation_id,reason,body_recovered,submitted_at FROM recovery_disputes WHERE case_id=$1', [caseId])).rows[0];
      expect(rebuilt.id).toBe(original.id);
      expect(rebuilt.operation_id).toBe(original.operation_id);
      expect(rebuilt.reason).toBeNull();
      expect(rebuilt.body_recovered).toBe(false);
      expect(rebuilt.submitted_at.toISOString()).toBe(original.submitted_at.toISOString());
      expect((await secondDb.query('SELECT id FROM operations WHERE user_id=$1 AND id=$2', [userId, disputeOp])).rowCount).toBe(1);
      const rebuiltCase = (await secondDb.query<{ recovery_blocked: boolean; next_deadline_at: Date; cleanup_after: Date }>('SELECT recovery_blocked,next_deadline_at,cleanup_after FROM recovery_cases WHERE id=$1', [caseId])).rows[0];
      expect(rebuiltCase.recovery_blocked).toBe(true);
      expect(rebuiltCase.next_deadline_at.toISOString()).toBe(originalCase.next_deadline_at.toISOString());
      expect(rebuiltCase.cleanup_after.toISOString()).toBe(originalCase.cleanup_after.toISOString());
      expect((await secondDb.query('SELECT 1 FROM recovery_quarantines WHERE case_id=$1 AND resolved_at IS NULL', [caseId])).rowCount).toBe(1);
      const noticeService = new RecoveryNoticeService(secondDb);
      expect((await noticeService.notices(userId)).filter(item => item.notice_type === 'recovery_body_missing')).toHaveLength(0);
      expect((await replicateCase(secondDb)).delivered).toBe(true);
      expect((await noticeService.notices(userId)).filter(item => item.notice_type === 'recovery_body_missing')).toHaveLength(1);
      expect(await replayer.replay()).toMatchObject({ replayed: 0, blocked_cases: 0 });
      expect((await secondDb.query<{ count: number }>('SELECT count(*)::int AS count FROM recovery_quarantines WHERE case_id=$1', [caseId])).rows[0].count).toBe(1);
      expect((await secondDb.query<{ count: number }>("SELECT count(*)::int AS count FROM account_notices WHERE case_id=$1 AND notice_type='recovery_body_missing'", [caseId])).rows[0].count).toBe(1);
      expect((await secondDb.query<{ state: string }>('SELECT state FROM recovery_read_gate WHERE singleton=true')).rows[0].state).toBe('closed');
    } finally {
      delete process.env.RECOVERY_MODE;
      process.env.DATABASE_URL = sourceUrl;
      process.env.EVENT_DATABASE_URL = originalEventUrl;
      await secondDb?.onModuleDestroy(); await firstDb.onModuleDestroy(); await caseStore.close(); await deletionStore.close();
    }
  });
});
