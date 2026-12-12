'use strict';
const assert = require('node:assert/strict');
const { randomBytes, randomUUID, createHmac } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { Client } = require('pg');

for (const line of readFileSync(path.join(__dirname, '..', '.env.test'), 'utf8').split(/\r?\n/)) {
  const match = line.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
  if (match) process.env[match[1]] ||= match[2].replace(/^['"]|['"]$/g, '');
}
process.env.NODE_ENV = 'test';

async function main() {
  const target = new URL(process.env.DATABASE_URL);
  assert.ok(['127.0.0.1', 'localhost'].includes(target.hostname));
  assert.equal(target.pathname, '/gap_test', 'QA only runs against the existing gap_test database');
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  let app, sessions = [];
  try {
    const users = await client.query("SELECT id,test_identity FROM users WHERE test_identity IN ('test_a','test_b') ORDER BY test_identity");
    assert.equal(users.rowCount, 2, 'test_a and test_b are required');
    const a = users.rows[0].id, b = users.rows[1].id;
    const migrations = await client.query("SELECT name FROM schema_migrations WHERE name IN ('033_daily_reminder_plan_binding','034_action_calendar')");
    assert.equal(migrations.rowCount, 2);
    const index = await client.query("SELECT to_regclass('actions_calendar_user_due_idx') AS name");
    assert.ok(index.rows[0].name);
    console.log('existing database: 033/034 registered, calendar index present');

    await client.query('BEGIN');
    try {
      const { ActionService } = require('../dist/actions');
      const qaDb = { transaction: work => work({
        query: (sql, values) => String(sql).startsWith('SET TRANSACTION')
          ? Promise.resolve({ rows: [], rowCount: 0 })
          : client.query(sql, values),
      }) };
      const service = new ActionService(qaDb);
      const card = async user => (await client.query("INSERT INTO cards(user_id,title,source,discovered_on) VALUES($1,'HC03 QA 临时卡','HC03 QA','2099-12-01') RETURNING id", [user])).rows[0].id;
      const action = async (user, cardId, status, due) => (await client.query(`INSERT INTO actions(user_id,card_id,content,due_on,status,completed_at,ended_at)
        VALUES($1,$2,$3,$4,$5,CASE WHEN $5='completed' THEN now() END,CASE WHEN $5='ended' THEN now() END) RETURNING id`, [user, cardId, `HC03 ${status}`, due, status])).rows[0].id;
      const pendingCard = await card(a), completedCard = await card(a), endedCard = await card(a);
      const pendingId = await action(a, pendingCard, 'pending', '2099-12-10');
      const completedId = await action(a, completedCard, 'completed', '2099-12-11');
      const endedId = await action(a, endedCard, 'ended', '2099-12-12');
      const read = (user, from = '2099-12-10', to = '2099-12-12', limit = '50', offset = '0') => service.calendar(user, from, to, limit, offset);
      let result = await read(a);
      assert.deepEqual(result.dates, ['2099-12-10', '2099-12-11', '2099-12-12']);
      assert.deepEqual(new Set(result.items.map(row => row.id)), new Set([pendingId, completedId, endedId]));
      assert.equal((await read(b)).items.length, 0);
      await client.query("UPDATE actions SET due_on='2099-12-13' WHERE id=$1", [pendingId]);
      assert.ok(!(await read(a)).dates.includes('2099-12-10'));
      assert.ok((await read(a, '2099-12-13', '2099-12-13')).dates.includes('2099-12-13'));
      await client.query('UPDATE cards SET deleted_at=now() WHERE id=$1', [completedCard]);
      assert.ok(!(await read(a)).items.some(row => row.id === completedId));
      await client.query('UPDATE cards SET deleted_at=NULL WHERE id=$1', [completedCard]);
      assert.ok((await read(a)).items.some(row => row.id === completedId));
      const quarantine = randomUUID();
      await client.query("INSERT INTO recovery_quarantines(user_id,card_id,case_id,reason) VALUES($1,$2,$3,'HC03 QA')", [a, endedCard, quarantine]);
      assert.ok(!(await read(a)).items.some(row => row.id === endedId));
      await client.query('DELETE FROM recovery_quarantines WHERE user_id=$1 AND card_id=$2 AND case_id=$3', [a, endedCard, quarantine]);
      assert.ok((await read(a)).items.some(row => row.id === endedId));
      await action(b, completedCard, 'completed', '2099-12-11');
      assert.equal((await read(b)).items.length, 0, 'mismatched action/card owner must stay hidden');
      assert.ok((await read(a)).items.every(row => row.content !== 'HC03 completed' || row.id === completedId));

      const manyCard = await card(a);
      const many = await client.query(`INSERT INTO actions(user_id,card_id,content,due_on,status,completed_at)
        SELECT $1,$2,'HC03 page '||n,CASE WHEN n=101 THEN '2100-01-01'::date ELSE '2099-12-31'::date END,'completed',now()
        FROM generate_series(1,101) n RETURNING id`, [a, manyCard]);
      const first = await read(a, '2099-12-31', '2100-01-01', '50', '0');
      const second = await read(a, '2099-12-31', '2100-01-01', '50', '50');
      const last = await read(a, '2099-12-31', '2100-01-01', '50', '100');
      assert.deepEqual(first.dates, ['2099-12-31', '2100-01-01']);
      assert.equal(first.items.length, 50); assert.equal(second.items.length, 50); assert.equal(last.items.length, 1);
      assert.equal(last.has_more, false);
      assert.deepEqual(new Set([...first.items, ...second.items, ...last.items].map(row => row.id)), new Set(many.rows.map(row => row.id)));
      assert.equal((await read(b, '2099-12-31', '2100-01-01')).items.length, 0);
      await assert.rejects(read(a, '0000-01-01', '0000-01-01'));
      await assert.rejects(read(a, '2099-12-10', '2099-12-12', '50', '1e2'));
      console.log('rollback transaction: statuses, reschedule, delete/restore visibility, quarantine, owner mismatch, cross-year 101 rows passed');
    } finally { await client.query('ROLLBACK'); }

    const { NestFactory } = require('@nestjs/core');
    const { AppModule } = require('../dist/module');
    app = await NestFactory.create(AppModule, { logger: false });
    app.setGlobalPrefix('v1');
    await app.listen(0, '127.0.0.1');
    const base = `http://127.0.0.1:${app.getHttpServer().address().port}/v1`;
    for (const user of [a, b]) {
      const token = randomBytes(32).toString('base64url');
      const hash = createHmac('sha256', process.env.SESSION_HMAC_SECRET).update(token).digest('hex');
      await client.query("INSERT INTO sessions(user_id,token_hash,expires_at) VALUES($1,$2,now()+interval '10 minutes')", [user, hash]);
      sessions.push(hash);
      if (user === a) var tokenA = token; else var tokenB = token;
    }
    const endpoint = '/actions/calendar?from=2099-12-10&to=2099-12-12';
    assert.equal((await fetch(base + endpoint)).status, 401);
    const request = token => fetch(base + endpoint, { headers: { authorization: `Bearer ${token}` } });
    assert.equal((await request(tokenA)).status, 200);
    assert.equal((await request(tokenB)).status, 200);
    const invalid = await fetch(base + '/actions/calendar?from=0000-01-01&to=0000-01-01', { headers: { authorization: `Bearer ${tokenA}` } });
    assert.equal(invalid.status, 422);
    console.log('fresh Nest HTTP: real temporary sessions, 401/200/422 passed');
  } finally {
    if (app) await app.close();
    if (sessions.length) await client.query('DELETE FROM sessions WHERE token_hash=ANY($1)', [sessions]);
    await client.end();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
