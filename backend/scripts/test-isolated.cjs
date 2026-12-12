const { Client } = require('pg');
const { spawnSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const allSuites = fs.readdirSync(path.join(root, 'test'))
  .filter(name => name.endsWith('.spec.ts'))
  .sort();
const requested = process.argv.slice(2);
const suites = requested.length ? allSuites.filter(name => requested.includes(name)) : allSuites;
if (!suites.length || requested.some(name => !allSuites.includes(name))) throw new Error('Unknown test suite');
const required = ['DATABASE_URL', 'EVENT_DATABASE_URL', 'TEST_SESSION_SECRET', 'SESSION_HMAC_SECRET', 'CURSOR_SIGNING_SECRET', 'EXPORT_DOWNLOAD_SECRET', 'EVENT_HMAC_ACTIVE_VERSION', 'EVENT_HMAC_KEYS'];
const missing = required.filter(name => !process.env[name]);
if (missing.length) throw new Error(`Missing test environment variables: ${missing.join(', ')}`);
if (process.env.NODE_ENV !== 'test') throw new Error('NODE_ENV=test is required');

const mainBase = new URL(process.env.DATABASE_URL);
const eventBase = new URL(process.env.EVENT_DATABASE_URL);
for (const url of [mainBase, eventBase]) {
  if (!['127.0.0.1', 'localhost', '::1'].includes(url.hostname)) throw new Error('Isolated tests require loopback PostgreSQL');
}
if (mainBase.href === eventBase.href) throw new Error('Main and event databases must differ');

const jestBin = require.resolve('jest/bin/jest');
const runId = randomBytes(4).toString('hex');
function quoted(name) { if (!/^gap_it_[a-z0-9_]+$/.test(name)) throw new Error('Unsafe test database name'); return `"${name}"`; }
function childUrl(base, name) { const url = new URL(base); url.pathname = `/${name}`; return url.toString(); }
function run(label, args, env) {
  const result = spawnSync(process.execPath, args, { cwd: root, env, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  if (result.status !== 0) {
    process.stderr.write(`${label} failed\n${result.stdout || ''}${result.stderr || ''}`);
    throw new Error(`${label} exited ${result.status ?? result.error?.code ?? 'unknown'}`);
  }
  return `${result.stdout || ''}${result.stderr || ''}`;
}

async function main() {
  let passedSuites = 0;
  let passedTests = 0;
  const failures = new Set();
  for (const [index, suite] of suites.entries()) {
    const suffix = `${runId}_${String(index + 1).padStart(2, '0')}`;
    const mainName = `gap_it_${suffix}_m`;
    const eventName = `gap_it_${suffix}_e`;
    const mainAdmin = new Client({ connectionString: mainBase.toString() });
    const eventAdmin = new Client({ connectionString: eventBase.toString() });
    let mainCreated = false;
    let eventCreated = false;
    try {
      await mainAdmin.connect();
      await eventAdmin.connect();
      await mainAdmin.query(`CREATE DATABASE ${quoted(mainName)} TEMPLATE template0`);
      mainCreated = true;
      await eventAdmin.query(`CREATE DATABASE ${quoted(eventName)} TEMPLATE template0`);
      eventCreated = true;
      const env = {
        ...process.env,
        DATABASE_URL: childUrl(mainBase, mainName),
        EVENT_DATABASE_URL: childUrl(eventBase, eventName),
        WECHAT_APP_ID: 'local-mock-appid',
        WECHAT_APP_SECRET: 'local-mock-secret-not-for-production',
        DELETE_PRODUCTION_ENABLED: 'false',
        CLEANUP_PRODUCTION_ENABLED: 'false',
      };
      delete env.WECHAT_CODE_EXCHANGE_URL;
      run('main migration', [path.join(root, 'scripts', 'migrate.cjs'), 'up'], env);
      run('event migration', [path.join(root, 'scripts', 'migrate-event.cjs'), 'up'], env);
      const output = run(suite, [jestBin, '--runInBand', '--forceExit', '--silent', '--testTimeout=15000', '--runTestsByPath', path.join(root, 'test', suite)], env);
      const match = output.match(/Tests:\s+(\d+) passed/);
      const skippedOnly = /Test Suites:\s+\d+ skipped/.test(output) && !/\d+ failed/.test(output);
      if (!match && !skippedOnly) throw new Error(`${suite} did not report passed assertions`);
      const passed = match ? Number(match[1]) : 0;
      passedSuites++;
      passedTests += passed;
      process.stdout.write(skippedOnly && !match ? `SKIP ${suite}\n` : `PASS ${suite} (${passed} tests)\n`);
    } catch (error) {
      failures.add(suite);
      process.stderr.write(`FAIL ${suite}: ${error.message}\n`);
    } finally {
      for (const [client, name, created] of [[eventAdmin, eventName, eventCreated], [mainAdmin, mainName, mainCreated]]) {
        if (!created) continue;
        try { await client.query(`DROP DATABASE ${quoted(name)} WITH (FORCE)`); }
        catch (error) {
          failures.add(suite);
          process.stderr.write(`FAIL ${suite}: temporary database cleanup failed (${error.constructor.name})\n`);
        }
      }
      await eventAdmin.end().catch(() => {});
      await mainAdmin.end().catch(() => {});
    }
  }
  process.stdout.write(`Isolated total: ${passedSuites}/${suites.length} suites, ${passedTests} passed tests, ${failures.size} failed suites\n`);
  if (failures.size) process.exitCode = 1;
}
main().catch(error => { process.stderr.write(`Isolated runner failed: ${error.message}\n`); process.exitCode = 1; });
