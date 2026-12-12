import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import {
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Injectable,
  NotFoundException,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Res,
  UnprocessableEntityException,
} from '@nestjs/common';
import { PoolClient } from 'pg';
import { AuthService } from './auth';
import { Database } from './database';
import { LifeDataControlService } from './life-data-control';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const storyCategories = new Set(['项目经历', '岗位经历', '专业技能']);
const weekCols = `user_id,week_start::text AS week_start,title,detail,target,completed,version,created_at,updated_at`;
const reviewCols = `id,user_id,day::text AS day,company,role,questions,answer,improve,version,deleted_at,created_at,updated_at,to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_created_at`;
const storyCols = `id,user_id,title,category,situation,task,action,result,version,deleted_at,created_at,updated_at,to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_created_at`;
const goalCols = `id,user_id,title,weekly,target,progress,outcome,version,deleted_at,created_at,updated_at,to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_created_at`;
const planCols = `id,user_id,day::text AS day,title,category,done,to_char(time,'HH24:MI') AS time,important,interview_review_id,version,deleted_at,created_at,updated_at`;

type OpRow = { method: string; path: string; request_hash: string; condition_version: number | null; status: string; result: unknown };
type Cursor = { user_id: string; filter_hash: string; created_at: string; id: string };
type WeekRow = { user_id: string; week_start: string; title: string; detail: string | null; target: number; completed: number; version: number; created_at: Date; updated_at: Date };
type ReviewRow = Record<string, unknown> & { id: string; user_id: string; version: number; deleted_at: Date | null; cursor_created_at?: string; created_at: Date; updated_at: Date; company: string; role: string };
type StoryRow = Record<string, unknown> & { id: string; user_id: string; version: number; deleted_at: Date | null; cursor_created_at?: string; created_at: Date; updated_at: Date };
type GoalRow = Record<string, unknown> & { id: string; user_id: string; version: number; deleted_at: Date | null; cursor_created_at?: string; created_at: Date; updated_at: Date; progress: number; target: number };
type PlanRow = Record<string, unknown> & { id: string; created_at: Date; updated_at: Date; version: number };

function fail(code: string, message: string) { return { code, message }; }
function invalid(message: string): never { throw new UnprocessableEntityException(fail('VALIDATION_FAILED', message)); }
function notFound(): never { throw new NotFoundException(fail('RESOURCE_NOT_FOUND', 'Resource not found')); }
function featureDisabled(): never { throw new UnprocessableEntityException(fail('FEATURE_DISABLED', 'Feature is disabled')); }
function validDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
function isShanghaiMonday(day: string): boolean {
  const label = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Shanghai', weekday: 'short' }).format(new Date(`${day}T12:00:00+08:00`));
  return label === 'Mon';
}
function parseVersion(header: string | undefined, required: boolean): number | null {
  if (!header) {
    if (required) invalid('If-Match must be a quoted version');
    return null;
  }
  const match = /^"([1-9][0-9]*)"$/.exec(header);
  if (!match || !Number.isSafeInteger(Number(match[1]))) invalid('If-Match must be a quoted version');
  return Number(match[1]);
}
function requireOp(header: string | undefined): string {
  if (!header || !uuid.test(header)) invalid('Operation-Id must be UUID');
  return header;
}
function canonical(value: Record<string, unknown>): string {
  return JSON.stringify(Object.fromEntries(Object.keys(value).sort().map(k => [k, value[k]])));
}
function iso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}
function interviewEnabled(): boolean { return process.env.CLOUD_INTERVIEW_ENABLED === 'true'; }
function text(value: unknown, max: number, required: boolean, field: string): string | null {
  if (value === undefined || value === null) {
    if (required) invalid(`Invalid ${field}`);
    return null;
  }
  if (typeof value !== 'string') invalid(`Invalid ${field}`);
  const trimmed = value.trim();
  if (required && !trimmed) invalid(`Invalid ${field}`);
  if ([...value].length > max) invalid(`Invalid ${field}`);
  return value;
}
function publicWeek(row: WeekRow): Record<string, unknown> {
  return {
    title: row.title,
    detail: row.detail ?? '',
    target: row.target,
    completed: row.completed,
    version: row.version,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  };
}
function weekResult(weekStart: string, row: WeekRow | null): Record<string, unknown> {
  return { week_start: weekStart, value: row ? publicWeek(row) : null };
}
function publicReview(row: ReviewRow): Record<string, unknown> {
  return {
    id: row.id, day: row.day, company: row.company, role: row.role, questions: row.questions,
    answer: row.answer ?? '', improve: row.improve ?? '', version: row.version,
    created_at: iso(row.created_at), updated_at: iso(row.updated_at),
  };
}
function publicStory(row: StoryRow): Record<string, unknown> {
  return {
    id: row.id, title: row.title, category: row.category,
    situation: row.situation ?? '', task: row.task ?? '', action: row.action, result: row.result ?? '',
    version: row.version, created_at: iso(row.created_at), updated_at: iso(row.updated_at),
  };
}
function publicGoal(row: GoalRow): Record<string, unknown> {
  return {
    id: row.id, title: row.title, weekly: row.weekly, target: row.target, progress: row.progress,
    outcome: row.outcome ?? '', version: row.version, created_at: iso(row.created_at), updated_at: iso(row.updated_at),
  };
}
function publicPlan(row: PlanRow): Record<string, unknown> {
  return {
    id: row.id, day: row.day, title: row.title, category: row.category, done: row.done,
    time: row.time ?? null, important: row.important,
    interview_review_id: row.interview_review_id ?? null, version: row.version,
    created_at: iso(row.created_at), updated_at: iso(row.updated_at),
  };
}
function cleanWeek(body: unknown): { title: string; detail: string | null; target: number } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) invalid('Invalid weekly learning');
  const input = body as Record<string, unknown>;
  if (Object.keys(input).some(k => !['title', 'detail', 'target'].includes(k))) invalid('Unknown weekly learning field');
  const title = text(input.title, 100, true, 'title')!;
  const detail = text(input.detail, 200, false, 'detail');
  if (typeof input.target !== 'number' || !Number.isInteger(input.target) || input.target < 1 || input.target > 30) invalid('Invalid target');
  return { title: title.trim(), detail, target: input.target };
}
function cleanReview(body: unknown): { day: string; company: string; role: string; questions: string; answer: string | null; improve: string | null } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) invalid('Invalid interview review');
  const input = body as Record<string, unknown>;
  if (Object.keys(input).some(k => !['day', 'company', 'role', 'questions', 'answer', 'improve'].includes(k))) invalid('Unknown interview review field');
  if (!validDate(input.day)) invalid('Invalid day');
  return {
    day: input.day,
    company: text(input.company, 80, true, 'company')!.trim(),
    role: text(input.role, 80, true, 'role')!.trim(),
    questions: text(input.questions, 1000, true, 'questions')!.trim(),
    answer: text(input.answer, 1000, false, 'answer'),
    improve: text(input.improve, 1000, false, 'improve'),
  };
}
function cleanStory(body: unknown): { title: string; category: string; situation: string | null; task: string | null; action: string; result: string | null } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) invalid('Invalid career story');
  const input = body as Record<string, unknown>;
  if (Object.keys(input).some(k => !['title', 'category', 'situation', 'task', 'action', 'result'].includes(k))) invalid('Unknown career story field');
  if (typeof input.category !== 'string' || !storyCategories.has(input.category)) invalid('Invalid category');
  return {
    title: text(input.title, 150, true, 'title')!.trim(),
    category: input.category,
    situation: text(input.situation, 5000, false, 'situation'),
    task: text(input.task, 5000, false, 'task'),
    action: text(input.action, 5000, true, 'action')!.trim(),
    result: text(input.result, 5000, false, 'result'),
  };
}
function cleanGoalCreate(body: unknown): { title: string; weekly: string; target: number; outcome: string | null } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) invalid('Invalid skill goal');
  const input = body as Record<string, unknown>;
  if (Object.keys(input).some(k => !['title', 'weekly', 'target', 'outcome'].includes(k))) invalid('Unknown skill goal field');
  if (typeof input.target !== 'number' || !Number.isInteger(input.target) || input.target < 1 || input.target > 100) invalid('Invalid target');
  return {
    title: text(input.title, 150, true, 'title')!.trim(),
    weekly: text(input.weekly, 5000, true, 'weekly')!.trim(),
    target: input.target,
    outcome: text(input.outcome, 5000, false, 'outcome'),
  };
}
function cleanGoalPatch(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) invalid('Invalid skill goal patch');
  const input = body as Record<string, unknown>;
  if (Object.keys(input).some(k => !['title', 'weekly', 'target', 'outcome'].includes(k))) invalid('Unknown skill goal field');
  if ('progress' in input) invalid('progress cannot be patched');
  const out: Record<string, unknown> = {};
  if ('title' in input) out.title = text(input.title, 150, true, 'title')!.trim();
  if ('weekly' in input) out.weekly = text(input.weekly, 5000, true, 'weekly')!.trim();
  if ('target' in input) {
    if (typeof input.target !== 'number' || !Number.isInteger(input.target) || input.target < 1 || input.target > 100) invalid('Invalid target');
    out.target = input.target;
  }
  if ('outcome' in input) out.outcome = text(input.outcome, 5000, false, 'outcome');
  if (!Object.keys(out).length) invalid('Empty patch');
  return out;
}

@Injectable()
export class PreparationService {
  constructor(private readonly db: Database, private readonly lifeData: LifeDataControlService) {}

  private key(): Buffer {
    const value = process.env.CURSOR_SIGNING_SECRET;
    if (!value || Buffer.byteLength(value) < 32) throw new Error('CURSOR_SIGNING_SECRET must be at least 32 bytes');
    return Buffer.from(value);
  }
  private encode(cursor: Cursor): string {
    const payload = Buffer.from(JSON.stringify(cursor)).toString('base64url');
    return `${payload}.${createHmac('sha256', this.key()).update(payload).digest('base64url')}`;
  }
  private decode(value: string, userId: string, filterHash: string): Cursor {
    const parts = value.split('.');
    if (parts.length !== 2 || parts[0].length > 2000 || parts[1].length !== 43) invalid('Invalid cursor');
    if (!parts.every(part => /^[A-Za-z0-9_-]+$/.test(part) && Buffer.from(part, 'base64url').toString('base64url') === part)) invalid('Invalid cursor');
    const actual = createHmac('sha256', this.key()).update(parts[0]).digest();
    let supplied: Buffer;
    try { supplied = Buffer.from(parts[1], 'base64url'); } catch { invalid('Invalid cursor'); }
    if (supplied.length !== actual.length || !timingSafeEqual(supplied, actual)) invalid('Invalid cursor');
    let cursor: Cursor;
    try { cursor = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')) as Cursor; } catch { invalid('Invalid cursor'); }
    if (cursor.user_id !== userId || cursor.filter_hash !== filterHash || !uuid.test(cursor.id) || Number.isNaN(Date.parse(cursor.created_at))) invalid('Cursor does not match filters');
    return cursor;
  }
  private async reserve(client: PoolClient, userId: string, id: string, method: string, path: string, hash: string, version: number | null): Promise<unknown | null> {
    await client.query(
      `INSERT INTO operations(user_id,id,method,path,request_hash,condition_version,status)
       VALUES($1,$2,$3,$4,$5,$6,'processing') ON CONFLICT(user_id,id) DO NOTHING`,
      [userId, id, method, path, hash, version],
    );
    const found = await client.query<OpRow>('SELECT method,path,request_hash,condition_version,status,result FROM operations WHERE user_id=$1 AND id=$2 FOR UPDATE', [userId, id]);
    const op = found.rows[0];
    if (op.method !== method || op.path !== path || op.request_hash !== hash || op.condition_version !== version) {
      throw new ConflictException(fail('OPERATION_ID_CONFLICT', 'Operation-Id already used'));
    }
    return op.status === 'completed' ? op.result : null;
  }
  private async complete(client: PoolClient, userId: string, id: string, result: unknown): Promise<void> {
    await client.query(`UPDATE operations SET status='completed',result=$3,updated_at=now() WHERE user_id=$1 AND id=$2`, [userId, id, JSON.stringify(result)]);
  }
  private async page(
    userId: string,
    query: Record<string, unknown>,
    table: string,
    columns: string,
    map: (row: Record<string, unknown> & { id: string; cursor_created_at?: string }) => Record<string, unknown>,
  ): Promise<{ items: Record<string, unknown>[]; next_cursor: string | null }> {
    const review = table === 'interview_reviews';
    const story = table === 'career_stories';
    const allowed = story ? ['cursor', 'limit', 'q', 'category'] : review ? ['cursor', 'limit', 'q'] : ['cursor', 'limit'];
    if (Object.keys(query).some(k => !allowed.includes(k))) invalid('Unknown filter');
    if (query.q !== undefined && (typeof query.q !== 'string' || [...query.q].length > 100)) invalid('Invalid q');
    if (query.category !== undefined && (typeof query.category !== 'string' || !storyCategories.has(query.category))) invalid('Invalid category');
    const q = typeof query.q === 'string' ? query.q : null;
    const category = typeof query.category === 'string' ? query.category : null;
    const limitText = typeof query.limit === 'string' ? query.limit : undefined;
    const limit = limitText === undefined ? 20 : Number(limitText);
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) invalid('Invalid limit');
    const filterHash = createHash('sha256').update(canonical({ table, q, category })).digest('hex');
    const cursorText = typeof query.cursor === 'string' ? query.cursor : undefined;
    const cursor = cursorText ? this.decode(cursorText, userId, filterHash) : null;
    const values: unknown[] = [userId];
    const where = ['user_id=$1', 'deleted_at IS NULL'];
    if (q !== null && q !== '') {
      values.push(q);
      const fields = review ? ['company', 'role', 'questions', 'answer', 'improve'] : ['title', 'situation', 'task', 'action', 'result'];
      where.push(`(${fields.map(field => `strpos(lower(COALESCE(${field},'')),lower($${values.length}))>0`).join(' OR ')})`);
    }
    if (category !== null) { values.push(category); where.push(`category=$${values.length}`); }
    if (cursor) { values.push(cursor.created_at, cursor.id); where.push(`(created_at,id)<($${values.length - 1}::timestamptz,$${values.length}::uuid)`); }
    values.push(limit + 1);
    const rows = await this.db.query<Record<string, unknown> & { id: string; cursor_created_at?: string }>(
      `SELECT ${columns} FROM ${table} WHERE ${where.join(' AND ')} ORDER BY created_at DESC, id DESC LIMIT $${values.length}`,
      values,
    );
    const items = rows.rows.slice(0, limit).map(map);
    const last = rows.rows[limit - 1];
    return {
      items,
      next_cursor: rows.rows.length > limit && last?.cursor_created_at
        ? this.encode({ user_id: userId, filter_hash: filterHash, created_at: last.cursor_created_at, id: last.id })
        : null,
    };
  }

  async getWeekly(userId: string, weekStart: string): Promise<Record<string, unknown>> {
    if (!validDate(weekStart) || !isShanghaiMonday(weekStart)) invalid('week_start must be Asia/Shanghai Monday');
    const found = await this.db.query<WeekRow>(`SELECT ${weekCols} FROM weekly_learning WHERE user_id=$1 AND week_start=$2::date`, [userId, weekStart]);
    return weekResult(weekStart, found.rows[0] || null);
  }

  async saveWeekly(userId: string, weekStart: string, body: unknown, operationId: string | undefined, ifMatch: string | undefined): Promise<Record<string, unknown>> {
    if (!validDate(weekStart) || !isShanghaiMonday(weekStart)) invalid('week_start must be Asia/Shanghai Monday');
    const opId = requireOp(operationId);
    const data = cleanWeek(body);
    const versionHeader = parseVersion(ifMatch, false);
    const hash = createHash('sha256').update(canonical(data)).digest('hex');
    return this.db.transaction(async client => {
      const replay = await this.reserve(client, userId, opId, 'PUT', `/me/weekly-learning/${weekStart}`, hash, versionHeader);
      if (replay) return replay as Record<string, unknown>;
      const current = await client.query<WeekRow>(`SELECT ${weekCols} FROM weekly_learning WHERE user_id=$1 AND week_start=$2::date FOR UPDATE`, [userId, weekStart]);
      if (!current.rowCount) {
        if (versionHeader !== null) throw new ConflictException({ ...fail('VERSION_CONFLICT', 'Weekly learning version changed'), current_version: 1 });
        const inserted = await client.query<WeekRow>(
          `INSERT INTO weekly_learning(user_id,week_start,title,detail,target) VALUES($1,$2::date,$3,$4,$5) RETURNING ${weekCols}`,
          [userId, weekStart, data.title, data.detail, data.target],
        );
        const result = weekResult(weekStart, inserted.rows[0]);
        await this.complete(client, userId, opId, result);
        return result;
      }
      if (versionHeader === null) invalid('If-Match required when weekly learning exists');
      if (current.rows[0].version !== versionHeader) throw new ConflictException({ ...fail('VERSION_CONFLICT', 'Weekly learning version changed'), current_version: current.rows[0].version });
      if (data.target < current.rows[0].completed) invalid('target cannot be below completed');
      const updated = await client.query<WeekRow>(
        `UPDATE weekly_learning SET title=$3,detail=$4,target=$5,version=version+1,updated_at=now() WHERE user_id=$1 AND week_start=$2::date RETURNING ${weekCols}`,
        [userId, weekStart, data.title, data.detail, data.target],
      );
      const result = weekResult(weekStart, updated.rows[0]);
      await this.complete(client, userId, opId, result);
      return result;
    });
  }

  async completeWeekly(userId: string, weekStart: string, operationId: string | undefined, ifMatch: string | undefined): Promise<Record<string, unknown>> {
    if (!validDate(weekStart) || !isShanghaiMonday(weekStart)) invalid('week_start must be Asia/Shanghai Monday');
    const opId = requireOp(operationId);
    const version = parseVersion(ifMatch, true)!;
    const hash = createHash('sha256').update(canonical({ complete: true })).digest('hex');
    return this.db.transaction(async client => {
      const replay = await this.reserve(client, userId, opId, 'POST', `/me/weekly-learning/${weekStart}/completions`, hash, version);
      if (replay) return replay as Record<string, unknown>;
      const current = await client.query<WeekRow>(`SELECT ${weekCols} FROM weekly_learning WHERE user_id=$1 AND week_start=$2::date FOR UPDATE`, [userId, weekStart]);
      if (!current.rowCount) notFound();
      const row = current.rows[0];
      if (row.version !== version) throw new ConflictException({ ...fail('VERSION_CONFLICT', 'Weekly learning version changed'), current_version: row.version });
      if (row.completed >= row.target) throw new ConflictException(fail('GOAL_PROGRESS_COMPLETE', 'Weekly learning already complete'));
      const updated = await client.query<WeekRow>(
        `UPDATE weekly_learning SET completed=completed+1,version=version+1,updated_at=now() WHERE user_id=$1 AND week_start=$2::date RETURNING ${weekCols}`,
        [userId, weekStart],
      );
      const result = weekResult(weekStart, updated.rows[0]);
      await this.complete(client, userId, opId, result);
      return result;
    });
  }

  async listReviews(userId: string, query: Record<string, unknown>) {
    return this.page(userId, query, 'interview_reviews', reviewCols, row => publicReview(row as ReviewRow));
  }
  async getReview(userId: string, id: string) {
    if (!uuid.test(id)) notFound();
    const found = await this.db.query<ReviewRow>(`SELECT ${reviewCols} FROM interview_reviews WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL`, [id, userId]);
    if (!found.rowCount) notFound();
    return publicReview(found.rows[0]);
  }
  async createReview(userId: string, body: unknown, operationId: string | undefined) {
    if (!interviewEnabled()) featureDisabled();
    const opId = requireOp(operationId);
    const data = cleanReview(body);
    const hash = createHash('sha256').update(canonical(data)).digest('hex');
    return this.db.transaction(async client => {
      const replay = await this.reserve(client, userId, opId, 'POST', '/me/interview-reviews', hash, null);
      if (replay) return replay as Record<string, unknown>;
      const inserted = await client.query<ReviewRow>(
        `INSERT INTO interview_reviews(user_id,day,company,role,questions,answer,improve) VALUES($1,$2::date,$3,$4,$5,$6,$7) RETURNING ${reviewCols}`,
        [userId, data.day, data.company, data.role, data.questions, data.answer, data.improve],
      );
      const result = publicReview(inserted.rows[0]);
      await this.complete(client, userId, opId, result);
      return result;
    });
  }
  async updateReview(userId: string, id: string, body: unknown, operationId: string | undefined, ifMatch: string | undefined) {
    if (!interviewEnabled()) featureDisabled();
    if (!uuid.test(id)) notFound();
    const opId = requireOp(operationId);
    const version = parseVersion(ifMatch, true)!;
    const data = cleanReview(body);
    const hash = createHash('sha256').update(canonical(data)).digest('hex');
    return this.db.transaction(async client => {
      const replay = await this.reserve(client, userId, opId, 'PATCH', `/me/interview-reviews/${id}`, hash, version);
      if (replay) return replay as Record<string, unknown>;
      const current = await client.query<ReviewRow>(`SELECT ${reviewCols} FROM interview_reviews WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL FOR UPDATE`, [id, userId]);
      if (!current.rowCount) notFound();
      if (current.rows[0].version !== version) throw new ConflictException({ ...fail('VERSION_CONFLICT', 'Interview review version changed'), current_version: current.rows[0].version });
      const updated = await client.query<ReviewRow>(
        `UPDATE interview_reviews SET day=$3::date,company=$4,role=$5,questions=$6,answer=$7,improve=$8,version=version+1,updated_at=now() WHERE id=$1 AND user_id=$2 RETURNING ${reviewCols}`,
        [id, userId, data.day, data.company, data.role, data.questions, data.answer, data.improve],
      );
      const result = publicReview(updated.rows[0]);
      await this.complete(client, userId, opId, result);
      return result;
    });
  }
  async deleteReview(userId: string, id: string, body: unknown, operationId: string | undefined, ifMatch: string | undefined) {
    if (!interviewEnabled()) featureDisabled();
    if (!uuid.test(id)) notFound();
    let deleteLinked = false;
    if (body !== undefined && body !== null) {
      if (typeof body !== 'object' || Array.isArray(body)) invalid('Invalid delete options');
      const input = body as Record<string, unknown>;
      if (Object.keys(input).some(k => k !== 'delete_linked_life_plan')) invalid('Unknown delete option');
      if ('delete_linked_life_plan' in input && typeof input.delete_linked_life_plan !== 'boolean') invalid('Invalid delete_linked_life_plan');
      deleteLinked = input.delete_linked_life_plan === true;
    }
    return this.lifeData.softDelete({
      userId,
      resourceType: 'interview_review',
      resourceId: id,
      method: 'DELETE',
      path: `/me/interview-reviews/${id}`,
      operationId,
      ifMatch,
      requestHash: createHash('sha256').update(canonical({ delete_linked_life_plan: deleteLinked })).digest('hex'),
      loadForUpdate: async client => {
        const current = await client.query<ReviewRow>(`SELECT ${reviewCols} FROM interview_reviews WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL FOR UPDATE`, [id, userId]);
        if (!current.rowCount) return null;
        return { version: current.rows[0].version, fingerprint: { ...publicReview(current.rows[0]), delete_linked_life_plan: deleteLinked } };
      },
      markDeleted: async client => {
        const updated = await client.query<{ version: number; deleted_at: Date }>(
          `UPDATE interview_reviews SET deleted_at=now(),version=version+1,updated_at=now() WHERE id=$1 AND user_id=$2 RETURNING version,deleted_at`,
          [id, userId],
        );
        return { version: updated.rows[0].version, deletedAt: updated.rows[0].deleted_at };
      },
      afterDelete: async client => {
        if (deleteLinked) {
          await client.query(
            `UPDATE life_plans SET deleted_at=now(),version=version+1,updated_at=now() WHERE user_id=$1 AND interview_review_id=$2 AND deleted_at IS NULL`,
            [userId, id],
          );
        }
      },
    });
  }
  async addReviewToPlan(userId: string, id: string, body: unknown, operationId: string | undefined, ifMatch: string | undefined) {
    if (!interviewEnabled()) featureDisabled();
    if (!uuid.test(id)) notFound();
    const opId = requireOp(operationId);
    const version = parseVersion(ifMatch, true)!;
    if (!body || typeof body !== 'object' || Array.isArray(body)) invalid('Invalid review plan input');
    const input = body as Record<string, unknown>;
    if (Object.keys(input).some(k => k !== 'day')) invalid('Unknown review plan field');
    if (!validDate(input.day)) invalid('Invalid day');
    const day = input.day as string;
    const hash = createHash('sha256').update(canonical({ day })).digest('hex');
    return this.db.transaction(async client => {
      const replay = await this.reserve(client, userId, opId, 'POST', `/me/interview-reviews/${id}/life-plan`, hash, version);
      if (replay) return replay as Record<string, unknown>;
      const current = await client.query<ReviewRow>(`SELECT ${reviewCols} FROM interview_reviews WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL FOR UPDATE`, [id, userId]);
      if (!current.rowCount) notFound();
      if (current.rows[0].version !== version) throw new ConflictException({ ...fail('VERSION_CONFLICT', 'Interview review version changed'), current_version: current.rows[0].version });
      const linked = await client.query<PlanRow>(`SELECT ${planCols} FROM life_plans WHERE user_id=$1 AND interview_review_id=$2 AND deleted_at IS NULL`, [userId, id]);
      if (linked.rowCount) throw new ConflictException(fail('LIFE_PLAN_ALREADY_LINKED', 'Interview review already linked to a life plan'));
      const title = `${current.rows[0].company} ${current.rows[0].role}`.trim().slice(0, 80) || '面试复盘计划';
      const inserted = await client.query<PlanRow>(
        `INSERT INTO life_plans(user_id,day,title,category,done,interview_review_id) VALUES($1,$2::date,$3,'求职',false,$4) RETURNING ${planCols}`,
        [userId, day, title, id],
      );
      const result = publicPlan(inserted.rows[0]);
      await this.complete(client, userId, opId, result);
      return result;
    });
  }

  async unlinkReviewPlan(userId: string, id: string, operationId: string | undefined, ifMatch: string | undefined) {
    if (!interviewEnabled()) featureDisabled();
    if (!uuid.test(id)) notFound();
    const opId = requireOp(operationId);
    const version = parseVersion(ifMatch, true)!;
    return this.db.transaction(async client => {
      const replay = await this.reserve(client, userId, opId, 'DELETE', `/me/interview-reviews/${id}/life-plan`, createHash('sha256').update('unlink').digest('hex'), version);
      if (replay) return replay as Record<string, unknown>;
      const current = await client.query<ReviewRow>(`SELECT ${reviewCols} FROM interview_reviews WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL FOR UPDATE`, [id, userId]);
      if (!current.rowCount) notFound();
      if (current.rows[0].version !== version) throw new ConflictException({ ...fail('VERSION_CONFLICT', 'Interview review version changed'), current_version: current.rows[0].version });
      const plan = await client.query<PlanRow>(`SELECT ${planCols} FROM life_plans WHERE user_id=$1 AND interview_review_id=$2 AND deleted_at IS NULL FOR UPDATE`, [userId, id]);
      if (!plan.rowCount) notFound();
      await client.query('UPDATE life_plans SET interview_review_id=NULL,version=version+1,updated_at=now() WHERE id=$1 AND user_id=$2', [plan.rows[0].id, userId]);
      const updated = await client.query<ReviewRow>(`UPDATE interview_reviews SET version=version+1,updated_at=now() WHERE id=$1 AND user_id=$2 RETURNING ${reviewCols}`, [id, userId]);
      const result = publicReview(updated.rows[0]);
      await this.complete(client, userId, opId, result);
      return result;
    });
  }

  async listStories(userId: string, query: Record<string, unknown>) {
    return this.page(userId, query, 'career_stories', storyCols, row => publicStory(row as StoryRow));
  }
  async getStory(userId: string, id: string) {
    if (!uuid.test(id)) notFound();
    const found = await this.db.query<StoryRow>(`SELECT ${storyCols} FROM career_stories WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL`, [id, userId]);
    if (!found.rowCount) notFound();
    return publicStory(found.rows[0]);
  }
  async createStory(userId: string, body: unknown, operationId: string | undefined) {
    const opId = requireOp(operationId);
    const data = cleanStory(body);
    const hash = createHash('sha256').update(canonical(data)).digest('hex');
    return this.db.transaction(async client => {
      const replay = await this.reserve(client, userId, opId, 'POST', '/me/career-stories', hash, null);
      if (replay) return replay as Record<string, unknown>;
      const inserted = await client.query<StoryRow>(
        `INSERT INTO career_stories(user_id,title,category,situation,task,action,result) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING ${storyCols}`,
        [userId, data.title, data.category, data.situation, data.task, data.action, data.result],
      );
      const result = publicStory(inserted.rows[0]);
      await this.complete(client, userId, opId, result);
      return result;
    });
  }
  async updateStory(userId: string, id: string, body: unknown, operationId: string | undefined, ifMatch: string | undefined) {
    if (!uuid.test(id)) notFound();
    const opId = requireOp(operationId);
    const version = parseVersion(ifMatch, true)!;
    const data = cleanStory(body);
    const hash = createHash('sha256').update(canonical(data)).digest('hex');
    return this.db.transaction(async client => {
      const replay = await this.reserve(client, userId, opId, 'PATCH', `/me/career-stories/${id}`, hash, version);
      if (replay) return replay as Record<string, unknown>;
      const current = await client.query<StoryRow>(`SELECT ${storyCols} FROM career_stories WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL FOR UPDATE`, [id, userId]);
      if (!current.rowCount) notFound();
      if (current.rows[0].version !== version) throw new ConflictException({ ...fail('VERSION_CONFLICT', 'Career story version changed'), current_version: current.rows[0].version });
      const updated = await client.query<StoryRow>(
        `UPDATE career_stories SET title=$3,category=$4,situation=$5,task=$6,action=$7,result=$8,version=version+1,updated_at=now() WHERE id=$1 AND user_id=$2 RETURNING ${storyCols}`,
        [id, userId, data.title, data.category, data.situation, data.task, data.action, data.result],
      );
      const result = publicStory(updated.rows[0]);
      await this.complete(client, userId, opId, result);
      return result;
    });
  }
  async deleteStory(userId: string, id: string, operationId: string | undefined, ifMatch: string | undefined) {
    if (!uuid.test(id)) notFound();
    return this.lifeData.softDelete({
      userId,
      resourceType: 'career_story',
      resourceId: id,
      method: 'DELETE',
      path: `/me/career-stories/${id}`,
      operationId,
      ifMatch,
      loadForUpdate: async client => {
        const current = await client.query<StoryRow>(`SELECT ${storyCols} FROM career_stories WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL FOR UPDATE`, [id, userId]);
        if (!current.rowCount) return null;
        return { version: current.rows[0].version, fingerprint: publicStory(current.rows[0]) };
      },
      markDeleted: async client => {
        const updated = await client.query<{ version: number; deleted_at: Date }>(
          `UPDATE career_stories SET deleted_at=now(),version=version+1,updated_at=now() WHERE id=$1 AND user_id=$2 RETURNING version,deleted_at`,
          [id, userId],
        );
        return { version: updated.rows[0].version, deletedAt: updated.rows[0].deleted_at };
      },
    });
  }

  async listGoals(userId: string, query: Record<string, unknown>) {
    return this.page(userId, query, 'skill_goals', goalCols, row => publicGoal(row as GoalRow));
  }
  async getGoal(userId: string, id: string) {
    if (!uuid.test(id)) notFound();
    const found = await this.db.query<GoalRow>(`SELECT ${goalCols} FROM skill_goals WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL`, [id, userId]);
    if (!found.rowCount) notFound();
    return publicGoal(found.rows[0]);
  }
  async createGoal(userId: string, body: unknown, operationId: string | undefined) {
    const opId = requireOp(operationId);
    const data = cleanGoalCreate(body);
    const hash = createHash('sha256').update(canonical(data)).digest('hex');
    return this.db.transaction(async client => {
      const replay = await this.reserve(client, userId, opId, 'POST', '/me/skill-goals', hash, null);
      if (replay) return replay as Record<string, unknown>;
      const inserted = await client.query<GoalRow>(
        `INSERT INTO skill_goals(user_id,title,weekly,target,outcome) VALUES($1,$2,$3,$4,$5) RETURNING ${goalCols}`,
        [userId, data.title, data.weekly, data.target, data.outcome],
      );
      const result = publicGoal(inserted.rows[0]);
      await this.complete(client, userId, opId, result);
      return result;
    });
  }
  async updateGoal(userId: string, id: string, body: unknown, operationId: string | undefined, ifMatch: string | undefined) {
    if (!uuid.test(id)) notFound();
    const opId = requireOp(operationId);
    const version = parseVersion(ifMatch, true)!;
    const data = cleanGoalPatch(body);
    const hash = createHash('sha256').update(canonical(data)).digest('hex');
    return this.db.transaction(async client => {
      const replay = await this.reserve(client, userId, opId, 'PATCH', `/me/skill-goals/${id}`, hash, version);
      if (replay) return replay as Record<string, unknown>;
      const current = await client.query<GoalRow>(`SELECT ${goalCols} FROM skill_goals WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL FOR UPDATE`, [id, userId]);
      if (!current.rowCount) notFound();
      const row = current.rows[0];
      if (row.version !== version) throw new ConflictException({ ...fail('VERSION_CONFLICT', 'Skill goal version changed'), current_version: row.version });
      const nextTarget = typeof data.target === 'number' ? data.target : row.target;
      if (nextTarget < row.progress) invalid('target cannot be below progress');
      const updated = await client.query<GoalRow>(
        `UPDATE skill_goals SET
          title=COALESCE($3,title), weekly=COALESCE($4,weekly), target=COALESCE($5,target),
          outcome=CASE WHEN $6::boolean THEN $7 ELSE outcome END,
          version=version+1, updated_at=now()
         WHERE id=$1 AND user_id=$2 RETURNING ${goalCols}`,
        [id, userId, data.title ?? null, data.weekly ?? null, data.target ?? null, Object.hasOwn(data, 'outcome'), data.outcome ?? null],
      );
      const result = publicGoal(updated.rows[0]);
      await this.complete(client, userId, opId, result);
      return result;
    });
  }
  async deleteGoal(userId: string, id: string, operationId: string | undefined, ifMatch: string | undefined) {
    if (!uuid.test(id)) notFound();
    return this.lifeData.softDelete({
      userId,
      resourceType: 'skill_goal',
      resourceId: id,
      method: 'DELETE',
      path: `/me/skill-goals/${id}`,
      operationId,
      ifMatch,
      loadForUpdate: async client => {
        const current = await client.query<GoalRow>(`SELECT ${goalCols} FROM skill_goals WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL FOR UPDATE`, [id, userId]);
        if (!current.rowCount) return null;
        return { version: current.rows[0].version, fingerprint: publicGoal(current.rows[0]) };
      },
      markDeleted: async client => {
        const updated = await client.query<{ version: number; deleted_at: Date }>(
          `UPDATE skill_goals SET deleted_at=now(),version=version+1,updated_at=now() WHERE id=$1 AND user_id=$2 RETURNING version,deleted_at`,
          [id, userId],
        );
        return { version: updated.rows[0].version, deletedAt: updated.rows[0].deleted_at };
      },
    });
  }
  async completeGoal(userId: string, id: string, operationId: string | undefined, ifMatch: string | undefined) {
    if (!uuid.test(id)) notFound();
    const opId = requireOp(operationId);
    const version = parseVersion(ifMatch, true)!;
    const hash = createHash('sha256').update(canonical({ complete: true })).digest('hex');
    return this.db.transaction(async client => {
      const replay = await this.reserve(client, userId, opId, 'POST', `/me/skill-goals/${id}/completions`, hash, version);
      if (replay) return replay as Record<string, unknown>;
      const current = await client.query<GoalRow>(`SELECT ${goalCols} FROM skill_goals WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL FOR UPDATE`, [id, userId]);
      if (!current.rowCount) notFound();
      const row = current.rows[0];
      if (row.version !== version) throw new ConflictException({ ...fail('VERSION_CONFLICT', 'Skill goal version changed'), current_version: row.version });
      if (row.progress >= row.target) throw new ConflictException(fail('GOAL_PROGRESS_COMPLETE', 'Skill goal already complete'));
      const updated = await client.query<GoalRow>(
        `UPDATE skill_goals SET progress=progress+1,version=version+1,updated_at=now() WHERE id=$1 AND user_id=$2 RETURNING ${goalCols}`,
        [id, userId],
      );
      const result = publicGoal(updated.rows[0]);
      await this.complete(client, userId, opId, result);
      return result;
    });
  }
}

@Controller()
export class PreparationController {
  constructor(private readonly prep: PreparationService, private readonly auth: AuthService) {}

  @Get('me/weekly-learning/:week_start')
  async getWeekly(@Headers('authorization') auth: string | undefined, @Param('week_start') weekStart: string) {
    return this.prep.getWeekly((await this.auth.requireUser(auth)).id, weekStart);
  }
  @Put('me/weekly-learning/:week_start')
  async saveWeekly(@Headers('authorization') auth: string | undefined, @Param('week_start') weekStart: string, @Headers('operation-id') op: string | undefined, @Headers('if-match') match: string | undefined, @Body() body: unknown) {
    return this.prep.saveWeekly((await this.auth.requireUser(auth)).id, weekStart, body, op, match);
  }
  @Post('me/weekly-learning/:week_start/completions')
  async completeWeekly(@Headers('authorization') auth: string | undefined, @Param('week_start') weekStart: string, @Headers('operation-id') op: string | undefined, @Headers('if-match') match: string | undefined) {
    return this.prep.completeWeekly((await this.auth.requireUser(auth)).id, weekStart, op, match);
  }

  @Get('me/interview-reviews')
  async listReviews(@Headers('authorization') auth: string | undefined, @Query() query: Record<string, unknown>) {
    return this.prep.listReviews((await this.auth.requireUser(auth)).id, query);
  }
  @Post('me/interview-reviews') @HttpCode(201)
  async createReview(@Headers('authorization') auth: string | undefined, @Headers('operation-id') op: string | undefined, @Body() body: unknown) {
    return this.prep.createReview((await this.auth.requireUser(auth)).id, body, op);
  }
  @Get('me/interview-reviews/:id')
  async getReview(@Headers('authorization') auth: string | undefined, @Param('id') id: string) {
    return this.prep.getReview((await this.auth.requireUser(auth)).id, id);
  }
  @Patch('me/interview-reviews/:id')
  async updateReview(@Headers('authorization') auth: string | undefined, @Param('id') id: string, @Headers('operation-id') op: string | undefined, @Headers('if-match') match: string | undefined, @Body() body: unknown) {
    return this.prep.updateReview((await this.auth.requireUser(auth)).id, id, body, op, match);
  }
  @Delete('me/interview-reviews/:id')
  async deleteReview(@Headers('authorization') auth: string | undefined, @Param('id') id: string, @Headers('operation-id') op: string | undefined, @Headers('if-match') match: string | undefined, @Body() body: unknown, @Res({ passthrough: true }) response: { status(code: number): void; setHeader(name: string, value: string): void }) {
    const result = await this.prep.deleteReview((await this.auth.requireUser(auth)).id, id, body, op, match);
    response.status(result.httpStatus);
    if (result.httpStatus === 202) response.setHeader('Location', `/v1/operations/${op}`);
    return result.body;
  }
  @Post('me/interview-reviews/:id/life-plan') @HttpCode(201)
  async addPlan(@Headers('authorization') auth: string | undefined, @Param('id') id: string, @Headers('operation-id') op: string | undefined, @Headers('if-match') match: string | undefined, @Body() body: unknown) {
    return this.prep.addReviewToPlan((await this.auth.requireUser(auth)).id, id, body, op, match);
  }
  @Delete('me/interview-reviews/:id/life-plan')
  async unlinkPlan(@Headers('authorization') auth: string | undefined, @Param('id') id: string, @Headers('operation-id') op: string | undefined, @Headers('if-match') match: string | undefined) {
    return this.prep.unlinkReviewPlan((await this.auth.requireUser(auth)).id, id, op, match);
  }

  @Get('me/career-stories')
  async listStories(@Headers('authorization') auth: string | undefined, @Query() query: Record<string, unknown>) {
    return this.prep.listStories((await this.auth.requireUser(auth)).id, query);
  }
  @Post('me/career-stories') @HttpCode(201)
  async createStory(@Headers('authorization') auth: string | undefined, @Headers('operation-id') op: string | undefined, @Body() body: unknown) {
    return this.prep.createStory((await this.auth.requireUser(auth)).id, body, op);
  }
  @Get('me/career-stories/:id')
  async getStory(@Headers('authorization') auth: string | undefined, @Param('id') id: string) {
    return this.prep.getStory((await this.auth.requireUser(auth)).id, id);
  }
  @Patch('me/career-stories/:id')
  async updateStory(@Headers('authorization') auth: string | undefined, @Param('id') id: string, @Headers('operation-id') op: string | undefined, @Headers('if-match') match: string | undefined, @Body() body: unknown) {
    return this.prep.updateStory((await this.auth.requireUser(auth)).id, id, body, op, match);
  }
  @Delete('me/career-stories/:id')
  async deleteStory(@Headers('authorization') auth: string | undefined, @Param('id') id: string, @Headers('operation-id') op: string | undefined, @Headers('if-match') match: string | undefined, @Res({ passthrough: true }) response: { status(code: number): void; setHeader(name: string, value: string): void }) {
    const result = await this.prep.deleteStory((await this.auth.requireUser(auth)).id, id, op, match);
    response.status(result.httpStatus);
    if (result.httpStatus === 202) response.setHeader('Location', `/v1/operations/${op}`);
    return result.body;
  }

  @Get('me/skill-goals')
  async listGoals(@Headers('authorization') auth: string | undefined, @Query() query: Record<string, unknown>) {
    return this.prep.listGoals((await this.auth.requireUser(auth)).id, query);
  }
  @Post('me/skill-goals') @HttpCode(201)
  async createGoal(@Headers('authorization') auth: string | undefined, @Headers('operation-id') op: string | undefined, @Body() body: unknown) {
    return this.prep.createGoal((await this.auth.requireUser(auth)).id, body, op);
  }
  @Get('me/skill-goals/:id')
  async getGoal(@Headers('authorization') auth: string | undefined, @Param('id') id: string) {
    return this.prep.getGoal((await this.auth.requireUser(auth)).id, id);
  }
  @Patch('me/skill-goals/:id')
  async updateGoal(@Headers('authorization') auth: string | undefined, @Param('id') id: string, @Headers('operation-id') op: string | undefined, @Headers('if-match') match: string | undefined, @Body() body: unknown) {
    return this.prep.updateGoal((await this.auth.requireUser(auth)).id, id, body, op, match);
  }
  @Delete('me/skill-goals/:id')
  async deleteGoal(@Headers('authorization') auth: string | undefined, @Param('id') id: string, @Headers('operation-id') op: string | undefined, @Headers('if-match') match: string | undefined, @Res({ passthrough: true }) response: { status(code: number): void; setHeader(name: string, value: string): void }) {
    const result = await this.prep.deleteGoal((await this.auth.requireUser(auth)).id, id, op, match);
    response.status(result.httpStatus);
    if (result.httpStatus === 202) response.setHeader('Location', `/v1/operations/${op}`);
    return result.body;
  }
  @Post('me/skill-goals/:id/completions')
  async completeGoal(@Headers('authorization') auth: string | undefined, @Param('id') id: string, @Headers('operation-id') op: string | undefined, @Headers('if-match') match: string | undefined) {
    return this.prep.completeGoal((await this.auth.requireUser(auth)).id, id, op, match);
  }
}
