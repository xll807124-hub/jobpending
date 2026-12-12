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
import { MoodEventKeys, recordMoodClear } from './mood-events';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const categories = new Set(['求职', '学习', '生活', '运动']);
const templates = new Set(['move', 'water', 'rest', 'outside']);
const habitIcons = new Set(['PlanFootprints', 'PlanDroplets', 'Moon', 'PlanSun', 'ToolHeart', 'Sprout', 'Coffee', 'Sparkles', 'BookOpen', 'Footprints']);
const moods = new Set(['happy', 'good', 'calm', 'low', 'tired']);
const planCols = `id,user_id,day::text AS day,title,category,done,to_char(time,'HH24:MI') AS time,important,interview_review_id,version,deleted_at,created_at,updated_at,to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_created_at`;
const habitCols = `id,user_id,title,goal,template_id,icon,last_checked_day::text AS last_checked_day,version,deleted_at,created_at,updated_at`;
function recentWindowStart(day = todayShanghai()): string {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() - 6);
  return date.toISOString().slice(0, 10);
}
function moodWindowStart(): string { return recentWindowStart(); }
function inMoodWindow(day: string): boolean { return day >= moodWindowStart() && day <= todayShanghai(); }
const moodCols = `user_id,day::text AS day,value,note,credit,version,created_at,updated_at`;

type OpRow = { method: string; path: string; request_hash: string; condition_version: number | null; status: string; result: unknown };
type PlanRow = Record<string, unknown> & { id: string; user_id: string; version: number; deleted_at: Date | null; cursor_created_at?: string; created_at: Date; updated_at: Date };
type HabitRow = Record<string, unknown> & { id: string; user_id: string; version: number; deleted_at: Date | null; last_checked_day: string | null; created_at: Date; updated_at: Date };
type MoodRow = { user_id: string; day: string; value: string | null; note: string | null; credit: string | null; version: number; created_at: Date; updated_at: Date };
type Cursor = { user_id: string; filter_hash: string; created_at: string; id: string };

function fail(code: string, message: string) { return { code, message }; }
function invalid(message: string): never { throw new UnprocessableEntityException(fail('VALIDATION_FAILED', message)); }
function notFound(): never { throw new NotFoundException(fail('RESOURCE_NOT_FOUND', 'Resource not found')); }
function featureDisabled(): never { throw new UnprocessableEntityException(fail('FEATURE_DISABLED', 'Feature is disabled')); }
function habitTitleConflict(existingId?: string): never {
  throw new ConflictException({ ...fail('HABIT_TITLE_CONFLICT', '已有同名习惯，请修改标题或查看已有习惯'), ...(existingId ? { existing_id: existingId } : {}) });
}
function mapHabitTitleConflict(error: unknown): never {
  if (error && typeof error === 'object' && 'code' in error && error.code === '23505' && 'constraint' in error && error.constraint === 'habits_user_active_title_unique') habitTitleConflict();
  throw error;
}
function mapPlanLimit(error: unknown): never {
  if (error && typeof error === 'object' && 'constraint' in error && error.constraint === 'life_plan_important_limit') {
    throw new ConflictException(fail('IMPORTANT_LIMIT_EXCEEDED', 'At most three important plans are allowed per day'));
  }
  throw error;
}
function todayShanghai(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
function validDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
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
function moodEnabled(): boolean {
  return process.env.CLOUD_MOOD_ENABLED === 'true';
}
function publicPlan(row: PlanRow): Record<string, unknown> {
  return {
    id: row.id,
    day: row.day,
    title: row.title,
    category: row.category,
    done: row.done,
    time: row.time ?? null,
    important: row.important,
    interview_review_id: row.interview_review_id ?? null,
    version: row.version,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  };
}
function publicHabit(row: HabitRow, recentCheckedDays: string[] = [], streakDays?: number): Record<string, unknown> {
  return {
    id: row.id,
    title: row.title,
    goal: row.goal ?? '',
    template_id: row.template_id ?? null,
    icon: row.icon,
    last_checked_day: row.last_checked_day,
    recent_checked_days: recentCheckedDays,
    ...(streakDays === undefined ? {} : { streak_days: streakDays }),
    version: row.version,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  };
}
function publicMood(day: string, row: MoodRow | null): Record<string, unknown> {
  if (!row || row.value === null) {
    return {
      day,
      value: null,
      note: '',
      credit: '',
      version: row?.version ?? 1,
      created_at: iso(row?.created_at),
      updated_at: iso(row?.updated_at),
    };
  }
  return {
    day: row.day,
    value: row.value,
    note: row.note ?? '',
    credit: row.credit ?? '',
    version: row.version,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  };
}
function cleanPlan(body: unknown): { day: string; title: string; category: string; done: boolean; time: string | null; important: boolean } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) invalid('Invalid life plan');
  const input = body as Record<string, unknown>;
  if (Object.keys(input).some(k => !['day', 'title', 'category', 'done', 'time', 'important'].includes(k))) invalid('Unknown life plan field');
  if (!validDate(input.day)) invalid('Invalid day');
  if (typeof input.title !== 'string') invalid('Invalid title');
  const title = input.title.trim();
  if (!title || [...title].length > 80) invalid('Invalid title');
  if (typeof input.category !== 'string' || !categories.has(input.category)) invalid('Invalid category');
  if (typeof input.done !== 'boolean') invalid('Invalid done');
  if (input.time !== undefined && input.time !== null && (typeof input.time !== 'string' || !/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(input.time))) invalid('Invalid time');
  if (input.important !== undefined && typeof input.important !== 'boolean') invalid('Invalid important');
  return { day: input.day, title, category: input.category, done: input.done, time: (input.time as string | null | undefined) ?? null, important: input.important === true };
}
function cleanHabit(body: unknown): { title: string; goal: string | null; template_id: string | null; icon?: string } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) invalid('Invalid habit');
  const input = body as Record<string, unknown>;
  if (Object.keys(input).some(k => !['title', 'goal', 'template_id', 'icon'].includes(k))) invalid('Unknown habit field');
  if (typeof input.title !== 'string') invalid('Invalid title');
  const title = input.title.trim();
  if (!title || [...title].length > 40) invalid('Invalid title');
  let goal: string | null = null;
  if ('goal' in input && input.goal !== null && input.goal !== undefined) {
    if (typeof input.goal !== 'string' || [...input.goal].length > 80) invalid('Invalid goal');
    goal = input.goal;
  }
  let template_id: string | null = null;
  if ('template_id' in input) {
    if (input.template_id !== null && (typeof input.template_id !== 'string' || !templates.has(input.template_id))) invalid('Invalid template_id');
    template_id = input.template_id as string | null;
  }
  if ('icon' in input && (typeof input.icon !== 'string' || !habitIcons.has(input.icon))) invalid('Invalid icon');
  return { title, goal, template_id, ...('icon' in input ? { icon: input.icon as string } : {}) };
}
function cleanMoodText(value: unknown, field: string, max: number): string {
  if (typeof value !== 'string') invalid(`Invalid ${field}`);
  if ([...value].length > max) invalid(`Invalid ${field}`);
  return value;
}
function cleanMood(body: unknown): { value: string; note: string | undefined; credit: string | undefined } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) invalid('Invalid mood');
  const input = body as Record<string, unknown>;
  if (Object.keys(input).some(k => !['value', 'note', 'credit'].includes(k))) invalid('Unknown mood field');
  if (typeof input.value !== 'string' || !moods.has(input.value)) invalid('Invalid mood value');
  const note = Object.prototype.hasOwnProperty.call(input, 'note') ? cleanMoodText(input.note, 'note', 2000) : undefined;
  const credit = Object.prototype.hasOwnProperty.call(input, 'credit') ? cleanMoodText(input.credit, 'credit', 1000) : undefined;
  return { value: input.value, note, credit };
}

@Injectable()
export class LifeService {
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

  async listPlans(userId: string, query: Record<string, unknown>): Promise<{ items: Record<string, unknown>[]; next_cursor: string | null }> {
    if (Object.keys(query).some(k => !['day', 'cursor', 'limit'].includes(k))) invalid('Unknown filter');
    const day = typeof query.day === 'string' ? query.day : undefined;
    if (day !== undefined && !validDate(day)) invalid('Invalid day');
    const limitText = typeof query.limit === 'string' ? query.limit : undefined;
    const limit = limitText === undefined ? 20 : Number(limitText);
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) invalid('Invalid limit');
    const filterHash = createHash('sha256').update(canonical({ day: day ?? null })).digest('hex');
    const cursorText = typeof query.cursor === 'string' ? query.cursor : undefined;
    const cursor = cursorText ? this.decode(cursorText, userId, filterHash) : null;
    const values: unknown[] = [userId];
    const where = ['user_id=$1', 'deleted_at IS NULL'];
    if (day) { values.push(day); where.push(`day=$${values.length}::date`); }
    if (cursor) { values.push(cursor.created_at, cursor.id); where.push(`(created_at,id)<($${values.length - 1}::timestamptz,$${values.length}::uuid)`); }
    values.push(limit + 1);
    const rows = await this.db.query<PlanRow>(
      `SELECT ${planCols} FROM life_plans WHERE ${where.join(' AND ')} ORDER BY created_at DESC, id DESC LIMIT $${values.length}`,
      values,
    );
    const items = rows.rows.slice(0, limit).map(publicPlan);
    const last = rows.rows[limit - 1];
    return {
      items,
      next_cursor: rows.rows.length > limit && last?.cursor_created_at
        ? this.encode({ user_id: userId, filter_hash: filterHash, created_at: last.cursor_created_at, id: last.id })
        : null,
    };
  }

  async createPlan(userId: string, body: unknown, operationId: string | undefined): Promise<Record<string, unknown>> {
    const opId = requireOp(operationId);
    const data = cleanPlan(body);
    const hash = createHash('sha256').update(canonical(data)).digest('hex');
    try { return await this.db.transaction(async client => {
      const replay = await this.reserve(client, userId, opId, 'POST', '/me/life-plans', hash, null);
      if (replay) return replay as Record<string, unknown>;
      const inserted = await client.query<PlanRow>(
        `INSERT INTO life_plans(user_id,day,title,category,done,time,important) VALUES($1,$2::date,$3,$4,$5,$6::time,$7) RETURNING ${planCols}`,
        [userId, data.day, data.title, data.category, data.done, data.time, data.important],
      );
      const result = publicPlan(inserted.rows[0]);
      await this.complete(client, userId, opId, result);
      return result;
    }); } catch (error) { mapPlanLimit(error); }
  }

  async updatePlan(userId: string, id: string, body: unknown, operationId: string | undefined, ifMatch: string | undefined): Promise<Record<string, unknown>> {
    if (!uuid.test(id)) notFound();
    const opId = requireOp(operationId);
    const version = parseVersion(ifMatch, true)!;
    const data = cleanPlan(body);
    const hash = createHash('sha256').update(canonical(data)).digest('hex');
    try { return await this.db.transaction(async client => {
      const replay = await this.reserve(client, userId, opId, 'PATCH', `/me/life-plans/${id}`, hash, version);
      if (replay) return replay as Record<string, unknown>;
      const current = await client.query<PlanRow>(`SELECT ${planCols} FROM life_plans WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL FOR UPDATE`, [id, userId]);
      if (!current.rowCount) notFound();
      if (current.rows[0].version !== version) throw new ConflictException({ ...fail('VERSION_CONFLICT', 'Life plan version changed'), current_version: current.rows[0].version });
      const updated = await client.query<PlanRow>(
        `UPDATE life_plans SET day=$3::date,title=$4,category=$5,done=$6,time=$7::time,important=$8,version=version+1,updated_at=now() WHERE id=$1 AND user_id=$2 RETURNING ${planCols}`,
        [id, userId, data.day, data.title, data.category, data.done, data.time, data.important],
      );
      const result = publicPlan(updated.rows[0]);
      await this.complete(client, userId, opId, result);
      return result;
    }); } catch (error) { mapPlanLimit(error); }
  }

  async deletePlan(userId: string, id: string, operationId: string | undefined, ifMatch: string | undefined): Promise<{ httpStatus: 200 | 202; body: Record<string, unknown> }> {
    if (!uuid.test(id)) notFound();
    return this.lifeData.softDelete({
      userId,
      resourceType: 'life_plan',
      resourceId: id,
      method: 'DELETE',
      path: `/me/life-plans/${id}`,
      operationId,
      ifMatch,
      loadForUpdate: async client => {
        const current = await client.query<PlanRow>(`SELECT ${planCols} FROM life_plans WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL FOR UPDATE`, [id, userId]);
        if (!current.rowCount) return null;
        return { version: current.rows[0].version, fingerprint: publicPlan(current.rows[0]) };
      },
      markDeleted: async client => {
        const updated = await client.query<{ version: number; deleted_at: Date }>(
          `UPDATE life_plans SET deleted_at=now(),version=version+1,updated_at=now() WHERE id=$1 AND user_id=$2 RETURNING version,deleted_at`,
          [id, userId],
        );
        return { version: updated.rows[0].version, deletedAt: updated.rows[0].deleted_at };
      },
    });
  }

  private async loadRecentChecks(habitIds: string[]): Promise<Map<string, string[]>> {
    const map = new Map<string, string[]>();
    if (!habitIds.length) return map;
    const from = recentWindowStart();
    const checks = await this.db.query<{ habit_id: string; day: string }>(
      `SELECT habit_id, day::text AS day FROM habit_checks
       WHERE habit_id = ANY($1::uuid[]) AND day >= $2::date
       ORDER BY day ASC`,
      [habitIds, from],
    );
    for (const row of checks.rows) {
      const list = map.get(row.habit_id) || [];
      list.push(row.day);
      map.set(row.habit_id, list);
    }
    return map;
  }

  private async loadHabitStreaks(habitIds: string[], client?: PoolClient): Promise<Map<string, number>> {
    const map = new Map<string, number>();
    if (!habitIds.length) return map;
    const today = todayShanghai();
    const previous = new Date(`${today}T12:00:00Z`);
    previous.setUTCDate(previous.getUTCDate() - 1);
    const sql = `WITH RECURSIVE last AS (
         SELECT DISTINCT ON (habit_id) habit_id,day FROM habit_checks
         WHERE habit_id = ANY($1::uuid[]) AND day IN ($2::date,$3::date)
         ORDER BY habit_id,day DESC
       ), streak AS (
         SELECT habit_id,day FROM last
         UNION ALL
         SELECT c.habit_id,c.day FROM habit_checks c JOIN streak s
           ON c.habit_id=s.habit_id AND c.day=s.day-1
       )
       SELECT habit_id,count(*)::int AS days FROM streak GROUP BY habit_id`;
    const args = [habitIds, today, previous.toISOString().slice(0, 10)];
    const rows = client
      ? await client.query<{ habit_id: string; days: number }>(sql, args)
      : await this.db.query<{ habit_id: string; days: number }>(sql, args);
    for (const row of rows.rows) map.set(row.habit_id, row.days);
    return map;
  }

  async listHabitChecks(userId: string, id: string, period: string | undefined, anchor: string | undefined): Promise<Record<string, unknown>> {
    if (!uuid.test(id)) notFound();
    if (period !== 'week' && period !== 'month') invalid('Invalid period');
    if (!validDate(anchor)) invalid('Invalid anchor');
    const habit = await this.db.query('SELECT 1 FROM habits WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL', [id, userId]);
    if (!habit.rowCount) notFound();
    const day = new Date(`${anchor}T12:00:00Z`);
    let from: string, to: string;
    if (period === 'week') {
      const monday = new Date(day);
      monday.setUTCDate(day.getUTCDate() - (day.getUTCDay() + 6) % 7);
      const sunday = new Date(monday);
      sunday.setUTCDate(monday.getUTCDate() + 6);
      from = monday.toISOString().slice(0, 10);
      to = sunday.toISOString().slice(0, 10);
    } else {
      from = `${anchor.slice(0, 7)}-01`;
      to = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
    }
    const checks = await this.db.query<{ day: string }>(
      `SELECT c.day::text AS day FROM habit_checks c JOIN habits h ON h.id=c.habit_id
       WHERE c.user_id=$1 AND c.habit_id=$2 AND h.user_id=$1 AND h.deleted_at IS NULL
         AND c.day BETWEEN $3::date AND $4::date ORDER BY c.day ASC`,
      [userId, id, from, to],
    );
    return { habit_id: id, period, from, to, checked_days: checks.rows.map(row => row.day) };
  }

  async listHabits(userId: string): Promise<{ items: Record<string, unknown>[] }> {
    const rows = await this.db.query<HabitRow>(
      `SELECT ${habitCols} FROM habits WHERE user_id=$1 AND deleted_at IS NULL ORDER BY created_at DESC, id DESC LIMIT 100`,
      [userId],
    );
    const recent = await this.loadRecentChecks(rows.rows.map(row => row.id));
    const streaks = await this.loadHabitStreaks(rows.rows.map(row => row.id));
    return { items: rows.rows.map(row => publicHabit(row, recent.get(row.id) || [], streaks.get(row.id) || 0)) };
  }

  async createHabit(userId: string, body: unknown, operationId: string | undefined): Promise<Record<string, unknown>> {
    const opId = requireOp(operationId);
    const data = cleanHabit(body);
    const hash = createHash('sha256').update(canonical(data)).digest('hex');
    try { return await this.db.transaction(async client => {
      const replay = await this.reserve(client, userId, opId, 'POST', '/me/habits', hash, null);
      if (replay) return replay as Record<string, unknown>;
      const existing = await client.query<{ id: string }>('SELECT id FROM habits WHERE user_id=$1 AND deleted_at IS NULL AND btrim(title)=$2 LIMIT 1', [userId, data.title]);
      if (existing.rowCount) habitTitleConflict(existing.rows[0].id);
      const count = await client.query<{ n: string }>('SELECT count(*)::text AS n FROM habits WHERE user_id=$1 AND deleted_at IS NULL', [userId]);
      if (Number(count.rows[0].n) >= 100) invalid('Habit limit is 100');
      const inserted = await client.query<HabitRow>(
        `INSERT INTO habits(user_id,title,goal,template_id,icon) VALUES($1,$2,$3,$4,$5) RETURNING ${habitCols}`,
        [userId, data.title, data.goal, data.template_id, data.icon ?? 'ToolHeart'],
      );
      const result = publicHabit(inserted.rows[0], [], 0);
      await this.complete(client, userId, opId, result);
      return result;
    }); } catch (error) { mapHabitTitleConflict(error); }
  }

  async updateHabit(userId: string, id: string, body: unknown, operationId: string | undefined, ifMatch: string | undefined): Promise<Record<string, unknown>> {
    if (!uuid.test(id)) notFound();
    const opId = requireOp(operationId);
    const version = parseVersion(ifMatch, true)!;
    const data = cleanHabit(body);
    const hash = createHash('sha256').update(canonical(data)).digest('hex');
    try { return await this.db.transaction(async client => {
      const replay = await this.reserve(client, userId, opId, 'PATCH', `/me/habits/${id}`, hash, version);
      if (replay) return replay as Record<string, unknown>;
      const current = await client.query<HabitRow>(`SELECT ${habitCols} FROM habits WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL FOR UPDATE`, [id, userId]);
      if (!current.rowCount) notFound();
      if (current.rows[0].version !== version) throw new ConflictException({ ...fail('VERSION_CONFLICT', 'Habit version changed'), current_version: current.rows[0].version });
      const existing = await client.query<{ id: string }>('SELECT id FROM habits WHERE user_id=$1 AND id<>$2 AND deleted_at IS NULL AND btrim(title)=$3 LIMIT 1', [userId, id, data.title]);
      if (existing.rowCount) habitTitleConflict(existing.rows[0].id);
      const updated = await client.query<HabitRow>(
        `UPDATE habits SET title=$3,goal=$4,template_id=$5,icon=COALESCE($6,icon),version=version+1,updated_at=now() WHERE id=$1 AND user_id=$2 RETURNING ${habitCols}`,
        [id, userId, data.title, data.goal, data.template_id, data.icon ?? null],
      );
      const recent = await client.query<{ day: string }>(
        `SELECT day::text AS day FROM habit_checks WHERE habit_id=$1 AND day >= $2::date ORDER BY day ASC`,
        [id, recentWindowStart()],
      );
      const streaks = await this.loadHabitStreaks([id], client);
      const result = publicHabit(updated.rows[0], recent.rows.map(row => row.day), streaks.get(id) || 0);
      await this.complete(client, userId, opId, result);
      return result;
    }); } catch (error) { mapHabitTitleConflict(error); }
  }

  async deleteHabit(userId: string, id: string, operationId: string | undefined, ifMatch: string | undefined): Promise<{ httpStatus: 200 | 202; body: Record<string, unknown> }> {
    if (!uuid.test(id)) notFound();
    return this.lifeData.softDelete({
      userId,
      resourceType: 'habit',
      resourceId: id,
      method: 'DELETE',
      path: `/me/habits/${id}`,
      operationId,
      ifMatch,
      loadForUpdate: async client => {
        const current = await client.query<HabitRow>(`SELECT ${habitCols} FROM habits WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL FOR UPDATE`, [id, userId]);
        if (!current.rowCount) return null;
        const recent = await client.query<{ day: string }>(
          `SELECT day::text AS day FROM habit_checks WHERE habit_id=$1 AND day >= $2::date ORDER BY day ASC`,
          [id, recentWindowStart()],
        );
        return { version: current.rows[0].version, fingerprint: publicHabit(current.rows[0], recent.rows.map(row => row.day)) };
      },
      markDeleted: async client => {
        const updated = await client.query<{ version: number; deleted_at: Date }>(
          `UPDATE habits SET deleted_at=now(),version=version+1,updated_at=now() WHERE id=$1 AND user_id=$2 RETURNING version,deleted_at`,
          [id, userId],
        );
        return { version: updated.rows[0].version, deletedAt: updated.rows[0].deleted_at };
      },
    });
  }

  async cleanupExpiredMoods(): Promise<{ cleared: number }> {
    return { cleared: 0 };
  }

  async checkHabit(userId: string, id: string, day: string, operationId: string | undefined, ifMatch: string | undefined, check: boolean): Promise<Record<string, unknown>> {
    if (!uuid.test(id)) notFound();
    if (!validDate(day)) invalid('Invalid day');
    if (day !== todayShanghai()) invalid('Only Asia/Shanghai today may be checked');
    const opId = requireOp(operationId);
    const version = parseVersion(ifMatch, true)!;
    const method = check ? 'PUT' : 'DELETE';
    const path = `/me/habits/${id}/checks/${day}`;
    const hash = createHash('sha256').update(canonical({ day, check })).digest('hex');
    return this.db.transaction(async client => {
      const replay = await this.reserve(client, userId, opId, method, path, hash, version);
      if (replay) return replay as Record<string, unknown>;
      const current = await client.query<HabitRow>(`SELECT ${habitCols} FROM habits WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL FOR UPDATE`, [id, userId]);
      if (!current.rowCount) notFound();
      if (current.rows[0].version !== version) throw new ConflictException({ ...fail('VERSION_CONFLICT', 'Habit version changed'), current_version: current.rows[0].version });
      if (check) {
        await client.query(
          `INSERT INTO habit_checks(habit_id, user_id, day) VALUES($1,$2,$3::date) ON CONFLICT DO NOTHING`,
          [id, userId, day],
        );
      } else {
        await client.query(`DELETE FROM habit_checks WHERE habit_id=$1 AND day=$2::date`, [id, day]);
      }
      const maxDay = await client.query<{ day: string | null }>(
        `SELECT max(day)::text AS day FROM habit_checks WHERE habit_id=$1`,
        [id],
      );
      const nextDay = maxDay.rows[0]?.day ?? null;
      const updated = await client.query<HabitRow>(
        `UPDATE habits SET last_checked_day=$3::date,version=version+1,updated_at=now() WHERE id=$1 AND user_id=$2 RETURNING ${habitCols}`,
        [id, userId, nextDay],
      );
      const recent = await client.query<{ day: string }>(
        `SELECT day::text AS day FROM habit_checks WHERE habit_id=$1 AND day >= $2::date ORDER BY day ASC`,
        [id, recentWindowStart(day)],
      );
      const streaks = await this.loadHabitStreaks([id], client);
      const result = publicHabit(updated.rows[0], recent.rows.map(row => row.day), streaks.get(id) || 0);
      await this.complete(client, userId, opId, result);
      return result;
    });
  }

  async listMoods(userId: string, from?: string, to?: string): Promise<Record<string, unknown>> {
    const start = moodWindowStart();
    const end = todayShanghai();
    const first = from ?? start;
    const last = to ?? end;
    if (!validDate(first) || !validDate(last) || first < start || last > end || first > last) invalid('Invalid mood date range');
    const found = await this.db.query<MoodRow>(
      `SELECT ${moodCols} FROM moods WHERE user_id=$1 AND day BETWEEN $2::date AND $3::date AND value IS NOT NULL ORDER BY day ASC`,
      [userId, first, last],
    );
    const yesterday = new Date(`${end}T12:00:00Z`);
    yesterday.setUTCDate(yesterday.getUTCDate() - 1);
    const streak = await this.db.query<{ days: number }>(
      `WITH RECURSIVE last AS (
         SELECT day FROM moods WHERE user_id=$1 AND value IS NOT NULL
           AND day IN ($2::date,$3::date) ORDER BY day DESC LIMIT 1
       ), chain AS (
         SELECT day FROM last UNION ALL
         SELECT m.day FROM moods m JOIN chain c ON m.day=c.day-1
           WHERE m.user_id=$1 AND m.value IS NOT NULL
       ) SELECT count(*)::int AS days FROM chain`,
      [userId, end, yesterday.toISOString().slice(0, 10)],
    );
    return { from: first, to: last, streak_days: streak.rows[0].days, items: found.rows.map(row => publicMood(row.day, row)) };
  }

  async listMoodCalendar(userId: string, period: string | undefined, anchor: string | undefined): Promise<Record<string, unknown>> {
    if (period !== 'week' && period !== 'month') invalid('Invalid period');
    if (!validDate(anchor)) invalid('Invalid anchor');
    const day = new Date(`${anchor}T12:00:00Z`);
    let from: string, to: string;
    if (period === 'week') {
      const monday = new Date(day);
      monday.setUTCDate(day.getUTCDate() - (day.getUTCDay() + 6) % 7);
      const sunday = new Date(monday);
      sunday.setUTCDate(monday.getUTCDate() + 6);
      from = monday.toISOString().slice(0, 10);
      to = sunday.toISOString().slice(0, 10);
    } else {
      from = `${anchor.slice(0, 7)}-01`;
      to = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
    }
    const found = await this.db.query<{ day: string; value: string }>(
      'SELECT day::text AS day,value FROM moods WHERE user_id=$1 AND day BETWEEN $2::date AND $3::date AND value IS NOT NULL ORDER BY day ASC',
      [userId, from, to],
    );
    return { period, from, to, items: found.rows };
  }

  async getMood(userId: string, day: string): Promise<Record<string, unknown>> {
    if (!validDate(day)) invalid('Invalid day');
    const found = await this.db.query<MoodRow>(`SELECT ${moodCols} FROM moods WHERE user_id=$1 AND day=$2::date`, [userId, day]);
    return publicMood(day, found.rows[0] || null);
  }

  async setMood(userId: string, day: string, body: unknown, operationId: string | undefined, ifMatch: string | undefined): Promise<Record<string, unknown>> {
    if (!moodEnabled()) featureDisabled();
    if (!validDate(day)) invalid('Invalid day');
    if (!inMoodWindow(day)) invalid('Mood day is outside the seven-day window');
    const opId = requireOp(operationId);
    const mood = cleanMood(body);
    const versionHeader = parseVersion(ifMatch, false);
    const hash = createHash('sha256').update(canonical({
      value: mood.value,
      ...(mood.note !== undefined ? { note: mood.note } : {}),
      ...(mood.credit !== undefined ? { credit: mood.credit } : {}),
    })).digest('hex');
    return this.db.transaction(async client => {
      const replay = await this.reserve(client, userId, opId, 'PUT', `/me/moods/${day}`, hash, versionHeader);
      if (replay) return replay as Record<string, unknown>;
      const current = await client.query<MoodRow>(`SELECT ${moodCols} FROM moods WHERE user_id=$1 AND day=$2::date FOR UPDATE`, [userId, day]);
      if (!current.rowCount) {
        if (versionHeader !== null) throw new ConflictException({ ...fail('VERSION_CONFLICT', 'Mood version changed'), current_version: 1 });
        const inserted = await client.query<MoodRow>(
          `INSERT INTO moods(user_id,day,value,note,credit) VALUES($1,$2::date,$3,$4,$5) RETURNING ${moodCols}`,
          [userId, day, mood.value, mood.note ?? '', mood.credit ?? ''],
        );
        const result = publicMood(day, inserted.rows[0]);
        await this.complete(client, userId, opId, result);
        return result;
      }
      const row = current.rows[0];
      if (versionHeader === null) invalid('If-Match required when mood exists');
      if (row.version !== versionHeader) throw new ConflictException({ ...fail('VERSION_CONFLICT', 'Mood version changed'), current_version: row.version });
      const nextNote = mood.note !== undefined ? mood.note : (row.note ?? '');
      const nextCredit = mood.credit !== undefined ? mood.credit : (row.credit ?? '');
      const updated = await client.query<MoodRow>(
        `UPDATE moods SET value=$3,note=$4,credit=$5,version=version+1,updated_at=now() WHERE user_id=$1 AND day=$2::date RETURNING ${moodCols}`,
        [userId, day, mood.value, nextNote, nextCredit],
      );
      const result = publicMood(day, updated.rows[0]);
      await this.complete(client, userId, opId, result);
      return result;
    });
  }

  async clearMood(userId: string, day: string, operationId: string | undefined, ifMatch: string | undefined): Promise<Record<string, unknown>> {
    if (!moodEnabled()) featureDisabled();
    if (!validDate(day)) invalid('Invalid day');
    if (!inMoodWindow(day)) invalid('Mood day is outside the seven-day window');
    const opId = requireOp(operationId);
    const version = parseVersion(ifMatch, true)!;
    const hash = createHash('sha256').update(canonical({ clear: true })).digest('hex');
    return this.db.transaction(async client => {
      const replay = await this.reserve(client, userId, opId, 'DELETE', `/me/moods/${day}`, hash, version);
      if (replay) return replay as Record<string, unknown>;
      const current = await client.query<MoodRow>(`SELECT ${moodCols} FROM moods WHERE user_id=$1 AND day=$2::date FOR UPDATE`, [userId, day]);
      if (!current.rowCount || current.rows[0].value === null) notFound();
      if (current.rows[0].version !== version) throw new ConflictException({ ...fail('VERSION_CONFLICT', 'Mood version changed'), current_version: current.rows[0].version });
      const updated = await client.query<MoodRow>(
        `UPDATE moods SET value=NULL,note='',credit='',version=version+1,updated_at=now() WHERE user_id=$1 AND day=$2::date RETURNING ${moodCols}`,
        [userId, day],
      );
      const result = publicMood(day, updated.rows[0]);
      await recordMoodClear(client, new MoodEventKeys(), userId, day, updated.rows[0].version, opId);
      await this.complete(client, userId, opId, result);
      return result;
    });
  }
}

@Controller()
export class LifeController {
  constructor(private readonly life: LifeService, private readonly auth: AuthService) {}

  @Get('me/moods')
  async listMoods(@Headers('authorization') authorization: string | undefined, @Query('from') from?: string, @Query('to') to?: string) {
    const user = await this.auth.requireUser(authorization);
    return this.life.listMoods(user.id, from, to);
  }

  @Get('me/moods/calendar')
  async listMoodCalendar(@Headers('authorization') authorization: string | undefined, @Query('period') period?: string, @Query('anchor') anchor?: string) {
    const user = await this.auth.requireUser(authorization);
    return this.life.listMoodCalendar(user.id, period, anchor);
  }

  @Get('me/life-plans')
  async listPlans(@Headers('authorization') authorization: string | undefined, @Query() query: Record<string, unknown>) {
    const user = await this.auth.requireUser(authorization);
    return this.life.listPlans(user.id, query);
  }

  @Post('me/life-plans')
  @HttpCode(201)
  async createPlan(
    @Headers('authorization') authorization: string | undefined,
    @Headers('operation-id') operationId: string | undefined,
    @Body() body: unknown,
  ) {
    const user = await this.auth.requireUser(authorization);
    return this.life.createPlan(user.id, body, operationId);
  }

  @Patch('me/life-plans/:id')
  async updatePlan(
    @Headers('authorization') authorization: string | undefined,
    @Param('id') id: string,
    @Headers('operation-id') operationId: string | undefined,
    @Headers('if-match') ifMatch: string | undefined,
    @Body() body: unknown,
  ) {
    const user = await this.auth.requireUser(authorization);
    return this.life.updatePlan(user.id, id, body, operationId, ifMatch);
  }

  @Delete('me/life-plans/:id')
  async deletePlan(
    @Headers('authorization') authorization: string | undefined,
    @Param('id') id: string,
    @Headers('operation-id') operationId: string | undefined,
    @Headers('if-match') ifMatch: string | undefined,
    @Res({ passthrough: true }) response: { status(code: number): void; setHeader(name: string, value: string): void },
  ) {
    const user = await this.auth.requireUser(authorization);
    const result = await this.life.deletePlan(user.id, id, operationId, ifMatch);
    response.status(result.httpStatus);
    if (result.httpStatus === 202) response.setHeader('Location', `/v1/operations/${operationId}`);
    return result.body;
  }

  @Get('me/habits')
  async listHabits(@Headers('authorization') authorization: string | undefined) {
    const user = await this.auth.requireUser(authorization);
    return this.life.listHabits(user.id);
  }

  @Post('me/habits')
  @HttpCode(201)
  async createHabit(
    @Headers('authorization') authorization: string | undefined,
    @Headers('operation-id') operationId: string | undefined,
    @Body() body: unknown,
  ) {
    const user = await this.auth.requireUser(authorization);
    return this.life.createHabit(user.id, body, operationId);
  }

  @Patch('me/habits/:id')
  async updateHabit(
    @Headers('authorization') authorization: string | undefined,
    @Param('id') id: string,
    @Headers('operation-id') operationId: string | undefined,
    @Headers('if-match') ifMatch: string | undefined,
    @Body() body: unknown,
  ) {
    const user = await this.auth.requireUser(authorization);
    return this.life.updateHabit(user.id, id, body, operationId, ifMatch);
  }

  @Delete('me/habits/:id')
  async deleteHabit(
    @Headers('authorization') authorization: string | undefined,
    @Param('id') id: string,
    @Headers('operation-id') operationId: string | undefined,
    @Headers('if-match') ifMatch: string | undefined,
    @Res({ passthrough: true }) response: { status(code: number): void; setHeader(name: string, value: string): void },
  ) {
    const user = await this.auth.requireUser(authorization);
    const result = await this.life.deleteHabit(user.id, id, operationId, ifMatch);
    response.status(result.httpStatus);
    if (result.httpStatus === 202) response.setHeader('Location', `/v1/operations/${operationId}`);
    return result.body;
  }

  @Get('me/habits/:id/checks')
  async listHabitChecks(
    @Headers('authorization') authorization: string | undefined,
    @Param('id') id: string,
    @Query('period') period: string | undefined,
    @Query('anchor') anchor: string | undefined,
  ) {
    const user = await this.auth.requireUser(authorization);
    return this.life.listHabitChecks(user.id, id, period, anchor);
  }

  @Put('me/habits/:id/checks/:day')
  async checkHabit(
    @Headers('authorization') authorization: string | undefined,
    @Param('id') id: string,
    @Param('day') day: string,
    @Headers('operation-id') operationId: string | undefined,
    @Headers('if-match') ifMatch: string | undefined,
  ) {
    const user = await this.auth.requireUser(authorization);
    return this.life.checkHabit(user.id, id, day, operationId, ifMatch, true);
  }

  @Delete('me/habits/:id/checks/:day')
  async uncheckHabit(
    @Headers('authorization') authorization: string | undefined,
    @Param('id') id: string,
    @Param('day') day: string,
    @Headers('operation-id') operationId: string | undefined,
    @Headers('if-match') ifMatch: string | undefined,
  ) {
    const user = await this.auth.requireUser(authorization);
    return this.life.checkHabit(user.id, id, day, operationId, ifMatch, false);
  }

  @Get('me/moods/:day')
  async getMood(@Headers('authorization') authorization: string | undefined, @Param('day') day: string) {
    const user = await this.auth.requireUser(authorization);
    return this.life.getMood(user.id, day);
  }

  @Put('me/moods/:day')
  async setMood(
    @Headers('authorization') authorization: string | undefined,
    @Param('day') day: string,
    @Headers('operation-id') operationId: string | undefined,
    @Headers('if-match') ifMatch: string | undefined,
    @Body() body: unknown,
  ) {
    const user = await this.auth.requireUser(authorization);
    return this.life.setMood(user.id, day, body, operationId, ifMatch);
  }

  @Delete('me/moods/:day')
  async clearMood(
    @Headers('authorization') authorization: string | undefined,
    @Param('day') day: string,
    @Headers('operation-id') operationId: string | undefined,
    @Headers('if-match') ifMatch: string | undefined,
  ) {
    const user = await this.auth.requireUser(authorization);
    return this.life.clearMood(user.id, day, operationId, ifMatch);
  }
}
