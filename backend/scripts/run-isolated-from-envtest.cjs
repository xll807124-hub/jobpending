'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const envPath = path.join(root, '.env.test');
if (!fs.existsSync(envPath)) {
  console.error('Missing .env.test');
  process.exit(1);
}

for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('#')) continue;
  const i = trimmed.indexOf('=');
  if (i < 1) continue;
  const key = trimmed.slice(0, i).trim();
  let value = trimmed.slice(i + 1);
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    value = value.slice(1, -1);
  }
  if (!Object.prototype.hasOwnProperty.call(process.env, key) || !process.env[key]) {
    process.env[key] = value;
  }
}
process.env.NODE_ENV = 'test';

const required = [
  'DATABASE_URL',
  'EVENT_DATABASE_URL',
  'TEST_SESSION_SECRET',
  'SESSION_HMAC_SECRET',
  'CURSOR_SIGNING_SECRET',
  'EXPORT_DOWNLOAD_SECRET',
  'EVENT_HMAC_ACTIVE_VERSION',
  'EVENT_HMAC_KEYS',
];
const missing = required.filter((name) => !process.env[name]);
if (missing.length) {
  console.error(`Missing: ${missing.join(', ')}`);
  process.exit(1);
}

console.log('ENV_LOADED');
const result = spawnSync(process.execPath, [path.join(root, 'scripts', 'test-isolated.cjs'), ...process.argv.slice(2)], {
  cwd: root,
  env: process.env,
  stdio: 'inherit',
});
process.exit(result.status ?? 1);
