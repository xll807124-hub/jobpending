/* CS-06 desensitized smoke: prints errcode/lengths only, never secrets/openid/token. */
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');

const envPath = path.join(__dirname, '..', '.env');
for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
}

function out(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

(async () => {
  const appid = process.env.WECHAT_APP_ID?.trim();
  const secret = process.env.WECHAT_APP_SECRET;
  out({ step: 'cred', ok: Boolean(appid && secret), appid_len: appid?.length || 0, secret_len: secret?.length || 0 });
  if (!appid || !secret) process.exit(1);

  const tokRes = await fetch('https://api.weixin.qq.com/cgi-bin/stable_token', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      grant_type: 'client_credential',
      appid,
      secret,
      force_refresh: false,
    }),
    signal: AbortSignal.timeout(8000),
  });
  const tok = await tokRes.json();
  out({
    step: 'stable_token',
    http: tokRes.status,
    errcode: tok.errcode ?? 0,
    expires_in: tok.expires_in ?? null,
    has_token: typeof tok.access_token === 'string' && tok.access_token.length > 0,
    token_len: typeof tok.access_token === 'string' ? tok.access_token.length : 0,
  });
  if ((tok.errcode && tok.errcode !== 0) || !tok.access_token) process.exit(2);
  const token = tok.access_token;

  let openid = process.env.SMOKE_OPENID?.trim() || null;
  if (openid) {
    out({ step: 'openid_env', present: true, len: openid.length });
  } else {
    try {
      const client = new Client({ connectionString: process.env.DATABASE_URL });
      await client.connect();
      const cols = await client.query(
        "select column_name from information_schema.columns where table_schema='public' and table_name='users'",
      );
      const names = cols.rows.map((r) => r.column_name);
      out({ step: 'users_columns', names });
      const openidCol = ['wechat_openid', 'openid', 'wx_openid'].find((c) => names.includes(c));
      if (openidCol) {
        const r = await client.query(
          `select ${openidCol} as openid from users where ${openidCol} is not null and ${openidCol} <> '' limit 1`,
        );
        openid = r.rows[0]?.openid || null;
      }
      const n = await client.query('select count(*)::int as n from users');
      await client.end();
      out({
        step: 'openid_db',
        ok: true,
        present: Boolean(openid),
        len: openid ? openid.length : 0,
        users: n.rows[0].n,
        openid_col: openidCol || null,
      });
    } catch (e) {
      out({ step: 'openid_db', ok: false, err: String(e.message || e).slice(0, 120) });
    }
  }

  if (openid) {
    const msgUrl = new URL('https://api.weixin.qq.com/wxa/msg_sec_check');
    msgUrl.searchParams.set('access_token', token);
    const msgRes = await fetch(msgUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ openid, content: '你好世界安全文本', scene: 1, version: 2 }),
      signal: AbortSignal.timeout(8000),
    });
    const msg = await msgRes.json();
    out({
      step: 'msg_sec_check',
      http: msgRes.status,
      errcode: msg.errcode ?? null,
      suggest: msg.result?.suggest ?? null,
      has_trace: typeof msg.trace_id === 'string',
    });

    const mediaUrl = 'https://jobpending.yihetiancheng.top/v1/health';
    const medUrl = new URL('https://api.weixin.qq.com/wxa/media_check_async');
    medUrl.searchParams.set('access_token', token);
    const medRes = await fetch(medUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        openid,
        media_url: mediaUrl,
        media_type: 2,
        scene: 1,
        version: 2,
      }),
      signal: AbortSignal.timeout(8000),
    });
    const med = await medRes.json();
    out({
      step: 'media_check_async_probe',
      http: medRes.status,
      errcode: med.errcode ?? null,
      has_trace: typeof med.trace_id === 'string',
      trace_len: typeof med.trace_id === 'string' ? med.trace_id.length : 0,
      note: 'non-image URL probe; expect non-zero errcode unless WeChat accepts',
    });
  }

  const health = await fetch('https://jobpending.yihetiancheng.top/v1/health', {
    signal: AbortSignal.timeout(5000),
  });
  out({ step: 'health', http: health.status, body: await health.json() });

  const cb = await fetch('https://jobpending.yihetiancheng.top/v1/wechat/avatar-review-callback', {
    signal: AbortSignal.timeout(5000),
  });
  let code = null;
  try {
    code = (await cb.json()).code;
  } catch {
    code = null;
  }
  out({ step: 'callback_route', http: cb.status, body_code: code });
})().catch((e) => {
  out({ fatal: String(e) });
  process.exit(1);
});
