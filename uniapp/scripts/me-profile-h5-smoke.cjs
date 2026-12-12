const fs = require('node:fs')
const path = require('node:path')
const { chromium } = require('@playwright/test')

async function testToken() {
  const env = fs.readFileSync(path.resolve(__dirname, '../../backend/.env.test'), 'utf8')
  const line = env.split(/\r?\n/).find(row => /^TEST_SESSION_SECRET\s*=/.test(row))
  if (!line) throw new Error('Missing test session gate')
  const secret = line.slice(line.indexOf('=') + 1).trim().replace(/^['"]|['"]$/g, '')
  const response = await fetch('http://127.0.0.1:3000/v1/auth/test-session', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-test-session-secret': secret },
    body: JSON.stringify({ test_identity: 'test_a' }),
  })
  if (!response.ok) throw new Error(`Test session HTTP ${response.status}`)
  return (await response.json()).access_token
}

async function main() {
  const browser = await chromium.launch({ channel: 'msedge', headless: true })
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
    await page.goto('http://localhost:5173/#/pages/me/index')
    await page.locator('.me-avatar').click()
    await page.getByText('尚未登录', { exact: true }).waitFor()
    await page.getByText('暂不登录', { exact: true }).click()
    if (await page.locator('.profile-modal').count()) throw new Error('Guest editor opened after cancel')
    if (await page.getByText('微信小程序', { exact: false }).count()) throw new Error('Platform suffix still visible')
    await page.locator('.me-edit-button').click()
    await page.getByText('尚未登录', { exact: true }).waitFor()
    await page.getByText('暂不登录', { exact: true }).click()
    await page.locator('.me-profile-main').click()
    await page.getByText('尚未登录', { exact: true }).waitFor()
    await page.getByText('前往登录', { exact: true }).click()
    await page.getByText(/开发调试/).click()
    await page.locator('input').first().fill(await testToken())
    await page.getByText('使用测试会话', { exact: true }).click()
    await page.locator('.profile-modal').waitFor({ timeout: 15000 })
    if (!(await page.locator('.profile-modal').getByText('编辑资料', { exact: true }).count())) throw new Error('Profile editor missing after login')
    await page.locator('.profile-modal-head uni-button').click()
    await page.locator('.me-avatar').click()
    await page.locator('.profile-modal').waitFor()
    process.stdout.write('Guest avatar, name and edit prompts; post-login profile editor passed at 390px\n')
  } finally { await browser.close() }
}

main().catch(error => { process.stderr.write(`${error.message}\n`); process.exitCode = 1 })
