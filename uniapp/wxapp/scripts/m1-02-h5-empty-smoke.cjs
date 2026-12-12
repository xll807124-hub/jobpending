/**
 * M1-02 no-session H5 smoke: four tabs + login/privacy empty states.
 * Requires: npm run dev:h5 already listening on http://localhost:5173
 */
const { chromium } = require('playwright')

async function main() {
  const browser = await chromium.launch({ headless: true, channel: 'msedge' })
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
  const errors = []
  page.on('pageerror', error => errors.push(String(error.message || error)))

  async function open(hash) {
    await page.goto(`http://localhost:5173/${hash}`)
    await page.waitForTimeout(600)
    return page.locator('body').innerText()
  }

  const home = await open('#/pages/home/index')
  if (!home.includes('请先登录') && !home.includes('主动登录')) throw new Error('home missing login empty state')

  const cards = await open('#/pages/cards/index')
  if (!cards.includes('请先登录') && !cards.includes('去登录')) throw new Error('cards missing login empty state')

  const followups = await open('#/pages/followups/index')
  if (!followups.includes('请先登录') && !followups.includes('去登录')) throw new Error('followups missing login empty state')

  const me = await open('#/pages/me/index')
  if (!me.includes('尚未登录') && !me.includes('登录与切换账号')) throw new Error('me missing logged-out shell')
  if (me.includes('待登录接入')) throw new Error('me still shows stale 待登录接入 label')

  const privacy = await open('#/pages/privacy/index')
  if (!privacy.includes('本机草稿') && !privacy.includes('隐私')) throw new Error('privacy page missing draft wording')

  const edit = await open('#/pages/card-edit/index')
  if (!edit.includes('本机草稿') && !edit.includes('未提交')) throw new Error('card-edit missing save-state hint')
  if (edit.includes('已保存到云端') && !edit.includes('不能') && !edit.includes('尚未')) {
    throw new Error('card-edit incorrectly claims cloud saved')
  }

  if (errors.length) throw new Error(`page errors: ${errors.join('; ')}`)
  console.log('M1-02 H5 empty/login smoke OK')
  await browser.close()
}

main().catch(async error => {
  console.error(error)
  process.exitCode = 1
})
