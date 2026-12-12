import { chromium } from 'playwright'
import { readFileSync } from 'node:fs'

const browser = await chromium.launch({ headless: true, channel: 'msedge' })
for (const [name, width, height] of [['quiet-scene', 440, 250], ['sun', 24, 24], ['sunset', 24, 24], ['moon', 24, 24]]) {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 2 })
  const svg = readFileSync(`wxapp/src/static/icons/${name}.svg`, 'utf8')
  await page.setContent(`<style>body { margin: 0; background: transparent; } svg { width: ${width}px; height: ${height}px; }</style>${svg}`)
  await page.locator('svg').screenshot({ path: `wxapp/src/static/icons/${name}-home.png`, omitBackground: true })
  await page.close()
}
await browser.close()
