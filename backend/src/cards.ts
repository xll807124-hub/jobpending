import { createHash } from 'node:crypto';
import { Body, ConflictException, Controller, Get, Headers, Injectable, NotFoundException, Param, Patch, Post, UnprocessableEntityException } from '@nestjs/common';
import { PoolClient } from 'pg';
import { AuthService } from './auth';
import { Database } from './database';
import { ActionService } from './actions';

const fields = ['title','source','company','role','url','discovered_on','applied_on','location','salary','resume_version','material','note','status'] as const;
const optionalText = new Map<string, number>([['company',120],['role',120],['location',120],['salary',120],['resume_version',120],['material',5000],['note',5000]]);
const statuses = new Set(['pending_application','applied','contacting','interviewing','offer','closed']);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type Card = Record<string, unknown> & { id: string; user_id: string; status: string; version: number; applied_on: string | null };
type Operation = { id: string; status: 'completed'; business_effective_at: string; resource_type: 'card'; resource_id: string; message: string };
type Mutation = { card: Record<string, unknown>; operation: Operation };
type OperationRow = { method: string; path: string; request_hash: string; condition_version: number | null; status: string; result: Mutation | null };

function fail(code: string, message: string): { code: string; message: string } { return { code, message }; }
function invalid(message = 'Invalid card fields'): never { throw new UnprocessableEntityException(fail('VALIDATION_FAILED', message)); }
function todayShanghai(): string { return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()); }
function validDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0,10) === value;
}
function canonical(value: Record<string, unknown>): string { return JSON.stringify(Object.fromEntries(Object.keys(value).sort().map(k => [k, value[k]]))); }
function clean(body: unknown, create: boolean): Record<string, unknown> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) invalid();
  const input = body as Record<string, unknown>;
  if (Object.keys(input).some(k => !fields.includes(k as typeof fields[number]))) invalid('Unknown card field');
  if (create && (!Object.hasOwn(input,'title') || !Object.hasOwn(input,'source'))) invalid('Title and source required');
  const out: Record<string, unknown> = { ...input };
  for (const [key, max] of [['title',120],['source',80]] as const) {
    if (key in input) {
      if (typeof input[key] !== 'string') invalid();
      const text = input[key].trim();
      if (!text || [...text].length > max) invalid();
      out[key] = text;
    }
  }
  for (const [key, max] of optionalText) {
    if (key in input && input[key] !== null && (typeof input[key] !== 'string' || [...input[key]].length > max)) invalid();
  }
  if ('url' in input && input.url !== null) {
    if (typeof input.url !== 'string' || input.url.length > 2048) invalid();
    try { const url = new URL(input.url); if (!['http:','https:'].includes(url.protocol)) invalid(); } catch { invalid(); }
  }
  if ('discovered_on' in input && !validDate(input.discovered_on)) invalid();
  if ('applied_on' in input && input.applied_on !== null && !validDate(input.applied_on)) invalid();
  if ('status' in input && !statuses.has(String(input.status))) invalid();
  return out;
}
function publicCard(card: Card): Record<string, unknown> {
  const { user_id: _userId, deleted_at: _deletedAt, ...visible } = card;
  void _userId; void _deletedAt;
  return { ...visible, current_action: null };
}
const cardColumns = `id,user_id,title,source,company,role,url,discovered_on::text AS discovered_on,applied_on::text AS applied_on,
  location,salary,resume_version,material,note,status,version,deleted_at,created_at,updated_at`;

@Injectable()
export class CardService {
  constructor(private readonly db: Database, private readonly actions: ActionService) {}

  async detail(userId: string, id: string): Promise<Record<string, unknown>> {
    if (!uuid.test(id)) throw new NotFoundException(fail('RESOURCE_NOT_FOUND','Resource not found'));
    return this.db.transaction(async client => {
      const found = await client.query<Card>(`SELECT ${cardColumns} FROM cards WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL AND recovery_card_visible(cards.user_id,cards.id)`, [id,userId]);
      if (!found.rowCount) throw new NotFoundException(fail('RESOURCE_NOT_FOUND','Resource not found'));
      return { ...publicCard(found.rows[0]), current_action: await this.actions.current(client,userId,id) };
    });
  }

  private async reserve(client: PoolClient, userId: string, id: string, method: string, path: string, hash: string, version: number | null): Promise<Mutation | null> {
    await client.query(`INSERT INTO operations(user_id,id,method,path,request_hash,condition_version,status)
      VALUES($1,$2,$3,$4,$5,$6,'processing') ON CONFLICT(user_id,id) DO NOTHING`, [userId,id,method,path,hash,version]);
    const found = await client.query<OperationRow>('SELECT method,path,request_hash,condition_version,status,result FROM operations WHERE user_id=$1 AND id=$2 FOR UPDATE', [userId,id]);
    const op = found.rows[0];
    if (op.method !== method || op.path !== path || op.request_hash !== hash || op.condition_version !== version) throw new ConflictException(fail('OPERATION_ID_CONFLICT','Operation-Id already used'));
    return op.status === 'completed' ? op.result : null;
  }

  private async complete(client: PoolClient, userId: string, id: string, result: Mutation): Promise<void> {
    await client.query(`UPDATE operations SET status='completed',result=$3,updated_at=now() WHERE user_id=$1 AND id=$2`, [userId,id,JSON.stringify(result)]);
  }

  async create(userId: string, body: unknown, operationId: string | undefined): Promise<Mutation> {
    if (!operationId || !uuid.test(operationId)) invalid('Operation-Id must be UUID');
    const input = body as Record<string,unknown>;
    const command = input && typeof input === 'object' && !Array.isArray(input) && Object.hasOwn(input,'action_command') ? this.actions.validateCommand(input.action_command) : undefined;
    const data = clean(command ? Object.fromEntries(Object.entries(input).filter(([k])=>k!=='action_command')) : body,true);
    const hash = createHash('sha256').update(canonical({ ...data,...(command?{action_command:command}:{}) })).digest('hex');
    return this.db.transaction(async client => {
      const replay = await this.reserve(client,userId,operationId,'POST','/cards',hash,null);
      if (replay) return replay;
      data.discovered_on ??= todayShanghai();
      data.status ??= 'pending_application';
      const duplicate = await client.query('SELECT 1 FROM cards WHERE user_id=$1 AND title=$2 AND source=$3 AND deleted_at IS NULL AND recovery_card_visible(cards.user_id,cards.id) LIMIT 1',[userId,data.title,data.source]);
      const keys = Object.keys(data);
      const inserted = await client.query<Card>(`INSERT INTO cards(user_id,${keys.join(',')}) VALUES($1,${keys.map((_,i)=>`$${i+2}`).join(',')}) RETURNING ${cardColumns}`, [userId,...keys.map(k=>data[k])]);
      if(command)await this.actions.apply(client,userId,inserted.rows[0].id,inserted.rows[0].status,command);
      const card = { ...publicCard(inserted.rows[0]),current_action:await this.actions.current(client,userId,inserted.rows[0].id) };
      const result: Mutation = { card, operation: { id: operationId, status:'completed', business_effective_at: new Date().toISOString(), resource_type:'card', resource_id: inserted.rows[0].id, message: inserted.rows[0].status === 'applied' && !inserted.rows[0].applied_on ? '请补充投递日期' : duplicate.rowCount ? '已保存；可能存在重复卡片' : '已保存' } };
      await this.complete(client,userId,operationId,result);
      return result;
    });
  }

  async patch(userId: string, id: string, body: unknown, operationId: string | undefined, ifMatch: string | undefined): Promise<Mutation> {
    if (!uuid.test(id)) throw new NotFoundException(fail('RESOURCE_NOT_FOUND','Resource not found'));
    if (!operationId || !uuid.test(operationId)) invalid('Operation-Id must be UUID');
    const match = /^"([1-9][0-9]*)"$/.exec(ifMatch || '');
    if (!match || !Number.isSafeInteger(Number(match[1]))) invalid('If-Match must be a quoted version');
    const version = Number(match[1]);
    const input = body as Record<string,unknown>;
    const command = input && typeof input === 'object' && !Array.isArray(input) && Object.hasOwn(input,'action_command') ? this.actions.validateCommand(input.action_command) : undefined;
    const data = clean(command ? Object.fromEntries(Object.entries(input).filter(([k])=>k!=='action_command')) : body,false);
    const hash = createHash('sha256').update(canonical({ ...data,...(command?{action_command:command}:{}) })).digest('hex');
    return this.db.transaction(async client => {
      const replay = await this.reserve(client,userId,operationId,'PATCH',`/cards/${id}`,hash,version);
      if (replay) return replay;
      const current = await client.query<Card>(`SELECT ${cardColumns} FROM cards WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL AND recovery_card_visible(cards.user_id,cards.id) FOR UPDATE`, [id,userId]);
      if (!current.rowCount) throw new NotFoundException(fail('RESOURCE_NOT_FOUND','Resource not found'));
      const before = current.rows[0];
      if (before.version !== version) throw new ConflictException({ ...fail('VERSION_CONFLICT','Card version changed'), current_card_version: before.version });
      const keys = Object.keys(data);
      const update = keys.length ? keys.map((k,i)=>`${k}=$${i+3}`).join(',') + ',' : '';
      const changed = await client.query<Card>(`UPDATE cards SET ${update}version=version+1,updated_at=now() WHERE id=$1 AND user_id=$2 RETURNING ${cardColumns}`, [id,userId,...keys.map(k=>data[k])]);
      const after = changed.rows[0];
      if (after.status !== before.status) await client.query(`INSERT INTO card_status_events(user_id,card_id,from_status,to_status,source) VALUES($1,$2,$3,$4,'card_edit')`,[userId,id,before.status,after.status]);
      if(this.actions.isTerminal(after.status)){
        if(command?.content)throw new ConflictException(fail('ACTION_NOT_ALLOWED_IN_TERMINAL','Change card status before setting an action'));
        await this.actions.terminalClose(client,userId,id);
      }else if(command)await this.actions.apply(client,userId,id,after.status,command);
      const result: Mutation = { card: { ...publicCard(after),current_action:await this.actions.current(client,userId,id) }, operation: { id:operationId,status:'completed',business_effective_at:new Date().toISOString(),resource_type:'card',resource_id:id,message:after.status === 'applied' && !after.applied_on ? '请补充投递日期' : '已保存' } };
      await this.complete(client,userId,operationId,result);
      return result;
    });
  }
}

@Controller('cards')
export class CardController {
  constructor(private readonly cards: CardService, private readonly auth: AuthService) {}
  @Post()
  async create(@Headers('authorization') authorization: string | undefined, @Headers('operation-id') operationId: string | undefined, @Body() body: unknown): Promise<Mutation> {
    const user = await this.auth.requireUser(authorization);
    return this.cards.create(user.id,body,operationId);
  }
  @Get(':card_id')
  async detail(@Headers('authorization') authorization: string | undefined, @Param('card_id') id: string): Promise<Record<string, unknown>> {
    const user = await this.auth.requireUser(authorization);
    return this.cards.detail(user.id,id);
  }
  @Patch(':card_id')
  async patch(@Headers('authorization') authorization: string | undefined, @Param('card_id') id: string, @Headers('operation-id') operationId: string | undefined, @Headers('if-match') ifMatch: string | undefined, @Body() body: unknown): Promise<Mutation> {
    const user = await this.auth.requireUser(authorization);
    return this.cards.patch(user.id,id,body,operationId,ifMatch);
  }
}
