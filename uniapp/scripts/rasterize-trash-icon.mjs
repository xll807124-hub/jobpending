import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { chromium } from 'playwright'

const source = resolve('wxapp/src/static/icons/iconfont/trash.svg')
const svg = await readFile(source, 'utf8')
const browser = await chromium.launch({ headless: true, channel: 'msedge' })
try {
  const page = await browser.newPage({ viewport: { width: 80, height: 80 }, deviceScaleFactor: 2 })
  await page.setContent(`<style>body{margin:0;background:transparent}svg{width:80px;height:80px}</style>${svg}`)
  for (const target of [
    'wxapp/src/static/icons/iconfont/trash.png',
    'wxapp/src/static/icons/iconfont/trash-active.png',
    'wxapp/src/static/icons/interview/trash.png',
  ]) await page.locator('svg').screenshot({ path: resolve(target), omitBackground: true })
} finally {
  await browser.close()
}
