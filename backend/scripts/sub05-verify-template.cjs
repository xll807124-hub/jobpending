'use strict';

const expectedKeys = ['thing5', 'date4', 'thing2'];
const appId = process.env.WECHAT_APP_ID;
const secret = process.env.WECHAT_APP_SECRET;
const templateId = process.env.WECHAT_REMINDER_TEMPLATE_ID;

async function main() {
  if (process.env.REMINDER_SEND_ENABLED !== 'false') throw new Error('Verification requires REMINDER_SEND_ENABLED=false');
  if (!/^wx[0-9a-f]{16}$/i.test(appId || '') || !secret || !templateId) throw new Error('Missing valid test AppID, secret or template ID');
  if (process.env.WECHAT_REMINDER_PAGE !== 'pages/followups/index' || process.env.WECHAT_REMINDER_STATE !== 'trial') throw new Error('Test page or state is not configured');

  const tokenUrl = new URL('https://api.weixin.qq.com/cgi-bin/token');
  tokenUrl.searchParams.set('grant_type', 'client_credential');
  tokenUrl.searchParams.set('appid', appId);
  tokenUrl.searchParams.set('secret', secret);
  const tokenResponse = await fetch(tokenUrl, { signal: AbortSignal.timeout(10000) });
  const token = await tokenResponse.json();
  if (!token.access_token) throw new Error(`WeChat token request failed: ${Number(token.errcode) || 'unknown'}`);

  const listUrl = new URL('https://api.weixin.qq.com/wxaapi/newtmpl/gettemplate');
  listUrl.searchParams.set('access_token', token.access_token);
  const listResponse = await fetch(listUrl, { signal: AbortSignal.timeout(10000) });
  const list = await listResponse.json();
  if (list.errcode !== 0) throw new Error(`WeChat template list failed: ${Number(list.errcode) || 'unknown'}`);
  const found = (Array.isArray(list.data) ? list.data : []).find(row => row.priTmplId === templateId);
  if (!found) throw new Error('Template ID does not belong to the configured AppID');
  const keys = new Set(String(found.content || '').match(/(?:thing|date|number|time)\d+/g) || []);
  if (!expectedKeys.every(key => keys.has(key))) throw new Error('Template fields do not match thing5/date4/thing2');
  console.log('SUB-05 template ownership and fields verified; sending remains disabled');
}

main().catch(error => {
  console.error(`SUB-05 verification failed: ${error.message}`);
  process.exitCode = 1;
});
