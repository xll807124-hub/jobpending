const fs = require('node:fs')
const path = require('node:path')
const { chromium } = require('@playwright/test')

function testSecret() {
  const file = path.resolve(__dirname, '../../backend/.env.test')
  const line = fs.readFileSync(file, 'utf8').split(/\r?\n/).find(row => /^TEST_SESSION_SECRET\s*=/.test(row))
  if (!line) throw new Error('Missing test session gate in backend .env.test')
  return line.slice(line.indexOf('=') + 1).trim().replace(/^['"]|['"]$/g, '')
}

async function main() {
  const response = await fetch('http://127.0.0.1:3000/v1/auth/test-session', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-test-session-secret': testSecret() },
    body: JSON.stringify({ test_identity: 'test_a' }),
  })
  if (!response.ok) throw new Error(`Test session HTTP ${response.status}`)
  const session = await response.json()
  if (!session.access_token) throw new Error('Test session token missing')
  const browser = await chromium.launch({ channel: 'msedge', headless: true })
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, timezoneId: 'Asia/Shanghai' })
    const errors = []
    const apiStatuses = []
    page.on('pageerror', error => errors.push(error.message))
    page.on('response', response => { if (response.url().includes('/v1/me')) apiStatuses.push(`${response.url().split('/v1/')[1]?.split('?')[0]}:${response.status()}`) })
    await page.goto('http://localhost:5173/#/pages/me/index', { waitUntil: 'domcontentloaded' })
    await page.locator('.me-setting-row').filter({ hasText: '微信计划提醒' }).click()
    await page.locator('.reminder-dialog').getByText('每日提醒').waitFor({ timeout: 30000 })
    await page.waitForTimeout(50)
    if (!(await page.evaluate(() => document.activeElement?.classList.contains('reminder-close')))) throw new Error('Focus did not enter reminder dialog')
    await page.getByText('前往登录', { exact: true }).click()
    await page.getByText(/开发调试/).click()
    if (!(await page.locator('input').count())) throw new Error(`Login form not visible at ${page.url()}`)
    await page.locator('input').first().fill(session.access_token)
    await page.getByText('使用测试会话', { exact: true }).click()
    await page.getByText('尚未订阅').waitFor({ timeout: 15000 }).catch(() => {})
    const status = await page.getByText('尚未订阅').count()
    const width = await page.evaluate(() => ({ viewport: innerWidth, content: document.documentElement.scrollWidth }))
    if (!status) throw new Error(`Reminder status did not render for test account; URL ${page.url()}; API ${apiStatuses.join(',')}`)
    if (width.content > width.viewport + 1) throw new Error(`Mobile horizontal overflow: ${width.content} > ${width.viewport}`)
    if (errors.length) throw new Error(`Page errors: ${errors.join(' | ')}`)
    const target = path.resolve(__dirname, '../test-results/sub-m2-h5-reminder-dialog.png')
    fs.mkdirSync(path.dirname(target), { recursive: true })
    await page.screenshot({ path: target, fullPage: true })
    await page.route('**/v1/me/reminders', route => route.fulfill({
      status: 404,
      contentType: 'application/json',
      body: JSON.stringify({ message: 'Cannot GET /v1/me/reminders', statusCode: 404 }),
    }))
    await page.locator('.reminder-close').click()
    await page.locator('.me-setting-row').filter({ hasText: '微信计划提醒' }).click()
    const alert = page.locator('.reminder-dialog-error')
    await alert.getByText('提醒暂不可用，请稍后再试').waitFor()
    const bounds = await alert.boundingBox()
    if (!bounds || bounds.y < 100 || bounds.y + bounds.height > 844) throw new Error('Reminder error is outside the mobile dialog')
    if ((await page.locator('body').innerText()).includes('Cannot GET /v1/me/reminders')) throw new Error('Raw backend error leaked to page')
    await page.screenshot({ path: path.resolve(__dirname, '../test-results/sub-m2-h5-reminder-dialog-404.png') })
    await page.keyboard.press('Escape')
    await page.locator('.reminder-dialog').waitFor({ state: 'detached' })
    await page.waitForTimeout(50)
    if (!(await page.evaluate(() => document.activeElement?.classList.contains('me-reminder-entry')))) throw new Error('Focus did not return to reminder entry')
    await page.goto('http://localhost:5173/#/pages/followups/index')
    await page.getByText('今天，按自己的节奏来').waitFor()
    await page.locator('.plan-list').waitFor({ state: 'attached' })
    if (await page.getByText('微信计划提醒', { exact: true }).count()) throw new Error('Daily reminder panel remains on plan page')
    if (await page.getByText('查看提醒状态', { exact: true }).count()) throw new Error('Inline reminder action remains on plan page')
    await page.locator('.followups-create-button').click()
    await page.locator('.plan-modal-foot .plan-save').waitFor()
    if (await page.locator('.plan-modal-foot .plan-save').count() !== 1) throw new Error('Plan editor has duplicate save buttons')
    process.stdout.write(`H5 reminder dialog smoke passed; normal status and 404 alert visible; mobile width ${width.viewport}px; screenshot ${target}\n`)
  } finally { await browser.close() }
}

main().catch(error => { process.stderr.write(`${error.message}\n`); process.exitCode = 1 })
