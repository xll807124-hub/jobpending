import { createHash } from 'node:crypto';
import { Body, ConflictException, Controller, Get, Headers, Injectable, NotFoundException, Param, Post, UnprocessableEntityException } from '@nestjs/common';
import { AuthService } from './auth';
import { Database } from './database';
import { ActionService } from './actions';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const required = ['occurred_on','kind','stage','note','update_current_status'];
const optional = new Map<string, number>([['contact',2000],['communication',2000],['feedback',2000],['result',2000]]);
const kinds = new Set(['applied','contact','interview','feedback','closed','other']);
const stages = new Set(['pending_application','applied','contacting','interviewing','offer','closed']);
type Progress = Record<string, unknown> & { id: string; card_id: string; user_id: string };
type Mutation = { progress: Record<string, unknown>; card_version: number; operation: { id: string; status: 'completed'; business_effective_at: string; resource_type: 'progress'; resource_id: string; message: string } };
type OperationRow = { method: string; path: string; request_hash: string; condition_version: number | null; status: string; result: Mutation | null };
const progressColumns = `id,user_id,card_id,occurred_on::text AS occurred_on,kind,stage,note,contact,communication,interview_round,feedback,result,created_at`;

function error(code: string, message: string): { code: string; message: string } { return { code, message }; }
function invalid(message = 'Invalid progress fields'): never { throw new UnprocessableEntityException(error('VALIDATION_FAILED', message)); }
function todayShanghai(): string { return new Intl.DateTimeFormat('en-CA',{ timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit' }).format(new Date()); }
function validDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0,10) === value;
}
function validate(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) invalid();
  const input = body as Record<string, unknown>;
  if (Object.keys(input).some(k => !required.includes(k) && !optional.has(k) && k !== 'interview_round')) invalid('Unknown progress field');
  if (required.some(k => !Object.hasOwn(input,k))) invalid('Required progress field missing');
  if (!validDate(input.occurred_on) || input.occurred_on > todayShanghai()) invalid('Progress date cannot be in the future');
  if (!kinds.has(String(input.kind)) || !stages.has(String(input.stage))) invalid();
  if (typeof input.note !== 'string' || [...input.note].length > 5000) invalid();
  if (typeof input.update_current_status !== 'boolean') invalid('update_current_status must be boolean');
  for (const [key,max] of optional) {
    if (key in input && input[key] !== null && (typeof input[key] !== 'string' || [...input[key]].length > max)) invalid();
  }
  if ('interview_round' in input && input.interview_round !== null && (!Number.isInteger(input.interview_round) || Number(input.interview_round) < 1 || Number(input.interview_round) > 99)) invalid();
  return input;
}
function publicProgress(progress: Progress): Record<string, unknown> {
  const { user_id: _userId, ...visible } = progress;
  void _userId;
  return visible;
}

@Injectable()
export class ProgressService {
  constructor(private readonly db: Database, private readonly actions: ActionService) {}

  private async cardExists(userId: string, cardId: string): Promise<void> {
    if (!uuid.test(cardId)) throw new NotFoundException(error('RESOURCE_NOT_FOUND','Resource not found'));
    const found = await this.db.query('SELECT 1 FROM cards WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL AND recovery_card_visible(cards.user_id,cards.id)',[cardId,userId]);
    if (!found.rowCount) throw new NotFoundException(error('RESOURCE_NOT_FOUND','Resource not found'));
  }

  async timeline(userId: string, cardId: string): Promise<Record<string, unknown>[]> {
    await this.cardExists(userId,cardId);
    const rows = await this.db.query<Progress>(`SELECT ${progressColumns} FROM progress WHERE user_id=$1 AND card_id=$2 ORDER BY occurred_on DESC,created_at DESC,id DESC`,[userId,cardId]);
    return rows.rows.map(publicProgress);
  }

  async statusEvents(userId: string, cardId: string): Promise<Record<string, unknown>[]> {
    await this.cardExists(userId,cardId);
    const rows = await this.db.query('SELECT id,card_id,from_status,to_status,source,occurred_at,created_at FROM card_status_events WHERE user_id=$1 AND card_id=$2 ORDER BY occurred_at DESC,created_at DESC,id DESC',[userId,cardId]);
    return rows.rows;
  }

  async append(userId: string, cardId: string, body: unknown, operationId: string | undefined, ifMatch: string | undefined): Promise<Mutation> {
    if (!uuid.test(cardId)) throw new NotFoundException(error('RESOURCE_NOT_FOUND','Resource not found'));
    if (!operationId || !uuid.test(operationId)) invalid('Operation-Id must be UUID');
    const match = /^"([1-9][0-9]*)"$/.exec(ifMatch || '');
    if (!match || !Number.isSafeInteger(Number(match[1]))) invalid('If-Match must be a quoted version');
    const version = Number(match[1]);
    const input=body as Record<string,unknown>;
    const command=input&&typeof input==='object'&&!Array.isArray(input)&&Object.hasOwn(input,'action_command')?this.actions.validateCommand(input.action_command):undefined;
    const data = validate(command?Object.fromEntries(Object.entries(input).filter(([k])=>k!=='action_command')):body);
    const request:Record<string,unknown>={...data,...(command?{action_command:command}:{})};
    const hash = createHash('sha256').update(JSON.stringify(Object.fromEntries(Object.keys(request).sort().map(k=>[k,request[k]])))).digest('hex');
    const path = `/cards/${cardId}/progress`;
    return this.db.transaction(async client => {
      await client.query(`INSERT INTO operations(user_id,id,method,path,request_hash,condition_version,status)
        VALUES($1,$2,'POST',$3,$4,$5,'processing') ON CONFLICT(user_id,id) DO NOTHING`,[userId,operationId,path,hash,version]);
      const found = await client.query<OperationRow>('SELECT method,path,request_hash,condition_version,status,result FROM operations WHERE user_id=$1 AND id=$2 FOR UPDATE',[userId,operationId]);
      const op = found.rows[0];
      if (op.method !== 'POST' || op.path !== path || op.request_hash !== hash || op.condition_version !== version) throw new ConflictException(error('OPERATION_ID_CONFLICT','Operation-Id already used'));
      if (op.status === 'completed' && op.result) return op.result;

      const card = await client.query<{ status: string; version: number; applied_on: string | null }>('SELECT status,version,applied_on::text AS applied_on FROM cards WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL AND recovery_card_visible(cards.user_id,cards.id) FOR UPDATE',[cardId,userId]);
      if (!card.rowCount) throw new NotFoundException(error('RESOURCE_NOT_FOUND','Resource not found'));
      const before = card.rows[0];
      if (before.version !== version) throw new ConflictException({ ...error('VERSION_CONFLICT','Card version changed'), current_card_version:before.version });
      const keys = Object.keys(data).filter(k=>k !== 'update_current_status');
      const inserted = await client.query<Progress>(`INSERT INTO progress(user_id,card_id,${keys.join(',')}) VALUES($1,$2,${keys.map((_,i)=>`$${i+3}`).join(',')}) RETURNING ${progressColumns}`,[userId,cardId,...keys.map(k=>data[k])]);
      const updateStatus = data.update_current_status === true && data.stage !== before.status;
      const fillApplied = data.kind === 'applied' && before.applied_on === null;
      const updated = await client.query<{ version: number }>(`UPDATE cards SET version=version+1,updated_at=now(),status=CASE WHEN $3 THEN $4 ELSE status END,applied_on=CASE WHEN $5 THEN $6::date ELSE applied_on END WHERE id=$1 AND user_id=$2 RETURNING version`,[cardId,userId,updateStatus,data.stage,fillApplied,data.occurred_on]);
      if (updateStatus) await client.query(`INSERT INTO card_status_events(user_id,card_id,from_status,to_status,source) VALUES($1,$2,$3,$4,'progress')`,[userId,cardId,before.status,data.stage]);
      const finalStatus=updateStatus?String(data.stage):before.status;
      if(this.actions.isTerminal(finalStatus)){
        if(command?.content)throw new ConflictException(error('ACTION_NOT_ALLOWED_IN_TERMINAL','Change card status before setting an action'));
        await this.actions.terminalClose(client,userId,cardId);
      }else if(command)await this.actions.apply(client,userId,cardId,finalStatus,command);
      const result: Mutation = { progress:publicProgress(inserted.rows[0]),card_version:updated.rows[0].version,operation:{id:operationId,status:'completed',business_effective_at:new Date().toISOString(),resource_type:'progress',resource_id:inserted.rows[0].id,message:'已保存'} };
      await client.query(`UPDATE operations SET status='completed',result=$3,updated_at=now() WHERE user_id=$1 AND id=$2`,[userId,operationId,JSON.stringify(result)]);
      return result;
    });
  }
}

@Controller('cards/:card_id')
export class ProgressController {
  constructor(private readonly progress: ProgressService, private readonly auth: AuthService) {}
  @Get('progress')
  async timeline(@Headers('authorization') authorization: string | undefined, @Param('card_id') cardId: string): Promise<Record<string, unknown>[]> {
    const user = await this.auth.requireUser(authorization);
    return this.progress.timeline(user.id,cardId);
  }
  @Post('progress')
  async append(@Headers('authorization') authorization: string | undefined,@Param('card_id') cardId: string,@Headers('operation-id') operationId: string | undefined,@Headers('if-match') ifMatch: string | undefined,@Body() body: unknown): Promise<Mutation> {
    const user = await this.auth.requireUser(authorization);
    return this.progress.append(user.id,cardId,body,operationId,ifMatch);
  }
  @Get('status-events')
  async statusEvents(@Headers('authorization') authorization: string | undefined,@Param('card_id') cardId: string): Promise<Record<string, unknown>[]> {
    const user = await this.auth.requireUser(authorization);
    return this.progress.statusEvents(user.id,cardId);
  }
}
