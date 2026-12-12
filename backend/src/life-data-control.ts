import { createHash, randomUUID } from 'node:crypto';
import { ConflictException, Injectable, NotFoundException, ServiceUnavailableException, UnprocessableEntityException } from '@nestjs/common';
import { PoolClient } from 'pg';
import { Database } from './database';
import { IndependentLifeEventStore, LifeDeletionEventWriter, LifeEventKeys, LifeResourceType } from './life-events';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const EMPTY_HASH = createHash('sha256').update('').digest('hex');

function fail(code: string, message: string) { return { code, message }; }
function invalid(message: string): never { throw new UnprocessableEntityException(fail('VALIDATION_FAILED', message)); }
function enabled(): void {
  if (process.env.NODE_ENV === 'production' && process.env.DELETE_PRODUCTION_ENABLED !== 'true') {
    throw new ServiceUnavailableException(fail('DATA_CONTROL_DISABLED', 'Deletion is disabled'));
  }
}

@Injectable()
export class LifeDataControlService {
  constructor(private readonly db: Database) {}

  private async eventStore(): Promise<IndependentLifeEventStore> {
    try {
      const store = new IndependentLifeEventStore();
      if (await store.available()) return store;
      await store.close();
    } catch { /* safe */ }
    throw new ServiceUnavailableException(fail('EVENT_STORE_UNAVAILABLE', 'Life deletion event store unavailable'));
  }

  async softDelete(params: {
    userId: string;
    resourceType: LifeResourceType;
    resourceId: string;
    method: 'DELETE';
    path: string;
    operationId: string | undefined;
    ifMatch: string | undefined;
    requestHash?: string;
    loadForUpdate: (client: PoolClient) => Promise<{ version: number; fingerprint: unknown } | null>;
    markDeleted: (client: PoolClient) => Promise<{ version: number; deletedAt: Date }>;
    afterDelete?: (client: PoolClient) => Promise<void>;
  }): Promise<{ httpStatus: 200 | 202; body: Record<string, unknown> }> {
    enabled();
    if (!uuid.test(params.resourceId)) throw new NotFoundException(fail('RESOURCE_NOT_FOUND', 'Resource not found'));
    if (!params.operationId || !uuid.test(params.operationId)) invalid('Operation-Id must be UUID');
    const match = /^"([1-9][0-9]*)"$/.exec(params.ifMatch || '');
    if (!match || !Number.isSafeInteger(Number(match[1]))) invalid('If-Match must be a quoted version');
    const seen = Number(match[1]);
    const opId = params.operationId;
    const requestHash = params.requestHash || EMPTY_HASH;
    const existing = await this.db.query<{ method: string; path: string; request_hash: string; condition_version: number | null; status: string; result: Record<string, unknown> | null }>(
      'SELECT method,path,request_hash,condition_version,status,result FROM operations WHERE user_id=$1 AND id=$2',
      [params.userId, opId],
    );
    if (existing.rowCount) {
      const old = existing.rows[0];
      if (old.method !== params.method || old.path !== params.path || old.request_hash !== requestHash || old.condition_version !== seen) {
        throw new ConflictException(fail('OPERATION_ID_CONFLICT', 'Operation-Id already used'));
      }
      return { httpStatus: old.status === 'completed' ? 200 : 202, body: old.result || { id: opId, status: old.status } };
    }
    const store = await this.eventStore();
    try {
      return await this.db.transaction(async client => {
        await client.query(
          `INSERT INTO operations(user_id,id,method,path,request_hash,condition_version,status)
           VALUES($1,$2,$3,$4,$5,$6,'processing') ON CONFLICT(user_id,id) DO NOTHING`,
          [params.userId, opId, params.method, params.path, requestHash, seen],
        );
        const locked = await client.query<{ method: string; path: string; request_hash: string; condition_version: number | null; status: string; result: Record<string, unknown> | null }>(
          'SELECT method,path,request_hash,condition_version,status,result FROM operations WHERE user_id=$1 AND id=$2 FOR UPDATE',
          [params.userId, opId],
        );
        const op = locked.rows[0];
        if (op.method !== params.method || op.path !== params.path || op.request_hash !== requestHash || op.condition_version !== seen) {
          throw new ConflictException(fail('OPERATION_ID_CONFLICT', 'Operation-Id already used'));
        }
        if (op.result) return { httpStatus: op.status === 'completed' ? 200 : 202, body: op.result };

        const pending = await client.query(
          `SELECT 1 FROM life_deletion_events e JOIN life_outbox o ON o.event_id=e.id
           WHERE e.user_id=$1 AND e.resource_type=$2 AND e.resource_id=$3 AND o.delivered_at IS NULL LIMIT 1`,
          [params.userId, params.resourceType, params.resourceId],
        );
        if (pending.rowCount) throw new ConflictException(fail('EVENT_CONFIRMATION_PENDING', 'Previous safety event is not confirmed'));

        const current = await params.loadForUpdate(client);
        if (!current) throw new NotFoundException(fail('RESOURCE_NOT_FOUND', 'Resource not found'));
        if (current.version !== seen) throw new ConflictException({ ...fail('VERSION_CONFLICT', 'Resource version changed'), current_version: current.version });

        const keys = new LifeEventKeys();
        const writer = new LifeDeletionEventWriter(keys);
        const pre = keys.fingerprint(current.fingerprint);
        const marked = await params.markDeleted(client);
        if (params.afterDelete) await params.afterDelete(client);
        const eventId = randomUUID();
        const occurredAt = new Date().toISOString();
        const deletedAt = marked.deletedAt.toISOString();
        const payload = {
          id: eventId,
          schema_version: 1 as const,
          user_id: params.userId,
          resource_type: params.resourceType,
          resource_id: params.resourceId,
          event_type: 'deleted' as const,
          occurred_at: occurredAt,
          operation_id: opId,
          resource_version: marked.version,
          deleted_at: deletedAt,
          restore_expires_at: null,
          request_hash: requestHash,
          pre_state_fingerprint: pre,
          post_state_fingerprint: keys.fingerprint({ deleted: true, resource_id: params.resourceId, version: marked.version }),
          integrity_key_version: keys.activeVersion,
          operation_result: { status: 'processing' as const, resource_id: params.resourceId, restore_expires_at: null },
        };
        await writer.record(client, payload);
        const body = {
          id: opId,
          status: 'processing',
          business_effective_at: occurredAt,
          resource_type: params.resourceType,
          resource_id: params.resourceId,
          restore_expires_at: null,
          message: '安全记录确认中（无自助恢复）',
          result: { deleted: true, event_id: eventId },
        };
        await client.query(
          'UPDATE operations SET result=$3,updated_at=now(),retain_until=greatest(retain_until,now()+interval \'45 days\') WHERE user_id=$1 AND id=$2',
          [params.userId, opId, JSON.stringify(body)],
        );
        return { httpStatus: 202, body };
      });
    } finally {
      await store.close();
    }
  }
}
