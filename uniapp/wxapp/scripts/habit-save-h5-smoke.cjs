const assert = require('node:assert/strict')
const { chromium } = require('@playwright/test')

async function fillHabit(page, title) {
  await page.locator('.habit-new-button').click()
  const modal = page.locator('.habit-modal').filter({ hasText: '新增健康习惯打卡' })
  await modal.locator('.habit-modal-input input').first().fill(title)
  await modal.locator('.habit-modal-input input').nth(1).fill('每天做十分钟')
  return modal
}

async function main() {
  const browser = await chromium.launch({ channel: 'msedge', headless: true })
  try {
    const guestDefault = await browser.newPage({ viewport: { width: 390, height: 844 } })
    await guestDefault.goto('http://127.0.0.1:5173/#/pages/life/index?tool=habit')
    const guestModal = await fillHabit(guestDefault, '测试未选位置习惯')
    await guestModal.locator('.habit-icon-option').first().click()
    assert.equal(await guestModal.isVisible(), true)
    await guestModal.locator('.habit-save').click()
    await guestDefault.getByText('如何保存这个习惯？').waitFor()
    await guestDefault.getByText('保存在本机', { exact: true }).last().click()
    await guestModal.waitFor({ state: 'hidden', timeout: 10000 })
    assert.equal(await guestDefault.getByText('测试未选位置习惯', { exact: true }).count(), 1)
    console.log('guest chooses local destination and habit saves')

    const guest = await browser.newPage({ viewport: { width: 390, height: 844 } })
    await guest.goto('http://127.0.0.1:5173/#/pages/life/index?tool=habit')
    const local = await fillHabit(guest, '测试本机习惯')
    await local.locator('.local-save-row uni-switch').click()
    await local.locator('.habit-save').click()
    await local.waitFor({ state: 'hidden', timeout: 10000 })
    assert.equal(await guest.getByText('测试本机习惯', { exact: true }).count(), 1)
    console.log('guest local habit saved')
    const localCard = guest.locator('.life-habit-card').filter({ hasText: '测试本机习惯' })
    await localCard.locator('.habit-edit-button').click()
    const edit = guest.locator('.habit-modal').filter({ hasText: '编辑健康习惯打卡' })
    await edit.locator('.habit-icon-option').nth(1).click()
    await edit.locator('.habit-modal-input input').first().fill('测试本机习惯已编辑')
    assert.equal(await edit.isVisible(), true)
    await edit.locator('.habit-save').click()
    await edit.waitFor({ state: 'hidden', timeout: 10000 })
    assert.equal(await guest.getByText('测试本机习惯已编辑', { exact: true }).count(), 1)
    await guest.locator('.life-habit-card').filter({ hasText: '测试本机习惯已编辑' }).locator('.habit-edit-button').click()
    const dismiss = guest.locator('.habit-modal').filter({ hasText: '编辑健康习惯打卡' })
    await dismiss.locator('.habit-modal-input input').first().click()
    assert.equal(await dismiss.isVisible(), true)
    await guest.locator('.habit-modal-mask').click({ position: { x: 5, y: 120 } })
    await dismiss.waitFor({ state: 'hidden', timeout: 10000 })
    console.log('habit icon, input and edit stay open; outside mask closes')

    const cloud = await browser.newPage({ viewport: { width: 390, height: 844 } })
    let customPosts = 0
    let customSaved = false
    let pendingSaved = false
    let pendingChecks = 0
    await cloud.route('**/v1/**', async route => {
      const path = new URL(route.request().url()).pathname
      if (path === '/v1/operations/op-habit') {
        pendingChecks++
        if (pendingChecks > 8) pendingSaved = true
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(pendingSaved
          ? { id: 'op-habit', status: 'completed', result: { id: 'id-测试待确认习惯' } }
          : { id: 'op-habit', status: 'processing' }) })
      }
      if (path === '/v1/me/habits' && route.request().method() === 'POST') {
        const body = route.request().postDataJSON()
        if (body.title === '测试失败习惯') {
          return route.fulfill({ status: 422, contentType: 'application/json', body: '{"code":"VALIDATION_FAILED","message":"Invalid goal"}' })
        }
        if (body.title === '测试待确认习惯') {
          return route.fulfill({ status: 202, contentType: 'application/json', body: '{"id":"op-habit","status":"processing"}' })
        }
        if (body.title === '测试云端习惯') {
          customPosts++
          await new Promise(resolve => setTimeout(resolve, 700))
          customSaved = true
        }
        return route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ id: `id-${body.title}`, version: 1, ...body }) })
      }
      if (path === '/v1/me/habits') {
        const items = ['动一动', '好好喝水', '早点休息', '去户外', ...(customSaved ? ['测试云端习惯'] : []), ...(pendingSaved ? ['测试待确认习惯'] : [])]
          .map((title, index) => ({ id: `id-${title}`, title, goal: '测试', icon: 'ToolHeart', version: 1, template_id: ['move','water','rest','outside'][index] || null }))
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items }) })
      }
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{"items":[]}' })
    })
    await cloud.goto('http://127.0.0.1:5173/#/pages/home/index')
    await cloud.evaluate(() => uni.setStorageSync('gap_session', { access_token: 'test-only-token', user_id: 'test-user' }))
    await cloud.goto('http://127.0.0.1:5173/#/pages/life/index?tool=habit')
    const modal = await fillHabit(cloud, '测试云端习惯')
    await modal.locator('.habit-save').click()
    await modal.getByText('保存中…').waitFor()
    assert.equal(await modal.locator('.habit-save').getAttribute('disabled'), 'true')
    await modal.waitFor({ state: 'hidden', timeout: 10000 })
    assert.equal(customPosts, 1)
    assert.equal(await cloud.getByText('测试云端习惯', { exact: true }).count(), 1)
    console.log('signed-in cloud habit saved with pending feedback')

    const failed = await fillHabit(cloud, '测试失败习惯')
    await failed.locator('.habit-save').click()
    await failed.locator('.habit-modal-feedback .form-error').waitFor()
    assert.match(await failed.locator('.habit-modal-feedback .form-error').innerText(), /目标/)
    const errorInFooter = await failed.evaluate(el => {
      const message = el.querySelector('.habit-modal-feedback').getBoundingClientRect()
      const footer = el.querySelector('.habit-modal-foot').getBoundingClientRect()
      return message.bottom <= footer.top + 1
    })
    assert.equal(errorInFooter, true)
    await cloud.setViewportSize({ width: 320, height: 568 })
    assert.equal(await failed.locator('.habit-modal-feedback .form-error').isVisible(), true)
    assert.equal(await failed.locator('.habit-save').isVisible(), true)
    await cloud.setViewportSize({ width: 390, height: 844 })
    console.log('cloud validation error is visible above save button')
    await failed.locator('.habit-cancel').click()
    await cloud.getByText('习惯已保存', { exact: true }).waitFor({ state: 'hidden', timeout: 5000 })

    const pending = await fillHabit(cloud, '测试待确认习惯')
    await pending.locator('.habit-save').click()
    await pending.getByText('查询原提交状态').waitFor({ timeout: 10000 })
    assert.equal(await pending.locator('.habit-save').getAttribute('disabled'), 'true')
    assert.equal(await cloud.getByText('习惯已保存', { exact: true }).isVisible(), false)
    await pending.getByText('查询原提交状态').click()
    await pending.waitFor({ state: 'hidden', timeout: 10000 })
    assert.equal(await cloud.getByText('测试待确认习惯', { exact: true }).count(), 1)
    console.log('202 remains pending until operation confirms')
  } finally { await browser.close() }
}

main().catch(error => { console.error(error); process.exitCode = 1 })
