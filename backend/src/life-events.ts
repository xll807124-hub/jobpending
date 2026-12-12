import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { Pool, PoolClient } from 'pg';
import { Database } from './database';

export type LifeResourceType = 'life_plan' | 'habit' | 'interview_review' | 'career_story' | 'skill_goal';
export type LifeDeletionPayload = {
  id: string;
  schema_version: 1;
  user_id: string;
  resource_type: LifeResourceType;
  resource_id: string;
  event_type: 'deleted' | 'purged';
  occurred_at: string;
  operation_id: string;
  resource_version: number;
  deleted_at: string;
  restore_expires_at: null;
  request_hash: string;
  pre_state_fingerprint: string;
  post_state_fingerprint: string;
  integrity_key_version: string;
  operation_result: { status: 'processing' | 'completed'; resource_id: string; restore_expires_at: null };
};

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const hex = /^[0-9a-f]{64}$/;
const keys = [
  'id', 'schema_version', 'user_id', 'resource_type', 'resource_id', 'event_type', 'occurred_at', 'operation_id',
  'resource_version', 'deleted_at', 'restore_expires_at', 'request_hash', 'pre_state_fingerprint', 'post_state_fingerprint',
  'integrity_key_version', 'operation_result',
];

function stable(value: unknown): string {
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stable((value as Record<string, unknown>)[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}
function exactKeys(value: unknown, allowed: string[]): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === allowed.length && Object.keys(value).every(key => allowed.includes(key));
}
function validTime(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) && !Number.isNaN(Date.parse(value));
}
function validate(payload: LifeDeletionPayload): void {
  if (!exactKeys(payload, keys)) throw new Error('EVENT_PAYLOAD_INVALID');
  if (!exactKeys(payload.operation_result, ['status', 'resource_id', 'restore_expires_at'])) throw new Error('EVENT_PAYLOAD_INVALID');
  if (payload.schema_version !== 1 || !uuid.test(payload.id) || !uuid.test(payload.user_id) || !uuid.test(payload.resource_id) || !uuid.test(payload.operation_id)) throw new Error('EVENT_PAYLOAD_INVALID');
  if (!['life_plan', 'habit', 'interview_review', 'career_story', 'skill_goal'].includes(payload.resource_type)) throw new Error('EVENT_PAYLOAD_INVALID');
  if (!['deleted', 'purged'].includes(payload.event_type) || !validTime(payload.occurred_at) || !Number.isSafeInteger(payload.resource_version) || payload.resource_version < 1) throw new Error('EVENT_PAYLOAD_INVALID');
  if (!validTime(payload.deleted_at) || payload.restore_expires_at !== null) throw new Error('EVENT_PAYLOAD_INVALID');
  if (!hex.test(payload.request_hash) || !hex.test(payload.pre_state_fingerprint) || !hex.test(payload.post_state_fingerprint)) throw new Error('EVENT_PAYLOAD_INVALID');
  if (!['processing', 'completed'].includes(payload.operation_result.status) || payload.operation_result.resource_id !== payload.resource_id || payload.operation_result.restore_expires_at !== null) throw new Error('EVENT_PAYLOAD_INVALID');
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(payload.integrity_key_version)) throw new Error('EVENT_PAYLOAD_INVALID');
}

export class LifeEventKeys {
  private readonly versions: Record<string, string>;
  readonly activeVersion: string;
  constructor() {
    const raw = process.env.EVENT_HMAC_KEYS || '';
    try { this.versions = JSON.parse(raw) as Record<string, string>; } catch { throw new Error('EVENT_HMAC_KEYS invalid'); }
    this.activeVersion = process.env.EVENT_HMAC_ACTIVE_VERSION || '';
    if (!this.activeVersion || !this.versions[this.activeVersion] || Object.values(this.versions).some(value => typeof value !== 'string' || Buffer.byteLength(value) < 32)) {
      throw new Error('EVENT_HMAC_KEYS invalid');
    }
  }
  private key(version: string): Buffer {
    const value = this.versions[version];
    if (!value) throw new Error('EVENT_KEY_UNAVAILABLE');
    return Buffer.from(value);
  }
  fingerprint(state: unknown, version = this.activeVersion): string {
    return createHmac('sha256', this.key(version)).update(stable(state)).digest('hex');
  }
  sign(payload: LifeDeletionPayload): { payloadHash: string; eventHmac: string } {
    validate(payload);
    if (payload.integrity_key_version !== this.activeVersion) throw new Error('EVENT_KEY_VERSION_NOT_ACTIVE');
    const canonical = stable(payload);
    return { payloadHash: createHash('sha256').update(canonical).digest('hex'), eventHmac: createHmac('sha256', this.key(payload.integrity_key_version)).update(canonical).digest('hex') };
  }
  verify(payload: LifeDeletionPayload, payloadHash: string, eventHmac: string): boolean {
    try {
      validate(payload);
      const canonical = stable(payload);
      const expectedHash = createHash('sha256').update(canonical).digest();
      const expectedHmac = createHmac('sha256', this.key(payload.integrity_key_version)).update(canonical).digest();
      const actualHash = Buffer.from(payloadHash, 'hex');
      const actualHmac = Buffer.from(eventHmac, 'hex');
      return actualHash.length === expectedHash.length && actualHmac.length === expectedHmac.length
        && timingSafeEqual(actualHash, expectedHash) && timingSafeEqual(actualHmac, expectedHmac);
    } catch { return false; }
  }
}

export class LifeDeletionEventWriter {
  constructor(private readonly keys: LifeEventKeys) {}
  async record(client: PoolClient, payload: LifeDeletionPayload): Promise<void> {
    const { payloadHash, eventHmac } = this.keys.sign(payload);
    await client.query(
      `INSERT INTO life_deletion_events(id,schema_version,user_id,resource_type,resource_id,event_type,occurred_at,operation_id,resource_version,deleted_at,restore_expires_at,request_hash,pre_state_fingerprint,post_state_fingerprint,integrity_key_version,operation_result,payload,payload_hash,event_hmac)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
      [
        payload.id, payload.schema_version, payload.user_id, payload.resource_type, payload.resource_id, payload.event_type, payload.occurred_at,
        payload.operation_id, payload.resource_version, payload.deleted_at, payload.restore_expires_at, payload.request_hash,
        payload.pre_state_fingerprint, payload.post_state_fingerprint, payload.integrity_key_version, JSON.stringify(payload.operation_result),
        JSON.stringify(payload), payloadHash, eventHmac,
      ],
    );
    await client.query(
      'INSERT INTO life_outbox(event_id,schema_version,payload,payload_hash,event_hmac) VALUES($1,$2,$3,$4,$5)',
      [payload.id, payload.schema_version, JSON.stringify(payload), payloadHash, eventHmac],
    );
  }
}

type OutboxRow = { id: string; event_id: string; payload: LifeDeletionPayload; payload_hash: string; event_hmac: string; attempts: number };

export class IndependentLifeEventStore {
  private readonly pool: Pool;
  constructor(url = process.env.EVENT_DATABASE_URL) {
    if (!url || !process.env.DATABASE_URL || url === process.env.DATABASE_URL) throw new Error('EVENT_DATABASE_URL must be separate from DATABASE_URL');
    this.pool = new Pool({ connectionString: url, max: 2, connectionTimeoutMillis: 5000 });
  }
  async close(): Promise<void> { await this.pool.end(); }
  async available(): Promise<boolean> {
    try { await this.pool.query('SELECT 1 FROM independent_life_deletion_events LIMIT 1'); return true; } catch { return false; }
  }
  async count(eventId: string): Promise<number> {
    const found = await this.pool.query('SELECT 1 FROM independent_life_deletion_events WHERE event_id=$1', [eventId]);
    return found.rowCount || 0;
  }
  async copy(payload: LifeDeletionPayload, payloadHash: string, eventHmac: string, keys: LifeEventKeys): Promise<void> {
    if (!keys.verify(payload, payloadHash, eventHmac)) throw new Error('EVENT_INTEGRITY_MISMATCH');
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO independent_life_deletion_events(event_id,schema_version,user_id,resource_type,resource_id,resource_version,payload,payload_hash,event_hmac)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(event_id) DO NOTHING`,
        [payload.id, payload.schema_version, payload.user_id, payload.resource_type, payload.resource_id, payload.resource_version, JSON.stringify(payload), payloadHash, eventHmac],
      );
      const found = await client.query<{ payload: LifeDeletionPayload; payload_hash: string; event_hmac: string }>(
        'SELECT payload,payload_hash,event_hmac FROM independent_life_deletion_events WHERE event_id=$1',
        [payload.id],
      );
      const existing = found.rows[0];
      if (!existing || !keys.verify(existing.payload, existing.payload_hash, existing.event_hmac) || stable(existing.payload) !== stable(payload)) {
        throw new Error('EVENT_INTEGRITY_MISMATCH');
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}

export class LifeEventReplicator {
  constructor(private readonly db: Database, private readonly store: IndependentLifeEventStore, private readonly keys: LifeEventKeys) {}
  async replicateOne(): Promise<{ processed: boolean; delivered: boolean; error_code?: string }> {
    return this.db.transaction(async client => {
      const found = await client.query<OutboxRow>(
        `SELECT id,event_id,payload,payload_hash,event_hmac,attempts FROM life_outbox
         WHERE delivered_at IS NULL AND next_attempt_at<=now() ORDER BY next_attempt_at,id LIMIT 1 FOR UPDATE SKIP LOCKED`,
      );
      if (!found.rowCount) return { processed: false, delivered: false };
      const row = found.rows[0];
      try {
        await this.store.copy(row.payload, row.payload_hash, row.event_hmac, this.keys);
        await client.query('UPDATE life_outbox SET delivered_at=now(),last_error_code=NULL WHERE id=$1', [row.id]);
        await client.query(
          `UPDATE operations SET status='completed',
            result=jsonb_set(COALESCE(result,'{}'::jsonb),'{status}','"completed"'),
            updated_at=now()
           WHERE user_id=$1 AND id=$2`,
          [row.payload.user_id, row.payload.operation_id],
        );
        return { processed: true, delivered: true };
      } catch (error) {
        const code = error instanceof Error && error.message.startsWith('EVENT_') ? error.message : 'EVENT_STORE_UNAVAILABLE';
        await client.query(
          `UPDATE life_outbox SET attempts=attempts+1,next_attempt_at=now()+make_interval(secs=>LEAST(300,POWER(2,attempts+1)::int)),last_error_code=$2 WHERE id=$1`,
          [row.id, code],
        );
        return { processed: true, delivered: false, error_code: code };
      }
    });
  }
}
