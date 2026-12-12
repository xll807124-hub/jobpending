import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { Pool, PoolClient } from 'pg';
import { Database } from './database';

type MoodClear = { id: string; user_id: string; day: string; version: number; operation_id: string; occurred_at: string; key_version: string };
type Signed = { payload: MoodClear; payload_hash: string; event_hmac: string };
const stable = (value: MoodClear): string => JSON.stringify(Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key as keyof MoodClear]])));

export class MoodEventKeys {
  readonly activeVersion: string;
  private readonly keys: Record<string, string>;
  constructor() {
    try { this.keys = JSON.parse(process.env.EVENT_HMAC_KEYS || '{}') as Record<string, string>; }
    catch { throw new Error('EVENT_HMAC_KEYS invalid'); }
    this.activeVersion = process.env.EVENT_HMAC_ACTIVE_VERSION || '';
    if (!this.activeVersion || !this.keys[this.activeVersion] || Buffer.byteLength(this.keys[this.activeVersion]) < 32) throw new Error('EVENT_HMAC_KEYS invalid');
  }
  sign(payload: MoodClear): Signed {
    if (!this.keys[payload.key_version] || !/^[0-9a-f-]{36}$/i.test(payload.id) || !/^\d{4}-\d{2}-\d{2}$/.test(payload.day) || payload.version < 2) throw new Error('EVENT_PAYLOAD_INVALID');
    const data = stable(payload);
    return { payload, payload_hash: createHash('sha256').update(data).digest('hex'), event_hmac: createHmac('sha256', this.keys[payload.key_version]).update(data).digest('hex') };
  }
  verify(row: Signed): boolean {
    try {
      const expected = this.sign(row.payload);
      return [row.payload_hash, row.event_hmac].every((actual, index) => {
        const supplied = Buffer.from(actual, 'hex');
        const reference = Buffer.from(index ? expected.event_hmac : expected.payload_hash, 'hex');
        return supplied.length === reference.length && timingSafeEqual(supplied, reference);
      });
    } catch { return false; }
  }
}

export async function recordMoodClear(client: PoolClient, keys: MoodEventKeys, userId: string, day: string, version: number, operationId: string): Promise<void> {
  const payload: MoodClear = { id: randomUUID(), user_id: userId, day, version, operation_id: operationId, occurred_at: new Date().toISOString(), key_version: keys.activeVersion };
  const signed = keys.sign(payload);
  await client.query(
    `INSERT INTO mood_clear_events(id,user_id,day,version,operation_id,occurred_at,key_version,payload,payload_hash,event_hmac)
     VALUES($1,$2,$3::date,$4,$5,$6,$7,$8,$9,$10)`,
    [payload.id, userId, day, version, operationId, payload.occurred_at, payload.key_version, JSON.stringify(payload), signed.payload_hash, signed.event_hmac],
  );
  await client.query('INSERT INTO mood_clear_outbox(event_id) VALUES($1)', [payload.id]);
}

export class IndependentMoodEventStore {
  private readonly pool: Pool;
  constructor(url = process.env.EVENT_DATABASE_URL) {
    if (!url || !process.env.DATABASE_URL || url === process.env.DATABASE_URL) throw new Error('EVENT_DATABASE_URL must be separate from DATABASE_URL');
    this.pool = new Pool({ connectionString: url, max: 2, connectionTimeoutMillis: 5000 });
  }
  async close(): Promise<void> { await this.pool.end(); }
  async list(): Promise<Signed[]> {
    const found = await this.pool.query<Signed>('SELECT payload,payload_hash,event_hmac FROM independent_mood_clear_events ORDER BY user_id,day,version,event_id');
    return found.rows;
  }
  async copy(row: Signed, keys: MoodEventKeys): Promise<void> {
    if (!keys.verify(row)) throw new Error('EVENT_INTEGRITY_MISMATCH');
    const payload = row.payload;
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO independent_mood_clear_events(event_id,user_id,day,version,payload,payload_hash,event_hmac)
         VALUES($1,$2,$3::date,$4,$5,$6,$7) ON CONFLICT(event_id) DO NOTHING`,
        [payload.id, payload.user_id, payload.day, payload.version, JSON.stringify(payload), row.payload_hash, row.event_hmac],
      );
      const found = await client.query<Signed>('SELECT payload,payload_hash,event_hmac FROM independent_mood_clear_events WHERE event_id=$1', [payload.id]);
      if (!found.rowCount || !keys.verify(found.rows[0]) || stable(found.rows[0].payload) !== stable(payload)) throw new Error('EVENT_INTEGRITY_MISMATCH');
      await client.query('COMMIT');
    } catch (error) { await client.query('ROLLBACK'); throw error; }
    finally { client.release(); }
  }
}

export class MoodEventReplicator {
  constructor(private readonly db: Database, private readonly store: IndependentMoodEventStore, private readonly keys: MoodEventKeys) {}
  async replicateOne(): Promise<{ processed: boolean; delivered: boolean }> {
    return this.db.transaction(async client => {
      const found = await client.query<Signed & { id: string }>(
        `SELECT e.id,e.payload,e.payload_hash,e.event_hmac FROM mood_clear_outbox o JOIN mood_clear_events e ON e.id=o.event_id
         WHERE o.delivered_at IS NULL AND o.next_attempt_at<=now() ORDER BY o.next_attempt_at,o.event_id LIMIT 1 FOR UPDATE OF o SKIP LOCKED`,
      );
      if (!found.rowCount) return { processed: false, delivered: false };
      const row = found.rows[0];
      try {
        await this.store.copy(row, this.keys);
        await client.query('UPDATE mood_clear_outbox SET delivered_at=now(),last_error_code=NULL WHERE event_id=$1', [row.id]);
        return { processed: true, delivered: true };
      } catch (error) {
        const code = error instanceof Error && error.message.startsWith('EVENT_') ? error.message : 'EVENT_STORE_UNAVAILABLE';
        await client.query(`UPDATE mood_clear_outbox SET attempts=attempts+1,next_attempt_at=now()+make_interval(secs=>LEAST(300,POWER(2,attempts+1)::int)),last_error_code=$2 WHERE event_id=$1`, [row.id, code]);
        return { processed: true, delivered: false };
      }
    });
  }
}

export async function replayMoodClears(db: Database, store: IndependentMoodEventStore, keys: MoodEventKeys): Promise<number> {
  const events = await store.list();
  let replayed = 0;
  for (const row of events) {
    if (!keys.verify(row)) throw new Error('RECOVERY_MOOD_EVENT_INTEGRITY_MISMATCH');
    await db.transaction(async client => {
      const gate = await client.query<{ state: string }>("SELECT state FROM recovery_read_gate WHERE singleton=true FOR UPDATE");
      if (gate.rows[0]?.state !== 'closed') throw new Error('RECOVERY_GATE_MUST_BE_CLOSED');
      const event = row.payload;
      const existing = await client.query<Signed>('SELECT payload,payload_hash,event_hmac FROM mood_clear_events WHERE id=$1', [event.id]);
      if (existing.rowCount && (!keys.verify(existing.rows[0]) || stable(existing.rows[0].payload) !== stable(event))) throw new Error('RECOVERY_PRIMARY_MOOD_EVENT_MISMATCH');
      if (!existing.rowCount) {
        await client.query(
          `INSERT INTO mood_clear_events(id,user_id,day,version,operation_id,occurred_at,key_version,payload,payload_hash,event_hmac)
           VALUES($1,$2,$3::date,$4,$5,$6,$7,$8,$9,$10)`,
          [event.id, event.user_id, event.day, event.version, event.operation_id, event.occurred_at, event.key_version, JSON.stringify(event), row.payload_hash, row.event_hmac],
        );
        await client.query('INSERT INTO mood_clear_outbox(event_id,delivered_at) VALUES($1,now())', [event.id]);
      }
      const current = await client.query<{ version: number; value: string | null }>('SELECT version,value FROM moods WHERE user_id=$1 AND day=$2::date FOR UPDATE', [event.user_id, event.day]);
      if (current.rowCount && current.rows[0].version <= event.version) {
        await client.query('UPDATE moods SET value=NULL,note=\'\',credit=\'\',version=$3,updated_at=$4 WHERE user_id=$1 AND day=$2::date', [event.user_id, event.day, event.version, event.occurred_at]);
        replayed++;
      }
    });
  }
  return replayed;
}
