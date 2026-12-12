import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
const dialog = page => page.getByRole('dialog')

test('四个入口与移动布局正常，旧模块不再出现', async ({ page }) => {
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto('/')
  await expect(page.getByRole('heading', { name: /本周的投递进展/ })).toBeVisible()
  await page.screenshot({ path: 'artifacts/home-desktop.png', fullPage: true })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.screenshot({ path: 'artifacts/home-mobile.png', fullPage: true })
  for (const route of ['home', 'jobs', 'plan', 'profile']) {
    await page.goto('/#' + route)
    await expect(page.locator('main h1')).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), route).toBeTruthy()
  }
  for (const route of ['interviews', 'tasks', 'moods', 'runway', 'ledger']) {
    await page.goto('/#' + route)
    await expect(page.getByRole('heading', { name: /本周的投递进展/ })).toBeVisible()
  }
  expect(errors).toEqual([])
})

test('投递卡从发现岗位建卡、更新进展、完成下一动作并保留时间线', async ({ page }) => {
  await page.goto('/#jobs')
  await page.getByRole('button', { name: '新建投递卡' }).click()
  await dialog(page).getByLabel(/投递卡标题/).fill('测试公司 · 设计师')
  await dialog(page).getByLabel(/来源渠道/).selectOption('社群')
  await dialog(page).getByLabel('下一动作', { exact: true }).fill('回复招聘方')
  await dialog(page).getByLabel('下一动作日期').fill('2026-12-02')
  await dialog(page).getByRole('button', { name: '保存投递卡' }).click()
  await expect(dialog(page)).toContainText('测试公司 · 设计师')
  await dialog(page).getByRole('button', { name: '记录进展' }).click()
  await dialog(page).getByLabel('更新状态').selectOption('沟通中')
  await dialog(page).getByLabel(/进展或结果/).fill('招聘方已回复，约定沟通')
  await dialog(page).getByRole('button', { name: '保存进展' }).click()
  await expect(dialog(page)).toContainText('招聘方已回复，约定沟通')
  await dialog(page).getByRole('button', { name: '关闭弹窗' }).click()
  await page.goto('/#plan')
  const row = page.locator('.action-row').filter({ hasText: '测试公司 · 设计师' })
  await expect(row).toContainText('回复招聘方')
  await row.getByRole('button', { name: /标记已完成/ }).click()
  await expect(row).toHaveClass(/completed/)
  await expect(row.getByRole('button', { name: /已完成/ })).toBeVisible()
  await page.goto('/#jobs')
  await page.locator('.application-card').filter({ hasText: '测试公司 · 设计师' }).getByRole('button', { name: '查看投递卡' }).click()
  await expect(dialog(page)).toContainText('已完成下一动作：回复招聘方')
  await page.reload()
  await expect(page.locator('.application-card').filter({ hasText: '测试公司 · 设计师' })).toBeVisible()
})

test('待办可改期，首页周回顾与导出可用', async ({ page }) => {
  await page.goto('/#jobs')
  await page.locator('.application-card').filter({ hasText: '山野设计' }).getByRole('button', { name: '查看投递卡' }).click()
  await dialog(page).getByRole('button', { name: '编辑或改期' }).click()
  await dialog(page).getByLabel('下一动作日期').fill('2026-12-05')
  await dialog(page).getByRole('button', { name: '保存投递卡' }).click()
  await expect(dialog(page)).toContainText('2026-12-05')
  await dialog(page).getByRole('button', { name: '关闭弹窗' }).click()
  await page.goto('/#home')
  await expect(page.getByRole('heading', { name: '本周回顾' })).toBeVisible()
  await page.goto('/#profile')
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: '导出 Excel 备份' }).click()
  const file = await download
  expect(file.suggestedFilename()).toMatch(/^投递卡备份-.*\.xlsx$/)
  const bytes = readFileSync(await file.path())
  expect(bytes.subarray(0, 4).toString('hex')).toBe('504b0304')
  expect(bytes.includes(Buffer.from('xl/workbook.xml'))).toBeTruthy()
})
