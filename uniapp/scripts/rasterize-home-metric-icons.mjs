import { chromium } from 'playwright'
import { readFileSync } from 'node:fs'

const browser = await chromium.launch({ headless: true, channel: 'msedge' })
for (const name of ['home-list-todo', 'home-briefcase-business', 'home-new-this-week', 'home-updated-this-week']) {
  const page = await browser.newPage({ viewport: { width: 96, height: 96 }, deviceScaleFactor: 2 })
  const svg = readFileSync(`wxapp/src/static/icons/${name}.svg`, 'utf8')
  await page.setContent(`<style>body { margin: 0; background: transparent; } svg { width: 96px; height: 96px; }</style>${svg}`)
  await page.locator('svg').screenshot({ path: `wxapp/src/static/icons/${name}.png`, omitBackground: true })
  await page.close()
}
await browser.close()
