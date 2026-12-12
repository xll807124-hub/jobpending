'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('pg');
const crypto = require('node:crypto');

const root = path.join(__dirname, '..');

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return;
  for (const line of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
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
    if (!process.env[key]) process.env[key] = value;
  }
}

loadEnvFile(path.join(root, '.env'));
loadEnvFile(path.join(root, '.env.test'));

async function qa02() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL missing for QA-02');
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    const users = await client.query(
      `SELECT COUNT(*)::int AS n,
              COUNT(DISTINCT wechat_openid)::int AS distinct_openid
       FROM users
       WHERE wechat_openid IS NOT NULL AND length(trim(wechat_openid)) > 0`,
    );
    const sessions = await client.query(
      `SELECT COUNT(*)::int AS n,
              COUNT(*) FILTER (WHERE expires_at > now())::int AS valid_n,
              COUNT(*) FILTER (
                WHERE token_hash IS NULL
                   OR token_hash !~ '^[0-9a-f]{64}$'
              )::int AS bad_hash
       FROM sessions`,
    );
    const cols = await client.query(
      `SELECT COUNT(*)::int AS n
       FROM information_schema.columns
       WHERE table_schema = 'public' AND column_name = 'session_key'`,
    );
    return {
      wechat_users: users.rows[0].n,
      distinct_openid: users.rows[0].distinct_openid,
      sessions: sessions.rows[0].n,
      valid_sessions: sessions.rows[0].valid_n,
      bad_token_hash: sessions.rows[0].bad_hash,
      session_key_columns: cols.rows[0].n,
    };
  } finally {
    await client.end();
  }
}

function scanTree(dir) {
  const secrets = [
    process.env.WECHAT_APP_SECRET,
    process.env.SESSION_HMAC_SECRET,
    process.env.TEST_SESSION_SECRET,
  ].filter((s) => typeof s === 'string' && s.length >= 8);
  let files = 0;
  let hits = 0;
  function walk(p) {
    if (!fs.existsSync(p)) return;
    for (const ent of fs.readdirSync(p, { withFileTypes: true })) {
      const full = path.join(p, ent.name);
      if (ent.isDirectory()) {
        if (ent.name === 'node_modules' || ent.name === '.git') continue;
        walk(full);
        continue;
      }
      files += 1;
      let buf;
      try {
        buf = fs.readFileSync(full);
      } catch {
        continue;
      }
      for (const secret of secrets) {
        if (buf.includes(Buffer.from(secret, 'utf8'))) hits += 1;
      }
    }
  }
  walk(dir);
  return { files, hits };
}

async function main() {
  const qa02Result = await qa02();
  const src = scanTree(path.join(root, '..', 'uniapp', 'wxapp', 'src'));
  const dist = scanTree(path.join(root, '..', 'uniapp', 'wxapp', 'dist', 'build', 'mp-weixin'));
  const qa03 = {
    src_files: src.files,
    src_secret_hits: src.hits,
    dist_files: dist.files,
    dist_secret_hits: dist.hits,
    total_files: src.files + dist.files,
    total_hits: src.hits + dist.hits,
  };

  const qa02Pass =
    qa02Result.wechat_users >= 2 &&
    qa02Result.distinct_openid >= 2 &&
    qa02Result.bad_token_hash === 0 &&
    qa02Result.session_key_columns === 0;
  const qa03Pass = qa03.total_hits === 0;

  console.log(JSON.stringify({ QA02: { ...qa02Result, pass: qa02Pass }, QA03: { ...qa03, pass: qa03Pass } }, null, 2));
  process.exit(qa02Pass && qa03Pass ? 0 : 2);
}

main().catch((err) => {
  console.error(String(err && err.message ? err.message : err));
  process.exit(1);
});
