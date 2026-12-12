import { chromium, expect } from '@playwright/test'
import { resolve, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || (process.platform === 'win32' ? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe' : undefined) })
try {
  const context = await browser.newContext({ offline: true, viewport: { width: 390, height: 844 }, timezoneId: 'Asia/Shanghai' })
  const page = await context.newPage()
  const errors = [], network = []
  page.on('pageerror', e => errors.push(e.message))
  page.on('request', r => { if (/^https?:/.test(r.url())) network.push(r.url()) })
  const url = pathToFileURL(resolve(root, 'delivery/空档期-可交互演示.html')).href
  await page.goto(url)
  await expect(page.locator('main h1')).toContainText('小满')
  for (const id of ['toolbox', 'jobs', 'interviews', 'stories', 'skills', 'runway', 'ledger', 'side', 'tasks', 'habits', 'moods', 'plan', 'profile']) {
    await page.goto(`${url}#${id}`)
    await expect(page.locator('main h1')).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), id).toBeTruthy()
  }
  await page.goto(`${url}#jobs`)
  await page.getByRole('button', { name: '添加岗位', exact: true }).click()
  const modal = page.getByRole('dialog')
  await modal.getByLabel(/公司名称/).fill('离线 HTML 测试公司')
  await modal.getByLabel(/意向岗位/).fill('产品设计师')
  await modal.getByRole('button', { name: '保存记录', exact: true }).click()
  await expect(page.locator('.record-card').filter({ hasText: '离线 HTML 测试公司' })).toBeVisible()
  await page.reload()
  await expect(page.locator('.record-card').filter({ hasText: '离线 HTML 测试公司' })).toBeVisible()
  await page.goto(`${url}#runway`)
  await expect(page.locator('.runway-number')).toContainText('14.5')
  await page.getByLabel('预计每月过渡收入').fill('5000')
  await expect(page.locator('.runway-result')).toContainText('暂不消耗存款')
  await page.goto(`${url}#home`)
  await page.getByRole('button', { name: '完成：去公园散散步', exact: true }).click()
  await expect(page.locator('.overview-card').first()).toContainText('1件待完成')
  expect(errors).toEqual([])
  expect(network).toEqual([])
  console.log('独立 HTML 验证通过：断网打开、全部页面、手机布局、添加记录、刷新保留、计算器、任务完成；无外部网络请求。')
} finally { await browser.close() }
